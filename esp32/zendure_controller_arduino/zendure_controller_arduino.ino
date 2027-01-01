// Copyright (c) 2025-2026 surfer1264, MIT License (Regel- und Watchdog-Logik, hier nach C++ portiert)
// https://github.com/surfer1264/Zendure-Stuff
// Doku: https://surfer1264.github.io/Zendure-Stuff/
// Diesen Hinweis in Kopien erhalten / Keep this notice in copies
//
// Zendure-Controller auf ESP32-S3 (Arduino) — Vollport des Pi-/Shelly-Reglers
//
// Port von zendure-controller-pi (Node.js: controller.js + zendash_watch_mini.js)
// nach Arduino/C++.  STATUS: Regelung/SoC-Sync/Watchdog; DRY-RUN ist Standard
// (FORCE_DRY_RUN = true), mit false schreibt der Regler an die Geräte.
//
// Enthalten:
//  - WiFi + WebServer: /script/1/{config_api,status_api,kvs_set_api}, /status,
//    /rpc/Sys.GetConfig, /rpc/Shelly.GetStatus, /log (Ringpuffer, Klartext)
//  - KVS im NVS (Preferences, JSON-Blob; Keys zdmc_* wie Pi)
//  - Geräte-HTTP: 3EM /rpc/EM.GetStatus (total_act_power),
//                 SolarFlow /properties/report
//  - Regel-Logik: Setpoint, Hysterese, Dämpfung/Jump, Verteilung
//    (single/spread, sticky device, water-fill), Bypass-Korrektur,
//    Richtungs-Cooldown, Standby-smartMode, Idle-Skip — 1:1 aus controller.js
//  - DRY-RUN (Standard): applyOutputs loggt nur "[DRYRUN] ..." (kein POST); mit
//    FORCE_DRY_RUN = false wird per sendProps() -> POST /properties/write geschrieben
//  - Watchdog (Port von zendash_watch_mini.js): Offline-Alarm, Akku voll,
//    Temperatur, Heizung an, Zellspannung (minVol) + Entladesperre,
//    lastFull / "seit N Tagen nicht voll", Morgen-/Abend-Digest (NTP)
//  - Benachrichtigungen: WhatsApp/Signal (CallMeBot) oder Webhook
//
// Alle Zeitangaben in ms; Config-Werte aus cfg/ctrl.js des Pi übernommen.

#include <WiFi.h>
#include <WebServer.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <ArduinoOTA.h>
#include <WiFiClientSecure.h>
#include <math.h>

// ---------------------------------------------------------------- WiFi
static const char* WIFI_SSID = "DEIN_WLAN";
static const char* WIFI_PASS = "DEIN_WLAN_PASSWORT";

// Build-Optionen (per -D... / compiler.cpp.extra_flags setzbar):
//   ZDMC_OTA_PASSWORD  OTA-Passwort (Standard: zendure-ota)
//   ZDMC_KVS_TOKEN     optional: >= 16 Zeichen -> kvs_set_api verlangt den Token
#ifndef ZDMC_OTA_PASSWORD
#define ZDMC_OTA_PASSWORD "zendure-ota"
#endif
#ifndef ZDMC_KVS_TOKEN
#define ZDMC_KVS_TOKEN ""
#endif

#define ZDMC_VERSION "0.2.0"   // ESP32-Release (esp32-vX.Y.Z)
#include "bug_page.h"        // Seite /bug (erzeugt von tools/gen_bug_page.js)

// ---------------------------------------------------------------- Config
struct DevCfg {
  const char* ip;
  const char* label;
  int minSoc, maxSoc, maxOutput, maxInputPower, inputLimit;
  bool dischargeAllowed, reverse;
  int gridOffMode = 0;
};
// Beliebig viele Geräte: Einträge hier hinzufügen/entfernen (Reihenfolge = Index in
// KVS/Schild „zdmc_dev<i>_…“). NDEV ergibt sich aus der Array-Länge.
static DevCfg g_dev[] = {
  {"<SOLARFLOW-1-IP>", "SF2400 (Speicher 1)", 45, 100, 2400, 2400, 0, true, true},
  {"<SOLARFLOW-2-IP>", "SF2400 (Speicher 2)", 45, 100, 2400, 2400, 0, true, true},
  {"<SOLARFLOW-3-IP>", "SF800 Pro2",        45, 100,  800, 1000, 0, true, true},
};
static const int NDEV = sizeof(g_dev) / sizeof(g_dev[0]);
static const char* GRID_IP = "<SMARTMETER-IP>";
static const int  GRID_EM_ID = 0;

// Standort (für Sonnenzeiten im Zeitplan) — eigene Koordinaten eintragen
static const float LOC_LAT = 52.5200f;
static const float LOC_LON = 13.4050f;

// Alternativer Zähler (statt Shelly 3EM): beliebiger HTTP-JSON-Endpunkt
// (D0-Leser, EcoTracker, Tasmota, eigenes Skript ...).
// GRID_JSON_URL leer = Shelly-3EM-Modus (remote).
// GRID_JSON_FIELD = Feldname in der JSON-Antwort; Punkt-Pfad erlaubt ("meter.power").
// GRID_JSON_INVERT = Vorzeichen umdrehen.
static const char* GRID_JSON_URL   = "";
static const char* GRID_JSON_FIELD = "total_power";
static const bool  GRID_JSON_INVERT = false;

// Regelparameter (aus cfg/ctrl.js)
static int   g_setpoint = 40;
static int   g_hysteresis = 12;
static float g_dampingFactor = 0.65f;
static int   g_disChargeBelow = 780;   // discharge.concentrateBelow
static int   g_disSpreadAbove = 1200;  // discharge.spreadAbove
static int   g_chgConcentrateBelow = 1000;
static int   g_chgSpreadAbove = 2400;
static int   g_concentrateHoldMinutes = 2;
static int   g_socMargin = 10;         // rebalance.socMargin
static int   g_reverseStartupPower = 35;
static int   g_reverseStopPower = 15;
static int   g_chargeResetMargin = 10;
static int   g_dischargeStartupPower = 35;
static int   g_dischargeStopPower = 15;
static int   g_interval = 4500;
static unsigned long g_lastCycle = 0;   // fuer notifyPump (Sende-Fenster zwischen den Zyklen)
static int   g_directionChangeHoldCycles = 4;
static bool  g_standbySmartModeZero = false;
static bool  g_kvsEnabled = true;
static bool  g_idleSkipEnabled = true;
static int   g_idleSkipCyclesUnchanged = 4;
static int   g_idleSkipMaxSkipSeconds = 44;
static int   g_dischargeResetMargin = 20;
static int   g_dischargeFixed = 0;
// gridReverse-Modus: 0 = dynamic (bei allen voll -> 2, wieder Luft -> 1), 1 = immer 1, 2 = immer 2
static int   g_gridReverseMode = 0;

static const bool FORCE_DRY_RUN = true;   // <<< alles im dry-run

// abgeleitet (wie controller.js)
static int JUMP_THRESHOLD = 36;
static float JUMP_FACTOR = 0.9f;
static int CONCENTRATE_HOLD_CYCLES = 27;
static int IDLE_SKIP_CYCLES = 10;
static const int STANDBY_HOLD_CYCLES = 15;

// ---------------------------------------------------------------- Zustand
struct DevState {
  bool available = false;
  int soc = 0, socLimit = -1, socStatus = -1, acMode = -1;
  int outputLimit = -1;      // zuletzt gesetzter (signed) Wert
  int zenPower = 0;
  int gridReverse = -1;
  int offGrid = 0;
  int solarIn = 0;
  int packIn = 0, packOut = 0, home = 0, gridIn = 0;
  int socSet = 0, minSocHw = 0, gridOffModeHw = 0, heatState = 0, isError = 0, temp = 0;
  int inputLimitHw = 0;
  int smartMode = 1;
  bool dischargeLocked = false;
  int reversalHoldCount = 0, standbyHoldCount = 0;
  int realDirection = -1;   // -1 unbekannt, sonst acMode
  bool maxSocLogged = false;
  bool minSocUnread = false;
  // Geraete ohne Akku (reine Wechselrichter) melden kein electricLevel -> nicht als offline werten
  bool hasLevel = false;          // electricLevel wurde mindestens einmal gemeldet (Akku-Geraet)
  bool batteryless = false;       // dauerhaft ohne electricLevel -> als Wechselrichter behandeln
  unsigned long noLevelSince = 0; // Beginn der Reports ohne electricLevel
  char sn[24] = "";
};
static const unsigned long BATTERYLESS_AFTER_MS = 150000UL;   // so lange ohne electricLevel, bevor "kein Akku" gilt
static DevState g_s[NDEV];
struct Plan { int acMode; int outputLimit; int inputLimit; int smartMode; };

static int  g_gridPower = 0;
static bool g_gridOnline = false;
static float g_smOut = 0, g_smCh = 0;
static bool  g_smOutInit = false, g_smChInit = false;
static int  g_idleUnchangedCount = 0, g_idleSkipRemaining = 0;
static bool g_idleSkipActiveThisCycle = false;
static bool g_allMaxedLogged = false;
static bool g_socSyncDone = false;

struct ModeState { bool spread = false; int active = -1; int holdCycles = 0; int triggerCycles = 0; };
static ModeState g_modeDis, g_modeChg;

// ---------------------------------------------------------------- Log-Ring
static const int LOG_LINES = 60;
static String g_log[LOG_LINES];
static unsigned long g_logSeq[LOG_LINES];
static unsigned long g_logSeqNext = 0;
static int g_logIdx = 0;
static void logLine(const String& s) {
  g_log[g_logIdx] = s;
  g_logSeq[g_logIdx] = ++g_logSeqNext;
  g_logIdx = (g_logIdx + 1) % LOG_LINES;
  Serial.println(s);
}

// ---------------------------------------------------------------- KVS
static JsonDocument kvsDoc;
static Preferences prefs;
static void kvsLoad() {
  kvsDoc.clear();
  prefs.begin("zc", true);
  String s = prefs.getString("kvsjson", "");
  prefs.end();
  if (s.length()) {
    if (deserializeJson(kvsDoc, s)) { kvsDoc.clear(); kvsDoc.to<JsonObject>(); }
  } else kvsDoc.to<JsonObject>();
}
static void kvsSave() {
  String s; serializeJson(kvsDoc, s);
  prefs.begin("zc", false); prefs.putString("kvsjson", s); prefs.end();
}
static long kvsGetNum(const char* key, long def) {
  if (kvsDoc[key].isNull()) return def;
  return kvsDoc[key].as<long>();
}

// Manuelles Laden: Entladen aus, Laden vom Netz aus, inputLimit > 0 (wie im Watchdog)
static bool isManualActive(int i) {
  DevCfg& c = g_dev[i];
  return (!c.dischargeAllowed && !c.reverse && c.inputLimit > 0);
}
static bool g_manActive[NDEV];
static bool g_manPreDis[NDEV];
static bool g_manPreRev[NDEV];

// KVS-Overrides anwenden (wie readKvsOverrides im controller.js)
static void applyKvsOverrides() {
  if (!g_kvsEnabled) return;
  // Vorzustand merken (fuer Auto-Stop: Rueckkehr aus manuellem Laden)
  bool prevDis[NDEV], prevRev[NDEV];
  for (int i = 0; i < NDEV; i++) { prevDis[i] = g_dev[i].dischargeAllowed; prevRev[i] = g_dev[i].reverse; }
  g_setpoint = (int)kvsGetNum("zdmc_setpoint", g_setpoint);
  g_dischargeResetMargin = (int)kvsGetNum("zdmc_dischargeResetMargin", g_dischargeResetMargin);
  g_dischargeFixed = (int)kvsGetNum("zdmc_dischargeFixed", g_dischargeFixed);
  for (int i = 0; i < NDEV; i++) {
    char k[40];
    snprintf(k, sizeof(k), "zdmc_dev%d_dischargeAllowed", i);
    if (!kvsDoc[k].isNull()) g_dev[i].dischargeAllowed = kvsDoc[k].as<int>() != 0;
    snprintf(k, sizeof(k), "zdmc_dev%d_reverse", i);
    if (!kvsDoc[k].isNull()) g_dev[i].reverse = kvsDoc[k].as<int>() != 0;
    snprintf(k, sizeof(k), "zdmc_dev%d_minSoc", i);
    if (!kvsDoc[k].isNull()) g_dev[i].minSoc = kvsDoc[k].as<int>();
    snprintf(k, sizeof(k), "zdmc_dev%d_inputLimit", i);
    if (!kvsDoc[k].isNull()) g_dev[i].inputLimit = kvsDoc[k].as<int>();
    snprintf(k, sizeof(k), "zdmc_dev%d_gridOffMode", i);
    if (!kvsDoc[k].isNull()) g_dev[i].gridOffMode = kvsDoc[k].as<int>();
  }
  // Uebergaenge in/aus manuellem Laden erkennen (Vorzustand merken)
  for (int i = 0; i < NDEV; i++) {
    bool man = isManualActive(i);
    if (man && !g_manActive[i]) { g_manPreDis[i] = prevDis[i]; g_manPreRev[i] = prevRev[i]; }
    g_manActive[i] = man;
  }
}

// ---------------------------------------------------------------- Watchdog + Benachrichtigungen
// Port von zendash_watch_mini.js: Offline-Alarm, Akku voll/entladen, Temperatur,
// Heizung an, Zellspannung (minVol) + Entladesperre, lastFull / "seit N Tagen
// nicht voll", Morgen-/Abend-Digest (NTP, Sonnenauf-/untergang).

struct WdCfg {
  bool  enabled = true;
  int   vollSchwelle = 99;      // ab hier "Akku voll"-Meldung
  int   entladeReset = 90;      // darunter Meldung wieder scharf
  float minVoltWarn = 2.9f;     // Zellspannung (V) -> Warnung + Entladesperre
  float minVoltReset = 3.1f;
  float tempWarn = 45.0f;       // hyperTmp (C)
  float tempReset = 30.0f;
  int   offlineAlarmMin = 10;
  int   sunriseOffsetMin = 0;
  int   sunsetOffsetMin = 0;
  int   notFullDays = 20;
};
static WdCfg g_wd;

// Benachrichtigungen (wie CONFIG.notify im Watchdog-Script)
static const bool  NOTIFY_ENABLED = false;            // true = Meldungen senden
static const char* NOTIFY_TYP = "WHATSAPP";           // WHATSAPP | SIGNAL | WEBHOOK
static const char* NOTIFY_PHONE = "<PHONE>";          // CallMeBot (WHATSAPP/SIGNAL)
static const char* NOTIFY_APIKEY = "<APIKEY>";
static const char* NOTIFY_WEBHOOK_URL = "http://<IP-ADRESSE>:8123/api/webhook/<deine-webhook-id>";
// Optional: PEM der CA fuer HTTPS-Benachrichtigungen. Leer = wie bisher ohne Pruefung (setInsecure).
static const char* NOTIFY_CA_CERT = "";
static const int   NOTIFY_MAX_LEN = 900;
static const int   NOTIFY_TIMEOUT_MS = 4000;
static const int   NOTIFY_QUEUE_MAX = 8;

static const int MAX_PACKS = 8;   // Akkupacks pro Geraet (Hyper: bis 4, Reserve)
struct WdState {
  bool offlineMsg = false, vollMsg = false, tempMsg = false, heatMsg = false, notFullMsg = false;
  unsigned long failSince = 0, heatOffSince = 0;
  char failReason[24] = "";
  long lastFull = 0;                    // Datum YYYYMMDD der letzten Vollladung
  int  packMinVol[MAX_PACKS];           // Rohwert (100 = 1.00 V), 0 = unbekannt
  int  packTemp[MAX_PACKS];             // C, 0 = unbekannt
  int  packTempLow = 0;                 // C, 0 = unbekannt
  bool lowVoltSent[MAX_PACKS];
  int  lowVoltCount = 0;
};
static WdState g_wdS[NDEV];

static long dateNumToDays(long d) {
  struct tm t = {};
  t.tm_year = (int)(d / 10000) - 1900;
  t.tm_mon = (int)((d / 100) % 100) - 1;
  t.tm_mday = (int)(d % 100);
  t.tm_hour = 12;
  t.tm_isdst = -1;
  time_t tt = mktime(&t);
  return (long)(tt / 86400);
}
static long todayNum() {
  struct tm t;
  if (!getLocalTime(&t, 0)) return 0;
  if (t.tm_year + 1900 < 2024) return 0;
  return (long)(t.tm_year + 1900) * 10000 + (t.tm_mon + 1) * 100 + t.tm_mday;
}
static String urlEncodeSimple(const String& s) {
  // URL-Kodierung inkl. UTF-8 (Emojis/Umlaute werden zu %XX-Prozentfolgen)
  static const char* hex = "0123456789ABCDEF";
  String o;
  o.reserve(s.length() * 2);
  for (unsigned int i = 0; i < s.length(); i++) {
    unsigned char c = (unsigned char)s[i];
    if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
        || c == '-' || c == '_' || c == '.' || c == '~') {
      o += (char)c;
    } else {
      o += '%';
      o += hex[(c >> 4) & 0xF];
      o += hex[c & 0xF];
    }
  }
  return o;
}
static String jsonEscape(const String& s) {
  String o;
  for (unsigned int i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c == '"') o += "\\\"";
    else if (c == '\\') o += "\\\\";
    else if (c == '\n') o += "\\n";
    else if (c == '\r') o += "";
    else o += c;
  }
  return o;
}
// Benachrichtigungen: einreihen (nie mitten im Regel-Zyklus senden)
static String g_notifyQ[NOTIFY_QUEUE_MAX];
static int g_notifyQn = 0;

static void notifySendNow(const String& msg) {
  String m = msg;
  if ((int)m.length() > NOTIFY_MAX_LEN) m = m.substring(0, NOTIFY_MAX_LEN - 15) + "...(gekuerzt)";
  bool haveCa = String(NOTIFY_CA_CERT).length() > 0;
  if (String(NOTIFY_TYP) == "WEBHOOK") {
    HTTPClient http;
    http.setTimeout(NOTIFY_TIMEOUT_MS);
    if (String(NOTIFY_WEBHOOK_URL).startsWith("https://")) {
      WiFiClientSecure client;
      if (haveCa) client.setCACert(NOTIFY_CA_CERT); else client.setInsecure();
      if (!http.begin(client, NOTIFY_WEBHOOK_URL)) return;
      http.addHeader("Content-Type", "application/json");
      http.POST(String("{\"message\":\"") + jsonEscape(m) + "\"}");
      http.end();
      return;
    }
    if (!http.begin(NOTIFY_WEBHOOK_URL)) return;
    http.addHeader("Content-Type", "application/json");
    http.POST(String("{\"message\":\"") + jsonEscape(m) + "\"}");
    http.end();
  } else {
    WiFiClientSecure client;
    if (haveCa) client.setCACert(NOTIFY_CA_CERT); else client.setInsecure();
    String url = String("https://api.callmebot.com/")
               + (String(NOTIFY_TYP) == "SIGNAL" ? "signal/send.php?phone=" : "whatsapp.php?phone=")
               + NOTIFY_PHONE + "&apikey=" + NOTIFY_APIKEY + "&text=" + urlEncodeSimple(m);
    HTTPClient http;
    http.setTimeout(NOTIFY_TIMEOUT_MS);
    if (!http.begin(client, url)) return;
    http.GET();
    http.end();
  }
}

static void notifyMsg(const String& msg) {
  logLine(String("[Meldung] ") + msg);
  if (!NOTIFY_ENABLED) return;
  if (g_notifyQn >= NOTIFY_QUEUE_MAX) {
    for (int i = 1; i < NOTIFY_QUEUE_MAX; i++) g_notifyQ[i - 1] = g_notifyQ[i];
    g_notifyQn = NOTIFY_QUEUE_MAX - 1;
    logLine("[Meldung] Warteschlange voll - aelteste Meldung verworfen");
  }
  g_notifyQ[g_notifyQn++] = msg;
}

// im loop() aufrufen, wenn gerade kein Zyklus laeuft (Fenster zwischen den Zyklen)
static void notifyPump() {
  if (!NOTIFY_ENABLED || g_notifyQn == 0) return;
  unsigned long since = millis() - g_lastCycle;
  if (since < 300UL) return;
  if (since + 1500UL >= (unsigned long)g_interval) return;
  String m = g_notifyQ[0];
  for (int i = 1; i < g_notifyQn; i++) g_notifyQ[i - 1] = g_notifyQ[i];
  g_notifyQn--;
  notifySendNow(m);
}

// kleinste Zellspannung / niedrigste Pack-Temperatur aus dem Report-Body
static int jsonFindInt(const String& s, int from, const char* name) {
  String key = String("\"") + name + "\":";
  int p = s.indexOf(key, from);
  if (p < 0) return -9999;
  p += key.length();
  while (p < (int)s.length() && (s[p] == ' ' || s[p] == '\t')) p++;
  bool neg = false;
  if (p < (int)s.length() && s[p] == '-') { neg = true; p++; }
  int v = 0; bool any = false;
  while (p < (int)s.length() && s[p] >= '0' && s[p] <= '9') { v = v * 10 + (s[p] - '0'); p++; any = true; }
  return any ? (neg ? -v : v) : -9999;
}
static void wdParsePacks(int idx, const String& body) {
  WdState& w = g_wdS[idx];
  for (int p = 0; p < MAX_PACKS; p++) w.packMinVol[p] = 0;
  for (int p = 0; p < MAX_PACKS; p++) w.packTemp[p] = 0;
  w.packTempLow = 0;
  int pos = body.indexOf("\"packData\"");
  if (pos < 0) return;
  int end = body.indexOf(']', pos);
  if (end < 0) end = body.length();
  int i = pos;
  int pk = 0;
  while (pk < MAX_PACKS) {
    int a = body.indexOf('{', i);
    if (a < 0 || a >= end) break;
    int b = body.indexOf('}', a);
    if (b < 0 || b > end) break;
    String obj = body.substring(a, b + 1);
    int mv = jsonFindInt(obj, 0, "minVol");
    if (mv > 0) w.packMinVol[pk] = mv;
    int mt = jsonFindInt(obj, 0, "maxTemp");
    if (mt > 500) {
      int tc = (mt - 2731) / 10;
      w.packTemp[pk] = tc;
      if (w.packTempLow == 0 || tc < w.packTempLow) w.packTempLow = tc;
    }
    pk++;
    i = b + 1;
  }
}
static void kvsSetNum(const char* key, long val) {
  kvsDoc[key] = val;
  kvsSave();
}
static void wdLockDischarge(int i) {
  DevCfg& c = g_dev[i];
  if (!c.dischargeAllowed) return;
  c.dischargeAllowed = false;
  char k[40];
  snprintf(k, sizeof(k), "zdmc_dev%d_dischargeAllowed", i);
  kvsSetNum(k, 0);
  logLine(String("  ") + c.label + ": Entladesperre gesetzt (Zellspannung niedrig)");
}
static void wdOnReport(int idx, const String& body) {
  wdParsePacks(idx, body);
  DevCfg& c = g_dev[idx]; DevState& s = g_s[idx]; WdState& w = g_wdS[idx];
  // Zellspannung: Meldung + Entladesperre
  bool anyLow = false;
  for (int p = 0; p < MAX_PACKS; p++) {
    int mv = w.packMinVol[p];
    if (mv <= 0) continue;
    float v = mv / 100.0f;
    if (mv < (int)lroundf(g_wd.minVoltWarn * 100.0f) && !w.lowVoltSent[p]) {
      w.lowVoltSent[p] = true; w.lowVoltCount++;
      notifyMsg(String("⚠️ ") + c.label + " Zelle " + String(p + 1) + " nur " + String(v, 2) + "V");
      anyLow = true;
    } else if (mv > (int)lroundf(g_wd.minVoltReset * 100.0f) && w.lowVoltSent[p]) {
      w.lowVoltSent[p] = false;
      if (w.lowVoltCount > 0) w.lowVoltCount--;
    }
  }
  if (anyLow) wdLockDischarge(idx);
  // lastFull: bei 100 % Datum in KVS merken
  if (s.soc == 100) {
    long today = todayNum();
    if (today && w.lastFull != today) {
      w.lastFull = today;
      char k[40];
      snprintf(k, sizeof(k), "zdmc_dev%d_lastFull", idx);
      kvsSetNum(k, today);
      logLine(String("  ") + c.label + ": Vollladung (100 %) am " + String(today) + " gespeichert.");
    }
  }
}
static void wdCheckHub(int i, bool ok) {
  if (!g_wd.enabled) return;
  DevCfg& c = g_dev[i]; DevState& s = g_s[i]; WdState& w = g_wdS[i];
  unsigned long now = millis();
  if (!ok) {
    if (w.failSince == 0) {
      w.failSince = now;
      strncpy(w.failReason, "nicht erreichbar", sizeof(w.failReason) - 1);
      w.failReason[sizeof(w.failReason) - 1] = 0;
      w.heatOffSince = 0;
    }
    unsigned long mins = (now - w.failSince) / 60000UL;
    if (!w.offlineMsg && mins >= (unsigned long)g_wd.offlineAlarmMin) {
      w.offlineMsg = true;
      notifyMsg(String("❌ ") + c.label + ": " + w.failReason + " seit " + String(mins) + " min");
    }
    return;
  }
  if (w.failSince != 0) {
    if (w.offlineMsg) notifyMsg(String("✅ ") + c.label + ": wieder erreichbar");
    w.failSince = 0; w.failReason[0] = 0; w.offlineMsg = false;
  }
  if (s.soc >= g_wd.vollSchwelle && !w.vollMsg) {
    w.vollMsg = true;
    notifyMsg(String("🔋 ") + c.label + " voll (" + String(s.soc) + "%)");
  } else if (s.soc < g_wd.entladeReset) {
    w.vollMsg = false;
  }
  if (s.temp > 0) {
    float ht = (s.temp - 2731) / 10.0f;
    if (ht > g_wd.tempWarn) {
      if (!w.tempMsg) {
        w.tempMsg = true;
        notifyMsg(String("🔥 ") + c.label + " Temp hoch: " + String(ht, 1) + "C");
      }
    } else if (ht < g_wd.tempReset) {
      w.tempMsg = false;
    }
  }
  if (s.heatState == 1) {
    if (!w.heatMsg) {
      w.heatMsg = true;
      notifyMsg(String("♨️ ") + c.label + ": Heizung an");
    }
    w.heatOffSince = 0;
  } else if (s.heatState == 0 && w.heatMsg) {
    if (w.heatOffSince == 0) w.heatOffSince = now;
    else if (now - w.heatOffSince >= 30UL * 60000UL) { w.heatMsg = false; w.heatOffSince = 0; }
  } else {
    w.heatOffSince = 0;
  }
}
static void wdCheckNotFull() {
  long today = todayNum();
  if (!today) return;
  for (int i = 0; i < NDEV; i++) {
    WdState& w = g_wdS[i];
    if (w.lastFull <= 0) continue;
    long days = dateNumToDays(today) - dateNumToDays(w.lastFull);
    if (days >= g_wd.notFullDays) {
      if (!w.notFullMsg) {
        w.notFullMsg = true;
        notifyMsg(String("⚠️ ") + g_dev[i].label + " seit " + String(days) + " Tagen nicht voll");
      }
    } else {
      w.notFullMsg = false;
    }
  }
}
static String wdDeviceValues(int i) {
  DevState& s = g_s[i]; WdState& w = g_wdS[i];
  if (!s.available) return "n/a";
  String r = String(s.soc) + "%, Hub ";
  r += (s.temp > 0 ? String((s.temp - 2731) / 10.0f, 1) + "C" : String("n/a"));
  r += ", Pack " + (w.packTempLow > 0 ? String(w.packTempLow) + "C" : String("n/a"));
  r += ", " + (w.packMinVol[0] > 0 ? String(w.packMinVol[0] / 100.0f, 2) + "V" : String("n/a"));
  return r;
}
static void wdSendDigest(bool sunset) {
  String msg = sunset ? String("🌇 Abend-Update:") : String("🌅 Morgen-Update:");
  for (int i = 0; i < NDEV; i++) {
    String lbl = String(g_dev[i].label);
    if (lbl.length() > 12) lbl = lbl.substring(0, 12);
    msg += "\n" + lbl + ": " + wdDeviceValues(i);
  }
  notifyMsg(msg);
  if (!sunset) wdCheckNotFull();
}
// Sonnenauf-/untergang (NOAA-Naeherung) in lokalen Minuten
static bool sunTimes(struct tm& t, float& riseMin, float& setMin) {
  int n = t.tm_yday + 1;
  float gamma = 2.0f * PI / 365.0f * (n - 1);
  float eqtime = 229.18f * (0.000075f + 0.001868f * cosf(gamma) - 0.032077f * sinf(gamma)
                 - 0.014615f * cosf(2 * gamma) - 0.040849f * sinf(2 * gamma));
  float decl = 0.006918f - 0.399912f * cosf(gamma) + 0.070257f * sinf(gamma)
               - 0.006758f * cosf(2 * gamma) + 0.000907f * sinf(2 * gamma)
               - 0.002697f * cosf(3 * gamma) + 0.00148f * sinf(3 * gamma);
  float latr = LOC_LAT * PI / 180.0f;
  float x = cosf(90.833f * PI / 180.0f) / (cosf(latr) * cosf(decl)) - tanf(latr) * tanf(decl);
  if (x < -1.0f) x = -1.0f;
  if (x > 1.0f) x = 1.0f;
  float ha = acosf(x) * 180.0f / PI;
  float riseUTC = 720.0f - 4.0f * (LOC_LON + ha) - eqtime;
  float setUTC = 720.0f - 4.0f * (LOC_LON - ha) - eqtime;
  time_t now = time(nullptr);
  struct tm lt, gt;
  localtime_r(&now, &lt);
  gmtime_r(&now, &gt);
  int offMin = (lt.tm_hour * 60 + lt.tm_min) - (gt.tm_hour * 60 + gt.tm_min);
  if (offMin > 720) offMin -= 1440;
  else if (offMin < -720) offMin += 1440;
  riseMin = riseUTC + offMin;
  setMin = setUTC + offMin;
  if (riseMin < 0) riseMin += 1440; else if (riseMin >= 1440) riseMin -= 1440;
  if (setMin < 0) setMin += 1440; else if (setMin >= 1440) setMin -= 1440;
  return true;
}
static int g_lastSunriseDay = -1, g_lastSunsetDay = -1;
static bool g_astroInit = false;
static void wdAstroCheck() {
  if (!g_wd.enabled) return;
  struct tm t;
  if (!getLocalTime(&t, 0)) return;
  if (t.tm_year + 1900 < 2024) return;
  float riseMin, setMin;
  if (!sunTimes(t, riseMin, setMin)) return;
  int nowMin = t.tm_hour * 60 + t.tm_min;
  int rise = (int)lroundf(riseMin) + g_wd.sunriseOffsetMin;
  int setv = (int)lroundf(setMin) + g_wd.sunsetOffsetMin;
  if (rise < 0) rise += 1440; else if (rise >= 1440) rise -= 1440;
  if (setv < 0) setv += 1440; else if (setv >= 1440) setv -= 1440;
  if (!g_astroInit) {
    // erster gueltiger Zeitpunkt nach dem Boot: heute faellige Digests NICHT sofort schicken
    g_astroInit = true;
    g_lastSunriseDay = (nowMin < rise) ? (t.tm_yday - 1) : t.tm_yday;
    g_lastSunsetDay  = (nowMin < setv) ? (t.tm_yday - 1) : t.tm_yday;
  }
  if (g_lastSunriseDay != t.tm_yday && nowMin >= rise) { g_lastSunriseDay = t.tm_yday; wdSendDigest(false); }
  if (g_lastSunsetDay != t.tm_yday && nowMin >= setv) { g_lastSunsetDay = t.tm_yday; wdSendDigest(true); }
}
static void wdLoadLastFull() {
  for (int i = 0; i < NDEV; i++) {
    char k[40];
    snprintf(k, sizeof(k), "zdmc_dev%d_lastFull", i);
    if (!kvsDoc[k].isNull()) g_wdS[i].lastFull = kvsDoc[k].as<long>();
  }
}

// ---------------------------------------------------------------- HTTP-Helfer (Geräte)
static bool httpGetString(const char* url, String& out) {
  HTTPClient http;
  http.setTimeout(3000);
  if (!http.begin(url)) return false;
  int code = http.GET();
  if (code != 200) { http.end(); return false; }
  out = http.getString();
  http.end();
  return true;
}

static bool httpPostJson(const char* url, const String& body, int* codeOut) {
  HTTPClient http;
  http.setTimeout(4000);
  if (!http.begin(url)) return false;
  http.addHeader("Content-Type", "application/json");
  int code = http.POST((uint8_t*)body.c_str(), body.length());
  http.end();
  if (codeOut) *codeOut = code;
  return code == 200;
}

// Schreibt properties an ein SolarFlow-Gerät: POST http://<ip>/properties/write
// Body: {"sn":"<sn>","properties":{...}}  (DRY-RUN: nur Log, kein POST)
static bool sendProps(int i, const String& propsJson) {
  DevState& st = g_s[i]; DevCfg& c = g_dev[i];
  if (!st.sn[0]) { logLine(String("  ") + c.label + ": keine Seriennummer - Schreiben uebersprungen"); return false; }
  String body = String("{\"sn\":\"") + st.sn + "\",\"properties\":" + propsJson + "}";
  if (FORCE_DRY_RUN) {
    logLine(String("  ") + c.label + ": [DRYRUN] POST properties/write -> " + propsJson);
    return true;
  }
  char url[128];
  snprintf(url, sizeof(url), "http://%s/properties/write", c.ip);
  int code = 0;
  bool ok = httpPostJson(url, body, &code);
  if (!ok) logLine(String("  ") + c.label + ": Schreiben fehlgeschlagen (HTTP " + code + ")");
  return ok;
}

static bool jsonPath(JsonVariant v, const char* path, float& out) {
  char buf[64];
  strncpy(buf, path, sizeof(buf) - 1); buf[sizeof(buf) - 1] = 0;
  char* tok = strtok(buf, ".");
  JsonVariant cur = v;
  while (tok) {
    cur = cur[tok];
    if (cur.isNull()) return false;
    tok = strtok(NULL, ".");
  }
  out = cur.as<float>();
  return true;
}

static void readGridPower() {
  // (1) beliebiger HTTP-JSON-Zähler, wenn GRID_JSON_URL gesetzt ist
  if (GRID_JSON_URL && GRID_JSON_URL[0]) {
    String body;
    if (!httpGetString(GRID_JSON_URL, body)) { g_gridOnline = false; return; }
    JsonDocument d;
    if (deserializeJson(d, body)) { g_gridOnline = false; return; }
    float val = 0;
    if (!jsonPath(d.as<JsonVariant>(), GRID_JSON_FIELD, val)) { g_gridOnline = false; return; }
    if (GRID_JSON_INVERT) val = -val;
    g_gridPower = (int)lroundf(val);
    g_gridOnline = true;
    return;
  }
  // (2) Shelly 3EM (remote)
  char url[80];
  snprintf(url, sizeof(url), "http://%s/rpc/EM.GetStatus?id=%d", GRID_IP, GRID_EM_ID);
  String body;
  if (!httpGetString(url, body)) { g_gridOnline = false; return; }
  JsonDocument f; f["total_act_power"] = true;
  JsonDocument d;
  if (deserializeJson(d, body, DeserializationOption::Filter(f))) { g_gridOnline = false; return; }
  g_gridPower = (int)lroundf(d["total_act_power"] | 0.0f);
  g_gridOnline = true;
}

static bool readDevice(int idx) {
  DevCfg& c = g_dev[idx]; DevState& s = g_s[idx];
  char url[128];
  snprintf(url, sizeof(url), "http://%s/properties/report", c.ip);
  String body;
  if (!httpGetString(url, body)) { s.available = false; return false; }

  JsonDocument f;
  f["sn"] = true;
  static const char* flds[] = {"electricLevel","socLimit","socStatus","gridReverse","acMode",
       "outputHomePower","gridInputPower","gridOffPower","solarInputPower","heatState",
       "minSoc","socSet","smartMode","hyperTmp","is_error","gridOffMode","inputLimit",
       "packInputPower","outputPackPower"};
  for (auto fld : flds) f["properties"][fld] = true;

  JsonDocument d;
  if (deserializeJson(d, body, DeserializationOption::Filter(f))) { s.available = false; return false; }

  const char* sn = d["sn"] | "";
  if (sn && sn[0]) { strncpy(s.sn, sn, sizeof(s.sn) - 1); s.sn[sizeof(s.sn) - 1] = 0; }

  JsonObject p = d["properties"];
  if (p.isNull()) { s.available = false; return false; }   // kein properties-Objekt = ungueltiger Report
  if (!p["electricLevel"].isNull()) {
    s.soc = p["electricLevel"] | 0; s.hasLevel = true; s.noLevelSince = 0; s.batteryless = false;
  } else if (!s.hasLevel) {
    // Nie ein electricLevel gesehen: Geraet ohne Akku (reiner Wechselrichter). Bleibt erreichbar;
    // nach BATTERYLESS_AFTER_MS gilt es als "voll" (SoC 100 %, socLimit 1): kein Laden, Einspeisung/Durchleitung moeglich.
    if (!s.noLevelSince) s.noLevelSince = millis();
    if (!s.batteryless && millis() - s.noLevelSince >= BATTERYLESS_AFTER_MS) {
      s.batteryless = true; logLine(String("  ") + c.label + ": kein electricLevel - als Geraet ohne Akku (Wechselrichter) behandelt");
    }
    s.soc = s.batteryless ? 100 : 0;
  }   // sonst: Akku-Geraet mit Teil-Report -> letzten SoC behalten
  s.socLimit   = (p["socLimit"].isNull() && s.batteryless) ? 1 : (p["socLimit"] | 0);
  s.socStatus  = p["socStatus"] | 0;
  s.gridReverse = p["gridReverse"] | 0;
  s.acMode     = p["acMode"] | 0;
  s.solarIn    = p["solarInputPower"] | 0;
  s.heatState  = p["heatState"] | 0;
  s.socSet     = p["socSet"] | 0;
  s.minSocHw   = p["minSoc"] | 0;
  s.gridOffModeHw = p["gridOffMode"] | 0;
  s.isError    = p["is_error"] | 0;
  s.temp       = p["hyperTmp"] | 0;
  s.packIn     = p["packInputPower"] | 0;
  s.packOut    = p["outputPackPower"] | 0;
  s.home       = p["outputHomePower"] | 0;
  s.gridIn     = p["gridInputPower"] | 0;
  s.offGrid    = p["gridOffPower"] | 0;
  int acm = s.acMode;
  s.zenPower = (acm == 2) ? (p["outputHomePower"] | 0)
             : (acm == 1) ? -(p["gridInputPower"] | 0) : 0;
  s.available = true;
  wdOnReport(idx, body);
  return true;
}

// ---------------------------------------------------------------- SoC-/Property-Sync
// Schreibt socSet (maxSoc*10), minSoc (+ optional gridReverse) ans Gerät.
static void syncSocLimitsDevice(int i) {
  DevCfg& c = g_dev[i]; DevState& st = g_s[i];
  if (!st.available) return;
  int minS = (int)lroundf(c.minSoc * 10.0f);
  int maxS = (int)lroundf(c.maxSoc * 10.0f);
  if (st.gridReverse == 2) g_allMaxedLogged = true;
  String props = String("{\"socSet\":") + maxS;
  if (!st.minSocUnread) props += String(",\"minSoc\":") + minS;
  if (g_gridReverseMode == 1) props += ",\"gridReverse\":1";
  if (g_gridReverseMode == 2) props += ",\"gridReverse\":2";
  props += "}";
  bool ok = sendProps(i, props);
  if (ok) {
    st.minSocHw = minS; st.socSet = maxS;
    logLine(String("  ") + c.label + ": SoC-Grenzwerte synchronisiert (minSoc " +
            (st.minSocUnread ? String("unveraendert") : String(c.minSoc) + "%") +
            ", maxSoc " + c.maxSoc + "%)");
  } else {
    logLine(String("  ") + c.label + ": SoC-Sync fehlgeschlagen");
  }
}

static void syncSocLimitsAll() {
  logLine("Synchronisiere SoC-Grenzwerte ...");
  for (int i = 0; i < NDEV; i++) syncSocLimitsDevice(i);
}

// minSoc (x10) oder gridOffMode ans Gerät schreiben (nach KVS-Änderung)
static void syncPropDevice(int i, const char* name) {
  DevCfg& c = g_dev[i]; DevState& st = g_s[i];
  if (!st.available) return;
  String props;
  if (strcmp(name, "minSoc") == 0) {
    props = String("{\"minSoc\":") + (int)lroundf(c.minSoc * 10.0f) + "}";
  } else if (strcmp(name, "gridOffMode") == 0) {
    props = String("{\"gridOffMode\":") + c.gridOffMode + "}";
  } else return;
  if (sendProps(i, props)) {
    logLine(String("  ") + c.label + ": " + name + " auf Geraet synchronisiert");
  } else {
    logLine(String("  ") + c.label + ": " + name + "-Sync fehlgeschlagen");
  }
}

// manuelles Laden erzwingen: acMode 1 + inputLimit (wie controller.js)
static void syncInputLimitDevice(int i) {
  DevCfg& c = g_dev[i]; DevState& st = g_s[i];
  if (!st.available) return;
  String props = String("{\"acMode\":1,\"outputLimit\":0,\"inputLimit\":") + c.inputLimit + ",\"smartMode\":1}";
  if (sendProps(i, props)) {
    st.acMode = 1; st.outputLimit = c.inputLimit * -1; st.smartMode = 1;
    logLine(String("  ") + c.label + ": manuelles Laden erzwungen (acMode 1), inputLimit gesetzt: " + c.inputLimit + " W");
  } else {
    logLine(String("  ") + c.label + ": inputLimit-Sync fehlgeschlagen");
  }
}

static void setGridReverseDevice(int i, int val) {
  DevState& st = g_s[i]; DevCfg& c = g_dev[i];
  String props = String("{\"gridReverse\":") + val + "}";
  if (sendProps(i, props)) {
    st.gridReverse = val;
    logLine(String("  ") + c.label + ": gridReverse=" + val + " gesetzt");
  }
}

static void setGridReverseAll(int val) {
  for (int i = 0; i < NDEV; i++) setGridReverseDevice(i, val);
}

static bool allDevicesAtChargeLimit() {
  bool any = false;
  for (int i = 0; i < NDEV; i++) {
    DevState& st = g_s[i];
    if (!st.available) return false;
    any = true;
    if (st.socLimit != 1) return false;
  }
  return any;
}

static bool anyDeviceClearlyBelowMax() {
  for (int i = 0; i < NDEV; i++) {
    DevState& st = g_s[i]; DevCfg& c = g_dev[i];
    if (st.available && st.soc < c.maxSoc - g_chargeResetMargin) return true;
  }
  return false;
}

// dynamic: wenn alle Geräte am Ladelimit (socLimit==1) -> gridReverse=2; wieder Luft -> 1
static void updateGridReverseLock() {
  if (g_gridReverseMode != 0) return;
  if (!g_allMaxedLogged) {
    if (allDevicesAtChargeLimit()) { g_allMaxedLogged = true; setGridReverseAll(2); }
  } else {
    if (anyDeviceClearlyBelowMax()) { g_allMaxedLogged = false; setGridReverseAll(1); }
  }
}

// ---------------------------------------------------------------- Regel-Logik
static int dischargeResetMarginFor(int idx) {
  int m = g_dischargeResetMargin;
  int hi = g_dev[idx].maxSoc - g_dev[idx].minSoc - 11;
  if (m > hi) m = hi;
  if (m < 3) m = 3;
  return m;
}

static void computeDischargeWeights(int weight[], bool active[], const bool bypass[]) {
  for (int i = 0; i < NDEV; i++) {
    DevState& st = g_s[i]; DevCfg& c = g_dev[i];
    if (st.available) {
      if (st.socLimit == 2 || st.soc <= c.minSoc) st.dischargeLocked = true;
      else if (st.soc >= c.minSoc + dischargeResetMarginFor(i)) st.dischargeLocked = false;
    }
    if (!st.available || !c.dischargeAllowed || st.socLimit == 2 || st.dischargeLocked
        || st.socStatus == 1 || (bypass && bypass[i])) { weight[i] = 0; active[i] = false; continue; }
    int a = st.soc - c.minSoc; if (a < 0) a = 0;
    weight[i] = a; active[i] = (a > 0);
  }
}

static void evaluateChargeCapacity(int weight[], bool active[]) {
  for (int i = 0; i < NDEV; i++) {
    DevState& st = g_s[i]; DevCfg& c = g_dev[i];
    if (st.socLimit == 1 || st.socStatus == 1) { weight[i] = 0; active[i] = false; continue; }
    if (!st.available || !c.reverse) { weight[i] = 0; active[i] = false; continue; }
    int s = c.maxSoc - st.soc; if (s < 0) s = 0;
    weight[i] = s; active[i] = (s > 0);
    if (s == 0) { if (!st.maxSocLogged) { logLine(String(c.label) + ": maxSoc erreicht (" + st.soc + "/" + c.maxSoc + "%)"); st.maxSocLogged = true; } }
    else if (st.maxSocLogged) { logLine(String(c.label) + ": unter maxSoc (" + st.soc + "/" + c.maxSoc + "%)"); st.maxSocLogged = false; }
  }
}

// Mode: single<->spread (wie updateMode). power = Betrag, band = concentrateBelow/spreadAbove
static bool updateMode(ModeState& m, int power, int concBelow, int spreadAbove, bool spreadFlag) {
  if (!m.spread) {
    if (power > spreadAbove || spreadFlag) {
      m.triggerCycles++;
      if (m.triggerCycles > 1) { m.triggerCycles = 0; m.holdCycles = 0; return true; }
      return false;
    }
    m.triggerCycles = 0; return false;
  }
  if (power > spreadAbove) { m.holdCycles = 0; return true; }
  if (power < concBelow) {
    m.holdCycles++;
    if (m.holdCycles >= CONCENTRATE_HOLD_CYCLES) { m.holdCycles = 0; return false; }
    return true;
  }
  return true;
}

static int pickStickyDevice(int weight[], bool active[], ModeState& m) {
  if (m.active != -1 && (!active[m.active] || weight[m.active] <= 0)) m.active = -1;
  int best = -1, bestW = -1;
  for (int i = 0; i < NDEV; i++) if (active[i] && weight[i] > bestW) { bestW = weight[i]; best = i; }
  if (m.active == -1) { m.active = best; return m.active; }
  if (best == -1 || best == m.active) return m.active;
  int diff = weight[best] - weight[m.active];
  if (diff >= g_socMargin) { logLine(String("Ausgleich -> ") + g_dev[best].label + " (+" + diff + "%)"); m.active = best; }
  return m.active;
}

static void waterFillDischarge(int total, int weight[], bool active[], int out[]) {
  for (int i = 0; i < NDEV; i++) out[i] = 0;
  int remain = total, loops = 0;
  while (remain > 0 && loops <= NDEV) {
    loops++;
    int sum = 0; for (int i = 0; i < NDEV; i++) if (active[i]) sum += weight[i];
    if (sum <= 0) break;
    bool capped = false;
    for (int i = 0; i < NDEV; i++) {
      if (!active[i]) continue;
      int r = remain * weight[i] / sum;
      if (r >= g_dev[i].maxOutput) { out[i] = g_dev[i].maxOutput; remain -= g_dev[i].maxOutput; active[i] = false; capped = true; }
    }
    if (!capped) { for (int i = 0; i < NDEV; i++) if (active[i]) out[i] = remain * weight[i] / sum; remain = 0; }
  }
  for (int i = 0; i < NDEV; i++) {
    int t = out[i];
    if (t < g_dischargeStopPower) t = 0;
    out[i] = t;
  }
}

static void waterFillCharge(int total, int weight[], bool active[], int out[]) {
  int need = -total;   // total ist negativ
  for (int i = 0; i < NDEV; i++) out[i] = 0;
  int remain = need, loops = 0;
  while (remain > 0 && loops <= NDEV) {
    loops++;
    int sum = 0; for (int i = 0; i < NDEV; i++) if (active[i]) sum += weight[i];
    if (sum <= 0) break;
    bool capped = false;
    for (int i = 0; i < NDEV; i++) {
      if (!active[i]) continue;
      int r = remain * weight[i] / sum;
      if (r >= g_dev[i].maxInputPower) { out[i] = g_dev[i].maxInputPower; remain -= g_dev[i].maxInputPower; active[i] = false; capped = true; }
    }
    if (!capped) { for (int i = 0; i < NDEV; i++) if (active[i]) out[i] = remain * weight[i] / sum; remain = 0; }
  }
  for (int i = 0; i < NDEV; i++) {
    int t = out[i];
    if (t < g_reverseStopPower) t = 0;
    out[i] = (t > 0) ? -t : 0;
  }
}

static void distributeDischarge(int power, const bool bypass[], int out[]) {
  int weight[NDEV]; bool active[NDEV];
  computeDischargeWeights(weight, active, bypass);
  int prev = g_modeDis.active;
  bool spreadFlag = (prev != -1 && power > g_dev[prev].maxOutput);
  g_modeDis.spread = updateMode(g_modeDis, power, g_disChargeBelow, g_disSpreadAbove, spreadFlag);
  if (!g_modeDis.spread) {
    int idx = pickStickyDevice(weight, active, g_modeDis);
    for (int i = 0; i < NDEV; i++) out[i] = 0;
    if (idx == -1) return;
    int a = (int)lroundf((float)power);
    if (a > g_dev[idx].maxOutput) a = g_dev[idx].maxOutput;
    if (a < g_dischargeStopPower) a = 0;
    out[idx] = a;
    return;
  }
  waterFillDischarge(power, weight, active, out);
}

static void distributeCharge(int power, int out[]) {
  int weight[NDEV]; bool active[NDEV];
  evaluateChargeCapacity(weight, active);
  int need = -power;
  int prev = g_modeChg.active;
  bool spreadFlag = (prev != -1 && need > g_dev[prev].maxInputPower);
  g_modeChg.spread = updateMode(g_modeChg, need, g_chgConcentrateBelow, g_chgSpreadAbove, spreadFlag);
  if (!g_modeChg.spread) {
    int idx = pickStickyDevice(weight, active, g_modeChg);
    for (int i = 0; i < NDEV; i++) out[i] = 0;
    if (idx == -1) return;
    int a = (int)lroundf((float)need);
    if (a > g_dev[idx].maxInputPower) a = g_dev[idx].maxInputPower;
    if (a < g_reverseStopPower) a = 0;
    out[idx] = (a > 0) ? -a : 0;
    return;
  }
  waterFillCharge(power, weight, active, out);
}

static void applyBypassExcessCorrection(int h[]) {
  int excess = 0;
  for (int i = 0; i < NDEV; i++) {
    DevState& st = g_s[i];
    if (st.available && st.socLimit == 1) { int n = st.zenPower - h[i]; if (n > 0) excess += n; }
  }
  if (excess <= 0) return;
  int sum = 0;
  for (int i = 0; i < NDEV; i++) if (g_s[i].available && g_s[i].socLimit != 1 && h[i] > 0) sum += h[i];
  if (sum <= 0) return;
  for (int i = 0; i < NDEV; i++) {
    if (!g_s[i].available || g_s[i].socLimit == 1 || h[i] <= 0) continue;
    int a = (int)lroundf((float)excess * ((float)h[i] / sum));
    h[i] -= a;
    if (h[i] < g_dischargeStopPower) h[i] = 0;
  }
  logLine("Bypass-Korrektur: " + String(excess) + " W umverteilt");
}

static void planWrite(int e, Plan& p) {
  if (e == 0) { p.acMode = 1; p.outputLimit = 0; p.inputLimit = 0; p.smartMode = 1; }
  else if (e > 0) { p.acMode = 2; p.outputLimit = e; p.inputLimit = 0; p.smartMode = 1; }
  else { p.acMode = 1; p.outputLimit = 0; p.inputLimit = -e; p.smartMode = 1; }
}
static int planSignedPower(const Plan& p) { return (p.acMode == 2) ? p.outputLimit : -p.inputLimit; }

static void enforceDirectionCooldown(Plan& p, int idx) {
  if (g_directionChangeHoldCycles <= 0) return;
  DevState& st = g_s[idx];
  if (p.outputLimit == 0 && p.inputLimit == 0) { st.reversalHoldCount = 0; return; }
  if (st.realDirection == -1 || st.realDirection == p.acMode) { st.reversalHoldCount = 0; return; }
  st.reversalHoldCount++;
  if (st.reversalHoldCount > g_directionChangeHoldCycles) return;
  p.acMode = 1; p.outputLimit = 0; p.inputLimit = 0; p.smartMode = 1;
}
static void resolveStandbySmartMode(Plan& p, int idx) {
  DevState& st = g_s[idx];
  bool isIdle = (p.outputLimit == 0 && p.inputLimit == 0);
  if (!isIdle || !g_standbySmartModeZero) { st.standbyHoldCount = 0; return; }
  st.standbyHoldCount++;
  if (st.standbyHoldCount >= STANDBY_HOLD_CYCLES) p.smartMode = 0;
}

// applyOutputs — im DRY-RUN: nur planen + loggen, NIE schreiben
// sonst: Plan an das Gerät schreiben (POST properties/write), aber nur wenn
// sich acMode/outputLimit/smartMode außerhalb der Hysterese geändert haben.
static void applyOutputs(const int targets[]) {
  for (int i = 0; i < NDEV; i++) {
    DevState& st = g_s[i]; DevCfg& c = g_dev[i];
    if (!c.dischargeAllowed && !c.reverse && c.inputLimit > 0) {
      // wie Controller 5.4.3: Zeile wie die normale Statuszeile, damit SOC und Ist auch beim manuellen Laden im Log stehen
      logLine(String("  ") + c.label + ": SOC " + (st.available ? String(st.soc) + "%" : String("n/a"))
              + " | socL " + st.socLimit + " | gridR " + (st.gridReverse < 0 ? String("n/a") : String(st.gridReverse))
              + " | Ist " + st.zenPower + " W | Soll " + (-c.inputLimit) + " W | acMode 1 (Import/Idle) (manuelles Laden)");
      continue;
    }
    Plan p;
    planWrite(targets[i], p);
    enforceDirectionCooldown(p, i);
    resolveStandbySmartMode(p, i);
    int signedPow = planSignedPower(p);
    String line = String("  ") + c.label + ": SOC " + (st.available ? String(st.soc) + "%" : String("n/a"))
                  + " | socL " + st.socLimit + " | gridR " + (st.gridReverse < 0 ? String("n/a") : String(st.gridReverse))
                  + " | Ist " + st.zenPower + " W | Soll " + targets[i] + " W"
                  + " | acMode " + p.acMode + " (" + (p.acMode == 2 ? "Export" : "Import/Idle") + ")"
                  + (p.outputLimit == 0 && p.inputLimit == 0 ? " [Standby]" : "");
    if (FORCE_DRY_RUN) {
      logLine(line + " [DRYRUN - wird nicht geschrieben]");
      // Realrichtung/dryRun-State wie im Shelly-DryRun nachführen (ohne Schreiben)
      st.realDirection = p.acMode;
      st.acMode = p.acMode;
      st.outputLimit = signedPow;
      st.smartMode = p.smartMode;
      continue;
    }
    // Echter Betrieb: Hysterese-/Richtungswechsel-Filter wie in controller.js
    bool needWrite = !(st.outputLimit != -1 && abs(signedPow - st.outputLimit) < g_hysteresis
                       && st.acMode == p.acMode && st.smartMode == p.smartMode);
    if (!st.available) { logLine(line + " [nicht erreichbar - kein Schreiben]"); continue; }
    if (!needWrite) continue;
    String props = String("{\"acMode\":") + p.acMode
                 + ",\"outputLimit\":" + p.outputLimit
                 + ",\"inputLimit\":" + p.inputLimit
                 + ",\"smartMode\":" + p.smartMode + "}";
    if (sendProps(i, props)) {
      st.realDirection = p.acMode;
      st.acMode = p.acMode;
      st.outputLimit = signedPow;
      st.smartMode = p.smartMode;
      logLine(line + " -> gesetzt");
    } else {
      logLine(line + " -> Schreiben fehlgeschlagen");
    }
  }
}

static void calculate() {
  int sumZen = 0, sumRev = 0, availCount = 0;
  bool anyDischargingNow = false;
  bool seenIp[NDEV];
  for (int i = 0; i < NDEV; i++) seenIp[i] = false;
  for (int i = 0; i < NDEV; i++) {
    DevState& st = g_s[i]; DevCfg& c = g_dev[i];
    if (!st.available) continue;
    // unique-IP-Zählung wie im JS (a[t])
    bool dup = false; for (int j = 0; j < i; j++) if (strcmp(g_dev[j].ip, c.ip) == 0 && st.available) dup = true;
    if (!dup) {
      sumZen += st.zenPower;
      if (c.reverse && st.socLimit != 1) sumRev += st.zenPower;
      if (st.socLimit != 1 && st.zenPower > g_dischargeStopPower) anyDischargingNow = true;
    }
    availCount++;
  }
  if (availCount == 0) { logLine("Kein Geraet erreichbar - Zyklus uebersprungen"); return; }

  updateGridReverseLock();

  int l = (int)lroundf((float)(g_gridPower - g_setpoint + sumZen));
  if (!g_smOutInit) { g_smOut = l; g_smOutInit = true; }
  else { float f = (l < g_smOut - JUMP_THRESHOLD) ? JUMP_FACTOR : g_dampingFactor; g_smOut += f * (l - g_smOut); }
  if (g_smOut < 0) g_smOut = 0;
  int o = (int)lroundf(g_smOut);
  bool fixed = (g_dischargeFixed > 0);
  if (fixed) o = g_dischargeFixed;

  int u = (int)lroundf((float)(g_gridPower - g_setpoint + sumRev));
  if (!g_smChInit) { g_smCh = u; g_smChInit = true; }
  else { float f = (u < g_smCh - JUMP_THRESHOLD) ? JUMP_FACTOR : g_dampingFactor; g_smCh += f * (u - g_smCh); }
  int d = (int)lroundf(g_smCh);

  bool anyReverse = false;
  for (int i = 0; i < NDEV; i++) if (g_dev[i].reverse) anyReverse = true;

  int g[NDEV];
  bool bypass[NDEV];
  for (int i = 0; i < NDEV; i++) { g[i] = 0; bypass[i] = false; }
  if (anyReverse) {
    bool e = (sumRev < 0);
    if (d < 0 && (e || ((!anyDischargingNow || fixed) && d <= -g_reverseStartupPower))) {
      distributeCharge(d, g);
      for (int i = 0; i < NDEV; i++) if (g[i] != 0) bypass[i] = true;
    }
  }
  int h[NDEV];
  bool m = (sumZen > 0);
  if (o >= 0 && (m || o >= g_dischargeStartupPower)) distributeDischarge(o, bypass, h);
  else { for (int i = 0; i < NDEV; i++) h[i] = 0; }
  applyBypassExcessCorrection(h);

  int C[NDEV];
  for (int i = 0; i < NDEV; i++) C[i] = (g[i] != 0) ? g[i] : h[i];

  logLine(String("Netzsaldo: ") + g_gridPower + " W | Ist-Summe: " + sumZen + " W | Regelsignal: " + o
          + (fixed ? " W [FIX]" : " W") + " | Ladekorrektur: " + (d - o) + " W");

  if (g_idleSkipEnabled) {
    bool within = true;
    for (int i = 0; i < NDEV; i++) {
      DevState& st = g_s[i]; if (!st.available) continue;
      if (st.outputLimit == -1 || st.acMode == -1) { within = false; break; }
      int want = (C[i] > 0) ? 2 : 1;
      if (want != st.acMode) { within = false; break; }
      if (abs(C[i] - st.outputLimit) >= g_hysteresis) { within = false; break; }
    }
    if (g_idleSkipActiveThisCycle) {
      if (!within) { g_idleSkipRemaining = 0; g_idleUnchangedCount = 0; }
    } else {
      if (within) { g_idleUnchangedCount++; if (g_idleUnchangedCount >= g_idleSkipCyclesUnchanged) { g_idleSkipRemaining = IDLE_SKIP_CYCLES; g_idleUnchangedCount = 0; } }
      else g_idleUnchangedCount = 0;
    }
  }
  applyOutputs(C);
}

// Auto-Stop: manuelles Laden beenden, wenn das Geraet voll meldet (socLimit == 1)
static void checkAutoStop() {
  for (int i = 0; i < NDEV; i++) {
    if (!isManualActive(i)) continue;
    DevState& s = g_s[i];
    if (!s.available || s.socLimit != 1) continue;
    DevCfg& c = g_dev[i];
    bool preDis = g_manPreDis[i];
    bool preRev = g_manPreRev[i];
    c.inputLimit = 0;
    c.dischargeAllowed = preDis;
    c.reverse = preRev;
    char k[40];
    snprintf(k, sizeof(k), "zdmc_dev%d_inputLimit", i);       kvsDoc[k] = 0;
    snprintf(k, sizeof(k), "zdmc_dev%d_dischargeAllowed", i); kvsDoc[k] = preDis ? 1 : 0;
    snprintf(k, sizeof(k), "zdmc_dev%d_reverse", i);          kvsDoc[k] = preRev ? 1 : 0;
    kvsSave();
    g_manActive[i] = false;
    logLine(String("Auto-Stop: ") + c.label + " meldet voll (socLimit=1) - manuelles Laden beendet, zurueck in die Regelung");
    notifyMsg(String("\u2705 ") + c.label + ": manuelles Laden beendet (voll), zurueck in der Regelung");
    // Geraet aus dem manuellen Input nehmen
    sendProps(i, String("{\"acMode\":1,\"outputLimit\":0,\"inputLimit\":0,\"smartMode\":1}"));
    s.acMode = 1; s.outputLimit = 0; s.smartMode = 1;
  }
}

// ---------------------------------------------------------------- Zyklus
static unsigned long g_lastWd = 0;
static void runCycle() {
  if (g_idleSkipEnabled && g_idleSkipRemaining > 0) {
    g_idleSkipRemaining--;
    g_idleSkipActiveThisCycle = true;
    readGridPower();
    calculate();
    return;
  }
  g_idleSkipActiveThisCycle = false;
  for (int i = 0; i < NDEV; i++) g_s[i].available = false;
  for (int i = 0; i < NDEV; i++) { bool ok = readDevice(i); wdCheckHub(i, ok); }
  checkAutoStop();
  readGridPower();
  calculate();
  if (!g_socSyncDone) { g_socSyncDone = true; syncSocLimitsAll(); }
}

// ---------------------------------------------------------------- HTTP-Server
WebServer server(80);
static void addCors() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Headers", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
}
static void sendJson(int code, const String& b) { server.send(code, "application/json", b); }

static String buildStatus() {
  JsonDocument d;
  JsonObject grid = d["grid"].to<JsonObject>();
  grid["power"] = g_gridPower; grid["online"] = g_gridOnline;
  JsonArray hubs = d["hubs"].to<JsonArray>();
  for (int i = 0; i < NDEV; i++) {
    DevState& s = g_s[i];
    WdState& w = g_wdS[i];
    JsonObject h = hubs.add<JsonObject>();
    h["id"] = i; h["soc"] = s.soc; h["power"] = s.zenPower; h["acMode"] = s.acMode;
    h["socLimit"] = s.socLimit; h["gridReverse"] = s.gridReverse; h["pv"] = s.solarIn;
    int mv = 0;
    for (int p = 0; p < MAX_PACKS; p++) if (w.packMinVol[p] > 0 && (mv == 0 || w.packMinVol[p] < mv)) mv = w.packMinVol[p];
    h["minVol"] = mv; h["online"] = s.available; h["home"] = s.home; h["gridIn"] = s.gridIn;
    h["packIn"] = s.packIn; h["packOut"] = s.packOut;
    h["socSet"] = s.socSet / 10;          // Gerät: 1000 -> 100 %
    h["minSocHw"] = s.minSocHw / 10;      // Gerät: 450 -> 45 %
    h["temp"] = (s.temp - 2731) / 10;     // hyperTmp 2951 -> 22 °C
    h["gridOffModeHw"] = s.gridOffModeHw; h["heatState"] = s.heatState;
    h["packTempLow"] = w.packTempLow; h["isError"] = s.isError;
    JsonArray pa = h["packs"].to<JsonArray>();
    for (int p = 0; p < MAX_PACKS; p++) {
      if (w.packMinVol[p] <= 0) continue;
      JsonArray e = pa.add<JsonArray>();
      if (w.packTemp[p] > 0) e.add(w.packTemp[p]); else e.add(nullptr);
      e.add(w.packMinVol[p]);
    }
    h["offGrid"] = s.offGrid;
  }
  JsonObject mem = d["mem"].to<JsonObject>();
  mem["freeHeap"] = ESP.getFreeHeap();
  mem["minFreeHeap"] = ESP.getMinFreeHeap();
  mem["maxAllocHeap"] = ESP.getMaxAllocHeap();
  mem["heapSize"] = ESP.getHeapSize();
  String out; serializeJson(d, out); return out;
}
static String buildConfig() {
  JsonDocument d;
  d["version"] = "4.9.0"; d["kvs"] = true;
  d["setpoint"] = g_setpoint;
  d["hysteresis"] = g_hysteresis;
  d["dischargeFixed"] = g_dischargeFixed;
  d["dischargeStartupPower"] = g_dischargeStartupPower;
  d["dischargeResetMargin"] = g_dischargeResetMargin;
  JsonObject wd = d["watchdog"].to<JsonObject>();
  wd["enabled"] = g_wd.enabled; wd["minVoltWarn"] = g_wd.minVoltWarn; wd["minVoltReset"] = g_wd.minVoltReset;
  d["kvsHost"] = nullptr;
  JsonArray devs = d["devices"].to<JsonArray>();
  for (int i = 0; i < NDEV; i++) {
    JsonObject o = devs.add<JsonObject>();
    o["id"] = i; o["ip"] = g_dev[i].ip; o["label"] = g_dev[i].label;
    o["minSoc"] = g_dev[i].minSoc; o["maxSoc"] = g_dev[i].maxSoc;
    o["maxOutput"] = g_dev[i].maxOutput; o["maxInputPower"] = g_dev[i].maxInputPower;
    o["inputLimit"] = g_dev[i].inputLimit; o["dischargeAllowed"] = g_dev[i].dischargeAllowed;
    o["reverse"] = g_dev[i].reverse; o["watch"] = true;
    o["gridOffMode"] = nullptr; o["lastFull"] = g_wdS[i].lastFull;
  }
  String out; serializeJson(d, out); return out;
}

static void h_config() { addCors(); if (server.method() == HTTP_OPTIONS) { server.send(204); return; } sendJson(200, buildConfig()); }
static void h_status() { addCors(); if (server.method() == HTTP_OPTIONS) { server.send(204); return; } sendJson(200, buildStatus()); }
static void h_kvs() {
  addCors();
  if (server.method() == HTTP_OPTIONS) { server.send(204); return; }
  // Optionaler Token-Schutz: nur aktiv, wenn ZDMC_KVS_TOKEN (>=16 Zeichen) gesetzt ist
  String kvsToken = ZDMC_KVS_TOKEN;
  if (kvsToken.length() >= 16) {
    String supplied = server.header("Authorization");
    if (supplied.startsWith("Bearer ")) supplied = supplied.substring(7);
    if (!supplied.length() && server.hasArg("token")) supplied = server.arg("token");
    if (!supplied.length() && server.hasHeader("X-ZDMC-Token")) supplied = server.header("X-ZDMC-Token");
    if (supplied != kvsToken) { sendJson(401, "{\"success\":false,\"error\":\"unauthorized\"}"); return; }
  }
  String data = server.arg("data");
  if (!data.length()) { sendJson(400, "{\"success\":false,\"error\":\"missing data param\"}"); return; }
  JsonDocument in;
  if (deserializeJson(in, data)) { sendJson(400, "{\"success\":false,\"error\":\"invalid json\"}"); return; }
  // Validierung wie im Watchdog (Zeitplan/Dashboard verlassen sich darauf, HTTP 400)
  for (JsonPair kv : in.as<JsonObject>()) {
    const char* k = kv.key().c_str();
    if (strncmp(k, "zdmc_", 5) != 0) continue;
    // Allowlist + nur Zahlen (kein String/Boolean/Objekt)
    bool allowed = strcmp(k, "zdmc_setpoint") == 0 ||
                   strcmp(k, "zdmc_dischargeFixed") == 0 ||
                   strcmp(k, "zdmc_dischargeResetMargin") == 0;
    int devIdx = -1;
    if (strncmp(k, "zdmc_dev", 8) == 0) {
      devIdx = atoi(k + 8);
      const char* suffix = strrchr(k, '_');
      allowed = devIdx >= 0 && devIdx < NDEV && suffix &&
                (strcmp(suffix, "_dischargeAllowed") == 0 ||
                 strcmp(suffix, "_reverse") == 0 ||
                 strcmp(suffix, "_minSoc") == 0 ||
                 strcmp(suffix, "_inputLimit") == 0 ||
                 strcmp(suffix, "_gridOffMode") == 0 ||
                 strcmp(suffix, "_lastFull") == 0);
    }
    if (!allowed) { sendJson(400, "{\"success\":false,\"error\":\"key nicht erlaubt\"}"); return; }
    if (!kv.value().is<long>() && !kv.value().is<int>()) {
      sendJson(400, "{\"success\":false,\"error\":\"ungueltiger Werttyp\"}"); return;
    }
    if (strcmp(k, "zdmc_setpoint") == 0) {
      long v = kv.value().as<long>();
      if (v < -10000 || v > 10000) { sendJson(400, "{\"success\":false,\"error\":\"setpoint ausserhalb -10000..10000\"}"); return; }
    } else if (strncmp(k, "zdmc_dev", 8) == 0 && strstr(k, "_dischargeAllowed") != nullptr) {
      long v = kv.value().as<long>();
      if (v != 0 && v != 1) { sendJson(400, "{\"success\":false,\"error\":\"dischargeAllowed muss 0 oder 1 sein\"}"); return; }
    } else if (strncmp(k, "zdmc_dev", 8) == 0 && strstr(k, "_reverse") != nullptr) {
      long v = kv.value().as<long>();
      if (v != 0 && v != 1) { sendJson(400, "{\"success\":false,\"error\":\"reverse muss 0 oder 1 sein\"}"); return; }
    } else if (strncmp(k, "zdmc_dev", 8) == 0 && strstr(k, "_minSoc") != nullptr) {
      long v = kv.value().as<long>();
      if (v < 0 || v > 100) { sendJson(400, "{\"success\":false,\"error\":\"minSoc muss 0..100 sein\"}"); return; }
    } else if (strncmp(k, "zdmc_dev", 8) == 0 && strstr(k, "_inputLimit") != nullptr) {
      long v = kv.value().as<long>();
      if (v < 0 || v > 10000) { sendJson(400, "{\"success\":false,\"error\":\"inputLimit muss 0..10000 sein\"}"); return; }
    }
    if (strcmp(k, "zdmc_dischargeFixed") == 0) {
      long v = kv.value().as<long>();
      if (v != 0 && v < g_dischargeStartupPower) {
        sendJson(400, String("{\"success\":false,\"error\":\"dischargeFixed muss 0 oder >= ") + g_dischargeStartupPower + " sein\"}");
        return;
      }
    } else if (strcmp(k, "zdmc_dischargeResetMargin") == 0) {
      long v = kv.value().as<long>();
      if (!(v >= 3 && v <= 79)) {
        sendJson(400, "{\"success\":false,\"error\":\"dischargeResetMargin muss 3..79 sein\"}");
        return;
      }
    } else if (strncmp(k, "zdmc_dev", 8) == 0 && strlen(k) > 12 && strcmp(k + strlen(k) - 12, "_gridOffMode") == 0) {
      long v = kv.value().as<long>();
      if (!(v == 0 || v == 1 || v == 2)) {
        sendJson(400, "{\"success\":false,\"error\":\"gridOffMode muss 0, 1 oder 2 sein\"}");
        return;
      }
    }
  }
  int n = 0;
  for (JsonPair kv : in.as<JsonObject>()) {
    if (strncmp(kv.key().c_str(), "zdmc_", 5) != 0) continue;
    kvsDoc[kv.key()] = kv.value(); n++;
  }
  if (n) {
    kvsSave();
    applyKvsOverrides();
    // lastFull kam per API -> RAM-Stand (Watchdog) nachziehen
    bool lastFullChanged = false;
    for (JsonPair kv : in.as<JsonObject>()) {
      if (strstr(kv.key().c_str(), "_lastFull") != nullptr) { lastFullChanged = true; break; }
    }
    if (lastFullChanged) wdLoadLastFull();
    // Nur Geraete syncen, deren zdmc_dev<i>_*-Keys sich geaendert haben (nicht alle).
    bool devChanged[NDEV];
    for (int i = 0; i < NDEV; i++) devChanged[i] = false;
    for (JsonPair kv : in.as<JsonObject>()) {
      const char* kk = kv.key().c_str();
      if (strncmp(kk, "zdmc_dev", 8) != 0) continue;
      int idx = atoi(kk + 8);
      if (idx >= 0 && idx < NDEV) devChanged[idx] = true;
    }
    for (int i = 0; i < NDEV; i++) {
      if (!devChanged[i]) continue;
      syncSocLimitsDevice(i);
      // manuelles Laden nur, wenn Entladen UND Laden vom Netz aus sind (wie isManualActive)
      if (isManualActive(i)) syncInputLimitDevice(i);
      else syncPropDevice(i, "gridOffMode");
    }
  }
  sendJson(200, String("{\"success\":true,\"written\":") + n + ",\"changed\":" + n + "}");
  logLine("KVS via API geaendert: " + String(n));
}

// ---------------------------------------------------------------- Diagnose (/bug, /diagnose)
// Bericht fuer Fehlermeldungen (Markdown). Keine Zugangsdaten: nur Version/System/Status, Geraete-Eckdaten und der
// Log-Ausschnitt. IPs werden anonymisiert (IP-1, IP-2, ...), Seriennummern auf die letzten 4 Zeichen gekuerzt.
static bool diagAuthorized() {
  String tok = ZDMC_KVS_TOKEN;
  if (tok.length() < 16) return true;
  String supplied = server.header("Authorization");
  if (supplied.startsWith("Bearer ")) supplied = supplied.substring(7);
  if (!supplied.length() && server.hasArg("token")) supplied = server.arg("token");
  if (!supplied.length() && server.hasHeader("X-ZDMC-Token")) supplied = server.header("X-ZDMC-Token");
  return supplied == tok;
}

static String diagMask(String t) {
  for (int i = 0; i < NDEV; i++) {
    String ip = g_dev[i].ip;
    if (ip.length() > 3) t.replace(ip, String("IP-") + String(i + 1));
    String sn = g_s[i].sn;
    if (sn.length() > 6) t.replace(sn, String("***") + sn.substring(sn.length() - 4));
  }
  String gip = GRID_IP;
  if (gip.length() > 3 && gip.indexOf('<') < 0) t.replace(gip, "IP-Netz");
  return t;
}

static bool diagInteresting(const String& line) {
  String l = line;
  l.toLowerCase();
  static const char* K[] = {"fehler", "error", "warn", "exception", "timeout", "offline", "nicht erreichbar", "getrennt", "refused",
                            "abgelehnt", "fehlgeschlagen", "uebersprungen", "dryrun", "neustart", "unauthorized", "503", "502", "keine seriennummer"};
  for (const char* k : K) if (l.indexOf(k) >= 0) return true;
  return false;
}

static String diagLog(bool all, int n) {
  const String* ls[LOG_LINES];
  int cnt = 0;
  for (int i = 0; i < LOG_LINES; i++) {
    int k = (g_logIdx + i) % LOG_LINES;
    if (g_log[k].length() > 0) ls[cnt++] = &g_log[k];
  }
  bool keep[LOG_LINES];
  for (int i = 0; i < cnt; i++) keep[i] = all;
  if (!all) for (int i = 0; i < cnt; i++) if (diagInteresting(*ls[i])) { keep[i] = true; if (i > 0) keep[i - 1] = true; }
  int sel = 0;
  for (int i = 0; i < cnt; i++) if (keep[i]) sel++;
  int skip = sel > n ? sel - n : 0;
  String out;
  for (int i = 0; i < cnt; i++) {
    if (!keep[i]) continue;
    if (skip > 0) { skip--; continue; }
    out += *ls[i];
    out += "\n";
  }
  return diagMask(out);
}

static void h_bug() {
  if (!diagAuthorized()) { sendJson(401, "{\"error\":\"unauthorized\"}"); return; }
  server.sendHeader("Cache-Control", "no-store");
  server.send_P(200, "text/html; charset=utf-8", BUG_PAGE);
}

static void h_diag() {
  addCors();
  if (!diagAuthorized()) { sendJson(401, "{\"error\":\"unauthorized\"}"); return; }
  if (server.arg("section") == "info") {
    sendJson(200, String("{\"ok\":true,\"version\":\"") + ZDMC_VERSION + "\",\"variant\":\"ESP32\",\"repo\":\"3IUN/zendure-controller\",\"branchWarning\":\"\"}");
    return;
  }
  bool all = server.arg("mode") == "all";
  bool onlyLog = server.arg("section") == "log";
  int n = server.hasArg("n") ? server.arg("n").toInt() : 300;
  if (n < 10) n = 10;
  if (n > LOG_LINES) n = LOG_LINES;
  String o;
  o.reserve(5000);
  if (onlyLog) {
    o = diagLog(all, n);
  } else {
    o += "### Diagnose Zendure-Controller (ESP32)\n\n";
    o += String("- Version: `") + ZDMC_VERSION + "` (ESP32-Firmware)\n";
    o += String("- Chip: ") + ESP.getChipModel() + " rev " + String(ESP.getChipRevision()) + ", " + String(ESP.getCpuFreqMHz()) + " MHz, Flash "
         + String(ESP.getFlashChipSize() / 1048576) + " MB, Firmware " + String(ESP.getSketchSize() / 1024) + " KB\n";
    o += String("- Speicher: Heap frei ") + String(ESP.getFreeHeap() / 1024) + " KB (min " + String(ESP.getMinFreeHeap() / 1024) + " KB, groesster Block "
         + String(ESP.getMaxAllocHeap() / 1024) + " KB)\n";
    unsigned long up = millis() / 1000UL;
    o += String("- Laeuft seit: ") + String(up / 86400UL) + "d " + String((up % 86400UL) / 3600UL) + "h " + String((up % 3600UL) / 60UL) + "m\n";
    o += String("- WLAN: ") + (WiFi.status() == WL_CONNECTED ? "verbunden" : "NICHT verbunden") + ", Signal " + String(WiFi.RSSI()) + " dBm\n";
    o += String("- Betrieb: ") + (FORCE_DRY_RUN ? "**dryRun (schreibt nicht)**" : "scharf") + ", Netzquelle "
         + (String(GRID_JSON_URL).length() ? "http_json" : "Shelly 3EM") + ", Netz " + (g_gridOnline ? "online" : "OFFLINE") + " " + String(g_gridPower) + " W, Meldungen "
         + (NOTIFY_ENABLED ? "an" : "aus") + "\n";
    o += "\n#### Geraete\n";
    for (int i = 0; i < NDEV; i++) {
      const DevState& st = g_s[i];
      String sn = st.sn;
      o += String("- **") + g_dev[i].label + "**: " + (st.available ? "online" : "OFFLINE") + ", SOC " + String(st.soc) + " %, SN "
           + (sn.length() > 4 ? String("***") + sn.substring(sn.length() - 4) : String("?")) + ", acMode " + String(st.acMode) + ", Ausgang "
           + String(st.home) + " W, Netz-Eingang " + String(st.gridIn) + " W, minSoc/maxSoc " + String(g_dev[i].minSoc) + "/" + String(g_dev[i].maxSoc)
           + ", maxOutput " + String(g_dev[i].maxOutput) + " W" + (st.batteryless ? ", ohne Akku" : "") + (st.dischargeLocked ? ", Entladesperre" : "") + "\n";
    }
    String lg = diagLog(all, n);
    int lines = 0;
    for (size_t i = 0; i < lg.length(); i++) if (lg[i] == '\n') lines++;
    o += String("\n#### Log (") + (all ? "letzte Zeilen" : "nur Auffaelliges") + ", " + String(lines) + " Zeilen)\n```\n";
    o += lg.length() ? lg : String("(keine passenden Zeilen)\n");
    o += "```\n";
    o = diagMask(o);
  }
  server.sendHeader("Cache-Control", "no-store");
  if (server.arg("download") == "1") {
    server.sendHeader("Content-Disposition", onlyLog ? "attachment; filename=\"zendure-controller-log.txt\"" : "attachment; filename=\"zendure-controller-diagnose.md\"");
  }
  server.send(200, "text/plain; charset=utf-8", o);
}

static void h_log() {
  // ?since=<seq> -> nur Zeilen mit seq > since; Header X-Log-Seq = aktuelle Sequenz
  unsigned long since = 0;
  if (server.hasArg("since")) since = strtoul(server.arg("since").c_str(), nullptr, 10);
  server.sendHeader("X-Log-Seq", String(g_logSeqNext));
  String out;
  for (int i = 0; i < LOG_LINES; i++) {
    int idx = (g_logIdx + i) % LOG_LINES;
    if (g_log[idx].length() && g_logSeq[idx] > since) out += g_log[idx] + "\n";
  }
  server.send(200, "text/plain; charset=utf-8", out);
}
static void h_root() {
  server.send(200, "text/html",
    "<html><body><h3>Zendure-Controller Arduino (DRY-RUN)</h3><ul>"
    "<li><a href='/script/1/status_api'>status_api</a></li>"
    "<li><a href='/script/1/config_api'>config_api</a></li>"
    "<li><a href='/log'>/log</a></li></ul></body></html>");
}

// ---------------------------------------------------------------- setup/loop
void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.println("\n=== Zendure-Controller Arduino (DRY-RUN) ===");

  JUMP_THRESHOLD = min(3 * g_hysteresis, 50);
  CONCENTRATE_HOLD_CYCLES = max(5, (int)lroundf((float)g_concentrateHoldMinutes * 60000.0f / g_interval));
  IDLE_SKIP_CYCLES = max(3, (int)lroundf((float)g_idleSkipMaxSkipSeconds * 1000.0f / g_interval));

  kvsLoad();
  applyKvsOverrides();
  wdLoadLastFull();

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) { delay(300); Serial.print("."); }
  Serial.println();
  if (WiFi.status() == WL_CONNECTED) { Serial.print("WiFi OK, IP: "); Serial.println(WiFi.localIP()); }

  // NTP (Europe/Berlin) fuer Datum/Zeit (lastFull, Morgen-/Abend-Digest)
  configTzTime("CET-1CEST,M3.5.0,M10.5.0/3", "pool.ntp.org", "time.cloudflare.com", "de.pool.ntp.org");

  server.on("/", h_root);
  server.on("/script/1/config_api", h_config);
  server.on("/script/1/status_api", h_status);
  server.on("/script/1/kvs_set_api", h_kvs);
  server.on("/log", h_log);
  server.on("/bug", h_bug);
  server.on("/diagnose", h_diag);
  server.on("/rpc/Sys.GetConfig", []() {
    String s = String("{\"script\":1,\"cfg_rev\":1,\"location\":{\"lat\":") + String(LOC_LAT, 4) + ",\"lon\":" + String(LOC_LON, 4) + "}}";
    sendJson(200, s);
  });
  server.on("/rpc/Shelly.GetStatus", h_status);
  server.on("/status", h_status);
  server.onNotFound([]() {
    String u = server.uri();
    if (u.endsWith("/config_api")) { h_config(); return; }
    if (u.endsWith("/status_api")) { h_status(); return; }
    if (u.endsWith("/kvs_set_api")) { h_kvs(); return; }
    sendJson(404, "{\"error\":\"not found\"}");
  });
  server.begin();
  Serial.println("WebServer laeuft auf Port 80");
  logLine(String("Zendure-Controller ESP32 ") + ZDMC_VERSION + " gestartet");

  // ---- OTA (WLAN-Update): Pi baut den Sketch und schickt das .bin per espota
  ArduinoOTA.setHostname("zendure-controller");
  ArduinoOTA.setPassword(ZDMC_OTA_PASSWORD);
  ArduinoOTA.onStart([]() { logLine("OTA: Update startet"); });
  ArduinoOTA.onEnd([]() { logLine("OTA: fertig"); });
  ArduinoOTA.onError([](ota_error_t e) { logLine(String("OTA-Fehler: ") + (int)e); });
  ArduinoOTA.begin();
  Serial.print("OTA bereit, Hostname: zendure-controller, IP: "); Serial.println(WiFi.localIP());

  if (NOTIFY_ENABLED) {
    notifyMsg(String("\u2705 zenDash/Watchdog (ESP32) gestartet (") + NDEV + " Geraete, DRY-RUN "
              + (FORCE_DRY_RUN ? "AN" : "AUS") + ")");
  }
}

void loop() {
  server.handleClient();
  ArduinoOTA.handle();
  if (millis() - g_lastWd >= 30000UL) {
    g_lastWd = millis();
    wdAstroCheck();
  }
  if (millis() - g_lastCycle >= (unsigned long)g_interval) {
    g_lastCycle = millis();
    runCycle();
  } else {
    notifyPump();            // Meldungen nur zwischen den Zyklen senden
  }
}
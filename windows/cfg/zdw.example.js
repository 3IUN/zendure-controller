let CONFIG = {
  // ------------------------------------------------------------------
  // GERAETEBLOCK — Reihenfolge identisch zum Controller (gleicher Index i
  // wie "zdmc_dev{i}_..." in der KVS). watch = Watchdog ueberwacht
  // ------------------------------------------------------------------
  devices: [
    {
      ip: "<SOLARFLOW-1-IP>",
      label: "SF2400 (Speicher 1)",
      minSoc: 10,
      maxSoc: 100,
      dischargeAllowed: true,
      reverse: true,
      maxInputPower: 2400,
      maxOutput: 2400,
      inputLimit: 0,
      watch: true
    },
    {
      ip: "<SOLARFLOW-2-IP>",
      label: "SF2400 (Speicher 2)",
      minSoc: 10,
      maxSoc: 100,
      dischargeAllowed: true,
      reverse: true,
      maxInputPower: 2400,
      maxOutput: 2400,
      inputLimit: 0,
      watch: true
    },
    {
      ip: "<SOLARFLOW-3-IP>",
      label: "SF800 Pro2",
      minSoc: 10,
      maxSoc: 100,
      dischargeAllowed: true,
      reverse: true,
      maxInputPower: 1000,
      maxOutput: 800,
      inputLimit: 0,
      watch: true
    }
  ],

  // ------------------------------------------------------------------
  // MODUL API (Dashboard)
  // ------------------------------------------------------------------
  api: {
    enabled: true,
    kvsHost: "local",
    hysteresis: 12,
    dischargeStartupPower: 35,
    gridSource: "remote",
    gridSourceIp: "<SMARTMETER-IP>",
    gridSourceEmId: 0,
    gridSourceUrl: "http://<IP-of-your-meter>/properties/report",
    gridSourceField: "total_power",
    gridSourceInvert: false,
    pollIntervalSec: 8
  },

  // ------------------------------------------------------------------
  // MODUL WATCHDOG — Schwellen: Standard, siehe Doku
  // ------------------------------------------------------------------
  watchdog: {
    enabled: true,
    intervalSec: 120,
    vollSchwelle: 99,
    entladeReset: 90,
    minVoltWarn: 2.9,
    minVoltReset: 3.1,
    tempWarn: 45,
    tempReset: 30,
    offlineAlarmMin: 10,
    sunriseOffset: 0,
    sunsetOffset: 0
  },

  // ------------------------------------------------------------------
  // NACHRICHTEN (beide Module)
  // ------------------------------------------------------------------
  notify: {
    enabled: true,
    typ: "WHATSAPP",
    phone: "<PHONE>",
    apiKey: "<APIKEY>",
    webhookUrl: "http://<IP-ADRESSE>:8123/api/webhook/<deine-webhook-id>",
    maxMessageLength: 900,
    apiEvents: true
  },

  httpTimeout: 5,
  debug: false,

  // ------------------------------------------------------------------
  // RUNTIME — vom Configurator gepflegt (IPs der beiden Shellys), vom
  // Script nicht ausgewertet. Nicht entfernen: beim naechsten Einlesen
  // uebernimmt der Configurator die IPs von hier.
  runtime: {
    ctr_kvs: "<SMARTMETER-IP>",
    apidash_watch: "<SHELLY-WATCHDOG-IP>"
  }
};
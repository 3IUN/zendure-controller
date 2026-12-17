let CONFIG = {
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

      dryRun: false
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

      dryRun: false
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

      dryRun: false
    }
  ],
  // ------------------------------------------------------------------
  // SMARTMETER SECTION
  gridSource: "remote",
  gridSourceIp: "<SMARTMETER-IP>",
  gridSourceEmId: 0,
  gridSourceUrl: "http://<IP-of-your-meter>/properties/report",
  gridSourceField: "total_power",
  gridSourceInvert: false,

  // ------------------------------------------------------------------
  // RULES ENGINE CORE PARAMETERS — im Configurator-Schritt
  // "Regelparameter" festgelegt, siehe Doku Kapitel 4
  setpoint: 0,
  hysteresis: 12,
  dampingFactor: 0.65,

  // ------------------------------------------------------------------
  // Konzentrieren/Verteilen — im Schritt "Regelparameter" festgelegt
  // (Doku Kapitel 7b)
  discharge: {
    concentrateBelow: 780,
    spreadAbove: 1200
  },

  charge: {
    concentrateBelow: 1000,
    spreadAbove: 2400
  },
  concentrateHoldMinutes: 2,

  // ------------------------------------------------------------------
  rebalance: {
    socMargin: 10
  },

  // ------------------------------------------------------------------
  reverseStartupPower: 35,
  reverseStopPower: 15,
  gridReverseMode: "dynamic",
  chargeResetMargin: 10,

  // ------------------------------------------------------------------
  dischargeStartupPower: 35,
  dischargeStopPower: 15,

  // ------------------------------------------------------------------
  interval: 4500,
  errorThreshold: 5,
  directionChangeHoldCycles: 4,
  standbySmartModeZero: false,
  kvsEnabled: true,
  kvsForceReseed: false,
  debug: false,

  // ------------------------------------------------------------------
  // Sparmodus — Standard, siehe Doku Kapitel 6
  idleSkip: {
    enabled: true,
    cyclesUnchanged: 4,
    maxSkipSeconds: 44
  },

  // ------------------------------------------------------------------
  signal: {
    enabled: true,
    typ: "WHATSAPP",
    phone: "<PHONE>",
    apiKey: "<APIKEY>",
    webhookUrl: "http://<IP-ADRESSE>:8123/api/webhook/<deine-webhook-id>"
  },

  // ------------------------------------------------------------------
  // RUNTIME — vom Configurator gepflegt (IPs der beiden Shellys), vom
  // Script nicht ausgewertet. Nicht entfernen: beim naechsten Einlesen
  // uebernimmt der Configurator die IPs von hier.
  runtime: {
    ctr_kvs: "<SMARTMETER-IP>",
    apidash_watch: "<SHELLY-WATCHDOG-IP>"
  }
};
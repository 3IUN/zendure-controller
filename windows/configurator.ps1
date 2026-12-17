# Surfer Multi-Configurator (local helper) unter Windows starten.
#   .\configurator.ps1 -Helper C:\zendure-configurator\zendure_local_helper.py
# Der Helfer kommt aus dem Surfer-Repo:
#   shelly_script/Multiconfigurator/local_helper/zendure_local_helper.py
# (+ die HTML-Datei aus demselben Ordner).
param(
  [string]$Helper = ".\zendure_local_helper.py",
  [int]$Port = 8787,
  [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $Helper)) {
  Write-Host "zendure_local_helper.py nicht gefunden: $Helper"
  Write-Host "Aus surfer1264/Zendure-Stuff holen: shelly_script/Multiconfigurator/local_helper/"
  exit 1
}
if (-not (Get-Command python -ErrorAction SilentlyContinue)) {
  Write-Host "python nicht im PATH - Python 3 installieren: https://python.org"
  exit 1
}

$env:ZENDURE_HELPER_PORT = "$Port"
if (-not $NoBrowser) { Start-Process "http://127.0.0.1:$Port/" }
Write-Host "Starte Configurator-Helfer auf http://127.0.0.1:$Port/ (Host: 127.0.0.1) ..."
python $Helper

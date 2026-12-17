# Zendure-Controller (Node) unter Windows starten.
#   .\run.ps1            -> Port 8080
#   .\run.ps1 -Port 80
param([int]$Port = 8080)

$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

if (-not (Test-Path ".\main.js")) {
  Write-Host "main.js nicht gefunden - dieses Skript in den Controller-Ordner legen (neben main.js)."
  exit 1
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "node nicht im PATH - Node.js installieren: https://nodejs.org"
  exit 1
}

$env:ZDMC_PORT = "$Port"
Write-Host "Starte Zendure-Controller auf Port $Port ..."
node main.js

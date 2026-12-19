# Zendure-Controller als Windows-Dienst installieren (NSSM).
#   Admin-PowerShell:  .\install-service.ps1            (Port 8080)
#                      .\install-service.ps1 -Port 80
#   Entfernen:         nssm stop ZendureController ; nssm remove ZendureController confirm
param([int]$Port = 8080, [string]$Name = "ZendureController", [string]$BindHost = "0.0.0.0", [string]$RpcToken = "")

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

if (-not (Test-Path (Join-Path $root "main.js"))) {
  Write-Host "main.js nicht im Skript-Ordner ($root) - Skript neben main.js legen."
  exit 1
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "node nicht im PATH - Node.js installieren: https://nodejs.org"
  exit 1
}

if (-not (Get-Command nssm -ErrorAction SilentlyContinue)) {
  Write-Host "NSSM nicht gefunden (https://nssm.cc). Alternative ohne NSSM (Aufgabenplanung, Admin):"
  Write-Host ""
  Write-Host "  schtasks /create /tn $Name /tr `"cmd /c cd /d `"$root`" && set ZDMC_PORT=$Port && node main.js`" /sc onstart /ru SYSTEM"
  Write-Host ""
  Write-Host "Oder NSSM installieren und dieses Skript erneut starten."
  exit 1
}

$node = (Get-Command node).Source
& nssm install $Name "$node" "main.js"
& nssm set $Name AppDirectory "$root"
& nssm set $Name AppEnvironmentExtra "ZDMC_PORT=$Port ZDMC_BIND_HOST=$BindHost ZDMC_RPC_TOKEN=$RpcToken"
& nssm set $Name Start SERVICE_AUTO_START
& nssm start $Name

Write-Host "Dienst '$Name' installiert und gestartet (Port $Port)."
Write-Host "Log:  nssm status $Name   bzw. Ereignisanzeige;  Test: http://127.0.0.1:$Port/script/1/status_api"

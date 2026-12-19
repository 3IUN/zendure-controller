# Zendure-Controller (Windows): Update vom Surfer-Manifest.
#   .\update.ps1 -Check    -> nur anzeigen, nichts ändern
#   .\update.ps1           -> controller.js + zendash_watch_mini.js holen,
#                             Prüfsumme (python codehash.py) prüfen, ersetzen, Dienst neu starten
param([switch]$Check)

$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

$manifestUrl = "https://raw.githubusercontent.com/surfer1264/Zendure-Stuff/manifest/versions.json"
$files = [ordered]@{ "zdmc-controller" = "controller.js"; "zdmc-zendash-watch" = "zendash_watch_mini.js" }

try {
  $man = Invoke-RestMethod -Uri $manifestUrl -TimeoutSec 30
} catch {
  Write-Host "Manifest nicht erreichbar (offline?) - Scripts bleiben unveraendert."
  exit 0
}

foreach ($k in $files.Keys) {
  $e = $man.scripts.PSObject.Properties[$k].Value
  if (-not $e) { Write-Host "$k: nicht im Manifest"; continue }
  $out = Join-Path "src" $files[$k]
  $ver = $e.version
  $url = $e.url
  $want = (([string]$e.codeHash) -replace '^sha256:', '').ToLowerInvariant()
  if (-not $want -or $want -notmatch '^[A-Fa-f0-9]{64}$') {
    Write-Host "  keine gueltige SHA256-Pruefsumme im Manifest - Update zurueckgehalten"
    continue
  }
  if ($url -notmatch '^https://raw\.githubusercontent\.com/') {
    Write-Host "  unerlaubte Download-Domain - Update zurueckgehalten"
    continue
  }''

  Write-Host "$k -> $out (Version $ver)"
  if (-not $url) { Write-Host "  keine URL - uebersprungen"; continue }

  $tmp = "$out.tmp"
  try {
    Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing
  } catch {
    Write-Host "  Download fehlgeschlagen - uebersprungen"
    continue
  }

  $have = ((& python (Join-Path $PSScriptRoot "codehash.py") $tmp).Trim()).ToLowerInvariant()
  if ($want -and ($have -ne $want)) {
    Write-Host "  Pruefsumme stimmt nicht - Update zurueckgehalten"
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    continue
  }

  if ($Check) {
    Write-Host "  wuerde uebernehmen ($((Get-Item $tmp).Length) B, verifiziert)"
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
  } else {
    Move-Item -LiteralPath $tmp -Destination $out -Force
    Write-Host "  uebernommen ($((Get-Item $out).Length) B)"
  }
}

if (-not $Check) {
  if (Get-Command nssm -ErrorAction SilentlyContinue) {
    & nssm restart ZendureController
    Write-Host "Dienst neu gestartet."
  } else {
    Write-Host "Dienst bitte neu starten (z. B. Restart-Service ZendureController oder manuell)."
  }
}

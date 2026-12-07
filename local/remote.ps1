#Requires -Version 5.1
<#
Reach Corbot from any computer or phone on your Tailscale network, behind a password.

  local\remote.ps1          set it up: Tailscale, an HTTPS address on your tailnet, the app password
  local\remote.ps1 status   show the address Corbot answers on
  local\remote.ps1 off      make Corbot reachable from this machine only again

Settings (environment): APP_PASSWORD (the password in front of the app), OWNER_EMAIL (who it signs
in), CORBOT_PORT (8787).

The app keeps listening on this machine only; Tailscale publishes it, with a certificate, so phones
and laptops get https:// and the bots' screens load.
#>
param([Parameter(Position = 0)][string]$Command = 'up')
$ErrorActionPreference = 'Stop'

$Port = if ($env:CORBOT_PORT) { $env:CORBOT_PORT } else { '8787' }
$Corbot = Join-Path $PSScriptRoot 'corbot.ps1'

function Step([string]$text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Cyan }

function Get-TailscaleName {
  if (-not (Get-Command tailscale -ErrorAction SilentlyContinue)) { return '' }
  try {
    $status = & tailscale status --json | ConvertFrom-Json
    return ([string]$status.Self.DNSName).TrimEnd('.')
  } catch { return '' }
}

function Write-Settings([string]$url, [string]$password) {
  Step 'writing the address and the password into Corbot'
  $env:APP_URL = $url
  $env:SERVER_URL = $url
  $env:APP_PASSWORD = $password
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Corbot keys
  if ($LASTEXITCODE -ne 0) { throw 'the settings could not be written' }
}

switch ($Command) {
  'up' {
    if (-not (Get-Command tailscale -ErrorAction SilentlyContinue)) {
      Step 'installing Tailscale'
      if (Get-Command winget -ErrorAction SilentlyContinue) {
        & winget install --id tailscale.tailscale -e --accept-package-agreements --accept-source-agreements
      }
      if (-not (Get-Command tailscale -ErrorAction SilentlyContinue)) {
        throw 'Tailscale could not be installed. Download it from https://tailscale.com/download, then run this again.'
      }
    }
    if (-not (Get-TailscaleName)) {
      Step 'connecting this machine to your tailnet'
      Write-Host 'A link opens in your browser: sign in to Tailscale there (create an account if you have none).'
      & tailscale up
    }
    $name = Get-TailscaleName
    if (-not $name) { throw 'Tailscale is connected but did not give this machine a name yet. Try again in a minute.' }

    Step 'publishing Corbot on your tailnet over HTTPS'
    & tailscale serve --bg https / "http://127.0.0.1:$Port"
    if ($LASTEXITCODE -ne 0) { & tailscale serve --bg "http://127.0.0.1:$Port" }
    if ($LASTEXITCODE -ne 0) { throw "Tailscale could not publish port $Port. Is HTTPS switched on for your tailnet?" }

    $password = $env:APP_PASSWORD
    if (-not $password) {
      Step 'choose the password that opens the app'
      $secure = Read-Host -AsSecureString 'Password'
      $password = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
    }
    if (-not $password) { throw 'Corbot needs a password to be reachable from other computers.' }

    $url = "https://$name"
    Write-Settings $url $password
    Write-Host ''
    Write-Host "Corbot answers on $url from any computer or phone on your tailnet."
  }

  'keys' {
    $name = Get-TailscaleName
    if (-not $name) { throw 'no address to write. Run: local\remote.ps1 up' }
    Write-Settings "https://$name" $env:APP_PASSWORD
  }

  'status' {
    $name = Get-TailscaleName
    if ($name) {
      Write-Host "Corbot is published on your tailnet: https://$name"
    } else {
      Write-Host "Corbot is reachable from this machine only: http://localhost:$Port"
    }
  }

  'off' {
    Step 'taking Corbot off your tailnet'
    if (Get-Command tailscale -ErrorAction SilentlyContinue) { & tailscale serve reset | Out-Null }
    Write-Settings "http://localhost:$Port" $env:APP_PASSWORD
    Write-Host "Corbot answers on http://localhost:$Port from this machine only."
  }

  default { throw "unknown command '$Command'. Use: up, status or off." }
}

#Requires -Version 5.1
<#
Run Corbot on Windows: the bots work in a WSL 2 distribution of their own (Ubuntu 24.04), the same
way they work in an LXD container on Linux. Needs Windows 10 21H2 or newer, or Windows 11, with WSL 2.

  local\corbot up        create the distribution and set it up (screens, Chrome, Node, Hermes), then deploy
  local\corbot deploy    build the app and install or upgrade it in the distribution
  local\corbot model     choose the model the main bot runs on (Hermes' own setup)
  local\corbot keys      write the API keys (COMPOSIO_API_KEY, XAI_API_KEY, KILOCODE_API_KEY with
                         CORBOT_PROVIDER and CORBOT_MODEL, ALLOWED_EMAILS) into the installed app
  local\corbot status    what is running
  local\corbot logs      follow the app's and the main agent's logs
  local\corbot shell     a root shell in the distribution
  local\corbot open      start it if needed and open it in the browser
  local\corbot stop | start
  local\corbot destroy   delete the distribution and everything the bots made

Settings (environment): CORBOT_NAME (corbot), CORBOT_PORT (8787), CORBOT_SCREENS (4), CORBOT_SCREEN_SIZE (1440x900),
CORBOT_IMAGE (an Ubuntu 24.04 WSL rootfs: a URL or a local .tar.gz). On first deploy also XAI_API_KEY,
COMPOSIO_API_KEY, ALLOWED_EMAILS, and KILOCODE_API_KEY with CORBOT_PROVIDER and CORBOT_MODEL.
CORBOT_NO_BROWSER=1 keeps `open` from starting a browser.

Nothing installed yet (no WSL)? Double-click install.cmd in the folder above: it sets everything up
and then calls this.
#>
param(
  [Parameter(Position = 0)][string]$Command = ''
)
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'   # wsl.exe answers in UTF-8, not UTF-16

function Setting([string]$name, [string]$default) {
  $v = [Environment]::GetEnvironmentVariable($name)
  if ([string]::IsNullOrEmpty($v)) { return $default }
  return $v
}

$Name    = Setting 'CORBOT_NAME' 'corbot'
$Port    = Setting 'CORBOT_PORT' '8787'
$Screens = Setting 'CORBOT_SCREENS' '4'
$Size    = Setting 'CORBOT_SCREEN_SIZE' '1440x900'
# The Ubuntu rootfs comes in one flavour per processor family: pick the one this PC needs.
$WslArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
$WslFlavour = if ($WslArch -eq 'ARM64') { 'arm64' } else { 'amd64' }
$Image   = Setting 'CORBOT_IMAGE' "https://cloud-images.ubuntu.com/wsl/releases/24.04/current/ubuntu-noble-wsl-$WslFlavour-wsl.rootfs.tar.gz"
$Home_   = Join-Path $env:LOCALAPPDATA "Corbot\$Name"
$Helper  = '/root/corbot-wsl.sh'
$BoxPath = 'PATH=/root/.local/bin:/opt/corbot/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'

# Run a command in the distribution, as root, without a shell in between. Stops on failure.
function Box {
  & wsl.exe -d $Name -u root --exec @args
  if ($LASTEXITCODE -ne 0) { throw "the command failed in the '$Name' distribution: $($args -join ' ')" }
}

function Test-Wsl {
  if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) {
    throw 'WSL is not installed. In an administrator PowerShell run:  wsl --install --no-distribution   then restart Windows.'
  }
  & wsl.exe --status | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw 'WSL 2 is not set up. In an administrator PowerShell run:  wsl --install --no-distribution   then restart Windows.'
  }
  if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -and $env:PROCESSOR_ARCHITECTURE -ne 'ARM64') {
    throw "Corbot needs a 64-bit PC (Intel/AMD or ARM). This one reports $env:PROCESSOR_ARCHITECTURE."
  }
  if ($Name -notmatch '^[A-Za-z0-9._-]+$') { throw "CORBOT_NAME '$Name' may only contain letters, digits, dot, dash and underscore." }
}

function Test-Exists {
  $lines = & wsl.exe -l -q
  if ($LASTEXITCODE -ne 0) { return $false }
  foreach ($l in $lines) {
    if ((("$l") -replace "`0", '').Trim() -eq $Name) { return $true }
  }
  return $false
}

function Assert-Exists {
  if (-not (Test-Exists)) { throw "There is no '$Name' distribution yet. Create it with:  local\corbot up" }
}

# This checkout, as the distribution sees it: C:\src\corbot -> /mnt/c/src/corbot
function Get-Source {
  $root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
  if ($root -notmatch '^([A-Za-z]):\\?(.*)$') {
    throw "Corbot must be on a local drive (C:\...), not at $root. Inside WSL or Linux, use local/corbot."
  }
  $rest = ($Matches[2] -replace '\\', '/').Trim('/')
  $src = '/mnt/' + $Matches[1].ToLower()
  if ($rest) { $src = "$src/$rest" }
  return $src
}

function New-Distro {
  New-Item -ItemType Directory -Force -Path $Home_ | Out-Null
  $tar = $Image
  $downloaded = $false
  if (-not (Test-Path -LiteralPath $Image)) {
    $tar = Join-Path $env:TEMP 'corbot-rootfs.tar.gz'
    Write-Host '== downloading Ubuntu 24.04 (about 350 MB)'
    if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
      & curl.exe -fL --retry 3 -o $tar $Image
      if ($LASTEXITCODE -ne 0) { throw "could not download $Image" }
    } else {
      $ProgressPreference = 'SilentlyContinue'
      Invoke-WebRequest -UseBasicParsing -Uri $Image -OutFile $tar
    }
    $downloaded = $true
  }
  Write-Host "== creating the '$Name' distribution"
  & wsl.exe --import $Name $Home_ $tar --version 2
  if ($LASTEXITCODE -ne 0) { throw 'wsl --import failed' }
  if ($downloaded) { Remove-Item -LiteralPath $tar -Force -ErrorAction SilentlyContinue }
}

function Push-Helper([string]$src) {
  & wsl.exe -d $Name -u root --exec test -f "$src/local/wsl.sh"
  if ($LASTEXITCODE -ne 0) {
    throw "The distribution cannot see this folder at $src. Windows drives must be mounted in WSL (the default)."
  }
  Box install -m 755 "$src/local/wsl.sh" $Helper
  Box sed -i 's/\r$//' $Helper
}

# systemd runs the screens, the agent and the app. It is switched on in /etc/wsl.conf, which WSL
# reads when the distribution starts.
function Start-Systemd {
  & wsl.exe -d $Name -u root --exec test -d /run/systemd/system
  if ($LASTEXITCODE -ne 0) {
    Box bash $Helper init
    & wsl.exe --terminate $Name | Out-Null
  }
  Box bash $Helper wait
}

# WSL stops a distribution nobody is attached to, services or not: keep one hidden process attached.
function Start-KeepAlive {
  & wsl.exe -d $Name -u root --exec pgrep -f '^corbot-keepalive' | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Start-Process -FilePath wsl.exe -WindowStyle Hidden -ArgumentList @('-d', $Name, '-u', 'root', '--exec', 'bash', $Helper, 'keepalive')
  }
}

function Invoke-Provision {
  $src = Get-Source
  if (-not (Test-Exists)) { New-Distro }
  Push-Helper $src
  Start-Systemd
  Box env "CORBOT_SCREENS=$Screens" "CORBOT_SCREEN_SIZE=$Size" bash $Helper provision $src
}

function Invoke-Deploy {
  Assert-Exists
  $src = Get-Source
  Push-Helper $src
  Start-Systemd
  $vars = @(
    "PORT=$Port",
    "MAX_BOTS=$Screens",
    "XAI_API_KEY=$(Setting 'XAI_API_KEY' '')",
    "COMPOSIO_API_KEY=$(Setting 'COMPOSIO_API_KEY' '')",
    "ALLOWED_EMAILS=$(Setting 'ALLOWED_EMAILS' '')",
    "KILOCODE_API_KEY=$(Setting 'KILOCODE_API_KEY' '')",
    "CORBOT_MODEL=$(Setting 'CORBOT_MODEL' '')",
    "CORBOT_PROVIDER=$(Setting 'CORBOT_PROVIDER' '')"
  )
  Box env @vars bash $Helper deploy $src
  Start-KeepAlive
  Write-Host "open http://localhost:$Port"
}

function Show-Help {
  $text = Get-Content -LiteralPath $PSCommandPath
  $from = [Array]::IndexOf($text, '<#') + 1
  $to = [Array]::IndexOf($text, '#>') - 1
  $text[$from..$to] | ForEach-Object { Write-Host $_ }
}

try {
  switch ($Command) {
    'up' { Test-Wsl; Invoke-Provision; Invoke-Deploy }
    'deploy' { Test-Wsl; Invoke-Deploy }
    'model' {
      Test-Wsl; Assert-Exists; Start-Systemd
      Box env HOME=/root $BoxPath hermes model
      Box systemctl restart corbot-hermes
      Start-KeepAlive
    }
    'keys' {
      # Write the API keys into the installed app (see local/apply-keys.sh).
      Test-Wsl; Assert-Exists; Start-Systemd
      $src = Get-Source
      Box install -m 755 "$src/local/apply-keys.sh" /root/apply-keys.sh
      Box sed -i 's/\r$//' /root/apply-keys.sh
      Box env "COMPOSIO_API_KEY=$(Setting 'COMPOSIO_API_KEY' '')" "XAI_API_KEY=$(Setting 'XAI_API_KEY' '')" `
        "ALLOWED_EMAILS=$(Setting 'ALLOWED_EMAILS' '')" "KILOCODE_API_KEY=$(Setting 'KILOCODE_API_KEY' '')" `
        "CORBOT_PROVIDER=$(Setting 'CORBOT_PROVIDER' '')" "CORBOT_MODEL=$(Setting 'CORBOT_MODEL' '')" `
        "APP_PASSWORD=$(Setting 'APP_PASSWORD' '')" "OWNER_EMAIL=$(Setting 'OWNER_EMAIL' '')" `
        "APP_URL=$(Setting 'APP_URL' '')" "SERVER_URL=$(Setting 'SERVER_URL' '')" `
        bash /root/apply-keys.sh
      Start-KeepAlive
    }
    'status' {
      Test-Wsl; Assert-Exists
      & wsl.exe -l -v
      Box env "SCREENS=$Screens" "PORT=$Port" bash $Helper status
      Start-KeepAlive
    }
    'logs' { Test-Wsl; Assert-Exists; & wsl.exe -d $Name -u root --exec bash $Helper logs }
    'shell' { Test-Wsl; Assert-Exists; & wsl.exe -d $Name -u root --cd /root --exec env HOME=/root $BoxPath bash -l }
    'stop' { Test-Wsl; Assert-Exists; & wsl.exe --terminate $Name }
    'start' {
      Test-Wsl; Assert-Exists; Start-Systemd; Start-KeepAlive
      Write-Host "open http://localhost:$Port"
    }
    'open' {
      Test-Wsl; Assert-Exists; Start-Systemd; Start-KeepAlive
      $up = $false
      foreach ($i in 1..90) {
        try {
          $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri "http://127.0.0.1:$Port/api/health"
          if ($r.Content -match '"ok"') { $up = $true; break }
        } catch { }
        Start-Sleep -Seconds 1
      }
      if (-not $up) { throw "the app does not answer on port $Port. Look at:  local\corbot logs" }
      Write-Host "open http://localhost:$Port"
      if (-not (Setting 'CORBOT_NO_BROWSER' '')) { Start-Process "http://localhost:$Port" }
    }
    'destroy' {
      Test-Wsl
      if (Test-Exists) { & wsl.exe --unregister $Name }
      Remove-Item -LiteralPath $Home_ -Recurse -Force -ErrorAction SilentlyContinue
    }
    default { Show-Help; exit 2 }
  }
} catch {
  Write-Host "corbot: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}

<# :
@echo off
rem Reborn Match SA: one script for everything. Double-click it, or run: reborn.cmd help
setlocal
set "REBORN_SELF=%~f0"
set "REBORN_ROOT=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create([IO.File]::ReadAllText($env:REBORN_SELF)))" %*
exit /b %errorlevel%
#>
$ErrorActionPreference = 'Stop'
$Root = $env:REBORN_ROOT.TrimEnd('\')
$Data = Join-Path $Root 'database\data'
$PidFile = Join-Path $Data 'backend.pid'
$EnvFile = Join-Path $Root '.env'
Set-Location -LiteralPath $Root

function Write-Step($text) { Write-Host "`n> $text" -ForegroundColor Green }
function Test-Yes($question) { (Read-Host "$question (y/n)") -match '^(y|yes|s|sim)$' }
function Test-Tool($name) { [bool](Get-Command $name -ErrorAction Ignore) }

function Install-Tool($name, $id) {
    if (Test-Tool $name) { return }
    if (-not (Test-Tool 'winget')) { throw "$name is missing. Install it manually and run this script again." }
    if (-not (Test-Yes "$name is not installed. Install $id with winget?")) { throw "$name is required for this step." }
    winget install --id $id -e --accept-source-agreements --accept-package-agreements | Out-Host
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    if (-not (Test-Tool $name)) { throw "$name was installed. Close this window and run the script again." }
}

function Invoke-Node { node @args | Out-Host; if ($LASTEXITCODE) { throw "The step failed (exit code $LASTEXITCODE)." } }

function Get-Setting($key, $default) {
    if (Test-Path $EnvFile) {
        foreach ($line in Get-Content $EnvFile) { if ($line -match "^\s*$key=(.*)$" -and $Matches[1].Trim()) { return $Matches[1].Trim() } }
    }
    $default
}
function Set-Setting($key, $value) {
    $lines = @(Get-Content $EnvFile)
    if ($lines -match "^$key=") { $lines = $lines -replace "^$key=.*", "$key=$value" } else { $lines += "$key=$value" }
    [IO.File]::WriteAllLines($EnvFile, [string[]]$lines)
}
function Get-LocalUrl { "http://127.0.0.1:$(Get-Setting 'PORT' '8787')" }

function Install-Project {
    Install-Tool 'node' 'OpenJS.NodeJS.LTS'
    if ([int]((node --version) -replace '^v(\d+).*', '$1') -lt 24) { throw 'Node.js 24 or newer is required: https://nodejs.org' }
    if (-not (Test-Path 'node_modules\ws')) {
        Write-Step 'Installing dependencies'
        npm.cmd ci --no-audit --no-fund | Out-Host
        if ($LASTEXITCODE) { throw 'npm could not install the dependencies.' }
    }
    if (-not (Test-Path $EnvFile)) { Copy-Item '.env.example' $EnvFile; Write-Host 'Created .env with the default settings.' }
}

function Get-Backend {
    if (-not (Test-Path $PidFile)) { return }
    # Only ever touch the process that this project started.
    Get-CimInstance Win32_Process -Filter "ProcessId = $([int](Get-Content $PidFile))" |
        Where-Object { $_.CommandLine -match 'backend[\\/]src[\\/]index\.js' }
}

function Start-Backend {
    Install-Project
    if (Get-Backend) { Write-Host "Already running: $(Get-LocalUrl)"; return }
    if (Test-Path $PidFile) { Remove-Item $PidFile }
    New-Item -ItemType Directory -Force $Data | Out-Null
    Write-Step 'Starting the backend'
    $errors = Join-Path $Data 'errors.log'
    $process = Start-Process node -ArgumentList 'backend/src/index.js' -WorkingDirectory $Root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $Data 'backend.log') -RedirectStandardError $errors
    for ($i = 0; $i -lt 60 -and -not (Test-Path $PidFile) -and -not $process.HasExited; $i++) { Start-Sleep -Milliseconds 250 }
    if (-not (Test-Path $PidFile)) { throw "The backend did not start. $(Get-Content $errors -Raw)" }
    Write-Host "Running: $(Get-LocalUrl)"
}

function Stop-Backend {
    $backend = Get-Backend
    if ($backend) { Stop-Process -Id $backend.ProcessId -Force; Write-Host 'Backend stopped.' } else { Write-Host 'The backend is not running.' }
    if (Test-Path $PidFile) { Remove-Item $PidFile }
}

function Start-Online($tunnel) {
    Write-Host 'This makes the backend reachable from the internet through Cloudflare.' -ForegroundColor Yellow
    Write-Host 'Visitors do not get your home IP; Cloudflare does. Never host the GAME server on this PC: players would see its IP.'
    if (-not (Test-Yes 'Go online now?')) { return }
    Install-Tool 'cloudflared' 'Cloudflare.cloudflared'
    if ((Get-Setting 'TRUST_CLOUDFLARE' 'false') -ne 'true') { Set-Setting 'TRUST_CLOUDFLARE' 'true'; Stop-Backend }
    Start-Backend
    Write-Step 'Opening the tunnel. Keep this window open; Ctrl+C takes the site offline.'
    $ErrorActionPreference = 'Continue'
    if ($tunnel) { cloudflared tunnel run --url (Get-LocalUrl) $tunnel; return }
    cloudflared tunnel --url (Get-LocalUrl) 2>&1 | ForEach-Object {
        if ("$_" -match 'https://[a-z0-9-]+\.trycloudflare\.com') { Write-Host "`nPUBLIC ADDRESS: $($Matches[0])`nThis address changes every time.`n" -ForegroundColor Green }
        elseif ("$_" -match '\bERR\b') { Write-Host "$_" }
    }
}

function New-Secret($length) {
    $alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'
    $bytes = New-Object byte[] $length
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    -join ($bytes | ForEach-Object { $alphabet[$_ % $alphabet.Length] })
}

function Start-Game {
    Install-Project
    if (Get-Process CSReborn -ErrorAction Ignore) { throw 'CS Reborn is already open. Close it and run this again.' }
    $config = Join-Path $env:LOCALAPPDATA 'CSRebornLauncher\config.json'
    if (-not (Test-Path $config)) { throw 'CS Reborn was not found. Install it with Reborn Client.' }
    $folder = (Get-Content $config -Raw | ConvertFrom-Json).game_dir
    $exe = Join-Path $folder 'CSReborn.exe'
    if (-not (Test-Path $exe)) { throw 'CS Reborn is not installed.' }
    if (-not (Get-Setting 'GAME_RCON_PASSWORD' '')) {
        Set-Setting 'GAME_RCON_PASSWORD' (New-Secret 24)
        if (Get-Backend) { Stop-Backend }
    }
    Start-Backend
    Write-Host 'The game opens WITHOUT anti-cheat (-insecure). Use it only with people you trust,' -ForegroundColor Yellow
    Write-Host 'and close it before playing on the official servers.' -ForegroundColor Yellow
    $options = "-game csgo -insecure -novid -console -usercon -port $(Get-Setting 'GAME_RCON_PORT' '27015') +sv_lan 1 +sv_password $(New-Secret 14) +rcon_password $(Get-Setting 'GAME_RCON_PASSWORD' '') +game_type 0 +game_mode 2 +map de_mirage"
    Start-Process $exe -WorkingDirectory $folder -ArgumentList $options
    Write-Host 'When the map opens, go to Admin > Servers > New game to create the password.'
}

function Invoke-Git { git @args | Out-Host; if ($LASTEXITCODE) { throw "git $($args[0]) failed." } }

function Publish-Repository($url) {
    Install-Project
    Install-Tool 'git' 'Git.Git'
    Write-Step 'Checking for personal data'
    Invoke-Node 'scripts/check-privacy.js'

    if (-not (Test-Path '.git')) { Invoke-Git init -q -b main }
    $ErrorActionPreference = 'Continue'
    $origin = git config --get remote.origin.url
    $name = git config --local --get user.name
    $ErrorActionPreference = 'Stop'
    if (-not $url) { $url = $origin }
    if (-not $url) {
        Write-Host 'Create the repository on the page that opens: keep it empty (no README) and private, then copy its address.'
        Start-Process 'https://github.com/new?name=reborn-match-br&visibility=private'
        $url = Read-Host 'Paste the repository address (https://github.com/OWNER/reborn-match-br)'
    }
    if ("$url" -notmatch '^https://github\.com/([A-Za-z0-9-]+)/([A-Za-z0-9._-]+?)(\.git)?/?$') { throw 'Use an address like https://github.com/OWNER/reborn-match-br' }
    $owner = $Matches[1]; $url = "https://github.com/$owner/$($Matches[2]).git"
    if ($origin) { Invoke-Git remote set-url origin $url } else { Invoke-Git remote add origin $url }

    if (-not $name) {
        # Commits use the GitHub noreply address, never a personal name or email.
        $name = Read-Host "Your GitHub username (Enter for $owner)"
        if (-not $name) { $name = $owner }
        if ($name -notmatch '^[A-Za-z0-9-]+$') { throw 'Invalid GitHub username.' }
        $mail = "$name@users.noreply.github.com"
        try { $mail = "$((Invoke-RestMethod "https://api.github.com/users/$name" -UserAgent 'reborn-setup' -TimeoutSec 15).id)+$mail" } catch { Write-Host 'Could not look up the GitHub id; using the short noreply address.' }
        Invoke-Git config user.name $name
        Invoke-Git config user.email $mail
    }

    Set-Setting 'FRONTEND_ORIGINS' "https://$($owner.ToLower()).github.io"
    # UTC dates, so commits do not reveal the local time zone.
    $env:GIT_AUTHOR_DATE = $env:GIT_COMMITTER_DATE = "$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) +0000"
    Invoke-Git add -A
    if (git ls-files .env database/data database/backups) { throw 'Private files are staged. Nothing was sent.' }
    git diff --cached --quiet
    if ($LASTEXITCODE) {
        Invoke-Git commit -q -m 'Update Reborn Match SA'
    }
    Write-Host "`nDestination: $url" -ForegroundColor Yellow
    if (-not (Test-Yes 'Send the project to this repository?')) { return }
    if (git ls-remote --heads origin main) { Invoke-Git pull -q --no-rebase --no-edit --allow-unrelated-histories -X ours origin main }
    Invoke-Git push -u origin main
    Write-Step 'Sent to GitHub'
    Write-Host 'To publish the site: Settings > Pages > Source: GitHub Actions, then Actions > Publish site > Run workflow.'
    Write-Host 'On the free plan, GitHub Pages needs a public repository. Restart the backend to apply the new site origin.'
}

function Invoke-Tests {
    Install-Project
    Write-Step 'Automated tests'; Invoke-Node --test 'tests/*.test.js'
    Write-Step 'Simulation with 10 players'; Invoke-Node 'tests/simulation.js'
    Write-Step 'Privacy check'; Invoke-Node 'scripts/check-privacy.js'
}

function Show-Help {
    Write-Host @"

  reborn.cmd start              install what is missing, start and open the site
  reborn.cmd stop               stop the backend
  reborn.cmd status             show whether it is running
  reborn.cmd owner NICKNAME     make an existing account the owner
  reborn.cmd online [TUNNEL]    put it on the internet through Cloudflare
  reborn.cmd publish [REPO_URL] send the project to your GitHub repository
  reborn.cmd game               open the game on this PC as the server
  reborn.cmd demo               playable demo with 9 bots
  reborn.cmd test               tests, simulation and privacy check
  reborn.cmd backup             verified database backup
"@
}

function Invoke-Action($command, $value) {
    switch ($command) {
        'start' { Start-Backend; if (-not $env:REBORN_NO_BROWSER) { Start-Process (Get-LocalUrl) } }
        'stop' { Stop-Backend }
        'status' { if (Get-Backend) { Write-Host "Running: $(Get-LocalUrl)" } else { Write-Host 'Stopped.' } }
        'owner' { Install-Project; if (-not $value) { $value = Read-Host 'Nickname of the account' }; Invoke-Node 'scripts/make-owner.js' $value }
        'online' { Start-Online $value }
        'publish' { Publish-Repository $value }
        'game' { Start-Game }
        'demo' { Install-Project; Start-Process 'http://127.0.0.1:8790'; Invoke-Node 'tests/simulation.js' '--serve' }
        'test' { Invoke-Tests }
        'backup' { Install-Project; Invoke-Node 'scripts/backup.js' }
        default { Show-Help }
    }
}

if ($args.Count) {
    try { Invoke-Action $args[0] $args[1]; exit 0 } catch { Write-Host "`n$($_.Exception.Message)" -ForegroundColor Red; exit 1 }
}
$menu = 'start', 'stop', 'owner', 'online', 'publish', 'demo', 'test', 'backup', 'game'
$labels = 'Start and open the site', 'Stop', 'Make an account the owner', 'Go online (Cloudflare)', 'Send to GitHub', 'Playable demo', 'Run tests', 'Back up the database', 'Open the game server on this PC'
while ($true) {
    Write-Host "`nREBORN MATCH SA" -ForegroundColor Green
    for ($i = 0; $i -lt $menu.Count; $i++) { Write-Host "  $($i + 1). $($labels[$i])" }
    Write-Host '  0. Exit'
    $choice = Read-Host 'Choose'
    if ($choice -eq '0' -or $choice -eq '') { exit 0 }
    if ($choice -notmatch '^[1-9]$') { continue }
    try { Invoke-Action $menu[[int]$choice - 1] } catch { Write-Host "`n$($_.Exception.Message)" -ForegroundColor Red }
}

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$WinDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppRoot = Split-Path -Parent $WinDir
$NodeDir = Join-Path $AppRoot 'node'
$NodeExe = Join-Path $NodeDir 'node.exe'
$NpmCmd = Join-Path $NodeDir 'npm.cmd'
$ExpressPkg = Join-Path (Join-Path (Join-Path $AppRoot 'node_modules') 'express') 'package.json'
$IconPath = Join-Path $WinDir 'worktracker.ico'
$TrayPs1 = Join-Path $WinDir 'tray.ps1'
$ConfigFile = Join-Path $AppRoot 'config.json'
$PsExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $PsExe)) { $PsExe = 'powershell.exe' }

Write-Host '==================================================' -ForegroundColor Cyan
Write-Host '  Work Tracker v2 - Portable Setup & Safe Update  ' -ForegroundColor Cyan
Write-Host '==================================================' -ForegroundColor Cyan
Write-Host "Install folder: $AppRoot"
Write-Host ''

if (-not (Test-Path (Join-Path $AppRoot 'server.js'))) {
    throw "server.js not found in $AppRoot. Please keep the windows folder inside the Work Tracker folder."
}

# Unblock scripts and remove legacy VBS files from older versions
Get-ChildItem -Path $WinDir -Filter '*.ps1' -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
foreach ($oldVbs in @('launch-tray.vbs', 'Open-WorkTracker.vbs')) {
    $vp = Join-Path $WinDir $oldVbs
    if (Test-Path $vp) {
        Remove-Item -LiteralPath $vp -Force -ErrorAction SilentlyContinue
    }
}

# Stop any running local Work Tracker tray or portable Node server from this folder before updating
try {
    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        ($_.ExecutablePath -and ($_.ExecutablePath -ieq $NodeExe)) -or
        ($_.Name -ieq 'powershell.exe' -and $_.CommandLine -and ($_.CommandLine.IndexOf($WinDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -and $_.ProcessId -ne $PID)
    }
    if ($procs) {
        Write-Host 'Stopping running Work Tracker instance for clean update...' -ForegroundColor Yellow
        foreach ($p in $procs) {
            Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        }
        Start-Sleep -Milliseconds 600
    }
} catch {}

# 1. Download portable Node.js LTS if missing
if (-not (Test-Path $NodeExe)) {
    Write-Host '[1/4] Fetching latest Node.js LTS release info...' -ForegroundColor Yellow
    $releases = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 30
    $lts = $releases | Where-Object { $_.lts -and ($_.files -contains 'win-x64-zip') } | Select-Object -First 1
    if (-not $lts) {
        throw 'Could not locate a Windows x64 Node.js LTS zip release.'
    }
    $ver = $lts.version
    $zipName = "node-$ver-win-x64.zip"
    $zipUrl = "https://nodejs.org/dist/$ver/$zipName"
    $tmpZip = Join-Path $env:TEMP $zipName
    $tmpExtract = Join-Path $env:TEMP ("wt_node_extract_" + [Guid]::NewGuid().ToString('N'))

    Write-Host "      Downloading Node.js $ver (portable, no system install)..."
    Invoke-WebRequest -Uri $zipUrl -OutFile $tmpZip -UseBasicParsing
    Write-Host '      Extracting portable Node.js...'
    Expand-Archive -Path $tmpZip -DestinationPath $tmpExtract -Force

    $innerFolder = Join-Path $tmpExtract "node-$ver-win-x64"
    if (Test-Path $NodeDir) { Remove-Item -Recurse -Force $NodeDir }
    Move-Item -Path $innerFolder -Destination $NodeDir
    Remove-Item -Force $tmpZip -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $tmpExtract -ErrorAction SilentlyContinue
    Write-Host "      [OK] Portable Node.js $ver ready." -ForegroundColor Green
} else {
    Write-Host '[1/4] Portable Node.js already installed. Keeping existing runtime.' -ForegroundColor Green
}

# 2. Install npm dependencies (only express)
if (-not (Test-Path $ExpressPkg)) {
    Write-Host '[2/4] Installing app dependencies...' -ForegroundColor Yellow
    $env:PATH = "$NodeDir;$env:PATH"
    Push-Location $AppRoot
    try {
        & $NpmCmd install --omit=dev --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "npm install failed with exit code $LASTEXITCODE" }
    } finally {
        Pop-Location
    }
    Write-Host '      [OK] Dependencies ready.' -ForegroundColor Green
} else {
    Write-Host '[2/4] Dependencies already installed. Keeping existing node_modules.' -ForegroundColor Green
}

# 3. Create default config.json if missing (never overwrite existing config.json or db.json)
if (-not (Test-Path $ConfigFile)) {
    $defaultCfg = @{
        port = 1234
        host = '127.0.0.1'
        lanAccess = $false
        backupDir = ''
        backupPassword = ''
    } | ConvertTo-Json -Depth 4
    Set-Content -Path $ConfigFile -Value $defaultCfg -Encoding UTF8
    Write-Host '[3/4] Created default config.json (localhost only).' -ForegroundColor Green
} else {
    Write-Host '[3/4] Existing config.json and db.json preserved.' -ForegroundColor Green
}

# 4. Create/update VBS-free Start Menu shortcut & migrate any legacy Startup shortcut
Write-Host '[4/4] Configuring Start Menu shortcut...' -ForegroundColor Yellow
$StartMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$ShortcutPath = Join-Path $StartMenuDir 'Work Tracker.lnk'
$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = $PsExe
$Shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayPs1`""
$Shortcut.WorkingDirectory = $AppRoot
$Shortcut.WindowStyle = 7
$Shortcut.Description = 'Work Tracker v2 (System Tray & App Window)'
if (Test-Path $IconPath) {
    $Shortcut.IconLocation = "$IconPath,0"
}
$Shortcut.Save()

# Migrate legacy Registry Run autorun (from <= v2.7.0) to clean Startup folder shortcut if present
try {
    $OldRunPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    $OldRunProp = Get-ItemProperty -Path $OldRunPath -Name 'WorkTrackerV2' -ErrorAction SilentlyContinue
    $StartupLnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Work Tracker.lnk'
    if ($null -ne $OldRunProp -or (Test-Path $StartupLnk)) {
        if ($null -ne $OldRunProp) {
            Remove-ItemProperty -Path $OldRunPath -Name 'WorkTrackerV2' -ErrorAction SilentlyContinue
        }
        $StCut = $WshShell.CreateShortcut($StartupLnk)
        $StCut.TargetPath = $PsExe
        $StCut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayPs1`" -Silent"
        $StCut.WorkingDirectory = $AppRoot
        $StCut.WindowStyle = 7
        $StCut.Description = 'Work Tracker v2 (Silent Tray Auto-Start)'
        if (Test-Path $IconPath) { $StCut.IconLocation = "$IconPath,0" }
        $StCut.Save()
    }
} catch {}

Write-Host "      [OK] Shortcut ready: $ShortcutPath" -ForegroundColor Green
Write-Host ''
Write-Host 'Setup complete! Launching Work Tracker...' -ForegroundColor Cyan
$launchArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$TrayPs1`"")
Start-Process -FilePath $PsExe -WorkingDirectory $AppRoot -WindowStyle Hidden -ArgumentList $launchArgs
Start-Sleep -Seconds 2

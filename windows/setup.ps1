$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$WinDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppRoot = Split-Path -Parent $WinDir
$NodeDir = Join-Path $AppRoot 'node'
$NodeExe = Join-Path $NodeDir 'node.exe'
$NpmCmd = Join-Path $NodeDir 'npm.cmd'
$IconPath = Join-Path $WinDir 'worktracker.ico'
$TrayVbs = Join-Path $WinDir 'launch-tray.vbs'
$ConfigFile = Join-Path $AppRoot 'config.json'

Write-Host '=============================================' -ForegroundColor Cyan
Write-Host '  Work Tracker v2 - Windows Portable Setup   ' -ForegroundColor Cyan
Write-Host '=============================================' -ForegroundColor Cyan
Write-Host "Install folder: $AppRoot"
Write-Host ''

if (-not (Test-Path (Join-Path $AppRoot 'server.js'))) {
    throw "server.js not found in $AppRoot. Please keep the windows folder inside the Work Tracker folder."
}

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
    Write-Host '[3/4] Existing config.json preserved.' -ForegroundColor Green
}

# 4. Create Start Menu shortcut with custom icon
Write-Host '[4/4] Creating Start Menu shortcut...' -ForegroundColor Yellow
$StartMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$ShortcutPath = Join-Path $StartMenuDir 'Work Tracker.lnk'
$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = 'wscript.exe'
$Shortcut.Arguments = "`"$TrayVbs`""
$Shortcut.WorkingDirectory = $AppRoot
$Shortcut.Description = 'Work Tracker v2 (System Tray & App Window)'
if (Test-Path $IconPath) {
    $Shortcut.IconLocation = "$IconPath,0"
}
$Shortcut.Save()
Write-Host "      [OK] Shortcut created: $ShortcutPath" -ForegroundColor Green

Write-Host ''
Write-Host 'Setup complete! Launching Work Tracker...' -ForegroundColor Cyan
Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$TrayVbs`""
Start-Sleep -Seconds 2

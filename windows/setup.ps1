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
$PortableFlag = Join-Path $AppRoot 'portable.mode'
$DataDir = if ((Test-Path $PortableFlag) -or (-not $env:APPDATA)) { $AppRoot } else { Join-Path $env:APPDATA 'WorkTracker' }
$ConfigFile = Join-Path $DataDir 'config.json'
$PsExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $PsExe)) { $PsExe = 'powershell.exe' }

Write-Host '==================================================' -ForegroundColor Cyan
Write-Host '  Work Tracker v2 - Portable Setup & Safe Update  ' -ForegroundColor Cyan
Write-Host '==================================================' -ForegroundColor Cyan
Write-Host "App folder : $AppRoot"
Write-Host "Data folder: $DataDir"
Write-Host ''

if (-not (Test-Path (Join-Path $AppRoot 'server.js'))) {
    throw "server.js not found in $AppRoot. Please keep the windows folder inside the Work Tracker folder."
}

if (-not (Test-Path $DataDir)) {
    New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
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

# Migrate existing local db.json, config.json, wallpaper, and backups into protected %APPDATA%\WorkTracker
if ($DataDir -ne $AppRoot) {
    $legacyDb = Join-Path $AppRoot 'db.json'
    $targetDb = Join-Path $DataDir 'db.json'
    if ((Test-Path $legacyDb) -and (-not (Test-Path $targetDb))) {
        Copy-Item -LiteralPath $legacyDb -Destination $targetDb -Force
        Move-Item -LiteralPath $legacyDb -Destination (Join-Path $AppRoot 'db.migrated-backup.json') -Force -ErrorAction SilentlyContinue
        Write-Host '[Safe Storage] Migrated existing db.json into AppData\Roaming\WorkTracker.' -ForegroundColor Green
    }
    $legacyCfg = Join-Path $AppRoot 'config.json'
    if ((Test-Path $legacyCfg) -and (-not (Test-Path $ConfigFile))) {
        Copy-Item -LiteralPath $legacyCfg -Destination $ConfigFile -Force
    }
    $legacyWall = Join-Path $AppRoot 'custom-wallpaper.img'
    $targetWall = Join-Path $DataDir 'custom-wallpaper.img'
    if ((Test-Path $legacyWall) -and (-not (Test-Path $targetWall))) {
        Copy-Item -LiteralPath $legacyWall -Destination $targetWall -Force
    }
    $legacyBkpDir = Join-Path $AppRoot 'backups'
    $targetBkpDir = Join-Path $DataDir 'backups'
    if (Test-Path $legacyBkpDir) {
        if (-not (Test-Path $targetBkpDir)) { New-Item -ItemType Directory -Path $targetBkpDir -Force | Out-Null }
        Get-ChildItem -Path $legacyBkpDir -File -ErrorAction SilentlyContinue | ForEach-Object {
            $destF = Join-Path $targetBkpDir $_.Name
            if (-not (Test-Path $destF)) { Copy-Item -LiteralPath $_.FullName -Destination $destF -Force }
        }
    }
}

# 1. Download portable Node.js LTS if missing
if (-not (Test-Path $NodeExe)) {
    Write-Host '[1/4] Fetching latest Node.js LTS release info...' -ForegroundColor Yellow
    $relRaw = (Invoke-WebRequest -Uri 'https://nodejs.org/dist/index.json' -UseBasicParsing -TimeoutSec 30).Content
    $releases = $relRaw | ConvertFrom-Json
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

# 3. Create default config.json in DataDir if missing
$IsFirstConfig = $false
if (-not (Test-Path $ConfigFile)) {
    $IsFirstConfig = $true
    $defaultCfg = @{
        port = 1234
        host = '127.0.0.1'
        lanAccess = $false
        backupDir = ''
        backupPassword = ''
        autoStartConfigured = $true
    } | ConvertTo-Json -Depth 4
    Set-Content -Path $ConfigFile -Value $defaultCfg -Encoding UTF8
    Write-Host "[3/4] Created default config.json in $DataDir." -ForegroundColor Green
} else {
    Write-Host "[3/4] Existing database & config preserved in $DataDir." -ForegroundColor Green
}

# 4. Create/update VBS-free Start Menu shortcut & Auto-Start (resilient against locked legacy shortcuts)
Write-Host '[4/4] Configuring Start Menu & Auto-Start shortcuts...' -ForegroundColor Yellow
try { Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force -ErrorAction SilentlyContinue } catch {}

$StartMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$CommonStartDir = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'
$FixScript = Join-Path $WinDir 'fix-shortcuts.ps1'

# Clean up any old Start Menu shortcuts first (auto-elevate via fix-shortcuts.ps1 if locked by Admin/ProgramData)
$needsAdminClean = New-Object System.Collections.Generic.List[string]
foreach ($sDir in @($StartMenuDir, $CommonStartDir)) {
    if ($sDir -and (Test-Path -LiteralPath $sDir)) {
        $oldLnks = Get-ChildItem -LiteralPath $sDir -Filter '*.lnk' -Recurse -Force -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -like 'Work Tracker*.lnk' -or $_.Name -like 'WorkTracker*.lnk' }
        foreach ($ol in $oldLnks) {
            & attrib.exe -R -S -H "$($ol.FullName)" 2>$null | Out-Null
            & cmd.exe /c "del /f /q `"$($ol.FullName)`"" 2>$null | Out-Null
            if (Test-Path -LiteralPath $ol.FullName) {
                $needsAdminClean.Add($ol.FullName)
            }
        }
    }
}

if (($needsAdminClean.Count -gt 0) -and (Test-Path -LiteralPath $FixScript)) {
    $tmpList = Join-Path $env:TEMP ("wt_setup_lnks_" + [Guid]::NewGuid().ToString('N') + '.txt')
    Set-Content -LiteralPath $tmpList -Value ($needsAdminClean -join "`r`n") -Encoding UTF8
    try {
        $elevArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$FixScript`"", '-ElevatedCleanupList', "`"$tmpList`"")
        Start-Process -FilePath $PsExe -Verb RunAs -Wait -ArgumentList $elevArgs
    } catch {}
    Remove-Item -LiteralPath $tmpList -Force -ErrorAction SilentlyContinue
}

$WshShell = New-Object -ComObject WScript.Shell
$SavedStartLnk = $null
foreach ($candName in @('Work Tracker.lnk', 'Work Tracker v2.lnk')) {
    $candPath = Join-Path $StartMenuDir $candName
    try {
        $Shortcut = $WshShell.CreateShortcut($candPath)
        $Shortcut.TargetPath = $PsExe
        $Shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayPs1`""
        $Shortcut.WorkingDirectory = $AppRoot
        $Shortcut.WindowStyle = 7
        $Shortcut.Description = 'Work Tracker v2 (System Tray & App Window)'
        if (Test-Path $IconPath) { $Shortcut.IconLocation = "$IconPath,0" }
        $Shortcut.Save()
        $SavedStartLnk = $candPath
        break
    } catch {}
}

try {
    $OldRunPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    $OldRunProp = Get-ItemProperty -Path $OldRunPath -Name 'WorkTrackerV2' -ErrorAction SilentlyContinue
    $StartupDir = [Environment]::GetFolderPath('Startup')
    $StartupLnk = Join-Path $StartupDir 'Work Tracker.lnk'
    $ShouldEnableStartup = $IsFirstConfig -or ($null -ne $OldRunProp) -or (Test-Path -LiteralPath $StartupLnk)
    if (-not $ShouldEnableStartup -and (Test-Path -LiteralPath $ConfigFile)) {
        try {
            $parsedCfg = Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($null -eq $parsedCfg.autoStartConfigured) {
                $ShouldEnableStartup = $true
                $parsedCfg | Add-Member -NotePropertyName 'autoStartConfigured' -NotePropertyValue $true -Force
                Set-Content -LiteralPath $ConfigFile -Value ($parsedCfg | ConvertTo-Json -Depth 4) -Encoding UTF8
            }
        } catch {}
    }
    if ($null -ne $OldRunProp) {
        Remove-ItemProperty -Path $OldRunPath -Name 'WorkTrackerV2' -ErrorAction SilentlyContinue
    }
    if ($ShouldEnableStartup) {
        foreach ($stName in @('Work Tracker.lnk', 'Work Tracker v2.lnk')) {
            try {
                $StCut = $WshShell.CreateShortcut((Join-Path $StartupDir $stName))
                $StCut.TargetPath = $PsExe
                $StCut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayPs1`" -Silent"
                $StCut.WorkingDirectory = $AppRoot
                $StCut.WindowStyle = 7
                $StCut.Description = 'Work Tracker v2 (Silent Tray Auto-Start)'
                if (Test-Path $IconPath) { $StCut.IconLocation = "$IconPath,0" }
                $StCut.Save()
                break
            } catch {}
        }
    }
} catch {}

if ($SavedStartLnk) {
    Write-Host "      [OK] Start Menu & Auto-Start ready: $SavedStartLnk" -ForegroundColor Green
} else {
    Write-Host '      [WARN] Could not write Start Menu shortcut (check Antivirus Safe Files); app will still launch.' -ForegroundColor Yellow
}
Write-Host ''
Write-Host 'Setup complete! Launching Work Tracker...' -ForegroundColor Cyan
$launchArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$TrayPs1`"")
Start-Process -FilePath $PsExe -WorkingDirectory $AppRoot -WindowStyle Hidden -ArgumentList $launchArgs
Start-Sleep -Seconds 2

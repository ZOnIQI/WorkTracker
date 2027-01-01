param(
    [string]$ElevatedCleanupList = ''
)

if ($ElevatedCleanupList -and (Test-Path -LiteralPath $ElevatedCleanupList)) {
    $ErrorActionPreference = 'SilentlyContinue'
    $targets = Get-Content -LiteralPath $ElevatedCleanupList -Encoding UTF8 | Where-Object { $_ -and $_.Trim() }
    foreach ($t in $targets) {
        $p = $t.Trim()
        if (Test-Path -LiteralPath $p) {
            & takeown.exe /F "$p" | Out-Null
            & icacls.exe "$p" /grant "*S-1-5-32-544:F" /grant "*S-1-1-0:F" /C | Out-Null
            & attrib.exe -R -S -H "$p" | Out-Null
            & cmd.exe /c "del /f /q `"$p`"" | Out-Null
            if (Test-Path -LiteralPath $p) {
                Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue
            }
        }
    }
    try { & ie4uinit.exe -show | Out-Null } catch {}
    exit 0
}

$ErrorActionPreference = 'Continue'
$ClientDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$TrayPs1 = Join-Path $ClientDir 'client-tray.ps1'
$SetupPs1 = Join-Path $ClientDir 'setup-client.ps1'
$IconPath = Join-Path $ClientDir 'worktracker.ico'
$PortableFlag = Join-Path $ClientDir 'portable.mode'
$DataDir = if ((Test-Path $PortableFlag) -or (-not $env:APPDATA)) { $ClientDir } else { Join-Path $env:APPDATA 'WorkTrackerClient' }
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }

$PsExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $PsExe)) { $PsExe = 'powershell.exe' }

Write-Host '===========================================================' -ForegroundColor Cyan
Write-Host '  Work Tracker Server Client - Startup & Shortcut Updater  ' -ForegroundColor Cyan
Write-Host '===========================================================' -ForegroundColor Cyan
Write-Host ''

try { Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force -ErrorAction SilentlyContinue } catch {}
Get-ChildItem -Path $ClientDir -Filter '*.ps1' -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue

$oldVbs = Join-Path $ClientDir 'launch-client.vbs'
if (Test-Path -LiteralPath $oldVbs) {
    & attrib.exe -R -S -H "$oldVbs" 2>$null | Out-Null
    Remove-Item -LiteralPath $oldVbs -Force -ErrorAction SilentlyContinue
}

# Migrate local config.json into protected %APPDATA%\WorkTrackerClient if present
$TargetCfg = Join-Path $DataDir 'config.json'
$LegacyCfg = Join-Path $ClientDir 'config.json'
if (($DataDir -ne $ClientDir) -and (Test-Path -LiteralPath $LegacyCfg) -and (-not (Test-Path -LiteralPath $TargetCfg))) {
    Copy-Item -LiteralPath $LegacyCfg -Destination $TargetCfg -Force
    Write-Host "[Safe Storage] Migrated server URL config to $DataDir" -ForegroundColor Green
}

try {
    $OldRunPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    foreach ($rk in @('WorkTrackerV2Client', 'WorkTrackerV2')) {
        if ($null -ne (Get-ItemProperty -Path $OldRunPath -Name $rk -ErrorAction SilentlyContinue)) {
            Remove-ItemProperty -Path $OldRunPath -Name $rk -ErrorAction SilentlyContinue
            Write-Host "[OK] Removed old wscript registry entry: $rk" -ForegroundColor Green
        }
    }
} catch {}

# Clean old/locked shortcuts in User & All-Users Start Menu / Startup
Write-Host '[1/3] Cleaning old Start Menu & Startup shortcuts...' -ForegroundColor Yellow
$UserStartMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$CommonStartMenu = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'
$UserStartup = [Environment]::GetFolderPath('Startup')
$CommonStartup = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Startup'

$searchDirs = @($UserStartMenu, $CommonStartMenu, $UserStartup, $CommonStartup) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
$lockedLinks = New-Object System.Collections.Generic.List[string]

foreach ($d in $searchDirs) {
    $items = Get-ChildItem -LiteralPath $d -Filter '*.lnk' -Recurse -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like 'Work Tracker*.lnk' -or $_.Name -like 'WorkTracker*.lnk' }
    foreach ($it in $items) {
        & attrib.exe -R -S -H "$($it.FullName)" 2>$null | Out-Null
        & cmd.exe /c "del /f /q `"$($it.FullName)`"" 2>$null | Out-Null
        if (Test-Path -LiteralPath $it.FullName) {
            Remove-Item -LiteralPath $it.FullName -Force -ErrorAction SilentlyContinue
        }
        if (Test-Path -LiteralPath $it.FullName) {
            $lockedLinks.Add($it.FullName)
        }
    }
}

if ($lockedLinks.Count -gt 0) {
    Write-Host '      Requesting Administrator permission to remove locked old shortcut...' -ForegroundColor Yellow
    $tmpList = Join-Path $env:TEMP ("wt_client_lnks_" + [Guid]::NewGuid().ToString('N') + '.txt')
    Set-Content -LiteralPath $tmpList -Value ($lockedLinks -join "`r`n") -Encoding UTF8
    try {
        $elevArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$($MyInvocation.MyCommand.Path)`"", '-ElevatedCleanupList', "`"$tmpList`"")
        Start-Process -FilePath $PsExe -Verb RunAs -Wait -ArgumentList $elevArgs
    } catch {}
    Remove-Item -LiteralPath $tmpList -Force -ErrorAction SilentlyContinue
}

# If no serverUrl is configured yet, launch full interactive setup
if (-not (Test-Path -LiteralPath $TargetCfg)) {
    & $SetupPs1
    exit $LASTEXITCODE
}

Write-Host '[2/3] Registering Start Menu & Windows Startup shortcuts...' -ForegroundColor Yellow
$WshShell = New-Object -ComObject WScript.Shell

foreach ($cName in @('Work Tracker.lnk', 'Work Tracker v2.lnk')) {
    try {
        $sc = $WshShell.CreateShortcut((Join-Path $UserStartMenu $cName))
        $sc.TargetPath = $PsExe
        $sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayPs1`""
        $sc.WorkingDirectory = $ClientDir
        $sc.WindowStyle = 7
        $sc.Description = 'Work Tracker (Server Tray Client)'
        if (Test-Path $IconPath) { $sc.IconLocation = "$IconPath,0" }
        $sc.Save()
        Write-Host "      [OK] Start Menu shortcut ready: $cName" -ForegroundColor Green
        break
    } catch {}
}

foreach ($sName in @('Work Tracker.lnk', 'Work Tracker v2.lnk')) {
    try {
        $st = $WshShell.CreateShortcut((Join-Path $UserStartup $sName))
        $st.TargetPath = $PsExe
        $st.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayPs1`" -Silent"
        $st.WorkingDirectory = $ClientDir
        $st.WindowStyle = 7
        $st.Description = 'Work Tracker (Server Tray Client Auto-Start)'
        if (Test-Path $IconPath) { $st.IconLocation = "$IconPath,0" }
        $st.Save()
        Write-Host "      [OK] Added to Windows Startup (Silent System Tray): $sName" -ForegroundColor Green
        break
    } catch {}
}

try { & ie4uinit.exe -show | Out-Null } catch {}

Write-Host '[3/3] Restarting Server Tray Client...' -ForegroundColor Cyan
try {
    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -ieq 'powershell.exe' -and $_.CommandLine -and ($_.CommandLine.IndexOf('client-tray.ps1', [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -and $_.ProcessId -ne $PID
    }
    foreach ($p in $procs) {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    if ($procs) { Start-Sleep -Milliseconds 400 }
} catch {}

$launchArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$TrayPs1`"")
Start-Process -FilePath $PsExe -WorkingDirectory $ClientDir -WindowStyle Hidden -ArgumentList $launchArgs
Write-Host '[DONE] Server Client is active in System Tray and enabled in Windows Startup!' -ForegroundColor Green

param(
    [string]$ElevatedCleanupList = ''
)

# ------------------------------------------------------------------------------
# Elevated helper mode: forcefully removes Admin/ACL-locked .lnk shortcuts
# ------------------------------------------------------------------------------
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
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PsExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $PsExe)) { $PsExe = 'powershell.exe' }

function Test-PortOpen {
    param([int]$Port)
    try {
        $tc = New-Object System.Net.Sockets.TcpClient
        $iar = $tc.BeginConnect('127.0.0.1', $Port, $null, $null)
        if ($iar.AsyncWaitHandle.WaitOne(350) -and $tc.Connected) {
            $tc.EndConnect($iar)
            $tc.Close()
            return $true
        }
        $tc.Close()
    } catch {}
    return $false
}

Write-Host '==========================================================' -ForegroundColor Cyan
Write-Host '  Work Tracker - Full Launcher Repair, Shortcut & Launch  ' -ForegroundColor Cyan
Write-Host '==========================================================' -ForegroundColor Cyan
Write-Host ''

# 1. Locate the Work Tracker folder automatically
$AppRoot = $null
if (Test-Path (Join-Path $ScriptDir 'server.js')) {
    $AppRoot = $ScriptDir
} elseif (Test-Path (Join-Path (Split-Path -Parent $ScriptDir) 'server.js')) {
    $AppRoot = Split-Path -Parent $ScriptDir
} else {
    $sub = Get-ChildItem -Path $ScriptDir -Directory -ErrorAction SilentlyContinue |
        Where-Object { Test-Path (Join-Path $_.FullName 'server.js') } |
        Select-Object -First 1
    if ($sub) { $AppRoot = $sub.FullName }
}

if (-not $AppRoot) {
    Write-Host '[ERROR] Could not find server.js!' -ForegroundColor Red
    Write-Host 'Extract ALL files from WorkTracker-Launcher-Repair.zip directly into your WorkTracker folder (where server.js is) and run again.' -ForegroundColor Yellow
    exit 1
}

$WinDir = Join-Path $AppRoot 'windows'
$TrayPs1 = Join-Path $WinDir 'tray.ps1'
$SetupPs1 = Join-Path $WinDir 'setup.ps1'
$IconPath = Join-Path $WinDir 'worktracker.ico'

Write-Host "Found Work Tracker folder: $AppRoot" -ForegroundColor Green

try { Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force -ErrorAction SilentlyContinue } catch {}
Get-ChildItem -Path $AppRoot -Filter '*.ps1' -Recurse -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
if (Test-Path $WinDir) {
    foreach ($oldVbs in @('launch-tray.vbs', 'Open-WorkTracker.vbs')) {
        $vp = Join-Path $WinDir $oldVbs
        if (Test-Path -LiteralPath $vp) {
            & attrib.exe -R -S -H "$vp" 2>$null | Out-Null
            Remove-Item -LiteralPath $vp -Force -ErrorAction SilentlyContinue
        }
    }
}

try {
    $OldRunPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    if ($null -ne (Get-ItemProperty -Path $OldRunPath -Name 'WorkTrackerV2' -ErrorAction SilentlyContinue)) {
        Remove-ItemProperty -Path $OldRunPath -Name 'WorkTrackerV2' -ErrorAction SilentlyContinue
    }
} catch {}

# 2. Find and remove ALL old/broken Work Tracker shortcuts across User & All-Users Start Menu / Startup
Write-Host '[1/4] Checking & cleaning old Start Menu shortcuts...' -ForegroundColor Yellow
$UserStartMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$CommonStartMenu = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'
$UserStartup = [Environment]::GetFolderPath('Startup')
$CommonStartup = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Startup'

$searchDirs = @($UserStartMenu, $CommonStartMenu, $UserStartup, $CommonStartup) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
$foundLinks = New-Object System.Collections.Generic.List[string]

foreach ($d in $searchDirs) {
    $items = Get-ChildItem -LiteralPath $d -Filter '*.lnk' -Recurse -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like 'Work Tracker*.lnk' -or $_.Name -like 'WorkTracker*.lnk' }
    foreach ($it in $items) {
        if (-not $foundLinks.Contains($it.FullName)) {
            $foundLinks.Add($it.FullName)
        }
    }
}

$lockedLinks = New-Object System.Collections.Generic.List[string]
foreach ($lnk in $foundLinks) {
    & attrib.exe -R -S -H "$lnk" 2>$null | Out-Null
    & cmd.exe /c "del /f /q `"$lnk`"" 2>$null | Out-Null
    if (Test-Path -LiteralPath $lnk) {
        Remove-Item -LiteralPath $lnk -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $lnk) {
        $lockedLinks.Add($lnk)
    }
}

if ($lockedLinks.Count -gt 0) {
    Write-Host '      Requesting Administrator permission to remove locked old shortcut...' -ForegroundColor Yellow
    $tmpList = Join-Path $env:TEMP ("wt_locked_lnks_" + [Guid]::NewGuid().ToString('N') + '.txt')
    Set-Content -LiteralPath $tmpList -Value ($lockedLinks -join "`r`n") -Encoding UTF8
    try {
        $elevArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$($MyInvocation.MyCommand.Path)`"", '-ElevatedCleanupList', "`"$tmpList`"")
        Start-Process -FilePath $PsExe -Verb RunAs -Wait -ArgumentList $elevArgs
    } catch {}
    Remove-Item -LiteralPath $tmpList -Force -ErrorAction SilentlyContinue
}
Write-Host '      [OK] Old shortcuts cleaned.' -ForegroundColor Green

# 3. Verify Node.js runtime & express dependency exist (auto-download if missing!)
Write-Host '[2/4] Verifying Node.js runtime & dependencies...' -ForegroundColor Yellow
$NodeExe = $null
foreach ($nc in @(
    (Join-Path (Join-Path $AppRoot 'node') 'node.exe'),
    (Join-Path (Join-Path (Join-Path $AppRoot 'runtime') 'node') 'node.exe'),
    (Join-Path $env:ProgramFiles 'nodejs\node.exe')
)) {
    if ($nc -and (Test-Path -LiteralPath $nc)) { $NodeExe = $nc; break }
}
if (-not $NodeExe) {
    $sysN = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($sysN -and $sysN.Source) { $NodeExe = $sysN.Source }
}

$ExpressPkg = Join-Path (Join-Path (Join-Path $AppRoot 'node_modules') 'express') 'package.json'
if ((-not $NodeExe) -or (-not (Test-Path -LiteralPath $ExpressPkg))) {
    if (Test-Path -LiteralPath $SetupPs1) {
        Write-Host '      Running setup.ps1 to install portable Node.js / express...' -ForegroundColor Yellow
        & $SetupPs1
        exit $LASTEXITCODE
    } else {
        Write-Host '[ERROR] Node.js or node_modules\express is missing and windows\setup.ps1 was not found!' -ForegroundColor Red
        Write-Host 'Please extract ALL files (including the windows folder) from WorkTracker-Launcher-Repair.zip into your WorkTracker folder.' -ForegroundColor Yellow
        exit 1
    }
}
Write-Host "      [OK] Runtime ready: $NodeExe" -ForegroundColor Green

# 4. Create clean Start Menu & Windows Auto-Start shortcuts
Write-Host '[3/4] Creating Start Menu & Windows Auto-Start shortcuts...' -ForegroundColor Yellow
$WshShell = New-Object -ComObject WScript.Shell
$TargetScript = if (Test-Path -LiteralPath $TrayPs1) { $TrayPs1 } else { Join-Path $AppRoot 'launcher.ps1' }

foreach ($candName in @('Work Tracker.lnk', 'Work Tracker v2.lnk')) {
    try {
        $sc = $WshShell.CreateShortcut((Join-Path $UserStartMenu $candName))
        $sc.TargetPath = $PsExe
        $sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TargetScript`""
        $sc.WorkingDirectory = $AppRoot
        $sc.WindowStyle = 7
        $sc.Description = 'Work Tracker (System Tray & App Window)'
        if (Test-Path $IconPath) { $sc.IconLocation = "$IconPath,0" }
        $sc.Save()
        Write-Host "      [OK] Start Menu shortcut: $candName" -ForegroundColor Green
        break
    } catch {}
}

foreach ($stName in @('Work Tracker.lnk', 'Work Tracker v2.lnk')) {
    try {
        $st = $WshShell.CreateShortcut((Join-Path $UserStartup $stName))
        $st.TargetPath = $PsExe
        $st.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TargetScript`" -Silent"
        $st.WorkingDirectory = $AppRoot
        $st.WindowStyle = 7
        $st.Description = 'Work Tracker (Silent Tray Auto-Start)'
        if (Test-Path $IconPath) { $st.IconLocation = "$IconPath,0" }
        $st.Save()
        Write-Host "      [OK] Windows Auto-Start enabled: $stName" -ForegroundColor Green
        break
    } catch {}
}
try { & ie4uinit.exe -show | Out-Null } catch {}

# 5. Stop any old stuck tray/node process, start fresh tray, and verify TCP port 1234 live!
Write-Host '[4/4] Starting Work Tracker & verifying local server...' -ForegroundColor Cyan
try {
    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        ($_.Name -ieq 'node.exe' -and $_.CommandLine -and ($_.CommandLine.IndexOf($AppRoot, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)) -or
        ($_.ExecutablePath -and ($_.ExecutablePath -ieq $NodeExe) -and ($NodeExe.IndexOf($AppRoot, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)) -or
        ($_.Name -ieq 'powershell.exe' -and $_.CommandLine -and ($_.CommandLine.IndexOf($TargetScript, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -and $_.ProcessId -ne $PID)
    }
    foreach ($p in $procs) {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    if ($procs) { Start-Sleep -Milliseconds 600 }
} catch {}

$Port = 1234
$PortableFlag = Join-Path $AppRoot 'portable.mode'
$DataDir = if ((Test-Path $PortableFlag) -or (-not $env:APPDATA)) { $AppRoot } else { Join-Path $env:APPDATA 'WorkTracker' }
foreach ($cfgCandidate in @((Join-Path $DataDir 'config.json'), (Join-Path $AppRoot 'config.json'))) {
    if (Test-Path -LiteralPath $cfgCandidate) {
        try {
            $cObj = Get-Content -LiteralPath $cfgCandidate -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($cObj.port) { $Port = [int]$cObj.port; break }
        } catch {}
    }
}

$launchArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$TargetScript`"")
Start-Process -FilePath $PsExe -WorkingDirectory $AppRoot -WindowStyle Hidden -ArgumentList $launchArgs

$isLive = $false
for ($i = 0; $i -lt 32; $i++) {
    Start-Sleep -Milliseconds 250
    if (Test-PortOpen -Port $Port) {
        $isLive = $true
        break
    }
}

if ($isLive) {
    Write-Host ''
    Write-Host "[SUCCESS] Work Tracker is LIVE on http://127.0.0.1:$Port !" -ForegroundColor Green
    Write-Host '          System Tray icon is active and app window is opening now.' -ForegroundColor Green
} else {
    Write-Host ''
    Write-Host "[DIAGNOSTIC] Tray server did not bind port $Port yet. Testing node.exe directly..." -ForegroundColor Yellow
    Push-Location $AppRoot
    try {
        $env:PORT = [string]$Port
        $env:WT_DATA_DIR = $DataDir
        $diagProc = Start-Process -FilePath $NodeExe -ArgumentList 'server.js' -WorkingDirectory $AppRoot -NoNewWindow -PassThru
        Start-Sleep -Seconds 2
        if (-not $diagProc.HasExited -and (Test-PortOpen -Port $Port)) {
            Write-Host "[FIXED] Server is now running on http://127.0.0.1:$Port ! Opening window..." -ForegroundColor Green
            Start-Process "http://127.0.0.1:$Port"
        } else {
            Write-Host '[ERROR] node.exe exited immediately. Re-installing express...' -ForegroundColor Red
            $npmCandidates = @(
                (Join-Path (Split-Path -Parent $NodeExe) 'npm.cmd'),
                'npm.cmd'
            )
            foreach ($npmC in $npmCandidates) {
                if (Get-Command $npmC -ErrorAction SilentlyContinue) {
                    & $npmC install --omit=dev --no-audit --no-fund
                    break
                }
            }
            Start-Process -FilePath $PsExe -WorkingDirectory $AppRoot -WindowStyle Hidden -ArgumentList $launchArgs
            Start-Sleep -Seconds 2
        }
    } finally {
        Pop-Location
    }
}

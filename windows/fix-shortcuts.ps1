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

Write-Host '========================================================' -ForegroundColor Cyan
Write-Host '  Work Tracker - Start Menu Cleaner & Auto-Start Setup  ' -ForegroundColor Cyan
Write-Host '========================================================' -ForegroundColor Cyan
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
    Write-Host 'Please put Fix-WorkTracker-Shortcut.bat and fix-shortcuts.ps1 inside your WorkTracker folder and run it again.' -ForegroundColor Yellow
    exit 1
}

$WinDir = Join-Path $AppRoot 'windows'
$TrayPs1 = Join-Path $WinDir 'tray.ps1'
$SetupPs1 = Join-Path $WinDir 'setup.ps1'
$IconPath = Join-Path $WinDir 'worktracker.ico'
$NodeExe = Join-Path (Join-Path $AppRoot 'node') 'node.exe'
$ExpressPkg = Join-Path (Join-Path (Join-Path $AppRoot 'node_modules') 'express') 'package.json'

Write-Host "Found Work Tracker at: $AppRoot" -ForegroundColor Green

# Allow local signed/unblocked scripts under CurrentUser without needing Bypass everywhere
try { Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force -ErrorAction SilentlyContinue } catch {}
if (Test-Path $WinDir) {
    Get-ChildItem -Path $WinDir -Filter '*.ps1' -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
    foreach ($oldVbs in @('launch-tray.vbs', 'Open-WorkTracker.vbs')) {
        $vp = Join-Path $WinDir $oldVbs
        if (Test-Path -LiteralPath $vp) {
            & attrib.exe -R -S -H "$vp" | Out-Null
            Remove-Item -LiteralPath $vp -Force -ErrorAction SilentlyContinue
        }
    }
}

# Remove stale wscript.exe Run registry entry if left over from an older version
try {
    $OldRunPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    if ($null -ne (Get-ItemProperty -Path $OldRunPath -Name 'WorkTrackerV2' -ErrorAction SilentlyContinue)) {
        Remove-ItemProperty -Path $OldRunPath -Name 'WorkTrackerV2' -ErrorAction SilentlyContinue
        Write-Host '[OK] Removed legacy wscript registry startup entry.' -ForegroundColor Green
    }
} catch {}

# Auto-repair legacy v2.0-v2.7.0 tray.ps1 control-char bug if user is on an older folder
if (Test-Path -LiteralPath $TrayPs1) {
    try {
        $rawTray = [System.IO.File]::ReadAllText($TrayPs1)
        $patched = $false
        $badLf = "Join-Path `$AppRoot 'node" + [char]10 + "ode.exe'"
        $badCrLf = "Join-Path `$AppRoot 'node" + [char]13 + [char]10 + "ode.exe'"
        $goodNode = "Join-Path (Join-Path `$AppRoot 'node') 'node.exe'"
        if ($rawTray.Contains($badCrLf) -or $rawTray.Contains($badLf)) {
            $rawTray = $rawTray.Replace($badCrLf, $goodNode).Replace($badLf, $goodNode)
            $patched = $true
        }
        if ($rawTray.Contains([char]8 + 'rave.exe')) {
            $rawTray = $rawTray.Replace(([char]8 + 'rave.exe'), '\brave.exe')
            $patched = $true
        }
        if ($patched) {
            [System.IO.File]::WriteAllText($TrayPs1, $rawTray, [System.Text.Encoding]::ASCII)
            Write-Host '[OK] Patched older tray.ps1 Node/Browser paths.' -ForegroundColor Green
        }
    } catch {}
}

# 2. Find and remove ALL old/broken Work Tracker shortcuts across User & All-Users Start Menu / Startup
Write-Host '[1/3] Removing stuck old Start Menu shortcuts...' -ForegroundColor Yellow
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
    } else {
        Write-Host "      Removed: $lnk" -ForegroundColor Green
    }
}

if ($lockedLinks.Count -gt 0) {
    Write-Host '      Old shortcut requires Administrator access. Requesting Windows permission...' -ForegroundColor Yellow
    $tmpList = Join-Path $env:TEMP ("wt_locked_lnks_" + [Guid]::NewGuid().ToString('N') + '.txt')
    Set-Content -LiteralPath $tmpList -Value ($lockedLinks -join "`r`n") -Encoding UTF8
    try {
        $elevArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$($MyInvocation.MyCommand.Path)`"", '-ElevatedCleanupList', "`"$tmpList`"")
        Start-Process -FilePath $PsExe -Verb RunAs -Wait -ArgumentList $elevArgs
    } catch {
        Write-Host '      [WARN] Administrator prompt was canceled or blocked.' -ForegroundColor Yellow
    }
    Remove-Item -LiteralPath $tmpList -Force -ErrorAction SilentlyContinue

    foreach ($lnk in $lockedLinks) {
        if (-not (Test-Path -LiteralPath $lnk)) {
            Write-Host "      Removed with Admin rights: $lnk" -ForegroundColor Green
        } else {
            Write-Host "      [NOTE] Antivirus Shield is still holding a lock on: $lnk" -ForegroundColor Yellow
            Write-Host '             Pause Bitdefender Shield for 10 seconds and re-run if the old icon remains.' -ForegroundColor Yellow
        }
    }
}

# Ensure portable Node & express exist if setup never finished earlier
if (((-not (Test-Path $NodeExe)) -or (-not (Test-Path $ExpressPkg))) -and (Test-Path $SetupPs1)) {
    Write-Host 'Completing first-time Node.js runtime check...' -ForegroundColor Yellow
    & $SetupPs1
    exit 0
}

# 3. Create fresh VBS-free Start Menu shortcut & Windows Auto-Start shortcut
Write-Host '[2/3] Creating clean Start Menu & Windows Auto-Start shortcuts...' -ForegroundColor Yellow
$WshShell = New-Object -ComObject WScript.Shell
$TargetScript = if (Test-Path $TrayPs1) { $TrayPs1 } else { Join-Path $AppRoot 'launcher.ps1' }

$PrimaryStartLnk = Join-Path $UserStartMenu 'Work Tracker.lnk'
$FallbackStartLnk = Join-Path $UserStartMenu 'Work Tracker v2.lnk'
$CreatedStartLnk = $null

foreach ($candidateLnk in @($PrimaryStartLnk, $FallbackStartLnk)) {
    try {
        $sc = $WshShell.CreateShortcut($candidateLnk)
        $sc.TargetPath = $PsExe
        $sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TargetScript`""
        $sc.WorkingDirectory = $AppRoot
        $sc.WindowStyle = 7
        $sc.Description = 'Work Tracker (System Tray & App Window)'
        if (Test-Path $IconPath) { $sc.IconLocation = "$IconPath,0" }
        $sc.Save()
        $CreatedStartLnk = $candidateLnk
        break
    } catch {}
}

if ($CreatedStartLnk) {
    Write-Host "      [OK] Start Menu shortcut ready: $CreatedStartLnk" -ForegroundColor Green
}

$StartupLnk = Join-Path $UserStartup 'Work Tracker.lnk'
$FallbackStartupLnk = Join-Path $UserStartup 'Work Tracker v2.lnk'
foreach ($stCandidate in @($StartupLnk, $FallbackStartupLnk)) {
    try {
        $st = $WshShell.CreateShortcut($stCandidate)
        $st.TargetPath = $PsExe
        $st.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TargetScript`" -Silent"
        $st.WorkingDirectory = $AppRoot
        $st.WindowStyle = 7
        $st.Description = 'Work Tracker (Silent Tray Auto-Start)'
        if (Test-Path $IconPath) { $st.IconLocation = "$IconPath,0" }
        $st.Save()
        Write-Host "      [OK] Auto-Start with Windows enabled: $stCandidate" -ForegroundColor Green
        break
    } catch {}
}

try { & ie4uinit.exe -show | Out-Null } catch {}

# 4. Restart/Launch Work Tracker immediately
Write-Host '[3/3] Launching Work Tracker now...' -ForegroundColor Cyan
try {
    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        ($_.ExecutablePath -and ($_.ExecutablePath -ieq $NodeExe)) -or
        ($_.Name -ieq 'powershell.exe' -and $_.CommandLine -and ($_.CommandLine.IndexOf($AppRoot, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -and $_.ProcessId -ne $PID)
    }
    foreach ($p in $procs) {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    if ($procs) { Start-Sleep -Milliseconds 600 }
} catch {}

$launchArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$TargetScript`"")
Start-Process -FilePath $PsExe -WorkingDirectory $AppRoot -WindowStyle Hidden -ArgumentList $launchArgs
Start-Sleep -Seconds 2
Write-Host '[DONE] Work Tracker is running, pinned in Start Menu, and set to start automatically with Windows!' -ForegroundColor Green

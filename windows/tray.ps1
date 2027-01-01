param(
    [switch]$Silent
)

$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$WinDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppRoot = Split-Path -Parent $WinDir
$ServerJs = Join-Path $AppRoot 'server.js'
$PortableFlag = Join-Path $AppRoot 'portable.mode'
$DataDir = if ((Test-Path $PortableFlag) -or (-not $env:APPDATA)) { $AppRoot } else { Join-Path $env:APPDATA 'WorkTracker' }
if (-not (Test-Path $DataDir)) {
    New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
}
$ConfigFile = Join-Path $DataDir 'config.json'
$LegacyConfigFile = Join-Path $AppRoot 'config.json'
if (($DataDir -ne $AppRoot) -and (-not (Test-Path $ConfigFile)) -and (Test-Path $LegacyConfigFile)) {
    Copy-Item -LiteralPath $LegacyConfigFile -Destination $ConfigFile -Force -ErrorAction SilentlyContinue
}
$ErrLogFile = Join-Path $DataDir 'server-error.log'
$IconPath = Join-Path $WinDir 'worktracker.ico'
$ProfileDir = Join-Path $DataDir 'browser-profile'
$LegacyProfileDir = Join-Path $WinDir 'profile'
if ((-not (Test-Path $ProfileDir)) -and (Test-Path $LegacyProfileDir)) {
    $ProfileDir = $LegacyProfileDir
}
$TrayPs1 = Join-Path $WinDir 'tray.ps1'
$PsExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $PsExe)) { $PsExe = 'powershell.exe' }
$StartupLnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Work Tracker.lnk'
$LegacyRunPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$LegacyRunName = 'WorkTrackerV2'

function Find-NodeExe {
    $c1 = Join-Path (Join-Path $AppRoot 'node') 'node.exe'
    if (Test-Path -LiteralPath $c1) { return $c1 }
    $c2 = Join-Path (Join-Path (Join-Path $AppRoot 'runtime') 'node') 'node.exe'
    if (Test-Path -LiteralPath $c2) { return $c2 }
    $c3 = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    if (Test-Path -LiteralPath $c3) { return $c3 }
    $sys = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($sys -and $sys.Source) { return $sys.Source }
    return $null
}

function Get-AppConfig {
    $cfg = @{
        port = 1234
        host = '127.0.0.1'
        lanAccess = $false
        backupDir = ''
        backupPassword = ''
    }
    if (Test-Path $ConfigFile) {
        try {
            $raw = Get-Content -Path $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($raw.port) { $cfg.port = [int]$raw.port }
            if ($null -ne $raw.lanAccess) { $cfg.lanAccess = [bool]$raw.lanAccess }
            if ($raw.host) { $cfg.host = [string]$raw.host }
            if ($null -ne $raw.backupDir) { $cfg.backupDir = [string]$raw.backupDir }
            if ($null -ne $raw.backupPassword) { $cfg.backupPassword = [string]$raw.backupPassword }
        } catch {}
    }
    return $cfg
}

function Save-AppConfig {
    param([hashtable]$Cfg)
    $json = $Cfg | ConvertTo-Json -Depth 4
    Set-Content -Path $ConfigFile -Value $json -Encoding UTF8
}

function Get-AppPort {
    $cfg = Get-AppConfig
    return [int]$cfg.port
}

function Test-ServerHealth {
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

function Find-AppBrowser {
    $candidates = @(
        (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
        (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),
        (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
        (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'),
        (Join-Path $env:ProgramFiles 'BraveSoftware\Brave-Browser\Application\brave.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'BraveSoftware\Brave-Browser\Application\brave.exe'),
        (Join-Path $env:LOCALAPPDATA 'BraveSoftware\Brave-Browser\Application\brave.exe')
    )
    foreach ($p in $candidates) {
        if ($p -and (Test-Path -LiteralPath $p)) { return $p }
    }
    return $null
}

function Open-AppWindow {
    param([string]$Url)
    $browser = Find-AppBrowser
    if ($browser) {
        if (-not (Test-Path -LiteralPath $ProfileDir)) {
            New-Item -ItemType Directory -Path $ProfileDir -Force | Out-Null
        }
        $argList = @(
            "--app=$Url",
            "--user-data-dir=`"$ProfileDir`"",
            '--window-size=1280,820',
            '--no-first-run',
            '--no-default-browser-check'
        )
        Start-Process -FilePath $browser -WindowStyle Normal -ArgumentList $argList
    } else {
        Start-Process $Url
    }
}

function Get-LanIp {
    try {
        $ip = Get-NetIPAddress -AddressFamily IPv4 -PrefixOrigin Dhcp,Manual |
            Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notlike '*vEthernet*' } |
            Select-Object -First 1 -ExpandProperty IPAddress
        if ($ip) { return $ip }
    } catch {}
    return '127.0.0.1'
}

function Set-AutoStartEnabled {
    param([bool]$Enable)
    try {
        if ($null -ne (Get-ItemProperty -Path $LegacyRunPath -Name $LegacyRunName -ErrorAction SilentlyContinue)) {
            Remove-ItemProperty -Path $LegacyRunPath -Name $LegacyRunName -ErrorAction SilentlyContinue
        }
    } catch {}
    if ($Enable) {
        $WshShell = New-Object -ComObject WScript.Shell
        foreach ($stName in @('Work Tracker.lnk', 'Work Tracker v2.lnk')) {
            try {
                $Shortcut = $WshShell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) $stName))
                $Shortcut.TargetPath = $PsExe
                $Shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayPs1`" -Silent"
                $Shortcut.WorkingDirectory = $AppRoot
                $Shortcut.WindowStyle = 7
                $Shortcut.Description = 'Work Tracker v2 (Silent Tray Auto-Start)'
                if (Test-Path $IconPath) { $Shortcut.IconLocation = "$IconPath,0" }
                $Shortcut.Save()
                break
            } catch {}
        }
    } else {
        foreach ($stName in @('Work Tracker.lnk', 'Work Tracker v2.lnk')) {
            $sp = Join-Path ([Environment]::GetFolderPath('Startup')) $stName
            if (Test-Path -LiteralPath $sp) {
                Remove-Item -LiteralPath $sp -Force -ErrorAction SilentlyContinue
            }
        }
    }
}

function Test-AutoStartEnabled {
    $sDir = [Environment]::GetFolderPath('Startup')
    if ((Test-Path -LiteralPath (Join-Path $sDir 'Work Tracker.lnk')) -or (Test-Path -LiteralPath (Join-Path $sDir 'Work Tracker v2.lnk'))) {
        return $true
    }
    try {
        $legacy = Get-ItemProperty -Path $LegacyRunPath -Name $LegacyRunName -ErrorAction SilentlyContinue
        if ($null -ne $legacy) {
            Set-AutoStartEnabled -Enable $true
            return $true
        }
    } catch {}
    return $false
}

# Single-instance check: if tray is already running, ensure server is up, open window, and exit
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\WorkTrackerV2DesktopTray', [ref]$createdNew)
if (-not $createdNew) {
    if (-not $Silent) {
        $port = Get-AppPort
        Open-AppWindow -Url "http://127.0.0.1:$port"
    }
    exit 0
}

$script:ServerProc = $null
$script:IsStopping = $false

function Start-LocalServer {
    $port = Get-AppPort
    if (Test-ServerHealth -Port $port) { return $true }
    $resolvedNode = Find-NodeExe
    $expressPkg = Join-Path (Join-Path (Join-Path $AppRoot 'node_modules') 'express') 'package.json'
    if ((-not $resolvedNode) -or (-not (Test-Path -LiteralPath $expressPkg))) {
        [System.Windows.Forms.MessageBox]::Show(
            'Node.js runtime or dependencies are missing. Please double-click Start-WorkTracker.bat or windows\Setup-WorkTracker.bat once to finish setup.',
            'Work Tracker',
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Warning
        ) | Out-Null
        return $false
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $resolvedNode
    $psi.Arguments = "`"$ServerJs`""
    $psi.WorkingDirectory = $AppRoot
    $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $psi.CreateNoWindow = $true
    $psi.UseShellExecute = $false
    $psi.RedirectStandardError = $true
    $psi.EnvironmentVariables['PORT'] = [string]$port
    $psi.EnvironmentVariables['WT_DATA_DIR'] = $DataDir
    $psi.EnvironmentVariables['WT_MIGRATE_LEGACY'] = if ($DataDir -ne $AppRoot) { '1' } else { '0' }
    $script:ServerProc = [System.Diagnostics.Process]::Start($psi)

    for ($i = 0; $i -lt 35; $i++) {
        Start-Sleep -Milliseconds 250
        if (Test-ServerHealth -Port $port) { return $true }
        if ($script:ServerProc -and $script:ServerProc.HasExited) { break }
    }

    try {
        if ($script:ServerProc -and $script:ServerProc.HasExited) {
            $errText = $script:ServerProc.StandardError.ReadToEnd()
            if ($errText) { Set-Content -LiteralPath $ErrLogFile -Value $errText -Encoding UTF8 }
        }
    } catch {}
    return $false
}

function Stop-LocalServer {
    if ($script:ServerProc -and -not $script:ServerProc.HasExited) {
        try {
            $script:ServerProc.Kill()
            $script:ServerProc.WaitForExit(3000) | Out-Null
        } catch {}
    }
    $script:ServerProc = $null
    try {
        $localNode1 = Join-Path (Join-Path $AppRoot 'node') 'node.exe'
        $localNode2 = Join-Path (Join-Path (Join-Path $AppRoot 'runtime') 'node') 'node.exe'
        $orphans = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
            ($_.ExecutablePath -and (($_.ExecutablePath -ieq $localNode1) -or ($_.ExecutablePath -ieq $localNode2))) -or
            ($_.Name -ieq 'node.exe' -and $_.CommandLine -and ($_.CommandLine.IndexOf($AppRoot, [System.StringComparison]::OrdinalIgnoreCase) -ge 0))
        }
        foreach ($op in $orphans) {
            Stop-Process -Id $op.ProcessId -Force -ErrorAction SilentlyContinue
        }
    } catch {}
}

# Start server before showing tray
$started = Start-LocalServer
$port = Get-AppPort

# Create Tray Icon & Context Menu
$trayIcon = New-Object System.Windows.Forms.NotifyIcon
if (Test-Path $IconPath) {
    $trayIcon.Icon = New-Object System.Drawing.Icon($IconPath)
} else {
    $trayIcon.Icon = [System.Drawing.SystemIcons]::Application
}
$tipText = "Work Tracker (Local :$port)"
if ($tipText.Length -gt 63) { $tipText = $tipText.Substring(0, 63) }
$trayIcon.Text = $tipText
$trayIcon.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$miOpen = New-Object System.Windows.Forms.ToolStripMenuItem('Open Work Tracker')
$miOpen.Font = New-Object System.Drawing.Font($miOpen.Font, [System.Drawing.FontStyle]::Bold)
$miOpen.Add_Click({
    $p = Get-AppPort
    Start-LocalServer | Out-Null
    Open-AppWindow -Url "http://127.0.0.1:$p"
})

$miBrowser = New-Object System.Windows.Forms.ToolStripMenuItem('Open in Default Browser')
$miBrowser.Add_Click({
    $p = Get-AppPort
    Start-LocalServer | Out-Null
    Start-Process "http://127.0.0.1:$p"
})

$miRestart = New-Object System.Windows.Forms.ToolStripMenuItem('Restart Local Server')
$miRestart.Add_Click({
    $script:IsStopping = $true
    Stop-LocalServer
    $script:IsStopping = $false
    $ok = Start-LocalServer
    $p = Get-AppPort
    if ($ok) {
        $trayIcon.ShowBalloonTip(2500, 'Work Tracker', "Local server restarted on port $p.", [System.Windows.Forms.ToolTipIcon]::Info)
    } else {
        $trayIcon.ShowBalloonTip(3000, 'Work Tracker', 'Could not restart local server.', [System.Windows.Forms.ToolTipIcon]::Warning)
    }
})

$miAutoStart = New-Object System.Windows.Forms.ToolStripMenuItem('Start with Windows (Silent Tray)')
$miAutoStart.CheckOnClick = $true
$miAutoStart.Checked = Test-AutoStartEnabled
$miAutoStart.Add_Click({
    Set-AutoStartEnabled -Enable $miAutoStart.Checked
})

$cfgNow = Get-AppConfig
$miLan = New-Object System.Windows.Forms.ToolStripMenuItem('Allow Phone on Wi-Fi (LAN)')
$miLan.CheckOnClick = $true
$miLan.Checked = [bool]$cfgNow.lanAccess
$miLan.Add_Click({
    $cfg = Get-AppConfig
    $cfg.lanAccess = $miLan.Checked
    $cfg.host = if ($miLan.Checked) { '0.0.0.0' } else { '127.0.0.1' }
    Save-AppConfig -Cfg $cfg
    $script:IsStopping = $true
    Stop-LocalServer
    $script:IsStopping = $false
    Start-LocalServer | Out-Null
    $p = [int]$cfg.port
    if ($miLan.Checked) {
        $lanIp = Get-LanIp
        $trayIcon.ShowBalloonTip(4000, 'LAN Access Enabled', "Open on your phone: http://${lanIp}:${p}", [System.Windows.Forms.ToolTipIcon]::Info)
    } else {
        $trayIcon.ShowBalloonTip(2500, 'LAN Access Disabled', 'Restricted to this PC (127.0.0.1).', [System.Windows.Forms.ToolTipIcon]::Info)
    }
})

$miDataFolder = New-Object System.Windows.Forms.ToolStripMenuItem('Open Data & Backups Folder')
$miDataFolder.Add_Click({
    if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }
    Start-Process 'explorer.exe' -ArgumentList "`"$DataDir`""
})

$miFolder = New-Object System.Windows.Forms.ToolStripMenuItem('Open App Folder')
$miFolder.Add_Click({
    Start-Process 'explorer.exe' -ArgumentList "`"$AppRoot`""
})

$miQuit = New-Object System.Windows.Forms.ToolStripMenuItem('Quit Work Tracker')
$miQuit.Add_Click({
    $script:IsStopping = $true
    if ($watchdogTimer) { $watchdogTimer.Stop() }
    $trayIcon.Visible = $false
    $trayIcon.Dispose()
    Stop-LocalServer
    [System.Windows.Forms.Application]::Exit()
})

$menu.Items.Add($miOpen) | Out-Null
$menu.Items.Add($miBrowser) | Out-Null
$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator)) | Out-Null
$menu.Items.Add($miRestart) | Out-Null
$menu.Items.Add($miAutoStart) | Out-Null
$menu.Items.Add($miLan) | Out-Null
$menu.Items.Add($miDataFolder) | Out-Null
$menu.Items.Add($miFolder) | Out-Null
$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator)) | Out-Null
$menu.Items.Add($miQuit) | Out-Null

$trayIcon.ContextMenuStrip = $menu

$trayIcon.Add_MouseClick({
    param($sender, $e)
    if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
        $p = Get-AppPort
        Start-LocalServer | Out-Null
        Open-AppWindow -Url "http://127.0.0.1:$p"
    }
})

$watchdogTimer = New-Object System.Windows.Forms.Timer
$watchdogTimer.Interval = 15000
$watchdogTimer.Add_Tick({
    if ($script:IsStopping) { return }
    if ($script:ServerProc -and $script:ServerProc.HasExited) {
        Start-LocalServer | Out-Null
    }
})
$watchdogTimer.Start()

try {
    [Microsoft.Win32.SystemEvents]::add_SessionEnding({
        $script:IsStopping = $true
        if ($watchdogTimer) { $watchdogTimer.Stop() }
        Stop-LocalServer
        if ($trayIcon) { $trayIcon.Visible = $false }
    })
} catch {}

if (-not $Silent) {
    if ($started) {
        Open-AppWindow -Url "http://127.0.0.1:$port"
    } else {
        $detail = if (Test-Path -LiteralPath $ErrLogFile) { (Get-Content -LiteralPath $ErrLogFile -Raw -ErrorAction SilentlyContinue) } else { '' }
        $msg = "Work Tracker server could not start on port $port."
        if ($detail) { $msg = $msg + "`r`n`r`n" + $detail.Trim() }
        [System.Windows.Forms.MessageBox]::Show($msg, 'Work Tracker Startup Error', [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Warning) | Out-Null
    }
} elseif ($Silent) {
    $trayIcon.ShowBalloonTip(2000, 'Work Tracker', 'Running quietly in the system tray.', [System.Windows.Forms.ToolTipIcon]::Info)
}

try {
    [System.Windows.Forms.Application]::Run()
} finally {
    $script:IsStopping = $true
    if ($watchdogTimer) {
        $watchdogTimer.Stop()
        $watchdogTimer.Dispose()
    }
    Stop-LocalServer
    if ($trayIcon) { $trayIcon.Dispose() }
    if ($mutex) {
        try { $mutex.ReleaseMutex() } catch {}
        $mutex.Dispose()
    }
}

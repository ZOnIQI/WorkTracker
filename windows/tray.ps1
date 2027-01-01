param(
    [switch]$Silent
)

$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$WinDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppRoot = Split-Path -Parent $WinDir
$NodeDir = Join-Path $AppRoot 'node'
$NodeExe = Join-Path $NodeDir 'node.exe'
$ServerJs = Join-Path $AppRoot 'server.js'
$ConfigFile = Join-Path $AppRoot 'config.json'
$IconPath = Join-Path $WinDir 'worktracker.ico'
$ProfileDir = Join-Path $WinDir 'profile'
$TrayPs1 = Join-Path $WinDir 'tray.ps1'
$PsExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $PsExe)) { $PsExe = 'powershell.exe' }
$StartupLnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Work Tracker.lnk'
$LegacyRunPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$LegacyRunName = 'WorkTrackerV2'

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
        $resp = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
        if ($resp -and $resp.ok) { return $true }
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
        if ($p -and (Test-Path $p)) { return $p }
    }
    return $null
}

function Open-AppWindow {
    param([string]$Url)
    $browser = Find-AppBrowser
    if ($browser) {
        if (-not (Test-Path $ProfileDir)) {
            New-Item -ItemType Directory -Path $ProfileDir -Force | Out-Null
        }
        $argList = @(
            "--app=$Url",
            "--user-data-dir=`"$ProfileDir`"",
            '--window-size=1280,820',
            '--no-first-run',
            '--no-default-browser-check'
        )
        Start-Process -FilePath $browser -ArgumentList $argList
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
        $Shortcut = $WshShell.CreateShortcut($StartupLnk)
        $Shortcut.TargetPath = $PsExe
        $Shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayPs1`" -Silent"
        $Shortcut.WorkingDirectory = $AppRoot
        $Shortcut.WindowStyle = 7
        $Shortcut.Description = 'Work Tracker v2 (Silent Tray Auto-Start)'
        if (Test-Path $IconPath) {
            $Shortcut.IconLocation = "$IconPath,0"
        }
        $Shortcut.Save()
    } else {
        if (Test-Path $StartupLnk) {
            Remove-Item -LiteralPath $StartupLnk -Force -ErrorAction SilentlyContinue
        }
    }
}

function Test-AutoStartEnabled {
    if (Test-Path $StartupLnk) { return $true }
    try {
        $legacy = Get-ItemProperty -Path $LegacyRunPath -Name $LegacyRunName -ErrorAction SilentlyContinue
        if ($null -ne $legacy) {
            Set-AutoStartEnabled -Enable $true
            return $true
        }
    } catch {}
    return $false
}

# Single-instance check: if tray is already running, just open the window and exit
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

function Start-LocalServer {
    $port = Get-AppPort
    if (Test-ServerHealth -Port $port) { return $true }
    if (-not (Test-Path $NodeExe)) {
        [System.Windows.Forms.MessageBox]::Show(
            'Portable Node.js is missing. Please run windows\Setup-WorkTracker.bat first.',
            'Work Tracker',
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Warning
        ) | Out-Null
        return $false
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $NodeExe
    $psi.Arguments = "`"$ServerJs`""
    $psi.WorkingDirectory = $AppRoot
    $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $psi.CreateNoWindow = $true
    $psi.UseShellExecute = $false
    $script:ServerProc = [System.Diagnostics.Process]::Start($psi)

    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 250
        if (Test-ServerHealth -Port $port) { return $true }
    }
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
    Stop-LocalServer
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
    Stop-LocalServer
    Start-LocalServer | Out-Null
    $p = [int]$cfg.port
    if ($miLan.Checked) {
        $lanIp = Get-LanIp
        $trayIcon.ShowBalloonTip(4000, 'LAN Access Enabled', "Open on your phone: http://${lanIp}:${p}", [System.Windows.Forms.ToolTipIcon]::Info)
    } else {
        $trayIcon.ShowBalloonTip(2500, 'LAN Access Disabled', 'Restricted to this PC (127.0.0.1).', [System.Windows.Forms.ToolTipIcon]::Info)
    }
})

$miFolder = New-Object System.Windows.Forms.ToolStripMenuItem('Open App Folder')
$miFolder.Add_Click({
    Start-Process 'explorer.exe' -ArgumentList "`"$AppRoot`""
})

$miQuit = New-Object System.Windows.Forms.ToolStripMenuItem('Quit Work Tracker')
$miQuit.Add_Click({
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

if (-not $Silent -and $started) {
    Open-AppWindow -Url "http://127.0.0.1:$port"
} elseif ($Silent) {
    $trayIcon.ShowBalloonTip(2000, 'Work Tracker', 'Running quietly in the system tray.', [System.Windows.Forms.ToolTipIcon]::Info)
}

try {
    [System.Windows.Forms.Application]::Run()
} finally {
    Stop-LocalServer
    if ($trayIcon) { $trayIcon.Dispose() }
    if ($mutex) {
        try { $mutex.ReleaseMutex() } catch {}
        $mutex.Dispose()
    }
}

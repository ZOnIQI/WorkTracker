param(
    [switch]$Silent
)

$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$ClientDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigFile = Join-Path $ClientDir 'config.json'
$IconPath = Join-Path $ClientDir 'worktracker.ico'
$ProfileDir = Join-Path $ClientDir 'profile'
$TrayPs1 = Join-Path $ClientDir 'client-tray.ps1'
$PsExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $PsExe)) { $PsExe = 'powershell.exe' }
$StartupLnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Work Tracker.lnk'
$LegacyRunPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$LegacyRunName = 'WorkTrackerV2Client'

function Get-ServerUrl {
    if (Test-Path $ConfigFile) {
        try {
            $raw = Get-Content -Path $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($raw.serverUrl) { return ([string]$raw.serverUrl).Trim().TrimEnd('/') }
        } catch {}
    }
    return ''
}

function Save-ServerUrl {
    param([string]$Url)
    $clean = $Url.Trim().TrimEnd('/')
    if ($clean -and ($clean -notmatch '^https?://')) {
        $clean = 'http://' + $clean
    }
    $json = @{ serverUrl = $clean } | ConvertTo-Json -Depth 3
    Set-Content -Path $ConfigFile -Value $json -Encoding UTF8
    return $clean
}

function Show-UrlPrompt {
    param([string]$InitialUrl)
    $form = New-Object System.Windows.Forms.Form
    $form.Text = 'Work Tracker - Server URL'
    $form.Size = New-Object System.Drawing.Size(450, 175)
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true
    if (Test-Path $IconPath) {
        $form.Icon = New-Object System.Drawing.Icon($IconPath)
    }

    $lbl = New-Object System.Windows.Forms.Label
    $lbl.Text = 'Work Tracker Server URL:'
    $lbl.Location = New-Object System.Drawing.Point(16, 18)
    $lbl.Size = New-Object System.Drawing.Size(400, 20)
    $form.Controls.Add($lbl)

    $tb = New-Object System.Windows.Forms.TextBox
    $tb.Text = if ($InitialUrl) { $InitialUrl } else { 'http://192.168.1.100:1234' }
    $tb.Location = New-Object System.Drawing.Point(16, 44)
    $tb.Size = New-Object System.Drawing.Size(402, 26)
    $form.Controls.Add($tb)

    $btnOk = New-Object System.Windows.Forms.Button
    $btnOk.Text = 'Save'
    $btnOk.Location = New-Object System.Drawing.Point(254, 92)
    $btnOk.Size = New-Object System.Drawing.Size(78, 28)
    $btnOk.DialogResult = [System.Windows.Forms.DialogResult]::OK
    $form.AcceptButton = $btnOk
    $form.Controls.Add($btnOk)

    $btnCancel = New-Object System.Windows.Forms.Button
    $btnCancel.Text = 'Cancel'
    $btnCancel.Location = New-Object System.Drawing.Point(340, 92)
    $btnCancel.Size = New-Object System.Drawing.Size(78, 28)
    $btnCancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
    $form.CancelButton = $btnCancel
    $form.Controls.Add($btnCancel)

    if ($form.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        return $tb.Text.Trim()
    }
    return $null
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

function Open-ServerWindow {
    param([string]$Url)
    if (-not $Url) { return }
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
        Start-Process -FilePath $browser -WindowStyle Normal -ArgumentList $argList
    } else {
        Start-Process $Url
    }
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
        $Shortcut.WorkingDirectory = $ClientDir
        $Shortcut.WindowStyle = 7
        $Shortcut.Description = 'Work Tracker v2 (Server Tray Client Auto-Start)'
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

# Single-instance check
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\WorkTrackerV2ServerClientTray', [ref]$createdNew)
if (-not $createdNew) {
    if (-not $Silent) {
        $u = Get-ServerUrl
        if ($u) { Open-ServerWindow -Url $u }
    }
    exit 0
}

$serverUrl = Get-ServerUrl
if (-not $serverUrl) {
    $entered = Show-UrlPrompt -InitialUrl 'http://192.168.1.100:1234'
    if (-not $entered) { exit 0 }
    $serverUrl = Save-ServerUrl -Url $entered
}

$trayIcon = New-Object System.Windows.Forms.NotifyIcon
if (Test-Path $IconPath) {
    $trayIcon.Icon = New-Object System.Drawing.Icon($IconPath)
} else {
    $trayIcon.Icon = [System.Drawing.SystemIcons]::Application
}
$trayIcon.Text = 'Work Tracker (Server Client)'
$trayIcon.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$miOpen = New-Object System.Windows.Forms.ToolStripMenuItem('Open Work Tracker')
$miOpen.Font = New-Object System.Drawing.Font($miOpen.Font, [System.Drawing.FontStyle]::Bold)
$miOpen.Add_Click({
    $u = Get-ServerUrl
    if ($u) { Open-ServerWindow -Url $u }
})

$miBrowser = New-Object System.Windows.Forms.ToolStripMenuItem('Open in Default Browser')
$miBrowser.Add_Click({
    $u = Get-ServerUrl
    if ($u) { Start-Process $u }
})

$miChange = New-Object System.Windows.Forms.ToolStripMenuItem('Change Server URL...')
$miChange.Add_Click({
    $cur = Get-ServerUrl
    $entered = Show-UrlPrompt -InitialUrl $cur
    if ($entered) {
        $saved = Save-ServerUrl -Url $entered
        $trayIcon.ShowBalloonTip(2500, 'Work Tracker', "Server updated: $saved", [System.Windows.Forms.ToolTipIcon]::Info)
    }
})

$miAutoStart = New-Object System.Windows.Forms.ToolStripMenuItem('Start with Windows (Silent Tray)')
$miAutoStart.CheckOnClick = $true
$miAutoStart.Checked = Test-AutoStartEnabled
$miAutoStart.Add_Click({
    Set-AutoStartEnabled -Enable $miAutoStart.Checked
})

$miQuit = New-Object System.Windows.Forms.ToolStripMenuItem('Quit Tray Icon')
$miQuit.Add_Click({
    $trayIcon.Visible = $false
    $trayIcon.Dispose()
    [System.Windows.Forms.Application]::Exit()
})

$menu.Items.Add($miOpen) | Out-Null
$menu.Items.Add($miBrowser) | Out-Null
$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator)) | Out-Null
$menu.Items.Add($miChange) | Out-Null
$menu.Items.Add($miAutoStart) | Out-Null
$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator)) | Out-Null
$menu.Items.Add($miQuit) | Out-Null

$trayIcon.ContextMenuStrip = $menu

$trayIcon.Add_MouseClick({
    param($sender, $e)
    if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
        $u = Get-ServerUrl
        if ($u) { Open-ServerWindow -Url $u }
    }
})

if (-not $Silent) {
    Open-ServerWindow -Url $serverUrl
}

try {
    [System.Windows.Forms.Application]::Run()
} finally {
    if ($trayIcon) { $trayIcon.Dispose() }
    if ($mutex) {
        try { $mutex.ReleaseMutex() } catch {}
        $mutex.Dispose()
    }
}

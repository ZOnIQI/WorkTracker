$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$ClientDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigFile = Join-Path $ClientDir 'config.json'
$IconPath = Join-Path $ClientDir 'worktracker.ico'
$TrayPs1 = Join-Path $ClientDir 'client-tray.ps1'
$PsExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $PsExe)) { $PsExe = 'powershell.exe' }

Get-ChildItem -Path $ClientDir -Filter '*.ps1' -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
$oldVbs = Join-Path $ClientDir 'launch-client.vbs'
if (Test-Path $oldVbs) { Remove-Item -LiteralPath $oldVbs -Force -ErrorAction SilentlyContinue }

function Show-UrlDialog {
    param([string]$InitialUrl)
    $form = New-Object System.Windows.Forms.Form
    $form.Text = 'Work Tracker - Connect to Server'
    $form.Size = New-Object System.Drawing.Size(460, 185)
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true
    if (Test-Path $IconPath) {
        $form.Icon = New-Object System.Drawing.Icon($IconPath)
    }

    $lbl = New-Object System.Windows.Forms.Label
    $lbl.Text = 'Enter your Work Tracker server URL (LAN, Tailscale, or domain):'
    $lbl.Location = New-Object System.Drawing.Point(16, 18)
    $lbl.Size = New-Object System.Drawing.Size(420, 22)
    $form.Controls.Add($lbl)

    $tb = New-Object System.Windows.Forms.TextBox
    $tb.Text = $InitialUrl
    $tb.Location = New-Object System.Drawing.Point(16, 46)
    $tb.Size = New-Object System.Drawing.Size(412, 26)
    $form.Controls.Add($tb)

    $hint = New-Object System.Windows.Forms.Label
    $hint.Text = 'Example: http://192.168.1.100:1234  or  https://tracker.yourdomain.com'
    $hint.ForeColor = [System.Drawing.Color]::DimGray
    $hint.Location = New-Object System.Drawing.Point(16, 76)
    $hint.Size = New-Object System.Drawing.Size(420, 20)
    $form.Controls.Add($hint)

    $btnOk = New-Object System.Windows.Forms.Button
    $btnOk.Text = 'Save & Connect'
    $btnOk.Location = New-Object System.Drawing.Point(244, 108)
    $btnOk.Size = New-Object System.Drawing.Size(105, 28)
    $btnOk.DialogResult = [System.Windows.Forms.DialogResult]::OK
    $form.AcceptButton = $btnOk
    $form.Controls.Add($btnOk)

    $btnCancel = New-Object System.Windows.Forms.Button
    $btnCancel.Text = 'Cancel'
    $btnCancel.Location = New-Object System.Drawing.Point(355, 108)
    $btnCancel.Size = New-Object System.Drawing.Size(73, 28)
    $btnCancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
    $form.CancelButton = $btnCancel
    $form.Controls.Add($btnCancel)

    if ($form.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        return $tb.Text.Trim().TrimEnd('/')
    }
    return $null
}

$currentUrl = 'http://192.168.1.100:1234'
if (Test-Path $ConfigFile) {
    try {
        $existing = Get-Content -Path $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($existing.serverUrl) { $currentUrl = [string]$existing.serverUrl }
    } catch {}
}

$url = Show-UrlDialog -InitialUrl $currentUrl
if (-not $url) {
    Write-Host 'Setup canceled.'
    exit 0
}
if ($url -notmatch '^https?://') {
    $url = 'http://' + $url
}

# Save config.json
$cfgJson = @{ serverUrl = $url } | ConvertTo-Json -Depth 3
Set-Content -Path $ConfigFile -Value $cfgJson -Encoding UTF8

# Stop any running client tray instance from this folder before relaunching
try {
    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -ieq 'powershell.exe' -and $_.CommandLine -and ($_.CommandLine.IndexOf($ClientDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -and $_.ProcessId -ne $PID
    }
    foreach ($p in $procs) {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    if ($procs) { Start-Sleep -Milliseconds 400 }
} catch {}

# Create VBS-free Start Menu shortcut (with fallback if legacy .lnk is locked)
$StartMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$WshShell = New-Object -ComObject WScript.Shell
$ShortcutPath = Join-Path $StartMenuDir 'Work Tracker.lnk'
foreach ($cName in @('Work Tracker.lnk', 'Work Tracker v2.lnk')) {
    $cp = Join-Path $StartMenuDir $cName
    try {
        & attrib.exe -R -S -H "$cp" 2>$null | Out-Null
        $Shortcut = $WshShell.CreateShortcut($cp)
        $Shortcut.TargetPath = $PsExe
        $Shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayPs1`""
        $Shortcut.WorkingDirectory = $ClientDir
        $Shortcut.WindowStyle = 7
        $Shortcut.Description = 'Work Tracker v2 (Server Tray Client)'
        if (Test-Path $IconPath) { $Shortcut.IconLocation = "$IconPath,0" }
        $Shortcut.Save()
        $ShortcutPath = $cp
        break
    } catch {}
}

# Migrate legacy Registry Run autorun if present
try {
    $OldRunPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    $OldRunProp = Get-ItemProperty -Path $OldRunPath -Name 'WorkTrackerV2Client' -ErrorAction SilentlyContinue
    $StartupLnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Work Tracker.lnk'
    if ($null -ne $OldRunProp) {
        Remove-ItemProperty -Path $OldRunPath -Name 'WorkTrackerV2Client' -ErrorAction SilentlyContinue
        $StCut = $WshShell.CreateShortcut($StartupLnk)
        $StCut.TargetPath = $PsExe
        $StCut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayPs1`" -Silent"
        $StCut.WorkingDirectory = $ClientDir
        $StCut.WindowStyle = 7
        $StCut.Description = 'Work Tracker v2 (Server Tray Client Auto-Start)'
        if (Test-Path $IconPath) { $StCut.IconLocation = "$IconPath,0" }
        $StCut.Save()
    }
} catch {}

Write-Host "Saved server URL: $url" -ForegroundColor Green
Write-Host "Start Menu shortcut created: $ShortcutPath" -ForegroundColor Green
Write-Host 'Launching Work Tracker tray client...' -ForegroundColor Cyan
$launchArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$TrayPs1`"")
Start-Process -FilePath $PsExe -WorkingDirectory $ClientDir -WindowStyle Hidden -ArgumentList $launchArgs

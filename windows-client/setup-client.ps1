$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$ClientDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PortableFlag = Join-Path $ClientDir 'portable.mode'
$DataDir = if ((Test-Path $PortableFlag) -or (-not $env:APPDATA)) { $ClientDir } else { Join-Path $env:APPDATA 'WorkTrackerClient' }
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }

$ConfigFile = Join-Path $DataDir 'config.json'
$LegacyConfig = Join-Path $ClientDir 'config.json'
if (($DataDir -ne $ClientDir) -and (-not (Test-Path -LiteralPath $ConfigFile)) -and (Test-Path -LiteralPath $LegacyConfig)) {
    Copy-Item -LiteralPath $LegacyConfig -Destination $ConfigFile -Force -ErrorAction SilentlyContinue
}

$IconPath = Join-Path $ClientDir 'worktracker.ico'
$TrayPs1 = Join-Path $ClientDir 'client-tray.ps1'
$FixPs1 = Join-Path $ClientDir 'fix-client-shortcuts.ps1'
$PsExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $PsExe)) { $PsExe = 'powershell.exe' }

try { Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force -ErrorAction SilentlyContinue } catch {}
Get-ChildItem -Path $ClientDir -Filter '*.ps1' -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
$oldVbs = Join-Path $ClientDir 'launch-client.vbs'
if (Test-Path -LiteralPath $oldVbs) { Remove-Item -LiteralPath $oldVbs -Force -ErrorAction SilentlyContinue }

function Show-UrlDialog {
    param(
        [string]$InitialUrl,
        [bool]$DefaultAutoStart = $true
    )
    $form = New-Object System.Windows.Forms.Form
    $form.Text = 'Work Tracker - Connect to Server'
    $form.Size = New-Object System.Drawing.Size(460, 215)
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
    $lbl.Location = New-Object System.Drawing.Point(16, 16)
    $lbl.Size = New-Object System.Drawing.Size(420, 20)
    $form.Controls.Add($lbl)

    $tb = New-Object System.Windows.Forms.TextBox
    $tb.Text = $InitialUrl
    $tb.Location = New-Object System.Drawing.Point(16, 42)
    $tb.Size = New-Object System.Drawing.Size(412, 26)
    $form.Controls.Add($tb)

    $hint = New-Object System.Windows.Forms.Label
    $hint.Text = 'Example: http://192.168.1.100:1234  or  https://tracker.yourdomain.com'
    $hint.ForeColor = [System.Drawing.Color]::DimGray
    $hint.Location = New-Object System.Drawing.Point(16, 72)
    $hint.Size = New-Object System.Drawing.Size(420, 18)
    $form.Controls.Add($hint)

    $chkAuto = New-Object System.Windows.Forms.CheckBox
    $chkAuto.Text = 'Start automatically with Windows (Silent System Tray)'
    $chkAuto.Checked = $DefaultAutoStart
    $chkAuto.Location = New-Object System.Drawing.Point(16, 96)
    $chkAuto.Size = New-Object System.Drawing.Size(412, 22)
    $form.Controls.Add($chkAuto)

    $btnOk = New-Object System.Windows.Forms.Button
    $btnOk.Text = 'Save & Connect'
    $btnOk.Location = New-Object System.Drawing.Point(244, 132)
    $btnOk.Size = New-Object System.Drawing.Size(105, 28)
    $btnOk.DialogResult = [System.Windows.Forms.DialogResult]::OK
    $form.AcceptButton = $btnOk
    $form.Controls.Add($btnOk)

    $btnCancel = New-Object System.Windows.Forms.Button
    $btnCancel.Text = 'Cancel'
    $btnCancel.Location = New-Object System.Drawing.Point(355, 132)
    $btnCancel.Size = New-Object System.Drawing.Size(73, 28)
    $btnCancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
    $form.CancelButton = $btnCancel
    $form.Controls.Add($btnCancel)

    if ($form.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        return @{
            url = $tb.Text.Trim().TrimEnd('/')
            autoStart = [bool]$chkAuto.Checked
        }
    }
    return $null
}

$currentUrl = 'http://192.168.1.100:1234'
if (Test-Path -LiteralPath $ConfigFile) {
    try {
        $existing = Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($existing.serverUrl) { $currentUrl = [string]$existing.serverUrl }
    } catch {}
}

$dialogResult = Show-UrlDialog -InitialUrl $currentUrl -DefaultAutoStart $true
if (-not $dialogResult -or (-not $dialogResult.url)) {
    Write-Host 'Setup canceled.'
    exit 0
}
$url = [string]$dialogResult.url
if ($url -notmatch '^https?://') {
    $url = 'http://' + $url
}
$wantAutoStart = [bool]$dialogResult.autoStart

# Save config.json inside protected DataDir
$cfgJson = @{
    serverUrl = $url
    autoStartConfigured = $true
} | ConvertTo-Json -Depth 3
Set-Content -LiteralPath $ConfigFile -Value $cfgJson -Encoding UTF8

# Stop any running client tray instance before relaunching
try {
    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -ieq 'powershell.exe' -and $_.CommandLine -and ($_.CommandLine.IndexOf('client-tray.ps1', [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -and $_.ProcessId -ne $PID
    }
    foreach ($p in $procs) {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    if ($procs) { Start-Sleep -Milliseconds 400 }
} catch {}

# Clean old/locked shortcuts and remove legacy wscript registry Run entry
$StartMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$CommonStartDir = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'
$StartupDir = [Environment]::GetFolderPath('Startup')

try {
    $OldRunPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    if ($null -ne (Get-ItemProperty -Path $OldRunPath -Name 'WorkTrackerV2Client' -ErrorAction SilentlyContinue)) {
        Remove-ItemProperty -Path $OldRunPath -Name 'WorkTrackerV2Client' -ErrorAction SilentlyContinue
    }
} catch {}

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
if (($needsAdminClean.Count -gt 0) -and (Test-Path -LiteralPath $FixPs1)) {
    $tmpList = Join-Path $env:TEMP ("wt_csetup_lnks_" + [Guid]::NewGuid().ToString('N') + '.txt')
    Set-Content -LiteralPath $tmpList -Value ($needsAdminClean -join "`r`n") -Encoding UTF8
    try {
        $elevArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$FixPs1`"", '-ElevatedCleanupList', "`"$tmpList`"")
        Start-Process -FilePath $PsExe -Verb RunAs -Wait -ArgumentList $elevArgs
    } catch {}
    Remove-Item -LiteralPath $tmpList -Force -ErrorAction SilentlyContinue
}

# Create VBS-free Start Menu shortcut
$WshShell = New-Object -ComObject WScript.Shell
$ShortcutPath = Join-Path $StartMenuDir 'Work Tracker.lnk'
foreach ($cName in @('Work Tracker.lnk', 'Work Tracker v2.lnk')) {
    $cp = Join-Path $StartMenuDir $cName
    try {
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

# Configure Windows Startup shortcut according to checkbox
if ($wantAutoStart) {
    foreach ($stName in @('Work Tracker.lnk', 'Work Tracker v2.lnk')) {
        try {
            $StCut = $WshShell.CreateShortcut((Join-Path $StartupDir $stName))
            $StCut.TargetPath = $PsExe
            $StCut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayPs1`" -Silent"
            $StCut.WorkingDirectory = $ClientDir
            $StCut.WindowStyle = 7
            $StCut.Description = 'Work Tracker v2 (Server Tray Client Auto-Start)'
            if (Test-Path $IconPath) { $StCut.IconLocation = "$IconPath,0" }
            $StCut.Save()
            Write-Host "Windows Startup enabled: $(Join-Path $StartupDir $stName)" -ForegroundColor Green
            break
        } catch {}
    }
} else {
    foreach ($stName in @('Work Tracker.lnk', 'Work Tracker v2.lnk')) {
        $sp = Join-Path $StartupDir $stName
        if (Test-Path -LiteralPath $sp) { Remove-Item -LiteralPath $sp -Force -ErrorAction SilentlyContinue }
    }
}

Write-Host "Saved server URL: $url (Config: $ConfigFile)" -ForegroundColor Green
Write-Host "Start Menu shortcut created: $ShortcutPath" -ForegroundColor Green
Write-Host 'Launching Work Tracker tray client...' -ForegroundColor Cyan
$launchArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$TrayPs1`"")
Start-Process -FilePath $PsExe -WorkingDirectory $ClientDir -WindowStyle Hidden -ArgumentList $launchArgs

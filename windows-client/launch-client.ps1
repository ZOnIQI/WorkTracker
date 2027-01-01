param(
    [switch]$Silent
)

$ErrorActionPreference = 'SilentlyContinue'
$ClientDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigFile = Join-Path $ClientDir 'config.json'
$TrayPs1 = Join-Path $ClientDir 'client-tray.ps1'
$SetupPs1 = Join-Path $ClientDir 'setup-client.ps1'
$IconPath = Join-Path $ClientDir 'worktracker.ico'
$PsExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $PsExe)) { $PsExe = 'powershell.exe' }

Get-ChildItem -Path $ClientDir -Filter '*.ps1' -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
$oldVbs = Join-Path $ClientDir 'launch-client.vbs'
if (Test-Path $oldVbs) { Remove-Item -LiteralPath $oldVbs -Force -ErrorAction SilentlyContinue }

if (-not (Test-Path $ConfigFile)) {
    & $SetupPs1
    exit $LASTEXITCODE
}

try {
    $StartMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    $ShortcutPath = Join-Path $StartMenuDir 'Work Tracker.lnk'
    if (Test-Path $ShortcutPath) {
        $WshShell = New-Object -ComObject WScript.Shell
        $Shortcut = $WshShell.CreateShortcut($ShortcutPath)
        if ($Shortcut.TargetPath -match 'wscript' -or $Shortcut.Arguments -match '\.vbs') {
            $Shortcut.TargetPath = $PsExe
            $Shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayPs1`""
            $Shortcut.WorkingDirectory = $ClientDir
            $Shortcut.WindowStyle = 7
            $Shortcut.Description = 'Work Tracker v2 (Server Tray Client)'
            if (Test-Path $IconPath) { $Shortcut.IconLocation = "$IconPath,0" }
            $Shortcut.Save()
        }
    }
} catch {}

$argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$TrayPs1`"")
if ($Silent) { $argList += '-Silent' }
Start-Process -FilePath $PsExe -WorkingDirectory $ClientDir -WindowStyle Hidden -ArgumentList $argList

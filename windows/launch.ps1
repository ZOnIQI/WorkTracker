param(
    [switch]$Silent
)

$ErrorActionPreference = 'SilentlyContinue'
$WinDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppRoot = Split-Path -Parent $WinDir
$NodeDir = Join-Path $AppRoot 'node'
$NodeExe = Join-Path $NodeDir 'node.exe'
$ExpressPkg = Join-Path (Join-Path (Join-Path $AppRoot 'node_modules') 'express') 'package.json'
$TrayPs1 = Join-Path $WinDir 'tray.ps1'
$SetupPs1 = Join-Path $WinDir 'setup.ps1'
$IconPath = Join-Path $WinDir 'worktracker.ico'
$PsExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $PsExe)) { $PsExe = 'powershell.exe' }

# Clear Mark-of-the-Web on extracted PowerShell scripts and remove obsolete VBS launchers
Get-ChildItem -Path $WinDir -Filter '*.ps1' -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
foreach ($oldVbs in @('launch-tray.vbs', 'Open-WorkTracker.vbs')) {
    $vp = Join-Path $WinDir $oldVbs
    if (Test-Path $vp) { Remove-Item -LiteralPath $vp -Force -ErrorAction SilentlyContinue }
}

# Run first-time setup automatically if portable Node.js or express is missing
if ((-not (Test-Path $NodeExe)) -or (-not (Test-Path $ExpressPkg))) {
    & $SetupPs1
    exit $LASTEXITCODE
}

# Self-heal Start Menu shortcut if it still references legacy wscript/VBS
try {
    $StartMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    $ShortcutPath = Join-Path $StartMenuDir 'Work Tracker.lnk'
    if (Test-Path $ShortcutPath) {
        $WshShell = New-Object -ComObject WScript.Shell
        $Shortcut = $WshShell.CreateShortcut($ShortcutPath)
        if ($Shortcut.TargetPath -match 'wscript' -or $Shortcut.Arguments -match '\.vbs') {
            $Shortcut.TargetPath = $PsExe
            $Shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayPs1`""
            $Shortcut.WorkingDirectory = $AppRoot
            $Shortcut.WindowStyle = 7
            $Shortcut.Description = 'Work Tracker v2 (System Tray & App Window)'
            if (Test-Path $IconPath) { $Shortcut.IconLocation = "$IconPath,0" }
            $Shortcut.Save()
        }
    }
} catch {}

$argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$TrayPs1`"")
if ($Silent) { $argList += '-Silent' }
Start-Process -FilePath $PsExe -WorkingDirectory $AppRoot -WindowStyle Hidden -ArgumentList $argList

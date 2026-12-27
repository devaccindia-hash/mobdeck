# Installs (or removes) the MobDeck lock-screen helper: a Windows service that lets the phone's
# mouse and keyboard work while the PC is locked. Needs administrator rights.
#   powershell -ExecutionPolicy Bypass -File tools\install-lockscreen.ps1
#   powershell -ExecutionPolicy Bypass -File tools\install-lockscreen.ps1 -Uninstall
#
# Security note: with this installed, anyone with your MobDeck pairing token (.token) can use the
# lock screen, including typing in the password box. Remove it with -Uninstall if you don't want that.
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this as administrator.'
}

$name = 'MobDeckLock'
# Program Files is writable only by administrators, so a normal program can't replace the service file.
$dir = Join-Path $env:ProgramFiles 'MobDeck'
$exe = Join-Path $dir 'MobDeckLock.exe'
$root = Split-Path $PSScriptRoot -Parent

if (Get-Service $name -ErrorAction SilentlyContinue) {
    Write-Host 'Removing the old service...'
    sc.exe stop $name | Out-Null
    Start-Sleep 2
    Get-Process MobDeckLock -ErrorAction SilentlyContinue | Stop-Process -Force
    sc.exe delete $name | Out-Null
    Start-Sleep 1
}
if ($Uninstall) {
    Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host 'MobDeck lock-screen helper removed.' -ForegroundColor Green
    return
}

New-Item -ItemType Directory -Force $dir | Out-Null
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $csc -nologo -target:exe -platform:x64 -reference:System.ServiceProcess.dll "-out:$exe" (Join-Path $root 'server\lockscreen\MobDeckLock.cs')
if ($LASTEXITCODE -ne 0) { throw 'Compiling the helper failed.' }

$token = Join-Path $root '.token'
sc.exe create $name binPath= "`"$exe`" service `"$token`"" start= auto DisplayName= 'MobDeck lock screen helper' | Out-Null
sc.exe description $name 'Lets the MobDeck phone remote use the mouse and keyboard on the Windows lock screen.' | Out-Null
sc.exe failure $name reset= 60 actions= restart/5000 | Out-Null
sc.exe start $name | Out-Null
Start-Sleep 3
Get-Service $name | Format-Table Name, Status, StartType -AutoSize
Write-Host "Log: $env:ProgramData\MobDeck\lockscreen.log" -ForegroundColor Green

# MobDeck system controls: brightness, Wi-Fi, Bluetooth, airplane mode, night light, mobile hotspot.
# Runs in the background and reads one command per line; answers each with one line of JSON.
#   status                      -> {"ok":true,"state":{...}}
#   <setting> on|off|toggle     setting = wifi, bluetooth, airplane, nightlight, hotspot
#   brightness up|down|<0-100>
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime

# ---- WinRT helpers (await IAsyncOperation / IAsyncAction from PowerShell 5)
$asTaskOp = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($op, [Type]$type) {
    $task = $asTaskOp.MakeGenericMethod($type).Invoke($null, @($op))
    if (-not $task.Wait(15000)) { throw 'Windows did not answer in time' }
    $task.Result
}
[Windows.Devices.Radios.Radio, Windows.System.Devices, ContentType = WindowsRuntime] | Out-Null
[Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType = WindowsRuntime] | Out-Null
[Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager, Windows.Networking.NetworkOperators, ContentType = WindowsRuntime] | Out-Null

# ---- Airplane mode: the same switch as Windows' quick settings (Radio Management API)
Add-Type @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("DB3AFBFB-08E6-46C6-AA70-BF9A34C30AB7"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IRadioManager {
    [PreserveSig] int IsRMSupported(out uint state);
    [PreserveSig] int GetUIRadioInstances([MarshalAs(UnmanagedType.IUnknown)] out object instances);
    [PreserveSig] int GetSystemRadioState(out int enabled, out int reserved, out int reason);
    [PreserveSig] int SetSystemRadioState(int enabled);
    [PreserveSig] int Refresh();
    [PreserveSig] int OnHardwareSliderChange(int a, int b);
}
public static class Airplane {
    static IRadioManager Get() {
        return (IRadioManager)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("581333F6-28DB-41BE-BC7A-FF201F12F3F6")));
    }
    // Airplane mode is on when the system radio switch is off.
    public static bool IsOn() {
        int enabled, r1, r2;
        int hr = Get().GetSystemRadioState(out enabled, out r1, out r2);
        if (hr != 0) Marshal.ThrowExceptionForHR(hr);
        return enabled == 0;
    }
    public static void Set(bool on) {
        int hr = Get().SetSystemRadioState(on ? 0 : 1);
        if (hr != 0) Marshal.ThrowExceptionForHR(hr);
    }
}
'@

# ---- Radios (Wi-Fi, Bluetooth)
function Get-Radio([string]$kind) {
    Await ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus]) | Out-Null
    $all = Await ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
    $all | Where-Object { "$($_.Kind)" -eq $kind } | Select-Object -First 1
}
function Set-Radio([string]$kind, [bool]$on) {
    $r = Get-Radio $kind
    if (-not $r) { throw "This PC has no $kind" }
    $want = if ($on) { [Windows.Devices.Radios.RadioState]::On } else { [Windows.Devices.Radios.RadioState]::Off }
    $res = Await ($r.SetStateAsync($want)) ([Windows.Devices.Radios.RadioAccessStatus])
    if ("$res" -ne 'Allowed') { throw "Windows refused ($res)" }
}
function Radio-On([string]$kind) { $r = Get-Radio $kind; if ($r) { "$($r.State)" -eq 'On' } else { $null } }

# ---- Night light (stored by Windows as a small binary blob)
$NL = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\CloudStore\Store\DefaultAccount\Current\default$windows.data.bluelightreduction.bluelightreductionstate\windows.data.bluelightreduction.bluelightreductionstate'
function NightLight-On { if (-not (Test-Path $NL)) { return $null }; ((Get-ItemProperty $NL).Data)[18] -eq 0x15 }
function Set-NightLight([bool]$on) {
    if (-not (Test-Path $NL)) { throw 'Open Windows Settings > Display > Night light once first' }
    $d = [byte[]](Get-ItemProperty $NL).Data
    if ((NightLight-On) -eq $on) { return }
    if ($on) { $n = New-Object byte[] ($d.Length + 2); [Array]::Copy($d, 0, $n, 0, 23); $n[23] = 0x10; $n[24] = 0x00; [Array]::Copy($d, 23, $n, 25, $d.Length - 23); $n[18] = 0x15 }
    else { $n = New-Object byte[] ($d.Length - 2); [Array]::Copy($d, 0, $n, 0, 23); [Array]::Copy($d, 25, $n, 23, $d.Length - 25); $n[18] = 0x13 }
    for ($i = 10; $i -lt 15; $i++) { if ($n[$i] -ne 0xff) { $n[$i]++; break } } # "changed" stamp, so Windows applies it
    Set-ItemProperty $NL -Name Data -Value $n -Type Binary
}

# ---- Mobile hotspot (shares this PC's internet connection)
function Get-Tethering {
    $p = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
    if (-not $p) { throw 'This PC has no internet connection to share' }
    [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager]::CreateFromConnectionProfile($p)
}
function Hotspot-On { try { "$((Get-Tethering).TetheringOperationalState)" -eq 'On' } catch { $null } }
function Set-Hotspot([bool]$on) {
    $t = Get-Tethering
    $op = if ($on) { $t.StartTetheringAsync() } else { $t.StopTetheringAsync() }
    $res = Await $op ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult])
    if ("$($res.Status)" -ne 'Success') { throw "Hotspot: $($res.Status) $($res.AdditionalErrorMessage)".Trim() }
}

# ---- Brightness (built-in screens / screens Windows can dim)
function Get-Brightness { try { [int](Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness | Select-Object -First 1).CurrentBrightness } catch { $null } }
function Set-Brightness([int]$level) {
    $level = [Math]::Max(0, [Math]::Min(100, $level))
    $m = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $m) { throw 'This screen does not allow brightness control from Windows' }
    Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{ Timeout = 1; Brightness = [byte]$level } | Out-Null
    $level
}

function Status {
    $s = [ordered]@{}
    $s.brightness = Get-Brightness
    $s.wifi = Radio-On 'WiFi'
    $s.bluetooth = Radio-On 'Bluetooth'
    try { $s.airplane = [Airplane]::IsOn() } catch { $s.airplane = $null }
    $s.nightlight = NightLight-On
    $s.hotspot = Hotspot-On
    $s
}

$names = @{ wifi = 'Wi-Fi'; bluetooth = 'Bluetooth'; airplane = 'Airplane mode'; nightlight = 'Night light'; hotspot = 'Mobile hotspot' }
function Run([string]$line) {
    $p = $line.Trim().Split(' ')
    $what = $p[0]; $mode = if ($p.Count -gt 1) { $p[1] } else { 'toggle' }
    if ($what -eq 'status') { return @{ ok = $true; state = (Status) } }
    if ($what -eq 'power') {
        # Shut down / restart wait 10 seconds so they can still be cancelled ("power cancel").
        switch ($mode) {
            'shutdown' { & shutdown.exe /s /t 10 /c 'MobDeck: shutting down in 10 seconds' | Out-Null; if ($LASTEXITCODE) { throw "shutdown failed ($LASTEXITCODE)" }; return @{ ok = $true; message = 'Shutting down in 10 s'; pending = 'shutdown' } }
            'restart' { & shutdown.exe /r /t 10 /c 'MobDeck: restarting in 10 seconds' | Out-Null; if ($LASTEXITCODE) { throw "restart failed ($LASTEXITCODE)" }; return @{ ok = $true; message = 'Restarting in 10 s'; pending = 'restart' } }
            'cancel' { cmd /c 'shutdown /a >nul 2>nul'; return @{ ok = $true; message = $(if ($LASTEXITCODE -eq 0) { 'Shutdown cancelled' } else { 'Nothing to cancel' }) } }
            'sleep' {
                # Reply first, then sleep a second later (so the phone gets the answer).
                Start-Process powershell -WindowStyle Hidden -ArgumentList '-NoProfile', '-Command', 'Start-Sleep 1; Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState(''Suspend'', $false, $false) | Out-Null'
                return @{ ok = $true; message = 'PC going to sleep' }
            }
            default { throw "Unknown power action $mode" }
        }
    }
    if ($what -eq 'brightness') {
        $now = Get-Brightness
        if ($null -eq $now) { throw 'This screen does not allow brightness control from Windows' }
        $target = switch ($mode) { 'up' { $now + 10 } 'down' { $now - 10 } default { [int]$mode } }
        $set = Set-Brightness $target
        return @{ ok = $true; message = "Brightness $set%"; state = (Status) }
    }
    if (-not $names.ContainsKey($what)) { throw "Unknown setting $what" }
    $current = switch ($what) {
        'wifi' { Radio-On 'WiFi' } 'bluetooth' { Radio-On 'Bluetooth' } 'airplane' { [Airplane]::IsOn() }
        'nightlight' { NightLight-On } 'hotspot' { Hotspot-On }
    }
    $on = switch ($mode) { 'on' { $true } 'off' { $false } default { -not $current } }
    switch ($what) {
        'wifi' { Set-Radio 'WiFi' $on } 'bluetooth' { Set-Radio 'Bluetooth' $on } 'airplane' { [Airplane]::Set($on) }
        'nightlight' { Set-NightLight $on } 'hotspot' { Set-Hotspot $on }
    }
    Start-Sleep -Milliseconds 400 # let Windows settle before reading the new state
    @{ ok = $true; message = "$($names[$what]) $(if ($on) { 'on' } else { 'off' })"; state = (Status) }
}

[Console]::Out.WriteLine('{"ready":true}'); [Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
    try { $out = Run $line } catch { $out = @{ ok = $false; error = $_.Exception.Message -replace '^Exception calling .*?: "(.*)"$', '$1' } }
    [Console]::Out.WriteLine(($out | ConvertTo-Json -Compress -Depth 4)); [Console]::Out.Flush()
}

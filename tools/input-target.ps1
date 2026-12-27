# Test target for the phone's trackpad and keyboard: a window in the middle of the screen that
# records every click, scroll, key and typed character it receives, so tests never touch real apps.
# Prints one line per event:  down Left | up Right | wheel 120 ctrl | key Home ctrl | char a | pos x y
#   powershell -ExecutionPolicy Bypass -File tools\input-target.ps1 [-Seconds 120]
param([int]$Seconds = 120)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Fg {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
$out = [Console]::Out
function Emit($s) { $out.WriteLine($s); $out.Flush() }
$mods = {
    $m = @()
    if ([System.Windows.Forms.Control]::ModifierKeys -band [System.Windows.Forms.Keys]::Control) { $m += 'ctrl' }
    if ([System.Windows.Forms.Control]::ModifierKeys -band [System.Windows.Forms.Keys]::Shift) { $m += 'shift' }
    if ([System.Windows.Forms.Control]::ModifierKeys -band [System.Windows.Forms.Keys]::Alt) { $m += 'alt' }
    ($m -join '+')
}

$f = New-Object System.Windows.Forms.Form
$f.Text = 'MobDeck input test (closes by itself)'
$f.StartPosition = 'CenterScreen'
$f.Size = New-Object System.Drawing.Size(1000, 700)
$f.TopMost = $true
$f.KeyPreview = $true
$f.BackColor = [System.Drawing.Color]::FromArgb(24, 24, 24)
$label = New-Object System.Windows.Forms.Label
$label.Dock = 'Fill'
$label.ForeColor = [System.Drawing.Color]::Gainsboro
$label.Font = New-Object System.Drawing.Font('Segoe UI', 16)
$label.TextAlign = 'MiddleCenter'
$label.Text = "MobDeck test window`nRecording clicks, scrolls and keys from the phone."
$f.Controls.Add($label)

$down = { param($s, $e) Emit ("down {0}" -f $e.Button) }
$up = { param($s, $e) Emit ("up {0}" -f $e.Button) }
$wheel = { param($s, $e) Emit ("wheel {0} {1}" -f $e.Delta, (& $mods)) }
foreach ($c in @($f, $label)) { $c.Add_MouseDown($down); $c.Add_MouseUp($up); $c.Add_MouseWheel($wheel) }
$f.Add_KeyDown({ param($s, $e) Emit ("key {0} {1}" -f $e.KeyCode, (& $mods)); $e.SuppressKeyPress = $false })
$f.Add_KeyPress({ param($s, $e) if ([int]$e.KeyChar -ge 32) { Emit ("char {0}" -f $e.KeyChar) } })

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 100
$start = Get-Date
$last = ''
$timer.Add_Tick({
    $p = [System.Windows.Forms.Cursor]::Position
    $now = "pos $($p.X) $($p.Y)"
    if ($now -ne $last) { $script:last = $now; Emit $now }
    if (((Get-Date) - $start).TotalSeconds -gt $Seconds) { $f.Close() }
})
$f.Add_Shown({
    $f.Activate(); [Fg]::SetForegroundWindow($f.Handle) | Out-Null
    $r = $f.Bounds
    [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(($r.X + $r.Width / 2), ($r.Y + $r.Height / 2))
    Emit ("ready {0} {1} {2} {3} fg={4}" -f $r.X, $r.Y, $r.Width, $r.Height, ([Fg]::GetForegroundWindow() -eq $f.Handle))
    $timer.Start()
})
[System.Windows.Forms.Application]::Run($f)
Emit 'closed'

# MobDeck input helper.
# A long-running process that reads one JSON command per line on stdin and
# injects keyboard input with the Win32 SendInput API. Replies "ok" or "err <message>".
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class MobInput {
    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public InputUnion u; }

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    const uint INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_EXTENDEDKEY = 0x1;
    const uint KEYEVENTF_KEYUP = 0x2;
    const uint KEYEVENTF_UNICODE = 0x4;

    static bool IsExtended(ushort vk) {
        return (vk >= 0x21 && vk <= 0x2E) || (vk >= 0x5B && vk <= 0x5D) ||
               (vk >= 0xA6 && vk <= 0xB7) || vk == 0x6F || vk == 0x90 || vk == 0xA3 || vk == 0xA5;
    }

    static INPUT Key(ushort vk, ushort scan, uint flags) {
        INPUT i = new INPUT();
        i.type = INPUT_KEYBOARD;
        i.u.ki.wVk = vk;
        i.u.ki.wScan = scan;
        i.u.ki.dwFlags = flags;
        return i;
    }

    static void Send(List<INPUT> list) {
        if (list.Count == 0) return;
        uint sent = SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
        if (sent != list.Count) {
            throw new Exception("SendInput was blocked (error " + Marshal.GetLastWin32Error() +
                "). The focused window may be running as administrator.");
        }
    }

    public static void Combo(ushort[] vks) {
        List<INPUT> list = new List<INPUT>();
        foreach (ushort vk in vks) list.Add(Key(vk, 0, IsExtended(vk) ? KEYEVENTF_EXTENDEDKEY : 0));
        for (int j = vks.Length - 1; j >= 0; j--)
            list.Add(Key(vks[j], 0, KEYEVENTF_KEYUP | (IsExtended(vks[j]) ? KEYEVENTF_EXTENDEDKEY : 0)));
        Send(list);
    }

    // ---- mouse
    const uint MOVE = 0x1, WHEEL = 0x800, HWHEEL = 0x1000;

    static INPUT MouseIn(int dx, int dy, uint data, uint flags) {
        INPUT i = new INPUT();
        i.type = 0; // INPUT_MOUSE
        i.u.mi.dx = dx;
        i.u.mi.dy = dy;
        i.u.mi.mouseData = data;
        i.u.mi.dwFlags = flags;
        return i;
    }

    static void SendQuiet(params INPUT[] inputs) {
        SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void Move(int dx, int dy) { SendQuiet(MouseIn(dx, dy, 0, MOVE)); }

    public static void Wheel(int delta, bool horizontal) {
        SendQuiet(MouseIn(0, 0, unchecked((uint)delta), horizontal ? HWHEEL : WHEEL));
    }

    /// Pinch zoom: Ctrl + wheel. steps > 0 zooms in, < 0 zooms out. Ctrl is pressed and
    /// released in the same call, so it can never get stuck down.
    public static void Zoom(int steps) {
        SendQuiet(Key(0x11, 0, 0),
                  MouseIn(0, 0, unchecked((uint)(steps * 120)), WHEEL),
                  Key(0x11, 0, KEYEVENTF_KEYUP));
    }

    /// which: left | right | middle. action: down | up | click
    public static void Button(string which, string action) {
        uint down = which == "right" ? 0x8u : which == "middle" ? 0x20u : 0x2u;
        uint up = down << 1;
        if (action == "down") SendQuiet(MouseIn(0, 0, 0, down));
        else if (action == "up") SendQuiet(MouseIn(0, 0, 0, up));
        else SendQuiet(MouseIn(0, 0, 0, down), MouseIn(0, 0, 0, up));
    }

    public static void Text(string s) {
        List<INPUT> list = new List<INPUT>();
        foreach (char c in s) {
            if (c == '\r') continue;
            if (c == '\n' || c == '\t') {
                ushort vk = (ushort)(c == '\n' ? 0x0D : 0x09);
                list.Add(Key(vk, 0, 0));
                list.Add(Key(vk, 0, KEYEVENTF_KEYUP));
                continue;
            }
            list.Add(Key(0, c, KEYEVENTF_UNICODE));
            list.Add(Key(0, c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
        }
        Send(list);
    }
}
'@

[Console]::Out.WriteLine('ready')
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Trim() -eq '') { continue }

    # Fast path for mouse events (sent many times per second, no reply):
    #   m <dx> <dy>    move      w <delta>   wheel      h <delta>   horizontal wheel
    #   b <left|right|middle> <down|up|click>      z <steps>   zoom (Ctrl + wheel)
    $c = $line[0]
    if ($line.Length -gt 1 -and $line[1] -eq ' ' -and ($c -eq 'm' -or $c -eq 'w' -or $c -eq 'h' -or $c -eq 'b' -or $c -eq 'z')) {
        $p = $line.Split(' ')
        try {
            switch ($c) {
                'm' { [MobInput]::Move([int]$p[1], [int]$p[2]) }
                'w' { [MobInput]::Wheel([int]$p[1], $false) }
                'h' { [MobInput]::Wheel([int]$p[1], $true) }
                'b' { [MobInput]::Button($p[1], $p[2]) }
                'z' { [MobInput]::Zoom([int]$p[1]) }
            }
        } catch { }
        continue
    }

    try {
        $m = $line | ConvertFrom-Json
        switch ($m.op) {
            'combo' { [MobInput]::Combo([uint16[]]@($m.vks)) }
            'text'  { [MobInput]::Text([string]$m.text) }
            default { throw "Unknown op '$($m.op)'" }
        }
        [Console]::Out.WriteLine('ok')
    } catch {
        [Console]::Out.WriteLine('err ' + ($_.Exception.Message -replace '[\r\n]+', ' '))
    }
    [Console]::Out.Flush()
}

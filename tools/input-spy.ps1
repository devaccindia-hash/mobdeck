# Test helper: records Ctrl key and mouse wheel events that Windows receives, for N seconds.
# Used to check that a pinch on the phone arrives as Ctrl + wheel.
#   powershell -File tools\input-spy.ps1 -Seconds 20
param([int]$Seconds = 20)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class InputSpy {
    delegate IntPtr Proc(int n, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, Proc p, IntPtr mod, uint tid);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int n, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string n);

    static Proc mouseProc, keyProc;
    static IntPtr mouseHook, keyHook;
    public static List<string> Log = new List<string>();

    public static void Start() {
        mouseProc = OnMouse;
        keyProc = OnKey;
        IntPtr mod = GetModuleHandle(null);
        mouseHook = SetWindowsHookEx(14, mouseProc, mod, 0); // WH_MOUSE_LL
        keyHook = SetWindowsHookEx(13, keyProc, mod, 0);     // WH_KEYBOARD_LL
    }

    public static void Stop() {
        UnhookWindowsHookEx(mouseHook);
        UnhookWindowsHookEx(keyHook);
    }

    static IntPtr OnMouse(int n, IntPtr w, IntPtr l) {
        if (n >= 0 && (int)w == 0x20A) Log.Add("wheel " + (short)(Marshal.ReadInt32(l, 8) >> 16));
        return CallNextHookEx(IntPtr.Zero, n, w, l);
    }

    static IntPtr OnKey(int n, IntPtr w, IntPtr l) {
        if (n >= 0) {
            int vk = Marshal.ReadInt32(l);
            if (vk == 0x11 || vk == 0xA2 || vk == 0xA3) Log.Add(((int)w == 0x100 ? "ctrl down" : "ctrl up"));
        }
        return CallNextHookEx(IntPtr.Zero, n, w, l);
    }
}
'@

[InputSpy]::Start()
$end = (Get-Date).AddSeconds($Seconds)
while ((Get-Date) -lt $end) {
    [System.Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 5
}
[InputSpy]::Stop()
"--- events ---"
[InputSpy]::Log

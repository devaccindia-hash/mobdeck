// MobDeck lock-screen helper.
//
// Windows ignores simulated input from normal programs while the PC is locked: the lock screen
// lives on a separate, protected desktop. This helper makes the phone work there too.
//
//   MobDeckLock.exe service <token file>   Windows service (LocalSystem). Keeps one "agent" running
//                                           in the signed-in user's session.
//   MobDeckLock.exe agent <token file>     Runs as SYSTEM in the user's session. Takes commands from
//                                           the MobDeck server over a named pipe and injects them
//                                           on the lock screen.
//
// Safety:
//   - Injects ONLY while the session is locked. When unlocked it does nothing, so it can't be used
//     to click "Yes" on admin (UAC) prompts. MobDeck's normal input path handles the unlocked PC.
//   - The pipe accepts only the signed-in Windows user (and SYSTEM), and the first line must be
//     the MobDeck pairing token.
//   - Installed in Program Files (admin-only), so a normal program can't replace this file.
//
// Pipe protocol (one command per line, no replies except to "?"):
//   ?                 -> "locked" or "unlocked"
//   m dx dy | w delta | h delta | b left|right|middle down|up|click | z steps
//   k vk,vk,...       key combo (modifiers first)        t <base64 UTF-8>   type text
//
// Build: C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /target:exe /out:MobDeckLock.exe MobDeckLock.cs
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;

namespace MobDeckLock {

static class Native {
    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT { public uint type; public InputUnion u; }

    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetThreadDesktop(IntPtr desk);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool CloseDesktop(IntPtr desk);

    [DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("wtsapi32.dll", SetLastError = true)]
    public static extern bool WTSQuerySessionInformation(IntPtr server, int session, int infoClass, out IntPtr buffer, out int bytes);
    [DllImport("wtsapi32.dll")] public static extern void WTSFreeMemory(IntPtr p);
    [DllImport("wtsapi32.dll", SetLastError = true)] public static extern bool WTSQueryUserToken(uint session, out IntPtr token);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO {
        public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

    [DllImport("advapi32.dll", SetLastError = true)] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool DuplicateTokenEx(IntPtr token, uint access, IntPtr attrs, int impersonation, int type, out IntPtr newToken);
    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool SetTokenInformation(IntPtr token, int infoClass, ref uint info, int length);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CreateProcessAsUser(IntPtr token, string app, string cmd, IntPtr pa, IntPtr ta, bool inherit,
        uint flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll")] public static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
}

class Program {
    static int Main(string[] args) {
        string mode = args.Length > 0 ? args[0] : "";
        string tokenFile = args.Length > 1 ? args[1] : "";
        if (mode == "service") { ServiceBase.Run(new LockService(tokenFile)); return 0; }
        if (mode == "agent") return Agent.Run(tokenFile);
        Console.Error.WriteLine("usage: MobDeckLock.exe service|agent <token file>");
        return 2;
    }

    public static void Log(string text) {
        try {
            string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "MobDeck");
            Directory.CreateDirectory(dir);
            string file = Path.Combine(dir, "lockscreen.log");
            if (File.Exists(file) && new FileInfo(file).Length > 200000) File.Delete(file);
            File.AppendAllText(file, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + text + Environment.NewLine);
        } catch { }
    }
}

// ------------------------------------------------------------------ service
class LockService : ServiceBase {
    readonly string tokenFile;
    Thread loop;
    volatile bool running;
    Process agent;
    uint agentSession = 0xFFFFFFFF;

    public LockService(string tokenFile) { this.tokenFile = tokenFile; ServiceName = "MobDeckLock"; }

    protected override void OnStart(string[] args) {
        running = true;
        loop = new Thread(Watch);
        loop.IsBackground = true;
        loop.Start();
        Program.Log("service started");
    }

    protected override void OnStop() {
        running = false;
        StopAgent();
        Program.Log("service stopped");
    }

    // Keep exactly one agent running in the session at the physical console.
    void Watch() {
        while (running) {
            try {
                uint session = Native.WTSGetActiveConsoleSessionId();
                bool alive = agent != null && !agent.HasExited;
                if (session != 0xFFFFFFFF && session != 0 && (!alive || session != agentSession)) {
                    StopAgent();
                    agent = StartAgent(session);
                    agentSession = session;
                }
            } catch (Exception e) {
                Program.Log("watch: " + e.Message);
            }
            Thread.Sleep(2000);
        }
    }

    void StopAgent() {
        try { if (agent != null && !agent.HasExited) agent.Kill(); } catch { }
        agent = null;
    }

    // Start "agent" as SYSTEM inside the user's session, so it can reach the lock screen there.
    Process StartAgent(uint session) {
        IntPtr own, dup;
        if (!Native.OpenProcessToken(Native.GetCurrentProcess(), 0xF01FF /*TOKEN_ALL_ACCESS*/, out own)) throw new Exception("OpenProcessToken " + Marshal.GetLastWin32Error());
        try {
            if (!Native.DuplicateTokenEx(own, 0x02000000 /*MAXIMUM_ALLOWED*/, IntPtr.Zero, 2, 1 /*primary*/, out dup)) throw new Exception("DuplicateTokenEx " + Marshal.GetLastWin32Error());
        } finally { Native.CloseHandle(own); }
        try {
            uint s = session;
            if (!Native.SetTokenInformation(dup, 12 /*TokenSessionId*/, ref s, 4)) throw new Exception("SetTokenInformation " + Marshal.GetLastWin32Error());
            string exe = Process.GetCurrentProcess().MainModule.FileName;
            Native.STARTUPINFO si = new Native.STARTUPINFO();
            si.cb = Marshal.SizeOf(typeof(Native.STARTUPINFO));
            si.lpDesktop = "winsta0\\default";
            Native.PROCESS_INFORMATION pi;
            string cmd = "\"" + exe + "\" agent \"" + tokenFile + "\"";
            if (!Native.CreateProcessAsUser(dup, null, cmd, IntPtr.Zero, IntPtr.Zero, false, 0x08000000 /*CREATE_NO_WINDOW*/,
                    IntPtr.Zero, Path.GetDirectoryName(exe), ref si, out pi)) {
                throw new Exception("CreateProcessAsUser " + Marshal.GetLastWin32Error());
            }
            Native.CloseHandle(pi.hThread);
            Native.CloseHandle(pi.hProcess);
            Program.Log("agent started in session " + session + " (pid " + pi.dwProcessId + ")");
            return Process.GetProcessById(pi.dwProcessId);
        } finally { Native.CloseHandle(dup); }
    }
}

// -------------------------------------------------------------------- agent
static class Agent {
    const string PIPE = "mobdeck-lock";
    static IntPtr desktop = IntPtr.Zero;
    static DateTime lockCheckedAt = DateTime.MinValue;
    static bool lockedCache;

    public static int Run(string tokenFile) {
        int session = Process.GetCurrentProcess().SessionId;
        Program.Log("agent running in session " + session + " as " + WindowsIdentity.GetCurrent().Name);
        while (true) {
            try {
                using (NamedPipeServerStream pipe = new NamedPipeServerStream(PIPE, PipeDirection.InOut, 1,
                           PipeTransmissionMode.Byte, PipeOptions.None, 4096, 4096, PipeAccess(session))) {
                    pipe.WaitForConnection();
                    Serve(pipe, tokenFile);
                }
            } catch (Exception e) {
                Program.Log("agent: " + e.Message);
                Thread.Sleep(1000);
            }
        }
    }

    // Only SYSTEM and the user signed in to this session may connect.
    static PipeSecurity PipeAccess(int session) {
        PipeSecurity ps = new PipeSecurity();
        ps.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
        IntPtr userToken;
        if (Native.WTSQueryUserToken((uint)session, out userToken)) {
            try {
                using (WindowsIdentity user = new WindowsIdentity(userToken)) {
                    ps.AddAccessRule(new PipeAccessRule(user.User, PipeAccessRights.ReadWrite, AccessControlType.Allow));
                }
            } finally { Native.CloseHandle(userToken); }
        } else {
            throw new Exception("no signed-in user in session " + session);
        }
        return ps;
    }

    static void Serve(NamedPipeServerStream pipe, string tokenFile) {
        StreamReader reader = new StreamReader(pipe, new UTF8Encoding(false));
        StreamWriter writer = new StreamWriter(pipe, new UTF8Encoding(false));
        writer.AutoFlush = true;
        string expected = File.ReadAllText(tokenFile).Trim();
        string first = reader.ReadLine();
        if (first == null || !SlowEquals(first.Trim(), expected)) {
            Program.Log("rejected a connection (wrong token)");
            return;
        }
        Program.Log("MobDeck connected");
        string line;
        while ((line = reader.ReadLine()) != null) {
            if (line == "?") { writer.WriteLine(Locked() ? "locked" : "unlocked"); continue; }
            if (!Locked()) continue; // unlocked: the normal MobDeck input path handles it
            try { Execute(line); } catch (Exception e) { Program.Log("command failed: " + e.Message); }
        }
        Program.Log("MobDeck disconnected");
    }

    static bool SlowEquals(string a, string b) {
        if (a.Length != b.Length) return false;
        int diff = 0;
        for (int i = 0; i < a.Length; i++) diff |= a[i] ^ b[i];
        return diff == 0;
    }

    // Is this session locked? (cached briefly: mouse moves arrive ~60 times a second)
    static bool Locked() {
        if ((DateTime.UtcNow - lockCheckedAt).TotalMilliseconds < 250) return lockedCache;
        lockCheckedAt = DateTime.UtcNow;
        IntPtr buf; int bytes;
        bool locked = false;
        if (Native.WTSQuerySessionInformation(IntPtr.Zero, -1, 25 /*WTSSessionInfoEx*/, out buf, out bytes)) {
            // WTSINFOEX: Level (4) + WTSINFOEX_LEVEL1: SessionId (4), SessionState (4), SessionFlags (4)
            int flags = Marshal.ReadInt32(buf, 12);
            locked = flags == 0; // WTS_SESSIONSTATE_LOCK
            Native.WTSFreeMemory(buf);
        }
        lockedCache = locked;
        return locked;
    }

    // Follow Windows to whichever desktop has the input (the lock screen while locked).
    static void UseInputDesktop() {
        IntPtr d = Native.OpenInputDesktop(0, false, 0x10000000 /*GENERIC_ALL*/);
        if (d == IntPtr.Zero) throw new Exception("OpenInputDesktop " + Marshal.GetLastWin32Error());
        if (!Native.SetThreadDesktop(d)) { Native.CloseDesktop(d); throw new Exception("SetThreadDesktop " + Marshal.GetLastWin32Error()); }
        if (desktop != IntPtr.Zero) Native.CloseDesktop(desktop);
        desktop = d;
    }

    static void Execute(string line) {
        string[] p = line.Split(' ');
        UseInputDesktop();
        switch (p[0]) {
            case "m": Send(Mouse(int.Parse(p[1]), int.Parse(p[2]), 0, 0x1)); break;
            case "w": Send(Mouse(0, 0, unchecked((uint)int.Parse(p[1])), 0x800)); break;
            case "h": Send(Mouse(0, 0, unchecked((uint)int.Parse(p[1])), 0x1000)); break;
            case "b": Button(p[1], p[2]); break;
            case "z": {
                int steps = int.Parse(p[1]);
                Send(Key(0x11, 0, 0), Mouse(0, 0, unchecked((uint)(steps * 120)), 0x800), Key(0x11, 0, 0x2));
                break;
            }
            case "k": Combo(p[1]); break;
            case "t": Text(Encoding.UTF8.GetString(Convert.FromBase64String(p[1]))); break;
        }
    }

    static Native.INPUT Mouse(int dx, int dy, uint data, uint flags) {
        Native.INPUT i = new Native.INPUT();
        i.type = 0;
        i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.mouseData = data; i.u.mi.dwFlags = flags;
        return i;
    }

    static Native.INPUT Key(ushort vk, ushort scan, uint flags) {
        Native.INPUT i = new Native.INPUT();
        i.type = 1;
        i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags;
        return i;
    }

    static bool IsExtended(ushort vk) {
        return (vk >= 0x21 && vk <= 0x2E) || (vk >= 0x5B && vk <= 0x5D) ||
               (vk >= 0xA6 && vk <= 0xB7) || vk == 0x6F || vk == 0x90 || vk == 0xA3 || vk == 0xA5;
    }

    static void Send(params Native.INPUT[] inputs) {
        Native.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(Native.INPUT)));
    }

    static void Button(string which, string action) {
        uint down = which == "right" ? 0x8u : which == "middle" ? 0x20u : 0x2u;
        uint up = down << 1;
        if (action == "down") Send(Mouse(0, 0, 0, down));
        else if (action == "up") Send(Mouse(0, 0, 0, up));
        else Send(Mouse(0, 0, 0, down), Mouse(0, 0, 0, up));
    }

    static void Combo(string csv) {
        List<ushort> vks = new List<ushort>();
        foreach (string s in csv.Split(',')) { ushort v; if (ushort.TryParse(s, out v)) vks.Add(v); }
        List<Native.INPUT> list = new List<Native.INPUT>();
        foreach (ushort vk in vks) list.Add(Key(vk, 0, IsExtended(vk) ? 0x1u : 0u));
        for (int j = vks.Count - 1; j >= 0; j--) list.Add(Key(vks[j], 0, 0x2u | (IsExtended(vks[j]) ? 0x1u : 0u)));
        if (list.Count > 0) Send(list.ToArray());
    }

    static void Text(string s) {
        List<Native.INPUT> list = new List<Native.INPUT>();
        foreach (char c in s) {
            if (c == '\r') continue;
            if (c == '\n' || c == '\t') {
                ushort vk = (ushort)(c == '\n' ? 0x0D : 0x09);
                list.Add(Key(vk, 0, 0)); list.Add(Key(vk, 0, 0x2));
                continue;
            }
            list.Add(Key(0, c, 0x4)); list.Add(Key(0, c, 0x4 | 0x2));
        }
        if (list.Count > 0) Send(list.ToArray());
    }
}
}

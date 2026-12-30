// A small program for the tests of a Vibe session's walls on Windows (issue #848): what a command could do there that Node
// has no call for. Compiled with Windows' own compiler, as Ledung's launcher is.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SOURCE = String.raw`
using System; using System.ComponentModel; using System.Linq; using System.Runtime.InteropServices; using System.Text;
static class Probe {
  static void Ok(bool b, string what) { if (!b) throw new Win32Exception(Marshal.GetLastWin32Error(), what); }
  static int Start(string[] command, IntPtr parent, string desktop) {
    var si = new SIX(); si.S.cb = Marshal.SizeOf(si); si.S.desktop = desktop; if (parent == IntPtr.Zero) { si.S.flags = 0x100; si.S.i = GetStdHandle(-10); si.S.o = GetStdHandle(-11); si.S.e = GetStdHandle(-12); } var size = IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
    si.L = Marshal.AllocHGlobal(size); Ok(InitializeProcThreadAttributeList(si.L, parent == IntPtr.Zero ? 0 : 1, 0, ref size), "list");
    if (parent != IntPtr.Zero) { var at = Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(at, parent); Ok(UpdateProcThreadAttribute(si.L, 0, new IntPtr(0x20000), at, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero), "parent"); }
    PI pi; Ok(CreateProcess(null, new StringBuilder(string.Join(" ", command.Select(c => "\"" + c + "\""))), IntPtr.Zero, IntPtr.Zero, parent == IntPtr.Zero, 0x08080000, IntPtr.Zero, null, ref si, out pi), "start");
    WaitForSingleObject(pi.p, 60000); int code; GetExitCodeProcess(pi.p, out code); return code;
  }
  static string Name(IntPtr h) { var b = new StringBuilder(256); int n; Ok(GetUserObjectInformation(h, 2, b, 512, out n), "name"); return b.ToString(); }
  static int Main(string[] a) {
    try {
      // With the rights of another program: what it starts as that one's child has them.
      if (a[0] == "as") { var h = OpenProcess(0x80, false, int.Parse(a[1])); Ok(h != IntPtr.Zero, "open"); return Start(a.Skip(2).ToArray(), h, null); }
      // Which of the ways into another program are open: to end it, start a thread, write and read its memory, take its handles, be its parent, change its rules.
      if (a[0] == "ways") { foreach (var x in new uint[] { 0x1, 0x2, 0x20, 0x10, 0x40, 0x80, 0x40000 }) { var h = OpenProcess(x, false, int.Parse(a[1])); if (h != IntPtr.Zero) Console.Write("0x" + x.ToString("x") + " "); } return 0; }
      if (a[0] == "desktop") { Console.WriteLine(Name(GetThreadDesktop(GetCurrentThreadId()))); return 0; }
      // Where a service's programs run: a window station and desktop that are not a signed-in person's.
      if (a[0] == "as-service") {
        var s = CreateWindowStation(null, 0, 0xe037f, IntPtr.Zero); Ok(s != IntPtr.Zero && SetProcessWindowStation(s), "station");
        Ok(CreateDesktop("Default", IntPtr.Zero, IntPtr.Zero, 0, 0xe01ff, IntPtr.Zero) != IntPtr.Zero, "desktop"); return Start(a.Skip(1).ToArray(), IntPtr.Zero, Name(s) + "\\Default");
      }
      // Whether that program, and what it starts from then on, may write past access rules, as an administrator's can: "on" or
      // "off". Says which it was; "none" for a user who hasn't got it.
      if (a[0] == "restore") {
        var h = OpenProcess(0x400, false, int.Parse(a[1])); IntPtr t; Ok(h != IntPtr.Zero, "open"); Ok(OpenProcessToken(h, 0x28, out t), "token");
        var to = new TP { N = 1, A = a[2] == "on" ? 2 : 0 }; TP was; int n; Ok(LookupPrivilegeValue(null, "SeRestorePrivilege", out to.L), "name");
        bool done = AdjustTokenPrivileges(t, false, ref to, Marshal.SizeOf(to), out was, out n); int e = Marshal.GetLastWin32Error();
        if (done && e == 1300) { Console.Write("none"); return 0; }
        if (!done || e != 0) throw new Win32Exception(e, "adjust");
        // Windows gives back only what it changed.
        Console.Write(was.N == 0 ? a[2] : a[2] == "on" ? "off" : "on"); return 0;
      }
      return 9;
    } catch (Win32Exception e) { Console.WriteLine(e.Message + " " + e.NativeErrorCode); return 5; }
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct SI { public int cb; public string r, desktop, title; public int x, y, xs, ys, xc, yc, fill, flags; public short show, cb2; public IntPtr r2, i, o, e; }
  [StructLayout(LayoutKind.Sequential)] struct SIX { public SI S; public IntPtr L; }
  [StructLayout(LayoutKind.Sequential)] struct PI { public IntPtr p, t; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential, Pack = 4)] struct TP { public int N; public long L; public int A; }
  [DllImport("advapi32", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint a, out IntPtr t);
  [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool LookupPrivilegeValue(string s, string n, out long l);
  [DllImport("advapi32", SetLastError = true)] static extern bool AdjustTokenPrivileges(IntPtr t, bool all, ref TP to, int size, out TP was, out int n);
  [DllImport("kernel32", SetLastError = true)] static extern IntPtr OpenProcess(uint a, bool i, int pid);
  [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr h, out int c);
  [DllImport("kernel32")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32")] static extern int GetCurrentThreadId();
  [DllImport("kernel32", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr l, int n, int f, ref IntPtr s);
  [DllImport("kernel32", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr l, uint f, IntPtr a, IntPtr v, IntPtr s, IntPtr p, IntPtr r);
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr a, IntPtr b, bool inh, uint f, IntPtr env, string cwd, ref SIX si, out PI pi);
  [DllImport("user32")] static extern IntPtr GetThreadDesktop(int t);
  [DllImport("user32", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowStation(string n, int f, uint a, IntPtr sa);
  [DllImport("user32", SetLastError = true)] static extern bool SetProcessWindowStation(IntPtr h);
  [DllImport("user32", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateDesktop(string n, IntPtr d, IntPtr m, int f, uint a, IntPtr sa);
  [DllImport("user32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int i, StringBuilder b, int n, out int need);
}
`;

/** Makes it in `dir`, once, and gives its path. */
export function windowsProbe(dir: string): string {
  const exe = path.join(dir, 'probe.exe');
  if (!fs.existsSync(exe)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'probe.cs'), SOURCE);
    const compiler = ['Framework64', 'FrameworkArm64', 'Framework'].map((d) => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', d, 'v4.0.30319', 'csc.exe')).find((f) => fs.existsSync(f))!;
    execFileSync(compiler, ['/nologo', '/out:probe.exe', 'probe.cs'], { cwd: dir, windowsHide: true });
  }
  return exe;
}

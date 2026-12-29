// The program that keeps a Mistral Vibe session in bounds on Windows (issue #848), where nothing like macOS's sandbox-exec
// is at hand. C# source: Ledung compiles it once with the compiler every Windows has (vibe-windows.ts), so no program
// comes with Ledung and nothing is installed. What was tried first, and what gets past it, is on issue #848 ("First step").
//
// Three things together, all without administrator rights:
// - Low integrity: Windows then refuses every write to what isn't labelled low, and the person's other programs refuse its
//   messages, handles and COM calls. Only the project and folders of Ledung's own get that label.
// - A restricted token with made-up identities: one for each folder a session works in (`sid`), one for the project that
//   folder is of, its worktrees included (`project`), and one for all of Vibe (`common`). No other program has them, so a
//   rule that denies them stops Vibe alone, reading too, and nobody else.
// - A job object that ends the session's processes with the launcher, also when that is stopped hard; and a third made-up
//   identity, of this one session, by which the launcher finds what was started outside the job, as Vibe 3.2.9 does with a
//   command's detached programs.
//
// All of a person's programs are one user's, and Windows lets a file's owner change its rules and one program open another
// of the same user. So each path with a rule also has one for its owner (OWNER), the processes have rules that name the
// project (Token), and the lock is a file no restricted program can open (Locked).
//
// The rules are on the person's own files, so they are written down in the `rules` folder before they are set, with who
// uses them, and undone when the last user is gone: by `run` as it ends, or by `recover` after a crash or a restart.
export const LAUNCHER_SOURCE = String.raw`
using System; using System.Collections.Generic; using System.ComponentModel; using System.Diagnostics; using System.IO;
using System.Linq; using System.Runtime.InteropServices; using System.Security.Principal; using System.Text; using System.Threading;

static class Walls {
  // What a rule takes: writing (also deleting, and changing the rules or the owner), and that with reading. Seeing that a
  // file is there stays free, as programs look at every folder above a file they open.
  const string WRITE = "0xd0156", ALL = "0xd017f", CHANGE = "0xc0040";
  const string LOW = "(ML;OICI;NW;;;LW)", LOW_HERE = "(ML;;NW;;;LW)";
  const string OWNER = "(A;OICI;RCWD;;;OW)", OWNER_HERE = "(A;;RCWD;;;OW)";
  static bool IsOwners(string ace) { return Same(ace, OWNER) || Same(ace, OWNER_HERE); }

  /** Carried by every session's programs, of every Ledung on this computer, beside their own identities. */
  const string MARK = "S-1-5-21-848848848-848848848-848848848-848";
  /** A session of another project runs: in this folder, "" when it is another Ledung's. */
  class Busy : Exception { public Busy(string folder) : base(folder) { } }

  static readonly string[] SHARED = { "denied", "closed", "keep", "sealed", "link" };

  // ---- The plan: one "key<tab>value" per line, written by Ledung.
  class Plan {
    public string Sid, Project, Common, Session, Rules, /** "pc" or "data": refuse while another project has a session, on this computer or of this data folder. */ Alone;
    public List<string[]> Ops = new List<string[]>();
    public Plan(string file) {
      foreach (var l in File.ReadAllLines(file, Encoding.UTF8)) {
        var i = l.IndexOf('\t'); if (i < 0) continue; string k = l.Substring(0, i), v = l.Substring(i + 1);
        if (k == "sid") Sid = v; else if (k == "project") Project = v; else if (k == "common") Common = v; else if (k == "session") Session = v; else if (k == "rules") Rules = v; else if (k == "alone") Alone = v; else Ops.Add(new[] { k, v });
      }
      if (Sid == null || Project == null || Common == null || Session == null || Rules == null) throw new Exception("the plan is not complete");
    }
    public IEnumerable<string> Of(string kind) { return Ops.Where(o => o[0] == kind).Select(o => o[1]); }
    /**
     * Whom a rule of this kind holds. What is closed or unread in one worktree of a project is so for the sessions in its
     * others too: they can act with each other's rights, so a rule for one of them alone would hold none.
     */
    public string Who(string kind) { return Array.IndexOf(SHARED, kind) >= 0 ? Project : Sid; }
  }

  // ---- Access rules, as SDDL text: .NET's own classes drop kinds of rules they don't know.
  static string Long(string p) { return p.StartsWith(@"\\?\") ? p : p.StartsWith(@"\\") ? @"\\?\UNC\" + p.Substring(2) : @"\\?\" + p; }
  /** The number a file keeps when it is renamed or moved on its disk; "0" for none. */
  static string Id(string p) {
    var h = CreateFile(Long(p), 0, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero); if (h.ToInt64() == -1) return "0";
    try { var i = new uint[13]; return GetFileInformationByHandle(h, i) ? (((ulong)i[11] << 32) | i[12]).ToString() : "0"; } finally { CloseHandle(h); }
  }
  /** Where a path is now, and where the file that was there then went to: both can have the rule. */
  static List<string> Now(string id, string p) {
    var l = new List<string>(); if (There(p)) l.Add(p); if (id == "0") return l;
    var disk = CreateFile(p.Substring(0, 3), 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero); if (disk.ToInt64() == -1) return l;
    var d = new FID { Size = 24, Id = unchecked((long)ulong.Parse(id)) }; var h = OpenFileById(disk, ref d, 0, 7, IntPtr.Zero, 0x02200000); CloseHandle(disk); if (h.ToInt64() == -1) return l;
    var s = new StringBuilder(33000); uint n = GetFinalPathNameByHandle(h, s, 33000, 0); CloseHandle(h);
    // Its number can be another file's by now: only a rule of this session's is taken off, so that one stays as it is.
    if (n > 0 && n < 33000) { var at = s.ToString().Replace(@"\\?\", ""); if (!l.Contains(at, StringComparer.OrdinalIgnoreCase)) l.Add(at); }
    return l;
  }
  static bool There(string p) { return GetFileAttributes(Long(p)) != 0xFFFFFFFF; }
  /** A junction or a symbolic link; not what else has the same mark, such as a file that OneDrive keeps. */
  static bool IsLink(string p) { FIND e; var h = FindFirstFileEx(Long(p.TrimEnd('\\')), 1, out e, 0, IntPtr.Zero, 0); if (h.ToInt64() == -1) return false; FindClose(h); return IsLink(e); }
  static bool IsLink(FIND e) { return (e.Attr & 0x400) != 0 && (e.i & 0x20000000) != 0; }
  static bool IsFolder(string p) { var a = GetFileAttributes(Long(p)); return a != 0xFFFFFFFF && (a & 0x10) != 0; }

  /**
   * Keeps a file or folder in its place while it is opened: until the handle is closed Windows lets nobody rename, delete or
   * replace it, nor a folder above it. Throws when a link is there by now, or with 'whole' anywhere on the way, as a session
   * can put one there after Ledung looked. Zero when nothing is there. Without 'opens' a link is kept as it is, and a file
   * that another program has for itself is only kept from moving with a folder above it.
   */
  static IntPtr Hold(string p, bool whole, bool opens = true) {
    for (var since = Stopwatch.StartNew(); ; Thread.Sleep(50)) {
      var h = CreateFile(Long(p), 1, 3, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero); int e = Marshal.GetLastWin32Error();
      if (h.ToInt64() == -1) {
        if (e == 2 || e == 3) return IntPtr.Zero;
        // In use by a program that may delete it, as one that git is just replacing.
        if (e == 32 && since.ElapsedMilliseconds < (opens ? 5000 : 500)) continue;
        if (!opens) { h = CreateFile(Long(p), 0x80, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero); return h.ToInt64() == -1 ? IntPtr.Zero : h; }
        throw new Win32Exception(e, p + ": " + new Win32Exception(e).Message);
      }
      try {
        if (opens && IsLink(p)) throw new Exception(p + " is a link to another place, which would be opened with it");
        var s = new StringBuilder(33000); uint n = whole ? GetFinalPathNameByHandle(h, s, 33000, 0) : 0; var at = s.ToString().Replace(@"\\?\", "");
        if (whole && (n == 0 || n >= 33000 || !at.TrimEnd('\\').Equals(p.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))) throw new Exception(p + " leads to " + at + " by now, which would be opened in its place");
        return h;
      } catch { CloseHandle(h); throw; }
    }
  }
  /** A link itself, not what it leads to. */
  static T AtLink<T>(string p, uint access, Func<IntPtr, T> f) {
    var h = CreateFile(Long(p), access, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero); if (h.ToInt64() == -1) throw new Win32Exception(Marshal.GetLastWin32Error(), p + ": " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
    try { return f(h); } finally { CloseHandle(h); }
  }
  static string Read(string p, int what) {
    if (IsLink(p)) return AtLink(p, 0x20000, h => {
      int need; IntPtr t; GetKernelObjectSecurity(h, what, IntPtr.Zero, 0, out need); var b = Marshal.AllocHGlobal(need);
      try {
        if (!GetKernelObjectSecurity(h, what, b, need, out need) || !ConvertSecurityDescriptorToStringSecurityDescriptor(b, 1, what, out t, out need)) throw new Win32Exception();
        try { return Marshal.PtrToStringUni(t); } finally { LocalFree(t); }
      } finally { Marshal.FreeHGlobal(b); }
    });
    IntPtr sd, s; int n; int r = GetNamedSecurityInfo(Long(p), 1, what, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, out sd);
    if (r != 0) throw new Win32Exception(r, p + ": " + new Win32Exception(r).Message);
    try {
      if (!ConvertSecurityDescriptorToStringSecurityDescriptor(sd, 1, what, out s, out n)) throw new Win32Exception();
      try { return Marshal.PtrToStringUni(s); } finally { LocalFree(s); }
    } finally { LocalFree(sd); }
  }
  /** Sets a path's rules, its label or both, each null to leave it. Together, as Windows goes through all that is in a folder for each call. */
  static void Write(string p, string rules, string label) {
    IntPtr a = IntPtr.Zero, b = IntPtr.Zero, dacl = IntPtr.Zero, sacl = IntPtr.Zero; int n, what = 0; bool there, d;
    try {
      if (rules != null) {
        if (!ConvertStringSecurityDescriptorToSecurityDescriptor(rules, 1, out a, out n)) throw new Win32Exception();
        // One that takes no rules from above keeps that.
        if (IsLink(p)) { AtLink(p, 0x60000, h => { if (!SetKernelObjectSecurity(h, 4, a)) throw new Win32Exception(); return 0; }); return; }
        GetSecurityDescriptorDacl(a, out there, out dacl, out d); what = 4 | (rules.StartsWith("D:P") ? unchecked((int)0x80000000) : 0);
      }
      if (label != null) {
        if (!ConvertStringSecurityDescriptorToSecurityDescriptor("S:" + label, 1, out b, out n)) throw new Win32Exception();
        GetSecurityDescriptorSacl(b, out there, out sacl, out d); what |= 0x10;
      }
      int r = SetNamedSecurityInfo(Long(p), 1, what, IntPtr.Zero, IntPtr.Zero, dacl, sacl);
      if (r != 0) throw new Win32Exception(r, p + ": " + new Win32Exception(r).Message);
    } finally { if (a != IntPtr.Zero) LocalFree(a); if (b != IntPtr.Zero) LocalFree(b); }
  }
  /** The text before the first rule, and the rules one by one. */
  static List<string> Aces(string sddl, out string head) {
    var l = new List<string>(); int depth = 0, from = 0, first = sddl.IndexOf('('); head = first < 0 ? sddl : sddl.Substring(0, first);
    for (int i = Math.Max(first, 0); first >= 0 && i < sddl.Length; i++) {
      if (sddl[i] == '(' && depth++ == 0) from = i; else if (sddl[i] == ')' && --depth == 0) l.Add(sddl.Substring(from, i - from + 1));
    }
    return l;
  }
  static bool Inherited(string ace) { return ace.Split(';')[1].Contains("ID"); }
  static bool Denies(string ace) { return ace.StartsWith("(D;") || ace.StartsWith("(XD;") || ace.StartsWith("(OD;"); }
  static string SidOf(string ace) { var f = ace.Trim('(', ')').Split(';'); return f.Length > 5 ? f[5] : ""; }
  /** What is read from a path and written to it is then of one file: one put in its place meanwhile would get the other's rules. */
  static void Kept(string p, Action f) { var h = Hold(p, false, false); try { f(); } finally { if (h != IntPtr.Zero) CloseHandle(h); } }
  /** Takes rules off a path, puts others on and sets its label (null: as it is), and writes only what that changes. */
  static void Change(string p, IEnumerable<string> put, Func<string, bool> drop, string label) { Kept(p, () => ChangeKept(p, put, drop, label)); }
  static void ChangeKept(string p, IEnumerable<string> put, Func<string, bool> drop, string label) {
    string head; var now = Aces(Read(p, 4), out head); var aces = put.ToList();
    var rest = now.Where(a => Inherited(a) || !(drop != null && drop(a) || aces.Any(b => Same(a, b)))).ToList(); string rules = null;
    if (now.Any(a => !Inherited(a) && drop != null && drop(a)) || !aces.All(b => now.Any(a => !Inherited(a) && Same(a, b)))) {
      // No list at all lets everyone in: a rule in a new list would then keep the person out.
      if (head.Contains("NO_ACCESS_CONTROL")) throw new Exception(p + " has no access rules to add to");
      rest.InsertRange(0, aces.Where(Denies)); rest.InsertRange(rest.TakeWhile(a => !Inherited(a) && Denies(a)).Count(), aces.Where(a => !Denies(a)));
      rules = head + string.Concat(rest);
    }
    if (label != null && Label(p) == label) label = null;
    if (rules != null || label != null) Write(p, rules, label);
  }
  /** Equal rules can be written differently ("SD" for 0x10000), so both are read back from the system's own form. */
  static readonly Dictionary<string, string> forms = new Dictionary<string, string>();
  static string Form(string ace) {
    string f; if (forms.TryGetValue(ace, out f)) return f;
    IntPtr sd, s; int n; f = ace;
    if (ConvertStringSecurityDescriptorToSecurityDescriptor("D:" + ace, 1, out sd, out n)) {
      if (ConvertSecurityDescriptorToStringSecurityDescriptor(sd, 1, 4, out s, out n)) { f = Marshal.PtrToStringUni(s).Substring(2); LocalFree(s); }
      LocalFree(sd);
    }
    return forms[ace] = f;
  }
  static bool Same(string a, string b) { return Form(a) == Form(b); }
  static bool Has(string p, string ace) { string head; return Aces(Read(p, 4), out head).Any(a => !Inherited(a) && Same(a, ace)); }
  /** The label set on this path itself, "" for none. */
  static string Label(string p) { string head; return string.Concat(Aces(Read(p, 0x10), out head).Where(a => !Inherited(a))); }
  static string For(string p, string ace) { return IsFolder(p) ? ace : ace.Replace(";OICI;", ";;"); }

  /**
   * What in these folders a rule on the folder doesn't stop: what takes no rules from above, as a private key often
   * doesn't, and what has a rule of its own that lets this user in, which Windows reads before those from above. It is
   * opened by its path whatever the folder says. Never through a link; not in the folders of Ledung's own in 'but'.
   */
  static List<string> Apart(IEnumerable<string> folders, IEnumerable<string> but) {
    var l = new List<string>(); var skip = new HashSet<string>(but, StringComparer.OrdinalIgnoreCase); var todo = new Stack<string>(folders.Where(f => IsFolder(f) && !IsLink(f)));
    while (todo.Count > 0) {
      var d = todo.Pop(); FIND e; var h = FindFirstFileEx(Long(d.TrimEnd('\\') + "\\*"), 1, out e, 0, IntPtr.Zero, 2);
      // A folder this user can't list has nothing Vibe can find in it by itself.
      if (h.ToInt64() == -1) continue;
      try {
        do {
          if (e.Name == "." || e.Name == ".." || IsLink(e)) continue;
          var p = d.TrimEnd('\\') + "\\" + e.Name; if (skip.Contains(p)) continue;
          if (OnItsOwn(p)) l.Add(p);
          if ((e.Attr & 0x10) != 0) todo.Push(p);
        } while (FindNextFile(h, out e));
      } finally { FindClose(h); }
    }
    return l;
  }
  static bool OnItsOwn(string p) {
    IntPtr sd; if (GetNamedSecurityInfo(Long(p), 1, 4, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, out sd) != 0) return false;
    try {
      ushort c; int r; if (GetSecurityDescriptorControl(sd, out c, out r) && (c & 0x1000) != 0) return true;
      bool there, d; IntPtr acl; if (!GetSecurityDescriptorDacl(sd, out there, out acl, out d) || !there || acl == IntPtr.Zero) return false;
      for (int i = 0, n = Marshal.ReadInt16(acl, 4); i < n; i++) {
        IntPtr ace; if (!GetAce(acl, i, out ace)) return true;
        // Not one from above, nor one that takes away; the rights and the identity are after the first four bytes.
        int kind = Marshal.ReadByte(ace, 0); if ((Marshal.ReadByte(ace, 1) & 0x10) != 0 || kind == 1 || kind == 6 || kind == 10 || kind == 12) continue;
        // Kinds with more in them than these two are taken as letting in.
        if (kind != 0) return true;
        var sid = new SecurityIdentifier(new IntPtr(ace.ToInt64() + 8)).Value; if (Me.Contains(sid) && !(sid == "S-1-3-4" && (Marshal.ReadInt32(ace, 4) & ~0x60000) == 0)) return true;
      }
      return false;
    } finally { LocalFree(sd); }
  }
  /** Who a rule can let in with a session's rights: this user, those of their groups that are in use, and the owner. */
  static readonly HashSet<string> Me = new HashSet<string>(WindowsIdentity.GetCurrent().Groups.Cast<IdentityReference>().Select(g => g.Value).Where(g => g != "S-1-5-32-544").Concat(new[] { WindowsIdentity.GetCurrent().User.Value, "S-1-5-12", "S-1-3-4" }));

  /** The rule one entry of the plan asks for. */
  static string RuleOf(string kind, string p, string sid) {
    if (kind == "closed" || kind == "low") return For(p, "(D;OICI;" + WRITE + ";;;" + sid + ")");
    if (kind == "denied") return For(p, "(D;OICI;" + ALL + ";;;" + sid + ")");
    // Nor may what is closed in it be deleted through it, where it doesn't have that from the project's folder.
    if (kind == "keep") return "(D;;0xd0040;;;" + sid + ")";
    // The link itself: what it leads to has rules of its own where it is in the project.
    if (kind == "link") return "(D;;" + WRITE + ";;;" + sid + ")";
    if (kind == "sealed") return "(D;;0x6;;;" + sid + ")";
    if (kind == "foreign") return For(p, "(D;OICI;" + WRITE + ";;;" + sid + ")");
    return null;
  }

  // ---- The rules of one project folder, in a folder of their own under rules: "paths" says what they are on, and there
  // is a file for each session that uses them, with its process.
  class Record {
    public string Dir, Sid, Project; /** Whether the last start got all of its rules set. */ public bool Whole; /** Where the owner's rule was put with another: "the rule<tab>number<tab>path". */ public List<string> Opened = new List<string>(), Paths = new List<string>(), Owned = new List<string>(), /** The rules that hold the project's other sessions as well, written the same way. */ Shared = new List<string>(), /** Of what it opened, the folders where only new names were let in. */ Here = new List<string>();
    public Record(string dir) {
      Dir = dir; var f = Path.Combine(dir, "paths"); if (!File.Exists(f)) return;
      foreach (var l in File.ReadAllLines(f, Encoding.UTF8)) {
        var i = l.IndexOf('\t'); if (i < 0) continue; string k = l.Substring(0, i), v = l.Substring(i + 1);
        if (k == "sid") Sid = v; else if (k == "project") Project = v; else if (k == "shared") Shared.Add(v); else if (k == "here") Here.Add(v); else if (k == "open") Opened.Add(v); else if (k == "path") Paths.Add(v); else if (k == "owner") Owned.Add(v); else if (k == "whole") Whole = true;
      }
    }
    public void Save() {
      Directory.CreateDirectory(Dir); var f = Path.Combine(Dir, "paths"); var t = f + ".new";
      using (var s = new FileStream(t, FileMode.Create)) {
        var b = Encoding.UTF8.GetBytes("sid\t" + Sid + "\nproject\t" + Project + "\n" + (Whole ? "whole\t\n" : "") + string.Concat(Opened.Select(o => "open\t" + o + "\n")) + string.Concat(Paths.Distinct().Select(o => "path\t" + o + "\n")) + string.Concat(Owned.Distinct().Select(o => "owner\t" + o + "\n")) + string.Concat(Shared.Distinct().Select(o => "shared\t" + o + "\n")) + string.Concat(Here.Distinct().Select(o => "here\t" + o + "\n")));
        s.Write(b, 0, b.Length); s.Flush(true);
      }
      if (!MoveFileEx(t, f, 9)) throw new Win32Exception();
    }
    /** The folders it opened: their path without what else is kept with it. */
    public IEnumerable<string> Roots() { return Opened.Select(o => o.Split('\t')[3]); }
    /** Whether a path is in a folder it opened with all that is in it. */
    public bool Around(string p) { return Roots().Any(r => !Here.Contains(r, StringComparer.OrdinalIgnoreCase) && Within(p, r)); }
    public void On(IEnumerable<string> paths) { foreach (var p in paths) Paths.Add(Id(p) + "\t" + p); }
    public void Share(string kind, IEnumerable<string> paths) { foreach (var p in paths) Shared.Add(RuleOf(kind, p, Project) + "\t" + Id(p) + "\t" + p); }
    /** Whether this one put the same rule on that path, or on the file that is there now. */
    public bool Shares(string p, string ace) {
      return Shared.Select(x => x.Split('\t')).Any(x => Same(x[0], ace) && (x[2].Equals(p, StringComparison.OrdinalIgnoreCase) || x[1] != "0" && char.ToUpperInvariant(x[2][0]) == char.ToUpperInvariant(p[0]) && x[1] == Id(p)));
    }
    /**
     * The owner's rule for a path that gets one of this session's, null where it is there or the folder's opening sets it.
     * Without one, a file that takes no rules from above lets its owner, and so the session, take any other off again.
     */
    public string Owner(string p, string kind, HashSet<string> roots) {
      if (roots.Contains(p) || !There(p)) return null;
      var ace = kind == "keep" || kind == "sealed" || kind == "link" || !IsFolder(p) ? OWNER_HERE : OWNER;
      if (Has(p, ace)) return null;
      Owned.Add(ace + "\t" + Id(p) + "\t" + p); return ace;
    }
    public bool Owns(string p, string ace) { return Owned.Select(x => x.Split('\t')).Any(x => x[2].Equals(p, StringComparison.OrdinalIgnoreCase) && (ace == null || Same(x[0], ace))); }
    public bool Used() {
      if (!Directory.Exists(Dir)) return false; bool used = false;
      foreach (var f in Directory.GetFiles(Dir, "*.user")) {
        var p = File.ReadAllText(f).Split('\t'); int pid; long at;
        if (p.Length == 3 && int.TryParse(p[0], out pid) && long.TryParse(p[1], out at) && Started(pid) == at) { used = true; continue; }
        if (p.Length == 3) EndAll(p[2]); File.Delete(f);
      }
      return used;
    }
    /** Undoes all of it. What could not be reached (a disk that is away) stays written down for the next time. */
    public bool Undo() {
      // By the path each is at now: a folder can be there for more than one reason.
      var common = Common(Dir); var others = Records(Path.GetDirectoryName(Dir)).Where(r => r.Sid != Sid).ToList(); var at = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase); var left = new HashSet<string>();
      foreach (var l in Paths.Select(x => "path\t" + x).Concat(Opened.Select(x => "open\t" + x)).Concat(Owned.Select(x => "owner\t" + x)).Concat(Shared.Select(x => "shared\t" + x)).Distinct()) {
        var f = l.Split('\t'); int n = f.Length;
        if (!DiskThere(f[n - 1])) { left.Add(l); continue; }
        try { foreach (var p in Now(f[n - 2], f[n - 1])) { if (!at.ContainsKey(p)) at[p] = new List<string>(); at[p].Add(l); } } catch { left.Add(l); }
      }
      // Git's folder of a clone whose own session ends, with one in a worktree still there: only new names again, and first.
      foreach (var h in others.SelectMany(r => r.Here).Where(h => Around(h) && !others.Any(r => r.Around(h))).Distinct(StringComparer.OrdinalIgnoreCase)) try { var held = Hold(h, true); if (held != IntPtr.Zero) try { Change(h, new string[0], null, LOW_HERE); } finally { CloseHandle(held); } } catch { }
      var back = new List<string>();
      // Each is kept in its place meanwhile: what is found of it says what to do with it.
      foreach (var p in at.Keys) try { Kept(p, () => {
        // The label it had, whether the owner's rule was there before, its number and the path. Another folder may be in its place by now.
        string head; var o = at[p].Where(l => l.StartsWith("open\t")).Select(l => l.Split('\t')).FirstOrDefault();
        if (o != null && !Aces(Read(p, 4), out head).Any(a => !Inherited(a) && SidOf(a) == common)) o = null;
        // Git's data that a session in another worktree writes in too stays open; the last of them puts it back.
        if (o != null && others.Any(r => r.Roots().Contains(o[4], StringComparer.OrdinalIgnoreCase))) o = null;
        var here = o != null && IsFolder(p) && (Label(p) == LOW_HERE || Here.Contains(o[4], StringComparer.OrdinalIgnoreCase));
        // One for the whole project stays while a session in another of its worktrees needs the same here.
        var shared = at[p].Where(l => l.StartsWith("shared\t")).Select(l => SidOf(l.Split('\t')[1])).ToList();
        Func<string, bool> ours = a => SidOf(a) == Sid || shared.Contains(SidOf(a)) && !others.Any(r => r.Shares(p, a));
        var clean = !Aces(Read(p, 4), out head).Any(a => !Inherited(a) && (ours(a) || SidOf(a) == common));
        // Without the low label no other session can write here, so the rules that kept them out go as well.
        Change(p, new string[0], a => ours(a) || o != null && (SidOf(a) == common || others.Any(r => SidOf(a) == r.Sid && Same(a, RuleOf("foreign", p, r.Sid))) || o[2] == "-" && IsOwners(a) && !others.Any(r => r.Owns(p, a))), o == null ? null : o[1] == "-" ? "" : o[1]);
        // Windows changes what is in a folder before the folder itself: one without our rules can still have files with them,
        // from a start that was cut off. Written again as it is, it gives them its own; one this user can't write never gave them any.
        if (!Whole && clean && IsFolder(p) && !IsLink(p)) try { Kept(p, () => Write(p, Read(p, 4), Label(p))); } catch (Win32Exception e) { if (e.NativeErrorCode != 5) throw; }
        if (o == null) return; back.Add(p);
        // Also those on files in here that have rules of their own; not in a folder the other session writes in itself.
        foreach (var r in others.Where(r => !r.Roots().Any(m => Within(p, m)))) foreach (var x in r.Paths.Select(x => x.Split('\t')).Where(x => Within(x[1], p) && !r.Roots().Any(m => Within(x[1], m))))
          foreach (var q in Now(x[0], x[1])) Change(q, new string[0], a => SidOf(a) == r.Sid && Same(a, RuleOf("foreign", q, r.Sid)), null);
        // A file made straight in a folder whose label isn't for what is in it has that label as its own, as git's new packed-refs.
        if (here) foreach (var f in new DirectoryInfo(p).GetFiles()) if (!IsLink(f.FullName) && Label(f.FullName) == LOW_HERE && !others.Any(r => r.Roots().Contains(f.FullName, StringComparer.OrdinalIgnoreCase))) Write(f.FullName, null, "");
      }); } catch { foreach (var l in at[p]) left.Add(l); }
      // The owner's rules last: one stays as long as another session has a rule on the same path, and is that one's to take off.
      foreach (var p in at.Keys) foreach (var l in at[p].Where(l => l.StartsWith("owner\t")).ToList()) try {
        var f = l.Split('\t'); var by = User(p, others);
        if (by == null) Change(p, new string[0], a => Same(a, f[1]), null); else if (!by.Owns(p, f[1])) { by.Owned.Add(f[1] + "\t" + f[2] + "\t" + p); by.Save(); }
      } catch { left.Add(l); }
      // And of theirs, those on what is closed to them now without a rule.
      foreach (var r in others) foreach (var x in r.Owned.Select(x => x.Split('\t')).Where(x => back.Any(b => Within(x[2], b))).ToList()) try {
        foreach (var q in Now(x[1], x[2])) if (User(q, others) == null) Change(q, new string[0], a => Same(a, x[0]), null);
      } catch { /* Its own end tries again. */ }
      // A folder that was moved right then has its rules still: written down for the next time.
      foreach (var x in Opened) try { var f = x.Split('\t'); string first; if (DiskThere(f[3]) && Now(f[2], f[3]).Any(q => Aces(Read(q, 4), out first).Any(a => !Inherited(a) && (SidOf(a) == Sid || SidOf(a) == common && !others.Any(r => r.Roots().Contains(q, StringComparer.OrdinalIgnoreCase)))))) left.Add("open\t" + x); } catch { left.Add("open\t" + x); }
      // A virus scanner can hold a file in it for a moment. One that stays does no harm: the next clean-up finds nothing to undo.
      if (left.Count == 0) { for (int i = 0; i < 20 && Directory.Exists(Dir); i++) try { Directory.Delete(Dir, true); } catch { Thread.Sleep(100); } return true; }
      Paths = left.Where(l => l.StartsWith("path\t")).Select(l => l.Substring(5)).ToList(); Opened = left.Where(l => l.StartsWith("open\t")).Select(l => l.Substring(5)).ToList(); Owned = left.Where(l => l.StartsWith("owner\t")).Select(l => l.Substring(6)).ToList(); Shared = left.Where(l => l.StartsWith("shared\t")).Select(l => l.Substring(7)).ToList(); Save(); return false;
    }
    /** Whose rule is on a path still. */
    static Record User(string p, List<Record> of) { string head; var aces = Aces(Read(p, 4), out head).Where(a => !Inherited(a)).ToList(); return of.FirstOrDefault(r => aces.Any(a => SidOf(a) == r.Sid || SidOf(a) == r.Project && r.Shares(p, a))); }
  }
  /** Whether the disk a path is on, also one that is mounted in a folder, keeps access rules. */
  static bool TakesRules(string p) {
    uint a, b, flags; var h = CreateFile(Long(p), 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
    if (h.ToInt64() == -1) return GetVolumeInformation(p.Substring(0, 3), null, 0, out a, out b, out flags, null, 0) && (flags & 8) != 0;
    try { return GetVolumeInformationByHandleW(h, null, 0, out a, out b, out flags, null, 0) && (flags & 8) != 0; } finally { CloseHandle(h); }
  }
  static bool DiskThere(string p) { return There(p.Substring(0, Math.Min(3, p.Length))); }
  static string Common(string dir) { return File.ReadAllText(Path.Combine(Path.GetDirectoryName(dir), "common")).Trim(); }
  static long Started(int pid) {
    var h = OpenProcess(0x1000, false, pid); if (h == IntPtr.Zero) return 0;
    try { long c, e, k, u; int code; return GetExitCodeProcess(h, out code) && code == 259 && GetProcessTimes(h, out c, out e, out k, out u) ? c : 0; } finally { CloseHandle(h); }
  }

  static T Locked<T>(string rules, Func<T> f, int wait = 9 * 60000) {
    Directory.CreateDirectory(rules);
    // One at a time, for every Ledung with this data folder. A file that one program at a time can have open, and that no
    // restricted program can open at all, also not another Ledung's session: one that held it would keep its own end waiting.
    var file = rules.TrimEnd('\\') + ".lock"; var since = Stopwatch.StartNew(); IntPtr sd; int n;
    Ok(ConvertStringSecurityDescriptorToSecurityDescriptor("D:P(D;;FA;;;RC)(A;;FA;;;" + WindowsIdentity.GetCurrent().User.Value + ")(A;;FA;;;SY)", 1, out sd, out n), "the lock's rules");
    var with = new ATTR { Size = Marshal.SizeOf(typeof(ATTR)), Sd = sd };
    for (;;) {
      var h = CreateFile(Long(file), 0x40000000, 0, ref with, 4, 0, IntPtr.Zero); int e = Marshal.GetLastWin32Error();
      if (h.ToInt64() != -1) try { return f(); } finally { CloseHandle(h); LocalFree(sd); }
      if (e != 32) throw new Win32Exception(e, file + ": " + new Win32Exception(e).Message);
      if (since.ElapsedMilliseconds > wait) throw new Exception("another session is still setting its access rules");
      Thread.Sleep(50);
    }
  }
  static bool Within(string inner, string outer) { return inner.Equals(outer, StringComparison.OrdinalIgnoreCase) || inner.StartsWith(outer.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase); }
  static List<Record> Records(string rules) { return Directory.GetDirectories(rules).Select(d => new Record(d)).Where(r => r.Sid != null).ToList(); }

  /** Puts back those of sessions that are gone. Each is read as its turn comes: the one before can have handed it a rule. */
  static void UndoGone(string rules) { foreach (var d in Directory.GetDirectories(rules)) { var r = new Record(d); if (r.Sid != null && !r.Used()) r.Undo(); } }

  static void Recover(string rules) {
    if (!Directory.Exists(rules)) return;
    // What sessions that are gone left running goes first, so that none of it is in the way of the rest.
    foreach (var f in Directory.GetFiles(rules, "*.user", SearchOption.AllDirectories)) try {
      var u = File.ReadAllText(f).Split('\t'); if (u.Length == 3 && Started(int.Parse(u[0])) != long.Parse(u[1])) EndAll(u[2]);
    } catch { /* Being written, or gone: looked at again below. */ }
    Locked(rules, () => { UndoGone(rules); return 0; });
  }

  /** Gives what of the "low" folders could not be closed: those are the person's own, outside the project, and no reason to refuse a start. */
  static List<string> Apply(Plan p, string user, int pid) {
    var rules = Path.GetDirectoryName(p.Rules);
    return Locked(rules, () => {
      File.WriteAllText(Path.Combine(rules, "common"), p.Common);
      UndoGone(rules);
      // A Git Bash program gives itself rules that let in all of the user's programs, whatever its token says, so a session of
      // another project could act with its rights. Hence one project at a time; its worktrees are that project, as Ledung
      // tells it (projectOf in vibe-windows.ts).
      if (p.Alone != null) {
        var busy = Records(rules).FirstOrDefault(r => r.Project != p.Project && r.Used()); if (busy != null) throw new Busy(busy.Roots().FirstOrDefault() ?? "");
        if (p.Alone == "pc") foreach (var q in Process.GetProcesses()) using (q) {
          var h = OpenProcess(0x1000, false, q.Id); if (h == IntPtr.Zero) continue;
          try { var s = Held(h); if (s.Contains(MARK) && !s.Contains(p.Project) && WaitForSingleObject(h, 0) != 0) throw new Busy(""); } finally { CloseHandle(h); }
        }
      }
      foreach (var o in p.Of("open").Concat(p.Of("openhere")).Concat(p.Of("denied"))) if (GetDriveType(o.Substring(0, 3)) == 4) throw new Exception(o + " is on another computer, where rules set here stop nothing");
      var known = Records(rules).SelectMany(r => r.Roots()).ToList();
      foreach (var o in p.Of("open").Concat(p.Of("openhere"))) {
        var held = Hold(o, true); if (held != IntPtr.Zero) CloseHandle(held);
        if (o[1] != ':' || !TakesRules(o)) throw new Exception(o + " is on a disk without access rules (it is not NTFS), so nothing can be closed there");
        // Taken for how the person had it, another Ledung's rules would be put back here for good once both have ended.
        if (There(o) && !known.Contains(o, StringComparer.OrdinalIgnoreCase) && (Label(o) == LOW || Label(o) == LOW_HERE) && (Has(o, OWNER) || Has(o, OWNER_HERE)))
          throw new Exception("another Ledung on this PC, with a data folder of its own, runs a session of this kind in " + o + ", or left its access rules there. End that session, or start that Ledung once, which puts them back. If that Ledung is gone, this lets a session start here again: icacls \"" + o + "\" /setintegritylevel \"(OI)(CI)M\"");
      }
      foreach (var o in p.Of("denied")) if (There(o) && !TakesRules(o)) throw new Exception(o + " is to stay unread and is on a disk without access rules (it is not NTFS), where nothing here can keep it so");
      Directory.CreateDirectory(p.Rules);
      // The launcher takes over from the check before it, moments ago: the person's own folders are not searched twice.
      var searched = File.Exists(Path.Combine(p.Rules, user + ".user"));
      File.WriteAllText(Path.Combine(p.Rules, user + ".user"), pid + "\t" + Started(pid) + "\t" + p.Session);
      var rec = new Record(p.Rules); rec.Sid = p.Sid; rec.Project = p.Project;
      // Written down first: a crash in the middle leaves nothing that isn't known.
      var others = Records(rules).Where(r => r.Sid != p.Sid).ToList();
      foreach (var kind in new[] { "open", "openhere" }) foreach (var o in p.Of(kind)) if (There(o) && !rec.Roots().Contains(o, StringComparer.OrdinalIgnoreCase)) {
        // What another session has opened already is written down as it was before that one.
        var was = others.SelectMany(r => r.Opened).Select(x => x.Split('\t')).FirstOrDefault(x => x[3].Equals(o, StringComparison.OrdinalIgnoreCase)); var l = Label(o);
        // Nor is an owner's rule the person's that another session put there.
        rec.Opened.Add((was != null ? was[0] + "\t" + was[1] : (l == "" ? "-" : l) + "\t" + ((Has(o, OWNER) || Has(o, OWNER_HERE)) && !others.Any(r => r.Owns(o, null)) ? "+" : "-")) + "\t" + Id(o) + "\t" + o);
      }
      // One that isn't there now isn't written down, so it is not opened either when it comes back meanwhile.
      p.Ops.RemoveAll(o => (o[0] == "open" || o[0] == "openhere") && !rec.Roots().Contains(o[1], StringComparer.OrdinalIgnoreCase));
      rec.Here.AddRange(p.Of("openhere").Where(o => !rec.Here.Contains(o, StringComparer.OrdinalIgnoreCase)));
      var mine = rec.Roots().ToList(); var roots = new HashSet<string>(mine.Concat(others.SelectMany(r => r.Roots())), StringComparer.OrdinalIgnoreCase);
      var foreign = new List<string>(); var set = new Changes(p.Of("open").Concat(p.Of("openhere")).Concat(others.SelectMany(r => r.Here))); List<string> apart = null;
      foreach (var r in others) {
        // Another project's session writes in its own folder only, and this one not there; in a folder inside its own it may.
        foreach (var at in r.Roots()) if (!mine.Any(m => Within(at, m))) foreign.Add(at);
        var theirs = mine.Where(m => !r.Roots().Any(at => Within(m, at))).ToList();
        if (theirs.Count == 0) continue;
        if (apart == null) apart = Apart(mine, new string[0]);
        theirs.AddRange(apart.Where(f => theirs.Any(m => Within(f, m)) && !r.Roots().Any(at => Within(f, at))).ToList());
        r.On(theirs); foreach (var m in theirs) set.Add(m, null, RuleOf("foreign", m, r.Sid), r.Owner(m, "foreign", roots)); r.Save();
      }
      foreign.AddRange(Apart(foreign.Distinct().ToList(), new string[0]).Where(f => !mine.Any(m => Within(f, m))));
      rec.On(foreign);
      foreach (var kind in searched ? new[] { "closed", "denied" } : new[] { "closed", "denied", "low" }) foreach (var f in Apart(p.Of(kind).ToList(), new string[0])) p.Ops.Add(new[] { kind, f });
      foreach (var kind in SHARED) rec.Share(kind, p.Of(kind)); rec.On(p.Of("low"));
      foreach (var kind in SHARED) foreach (var f in p.Of(kind)) set.Add(f, null, rec.Owner(f, kind, roots));
      foreach (var f in foreign) set.Add(f, null, rec.Owner(f, "foreign", roots));
      var left = new List<string>(); var lows = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
      foreach (var f in p.Of("low")) if (!lows.ContainsKey(f)) try { lows[f] = rec.Owner(f, "low", roots); } catch { lows[f] = null; }
      rec.Whole = false; rec.Save();
      // What is closed first, so that nothing is open in between; the folders themselves last.
      foreach (var kind in SHARED) foreach (var f in p.Of(kind)) set.Add(f, null, RuleOf(kind, f, p.Who(kind)));
      foreach (var f in foreign) set.Add(f, null, RuleOf("foreign", f, p.Sid));
      foreach (var o in p.Of("open")) Open(set, o, p.Sid, p.Common, true);
      // In a clone that has a session of its own, git's folder is open with what is in it, as a label on a folder takes the
      // place of the one from above for all of it.
      foreach (var o in p.Of("openhere")) Open(set, o, p.Sid, p.Common, false, rec.Around(o) || others.Any(r => r.Around(o)));
      foreach (var h in others.SelectMany(r => r.Here).Where(h => rec.Around(h))) set.Add(h, LOW);
      // Ledung's own folders keep theirs.
      var ours = p.Ops.Where(o => o[0].StartsWith("own-") && o[0] != "own-denied").Select(o => o[1]);
      foreach (var o in p.Of("own-denied").Concat(Apart(p.Of("own-denied"), ours))) set.Add(o, null, For(o, "(D;OICI;" + ALL + ";;;" + p.Common + ")"));
      foreach (var o in p.Of("own-read")) set.Add(o, null, For(o, "(A;OICI;0x1200a9;;;" + p.Common + ")"));
      foreach (var o in p.Of("own-open")) Open(set, o, p.Sid, p.Common, true);
      foreach (var o in p.Of("own-shared")) Open(set, o, p.Common, p.Common, true);
      foreach (var o in p.Of("own-here")) set.Add(o, LOW_HERE, "(D;OICI;" + CHANGE + ";;;" + p.Common + ")", "(A;OICI;0x1301bf;;;" + p.Common + ")", OWNER);
      // Vibe renews its own sign-in, which the person made in a terminal, without the label.
      foreach (var o in p.Of("own-state")) set.Add(o, LOW_HERE, "(A;;0x1301bf;;;" + p.Common + ")");
      foreach (var o in p.Of("own-notes")) set.Add(o, LOW_HERE, "(D;OICI;" + CHANGE + ";;;" + p.Common + ")", "(A;OICI;0x12019f;;;" + p.Sid + ")", OWNER);
      foreach (var o in p.Of("own-closed")) set.Add(o, For(o, "(ML;OICI;NW;;;ME)"), For(o, "(D;OICI;" + WRITE + ";;;" + p.Common + ")"));
      set.Do();
      foreach (var f in lows.Keys) try { if (There(f)) Change(f, new[] { RuleOf("low", f, p.Sid), lows[f] }.Where(a => a != null), null, null); } catch { left.Add(f); }
      // One without its rule has nothing to be put back either.
      if (left.Count > 0) { rec.Paths.RemoveAll(l => left.Contains(l.Split('\t')[1], StringComparer.OrdinalIgnoreCase) && !HasRule(l.Split('\t')[1], p.Sid)); rec.Owned.RemoveAll(l => left.Contains(l.Split('\t')[2], StringComparer.OrdinalIgnoreCase) && !HasRule(l.Split('\t')[2], p.Sid)); }
      rec.Whole = true; rec.Save();
      return left;
    });
  }
  static bool HasRule(string p, string sid) { try { return Has(p, RuleOf("low", p, sid)); } catch { return false; } }
  /** The disks nothing can be closed on: another computer's, and those without access rules. "kind<tab>disk<tab>its format" for each. */
  static IEnumerable<string> OpenDisks(string[] disks) {
    // No window that asks for a card in an empty reader.
    SetErrorMode(1);
    foreach (var d in disks) {
      uint a, b, flags, type = GetDriveType(d); var format = new StringBuilder(64);
      // Not asked anything more: one that is away would take long to say so.
      if (type == 4) yield return "network\t" + d + "\t";
      else if (GetVolumeInformation(d, null, 0, out a, out b, out flags, format, 64) && (flags & 0x80008) == 0) yield return "disk\t" + d + "\t" + format;
    }
  }
  /** What is to change, by path. The folders that get a label go last. 'real': those that must be reached through no link at all. */
  class Changes {
    readonly HashSet<string> real; public Changes(IEnumerable<string> real) { this.real = new HashSet<string>(real, StringComparer.OrdinalIgnoreCase); }
    readonly List<string> order = new List<string>(); readonly Dictionary<string, List<string>> aces = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase); readonly Dictionary<string, string> labels = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    public void Add(string p, string label, params string[] a) { if (!aces.ContainsKey(p)) { order.Add(p); aces[p] = new List<string>(); } aces[p].AddRange(a.Where(x => x != null)); if (label != null) labels[p] = label; }
    public void Do() { foreach (var p in order.OrderBy(o => labels.ContainsKey(o))) if (There(p)) {
      // Opened only as the file or folder it was when Ledung looked, and kept that while the rules go on.
      bool opens = labels.ContainsKey(p) && (labels[p] == LOW || labels[p] == LOW_HERE); var held = opens ? Hold(p, real.Contains(p)) : IntPtr.Zero; if (opens && held == IntPtr.Zero) continue;
      try { Change(p, aces[p].Distinct(), null, labels.ContainsKey(p) ? labels[p] : null); } finally { if (opens) CloseHandle(held); }
    } }
  }
  static void Open(Changes set, string o, string sid, string common, bool all, bool around = false) {
    Func<string, string> f = a => all ? a : a.Replace(";OICI;", ";;");
    // A file git made there, such as packed-refs.lock, it must be able to take away or rename, also in a clone that is closed
    // to it as another session's. So it can those that were there: where that session runs alone, their level keeps them.
    if (!all) set.Add(o, null, "(A;OINPIO;SD;;;" + sid + ")");
    set.Add(o, all || around ? LOW : LOW_HERE, f("(D;OICI;" + CHANGE + ";;;" + common + ")"), f("(A;OICI;FA;;;" + sid + ")"), f(OWNER));
  }
  /** Another launcher that still runs, to wait for: it ends by itself once its session's programs have, and holds the
      session's folder until then (issue #896). None when it is this one, or when the start was cut off before there was
      one: the rules are then written down as Ledung's own. */
  static IntPtr Launcher(int pid, long at) {
    if (pid == Process.GetCurrentProcess().Id || Started(pid) != at) return IntPtr.Zero;
    try { using (var q = Process.GetProcessById(pid)) if (!q.ProcessName.StartsWith("ledung-walls-", StringComparison.OrdinalIgnoreCase)) return IntPtr.Zero; }
    catch { return IntPtr.Zero; /* It went meanwhile: nothing to wait for. */ }
    return OpenProcess(0x100000, false, pid);
  }
  static void Release(Plan p, string user) {
    T("release"); var rules = Path.GetDirectoryName(p.Rules);
    // By what its start wrote down: the plan can be a later start's by now. Before the lock, as in Recover.
    var f = Path.Combine(p.Rules, user + ".user"); if (File.Exists(f)) {
      var u = File.ReadAllText(f).Split('\t');
      if (u.Length == 3) { var launcher = Launcher(int.Parse(u[0]), long.Parse(u[1])); EndAll(u[2]); if (launcher != IntPtr.Zero) { WaitForSingleObject(launcher, 30000); CloseHandle(launcher); } }
    }
    T("ended all");
    Locked(rules, () => {
      T("locked"); if (File.Exists(f)) File.Delete(f);
      var r = new Record(p.Rules); if (r.Sid != null && !r.Used()) r.Undo(); return 0;
    }); T("rules back");
  }
  /** A program that saves by putting a new file in the place of the old takes the rule away with it: it is set again. */
  static void Again(Plan p, string user) {
    foreach (var kind in new[] { "denied", "closed" }) foreach (var f in p.Of(kind)) try {
      if (!There(f)) continue; var rule = RuleOf(kind, f, p.Who(kind)); if (Has(f, rule)) continue;
      Locked(Path.GetDirectoryName(p.Rules), () => {
        // Its end may have put them back while this waited: nobody would undo one that is set now.
        if (!File.Exists(Path.Combine(p.Rules, user + ".user"))) return 0;
        var r = new Record(p.Rules); r.Share(kind, new[] { f }); var owner = r.Owner(f, kind, new HashSet<string>()); r.Save(); Change(f, new[] { rule, owner }.Where(a => a != null), null, null); return 0;
      }, 1000);
    } catch { /* Gone again, or in use: the next round. */ }
  }

  // ---- The process.
  static void Ok(bool b, string what) { if (!b) throw new Exception(what + ": " + new Win32Exception(Marshal.GetLastWin32Error()).Message); }
  static IntPtr SidPtr(string s) { var sid = new SecurityIdentifier(s); var b = new byte[sid.BinaryLength]; sid.GetBinaryForm(b, 0); var p = Marshal.AllocHGlobal(b.Length); Marshal.Copy(b, 0, p, b.Length); return p; }
  static IntPtr Token(Plan p) {
    IntPtr own, made; Ok(OpenProcessToken(GetCurrentProcess(), 0xF01FF, out own), "reading this program's rights");
    int n; GetTokenInformation(own, 2, IntPtr.Zero, 0, out n); var buf = Marshal.AllocHGlobal(n); Ok(GetTokenInformation(own, 2, buf, n, out n), "reading this program's groups");
    var list = new List<SA>(); int count = Marshal.ReadInt32(buf), size = Marshal.SizeOf(typeof(SA));
    for (int i = 0; i < count; i++) {
      var g = (SA)Marshal.PtrToStructure(new IntPtr(buf.ToInt64() + IntPtr.Size + i * size), typeof(SA));
      // Those in use, but the integrity level and the administrators.
      if ((g.Attr & 4) == 0 || (g.Attr & 0x20) != 0 || new SecurityIdentifier(g.Sid).Value == "S-1-5-32-544") continue;
      list.Add(new SA { Sid = g.Sid });
    }
    var me = WindowsIdentity.GetCurrent().User.Value;
    foreach (var s in new[] { me, p.Sid, p.Project, p.Common, p.Session, MARK, "S-1-5-12" }) list.Add(new SA { Sid = SidPtr(s) });
    var admins = new[] { new SA { Sid = SidPtr("S-1-5-32-544") } };
    Ok(CreateRestrictedToken(own, 1, 1, admins, 0, IntPtr.Zero, list.Count, list.ToArray(), out made), "restricting its rights");
    var low = new SA { Sid = SidPtr("S-1-16-4096"), Attr = 0x20 }; Ok(SetTokenInformation(made, 25, ref low, Marshal.SizeOf(low)), "lowering its level");
    // Who its processes, and what else they make without rules of its own, let in: this folder's sessions, the person and
    // Windows, and no other session, whose programs are the same user's. In this order: Windows stops at the first that decides.
    IntPtr sd, dacl; int m; bool there, d; Ok(ConvertStringSecurityDescriptorToSecurityDescriptor("D:(A;;GA;;;" + p.Sid + ")(D;;GA;;;" + p.Common + ")(A;;GA;;;" + me + ")(A;;GA;;;SY)(A;;GA;;;BA)(A;;RC;;;OW)", 1, out sd, out m), "its processes' rules");
    GetSecurityDescriptorDacl(sd, out there, out dacl, out d); var rules = new SA { Sid = dacl }; Ok(SetTokenInformation(made, 6, ref rules, IntPtr.Size), "closing its processes to other sessions");
    return made;
  }
  /**
   * The desktop its programs start on, null for the one this program has. Windows lets a program of low integrity on a
   * signed-in person's, and not on that of a service or a remote shell, where all but the simplest then end at once with
   * 0xC0000142. There it gets one of its own, which nobody sees.
   */
  static string Desktop() {
    IntPtr sd, s; int n; var h = GetThreadDesktop(GetCurrentThreadId());
    if (h != IntPtr.Zero && GetSecurityInfo(h, 7, 0x10, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, out sd) == 0) {
      var there = ConvertSecurityDescriptorToStringSecurityDescriptor(sd, 1, 0x10, out s, out n) && Marshal.PtrToStringUni(s).Contains(";;;LW)"); LocalFree(sd); if (there) return null;
    }
    var station = new StringBuilder(256); if (!GetUserObjectInformation(GetProcessWindowStation(), 2, station, 512, out n)) return null;
    Ok(ConvertStringSecurityDescriptorToSecurityDescriptor("D:P(A;;0xf01ff;;;" + WindowsIdentity.GetCurrent().User.Value + ")(A;;0xf01ff;;;SY)S:(ML;;NW;;;LW)", 1, out sd, out n), "its desktop's rules");
    // Kept open until this program ends. Without one the start says what happened (vibe-windows.ts).
    var with = new ATTR { Size = Marshal.SizeOf(typeof(ATTR)), Sd = sd }; var name = "ledung-walls-" + Process.GetCurrentProcess().Id;
    return CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, 0xf01ff, ref with) == IntPtr.Zero ? null : station + "\\" + name;
  }
  static string Quote(string a) {
    if (a.Length > 0 && a.IndexOfAny(new[] { ' ', '\t', '\n', '"' }) < 0) return a;
    var s = new StringBuilder("\""); int slashes = 0;
    foreach (var c in a) { if (c == '\\') { slashes++; continue; } if (c == '"') s.Append('\\', slashes * 2 + 1); else s.Append('\\', slashes); slashes = 0; s.Append(c); }
    return s.Append('\\', slashes * 2).Append('"').ToString();
  }
  static string LogAt; static void T(string s) { if (LogAt != null) try { File.AppendAllText(LogAt, DateTime.UtcNow.ToString("o") + " MEASURE launcher " + Process.GetCurrentProcess().Id + " " + s + "\n"); } catch { } }
  static int Run(Plan p, string[] command, Action tick) {
    var token = Token(p); var job = CreateJobObject(IntPtr.Zero, null); var limits = new EXT(); limits.B.Flags = 0x2000;
    Ok(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)), "making its job");
    var si = new SIX(); si.S.cb = Marshal.SizeOf(si); si.S.flags = 0x100; si.S.desktop = Desktop(); si.S.i = GetStdHandle(-10); si.S.o = GetStdHandle(-11); si.S.e = GetStdHandle(-12);
    // Only its input and output go to it, none of the handles this program happened to get.
    var handles = new[] { si.S.i, si.S.o, si.S.e }.Where(h => h != IntPtr.Zero && h.ToInt64() != -1).Distinct().ToArray();
    foreach (var h in handles) SetHandleInformation(h, 1, 1);
    var size = IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size); si.L = Marshal.AllocHGlobal(size); Ok(InitializeProcThreadAttributeList(si.L, 1, 0, ref size), "preparing its start");
    var pin = GCHandle.Alloc(handles, GCHandleType.Pinned); Ok(UpdateProcThreadAttribute(si.L, 0, new IntPtr(0x20002), pin.AddrOfPinnedObject(), new IntPtr(IntPtr.Size * handles.Length), IntPtr.Zero, IntPtr.Zero), "preparing its input");
    PI pi; Ok(CreateProcessAsUser(token, command[0], new StringBuilder(string.Join(" ", command.Select(Quote))), IntPtr.Zero, IntPtr.Zero, true, 0x08080004, IntPtr.Zero, null, ref si, out pi), "starting " + command[0]);
    if (!AssignProcessToJobObject(job, pi.p)) { TerminateProcess(pi.p, 1); Ok(false, "putting it in its job"); }
    ResumeThread(pi.t); CloseHandle(pi.t);
    while (WaitForSingleObject(pi.p, 2000) == 0x102) if (tick != null) tick();
    int code; GetExitCodeProcess(pi.p, out code); T("program ended " + code);
    // Whatever its commands left, whoever started it.
    TerminateJobObject(job, 1); CloseHandle(job); return code;
  }
  /** Ends every process that has this session's identity, until a look finds none: one can start another meanwhile. */
  static void EndAll(string session) {
    for (int round = 0, found = 1; found > 0 && round < 100; round++) {
      found = 0;
      foreach (var q in Process.GetProcesses()) using (q) {
        var h = OpenProcess(0x101001, false, q.Id); if (h == IntPtr.Zero) continue;
        try { if (Held(h).Contains(session) && WaitForSingleObject(h, 0) == 0x102) { found++; TerminateProcess(h, 1); WaitForSingleObject(h, 2000); } } finally { CloseHandle(h); }
      }
    }
  }
  /** The identities a program's restricted token is held to; none for every other program. */
  static List<string> Held(IntPtr process) {
    var l = new List<string>(); IntPtr t; int n; if (!OpenProcessToken(process, 8, out t)) return l;
    try {
      GetTokenInformation(t, 11, IntPtr.Zero, 0, out n); if (n < 8) return l;
      var b = Marshal.AllocHGlobal(n);
      try {
        if (!GetTokenInformation(t, 11, b, n, out n)) return l;
        for (int i = 0, c = Marshal.ReadInt32(b), size = Marshal.SizeOf(typeof(SA)); i < c; i++) l.Add(new SecurityIdentifier(Marshal.ReadIntPtr(b, IntPtr.Size + i * size)).Value);
        return l;
      } finally { Marshal.FreeHGlobal(b); }
    } finally { CloseHandle(t); }
  }

  /** Ledung's own pipe, for this user alone, and open to a session's low level: Node lets everyone read it by default. */
  static void Pipe(string name) {
    var h = CreateFile(name, 0xE0000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero); Ok(h.ToInt64() != -1, "opening " + name);
    IntPtr sd, dacl, sacl; int n; bool a, b;
    Ok(ConvertStringSecurityDescriptorToSecurityDescriptor("D:P(A;;FA;;;" + WindowsIdentity.GetCurrent().User.Value + ")S:(ML;;NW;;;LW)", 1, out sd, out n), "the pipe's rules");
    GetSecurityDescriptorDacl(sd, out a, out dacl, out b); GetSecurityDescriptorSacl(sd, out a, out sacl, out b);
    int r = SetSecurityInfo(h, 6, unchecked((int)0x80000014), IntPtr.Zero, IntPtr.Zero, dacl, sacl); CloseHandle(h);
    if (r != 0) throw new Win32Exception(r);
  }

  /** In UTF-8, whatever the console's own letters are. */
  static void Say(string line, bool wrong = false) { var b = Encoding.UTF8.GetBytes(line + "\n"); using (var o = wrong ? Console.OpenStandardError() : Console.OpenStandardOutput()) o.Write(b, 0, b.Length); }

  static int Main(string[] a) {
    try {
      if (a[0] == "run" || a[0] == "release") LogAt = Path.Combine(Path.GetDirectoryName(a[1]), "measure.log");
      int at = Array.IndexOf(a, "--"); var command = at < 0 ? new string[0] : a.Skip(at + 1).ToArray();
      switch (a[0]) {
        // Only here: what "run" prints is the agent's.
        // One that is just ending is waited for.
        case "apply": for (int round = 0; ; round++) try { foreach (var f in Apply(new Plan(a[1]), a[2], int.Parse(a[3]))) Say(f); return 0; } catch (Busy) { if (round == 10) throw; Thread.Sleep(500); }
        case "disks": foreach (var d in OpenDisks(a.Length > 1 ? a.Skip(1).ToArray() : Environment.GetLogicalDrives())) Say(d); return 0;
        case "release": Release(new Plan(a[1]), a[2]); return 0;
        case "recover": Recover(a[1]); return 0;
        case "pipe": Pipe(a[1]); return 0;
        case "exec": return Run(new Plan(a[1]), command, null);
        case "run":
          var p = new Plan(a[1]); Apply(p, a[2], Process.GetCurrentProcess().Id);
          try { return Run(p, command, () => Again(p, a[2])); } finally { Release(p, a[2]); }
      }
      throw new Exception("unknown: " + a[0]);
    } catch (Busy e) { Say("BUSY\t" + e.Message, true); return 96;
    } catch (Exception e) { Say("Ledung's walls for this session: " + e.Message, true); return 97; }
  }

  // ---- Windows' own functions.
  [StructLayout(LayoutKind.Sequential)] struct SA { public IntPtr Sid; public uint Attr; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct SI { public int cb; public string r, desktop, title; public int x, y, xs, ys, xc, yc, fill, flags; public short show, cb2; public IntPtr r2, i, o, e; }
  [StructLayout(LayoutKind.Sequential)] struct SIX { public SI S; public IntPtr L; }
  [StructLayout(LayoutKind.Sequential)] struct PI { public IntPtr p, t; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)] struct BASIC { public long a, b; public uint Flags; public UIntPtr c, d; public uint e; public UIntPtr f; public uint g, h; }
  [StructLayout(LayoutKind.Sequential)] struct EXT { public BASIC B; public ulong i1, i2, i3, i4, i5, i6; public UIntPtr m1, m2, m3, m4; }
  [DllImport("advapi32", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint a, out IntPtr t);
  [DllImport("advapi32", SetLastError = true)] static extern bool GetTokenInformation(IntPtr t, int c, IntPtr b, int n, out int m);
  [DllImport("advapi32", SetLastError = true)] static extern bool SetTokenInformation(IntPtr t, int c, ref SA v, int n);
  [DllImport("advapi32", SetLastError = true)] static extern bool CreateRestrictedToken(IntPtr t, uint f, int nd, SA[] d, int np, IntPtr p, int nr, SA[] r, out IntPtr n);
  [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessAsUser(IntPtr t, string app, StringBuilder cmd, IntPtr a, IntPtr b, bool inh, uint f, IntPtr env, string cwd, ref SIX si, out PI pi);
  [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string s, int r, out IntPtr sd, out int n);
  [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertSecurityDescriptorToStringSecurityDescriptor(IntPtr sd, int r, int i, out IntPtr s, out int n);
  [DllImport("advapi32", CharSet = CharSet.Unicode)] static extern int GetNamedSecurityInfo(string n, int t, int i, IntPtr o, IntPtr g, IntPtr d, IntPtr s, out IntPtr sd);
  [DllImport("advapi32", CharSet = CharSet.Unicode)] static extern int SetNamedSecurityInfo(string n, int t, int i, IntPtr o, IntPtr g, IntPtr d, IntPtr s);
  [DllImport("advapi32")] static extern int SetSecurityInfo(IntPtr h, int t, int i, IntPtr o, IntPtr g, IntPtr d, IntPtr s);
  [DllImport("advapi32", SetLastError = true)] static extern bool GetSecurityDescriptorDacl(IntPtr sd, out bool p, out IntPtr acl, out bool d);
  [DllImport("advapi32", SetLastError = true)] static extern bool GetSecurityDescriptorSacl(IntPtr sd, out bool p, out IntPtr acl, out bool d);
  [DllImport("advapi32")] static extern int GetSecurityInfo(IntPtr h, int t, int i, IntPtr o, IntPtr g, IntPtr d, IntPtr s, out IntPtr sd);
  [StructLayout(LayoutKind.Sequential)] struct ATTR { public int Size; public IntPtr Sd; public int Inherit; }
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateFile(string n, uint a, uint s, ref ATTR sa, uint d, uint f, IntPtr t);
  [DllImport("kernel32")] static extern int GetCurrentThreadId();
  [DllImport("user32")] static extern IntPtr GetThreadDesktop(int thread);
  [DllImport("user32")] static extern IntPtr GetProcessWindowStation();
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int what, StringBuilder b, int n, out int need);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern IntPtr CreateDesktop(string n, IntPtr d, IntPtr m, int f, uint a, ref ATTR sa);
  [DllImport("kernel32")] static extern IntPtr LocalFree(IntPtr p);
  [DllImport("kernel32")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32", SetLastError = true)] static extern bool SetHandleInformation(IntPtr h, int m, int f);
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr j, int c, ref EXT e, int n);
  [DllImport("kernel32", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32")] static extern bool TerminateJobObject(IntPtr j, uint c);
  [DllImport("kernel32")] static extern bool TerminateProcess(IntPtr p, uint c);
  [DllImport("kernel32")] static extern uint ResumeThread(IntPtr t);
  [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr h, out int c);
  [DllImport("kernel32")] static extern bool GetProcessTimes(IntPtr h, out long c, out long e, out long k, out long u);
  [DllImport("kernel32")] static extern IntPtr OpenProcess(uint a, bool i, int pid);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr l, int n, int f, ref IntPtr s);
  [DllImport("kernel32", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr l, uint f, IntPtr a, IntPtr v, IntPtr s, IntPtr p, IntPtr r);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern uint GetDriveType(string disk);
  [DllImport("kernel32")] static extern uint SetErrorMode(uint m);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern uint GetFileAttributes(string p);
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool MoveFileEx(string a, string b, int f);
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateFile(string n, uint a, uint s, IntPtr sa, uint d, uint f, IntPtr t);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct FIND { public uint Attr; public uint a, b, c, d, e, f, g, h, i, j; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string Short; }
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern IntPtr FindFirstFileEx(string p, int level, out FIND e, int op, IntPtr f, int flags);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool FindNextFile(IntPtr h, out FIND e);
  [DllImport("kernel32")] static extern bool FindClose(IntPtr h);
  [DllImport("advapi32")] static extern bool GetAce(IntPtr acl, int i, out IntPtr ace);
  [DllImport("advapi32", SetLastError = true)] static extern bool GetKernelObjectSecurity(IntPtr h, int what, IntPtr sd, int n, out int need);
  [DllImport("advapi32", SetLastError = true)] static extern bool SetKernelObjectSecurity(IntPtr h, int what, IntPtr sd);
  [DllImport("advapi32")] static extern bool GetSecurityDescriptorControl(IntPtr sd, out ushort c, out int r);
  [StructLayout(LayoutKind.Sequential)] struct FID { public int Size, Type; public long Id, More; }
  [DllImport("kernel32", SetLastError = true)] static extern bool GetFileInformationByHandle(IntPtr h, [Out] uint[] i);
  [DllImport("kernel32", SetLastError = true)] static extern IntPtr OpenFileById(IntPtr disk, ref FID d, uint a, uint s, IntPtr sa, uint f);
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern uint GetFinalPathNameByHandle(IntPtr h, StringBuilder p, uint n, uint f);
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool GetVolumeInformationByHandleW(IntPtr h, StringBuilder n, int nn, out uint serial, out uint max, out uint flags, StringBuilder f, int fn);
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool GetVolumeInformation(string r, StringBuilder n, int nn, out uint serial, out uint max, out uint flags, StringBuilder f, int fn);
}
`;

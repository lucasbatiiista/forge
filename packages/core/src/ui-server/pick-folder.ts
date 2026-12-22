/* The system's own folder dialog, opened by the server: the page runs on this machine, but a browser never tells a page
   the full path of a folder. Windows (and WSL, through its interop) uses the Explorer dialog, macOS the Finder one,
   Linux zenity or kdialog. One dialog at a time. */
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { currentEnv, type LaunchEnv } from "./launch.ts";

export interface PickRequest {
  title: string;
  start: string; // an existing folder, in this system's form
}

/* IFileOpenDialog with "pick folders": the current Explorer window, not the old tree. The texts arrive as base64 and the
   answer leaves as base64, so no character of a path is quoted or re-encoded on the way. A hidden topmost window owns the
   dialog, so it opens over the browser. */
const POWERSHELL = `
$ErrorActionPreference = 'Stop'
$text = { param($b) [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b)) }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class ForgePick {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class Dialog {}
  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileDialog {
    [PreserveSig] int Show(IntPtr owner);
    void SetFileTypes(uint n, IntPtr t); void SetFileTypeIndex(uint i); void GetFileTypeIndex(out uint i);
    void Advise(IntPtr e, out uint c); void Unadvise(uint c);
    void SetOptions(uint o); void GetOptions(out uint o);
    void SetDefaultFolder(IShellItem i); void SetFolder(IShellItem i); void GetFolder(out IShellItem i);
    void GetCurrentSelection(out IShellItem i);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string n); void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string n);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string t);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string t); void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string t);
    void GetResult(out IShellItem i);
  }
  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr b, ref Guid h, ref Guid r, out IntPtr p); void GetParent(out IShellItem i);
    void GetDisplayName(uint kind, [MarshalAs(UnmanagedType.LPWStr)] out string name);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr b, [MarshalAs(UnmanagedType.LPStruct)] Guid r, out IShellItem i);
  public static string Show(IntPtr owner, string title, string start) {
    var d = (IFileDialog)new Dialog();
    uint o; d.GetOptions(out o);
    d.SetOptions(o | 0x20 | 0x40 | 0x800); // pick folders, file system only, must exist
    d.SetTitle(title);
    try { IShellItem f; SHCreateItemFromParsingName(start, IntPtr.Zero, typeof(IShellItem).GUID, out f); d.SetFolder(f); } catch {}
    int hr = d.Show(owner);
    if (hr == unchecked((int)0x800704C7)) return null; // canceled
    Marshal.ThrowExceptionForHR(hr);
    IShellItem r; d.GetResult(out r);
    string p; r.GetDisplayName(0x80058000, out p);
    return p;
  }
}
'@
$owner = New-Object Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; FormBorderStyle = 'None'; Width = 1; Height = 1; StartPosition = 'CenterScreen' }
$owner.Show(); $owner.Activate()
$p = [ForgePick]::Show($owner.Handle, (& $text '__TITLE__'), (& $text '__START__'))
$owner.Close()
if ($p) { [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($p))) }
`;

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/* The command that opens the dialog, and how its output reads; null when this system has none. */
export function pickCommand(
  req: PickRequest,
  env: LaunchEnv,
): { cmd: string[]; read: (out: string) => string | null } | null {
  const line = (out: string) => out.replace(/\r?\n$/, "") || null;
  if (env.platform === "darwin")
    return {
      cmd: [
        "osascript",
        "-e",
        "on run a",
        "-e",
        "activate",
        "-e",
        "POSIX path of (choose folder with prompt (item 1 of a) default location (POSIX file (item 2 of a)))",
        "-e",
        "end run",
        req.title,
        req.start,
      ],
      read: line,
    };
  const ps = env.platform === "win32" || env.wsl ? env.which("powershell.exe") : null;
  if (ps) {
    const script = POWERSHELL.replace("__TITLE__", b64(req.title)).replace("__START__", b64(req.start));
    return {
      cmd: [ps, "-NoProfile", "-STA", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      read: (out) => (out.trim() ? Buffer.from(out.trim(), "base64").toString("utf8") : null),
    };
  }
  if (env.platform === "linux") {
    if (env.which("zenity"))
      return {
        cmd: ["zenity", "--file-selection", "--directory", `--title=${req.title}`, `--filename=${req.start}/`],
        read: line,
      };
    if (env.which("kdialog"))
      return { cmd: ["kdialog", "--title", req.title, "--getexistingdirectory", req.start], read: line };
  }
  return null;
}

export const canPick = (env: LaunchEnv = currentEnv()) => pickCommand({ title: "", start: "" }, env) !== null;

async function run(cmd: string[], cwd?: string): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out, err };
}

let open = false;
const isDir = (p: string) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

/* Asks for a folder; null when the dialog was closed without choosing. */
export async function pickFolder(
  title: string,
  start: string | null,
  env: LaunchEnv = currentEnv(),
): Promise<string | null> {
  if (open) throw new Error("a folder dialog is already open");
  open = true;
  try {
    let from = start && isDir(start) ? start : homedir();
    if (env.wsl) from = (await run(["wslpath", "-w", from])).out.trim() || from;
    const c = pickCommand({ title, start: from }, env);
    if (!c) throw new Error("this system has no folder dialog");
    /* a Windows program complains about a WSL (UNC) working directory */
    const r = await run(c.cmd, env.wsl && existsSync("/mnt/c") ? "/mnt/c" : undefined);
    const path = c.read(r.out);
    if (!path) {
      if (env.wsl || env.platform === "win32") {
        if (r.code !== 0) throw new Error("the folder dialog could not open");
      }
      return null; // the others leave with an error code when canceled
    }
    if (!env.wsl) return path;
    const u = await run(["wslpath", "-u", path]);
    if (u.code !== 0 || !u.out.trim()) throw new Error("this folder cannot be reached from here");
    return u.out.replace(/\r?\n$/, "");
  } finally {
    open = false;
  }
}

import { expect, test } from "bun:test";
import type { LaunchEnv } from "../src/ui-server/launch.ts";
import { pickCommand } from "../src/ui-server/pick-folder.ts";

const env = (platform: NodeJS.Platform, has: string[], wsl = false): LaunchEnv => ({
  platform,
  wsl,
  which: (c) => (has.includes(c) ? c : null),
});
const req = { title: `It's "a" title`, start: "/home/ana/my projects" };
const command = (e: LaunchEnv) => pickCommand(req, e)?.cmd ?? null;

test("each system gets its own folder dialog, or none", () => {
  expect(command(env("darwin", []))?.slice(-2)).toEqual([req.title, req.start]);
  expect(command(env("win32", ["powershell.exe"]))?.[0]).toBe("powershell.exe");
  expect(command(env("linux", ["powershell.exe", "zenity"], true))?.[0]).toBe("powershell.exe");
  expect(command(env("linux", ["powershell.exe", "zenity"]))).toContain("--filename=/home/ana/my projects/");
  expect(command(env("linux", ["kdialog"]))?.at(-1)).toBe(req.start);
  expect(command(env("linux", []))).toBeNull();
});

test("on Windows no text of the user reaches the script unencoded", () => {
  const c = pickCommand(req, env("win32", ["powershell.exe"]))!;
  const script = Buffer.from(c.cmd.at(-1)!, "base64").toString("utf16le");
  expect(script).not.toContain(req.title);
  expect(script).toContain(Buffer.from(req.start).toString("base64"));
  expect(c.cmd.join(" ").length).toBeLessThan(32_000); // Windows' command line limit
  expect(c.read(Buffer.from("C:\\Projetos\\ação").toString("base64"))).toBe("C:\\Projetos\\ação");
  expect(c.read("")).toBeNull();
});

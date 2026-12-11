import assert from "node:assert/strict";
import { test } from "node:test";
import { appSchema, mergeEntries, presetEntry, PRESET_IDS, settingsSchema, splitArgs, type Entry } from "../shared/open-with";
import { buildCommand, buildVscodeSshUri, describeEntry, expandEnv, resolveCommand, targetPath, type Runtime } from "./apps";
import type { PluginSettings } from "@getpaseo/plugin/server";
import { openInApp } from "./open-with";

function windows(files: string[], env: Record<string, string> = {}): Runtime {
  const set = new Set(files.map((f) => f.toLowerCase()));
  return {
    platform: "win32",
    env: { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", USERPROFILE: "C:\\Users\\me", PATH: "C:\\bin;C:\\tools", ...env },
    exists: (path) => set.has(path.toLowerCase()),
  };
}

function mac(files: string[]): Runtime {
  const set = new Set(files);
  return { platform: "darwin", env: { HOME: "/Users/me", PATH: "/usr/bin:/usr/local/bin" }, exists: (p) => set.has(p) };
}

const custom = (fields: Partial<Entry>): Entry => ({
  id: "custom-1",
  preset: "",
  name: "",
  icon: "",
  command: "",
  args: "",
  enabled: true,
  ...fields,
});

test("splitArgs keeps quoted values and backslashes", () => {
  assert.deepEqual(splitArgs('-d "{path}"'), ["-d", "{path}"]);
  assert.deepEqual(splitArgs('  --a  "C:\\Program Files\\x"  b '), ["--a", "C:\\Program Files\\x", "b"]);
  assert.deepEqual(splitArgs('--dir="{path}"'), ["--dir={path}"]);
  assert.deepEqual(splitArgs('""'), [""]);
  assert.deepEqual(splitArgs(""), []);
});

test("mergeEntries keeps stored order and appends missing presets", () => {
  const stored = [presetEntry("vscode"), custom({ command: "x.exe" }), presetEntry("vscode"), { ...presetEntry("fork"), preset: "gone", id: "gone" }];
  const merged = mergeEntries(stored);
  assert.deepEqual(
    merged.map((e) => e.id),
    ["vscode", "custom-1", ...PRESET_IDS.filter((id) => id !== "vscode")],
  );
  assert.deepEqual(mergeEntries([]).map((e) => e.id), [...PRESET_IDS]);
});

test("resolveCommand finds absolute paths, PATH entries and Windows extensions", () => {
  const r = windows(["C:\\tools\\code.cmd", "C:\\Apps\\Fork.exe"]);
  assert.equal(resolveCommand(["C:\\Missing\\Fork.exe", "C:\\Apps\\Fork.exe"], r), "C:\\Apps\\Fork.exe");
  assert.equal(resolveCommand(["code"], r), "C:\\tools\\code.cmd");
  assert.equal(resolveCommand(["nothing"], r), null);
  assert.equal(resolveCommand(["%LOCALAPPDATA%\\x.exe"], windows(["C:\\Users\\me\\AppData\\Local\\x.exe"])), "C:\\Users\\me\\AppData\\Local\\x.exe");
  assert.equal(resolveCommand(["code"], mac(["/usr/local/bin/code"])), "/usr/local/bin/code");
});

test("expandEnv expands variables case-insensitively and a leading tilde", () => {
  const r = windows([], { ProgramFiles: "C:\\Program Files" });
  assert.equal(expandEnv("%programfiles%\\App\\a.exe", r), "C:\\Program Files\\App\\a.exe");
  assert.equal(expandEnv("%NOPE%\\a.exe", r), "%NOPE%\\a.exe");
  assert.equal(expandEnv("~\\a.exe", r), "C:\\Users\\me\\a.exe");
  assert.equal(expandEnv("~/bin/x", mac([])), "/Users/me/bin/x");
});

test("describeEntry finds presets and lets stored fields win", () => {
  const fork = "C:\\Users\\me\\AppData\\Local\\Fork\\current\\Fork.exe";
  const r = windows([fork, "C:\\Other\\Fork.exe"]);
  const app = describeEntry(presetEntry("fork"), r);
  assert.equal(app.name, "Fork");
  assert.equal(app.command, fork);
  assert.equal(app.args, '"{path}"');

  const changed = describeEntry({ ...presetEntry("fork"), name: "My Fork", command: "C:\\Other\\Fork.exe" }, r);
  assert.equal(changed.name, "My Fork");
  assert.equal(changed.command, "C:\\Other\\Fork.exe");
  assert.equal(changed.defaults.command, fork);

  assert.equal(describeEntry(presetEntry("cursor"), r).command, null);
  assert.equal(describeEntry(presetEntry("terminal"), windows(["C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe"])).args, '-d "{path}"');

  const own = describeEntry(custom({ command: "C:\\Apps\\Tool.exe" }), windows(["C:\\Apps\\Tool.exe"]));
  assert.equal(own.name, "C:\\Apps\\Tool.exe");
  assert.equal(own.icon, "AppWindow");
  assert.equal(own.args, '"{path}"');
});

test("buildCommand puts the folder into each argument", () => {
  const r = windows(["C:\\Apps\\wt.exe"]);
  const app = describeEntry(custom({ command: "C:\\Apps\\wt.exe", args: '-d "{path}" --title "{path} x"' }), r);
  assert.deepEqual(buildCommand(app, "D:\\my project", r), {
    executable: "C:\\Apps\\wt.exe",
    args: ["-d", "D:\\my project", "--title", "D:\\my project x"],
    verbatim: false,
  });
});

test("buildCommand runs batch files through cmd.exe with one quoted command line", () => {
  const bat = "C:\\Users\\me\\AppData\\Local\\GitHubDesktop\\bin\\github.bat";
  const r = windows([bat]);
  const app = describeEntry(presetEntry("github-desktop"), r);
  assert.deepEqual(buildCommand(app, "D:\\a&b (1)", r), {
    executable: "cmd.exe",
    args: ["/d", "/s", "/c", `"${bat} "D:\\a&b (1)""`],
    verbatim: true,
  });
  assert.deepEqual(buildCommand(app, "D:\\plain", r).args, ["/d", "/s", "/c", `"${bat} D:\\plain"`]);

  const spaced = "C:\\Program Files\\Tool\\run.cmd";
  const comSpec = "C:\\Windows\\system32\\cmd.exe";
  const r2 = windows([spaced], { ComSpec: comSpec });
  assert.deepEqual(buildCommand(describeEntry(custom({ command: spaced }), r2), "D:\\x", r2), {
    executable: comSpec,
    args: ["/d", "/s", "/c", `""${spaced}" D:\\x"`],
    verbatim: true,
  });
});

test("buildCommand rejects an app that is not installed", () => {
  const r = windows([]);
  assert.throws(() => buildCommand(describeEntry(presetEntry("cursor"), r), "D:\\x", r));
});

test("targetPath gives git clients the repository and terminals the folder", () => {
  const r = windows(["D:\\repo\\.git"]);
  const app = (preset: Entry["preset"]) => describeEntry({ ...presetEntry(preset as "fork"), preset }, r);
  assert.equal(targetPath(app("fork"), "D:\\repo\\src\\a.ts", false, r), "D:\\repo");
  assert.equal(targetPath(app("github-desktop"), "D:\\repo\\src", true, r), "D:\\repo");
  assert.equal(targetPath(app("fork"), "D:\\other\\a.ts", false, r), "D:\\other");
  assert.equal(targetPath(app("terminal"), "D:\\repo\\src\\a.ts", false, r), "D:\\repo\\src");
  assert.equal(targetPath(app("vscode"), "D:\\repo\\src\\a.ts", false, r), "D:\\repo\\src\\a.ts");
  assert.equal(targetPath(describeEntry(custom({ command: "x" }), r), "D:\\a.ts", false, r), "D:\\a.ts");
});

test("the Linux terminal preset passes the folder option that each terminal knows", () => {
  const linux = (files: string[]): Runtime => {
    const set = new Set(files);
    return { platform: "linux", env: { HOME: "/home/me", PATH: "/usr/bin" }, exists: (p) => set.has(p) };
  };
  const terminal = (files: string[]) => describeEntry(presetEntry("terminal"), linux(files));
  assert.equal(terminal(["/usr/bin/konsole"]).args, '--workdir "{path}"');
  assert.equal(terminal(["/usr/bin/gnome-terminal"]).args, '--working-directory="{path}"');
  assert.equal(terminal(["/usr/bin/x-terminal-emulator", "/usr/bin/konsole"]).args, "");
  assert.deepEqual(buildCommand(terminal(["/usr/bin/konsole"]), "/a b", linux(["/usr/bin/konsole"])).args, ["--workdir", "/a b"]);
  // A changed program gets the options of that program.
  const own = describeEntry({ ...presetEntry("terminal"), command: "konsole" }, linux(["/usr/bin/konsole", "/usr/bin/gnome-terminal"]));
  assert.equal(own.args, '--workdir "{path}"');
});

test("buildVscodeSshUri names the host and keeps the path readable", () => {
  assert.equal(
    buildVscodeSshUri("my-server", "/home/me/My Project", "linux"),
    "vscode://vscode-remote/ssh-remote+my-server/home/me/My%20Project",
  );
  assert.equal(
    buildVscodeSshUri("dev@example.com", "/srv/a#b?c/中文.md", "linux"),
    "vscode://vscode-remote/ssh-remote+dev@example.com/srv/a%23b%3Fc/%E4%B8%AD%E6%96%87.md",
  );
  assert.equal(
    buildVscodeSshUri("dev@example.com:2222", "/srv", "linux"),
    "vscode://vscode-remote/ssh-remote+dev@example.com:2222/srv",
  );
  assert.equal(
    buildVscodeSshUri("my-server", "srv/My App", "linux"),
    "vscode://vscode-remote/ssh-remote+my-server/srv/My%20App",
  );
  assert.equal(
    buildVscodeSshUri("  win-box  ", "C:\\Users\\me\\My App\\a#b.ts", "win32"),
    "vscode://vscode-remote/ssh-remote+win-box/c:/Users/me/My%20App/a%23b.ts",
  );
  assert.throws(() => buildVscodeSshUri("   ", "/srv", "linux"));
});

test("describeEntry points the SSH preset at the saved host", () => {
  const r = mac([]);
  const empty = describeEntry(presetEntry("vscode-ssh"), r);
  assert.equal(empty.kind, "uri");
  assert.equal(empty.command, null);
  assert.equal(empty.args, "");
  assert.equal(empty.name, "VS Code (SSH)");
  assert.equal(empty.icon, "Code");
  assert.deepEqual(empty.defaults, { name: "VS Code (SSH)", icon: "Code", command: null, args: "" });

  const set = describeEntry(presetEntry("vscode-ssh"), r, " dev@host ");
  assert.equal(set.command, "vscode://vscode-remote/ssh-remote+dev@host");
  assert.equal(set.defaults.command, "vscode://vscode-remote/ssh-remote+dev@host");
  assert.equal(set.args, "");

  // The saved host changes no other app.
  assert.equal(describeEntry(presetEntry("vscode"), mac(["/usr/local/bin/code"]), "dev@host").kind, "command");
});

test("openInApp builds the SSH URL for the folder instead of running a program", async () => {
  const ready = (sshHost: string) =>
    ({ read: async () => ({ status: "ready", revision: "1", values: { entries: [], sshHost } }) }) as unknown as PluginSettings<
      typeof settingsSchema
    >;
  assert.deepEqual(await openInApp("vscode-ssh", "/home/me/project", true, ready("dev@host")), {
    ok: true,
    url: "vscode://vscode-remote/ssh-remote+dev@host/home/me/project",
  });
  assert.deepEqual(await openInApp("vscode-ssh", "/home/me/project", true, ready("  ")), {
    ok: false,
    reason: "not-installed",
  });
});

test("the SSH preset is in the default list and old settings still load", () => {
  assert.equal(PRESET_IDS.indexOf("vscode-ssh"), PRESET_IDS.indexOf("vscode") + 1);
  assert.ok(mergeEntries([]).some((entry) => entry.id === "vscode-ssh"));
  assert.ok(mergeEntries([presetEntry("vscode")]).some((entry) => entry.id === "vscode-ssh"));

  const old = settingsSchema.parse({ entries: [{ id: "custom-1", command: "C:\\x.exe" }] });
  assert.equal(old.sshHost, "");
  assert.equal(old.entries[0]?.command, "C:\\x.exe");
  const merged = mergeEntries(old.entries).map((entry) => entry.id);
  assert.deepEqual(merged.slice(0, 2), ["custom-1", "fork"]);
  assert.ok(merged.includes("vscode-ssh"));

  const app = appSchema.parse({
    id: "vscode",
    preset: "vscode",
    enabled: true,
    name: "VS Code",
    icon: "Code",
    command: "code",
    args: '"{path}"',
    defaults: { name: "VS Code", icon: "Code", command: "code", args: '"{path}"' },
  });
  assert.equal(app.kind, "command");
});

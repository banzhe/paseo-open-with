import assert from "node:assert/strict";
import { homedir } from "node:os";
import { win32 } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { getRouteContext, parseLocalHref, stripSourcePosition } from "../shared/file-links";
import { actOnFileLink, buildCommands, hrefToAbsolutePath } from "./file-links";

const noBase = async () => null;
const base = async () => "D:\\work\\demo-app";

test("parseLocalHref keeps local paths and skips web links", () => {
  assert.deepEqual(parseLocalHref("D:\\a\\b.mp3"), { kind: "path", path: "D:\\a\\b.mp3" });
  assert.deepEqual(parseLocalHref("D:%5Ca%5C%E6%99%A8.mp3"), { kind: "path", path: "D:\\a\\晨.mp3" });
  assert.deepEqual(parseLocalHref("src/app.ts:42"), { kind: "path", path: "src/app.ts" });
  assert.deepEqual(parseLocalHref("/Users/me/a.md#L3-L9"), { kind: "path", path: "/Users/me/a.md" });
  assert.equal(parseLocalHref("file:///C:/x.png")?.kind, "file-url");
  for (const href of ["https://paseo.sh", "mailto:a@b.c", "vscode://file/x", "#top", " "]) {
    assert.equal(parseLocalHref(href), null, href);
  }
});

test("stripSourcePosition removes line targets only", () => {
  assert.equal(stripSourcePosition("a.ts:12:3"), "a.ts");
  assert.equal(stripSourcePosition("a.ts(12,3)"), "a.ts");
  assert.equal(stripSourcePosition("D:\\a.ts"), "D:\\a.ts");
});

test("hrefToAbsolutePath resolves Windows links", async () => {
  assert.equal(
    await hrefToAbsolutePath("D:\\work\\reports\\2026", noBase, "win32"),
    "D:\\work\\reports\\2026",
  );
  assert.equal(
    await hrefToAbsolutePath("file:///C:/Users/me/a%20b.png", noBase, "win32"),
    "C:\\Users\\me\\a b.png",
  );
  assert.equal(
    await hrefToAbsolutePath("docs/guide.md:150", base, "win32"),
    "D:\\work\\demo-app\\docs\\guide.md",
  );
  assert.equal(await hrefToAbsolutePath("~/notes.md", noBase, "win32"), win32.resolve(homedir(), "notes.md"));
  await assert.rejects(hrefToAbsolutePath("README.md", noBase, "win32"), { reason: "no-base" });
});

test("buildCommands selects files and folders in their parent folder", () => {
  assert.deepEqual(buildCommands("reveal", "C:\\a b\\c.mp3", "win32"), [
    { executable: "explorer.exe", args: ['/select,"C:\\a b\\c.mp3"'], verbatim: true },
  ]);
  assert.deepEqual(buildCommands("reveal", "C:\\a b", "win32")[0].args, ['/select,"C:\\a b"']);
  assert.deepEqual(buildCommands("open", "C:\\c.mp3", "win32")[0].args, ['"C:\\c.mp3"']);
  assert.deepEqual(buildCommands("reveal", "/a/b.md", "darwin")[0].args, ["-R", "/a/b.md"]);
  assert.deepEqual(buildCommands("open", "/a/b.md", "linux"), [{ executable: "xdg-open", args: ["/a/b.md"] }]);
});

test("buildCommands on Linux asks the file manager to select, then falls back to the folder", () => {
  const [dbus, fallback] = buildCommands("reveal", "/home/me/a b.md", "linux");
  assert.equal(dbus.executable, "dbus-send");
  assert.equal(dbus.check, true);
  assert.ok(dbus.args.includes("array:string:file:///home/me/a%20b.md"));
  assert.deepEqual(fallback, { executable: "xdg-open", args: ["/home/me"] });
});

test("getRouteContext reads agent and workspace routes", () => {
  assert.deepEqual(getRouteContext("/h/srv/agent/abc"), { serverId: "srv", agentId: "abc" });
  assert.deepEqual(getRouteContext("/h/srv/workspace/wks_1/x"), { serverId: "srv", workspaceId: "wks_1" });
  assert.deepEqual(getRouteContext("/h/srv/settings"), { serverId: "srv" });
  assert.deepEqual(getRouteContext("/settings"), {});
});

test("actOnFileLink hands the SSH URL from the app back to the client", async () => {
  const href = fileURLToPath(import.meta.url);
  const url = "vscode://vscode-remote/ssh-remote+dev@host/a.ts";
  assert.deepEqual(
    await actOnFileLink({ href, action: "app", appId: "vscode-ssh" }, null as never, async () => ({ ok: true, url })),
    { ok: true, path: href, isDirectory: false, url },
  );
  assert.deepEqual(
    await actOnFileLink({ href, action: "app", appId: "vscode-ssh" }, null as never, async () => ({
      ok: false,
      reason: "not-installed",
    })),
    { ok: false, reason: "not-installed", path: href },
  );
});

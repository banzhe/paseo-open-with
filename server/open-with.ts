import { stat } from "node:fs/promises";
import { dirname } from "node:path";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext, PluginSettings } from "@getpaseo/plugin/server";
import { appsRpc, launchRpc, mergeEntries, settingsSchema, type App } from "../shared/open-with";
import {
  buildCommand,
  buildVscodeSshUri,
  describeEntry,
  launch,
  nodeRuntime,
  PRESETS,
  resolveCommand,
  targetPath,
} from "./apps";
import { readIcons } from "./icons";
import type { PresetId } from "../shared/open-with";

type Paseo = PluginHandlerContext["paseo"];
export type Settings = PluginSettings<typeof settingsSchema>;

/** The saved document, with the presets that the user has not stored yet. */
async function storedState(settings: Settings) {
  const state = await settings.read();
  if (state.status !== "ready") return { entries: mergeEntries([]), sshHost: "" };
  return { entries: mergeEntries(state.values.entries), sshHost: state.values.sshHost };
}

/** Where to read each app's icon: the program, or a sibling exe when the program is a script. */
function iconSource(app: App): string | null {
  if (app.kind === "uri") return null;
  if (app.preset && app.command === app.defaults.command) {
    const iconFrom = PRESETS[app.preset as PresetId].iconFrom?.(nodeRuntime);
    if (iconFrom) return resolveCommand(iconFrom, nodeRuntime);
  }
  return app.command && /\.exe$/i.test(app.command) ? app.command : null;
}

export async function listApps(settings: Settings): Promise<RpcOutput<typeof appsRpc>> {
  const state = await storedState(settings);
  const apps = state.entries.map((entry) => describeEntry(entry, nodeRuntime, state.sshHost));
  const sources = apps.map(iconSource);
  const icons = await readIcons(sources.filter((s): s is string => s !== null));
  return {
    apps: apps.map((app, index) => {
      const image = sources[index] ? icons.get(sources[index]) : undefined;
      return image ? { ...app, image } : app;
    }),
  };
}

async function workspaceFolder(paseo: Paseo, workspaceId: string): Promise<string | null> {
  const ref = paseo.workspaces.ref(workspaceId);
  const workspace = await ref.refresh();
  return workspace?.workspaceDirectory ?? ref.directory ?? null;
}

export type OpenResult =
  | { ok: true; url?: string }
  | { ok: false; reason: "unknown-app" | "not-installed" | "failed"; message?: string };

/** Opens a file or folder in one app from the list. */
export async function openInApp(
  appId: string,
  path: string,
  isDirectory: boolean,
  settings: Settings,
): Promise<OpenResult> {
  const state = await storedState(settings);
  const entry = state.entries.find((e) => e.id === appId);
  if (!entry) return { ok: false, reason: "unknown-app" };
  const app = describeEntry(entry, nodeRuntime, state.sshHost);

  if (app.kind === "uri") {
    if (!state.sshHost.trim()) return { ok: false, reason: "not-installed" };
    const target = targetPath(app, path, isDirectory, nodeRuntime);
    return { ok: true, url: buildVscodeSshUri(state.sshHost, target, nodeRuntime.platform) };
  }
  if (!app.command) return { ok: false, reason: "not-installed" };

  const target = targetPath(app, path, isDirectory, nodeRuntime);
  const cwd = target === path && !isDirectory ? dirname(path) : target;
  try {
    await launch(buildCommand(app, target, nodeRuntime), cwd);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: "failed", message: error instanceof Error ? error.message : String(error) };
  }
}

export async function launchApp(
  input: RpcInput<typeof launchRpc>,
  settings: Settings,
  paseo: Paseo,
): Promise<RpcOutput<typeof launchRpc>> {
  const folder = await workspaceFolder(paseo, input.workspaceId).catch(() => null);
  if (!folder || !(await stat(folder).then((s) => s.isDirectory(), () => false))) {
    return { ok: false, reason: "no-folder" };
  }
  return openInApp(input.appId, folder, true, settings);
}

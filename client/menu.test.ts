import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";
import type { PluginButton, PluginButtonBehavior, PluginClientContext, PluginText } from "@getpaseo/plugin/client";
import type { App } from "../shared/open-with";
import { messages } from "./messages";

// Paseo draws an app icon with React Native's Image, and Node cannot parse React Native.
// Stand a stub in its place, so the button builders run outside Paseo.
const REACT_NATIVE_STUB = "open-with:react-native-stub";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier !== "react-native") return nextResolve(specifier, context);
    return { url: REACT_NATIVE_STUB, shortCircuit: true };
  },
  load(url, context, nextLoad) {
    if (url !== REACT_NATIVE_STUB) return nextLoad(url, context);
    return { format: "module", shortCircuit: true, source: "export const Image = () => null;" };
  },
});

// Hooks only reach modules loaded after them, so menu loads here instead of by an import above.
const loading = import("./menu");

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function app(id: string, patch: Partial<App> = {}): App {
  return {
    id,
    preset: "",
    enabled: true,
    name: id,
    icon: "AppWindow",
    command: `/bin/${id}`,
    args: "",
    defaults: { name: id, icon: "AppWindow", command: null, args: "" },
    ...patch,
  };
}

async function press(target: { behavior?: PluginButtonBehavior<PluginText> }): Promise<void> {
  if (target.behavior?.kind !== "action") throw new Error(`expected a press, got ${target.behavior?.kind}`);
  await target.behavior.onPress();
}

/** The menu entries as ids, with ` (disabled)` on the ones a press cannot pick. */
function entries(target: { behavior?: PluginButtonBehavior<PluginText> }): string[] {
  if (target.behavior?.kind !== "menu") throw new Error(`expected a menu, got ${target.behavior?.kind}`);
  return target.behavior.items.map((entry) =>
    entry.kind === "separator" ? `separator ${entry.id}` : entry.id + (entry.disabled ? " (disabled)" : ""),
  );
}

function menuItem(target: { behavior?: PluginButtonBehavior<PluginText> }, id: string) {
  if (target.behavior?.kind !== "menu") throw new Error(`expected a menu, got ${target.behavior?.kind}`);
  const found = target.behavior.items.find((entry) => entry.kind === "item" && entry.id === id);
  if (!found || found.kind !== "item") throw new Error(`no menu item ${id}`);
  return found;
}

function recorder() {
  const calls: string[] = [];
  return {
    calls,
    actions: {
      open: (workspaceId: string, opened: App) => void calls.push(`open ${workspaceId} ${opened.id}`),
      openSettings: () => void calls.push("settings"),
    },
  };
}

test("the left button starts the first app that can open", async () => {
  const { buildWorkspaceButtons } = await loading;
  const { actions, calls } = recorder();
  const buttons = buildWorkspaceButtons(
    "ws1",
    [
      app("fork", { enabled: false }),
      app("cursor", { command: null }),
      app("vscode", { icon: "Code" }),
      app("terminal"),
    ],
    actions,
  );

  assert.equal(buttons.primary.visible, true);
  assert.equal(buttons.primary.icon, "Code");
  assert.equal(typeof buttons.primary.title, "object", "a message, so Paseo translates it after a language change");
  await press(buttons.primary);
  assert.deepEqual(calls, ["open ws1 vscode"]);
});

test("the left button is hidden and does nothing when no app can open", async () => {
  const { buildWorkspaceButtons } = await loading;
  const { actions, calls } = recorder();
  const buttons = buildWorkspaceButtons("ws1", [app("fork", { enabled: false }), app("cursor", { command: null })], actions);

  assert.equal(buttons.primary.visible, false);
  await press(buttons.primary);
  assert.deepEqual(calls, []);
});

test("the menu keeps every available app and shows a disabled line when there is none", async () => {
  const { buildWorkspaceButtons } = await loading;
  const { actions, calls } = recorder();
  const withApps = buildWorkspaceButtons("ws1", [app("fork", { enabled: false }), app("vscode"), app("terminal")], actions);
  assert.deepEqual(entries(withApps.menu), ["vscode", "terminal", "separator settings-separator", "settings"]);

  await press(menuItem(withApps.menu, "terminal"));
  await press(menuItem(withApps.menu, "settings"));
  assert.deepEqual(calls, ["open ws1 terminal", "settings"]);

  const withoutApps = buildWorkspaceButtons("ws1", [app("vscode", { command: null })], actions);
  assert.deepEqual(entries(withoutApps.menu), ["none (disabled)", "separator settings-separator", "settings"]);
});

test("the title names the app in both languages", async () => {
  const { buildWorkspaceButtons } = await loading;
  const { actions } = recorder();
  const buttons = buildWorkspaceButtons("ws1", [app("vscode")], actions);

  assert.equal(typeof buttons.primary.title, "object", "a message, not a finished string");
  // Paseo fills the name in later, so read the stored text the way Paseo does.
  const inLanguage = (locale: "en" | "zh-CN") => (messages.resources[locale].openInApp as string).replace("{{name}}", "vscode");
  assert.equal(inLanguage("en"), "Open in vscode");
  assert.equal(inLanguage("zh-CN"), "在 vscode 中打开");
});

interface AddedButton {
  workspaceId: string;
  id: string;
  button: PluginButton<PluginText>;
  updates: Partial<PluginButton<PluginText>>[];
  removed: boolean;
}

function fakeClient(readApps: () => App[]) {
  const added: AddedButton[] = [];
  let listener: ((update: { kind: "upsert"; workspace: { id: string } } | { kind: "remove"; id: string }) => void) | null = null;
  const client = {
    rpc: async (contract: { name: string }) => (contract.name === "open-with.apps" ? { apps: readApps() } : { ok: true }),
    i18n: { locale: "en", t: (_messages: unknown, key: string) => key },
    openSettings: () => {},
    addHeaderButton: (contribution: { id: string; workspaceId: string; button: PluginButton<PluginText> }) => {
      const record: AddedButton = { ...contribution, updates: [], removed: false };
      added.push(record);
      return {
        update(patch: Partial<PluginButton<PluginText>>) {
          record.updates.push(patch);
        },
        remove() {
          record.removed = true;
        },
      };
    },
    paseo: {
      workspaces: {
        subscribe(next: typeof listener) {
          listener = next;
          return () => {
            listener = null;
          };
        },
        list: async () => ({ entries: [], pageInfo: { hasMore: false } }),
      },
    },
  };
  return {
    client: client as unknown as PluginClientContext,
    added,
    upsert: (workspaceId: string) => listener?.({ kind: "upsert", workspace: { id: workspaceId } }),
    remove: (workspaceId: string) => listener?.({ kind: "remove", id: workspaceId }),
  };
}

test("each workspace gets the press button before the menu, and both leave with it", async () => {
  const info = mock.method(console, "info", () => {});
  try {
    const { installMenu } = await loading;
    let apps = [app("vscode", { icon: "Code" })];
    const fake = fakeClient(() => apps);
    const openWith = installMenu(fake.client);
    try {
      await flush();

      fake.upsert("ws1");
      fake.upsert("ws1");
      fake.upsert("ws2");
      assert.deepEqual(
        fake.added.map((added) => `${added.workspaceId} ${added.id}`),
        ["ws1 open-with-primary", "ws1 open-with", "ws2 open-with-primary", "ws2 open-with"],
        "one pair per workspace, in the order Paseo draws them",
      );
      assert.equal(fake.added[0].button.visible, true);
      assert.equal(fake.added[0].button.icon, "Code", "the icon of the app a press starts");

      apps = [];
      await openWith.refresh();
      assert.equal(fake.added[0].updates.at(-1)?.visible, false, "the press button hides when no app can open");
      assert.deepEqual(entries(fake.added[1].updates.at(-1) ?? {}), ["none (disabled)", "separator settings-separator", "settings"]);

      fake.remove("ws1");
      assert.deepEqual(
        fake.added.map((added) => added.removed),
        [true, true, false, false],
      );

      openWith.dispose();
      assert.deepEqual(
        fake.added.map((added) => added.removed),
        [true, true, true, true],
      );
    } finally {
      // Stop the refresh timer and the listing retry even when an assertion fails, so the run ends.
      openWith.dispose();
    }
  } finally {
    info.mock.restore();
  }
});

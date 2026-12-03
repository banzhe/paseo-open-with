import type { ComponentType } from "react";
import { Image } from "react-native";
import type {
  PluginButton,
  PluginButtonIconProps,
  PluginButtonMenuEntry,
  PluginButtonRegistration,
  PluginClientContext,
  PluginText,
} from "@getpaseo/plugin/client";
import { appsRpc, launchRpc, type App } from "../shared/open-with";
import { retryUntilDone, warnIfSlow, withDeadline } from "./calls";
import { messages } from "./messages";

export const SETTINGS_ID = "open-with";
const REFRESH_MS = 10 * 60 * 1000;

const imageIcons = new Map<string, ComponentType<PluginButtonIconProps>>();

/** One component per image, so menus keep a stable icon identity across refreshes. */
function imageIcon(uri: string): ComponentType<PluginButtonIconProps> {
  let icon = imageIcons.get(uri);
  if (!icon) {
    icon = ({ size }: PluginButtonIconProps) => <Image source={{ uri }} style={{ width: size, height: size }} />;
    imageIcons.set(uri, icon);
  }
  return icon;
}

/** What the header buttons do when pressed. Passed in, so tests build them without Paseo. */
export interface ButtonActions {
  open(workspaceId: string, app: App): void | Promise<void>;
  openSettings(): void;
}

/** The header buttons for one workspace: the press button on the left, the menu on the right. */
export interface WorkspaceButtons {
  primary: PluginButton<PluginText>;
  menu: PluginButton<PluginText>;
}

/** The apps that can start now, in the order the settings give. */
function availableApps(apps: readonly App[]): App[] {
  return apps.filter((app) => app.enabled && app.command);
}

/** Pressing the icon starts the first available app. Hidden while there is none. */
function primaryButton(workspaceId: string, apps: readonly App[], actions: ButtonActions): PluginButton<PluginText> {
  const topApp = availableApps(apps)[0];
  if (!topApp) {
    return {
      title: messages.message("button"),
      icon: "SquareArrowOutUpRight",
      visible: false,
      behavior: { kind: "action", onPress() {} },
    };
  }
  return {
    title: messages.message("openInApp", { name: topApp.name }),
    icon: topApp.image ? imageIcon(topApp.image) : topApp.icon,
    visible: true,
    behavior: { kind: "action", onPress: () => actions.open(workspaceId, topApp) },
  };
}

function menuButton(workspaceId: string, apps: readonly App[], actions: ButtonActions): PluginButton<PluginText> {
  const items: PluginButtonMenuEntry<PluginText>[] = availableApps(apps).map((app) => ({
    kind: "item",
    id: app.id,
    title: app.name,
    icon: app.image ? imageIcon(app.image) : app.icon,
    behavior: { kind: "action", onPress: () => actions.open(workspaceId, app) },
  }));
  if (items.length === 0) {
    items.push({ kind: "item", id: "none", title: messages.message("noApps"), disabled: true, behavior: { kind: "action", onPress() {} } });
  }
  items.push(
    { kind: "separator", id: "settings-separator" },
    {
      kind: "item",
      id: "settings",
      title: messages.message("edit"),
      icon: "Settings2",
      behavior: { kind: "action", onPress: () => actions.openSettings() },
    },
  );
  return { title: messages.message("button"), icon: "SquareArrowOutUpRight", behavior: { kind: "menu", items } };
}

/** Both header buttons for a workspace, built together so a refresh can never update one alone. */
export function buildWorkspaceButtons(workspaceId: string, apps: readonly App[], actions: ButtonActions): WorkspaceButtons {
  return { primary: primaryButton(workspaceId, apps, actions), menu: menuButton(workspaceId, apps, actions) };
}

export interface OpenWithMenu {
  /** The apps from the last read. */
  apps(): readonly App[];
  /** Reads the app list again and rebuilds every menu. */
  refresh(): Promise<void>;
  dispose(): void;
}

export function installMenu(client: PluginClientContext): OpenWithMenu {
  const buttons = new Map<string, { primary: PluginButtonRegistration<PluginText>; menu: PluginButtonRegistration<PluginText> }>();
  let apps: App[] = [];
  let disposed = false;

  const actions: ButtonActions = {
    async open(workspaceId, app) {
      const result = await client.rpc(launchRpc, { workspaceId, appId: app.id });
      if (result.ok) return;
      const text =
        result.reason === "not-installed"
          ? client.i18n.t(messages, "notInstalled", { name: app.name })
          : result.reason === "no-folder"
            ? client.i18n.t(messages, "noFolder")
            : client.i18n.t(messages, "failed", { name: app.name });
      // Paseo shows a rejected press as an error.
      throw new Error(result.message ? `${text}: ${result.message}` : text);
    },
    openSettings() {
      client.openSettings(SETTINGS_ID);
    },
  };

  const addButton = (workspaceId: string) => {
    if (disposed || buttons.has(workspaceId)) return;
    const build = buildWorkspaceButtons(workspaceId, apps, actions);
    // Paseo draws header buttons in registration order: the press button is registered first, so it is leftmost.
    const primary = client.addHeaderButton({ id: "open-with-primary", workspaceId, button: build.primary });
    const menu = client.addHeaderButton({ id: "open-with", workspaceId, button: build.menu });
    buttons.set(workspaceId, { primary, menu });
  };

  const removeButton = (workspaceId: string) => {
    const button = buttons.get(workspaceId);
    button?.primary.remove();
    button?.menu.remove();
    buttons.delete(workspaceId);
  };

  const refresh = async () => {
    try {
      apps = (await warnIfSlow("apps RPC", client.rpc(appsRpc, {}))).apps;
    } catch (error) {
      console.error("[open-with] cannot read apps", error);
      return;
    }
    if (disposed) return;
    for (const [workspaceId, button] of buttons) {
      const build = buildWorkspaceButtons(workspaceId, apps, actions);
      button.primary.update(build.primary);
      button.menu.update(build.menu);
    }
  };

  const unsubscribe = client.paseo.workspaces.subscribe((update) => {
    if (update.kind === "upsert") addButton(update.workspace.id);
    else removeButton(update.id);
  });

  // The buttons do not wait for the app list. A slow apps RPC only delays the menu items.
  void refresh();

  // A subscribing workspaces.list can wait forever for a connection that the host never
  // reports, and then no button appears and nothing is logged (#3). Give each page a deadline.
  // A page that answers after its deadline still adds its buttons; addButton ignores repeats.
  // Only one subscribing call may be pending, so retries do not pile up subscriptions.
  // While it waits, retries list without `subscribe`, up to every 30 s. So the buttons appear,
  // and a workspace created later gets its button at the next list.
  let subscribing: Promise<unknown> | null = null;
  let subscribed = false;
  const listPage = (cursor: string | undefined) => {
    const subscribe = cursor === undefined && !subscribed && subscribing === null;
    const call = Promise.resolve().then(() =>
      client.paseo.workspaces.list({
        page: { limit: 200, cursor },
        // `subscribe` on the first page is what makes the handler above receive updates.
        ...(subscribe ? { subscribe: {} } : {}),
      }),
    );
    call.then((page) => page.entries.forEach((workspace) => addButton(workspace.id)), () => {});
    if (subscribe) {
      subscribing = call;
      call.then(
        () => {
          subscribed = true;
        },
        () => {},
      ).finally(() => {
        subscribing = null;
      });
    }
    return withDeadline("workspaces.list", call);
  };
  let listed = false;
  const listing = retryUntilDone(
    "workspaces.list",
    async () => {
      let cursor: string | undefined;
      do {
        const page = await listPage(cursor);
        cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
      } while (cursor && !disposed);
      // Keep listing until the subscription answers. Each list also adds the new workspaces.
      if (!subscribed) throw new Error("The workspace subscription has not answered yet");
      listed = true;
      console.info(`[open-with] Open With button on ${buttons.size} workspaces`);
    },
    {
      stopped: () => disposed || listed,
      impact:
        "Until it answers, some workspaces can have no Open With button. Paseo loads one copy for each connected host; for a host that is offline, this is expected.",
    },
  );

  // Picks up apps installed or removed while Paseo stays open.
  const timer = setInterval(() => void refresh(), REFRESH_MS);

  return {
    apps: () => apps,
    refresh,
    dispose() {
      disposed = true;
      listing.cancel();
      clearInterval(timer);
      unsubscribe();
      buttons.forEach((button) => {
        button.primary.remove();
        button.menu.remove();
      });
      buttons.clear();
    },
  };
}

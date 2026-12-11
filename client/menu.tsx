import type { ComponentType } from "react";
import { Image } from "react-native";
import { openExternalUrl } from "@getpaseo/plugin/client";
import type {
  PluginButtonBehavior,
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

export interface OpenWithMenu {
  /** The apps from the last read. */
  apps(): readonly App[];
  /** Reads the app list again and rebuilds every menu. */
  refresh(): Promise<void>;
  dispose(): void;
}

export function installMenu(client: PluginClientContext): OpenWithMenu {
  const buttons = new Map<string, PluginButtonRegistration<PluginText>>();
  let apps: App[] = [];
  let disposed = false;

  const open = async (workspaceId: string, app: App) => {
    const result = await client.rpc(launchRpc, { workspaceId, appId: app.id });
    if (result.ok) {
      if (!result.url) return;
      try {
        await openExternalUrl(result.url);
        return;
      } catch (error) {
        const text = client.i18n.t(messages, "failed", { name: app.name });
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(message ? `${text}: ${message}` : text);
      }
    }
    const text =
      result.reason === "not-installed"
        ? client.i18n.t(messages, "notInstalled", { name: app.name })
        : result.reason === "no-folder"
          ? client.i18n.t(messages, "noFolder")
          : client.i18n.t(messages, "failed", { name: app.name });
    // Paseo shows a rejected press as an error.
    throw new Error(result.message ? `${text}: ${result.message}` : text);
  };

  // Titles are messages, not strings, so Paseo translates them again when the language changes.
  const behavior = (workspaceId: string): PluginButtonBehavior<PluginText> => {
    const items: PluginButtonMenuEntry<PluginText>[] = apps
      .filter((app) => app.enabled && app.command)
      .map((app) => ({
        kind: "item",
        id: app.id,
        title: app.name,
        icon: app.image ? imageIcon(app.image) : app.icon,
        behavior: { kind: "action", onPress: () => open(workspaceId, app) },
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
        behavior: { kind: "action", onPress: () => client.openSettings(SETTINGS_ID) },
      },
    );
    return { kind: "menu", items };
  };

  const addButton = (workspaceId: string) => {
    if (disposed || buttons.has(workspaceId)) return;
    buttons.set(
      workspaceId,
      client.addHeaderButton({
        id: "open-with",
        workspaceId,
        button: { title: messages.message("button"), icon: "SquareArrowOutUpRight", behavior: behavior(workspaceId) },
      }),
    );
  };

  const removeButton = (workspaceId: string) => {
    buttons.get(workspaceId)?.remove();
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
    for (const [workspaceId, button] of buttons) button.update({ behavior: behavior(workspaceId) });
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
      buttons.forEach((button) => button.remove());
      buttons.clear();
    },
  };
}

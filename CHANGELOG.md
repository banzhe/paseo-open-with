# Changelog

## Unreleased

- Add **VS Code (SSH)**. Set **SSH Host** in the plugin settings, as the Host
  name from your `~/.ssh/config`, for example `my-server` or `dev@my-server`.
  The item then opens the workspace, or the file link, in the VS Code on your own
  computer, through Remote-SSH. It does not run `code` on the daemon machine, so
  a remote daemon needs no editor installed.

## 0.2.5

This release makes the plugin more robust and easier to diagnose for
[#3](https://github.com/stv1024/paseo-open-with/issues/3) (no Open With button
and no file link menu on Paseo 0.18.0 for macOS). It does not fix a known root
cause: we could not reproduce the problem. On Paseo 0.18.1 for macOS and
Windows, both host calls answer at once.

- A host call that does not answer no longer turns off the Open With button or
  the file link menu without a message. `hosts.list`
  and `workspaces.list` now have a 15 s deadline. After a failure or a timeout,
  the plugin writes one `[open-with] … failed` warning to the console and tries
  again (1 s to 30 s apart) until the call answers, then writes one
  `succeeded after N tries` line. A right-click on a file link that this copy
  of the plugin cannot answer yet also writes one warning.
- Each copy of the plugin writes one info line when it is ready
  (`File link menu ready for host …`, `Open With button on N workspaces`). On
  macOS the app writes the console to `~/Library/Logs/Paseo/main.log`, so this
  file shows which call is stuck. A copy for an offline host warns and retries;
  that is expected.
- The header buttons no longer wait for the app list. A slow apps RPC now
  writes a warning after 15 s.

## 0.2.4

- Fix the file link menu that showed "Workspace folder not found" about one
  second after a right-click, with Show in Folder and Open turned gray. Paseo
  loads the plugin once for each connected host. A remote host often loads it
  before its relay connects, so its first `hosts.list` call failed, and that
  copy then answered right-clicks on every host. Its menu covered the menu of
  the right host and looked for the file on the wrong computer. Now the copy
  tries again until the host answers, and until then it lets the other copies
  answer. Update the plugin on every host, because each host sends its own copy.

## 0.2.3

- Start `.cmd` and `.bat` apps on Windows (for example GitHub Desktop) through
  `cmd.exe /d /s /c` with one quoted command line, instead of
  `spawn(..., { shell: true })`. Node.js no longer prints the DEP0190
  warning in the plugin log. Paths with spaces, `&`, and parentheses still
  reach the app as one argument.
- The header button, its menu items, and the settings tab follow a change of
  the app language at once. Before, they kept the language that was active when
  the plugin loaded.
- Update the Paseo SDK used for type checks to 0.16.1. The plugin still runs on
  Paseo 0.13.2 and later.

## 0.2.2

- Fix the missing Open With button on workspaces created after the plugin loads
  (for example a new worktree workspace). The first workspace list call now
  subscribes, so the update handler receives new and removed workspaces
  ([#2](https://github.com/stv1024/paseo-open-with/issues/2)).

## 0.2.1

- Fix the Terminal app on Linux with Konsole. Konsole now gets `--workdir`, and
  gnome-terminal keeps `--working-directory`. `x-terminal-emulator` gets no
  option and starts in the folder. Before, Konsole exited at once and nothing
  opened ([#1](https://github.com/stv1024/paseo-open-with/issues/1)).

## 0.2.0

- Includes the File Links plugin. Right-click a local file link or image in an
  agent reply to show it in its folder, open it, copy its path, or copy the image.
  Remove File Links (`paseo plugin remove file-links`), or file links get two menus.
- New **Open With ›** submenu on file links. It uses the same app list as the
  header menu. Fork and GitHub Desktop get the git repository that holds the
  file, and the terminal gets its folder.
- **Show in Folder** on a folder link now selects the folder in its parent
  folder, the same as on a file link.
- On Linux, **Show in Folder** selects the file through the
  `org.freedesktop.FileManager1` D-Bus interface, and opens the folder when no
  file manager answers.
- New promo image and file link screenshots on the plugin page.

## 0.1.1

- Add screenshots of the menu and the settings to the plugin page.

## 0.1.0

- A button in the workspace header opens the workspace folder in another app.
- Built-in apps: Fork, GitHub Desktop, VS Code, Cursor, a terminal, and the file
  manager. The menu shows only the apps it finds, with their own icons on Windows.
- **Edit apps…** adds any program with its arguments, changes the path of a
  built-in app, turns apps off, and changes their order. Settings belong to each
  daemon.
- English and Simplified Chinese.

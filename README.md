# Screen Time

An [Omarchy](https://omarchy.org) shell plugin that counts the time you spend
at the screen each day, shows it on the bar, breaks it down by app, and
reminds you every half hour how much of your daily goal is left. It locks
itself in, so that switching it off takes an administrator command.

> **Status:** its author has not run it on an Omarchy desktop. It has been run
> offline against a miniature of the Omarchy host, and two defects reported
> from a real system are fixed in the current code (the card sat on
> "Starting…" although the tracker was counting, and its "Time by app" button
> did nothing). See [What has and has not been checked](#what-has-and-has-not-been-checked).

## What it does

- **Bar widget** — a timer glyph and today's total (`1h 23m`). It dims while
  the counter is paused.
- **Card** — click the widget for today's total against the goal, a stepper
  that sets the goal in 15-minute steps (15 min to 12 h, 2 h to start), a
  button that opens the per-app breakdown, and whether the lock is in place.
  It reads the tracker through the shell the bar hands it; where the bar gives
  no tracker, it reads the ledger file and leaves its requests for the tracker
  in a file, so the card works either way.
- **Per-app breakdown** — a window with each app's share of the day and the
  last 90 days to page through.
- **Reminders** — a notification every half hour of counted time
  ("You have 1h 30m left of your 2h goal."), and one when the goal is reached.
  The goal is a reminder, not a limit: nothing is blocked.
- **Counting** — time counts while the session is unlocked and you are using
  the machine. It pauses after a minute without input, unless something is
  playing, and it never counts a suspended or stalled machine.
- **First run** — a dialog asks whether the widget belongs on the left, in the
  center or on the right, then the lock is installed.

The plugin records only durations per application (the window class of the
focused window). It stores them on this machine and sends nothing anywhere.

## Install

```bash
omarchy plugin add https://github.com/Arvex-GH/Omarchy-ScreenTimePlugin.git
omarchy plugin enable arvex.screentime
```

Plugins land disabled, so nothing runs until you enable it. Read the code
first; it runs unsandboxed inside `omarchy-shell`, and on first run it asks
for an administrator password to install the lock.

By hand: clone this repository into
`~/.config/omarchy/plugins/arvex.screentime/`, run
`omarchy-shell shell rescanPlugins`, then `omarchy plugin enable arvex.screentime`.

## The lock

On first run the plugin copies its helper to `/usr/local/bin/` (root-owned,
so nothing under your home is ever executed as root) and runs it as root with
`sudo -n`, falling back to a `pkexec` prompt. The helper:

- keeps a root-owned copy of the plugin in `/var/lib/omarchy-screentime/plugin`;
- marks the installed plugin folder immutable (`chattr +i`), so its files
  cannot be edited, replaced or deleted;
- installs `omarchy-screentime-guard.timer`, which runs the helper's `guard`
  every minute.

Each minute the guard puts back what was changed:

| Change | What the guard does |
|---|---|
| Plugin files edited, deleted or replaced | Restores the folder from the root-owned copy |
| Plugin disabled, or taken off the bar | Re-enables it in `~/.config/omarchy/shell.json`, in the section chosen at first run |
| Ledger erased, or a recorded time lowered | Restores it from the root-owned copy in `/var/lib/omarchy-screentime/ledger.json` |
| Helper or systemd units changed | Reinstalls them and re-enables the timer |
| Shell killed | Relaunches it after two passes in a row, unless the session is locked |

Files you add to the plugin folder (a new translation, a checkout's `.cache`)
are left alone; only files that belong to the plugin are restored.

The lock stops the ordinary ways of switching the plugin off. It does not
stop root, and it is not a security boundary: a user who can run `sudo` can
remove it.

### Taking the lock off

```bash
sudo /usr/local/bin/omarchy-screentime-lock uninstall
omarchy plugin remove arvex.screentime     # if you want the plugin gone too
```

`uninstall` removes the timer, the units, the helper and
`/var/lib/omarchy-screentime`, and makes the plugin folder writable again.
The plugin and its ledger stay where they are; `omarchy plugin disable` or
`remove` is then yours to run. The plugin does not re-lock itself after an
uninstall: to lock it again, use the **Lock** button in its card.

To update the plugin, take the lock off first (`omarchy plugin update` pulls
into the plugin folder), then lock it again from the card.

`omarchy-screentime-lock status` prints `locked` or `unlocked`.

## Files

| Path | What it is |
|---|---|
| `manifest.json` | Plugin manifest: a `service`, a `bar-widget` and an `overlay` |
| `Service.qml` | The tracker: counting, the ledger, reminders, first run, the lock |
| `BarWidget.qml` | The bar widget and its card |
| `Window.qml` | The per-app breakdown and the first-run dialog |
| `Model.js` | Ledger shape, day arithmetic and formatting, shared by all three |
| `i18n/en.json` | English strings; add a file per language code to translate |
| `lock/omarchy-screentime-lock` | The root helper: `install`, `uninstall`, `guard`, `status` |
| `lock/omarchy-screentime-guard.{service,timer}` | The systemd units the helper installs |
| `tests/` | Node tests for the model, the QML wiring and the helper |

Data lives in `~/.local/state/omarchy/screentime/`: `ledger.json` holds the
ledger, and `request.json` the last request the card left for the tracker.

## Tests

```bash
node tests/model.test.js   # Model.js
node tests/qml.test.js     # manifest, translations, glyphs, helper wiring
node tests/lock.test.js    # the helper's logic against fixtures (needs bash and jq)
```

## What has and has not been checked

Checked in the environment this was written in:

- `omarchy plugin validate` accepts the plugin (run on a copy without `.git`
  and `.cache`).
- All three QML files parse.
- Every name the QML uses was read from the Omarchy shell and Quickshell
  sources of the version this targets: `qs.Ui` components, `qs.Commons`
  singletons, `FileView`, `Process`, `IdleMonitor`, `Mpris`, `ToplevelManager`,
  `DesktopEntries`, `WlrLayershell`.
- The model tests and the helper tests pass.
- The three QML files load and run under Qt 6.12 against stand-ins for
  Quickshell and the Omarchy host: the tracker counts, pauses for idle and for
  a locked session, and writes its ledger; the card follows it; the breakdown
  and the first-run dialog open; and the card keeps working when the bar's
  shell has no tracker to give it. That harness is not part of this repository.

Not checked, because that environment has no Omarchy desktop: the plugin has
never been loaded by `omarchy-shell`, so its behaviour on a real desktop, its
layout and its motion are untested by its author. Before relying on it:

```bash
omarchy plugin validate ~/.config/omarchy/plugins/arvex.screentime
omarchy agent look plugin ~/.config/omarchy/plugins/arvex.screentime
```

Then enable it and watch the shell's log for QML warnings.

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
- **`screentime-set`** — a terminal command that sets today's total to a number
  of minutes and makes up the per-app times that go with it. See
  [Set today's time from a terminal](#set-todays-time-from-a-terminal).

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
  every minute;
- puts `screentime-set` on your `PATH`, as `~/.local/bin/screentime-set`, a
  link to the plugin's command. A file of that name that is already there is
  left alone.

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

`uninstall` removes the timer, the units, the helper, the `screentime-set`
link (if it is still the lock's) and `/var/lib/omarchy-screentime`, and makes
the plugin folder writable again. The plugin and its ledger stay where they
are; `omarchy plugin disable` or `remove` is then yours to run. The plugin
does not re-lock itself after an uninstall: to lock it again, use the **Lock**
button in its card.

To update the plugin, take the lock off first (`omarchy plugin update` pulls
into the plugin folder), then lock it again from the card.

`omarchy-screentime-lock status` prints `locked` or `unlocked`.

## Set today's time from a terminal

```bash
screentime-set 135     # today becomes 2h 15m
screentime-set 0       # today is emptied
```

`screentime-set <minutes>` replaces today's record in the ledger: the total
becomes `<minutes>`, and the per-app times are made up to add up to it. The
tracker keeps counting from the new total. The per-app times are invented,
not measured. The apps keep their ranking: the ones you really used most stay
the ones used most, with their shares moved up or down by up to 30%, and the
times are in whole seconds, so they do not all end on a minute. Before the
first app of the day, the last day that had any sets the ranking; with no
history at all, the apps installed on this machine are used, well-known ones
first.

The command is `bin/screentime-set` in the plugin folder. Installing the lock
puts it on your `PATH` as `~/.local/bin/screentime-set`, a link to that file;
Omarchy's shell setup appends `~/.local/bin` to `PATH`. Without the lock, run
it by its path or add the plugin's `bin` folder to your `PATH`. It takes one
argument, a number of minutes from 0 to 1440 (a fraction is allowed), and
refuses anything else. Run it as yourself, not with `sudo`.

It tells the tracker through `request.json`, so a running shell and its card
follow within a second. If no shell is running it writes `ledger.json` itself
and says so, keeping the previous ledger as `ledger.json.bak`. If a shell is
running but does not take the request, nothing is written and the request is
left for a tracker that can take it.

With the lock in place, the root-owned copy of the ledger has to change too,
or the guard would put the old times back within a minute. The command then
asks for a password and runs `omarchy-screentime-lock set-day` first; if
that is refused, nothing is set. A helper installed before `set-day` existed
is reported as too old: take the lock off, update the plugin, lock it again.

## Files

| Path | What it is |
|---|---|
| `manifest.json` | Plugin manifest: a `service`, a `bar-widget` and an `overlay` |
| `Service.qml` | The tracker: counting, the ledger, reminders, first run, the lock |
| `BarWidget.qml` | The bar widget and its card |
| `Window.qml` | The per-app breakdown and the first-run dialog |
| `Model.js` | Ledger shape, day arithmetic and formatting, shared by all three |
| `i18n/en.json` | English strings; add a file per language code to translate |
| `bin/screentime-set` | The terminal command that sets today's time |
| `lock/omarchy-screentime-lock` | The root helper: `install`, `uninstall`, `guard`, `set-day`, `status` |
| `lock/omarchy-screentime-guard.{service,timer}` | The systemd units the helper installs |
| `tests/` | Node tests for the model, the QML wiring, the helper and the command |

Data lives in `~/.local/state/omarchy/screentime/`: `ledger.json` holds the
ledger, and `request.json` the last request the card or `screentime-set` left
for the tracker. A request is `{seq, goalSeconds}`, `{seq, installLock: true}`
or `{seq, setToday: <day record>}`; the tracker applies it once, when its
`seq` is higher than the last one it applied.

`omarchy-screentime-lock set-day <day> <record>` (root only) replaces one day
in the root-owned copy of the ledger and prints `ok`. It accepts a record of
exactly the four keys a day has (`total`, `apps`, `notified`,
`goalAnnounced`), with whole seconds that add up to the total and a total of
at most a day, and refuses anything else. The other days are left alone.

## Tests

```bash
node tests/model.test.js   # Model.js
node tests/qml.test.js     # manifest, translations, glyphs, helper wiring
node tests/lock.test.js    # the helper's logic against fixtures (needs bash and jq)
node tests/set.test.js     # the screentime-set command and the tracker function it calls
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
- The model tests, the helper tests and the `screentime-set` tests pass.
- `screentime-set` was run against test ledgers in throwaway home directories:
  with no tracker, with a stand-in tracker that takes the request, and with
  one that does not. Over 1,350 made-up days the per-app times always added
  up to the total, were whole positive seconds, and never broke the ranking.
- The three QML files load and run under Qt 6.12 against stand-ins for
  Quickshell and the Omarchy host: the tracker counts, pauses for idle and for
  a locked session, and writes its ledger; the card follows it; the breakdown
  and the first-run dialog open; and the card keeps working when the bar's
  shell has no tracker to give it. That harness is not part of this repository.

Not checked, because that environment has no Omarchy desktop: the plugin has
never been loaded by `omarchy-shell`, so its behaviour on a real desktop, its
layout and its motion are untested by its author. `screentime-set` and the
helper's `set-day` have likewise never run against a real shell or a real
root-owned ledger. Before relying on it:

```bash
omarchy plugin validate ~/.config/omarchy/plugins/arvex.screentime
omarchy agent look plugin ~/.config/omarchy/plugins/arvex.screentime
```

Then enable it and watch the shell's log for QML warnings.

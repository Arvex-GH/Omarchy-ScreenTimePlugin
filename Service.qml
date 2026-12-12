import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Services.Mpris
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons
import "Model.js" as Model

// Headless tracker. It owns the ledger, decides when time counts, sends the
// half-hour reminders and locks the plugin in. The bar widget and the window
// only read from it.
Item {
  id: root

  // ---- injected by the host -------------------------------------------------
  property var shell: null
  property var manifest: null
  property string omarchyPath: ""

  // ---- paths ----------------------------------------------------------------
  readonly property string pluginId: Model.PLUGIN_ID
  readonly property string home: Quickshell.env("HOME")
  readonly property string user: Quickshell.env("USER")
  readonly property string dataDir: home + "/.local/state/omarchy/screentime"
  readonly property string ledgerPath: dataDir + "/ledger.json"
  // What a bar widget that was not handed a reference to this tracker leaves
  // behind when the user changes the goal or asks for the lock.
  readonly property string requestPath: dataDir + "/request.json"
  // The root guard's copy of the ledger, which the user cannot edit.
  readonly property string mirrorPath: "/var/lib/omarchy-screentime/ledger.json"
  readonly property string pluginDir: manifest && manifest.__sourceDir ? String(manifest.__sourceDir) : ""
  readonly property string omarchyBin: omarchyPath !== "" ? omarchyPath + "/bin/" : ""
  readonly property string helperPath: "/usr/local/bin/omarchy-screentime-lock"

  // ---- what the widget and the window read ----------------------------------
  property var ledger: Model.emptyLedger()
  property string dayKey: Model.dayKey(new Date())
  property int revision: 0            // bumps whenever a number the UI shows changes
  property bool loaded: false
  property bool ready: false          // the data directory exists
  property string lockState: "checking"   // checking | installing | locked | unlocked
  property bool mediaPlaying: false

  readonly property bool inputIdle: idleMonitor.isIdle
  // A locked session has no input, so the idle monitor would notice it a
  // minute late, and never at all while something keeps the screen awake.
  // The shell a plugin service is handed does not carry the shell's lock
  // state, so it is asked for directly: Hyprland reports no lock state of its
  // own, and Omarchy's script reads it from the monitors.
  property bool sessionLocked: false
  property bool lockProbeBroken: false
  property bool lockProbeSeen: false
  property double lastLockProbeMs: 0
  readonly property int lockProbeEveryMs: 15000
  readonly property int lockProbeFirstMs: 5000
  readonly property bool locked: sessionLocked || (shell ? shell.sessionLocked === true : false)

  // Locked or asleep always pauses. No input for a minute pauses, unless
  // something is playing.
  readonly property bool counting: loaded && ready && !locked && (!inputIdle || mediaPlaying)
  readonly property string stateKey: !loaded || !ready ? "starting"
    : locked ? "locked"
    : (inputIdle && !mediaPlaying) ? "idle"
    : inputIdle ? "media"
    : "counting"

  readonly property real todaySeconds: {
    var _ = root.revision
    var day = root.ledger.days[root.dayKey]
    return day ? day.total : 0
  }
  readonly property int goalSeconds: {
    var _ = root.revision
    return root.ledger.goalSeconds
  }
  readonly property string placement: {
    var _ = root.revision
    return root.ledger.placement
  }
  readonly property bool setupDone: {
    var _ = root.revision
    return root.ledger.setupDone
  }

  // ---- internals ------------------------------------------------------------
  readonly property int maxGapMs: 5000        // a tick this late is a suspend, not screen time
  readonly property int flushEveryMs: 10000

  property bool dirty: false
  property bool wasCounting: false
  property double lastTickMs: 0
  property double lastFlushMs: 0
  property int lastMinute: -1
  property var appNames: ({})
  property string pendingSection: "right"
  property string privilegedStep: ""
  property var privilegedArgv: []
  property bool privilegedUsePkexec: false
  property bool privilegedActive: false

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  function fmt(value) { return Commons.I18n.formatNumber(value) }

  // ---- ledger ---------------------------------------------------------------

  function loadLedger() {
    var parsed = null
    try { parsed = JSON.parse(ledgerFile.text() || "null") } catch (e) { parsed = null }
    var floor = null
    try { floor = JSON.parse(mirrorFile.text() || "null") } catch (e) { floor = null }
    ledger = Model.normalizeLedger(parsed)
    var floored = Model.applyFloor(ledger, floor)
    Model.pruneDays(ledger, Model.KEEP_DAYS)
    // A missing or unreadable file is replaced by a clean one on the first write.
    dirty = parsed === null || floored
    loaded = true
    revision++
  }

  function flush() {
    if (!dirty || !ready) return
    dirty = false
    lastFlushMs = Date.now()
    ledgerFile.setText(JSON.stringify(ledger))
  }

  // ---- counting -------------------------------------------------------------

  function anyPlayerPlaying() {
    var players = Mpris.players ? Mpris.players.values : []
    for (var i = 0; i < players.length; i++) {
      if (players[i] && players[i].isPlaying === true) return true
    }
    return false
  }

  function currentAppId() {
    var toplevel = ToplevelManager.activeToplevel
    if (!toplevel) return ""
    return String(toplevel.appId || "")
  }

  function tick() {
    var now = Date.now()
    var gap = now - lastTickMs
    lastTickMs = now
    mediaPlaying = anyPlayerPlaying()
    pollRequest()

    // A lock is rare and short-lived, so it is polled rather than watched. The
    // first probe waits for the lock to be installed, so that the status does
    // not flip to "unlocked" before the tracker has ever looked.
    if (!lockProbeBroken && !lockProbe.running
        && now - lastLockProbeMs >= (lockProbeSeen ? lockProbeEveryMs : lockProbeFirstMs)) {
      lastLockProbeMs = now
      lockProbeSeen = true
      lockProbe.running = true
    }

    var today = Model.dayKey(new Date(now))
    if (today !== dayKey) {
      dayKey = today
      lastMinute = -1
      Model.pruneDays(ledger, Model.KEEP_DAYS)
      dirty = true
      revision++
    }

    var nowCounting = counting
    if (wasCounting && !nowCounting) flush()   // the moment it pauses is worth keeping
    wasCounting = nowCounting

    // A tick that arrives late is a suspend, a hibernate or a stalled shell.
    // None of it was time at the screen, so none of it counts.
    if (gap > maxGapMs || gap <= 0) return
    if (!nowCounting) return

    var record = Model.dayRecord(ledger, today)
    var seconds = gap / 1000
    var appId = currentAppId()
    record.total += seconds
    record.apps[appId] = (record.apps[appId] || 0) + seconds
    dirty = true

    remind(record)

    var minute = Math.floor(record.total / 60)
    if (minute !== lastMinute) {
      lastMinute = minute
      revision++
    }
    if (now - lastFlushMs >= flushEveryMs) flush()
  }

  // ---- reminders ------------------------------------------------------------

  function remind(record) {
    var goal = ledger.goalSeconds
    if (!record.goalAnnounced && record.total >= goal) {
      // The goal is a reminder, not a limit: say it once, then keep quiet.
      record.goalAnnounced = true
      notify(strings.t("notify.title"),
        strings.t("notify.reached").arg(Model.formatDuration(goal, fmt)))
      return
    }
    var marks = Math.floor(record.total / Model.NOTIFY_EVERY_SECONDS)
    if (marks <= record.notified) return
    record.notified = marks
    if (record.total >= goal) return
    var left = Model.formatDuration(Math.ceil(goal - record.total), fmt)
    notify(strings.t("notify.title"),
      strings.t("notify.remaining").arg(left).arg(Model.formatDuration(goal, fmt)))
  }

  function notify(title, body) {
    var argv = ["--app-name", "Screen Time", "-u", "normal", "-t", "8000", title, body]
    Quickshell.execDetached([omarchyBin + "omarchy-notification-send"].concat(argv))
  }

  // ---- app names ------------------------------------------------------------

  function appName(appId) {
    var id = String(appId || "")
    if (id === "") return strings.t("apps.desktop")
    if (Object.prototype.hasOwnProperty.call(appNames, id)) return appNames[id]
    var name = Model.prettyAppName(id)
    try {
      var entry = DesktopEntries.heuristicLookup(id)
      if (entry && entry.name) name = String(entry.name)
    } catch (e) { /* no desktop entry index: the class name stands */ }
    appNames[id] = name
    return name
  }

  function secondsFor(key) {
    var day = ledger.days[key]
    return day ? day.total : 0
  }

  function rowsFor(key) {
    return Model.appRows(ledger.days[key], appName)
  }

  // ---- goal, placement, window ----------------------------------------------

  function setGoal(seconds) {
    var next = Model.clampGoal(seconds)
    if (next === ledger.goalSeconds) return
    ledger.goalSeconds = next
    // A goal raised above today's count is a goal that can still be reached,
    // so it gets its own announcement when it is.
    var today = ledger.days[dayKey]
    if (today && today.total < next) today.goalAnnounced = false
    dirty = true
    revision++
    flush()
  }

  function nudgeGoal(steps) {
    setGoal(ledger.goalSeconds + steps * Model.GOAL_STEP_SECONDS)
  }

  // A bar widget usually reaches this tracker through the shell the bar hands
  // it. A bar that is not the built-in one gets a service-less facade, and the
  // widget then leaves its requests in a file instead. Each request carries a
  // sequence number that is remembered in the ledger, so one is applied once
  // and a file left behind by a crash is not applied again after a restart.
  function pollRequest() {
    var text = ""
    try {
      requestFile.reload()
      text = requestFile.text() || ""
    } catch (e) { return }
    if (text === "") return
    var request = null
    try { request = JSON.parse(text) } catch (e) { return }
    if (!request || typeof request !== "object" || Array.isArray(request)) return
    var seq = Number(request.seq)
    if (!isFinite(seq) || seq <= ledger.requestSeq) return
    ledger.requestSeq = seq
    dirty = true
    if (request.goalSeconds !== undefined && request.goalSeconds !== null)
      setGoal(Number(request.goalSeconds))
    if (request.installLock === true) installLock()
    if (request.setToday !== undefined) applySetToday(request.setToday)
    flush()
  }

  // The `screentime-set` command replaces today's record: a new total and
  // the apps it is made of. The request file is the user's to write, so
  // nothing in it is trusted: the total has to be a number of seconds within
  // a day and the apps positive numbers. The reminders are set as if the day
  // had reached the new total on its own, so the jump does not set off a
  // burst of notifications.
  function applySetToday(spec) {
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) return false
    var total = Number(spec.total)
    if (!isFinite(total) || total < 0) return false
    total = Math.min(Math.round(total), 86400)
    var apps = {}
    var sum = 0
    if (spec.apps && typeof spec.apps === "object" && !Array.isArray(spec.apps)) {
      for (var id in spec.apps) {
        var seconds = Number(spec.apps[id])
        if (!isFinite(seconds) || seconds <= 0) continue
        seconds = Math.round(seconds)
        apps[String(id)] = seconds
        sum += seconds
      }
    }
    // The day the request was written for is the day it lands in.
    var key = Model.dayKey(new Date())
    var record = Model.dayRecord(ledger, key)
    record.total = Math.max(total, sum)
    record.apps = apps
    record.notified = Math.max(Math.floor(record.total / Model.NOTIFY_EVERY_SECONDS),
      record.notified, Math.floor(Number(spec.notified) || 0))
    if (record.total >= ledger.goalSeconds) record.goalAnnounced = true
    dirty = true
    revision++
    return true
  }

  function shellCall(method, payload) {
    return [omarchyBin + "omarchy-shell", "shell", method, pluginId, JSON.stringify(payload)]
  }

  // First-run choice: left, center or right. Recorded in the ledger, which is
  // also what the root guard reads to put the widget back when it is gone.
  function choosePlacement(choice) {
    if (!Object.prototype.hasOwnProperty.call(Model.SECTIONS, choice)) return
    ledger.placement = choice
    ledger.setupDone = true
    dirty = true
    revision++
    flush()
    pendingSection = Model.SECTIONS[choice]
    placePutProc.running = true
    finishSetup()
  }

  // The dialog was dismissed without a choice: keep the widget where it is.
  function keepPlacement() {
    if (ledger.setupDone) return
    ledger.setupDone = true
    dirty = true
    revision++
    flush()
    finishSetup()
  }

  // A lock that was not approved while the dialog was up gets one more ask
  // now that the user has just confirmed they want the plugin.
  function finishSetup() {
    if (lockState === "unlocked") installLock()
  }

  function summon(view) {
    if (!shell || typeof shell.summon !== "function") return false
    return shell.summon(pluginId, JSON.stringify({ view: view })) === true
  }

  // ---- lock -----------------------------------------------------------------

  function refreshLockState() {
    lockState = "checking"
    lockStateProc.running = true
  }

  function installLock() {
    if (lockState === "installing" || lockState === "locked" || pluginDir === "") return
    lockState = "installing"
    // The helper is copied to a root-owned path first and run from there, so
    // nothing under the user's home is ever executed as root.
    runPrivileged("copy", ["/usr/bin/install", "-D", "-o", "root", "-g", "root", "-m", "0755",
      pluginDir + "/lock/omarchy-screentime-lock", helperPath])
  }

  // Runs `argv` as root: without a prompt where sudo is passwordless, with a
  // polkit prompt otherwise.
  function runPrivileged(step, argv) {
    privilegedStep = step
    privilegedArgv = argv
    privilegedActive = true
    privilegedProc.command = (privilegedUsePkexec ? ["pkexec"] : ["sudo", "-n"]).concat(argv)
    privilegedProc.running = true
  }

  // ---- objects --------------------------------------------------------------

  IdleMonitor {
    id: idleMonitor
    enabled: true
    timeout: Model.IDLE_SECONDS
    // An app that keeps the screen awake (a video, a call, a game) is a reason
    // to keep counting even without input, the same way the shell reads it.
    respectInhibitors: true
  }

  FileView {
    id: ledgerFile
    path: root.ledgerPath
    blockLoading: true
    atomicWrites: true
    printErrors: false
    onSaveFailed: root.dirty = true
  }

  FileView {
    id: mirrorFile
    path: root.mirrorPath
    blockLoading: true
    printErrors: false
  }

  // Read on demand, in the tick: the file is small and nothing here is bound
  // to its contents.
  FileView {
    id: requestFile
    path: root.requestPath
    preload: false
    blockAllReads: true
    printErrors: false
  }

  // Asks again as soon as the idle state flips: that is when a lock has
  // most likely just been put on or taken off.
  onInputIdleChanged: lastLockProbeMs = 0

  Process {
    id: lockProbe
    property bool answered: false
    command: [root.omarchyBin + "omarchy-hyprland-session-locked"]
    // 0 locked, 1 unlocked, 2 undetermined. Only success means locked.
    onExited: function(code) {
      answered = true
      root.sessionLocked = code === 0
    }
    // A command that cannot start never reaches exited.
    onRunningChanged: if (!running && !answered) root.lockProbeBroken = true
  }

  Process {
    id: mkdirProc
    command: ["mkdir", "-p", root.dataDir]
    onExited: {
      root.ready = true
      root.lastTickMs = Date.now()
      root.flush()
    }
  }

  Process {
    id: lockStateProc
    command: ["bash", "-c",
      "systemctl is-enabled --quiet omarchy-screentime-guard.timer && systemctl is-active --quiet omarchy-screentime-guard.timer"]
    onExited: function(code) { root.lockState = code === 0 ? "locked" : "unlocked" }
    // A command that cannot start never reaches exited.
    onRunningChanged: if (!running && root.lockState === "checking") root.lockState = "unlocked"
  }

  Process {
    id: privilegedProc
    // Neither sudo nor pkexec on the machine: the command cannot start, and
    // a command that cannot start never reaches exited.
    onRunningChanged: {
      if (!running && root.privilegedActive) {
        root.privilegedActive = false
        root.refreshLockState()
      }
    }
    onExited: function(code) {
      root.privilegedActive = false
      if (code !== 0 && !root.privilegedUsePkexec) {
        // sudo wanted a password it has no terminal to ask for; polkit can.
        root.privilegedUsePkexec = true
        root.runPrivileged(root.privilegedStep, root.privilegedArgv)
        return
      }
      if (code !== 0) {
        root.refreshLockState()
        return
      }
      if (root.privilegedStep === "copy") {
        root.runPrivileged("setup", [root.helperPath, "install",
          root.pluginDir, root.user, root.home, root.omarchyPath])
        return
      }
      root.privilegedUsePkexec = false
      root.refreshLockState()
    }
  }

  // put places the widget when it is not on the bar at all; move then takes
  // it to the chosen section. Either alone would leave a case uncovered.
  Process {
    id: placePutProc
    command: root.shellCall("putBarWidget", { section: root.pendingSection })
    onExited: placeMoveProc.running = true
  }

  Process {
    id: placeMoveProc
    command: root.shellCall("moveBarWidget", { section: root.pendingSection })
  }

  Timer {
    id: tickTimer
    interval: 1000
    repeat: true
    running: root.ready
    onTriggered: root.tick()
  }

  Timer {
    id: setupTimer
    interval: 1500
    onTriggered: root.summon("setup")
  }

  Timer {
    id: lockInstallTimer
    interval: 2500
    onTriggered: root.installLock()
  }

  Component.onCompleted: {
    loadLedger()
    refreshLockState()
    mkdirProc.running = true
    if (!setupDone) {
      // First run: ask where the widget should live, and lock it in. The
      // password prompt follows the dialog so the reason is on screen first.
      setupTimer.restart()
      lockInstallTimer.restart()
    }
  }

  Component.onDestruction: {
    if (!loaded || !ready) return
    ledgerFile.blockWrites = true   // the shell is going away: finish the write now
    dirty = true
    flush()
  }
}

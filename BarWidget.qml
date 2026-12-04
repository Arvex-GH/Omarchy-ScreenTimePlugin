import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// The bar widget: today's screen time on the bar, and the card behind it.
// Everything here reads from the tracker; the tracker owns the numbers.
BarWidget {
  id: root
  moduleName: Model.PLUGIN_ID

  // ---- the tracker ----------------------------------------------------------
  // The bar hands a plugin widget a shell that can look up the plugin's own
  // service, and that lookup is live: a tracker that is created or replaced
  // later shows up here without polling. A bar that is not the built-in one
  // gets a facade without the lookup. When the tracker cannot be reached that
  // way, the card falls back to the ledger file and leaves its requests in a
  // file the tracker picks up, so it keeps working either way.
  readonly property var service: root.bar?.shell?.serviceFor(Model.PLUGIN_ID) || null
  readonly property bool linked: service !== null

  readonly property string home: Quickshell.env("HOME")
  readonly property string dataDir: home + "/.local/state/omarchy/screentime"
  readonly property string ledgerPath: dataDir + "/ledger.json"
  readonly property string requestPath: dataDir + "/request.json"
  readonly property string omarchyPath: Quickshell.env("OMARCHY_PATH")

  // What the tracker last wrote, read directly. Only used while the tracker
  // itself is out of reach.
  property var localLedger: Model.emptyLedger()
  property bool localLoaded: false
  property string localRaw: ""
  property int requestCount: 0

  function readLocalLedger() {
    var text = ""
    try {
      localLedgerFile.reload()
      text = localLedgerFile.text() || ""
    } catch (e) { text = "" }
    if (text === localRaw) return
    localRaw = text
    var parsed = null
    try { parsed = JSON.parse(text) } catch (e) { parsed = null }
    localLedger = Model.normalizeLedger(parsed)
    localLoaded = parsed !== null
  }

  onLinkedChanged: if (!linked) readLocalLedger()
  Component.onCompleted: if (!linked) readLocalLedger()

  // ---- what the bar and the card show ---------------------------------------
  readonly property color fg: Commons.Color.popups.text
  readonly property string fontFamily: Style.font.family

  readonly property bool loaded: linked ? service.loaded === true : localLoaded
  // Without the tracker there is no way to tell idle from counting, so a
  // ledger that is being read stands for counting. "Starting" is reserved for
  // the moment before there is anything to show.
  readonly property string stateKey: linked ? String(service.stateKey || "starting")
    : (localLoaded ? "counting" : "starting")
  readonly property bool paused: stateKey === "idle" || stateKey === "locked"
  readonly property real todaySeconds: {
    if (linked) return service.todaySeconds
    var day = localLedger.days[Model.dayKey(new Date())]
    return day ? day.total : 0
  }
  readonly property int goalSeconds: linked ? service.goalSeconds : localLedger.goalSeconds
  readonly property string label: loaded ? Model.formatDuration(todaySeconds, fmt) : ""

  readonly property real remainingSeconds: goalSeconds - todaySeconds
  readonly property string remainingText: {
    if (remainingSeconds > 0)
      return strings.t("goal.left").arg(Model.formatDuration(Math.ceil(remainingSeconds), fmt))
    var over = -remainingSeconds
    if (over < 60) return strings.t("goal.reached")
    return strings.t("goal.over").arg(Model.formatDuration(over, fmt))
  }
  readonly property string goalOfText: strings.t("goal.of").arg(Model.formatDuration(goalSeconds, fmt))
  readonly property real goalFraction: goalSeconds > 0 ? Math.min(1, todaySeconds / goalSeconds) : 0

  readonly property string lockText: {
    if (!linked) return strings.t("lock.unknown")
    switch (service.lockState) {
      case "locked": return strings.t("lock.locked")
      case "installing": return strings.t("lock.installing")
      case "checking": return strings.t("lock.checking")
      default: return strings.t("lock.unlocked")
    }
  }
  readonly property bool lockActionVisible: linked && service.lockState === "unlocked"

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  function fmt(value) { return Commons.I18n.formatNumber(value) }

  // ---- open / close ---------------------------------------------------------
  // The shape the bar expects of a widget that owns a popup: open(), close()
  // and opened, so a hotkey can summon it.
  property bool popupOpen: false

  readonly property bool opened: popupOpen
  function open() { popupOpen = true }
  function close() { popupOpen = false }
  function toggle() { popupOpen = !popupOpen }

  function nudgeGoal(steps) {
    if (linked) { service.nudgeGoal(steps); return }
    // Show the new goal now and let the tracker confirm it: the next click
    // must build on this one, not on a ledger that is a poll behind.
    var next = Model.normalizeLedger(localLedger)
    next.goalSeconds = Model.clampGoal(next.goalSeconds + steps * Model.GOAL_STEP_SECONDS)
    localLedger = next
    writeRequest({ goalSeconds: next.goalSeconds })
  }

  function lockNow() {
    if (linked) { service.installLock(); return }
    writeRequest({ installLock: true })
  }

  // A request is a small JSON file the tracker applies on its next tick. The
  // sequence number makes it apply once, and starts above anything an earlier
  // session left behind so an old file is not applied again.
  function writeRequest(fields) {
    var request = ({ seq: Date.now() * 1000 + (requestCount++ % 1000) })
    for (var key in fields) request[key] = fields[key]
    requestFile.setText(JSON.stringify(request))
  }

  function openApps() {
    close()
    // The tracker asks the shell it was given. The bar's shell can do the same
    // even where the tracker is not reachable, and the shell's own IPC command
    // covers a widget that was handed neither.
    var asked = linked && service.summon("apps") === true
    if (!asked) asked = shellSummon("apps")
    if (!asked && omarchyPath !== "") summonProc.running = true
  }

  function shellSummon(view) {
    var api = root.bar?.shell
    if (!api || typeof api.summon !== "function") return false
    return api.summon(Model.PLUGIN_ID, JSON.stringify({ view: view })) === true
  }

  // ---- fallback to the files ------------------------------------------------
  Timer {
    interval: 2000
    repeat: true
    running: !root.linked
    onTriggered: root.readLocalLedger()
  }

  FileView {
    id: localLedgerFile
    path: root.ledgerPath
    preload: false
    blockAllReads: true
    printErrors: false
  }

  FileView {
    id: requestFile
    path: root.requestPath
    atomicWrites: true
    printErrors: false
  }

  Process {
    id: summonProc
    command: [root.omarchyPath + "/bin/omarchy-shell", "-q", "shell", "summon",
      Model.PLUGIN_ID, JSON.stringify({ view: "apps" })]
  }

  // ---- bar ------------------------------------------------------------------
  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: "󰔛"
    labelText: root.vertical ? "" : root.label
    slotSize: Style.bar.statusSlot
    // The card is the detail view, so no tooltip.
    tooltipText: ""
    // Dimmed while the counter is paused: the number is not moving.
    dimmed: root.paused
    onPressed: function(b) {
      if (b === Qt.LeftButton) root.toggle()
    }
  }

  // ---- card -----------------------------------------------------------------
  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(320))
    contentHeight: popup.fittedContentHeight(column.implicitHeight)

    Column {
      id: column
      width: parent.width
      spacing: Style.space(14)

      // Title, and what the counter is doing right now.
      Item {
        width: parent.width
        implicitHeight: Math.max(titleText.implicitHeight, statusText.implicitHeight)

        Text {
          id: titleText
          textFormat: Text.PlainText
          text: strings.t("title")
          color: root.fg
          font.family: root.fontFamily
          font.pixelSize: Style.font.title
          font.bold: true
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
        }

        Text {
          id: statusText
          textFormat: Text.PlainText
          text: strings.t("status." + root.stateKey)
          color: root.fg
          opacity: 0.6
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
          horizontalAlignment: Text.AlignRight
          elide: Text.ElideRight
          width: Math.min(implicitWidth, parent.width - titleText.implicitWidth - Style.space(12))
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
        }
      }

      // Today's total, and what is left of the goal.
      Item {
        width: parent.width
        implicitHeight: Math.max(totalText.implicitHeight, remainingColumn.implicitHeight)

        Text {
          id: totalText
          textFormat: Text.PlainText
          text: root.label !== "" ? root.label : strings.t("status.starting")
          color: root.fg
          font.family: root.fontFamily
          font.pixelSize: root.label !== "" ? Style.font.display : Style.font.body
          font.bold: true
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
        }

        Column {
          id: remainingColumn
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(2)

          Text {
            textFormat: Text.PlainText
            text: root.remainingText
            color: root.fg
            font.family: root.fontFamily
            font.pixelSize: Style.font.body
            horizontalAlignment: Text.AlignRight
            anchors.right: parent.right
          }

          Text {
            textFormat: Text.PlainText
            text: root.goalOfText
            color: root.fg
            opacity: 0.6
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
            horizontalAlignment: Text.AlignRight
            anchors.right: parent.right
          }
        }
      }

      // How much of the goal is used. It never turns into a warning: the
      // goal is a reminder, not a limit.
      Rectangle {
        width: parent.width
        height: Math.max(2, Style.space(2))
        radius: height / 2
        color: Qt.rgba(root.fg.r, root.fg.g, root.fg.b, 0.14)

        Rectangle {
          width: parent.width * root.goalFraction
          height: parent.height
          radius: parent.radius
          color: root.fg

          Behavior on width {
            NumberAnimation { duration: Style.duration(200); easing.type: Easing.OutCubic }
          }
        }
      }

      PanelSeparator {
        foreground: root.fg
      }

      // Daily goal, set in 15-minute steps.
      Item {
        width: parent.width
        implicitHeight: Math.max(goalLabel.implicitHeight, goalStepper.implicitHeight)

        Text {
          id: goalLabel
          textFormat: Text.PlainText
          text: strings.t("goal.label")
          color: root.fg
          font.family: root.fontFamily
          font.pixelSize: Style.font.body
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
        }

        Row {
          id: goalStepper
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(6)

          Button {
            iconText: "󰍴"
            tooltipText: strings.t("goal.decrease")
            bordered: true
            foreground: root.fg
            fontFamily: root.fontFamily
            enabled: root.goalSeconds > Model.MIN_GOAL_SECONDS
            opacity: enabled ? 1 : 0.4
            onClicked: root.nudgeGoal(-1)
          }

          Text {
            textFormat: Text.PlainText
            text: Model.formatDuration(root.goalSeconds, root.fmt)
            color: root.fg
            font.family: root.fontFamily
            font.pixelSize: Style.font.body
            horizontalAlignment: Text.AlignCenter
            width: Style.space(64)
            anchors.verticalCenter: parent.verticalCenter
          }

          Button {
            iconText: "󰐕"
            tooltipText: strings.t("goal.increase")
            bordered: true
            foreground: root.fg
            fontFamily: root.fontFamily
            enabled: root.goalSeconds < Model.MAX_GOAL_SECONDS
            opacity: enabled ? 1 : 0.4
            onClicked: root.nudgeGoal(1)
          }
        }
      }

      // Opens the window with the per-app breakdown.
      Button {
        width: parent.width
        text: strings.t("apps.button")
        iconText: "󰄨"
        leftAlign: true
        bordered: true
        foreground: root.fg
        fontFamily: root.fontFamily
        onClicked: root.openApps()
      }

      PanelSeparator {
        foreground: root.fg
      }

      // Whether the root guard is in place. It is the one thing the user can
      // still do something about from here.
      Item {
        width: parent.width
        implicitHeight: Math.max(lockLabel.implicitHeight, lockButton.implicitHeight)

        Text {
          id: lockLabel
          textFormat: Text.PlainText
          text: root.lockText
          color: root.fg
          opacity: 0.6
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
        }

        Button {
          id: lockButton
          visible: root.lockActionVisible
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          text: strings.t("lock.action")
          bordered: true
          foreground: root.fg
          fontFamily: root.fontFamily
          fontSize: Style.font.bodySmall
          onClicked: root.lockNow()
        }
      }
    }
  }
}

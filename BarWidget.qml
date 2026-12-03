import QtQuick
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
  // The bar gives a plugin widget a shell that can look up the plugin's own
  // service and nothing else. The lookup is live, so a tracker that is created
  // or replaced later shows up here without polling.
  readonly property var service: root.bar?.shell?.serviceFor(Model.PLUGIN_ID) || null

  // ---- what the bar and the card show ---------------------------------------
  readonly property color fg: Commons.Color.popups.text
  readonly property string fontFamily: Style.font.family

  readonly property string stateKey: service ? service.stateKey : "starting"
  readonly property bool paused: stateKey === "idle" || stateKey === "locked"
  readonly property real todaySeconds: service ? service.todaySeconds : 0
  readonly property int goalSeconds: service ? service.goalSeconds : Model.DEFAULT_GOAL_SECONDS
  readonly property string label: service && service.loaded
    ? Model.formatDuration(todaySeconds, fmt) : ""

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
    switch (service ? service.lockState : "checking") {
      case "locked": return strings.t("lock.locked")
      case "installing": return strings.t("lock.installing")
      case "checking": return strings.t("lock.checking")
      default: return strings.t("lock.unlocked")
    }
  }
  readonly property bool lockActionVisible: service !== null && service.lockState === "unlocked"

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
    if (service) service.nudgeGoal(steps)
  }

  function openApps() {
    close()
    if (service) service.summon("apps")
  }

  function lockNow() {
    if (service) service.installLock()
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

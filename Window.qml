import QtQuick
import Quickshell
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// The window behind the dropdown's button, and the first-run placement dialog.
// The host mounts this on `shell summon arvex.screentime '{"view":"apps"}'`
// and unmounts it on `shell hide`.
Item {
  id: root

  // ---- injected by the host -------------------------------------------------
  property var shell: null
  property var manifest: null
  property var service: null
  property string omarchyPath: ""

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  function fmt(value) { return Commons.I18n.formatNumber(value) }

  // ---- lifecycle ------------------------------------------------------------
  property string view: "apps"      // apps | setup
  property bool closingFromHost: false
  property bool focusPrimed: false

  readonly property bool opened: window.visible

  function open(payloadJson) {
    var requested = "apps"
    try {
      var parsed = JSON.parse(String(payloadJson || "{}"))
      if (parsed && parsed.view === "setup") requested = "setup"
    } catch (e) { /* an unreadable payload opens the breakdown */ }
    view = requested
    dayOffset = 0
    setupChoice = service && service.placement !== "" ? service.placement : "right"
    cursorActive = false
    closingFromHost = false
    window.visible = true
    Qt.callLater(function() { keyCatcher.forceActiveFocus() })
  }

  // Host-initiated close (`shell hide`). Visibility flips without notifying
  // the host back: it already knows.
  function close() {
    closingFromHost = true
    window.visible = false
    closingFromHost = false
  }

  // User-initiated close (Esc, a click outside). Tell the host so its open
  // set stays consistent and `toggle` works on the next call.
  function requestClose() {
    if (view === "setup" && service) service.keepPlacement()
    dismiss()
  }

  function confirmSetup() {
    if (service) service.choosePlacement(setupChoice)
    dismiss()
  }

  function dismiss() {
    if (shell && typeof shell.hide === "function") shell.hide(Model.PLUGIN_ID)
    else window.visible = false
  }

  // ---- theme ----------------------------------------------------------------
  readonly property color fg: Commons.Color.popups.text
  readonly property string fontFamily: Style.font.family

  // ---- breakdown data -------------------------------------------------------
  property int dayOffset: 0          // 0 = today, -1 = yesterday, ...

  readonly property string todayKey: service ? service.dayKey : Model.dayKey(new Date())
  readonly property string selectedKey: Model.shiftDay(todayKey, dayOffset)
  readonly property bool canGoBack: dayOffset > -(Model.KEEP_DAYS - 1)
  readonly property bool canGoForward: dayOffset < 0
  readonly property string dayLabel: dayOffset === 0 ? strings.t("day.today")
    : dayOffset === -1 ? strings.t("day.yesterday")
    : Model.formatDayLabel(selectedKey)

  readonly property int goalSeconds: service ? service.goalSeconds : Model.DEFAULT_GOAL_SECONDS
  readonly property real daySeconds: {
    var _ = service ? service.revision : 0
    return service ? service.secondsFor(selectedKey) : 0
  }
  readonly property var rows: {
    var _ = service ? service.revision : 0
    return service ? service.rowsFor(selectedKey) : []
  }
  readonly property string goalOfText: strings.t("goal.of").arg(Model.formatDuration(goalSeconds, fmt))
  readonly property real goalFraction: goalSeconds > 0 ? Math.min(1, daySeconds / goalSeconds) : 0

  // ---- keyboard cursor ------------------------------------------------------
  property bool cursorActive: false
  property string setupChoice: "right"
  property int setupIndex: 2          // row 0: the three placements, row 1: Done

  readonly property var placementOptions: [
    { value: "left", label: strings.t("setup.left") },
    { value: "center", label: strings.t("setup.center") },
    { value: "right", label: strings.t("setup.right") }
  ]

  function moveCursor(dx, dy) {
    if (!cursorActive) { cursorActive = true; return }
    if (view === "setup") {
      if (dy !== 0) {
        setupIndex = setupIndex === 0 ? 1 : 0
      } else if (setupIndex === 0) {
        var next = Math.max(0, Math.min(2, selectedPlacement() + dx))
        setupChoice = placementOptions[next].value
      }
      return
    }
    if (dx !== 0) {
      if (dx < 0 && canGoBack) dayOffset--
      else if (dx > 0 && canGoForward) dayOffset++
      return
    }
    if (list.contentHeight <= list.height) return
    var step = Style.space(64)
    list.contentY = Math.max(0, Math.min(list.contentHeight - list.height, list.contentY + dy * step))
  }

  function selectedPlacement() {
    for (var i = 0; i < placementOptions.length; i++)
      if (placementOptions[i].value === setupChoice) return i
    return 2
  }

  function activateCursor() {
    if (view === "setup") confirmSetup()
  }

  // ---- window ---------------------------------------------------------------
  PanelWindow {
    id: window
    anchors {
      top: true
      bottom: true
      left: true
      right: true
    }
    color: "transparent"
    exclusionMode: ExclusionMode.Ignore
    visible: false

    WlrLayershell.namespace: "omarchy-screentime"
    WlrLayershell.layer: WlrLayer.Overlay
    // A brief Exclusive prime takes focus as the surface maps, then OnDemand
    // hands pointer routing back to the compositor, so a click on another
    // monitor reaches the windows there.
    WlrLayershell.keyboardFocus: visible
      ? (root.focusPrimed ? WlrKeyboardFocus.OnDemand : WlrKeyboardFocus.Exclusive)
      : WlrKeyboardFocus.None

    onVisibleChanged: {
      root.focusPrimed = false
      if (visible) focusPrimeTimer.restart()
      else focusPrimeTimer.stop()
    }

    Timer {
      id: focusPrimeTimer
      interval: 75
      onTriggered: if (window.visible) root.focusPrimed = true
    }

    // A click anywhere outside the card closes the window.
    MouseArea {
      anchors.fill: parent
      acceptedButtons: Qt.AllButtons
      onClicked: root.requestClose()
    }

    BorderSurface {
      id: card
      anchors.centerIn: parent
      width: Style.space(420)
      height: (root.view === "setup" ? setupColumn.implicitHeight : appsColumn.implicitHeight)
        + card.contentTopInset + card.contentBottomInset
      color: Commons.Color.popups.background
      borderSpec: Border.surfaceSpec("popups", "border", Commons.Color.popups.border, Math.max(1, Style.space(2)))
      padding: Style.spacing.panelPadding
      radius: Style.cornerRadius

      property real shown: window.visible ? 1 : 0
      Behavior on shown {
        NumberAnimation { duration: Style.duration(160); easing.type: Easing.OutCubic }
      }
      opacity: shown
      scale: 0.97 + 0.03 * shown

      // Swallow clicks on the card so they don't bubble to the dismissal
      // MouseArea behind it.
      MouseArea {
        anchors.fill: parent
        acceptedButtons: Qt.AllButtons
      }

      // The card's padding is a property of its border, so the content sits
      // inside those insets rather than on the card's edges.
      Item {
        id: cardContent
        anchors.fill: parent
        anchors.topMargin: card.contentTopInset
        anchors.rightMargin: card.contentRightInset
        anchors.bottomMargin: card.contentBottomInset
        anchors.leftMargin: card.contentLeftInset

        PanelKeyCatcher {
          id: keyCatcher
          anchors.fill: parent
          onMoveRequested: function(dx, dy) { root.moveCursor(dx, dy) }
          onActivateRequested: root.activateCursor()
          onCloseRequested: root.requestClose()

          // ---- breakdown --------------------------------------------------
          Column {
            id: appsColumn
            visible: root.view === "apps"
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            spacing: Style.space(14)

            // Day, with the arrows to walk through the history.
            Item {
              width: parent.width
              implicitHeight: Math.max(dayText.implicitHeight, dayNav.implicitHeight)

              Text {
                id: dayText
                textFormat: Text.PlainText
                text: root.dayLabel
                color: root.fg
                font.family: root.fontFamily
                font.pixelSize: Style.font.title
                font.bold: true
                anchors.left: parent.left
                anchors.verticalCenter: parent.verticalCenter
              }

              Row {
                id: dayNav
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                spacing: Style.space(6)

                // This window is not mirrored by the shell, so the arrows
                // that mean back and forward swap by hand in a right-to-left
                // language.
                Button {
                  iconText: Commons.I18n.rightToLeft ? "󰅂" : "󰅁"
                  tooltipText: strings.t("day.previous")
                  bordered: true
                  foreground: root.fg
                  enabled: root.canGoBack
                  opacity: enabled ? 1 : 0.4
                  onClicked: root.dayOffset--
                }

                Button {
                  iconText: Commons.I18n.rightToLeft ? "󰅁" : "󰅂"
                  tooltipText: strings.t("day.next")
                  bordered: true
                  foreground: root.fg
                  enabled: root.canGoForward
                  opacity: enabled ? 1 : 0.4
                  onClicked: root.dayOffset++
                }
              }
            }

            // The day's total against the goal.
            Item {
              width: parent.width
              implicitHeight: Math.max(dayTotal.implicitHeight, dayGoal.implicitHeight)

              Text {
                id: dayTotal
                textFormat: Text.PlainText
                text: Model.formatDuration(root.daySeconds, root.fmt)
                color: root.fg
                font.family: root.fontFamily
                font.pixelSize: Style.font.display
                font.bold: true
                anchors.left: parent.left
                anchors.verticalCenter: parent.verticalCenter
              }

              Text {
                id: dayGoal
                textFormat: Text.PlainText
                text: root.goalOfText
                color: root.fg
                opacity: 0.6
                font.family: root.fontFamily
                font.pixelSize: Style.font.body
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
              }
            }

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
              }
            }

            PanelSeparator {
              width: parent.width
              foreground: root.fg
            }

            PanelSectionHeader {
              text: strings.t("apps.header")
              foreground: root.fg
              fontFamily: root.fontFamily
            }

            Text {
              textFormat: Text.PlainText
              // A Column lays invisible children out all the same, so the
              // height goes with the visibility.
              visible: root.rows.length === 0
              height: visible ? implicitHeight : 0
              text: strings.t("apps.empty")
              color: root.fg
              opacity: 0.6
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
              width: parent.width
            }

            Flickable {
              id: list
              visible: root.rows.length > 0
              width: parent.width
              height: Math.min(contentHeight, Style.space(340))
              contentHeight: rowsColumn.implicitHeight
              clip: true
              boundsBehavior: Flickable.StopAtBounds

              Column {
                id: rowsColumn
                width: list.width
                spacing: Style.space(12)

                Repeater {
                  model: root.rows

                  delegate: Column {
                    required property var modelData
                    width: rowsColumn.width
                    spacing: Style.space(5)

                    Item {
                      width: parent.width
                      implicitHeight: Math.max(appName.implicitHeight, appTime.implicitHeight)

                      Text {
                        id: appName
                        textFormat: Text.PlainText
                        text: modelData.name
                        color: root.fg
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.body
                        elide: Text.ElideRight
                        width: parent.width - appTime.implicitWidth - Style.space(12)
                        anchors.left: parent.left
                        anchors.verticalCenter: parent.verticalCenter
                      }

                      Text {
                        id: appTime
                        textFormat: Text.PlainText
                        text: Model.formatDuration(modelData.seconds, root.fmt)
                        color: root.fg
                        opacity: 0.6
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.body
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                      }
                    }

                    // Each app's share of the day. One flat fill, no accent.
                    Rectangle {
                      width: parent.width
                      height: Math.max(2, Style.space(2))
                      radius: height / 2
                      color: Qt.rgba(root.fg.r, root.fg.g, root.fg.b, 0.14)

                      Rectangle {
                        width: parent.width * modelData.share
                        height: parent.height
                        radius: parent.radius
                        color: root.fg
                      }
                    }
                  }
                }
              }
            }
          }

          // ---- first-run placement ----------------------------------------
          Column {
            id: setupColumn
            visible: root.view === "setup"
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            spacing: Style.space(14)

            Text {
              textFormat: Text.PlainText
              text: strings.t("setup.title")
              color: root.fg
              font.family: root.fontFamily
              font.pixelSize: Style.font.title
              font.bold: true
            }

            Text {
              textFormat: Text.PlainText
              text: strings.t("setup.prompt")
              color: root.fg
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
              wrapMode: Text.WordWrap
              width: parent.width
            }

            ButtonGroup {
              id: placementGroup
              options: root.placementOptions
              value: root.setupChoice
              focusable: false
              cursorIndex: root.cursorActive && root.setupIndex === 0 ? root.selectedPlacement() : -1
              foreground: root.fg
              background: Commons.Color.popups.background
              fontFamily: root.fontFamily
              onChanged: function(value) {
                root.cursorActive = true
                root.setupIndex = 0
                root.setupChoice = value
              }
              onHovered: function(index, isHovered) {
                if (!isHovered) return
                root.cursorActive = true
                root.setupIndex = 0
              }
            }

            Text {
              textFormat: Text.PlainText
              text: strings.t("setup.note")
              color: root.fg
              opacity: 0.6
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
              wrapMode: Text.WordWrap
              width: parent.width
            }

            Button {
              anchors.right: parent.right
              text: strings.t("setup.done")
              bordered: true
              foreground: root.fg
              fontFamily: root.fontFamily
              hasCursor: root.cursorActive && root.setupIndex === 1
              onClicked: root.confirmSetup()
              onHovered: function(h) {
                if (!h) return
                root.cursorActive = true
                root.setupIndex = 1
              }
            }
          }
        }
      }
    }
  }
}

// Static checks over the QML, the manifest and the lock helper, for the rules
// that cannot be seen at runtime without an Omarchy desktop:
//   node tests/qml.test.js
const assert = require("assert")
const fs = require("fs")
const path = require("path")
const { execFileSync } = require("child_process")

const root = path.join(__dirname, "..")
const read = (file) => fs.readFileSync(path.join(root, file), "utf8")
const qmlFiles = ["Service.qml", "BarWidget.qml", "Window.qml"]

let failures = 0
function test(name, fn) {
  try {
    fn()
    console.log("ok   " + name)
  } catch (error) {
    failures++
    console.log("FAIL " + name + "\n     " + String(error.message).split("\n").join("\n     "))
  }
}

// The text of a `{ ... }` block that starts at `start`.
function blockAt(source, start) {
  let depth = 0
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1)
  }
  throw new Error("unbalanced block")
}

test("every Text renders plain text", () => {
  for (const file of qmlFiles) {
    const source = read(file)
    const pattern = /\bText\s*\{/g
    let match
    let count = 0
    while ((match = pattern.exec(source)) !== null) {
      count++
      const block = blockAt(source, match.index)
      assert.ok(
        /textFormat:\s*Text\.PlainText/.test(block),
        file + ": a Text near offset " + match.index + " does not set textFormat: Text.PlainText"
      )
    }
    // The tracker is headless and has no text; the other two must have some.
    if (file !== "Service.qml") {
      assert.ok(count > 0, file + ": no Text found, the check is not looking at anything")
    }
  }
})

test("every string the QML asks for is in the English catalog", () => {
  const catalog = JSON.parse(read("i18n/en.json"))
  let literals = 0
  for (const file of qmlFiles) {
    const source = read(file)
    const pattern = /strings\.t\(\s*"([^"]+)"\s*([)+])/g
    let match
    while ((match = pattern.exec(source)) !== null) {
      const key = match[1]
      if (match[2] === "+") {
        // A key built at runtime, e.g. "status." + root.stateKey.
        const prefixed = Object.keys(catalog).filter((k) => k.startsWith(key))
        assert.ok(prefixed.length > 0, file + ": no catalog entry starts with '" + key + "'")
        continue
      }
      literals++
      assert.ok(
        Object.prototype.hasOwnProperty.call(catalog, key),
        file + ": '" + key + "' is missing from i18n/en.json"
      )
      assert.strictEqual(typeof catalog[key], "string", file + ": '" + key + "' is not a plain string")
    }
  }
  assert.ok(literals >= 20, "expected the QML to use the catalog, found " + literals + " literal keys")
})

test("the states the tracker can report all have a label", () => {
  const catalog = JSON.parse(read("i18n/en.json"))
  for (const state of ["starting", "counting", "media", "idle", "locked"]) {
    assert.ok(catalog["status." + state], "status." + state + " is missing")
  }
  for (const state of ["checking", "installing", "locked", "unlocked"]) {
    assert.ok(catalog["lock." + state], "lock." + state + " is missing")
  }
})

test("no property takes a name every Item already has", () => {
  const reserved = /\bproperty\s+\w+\s+(state|visible|enabled|width|opacity)\s*:/
  for (const file of qmlFiles) {
    const hit = reserved.exec(read(file))
    assert.strictEqual(hit, null, file + ": reserved property name " + (hit && hit[1]))
  }
})

test("the icons are the Nerd Font glyphs they were meant to be", () => {
  const widget = read("BarWidget.qml")
  const window = read("Window.qml")
  // md-timer-outline, md-minus, md-plus, md-chart-bar, md-chevron-left,
  // md-chevron-right.
  const glyphs = [
    ["timer outline", widget, 0xf051b],
    ["minus", widget, 0xf0374],
    ["plus", widget, 0xf0415],
    ["chart bar", widget, 0xf0128],
    ["chevron left", window, 0xf0141],
    ["chevron right", window, 0xf0142]
  ]
  for (const [name, source, code] of glyphs) {
    assert.ok(source.includes(String.fromCodePoint(code)), "the " + name + " glyph is not where it belongs")
  }
})

test("the bar widget is a popup-card widget, the way the bar hosts one", () => {
  const widget = read("BarWidget.qml")
  // The plugin declares no panel kind, so a keyboard panel would be the wrong
  // host: the bar gives a bar-widget a PopupCard and nothing else.
  for (const wrong of ["KeyboardPanel", "PanelKeyCatcher", "switchPanelFrom"]) {
    assert.ok(!widget.includes(wrong), "BarWidget.qml still uses " + wrong)
  }
  for (const line of [
    "BarWidget {",
    "moduleName: Model.PLUGIN_ID",
    "PopupCard {",
    "anchorItem: root",
    "bar: root.bar",
    "owner: root",
    "open: root.popupOpen",
    "contentWidth: popup.fittedContentWidth(",
    "contentHeight: popup.fittedContentHeight(column.implicitHeight)"
  ]) {
    assert.ok(widget.includes(line), "BarWidget.qml is missing: " + line)
  }
  // The widget is handed a shell that can look up its own service, and only
  // that. The lookup is live, so nothing polls for the tracker; the one timer
  // reads the ledger file, and only while the tracker is out of reach.
  assert.ok(widget.includes("root.bar?.shell?.serviceFor(Model.PLUGIN_ID)"),
    "BarWidget.qml does not look the tracker up through the bar's shell")
  assert.strictEqual((widget.match(/\bTimer\b/g) || []).length, 1, "BarWidget.qml should have exactly one timer")
  assert.ok(widget.includes("running: !root.linked"), "the fallback timer runs even with the tracker linked")
  assert.ok(widget.includes("onTriggered: root.readLocalLedger()"), "the fallback timer does not read the ledger")
  for (const fn of ["function open()", "function close()", "property bool opened"]) {
    assert.ok(widget.includes(fn), "BarWidget.qml is missing: " + fn)
  }
})

test("the card works when the bar's shell has no tracker to give", () => {
  const widget = read("BarWidget.qml")
  const service = read("Service.qml")

  // "Time by app" has three ways to open the breakdown, tried in order: the
  // tracker, the bar's shell, then the shell's IPC command. Each is only tried
  // when the one before it did not work.
  const openApps = blockAt(widget, widget.indexOf("function openApps()"))
  const steps = ["service.summon(\"apps\")", "shellSummon(\"apps\")", "summonProc.running = true"]
  let at = -1
  for (const step of steps) {
    const next = openApps.indexOf(step)
    assert.ok(next > at, "openApps() is missing, or runs out of order: " + step)
    at = next
  }
  assert.ok(openApps.indexOf("close()") < openApps.indexOf(steps[0]), "the card stays open behind the breakdown")

  // The goal stepper and the lock button go through the tracker when there is
  // one and leave a numbered request for it when there is not.
  for (const fn of ["nudgeGoal", "lockNow"]) {
    const body = blockAt(widget, widget.indexOf("function " + fn + "("))
    assert.ok(body.includes("service.") && body.includes("writeRequest("),
      fn + "() does not fall back to a request file")
  }
  assert.ok(widget.includes("seq: Date.now() * 1000"), "a request carries no sequence number")

  // ...and the tracker applies each request once.
  assert.ok(service.includes("requestPath: dataDir + \"/request.json\""), "the tracker has no request file")
  assert.ok(service.includes("function pollRequest()"), "the tracker never reads its request file")
  assert.ok(blockAt(service, service.indexOf("function tick()")).includes("pollRequest()"),
    "the tick does not check for requests")
  const poll = blockAt(service, service.indexOf("function pollRequest()"))
  for (const line of ["requestFile.reload()", "seq <= ledger.requestSeq", "setGoal(Number(request.goalSeconds))",
    "request.installLock === true"]) {
    assert.ok(poll.includes(line), "pollRequest() is missing: " + line)
  }
  // A file read every tick must be read on demand, not from a preload.
  assert.ok(/id: requestFile[\s\S]*?preload: false[\s\S]*?blockAllReads: true/.test(service),
    "requestFile is not set up to re-read on demand")
})

test("the command's request replaces today's record in the tracker", () => {
  const service = read("Service.qml")
  const command = read("bin/screentime-set")
  const helper = read("lock/omarchy-screentime-lock")

  const poll = blockAt(service, service.indexOf("function pollRequest()"))
  assert.ok(poll.includes("applySetToday(request.setToday)"), "pollRequest() ignores setToday")
  const apply = blockAt(service, service.indexOf("function applySetToday("))
  for (const line of ["isFinite(total)", "86400", "Model.dayKey(new Date())", "Model.dayRecord(ledger, key)",
    "record.notified", "record.goalAnnounced"]) {
    assert.ok(apply.includes(line), "applySetToday() is missing: " + line)
  }

  // The command reaches the tracker through the request file it already
  // reads, and the lock's copy of the ledger through the root helper. It
  // never writes that copy itself.
  assert.ok(command.includes("setToday"), "the command sends no setToday request")
  assert.ok(command.includes('"$REQUEST"'), "the command does not write the request file")
  assert.ok(command.includes('run_root "$HELPER" set-day'), "the command does not use the lock helper")
  assert.ok(!command.includes("/var/lib/omarchy-screentime"), "the command touches the lock's copy itself")
  assert.ok(helper.includes("set-day) shift; cmd_set_day"), "the lock helper has no set-day command")
  assert.ok(helper.includes("find \"$MASTER_DIR/bin\""), "the command is not kept runnable in the lock's copy")
})

test("the manifest names files that exist", () => {
  const manifest = JSON.parse(read("manifest.json"))
  assert.strictEqual(manifest.schemaVersion, 1)
  assert.strictEqual(manifest.id, "arvex.screentime")
  const needed = { service: "service", "bar-widget": "barWidget", overlay: "overlay" }
  for (const kind of manifest.kinds) {
    const entry = manifest.entryPoints[needed[kind]]
    assert.ok(entry, "kind " + kind + " has no entry point")
    assert.ok(fs.existsSync(path.join(root, entry)), entry + " does not exist")
  }
  for (const entry of Object.values(manifest.entryPoints)) {
    assert.ok(!path.isAbsolute(entry) && !entry.includes(".."), entry + " is not a safe relative path")
  }
  assert.strictEqual(manifest.barWidget.defaultSection, "right")
})

test("the lock helper is executable, parses, and names the paths the tracker uses", () => {
  const script = path.join(root, "lock", "omarchy-screentime-lock")
  const mode = fs.statSync(script).mode
  assert.ok(mode & 0o111, "the lock helper is not executable")
  execFileSync("bash", ["-n", script])

  const helper = fs.readFileSync(script, "utf8")
  const service = read("Service.qml")
  const unit = read("lock/omarchy-screentime-guard.service")
  const timer = read("lock/omarchy-screentime-guard.timer")

  for (const [what, ...sources] of [
    ["/usr/local/bin/omarchy-screentime-lock", helper, service, unit],
    ["omarchy-screentime-guard", helper, service],
    ["/var/lib/omarchy-screentime", helper, service],
    [".local/state/omarchy/screentime", helper, service]
  ]) {
    for (const source of sources) {
      assert.ok(source.includes(what), "expected " + what + " in one of the sources")
    }
  }
  // systemd takes a unit's name from its file name, so the unit files
  // themselves do not spell it out.
  assert.ok(fs.existsSync(path.join(root, "lock", "omarchy-screentime-guard.service")))
  assert.ok(fs.existsSync(path.join(root, "lock", "omarchy-screentime-guard.timer")))
  assert.ok(unit.includes("ExecStart=/usr/local/bin/omarchy-screentime-lock guard"))
  assert.ok(timer.includes("OnUnitActiveSec=1min"))
})

test("the lock helper never runs a shell on a value it was handed", () => {
  const helper = read("lock/omarchy-screentime-lock")
  // Every jq program takes the id and the section as arguments, never spliced
  // into the program text.
  const jqCalls = helper.match(/jq [^\n]*"\$JQ_ENABLE"/g) || []
  assert.ok(jqCalls.length === 1, "expected exactly one jq call that applies the enable program")
  assert.ok(jqCalls[0].includes("--arg id") && jqCalls[0].includes("--arg section"))
  assert.ok(!/eval\b|\bbash -c\b|\bsh -c\b/.test(helper), "the helper shells out through a string")
})

if (failures > 0) {
  console.log("\n" + failures + " failing")
  process.exit(1)
}
console.log("\nall passing")

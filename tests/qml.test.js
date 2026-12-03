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
  // that; the lookup is live, so there is no timer polling for the tracker.
  assert.ok(widget.includes("root.bar?.shell?.serviceFor(Model.PLUGIN_ID)"),
    "BarWidget.qml does not look the tracker up through the bar's shell")
  assert.ok(!/\bTimer\b/.test(widget), "BarWidget.qml polls with a Timer")
  for (const fn of ["function open()", "function close()", "property bool opened"]) {
    assert.ok(widget.includes(fn), "BarWidget.qml is missing: " + fn)
  }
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

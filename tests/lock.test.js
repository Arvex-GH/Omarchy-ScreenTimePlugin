// The lock helper's own logic, run against fixtures in a scratch HOME:
//   node tests/lock.test.js
// Needs bash and jq, which is what the helper itself needs.
const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { execFileSync, spawnSync } = require("child_process")

const helperPath = path.join(__dirname, "..", "lock", "omarchy-screentime-lock")
const helper = fs.readFileSync(helperPath, "utf8")

// Everything up to the command dispatch, so the functions can be sourced.
const definitions = helper.slice(0, helper.indexOf("case ${1:-} in"))
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "screentime-lock-"))
const lib = path.join(scratch, "lib.sh")
fs.writeFileSync(lib, definitions)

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

// Sources the helper's functions, then runs `script` with them in scope and
// "$@" set to `args`.
function bash(script, env, args) {
  const result = spawnSync("bash", ["-c", 'source "$LIB"; ' + script, "bash"].concat(args || []), {
    env: Object.assign({}, process.env, { LIB: lib }, env || {}),
    encoding: "utf8"
  })
  if (result.error) throw result.error
  return result
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n")
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"))
}

const home = path.join(scratch, "home")
const shellJson = path.join(home, ".config", "omarchy", "shell.json")
const ledger = path.join(home, ".local", "state", "omarchy", "screentime", "ledger.json")

function freshHome() {
  fs.rmSync(home, { recursive: true, force: true })
  fs.mkdirSync(home, { recursive: true })
}

// Applies the helper's own enable program to `file`, the way restore_shell_config does.
function enable(file, section) {
  const tmp = file + ".out"
  execFileSync("bash", ["-c", 'source "$LIB"; jq --arg id "$PLUGIN_ID" --arg section "$1" "$JQ_ENABLE" "$2" >"$3"',
    "bash", section, file, tmp], { env: Object.assign({}, process.env, { LIB: lib }), encoding: "utf8" })
  return readJson(tmp)
}

function barEntry(config) {
  const found = []
  const layout = (config.bar && config.bar.layout) || {}
  for (const section of Object.keys(layout)) {
    for (const entry of layout[section] || []) if (entry && entry.id === "arvex.screentime") found.push(section)
  }
  return found
}

test("a configuration that already has the plugin is left alone", () => {
  freshHome()
  const config = {
    version: 1,
    bar: { id: "omarchy.bar", layout: { left: [], centerBegin: [], center: [], centerEnd: [], right: [{ id: "arvex.screentime" }], tray: [] } },
    plugins: [{ id: "arvex.screentime" }]
  }
  writeJson(shellJson, config)
  const ok = bash('shell_config_ok "$HOME/.config/omarchy/shell.json"', { HOME: home })
  assert.strictEqual(ok.status, 0, ok.stderr)
  const after = enable(shellJson, "right")
  assert.deepStrictEqual(after, config)
})

test("a disabled plugin is enabled again, in the chosen section", () => {
  freshHome()
  writeJson(shellJson, {
    version: 1,
    bar: { layout: { left: [{ id: "omarchy.workspaces" }], right: [{ id: "omarchy.tray" }] } },
    plugins: [{ id: "omarchy.menu" }],
    disabledPlugins: ["arvex.screentime", "omarchy.weather"]
  })
  assert.notStrictEqual(bash('shell_config_ok "$HOME/.config/omarchy/shell.json"', { HOME: home }).status, 0)

  const after = enable(shellJson, "left")
  assert.deepStrictEqual(barEntry(after), ["left"])
  assert.deepStrictEqual(after.plugins, [{ id: "omarchy.menu" }, { id: "arvex.screentime" }])
  assert.deepStrictEqual(after.disabledPlugins, ["omarchy.weather"])
  assert.strictEqual(after.bar.layout.right.length, 1, "the rest of the bar is untouched")
})

test("the widget is not moved when it is already on the bar somewhere", () => {
  freshHome()
  writeJson(shellJson, {
    version: 1,
    bar: { layout: { centerEnd: [{ id: "arvex.screentime" }], right: [] } },
    plugins: []
  })
  const after = enable(shellJson, "right")
  assert.deepStrictEqual(barEntry(after), ["centerEnd"])
  assert.deepStrictEqual(after.plugins, [{ id: "arvex.screentime" }])
})

test("a configuration without a bar or a plugins list is repaired", () => {
  freshHome()
  writeJson(shellJson, { version: 1, idle: { lock: 300 } })
  const after = enable(shellJson, "centerEnd")
  assert.deepStrictEqual(barEntry(after), ["centerEnd"])
  assert.deepStrictEqual(after.plugins, [{ id: "arvex.screentime" }])
  assert.deepStrictEqual(after.idle, { lock: 300 })
  assert.strictEqual("disabledPlugins" in after, false)
})

test("a plugins list of the wrong shape is replaced, not appended to", () => {
  freshHome()
  writeJson(shellJson, { version: 1, plugins: "oops", bar: { layout: { right: "oops" } } })
  const after = enable(shellJson, "right")
  assert.deepStrictEqual(after.plugins, [{ id: "arvex.screentime" }])
  assert.deepStrictEqual(barEntry(after), ["right"])
})

test("the bar section comes from the placement picked at first run", () => {
  freshHome()
  const cases = { left: "left", center: "centerEnd", right: "right", "": "right" }
  for (const placement of Object.keys(cases)) {
    writeJson(ledger, { version: 1, placement: placement, days: {} })
    const out = bash("preferred_section", { HOME: home })
    assert.strictEqual(out.stdout.trim(), cases[placement], "placement " + JSON.stringify(placement))
  }
  fs.rmSync(ledger)
  assert.strictEqual(bash("preferred_section", { HOME: home }).stdout.trim(), "right")
  writeJson(ledger, "{not json")
  assert.strictEqual(bash("preferred_section", { HOME: home }).stdout.trim(), "right")
})

test("a ledger only passes when no day and no app lost time", () => {
  // jq -e exits 0 for true and 1 for false; an input it cannot parse fails
  // with whatever code the jq at hand uses (2 or 4).
  freshHome()
  const mirror = path.join(scratch, "mirror.json")
  const days = {
    "2026-12-02": { total: 900, apps: { firefox: 600, "": 300 } },
    "2026-12-03": { total: 3600, apps: { firefox: 1800, code: 1800 } }
  }
  writeJson(mirror, { days: days })
  // The helper's own program, not a copy of it. (The variable names the
  // helper uses for its own state are off limits: sourcing it sets them.)
  const check = 'jq -e --slurpfile mirror "$TEST_MIRROR" "$JQ_LEDGER_OK" "$TEST_FILE" >/dev/null 2>&1'
  const verdict = (name, ledger) => {
    const file = path.join(scratch, name + ".json")
    writeJson(file, ledger)
    return bash(check, { TEST_MIRROR: mirror, TEST_FILE: file }).status
  }

  assert.strictEqual(verdict("same", { days: days }), 0, "the same ledger")
  assert.strictEqual(verdict("grown", {
    days: {
      "2026-12-02": { total: 900, apps: { firefox: 600, "": 300 } },
      "2026-12-03": { total: 3700, apps: { firefox: 1800, code: 1900 } }
    }
  }), 0, "growing is fine")
  assert.strictEqual(verdict("shrunk", {
    days: {
      "2026-12-02": { total: 900, apps: { firefox: 600, "": 300 } },
      "2026-12-03": { total: 60, apps: { firefox: 60 } }
    }
  }), 1, "a day that shrank is not fine")
  assert.strictEqual(verdict("emptied", {
    days: { "2026-12-02": { total: 900, apps: { firefox: 600, "": 300 } } }
  }), 1, "a day that vanished is not fine")
  assert.strictEqual(verdict("moved", {
    days: {
      "2026-12-02": { total: 900, apps: { firefox: 600, "": 300 } },
      "2026-12-03": { total: 3600, apps: { firefox: 0, code: 3600 } }
    }
  }), 1, "time moved from one app to another is not fine")
  assert.strictEqual(verdict("appdropped", {
    days: {
      "2026-12-02": { total: 900, apps: { firefox: 600, "": 300 } },
      "2026-12-03": { total: 3600, apps: { firefox: 1800 } }
    }
  }), 1, "an app that vanished is not fine")
  assert.notStrictEqual(verdict("wrecked", "{"), 0, "an unreadable ledger is not fine")
})

test("a day the plugin prunes is not tampering", () => {
  const mirror = path.join(scratch, "long-mirror.json")
  const all = {}
  const keys = []
  const end = Date.UTC(2026, 11, 3)
  for (let i = 90; i >= 0; i--) {
    const key = new Date(end - i * 86400000).toISOString().slice(0, 10)
    keys.push(key)
    all[key] = { total: 60, apps: { a: 60 } }
  }
  assert.strictEqual(keys.length, 91)
  writeJson(mirror, { days: all })
  const check = 'jq -e --slurpfile mirror "$TEST_MIRROR" "$JQ_LEDGER_OK" "$TEST_FILE" >/dev/null 2>&1'
  const verdict = (name, ledger) => {
    const file = path.join(scratch, name + ".json")
    writeJson(file, ledger)
    return bash(check, { TEST_MIRROR: mirror, TEST_FILE: file }).status
  }

  const pruned = {}
  for (const key of keys.slice(1)) pruned[key] = all[key]
  assert.strictEqual(verdict("pruned", { days: pruned }), 0, "the oldest of 91 days dropping out is fine")

  const lost = {}
  for (const key of keys.slice(0, -1)) lost[key] = all[key]
  assert.strictEqual(verdict("lost", { days: lost }), 1, "a recent day dropping out is not fine")
})

test("the plugin folder is intact when the copy's files are all there", () => {
  const master = path.join(scratch, "master")
  const plugin = path.join(scratch, "plugin")
  const setup = () => {
    for (const dir of [master, plugin]) {
      fs.rmSync(dir, { recursive: true, force: true })
      fs.mkdirSync(path.join(dir, "lock"), { recursive: true })
      fs.writeFileSync(path.join(dir, "manifest.json"), '{"id":"arvex.screentime"}\n')
      fs.writeFileSync(path.join(dir, "Service.qml"), "Item {}\n")
      fs.writeFileSync(path.join(dir, "lock", "omarchy-screentime-lock"), "#!/bin/bash\n")
    }
  }
  const intact = () => bash('MASTER_DIR="$TEST_MASTER" PLUGIN_DIR="$TEST_PLUGIN" plugin_intact',
    { TEST_MASTER: master, TEST_PLUGIN: plugin }).status

  setup()
  assert.strictEqual(intact(), 0, "identical folders")

  fs.writeFileSync(path.join(plugin, "Service.qml"), "Item {} // edited\n")
  assert.notStrictEqual(intact(), 0, "an edited file")

  setup()
  fs.rmSync(path.join(plugin, "Service.qml"))
  assert.notStrictEqual(intact(), 0, "a missing file")

  setup()
  fs.writeFileSync(path.join(plugin, "notes.txt"), "mine\n")
  fs.writeFileSync(path.join(plugin, "lock", "notes.txt"), "mine\n")
  fs.mkdirSync(path.join(plugin, ".cache", "x"), { recursive: true })
  fs.writeFileSync(path.join(plugin, ".cache", "x", "blob"), "…".repeat(4096))
  assert.strictEqual(intact(), 0, "extra files and a cache are not tampering")

  setup()
  fs.writeFileSync(path.join(master, "Extra.qml"), "Item {}\n")
  assert.notStrictEqual(intact(), 0, "a file the copy has and the folder lacks")

  setup()
  fs.rmSync(plugin, { recursive: true, force: true })
  assert.notStrictEqual(intact(), 0, "a missing folder")

  setup()
  fs.rmSync(plugin, { recursive: true, force: true })
  fs.symlinkSync(master, plugin)
  assert.notStrictEqual(intact(), 0, "a symlink where the folder should be")
})

test("the lock puts the command on the user's PATH, and takes it off again", () => {
  freshHome()
  const plugin = path.join(scratch, "plugins", "arvex.screentime")
  fs.mkdirSync(path.join(plugin, "bin"), { recursive: true })
  fs.writeFileSync(path.join(plugin, "bin", "screentime-set"), "#!/bin/bash\necho the command\n", { mode: 0o755 })
  const link = path.join(home, ".local", "bin", "screentime-set")
  // The user and group the lock was installed for; the tests are not root.
  const me = execFileSync("id", ["-un"], { encoding: "utf8" }).trim()
  const group = execFileSync("id", ["-gn"], { encoding: "utf8" }).trim()
  const linkIt = () => bash('link_command "$1" "$2" "$3" "$4"', {}, [plugin, home, me, group])
  const unlinkIt = () => bash('unlink_command "$1" "$2"', {}, [plugin, home])

  // ~/.local/bin is not there yet: the lock makes it.
  const result = linkIt()
  assert.strictEqual(result.status, 0, result.stderr)
  assert.ok(fs.lstatSync(link).isSymbolicLink(), "no link was made")
  assert.strictEqual(fs.readlinkSync(link), path.join(plugin, "bin", "screentime-set"))
  assert.strictEqual(execFileSync(link, [], { encoding: "utf8" }), "the command\n")
  assert.strictEqual(fs.statSync(path.dirname(link)).mode & 0o777, 0o755)

  // Installing again leaves the link as it is.
  assert.strictEqual(linkIt().status, 0)
  assert.strictEqual(fs.readlinkSync(link), path.join(plugin, "bin", "screentime-set"))

  // A plugin folder that has moved is still the plugin's link.
  fs.rmSync(link)
  fs.symlinkSync(path.join(scratch, "elsewhere", "arvex.screentime", "bin", "screentime-set"), link)
  assert.strictEqual(unlinkIt().status, 0)
  assert.ok(!fs.existsSync(link) && !fs.lstatSync(link, { throwIfNoEntry: false }), "the link was left behind")

  // Without a plugin folder there is nothing to take off.
  assert.strictEqual(bash('unlink_command "$1" "$2"', {}, ["", home]).status, 0)

  // A plugin folder without the command gets no link.
  fs.rmSync(path.join(plugin, "bin", "screentime-set"))
  fs.rmSync(path.dirname(link), { recursive: true, force: true })
  assert.strictEqual(linkIt().status, 0)
  assert.ok(!fs.existsSync(link) && !fs.lstatSync(link, { throwIfNoEntry: false }))
})

test("a command of the user's own is neither replaced nor removed", () => {
  freshHome()
  const plugin = path.join(scratch, "plugins", "arvex.screentime")
  fs.mkdirSync(path.join(plugin, "bin"), { recursive: true })
  fs.writeFileSync(path.join(plugin, "bin", "screentime-set"), "#!/bin/bash\necho the command\n", { mode: 0o755 })
  const link = path.join(home, ".local", "bin", "screentime-set")
  fs.mkdirSync(path.dirname(link), { recursive: true })
  const me = execFileSync("id", ["-un"], { encoding: "utf8" }).trim()
  const group = execFileSync("id", ["-gn"], { encoding: "utf8" }).trim()
  const linkIt = () => bash('link_command "$1" "$2" "$3" "$4"', {}, [plugin, home, me, group])
  const unlinkIt = () => bash('unlink_command "$1" "$2"', {}, [plugin, home])

  fs.writeFileSync(link, "#!/bin/bash\necho mine\n", { mode: 0o755 })
  assert.strictEqual(linkIt().status, 0)
  assert.strictEqual(execFileSync(link, [], { encoding: "utf8" }), "mine\n")
  assert.strictEqual(unlinkIt().status, 0)
  assert.strictEqual(execFileSync(link, [], { encoding: "utf8" }), "mine\n")

  fs.rmSync(link)
  fs.symlinkSync("/bin/true", link)
  assert.strictEqual(linkIt().status, 0)
  assert.strictEqual(fs.readlinkSync(link), "/bin/true")
  assert.strictEqual(unlinkIt().status, 0)
  assert.strictEqual(fs.readlinkSync(link), "/bin/true")
})

test("set-day replaces one day in the root-owned copy, and nothing else", () => {
  freshHome()
  const state = path.join(scratch, "state")
  const mirror = path.join(state, "ledger.json")
  fs.mkdirSync(state, { recursive: true })
  const days = {
    "2026-12-02": { total: 900, apps: { firefox: 900 }, notified: 0, goalAnnounced: false },
    "2026-12-03": { total: 3600, apps: { firefox: 3600 }, notified: 2, goalAnnounced: false }
  }
  writeJson(mirror, { version: 1, goalSeconds: 7200, requestSeq: 5, days: days })
  const set = (day, record, file) => bash(
    'MIRROR="$TEST_MIRROR" STATE_DIR="$TEST_STATE" HOME="$TEST_HOME" set_day_record "$1" "$2"',
    { TEST_MIRROR: file || mirror, TEST_STATE: state, TEST_HOME: home }, [day, JSON.stringify(record)])

  const record = { total: 8100, apps: { firefox: 6000, code: 2100 }, notified: 4, goalAnnounced: true }
  const result = set("2026-12-03", record)
  assert.strictEqual(result.status, 0, result.stderr)
  const after = readJson(mirror)
  assert.deepStrictEqual(after.days["2026-12-03"], record, "the day is replaced")
  assert.deepStrictEqual(after.days["2026-12-02"], days["2026-12-02"], "the other days are left alone")
  assert.strictEqual(after.requestSeq, 5)
  assert.strictEqual(after.goalSeconds, 7200)
  assert.strictEqual(fs.statSync(mirror).mode & 0o777, 0o644)

  const empty = { total: 0, apps: {}, notified: 0, goalAnnounced: false }
  assert.strictEqual(set("2026-12-04", empty).status, 0, "a day that was not there is added")
  assert.deepStrictEqual(readJson(mirror).days["2026-12-04"], empty)
})

test("set-day refuses anything that is not a day of screen time", () => {
  freshHome()
  const state = path.join(scratch, "state")
  const mirror = path.join(state, "ledger.json")
  fs.mkdirSync(state, { recursive: true })
  writeJson(mirror, { version: 1, days: { "2026-12-03": { total: 3600, apps: { firefox: 3600 } } } })
  const before = readJson(mirror)
  const set = (day, record) => bash(
    'MIRROR="$TEST_MIRROR" STATE_DIR="$TEST_STATE" HOME="$TEST_HOME" set_day_record "$1" "$2"',
    { TEST_MIRROR: mirror, TEST_STATE: state, TEST_HOME: home }, [day, record])

  const good = { total: 8100, apps: { firefox: 6000, code: 2100 }, notified: 4, goalAnnounced: true }
  const day = (changes) => JSON.stringify(Object.assign({}, good, changes))
  const bad = [
    "{}", "[]", "null", "5", "{not json", "",
    day({ apps: { firefox: 6000 } }),                    // the apps do not add up to the total
    day({ total: -1, apps: {} }),
    day({ total: 86401, apps: { firefox: 86401 } }),     // more than a day has
    day({ total: 10.5, apps: { firefox: 10.5 } }),
    day({ total: 10, apps: { firefox: -10 } }),
    day({ total: 10, apps: { firefox: "10" } }),
    day({ total: 10, apps: [] }),
    day({ notified: -1 }),
    day({ notified: 0.5 }),
    day({ goalAnnounced: "no" }),
    JSON.stringify({ total: 10, apps: { firefox: 10 }, notified: 0 }),
    day({ extra: 1 })
  ]
  for (const record of bad) {
    const result = set("2026-12-03", record)
    assert.notStrictEqual(result.status, 0, "accepted " + record)
    assert.ok(/^omarchy-screentime-lock: set-day:/.test(result.stderr), result.stderr)
  }
  const goodJson = JSON.stringify(good)
  for (const key of ["today", "2026-12-3", "", "2026-12-03; rm -rf /", "$(date)", "2026-12-03 extra", "2026/12/03"]) {
    const result = set(key, goodJson)
    assert.notStrictEqual(result.status, 0, "accepted the day " + JSON.stringify(key))
  }
  assert.deepStrictEqual(readJson(mirror), before, "nothing was written")
})

test("set-day starts the copy from the user's ledger when there is none", () => {
  freshHome()
  const state = path.join(scratch, "state")
  const mirror = path.join(state, "ledger.json")
  fs.mkdirSync(state, { recursive: true })
  writeJson(ledger, { version: 1, goalSeconds: 7200, days: { "2026-12-02": { total: 900, apps: { firefox: 900 } } } })
  fs.rmSync(mirror, { force: true })
  const set = () => bash('MIRROR="$TEST_MIRROR" STATE_DIR="$TEST_STATE" HOME="$TEST_HOME" set_day_record "$1" "$2"',
    { TEST_MIRROR: mirror, TEST_STATE: state, TEST_HOME: home },
    ["2026-12-03", JSON.stringify({ total: 60, apps: { firefox: 60 }, notified: 0, goalAnnounced: false })])

  const result = set()
  assert.strictEqual(result.status, 0, result.stderr)
  const after = readJson(mirror)
  assert.strictEqual(after.days["2026-12-03"].total, 60)
  assert.strictEqual(after.days["2026-12-02"].total, 900, "the rest of the ledger came along")

  // No ledger anywhere: there is nothing to update.
  freshHome()
  fs.rmSync(mirror)
  const none = set()
  assert.notStrictEqual(none.status, 0)
  assert.ok(/no ledger/.test(none.stderr), none.stderr)
  assert.ok(!fs.existsSync(mirror))
})

test("is_ledger accepts a ledger and nothing else", () => {
  const good = path.join(scratch, "good.json")
  writeJson(good, { version: 1, days: {} })
  assert.strictEqual(bash('is_ledger "$TEST_FILE"', { TEST_FILE: good }).status, 0)
  for (const junk of ["[]", "{}", '"text"', "{"]) {
    writeJson(good, junk)
    assert.notStrictEqual(bash('is_ledger "$FILE"', { FILE: good }).status, 0, "accepted " + junk)
  }
})

test("the root-only commands refuse to run as an ordinary user", () => {
  if (process.getuid && process.getuid() === 0) {
    console.log("     (skipped: running as root)")
    return
  }
  for (const command of ["install", "uninstall", "guard", "set-day"]) {
    const result = spawnSync("bash", [helperPath, command], { encoding: "utf8" })
    assert.notStrictEqual(result.status, 0, command + " ran without root")
    assert.ok(/must run as root/.test(result.stderr), command + ": " + result.stderr)
  }
})

test("an unknown command prints the usage and fails", () => {
  const result = spawnSync("bash", [helperPath, "frobnicate"], { encoding: "utf8" })
  assert.strictEqual(result.status, 1)
  assert.ok(result.stderr.includes("Usage: omarchy-screentime-lock"))
})

fs.rmSync(scratch, { recursive: true, force: true })
if (failures > 0) {
  console.log("\n" + failures + " failing")
  process.exit(1)
}
console.log("\nall passing")

// The `screentime-set` command: the day it makes up, what it does with a
// ledger with and without a tracker to take its request, and the tracker
// function that applies the request.
//   node tests/set.test.js
// Needs bash and jq, which is what the command itself needs.
const assert = require("assert")
const fs = require("fs")
const os = require("os")
const path = require("path")
const vm = require("vm")
const { execFileSync, spawn, spawnSync } = require("child_process")

const root = path.join(__dirname, "..")
const commandPath = path.join(root, "bin", "screentime-set")
const command = fs.readFileSync(commandPath, "utf8")

// Everything up to the dispatch, so the functions can be sourced.
const definitions = command.slice(0, command.indexOf("case ${1:-} in"))
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "screentime-set-"))
const lib = path.join(scratch, "lib.sh")
fs.writeFileSync(lib, definitions)

const now = new Date()
const pad = (n) => String(n).padStart(2, "0")
const today = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate())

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

// Sources the command's functions, then runs `script` with them in scope and
// "$@" set to `args`.
function bash(script, env, args) {
  const result = spawnSync("bash", ["-c", 'source "$LIB"; ' + script, "bash"].concat(args || []), {
    env: Object.assign({}, process.env, { LIB: lib }, env || {}),
    encoding: "utf8"
  })
  if (result.error) throw result.error
  return result
}

function invent(total, tmpl, pick, seed, goal) {
  const result = bash('invent_day "$1" "$2" "$3" "$4" "$5"',
    { NOTIFY_EVERY: "1800" }, [String(total), JSON.stringify(tmpl), JSON.stringify(pick), String(goal || 7200), String(seed)])
  assert.strictEqual(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

// A day is a total, apps that add up to it in whole positive seconds, and the
// reminders that go with the total.
function assertDay(day, total, goal) {
  const apps = Object.values(day.apps)
  assert.strictEqual(day.total, total)
  assert.strictEqual(apps.reduce((a, b) => a + b, 0), total, "the apps add up to the total")
  for (const seconds of apps) {
    assert.ok(Number.isInteger(seconds) && seconds > 0, "a whole, positive number of seconds: " + seconds)
  }
  assert.deepStrictEqual(Object.keys(day).sort(), ["apps", "goalAnnounced", "notified", "total"])
  assert.strictEqual(day.notified, Math.floor(total / 1800))
  assert.strictEqual(day.goalAnnounced, total >= (goal || 7200))
}

const RANKED = { firefox: 5400, kitty: 300, code: 120, thunar: 60 }
const MANY = {}
for (let i = 0; i < 20; i++) MANY["app" + i] = 20 - i

test("the apps add up to the total, whatever the total", () => {
  for (const total of [1, 19, 20, 59, 60, 61, 600, 3599, 7200, 86399, 86400]) {
    for (const seed of [1, 2, 3, 4, 5]) {
      assertDay(invent(total, RANKED, [], seed), total)
    }
  }
})

test("the app that was used most stays the one that was used most", () => {
  for (let seed = 1; seed <= 25; seed++) {
    const day = invent(7200, RANKED, [], seed)
    assert.strictEqual(Object.keys(day.apps).sort().join(","), "code,firefox,kitty,thunar")
    const top = Math.max(...Object.values(day.apps))
    assert.strictEqual(day.apps.firefox, top, "seed " + seed + ": " + JSON.stringify(day.apps))
    assert.ok(day.apps.firefox > 3000, "seed " + seed + ": the top app keeps most of the day")
    // A day of the same shape, scaled: the order of the rest is kept too.
    assert.ok(day.apps.kitty > day.apps.code && day.apps.code > day.apps.thunar, "seed " + seed)
  }
})

test("a short day has few apps in it", () => {
  assert.strictEqual(Object.keys(invent(10, MANY, [], 1).apps).length, 1)
  assert.strictEqual(Object.keys(invent(60, MANY, [], 1).apps).length, 1)
  assert.ok(Object.keys(invent(300, MANY, [], 1).apps).length <= 3)
  assert.ok(Object.keys(invent(900, MANY, [], 1).apps).length <= 8)
  assert.strictEqual(Object.keys(invent(86400, MANY, [], 1).apps).length, 20)
  // The apps that are dropped are the ones that were used least.
  assert.deepStrictEqual(Object.keys(invent(300, MANY, [], 1).apps), ["app0", "app1"])
})

test("the same seed gives the same day, another seed another", () => {
  const a = invent(7200, RANKED, [], 11)
  assert.deepStrictEqual(invent(7200, RANKED, [], 11), a)
  assert.notDeepStrictEqual(invent(7200, RANKED, [], 12), a)
})

test("with nothing recorded, the apps given are the ones used", () => {
  const pick = ["firefox", "kitty", "code", "discord", "thunar", "spotify"]
  const day = invent(7200, {}, pick, 9)
  assertDay(day, 7200)
  assert.deepStrictEqual(Object.keys(day.apps).sort(), pick.slice().sort())
  assert.strictEqual(day.apps.firefox, Math.max(...Object.values(day.apps)), "the first one leads")
  // A short day uses only the first few.
  const short = invent(600, {}, pick, 9)
  assertDay(short, 600)
  assert.deepStrictEqual(Object.keys(short.apps), ["firefox", "kitty"])
  assertDay(invent(120, {}, pick, 9), 120)
  assert.strictEqual(Object.keys(invent(120, {}, pick, 9).apps).length, 1)
})

test("a day of zero has no apps", () => {
  assert.deepStrictEqual(invent(0, RANKED, ["firefox"], 3), {
    total: 0, apps: {}, notified: 0, goalAnnounced: false
  })
})

test("app ids are whatever the ledger had", () => {
  const odd = { 'a"b': 100, "c\\d": 50, "e f": 20, "g;h": 10, "$(x)": 5 }
  const day = invent(1200, odd, [], 5)
  assertDay(day, 1200)
  assert.deepStrictEqual(Object.keys(day.apps).sort(), Object.keys(odd).sort())
})

test("the times are not all round minutes", () => {
  let round = 0
  for (let seed = 1; seed <= 10; seed++) {
    const day = invent(7200, RANKED, [], seed)
    if (Object.values(day.apps).every((s) => s % 60 === 0)) round++
  }
  assert.strictEqual(round, 0)
})

// ------------------------------------------------------------------ the command

const dataDir = (home) => path.join(home, ".local", "state", "omarchy", "screentime")
const ledgerPath = (home) => path.join(dataDir(home), "ledger.json")
const requestPath = (home) => path.join(dataDir(home), "request.json")
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"))

function fixture() {
  return {
    version: 1,
    goalSeconds: 7200,
    placement: "right",
    setupDone: true,
    requestSeq: 0,
    days: {
      "2026-12-02": { total: 9000, apps: { firefox: 6000, kitty: 3000 }, notified: 5, goalAnnounced: true },
      "2026-12-03": { total: 3600, apps: { firefox: 2400, code: 900, kitty: 300 }, notified: 2, goalAnnounced: false }
    }
  }
}

function freshHome(ledger) {
  const home = fs.mkdtempSync(path.join(scratch, "home-"))
  fs.mkdirSync(dataDir(home), { recursive: true })
  if (ledger) fs.writeFileSync(ledgerPath(home), JSON.stringify(ledger, null, 2) + "\n", { mode: 0o600 })
  return home
}

// The command's main with a fixed idea of the world, so that the tests do
// not depend on what is running on the machine they run on: `tracker` says
// whether a tracker process is there to answer, and with `lock` the lock
// helper is run in place of the root step.
function runMain(home, args, options) {
  const opts = options || {}
  const env = { HOME: home, SCREENTIME_SET_WAIT: opts.wait || "3" }
  let script = "shell_running() { return " + (opts.tracker ? 0 : 1) + "; };"
  if (opts.lock) {
    env.FAKE = opts.lock.helper
    env.RECORD = opts.lock.record
    script += ' HELPER="$FAKE"; run_root() { "$@"; };'
  }
  return bash(script + ' main "$@"', env, args)
}

// A stand-in for the installed lock helper: `status` says what the test
// wants, and `set-day` writes down the record it was given.
function fakeHelper(status, setDay) {
  const file = path.join(scratch, "helper-" + status + "-" + (setDay || "none"))
  const branch = setDay === true ? '  set-day) printf "%s" "$3" >"$RECORD"; echo ok ;;\n'
    : setDay === "fail" ? "  set-day) exit 1 ;;\n" : ""
  fs.writeFileSync(file, "#!/bin/bash\ncase ${1:-} in\n  status) echo " + status + " ;;\n" + branch + "esac\n")
  fs.chmodSync(file, 0o755)
  return file
}

function locked(status, setDay, home, minutes) {
  const lock = { helper: fakeHelper(status, setDay), record: path.join(scratch, "helper-record.json") }
  fs.rmSync(lock.record, { force: true })
  const result = runMain(home, [String(minutes)], { lock })
  return { result, record: fs.existsSync(lock.record) ? readJson(lock.record) : null }
}

test("the command is executable and takes nothing but minutes", () => {
  assert.ok(fs.statSync(commandPath).mode & 0o111, "bin/screentime-set is not executable")
  execFileSync("bash", ["-n", commandPath])
  assert.ok(!/\beval\b|\bbash -c\b|\bsh -c\b/.test(command), "the command shells out through a string")

  const home = freshHome(fixture())
  const direct = (args) => spawnSync("bash", [commandPath].concat(args), {
    env: Object.assign({}, process.env, { HOME: home }), encoding: "utf8"
  })
  for (const bad of ["abc", "-5", "1e3", "12 3", "", "1441", "0x10", "5m"]) {
    const result = direct([bad])
    assert.notStrictEqual(result.status, 0, "accepted " + JSON.stringify(bad))
    assert.ok(/^screentime-set: /.test(result.stderr), result.stderr)
  }
  assert.strictEqual(direct([]).status, 2, "no argument is a usage error")
  assert.ok(/Usage: screentime-set <minutes>/.test(direct([]).stderr))
  assert.strictEqual(direct(["--help"]).status, 0)

  assert.strictEqual(runMain(home, ["90.5"]).status, 0)
  assert.strictEqual(readJson(ledgerPath(home)).days[today].total, 5430, "half a minute is half a minute")
  assert.strictEqual(runMain(home, ["1440"]).status, 0, "a whole day is a day")
  assert.strictEqual(readJson(ledgerPath(home)).days[today].total, 86400)
})

test("without a tracker it writes the request, then the ledger", () => {
  const before = fixture()
  const home = freshHome(before)
  const result = runMain(home, ["135"])
  assert.strictEqual(result.status, 0, result.stderr)
  assert.ok(new RegExp("Today \\(" + today + "\\) is now 2h 15m\\.").test(result.stdout), result.stdout)
  assert.ok(/not running/.test(result.stdout), result.stdout)

  const ledger = readJson(ledgerPath(home))
  const day = ledger.days[today]
  assertDay(day, 8100)
  // Nothing was recorded today, so the last day with apps sets the ranking.
  assert.deepStrictEqual(Object.keys(day.apps).sort(), ["code", "firefox", "kitty"])
  assert.strictEqual(day.apps.firefox, Math.max(...Object.values(day.apps)))
  assert.ok(/firefox\t1h/.test(result.stdout), result.stdout)

  // The request is what the ledger now holds, applied once.
  const request = readJson(requestPath(home))
  assert.deepStrictEqual(request.setToday, day)
  assert.strictEqual(ledger.requestSeq, request.seq)
  assert.ok(Number.isSafeInteger(request.seq) && request.seq > 0)

  // Everything else is as it was, and the previous ledger is kept.
  assert.deepStrictEqual(ledger.days["2026-12-02"], before.days["2026-12-02"])
  assert.deepStrictEqual(ledger.days["2026-12-03"], before.days["2026-12-03"])
  assert.strictEqual(ledger.goalSeconds, 7200)
  assert.strictEqual(ledger.placement, "right")
  assert.deepStrictEqual(readJson(ledgerPath(home) + ".bak"), before)
  assert.strictEqual(fs.statSync(ledgerPath(home)).mode & 0o777, 0o600)
})

test("a day that already has apps keeps them, with new times", () => {
  const ledger = fixture()
  ledger.days[today] = { total: 600, apps: { firefox: 400, kitty: 200 }, notified: 0, goalAnnounced: false }
  const home = freshHome(ledger)
  assert.strictEqual(runMain(home, ["30"]).status, 0)
  const day = readJson(ledgerPath(home)).days[today]
  assertDay(day, 1800)
  assert.deepStrictEqual(Object.keys(day.apps).sort(), ["firefox", "kitty"])
  assert.strictEqual(day.apps.firefox, Math.max(...Object.values(day.apps)))
})

test("a day of zero is emptied", () => {
  const ledger = fixture()
  ledger.days[today] = { total: 600, apps: { firefox: 400, kitty: 200 }, notified: 0, goalAnnounced: false }
  const home = freshHome(ledger)
  const result = runMain(home, ["0"])
  assert.strictEqual(result.status, 0, result.stderr)
  assert.ok(/is now 0m\./.test(result.stdout), result.stdout)
  assert.deepStrictEqual(readJson(ledgerPath(home)).days[today], {
    total: 0, apps: {}, notified: 0, goalAnnounced: false
  })
})

test("with no ledger at all it starts one", () => {
  const home = freshHome(null)
  const result = runMain(home, ["45"])
  assert.strictEqual(result.status, 0, result.stderr)
  const ledger = readJson(ledgerPath(home))
  assert.strictEqual(ledger.version, 1)
  assert.strictEqual(ledger.goalSeconds, 7200)
  assertDay(ledger.days[today], 2700)
  assert.ok(Object.keys(ledger.days[today].apps).length > 0, "a day has apps in it")
})

// Stands in for the tracker: applies the request the way Service.qml does.
function fakeTracker(home) {
  const script = `
    while true; do
      if [[ -f $REQ && -f $LEDGER ]]; then
        seq=$(jq -r '.seq // 0' "$REQ" 2>/dev/null || echo 0)
        last=$(jq -r '.requestSeq // 0' "$LEDGER" 2>/dev/null || echo 0)
        if [[ $(jq -n --argjson a "$seq" --argjson b "$last" '$a > $b') == true ]]; then
          jq --arg day "$TODAY" --argjson rec "$(jq -c '.setToday' "$REQ")" --argjson seq "$seq" \\
            '.days[$day] = $rec | .requestSeq = $seq | .appliedBy = "fake"' "$LEDGER" >"$LEDGER.tmp" \\
            && mv -f -- "$LEDGER.tmp" "$LEDGER"
        fi
      fi
      sleep 0.05
    done`
  return spawn("bash", ["-c", script], {
    env: Object.assign({}, process.env, { REQ: requestPath(home), LEDGER: ledgerPath(home), TODAY: today }),
    stdio: "ignore"
  })
}

test("a tracker that takes the request gets no direct write", () => {
  const home = freshHome(fixture())
  const tracker = fakeTracker(home)
  try {
    const result = runMain(home, ["135"], { wait: "100" })
    assert.strictEqual(result.status, 0, result.stderr)
    assert.ok(!/not running/.test(result.stdout), result.stdout)
    assert.ok(/is now 2h 15m\./.test(result.stdout), result.stdout)
    const ledger = readJson(ledgerPath(home))
    assert.strictEqual(ledger.appliedBy, "fake", "the command wrote over the tracker's ledger")
    assertDay(ledger.days[today], 8100)
  } finally {
    tracker.kill()
  }
})

test("a tracker that does not take the request is reported, and nothing is written", () => {
  const before = fixture()
  const home = freshHome(before)
  const result = runMain(home, ["135"], { tracker: true })
  assert.notStrictEqual(result.status, 0)
  assert.ok(/did not take the request/.test(result.stderr), result.stderr)
  assert.deepStrictEqual(readJson(ledgerPath(home)), before)
  assert.deepStrictEqual(readJson(requestPath(home)).setToday.total, 8100, "the request is left for a newer tracker")
})

test("with the lock in place, its copy of the ledger is changed first, through the root helper", () => {
  const home = freshHome(fixture())
  const { result, record } = locked("locked", true, home, 135)
  assert.strictEqual(result.status, 0, result.stderr)
  assert.ok(/lock is in place/.test(result.stdout), result.stdout)
  const ledger = readJson(ledgerPath(home))
  assertDay(ledger.days[today], 8100)
  assert.deepStrictEqual(record, ledger.days[today], "the helper was given the day that was set")

  // The guard's own check passes for the pair: no day and no app lost time.
  const helper = fs.readFileSync(path.join(root, "lock", "omarchy-screentime-lock"), "utf8")
  const program = helper.slice(helper.indexOf("JQ_LEDGER_OK='") + 14, helper.indexOf("'\n", helper.indexOf("JQ_LEDGER_OK='") + 14))
  const mirror = path.join(scratch, "mirror.json")
  fs.writeFileSync(mirror, JSON.stringify({ days: { [today]: record } }))
  const ok = spawnSync("jq", ["-e", "--slurpfile", "mirror", mirror, program, ledgerPath(home)], { encoding: "utf8" })
  assert.strictEqual(ok.status, 0, "the guard would undo the command: " + ok.stderr)
})

test("with the lock in place, a helper that refuses stops the command", () => {
  const before = fixture()
  const home = freshHome(before)
  const { result, record } = locked("locked", "fail", home, 135)
  assert.notStrictEqual(result.status, 0)
  assert.ok(/was not changed; nothing was set/.test(result.stderr), result.stderr)
  assert.strictEqual(record, null)
  assert.ok(!fs.existsSync(requestPath(home)), "the tracker was told anyway")
  assert.deepStrictEqual(readJson(ledgerPath(home)), before)
})

test("with the lock in place, a helper that is too old stops the command", () => {
  const home = freshHome(fixture())
  const { result } = locked("locked", false, home, 135)
  assert.notStrictEqual(result.status, 0)
  assert.ok(/too old/.test(result.stderr), result.stderr)
  assert.strictEqual(readJson(ledgerPath(home)).days[today], undefined)
})

test("without the lock, the helper is not called", () => {
  const home = freshHome(fixture())
  const { result, record } = locked("unlocked", true, home, 135)
  assert.strictEqual(result.status, 0, result.stderr)
  assert.ok(!/lock is in place/.test(result.stdout), result.stdout)
  assert.strictEqual(record, null)
  assertDay(readJson(ledgerPath(home)).days[today], 8100)
})

// ------------------------------------------------------------------ the tracker

test("the tracker applies the request, and nothing else in it", () => {
  const service = fs.readFileSync(path.join(root, "Service.qml"), "utf8")
  const start = service.indexOf("function applySetToday(")
  assert.ok(start > 0, "Service.qml has no applySetToday()")
  let depth = 0
  let end = -1
  for (let i = service.indexOf("{", start); i < service.length; i++) {
    if (service[i] === "{") depth++
    else if (service[i] === "}" && --depth === 0) { end = i + 1; break }
  }
  const source = service.slice(start, end)

  const modelSource = fs.readFileSync(path.join(root, "Model.js"), "utf8")
    .replace(/^\s*\.pragma\s+library\s*\r?\n/, "")
  const Model = vm.createContext({})
  vm.runInContext(modelSource, Model)

  // The function as Service.qml has it, with the component's own names around it.
  const make = new Function("Model", `
    let ledger = null, dirty = false, revision = 0
    const applySetToday = ${source}
    return {
      applySetToday,
      set ledger(value) { ledger = value },
      get ledger() { return ledger },
      get dirty() { return dirty },
      get revision() { return revision }
    }`)
  const tracker = make(Model)
  const reset = (total) => {
    tracker.ledger = Model.normalizeLedger({
      goalSeconds: 7200,
      days: { [today]: { total: total, apps: { firefox: total }, notified: 1, goalAnnounced: false } }
    })
    return tracker.ledger.days[today]
  }
  const key = Model.dayKey(new Date())
  assert.strictEqual(key, today)

  let record = reset(100)
  assert.strictEqual(tracker.applySetToday({ total: 8100, apps: { firefox: 6000, code: 2100 }, notified: 4, goalAnnounced: true }), true)
  assert.strictEqual(record.total, 8100)
  assert.deepStrictEqual(JSON.parse(JSON.stringify(record.apps)), { firefox: 6000, code: 2100 })
  assert.strictEqual(record.notified, 4)
  assert.strictEqual(record.goalAnnounced, true)
  assert.strictEqual(tracker.dirty, true)
  assert.strictEqual(tracker.revision, 1)

  // The apps it is given replace the old ones; what is not a positive number
  // of seconds is dropped, and the total is never below what is left.
  record = reset(5000)
  tracker.applySetToday({ total: 600, apps: { firefox: 400.4, kitty: -5, code: "x", thunar: 0, vlc: 199.6 } })
  assert.strictEqual(record.total, 600)
  assert.deepStrictEqual(JSON.parse(JSON.stringify(record.apps)), { firefox: 400, vlc: 200 })
  record = reset(10)
  tracker.applySetToday({ total: 100, apps: { firefox: 300 } })
  assert.strictEqual(record.total, 300, "the total is at least what the apps add up to")

  // A day is at most 24 hours, and the reminders never go backwards.
  record = reset(100)
  tracker.applySetToday({ total: 999999, apps: {}, notified: 0 })
  assert.strictEqual(record.total, 86400)
  assert.strictEqual(record.notified, 48)
  assert.strictEqual(record.goalAnnounced, true)
  record = reset(100)
  tracker.applySetToday({ total: 60, apps: { firefox: 60 }, notified: 0 })
  assert.strictEqual(record.notified, 1, "a reminder already sent is not sent again")

  // Anything that is not a day is refused, and changes nothing.
  const revision = tracker.revision
  for (const junk of [null, undefined, 5, "text", [], {}, { total: "abc" }, { total: -1 }, { total: NaN },
    { total: Infinity }, { apps: { firefox: 1 } }]) {
    record = reset(100)
    const before = JSON.stringify(record)
    assert.strictEqual(tracker.applySetToday(junk), false, "accepted " + JSON.stringify(junk))
    assert.strictEqual(JSON.stringify(record), before)
  }
  assert.strictEqual(tracker.revision, revision)
})

fs.rmSync(scratch, { recursive: true, force: true })
if (failures > 0) {
  console.log("\n" + failures + " failing")
  process.exit(1)
}
console.log("\nall passing")

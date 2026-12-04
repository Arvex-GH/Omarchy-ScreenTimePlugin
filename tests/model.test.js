// Model.js is plain JavaScript, so it runs under node as it is:
//   node tests/model.test.js
const assert = require("assert")
const fs = require("fs")
const path = require("path")
const vm = require("vm")

// QML exposes a .js file's top-level names through its import alias; here the
// context object plays that part.
const source = fs.readFileSync(path.join(__dirname, "..", "Model.js"), "utf8")
  .replace(/^\s*\.pragma\s+library\s*\r?\n/, "")
const Model = vm.createContext({})
vm.runInContext(source, Model)

// Values built inside the vm have that context's prototypes, which
// deepStrictEqual refuses to call equal; compare their JSON form instead.
function same(actual, expected, message) {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), expected, message)
}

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

test("day keys round-trip and reject nonsense", () => {
  const date = new Date(2026, 11, 3, 23, 59)
  assert.strictEqual(Model.dayKey(date), "2026-12-03")
  assert.strictEqual(Model.parseDay("2026-12-03").getDate(), 3)
  assert.strictEqual(Model.parseDay("2026-02-30"), null)
  assert.strictEqual(Model.parseDay("2026-13-01"), null)
  assert.strictEqual(Model.parseDay("3/12/2026"), null)
  assert.strictEqual(Model.parseDay(""), null)
  assert.strictEqual(Model.parseDay(null), null)
})

test("shiftDay walks calendar days, across months and years", () => {
  assert.strictEqual(Model.shiftDay("2026-12-03", -1), "2026-12-02")
  assert.strictEqual(Model.shiftDay("2026-12-01", -1), "2026-11-30")
  assert.strictEqual(Model.shiftDay("2026-01-01", -1), "2025-12-31")
  assert.strictEqual(Model.shiftDay("2024-03-01", -1), "2024-02-29")
  assert.strictEqual(Model.shiftDay("2026-12-03", 0), "2026-12-03")
  assert.strictEqual(Model.shiftDay("bad", -1), "bad")
})

test("formatDayLabel reads as a short English date", () => {
  assert.strictEqual(Model.formatDayLabel("2026-12-03"), "Thu, 3 Dec")
  assert.strictEqual(Model.formatDayLabel("2026-01-31"), "Sat, 31 Jan")
})

test("a fresh ledger starts at the two-hour goal", () => {
  const ledger = Model.emptyLedger()
  assert.strictEqual(ledger.goalSeconds, 7200)
  assert.strictEqual(ledger.placement, "")
  assert.strictEqual(ledger.setupDone, false)
  assert.strictEqual(ledger.requestSeq, 0)
  same(Object.keys(ledger.days), [])
})

test("normalizeLedger keeps the shape and drops the rest", () => {
  const ledger = Model.normalizeLedger({
    version: 1,
    goalSeconds: "5400",
    placement: "center",
    setupDone: true,
    days: {
      "2026-12-03": { total: 3600, notified: 2, goalAnnounced: false, apps: { firefox: 1800, kitty: -5, ghost: "x" } },
      "2026-12-02": { total: 900, apps: { firefox: 900 } },
      "not-a-day": { total: 5 },
      "2026-12-01": "nope"
    }
  })
  assert.strictEqual(ledger.goalSeconds, 5400)
  assert.strictEqual(ledger.placement, "center")
  assert.strictEqual(ledger.setupDone, true)
  same(Object.keys(ledger.days).sort(), ["2026-12-02", "2026-12-03"])
  assert.strictEqual(ledger.days["2026-12-03"].total, 3600)
  assert.strictEqual(ledger.days["2026-12-03"].notified, 2)
  // An app with no positive time is not an app that was used.
  assert.deepStrictEqual(Object.keys(ledger.days["2026-12-03"].apps), ["firefox"])
})

test("normalizeLedger survives anything on disk", () => {
  for (const junk of [null, 5, "text", [], { days: [] }, { days: { "2026-12-03": [] } }]) {
    const ledger = Model.normalizeLedger(junk)
    assert.strictEqual(ledger.goalSeconds, 7200)
    assert.strictEqual(ledger.placement, "")
    assert.strictEqual(typeof ledger.days, "object")
  }
  assert.strictEqual(Model.normalizeLedger({ placement: "top" }).placement, "")
  // The sequence number of the last request a bar widget left behind is kept,
  // so that request is not applied again; anything else is no request at all.
  assert.strictEqual(Model.normalizeLedger({ requestSeq: 1796331726704000 }).requestSeq, 1796331726704000)
  assert.strictEqual(Model.normalizeLedger({ requestSeq: "x" }).requestSeq, 0)
  assert.strictEqual(Model.normalizeLedger({ requestSeq: -1 }).requestSeq, 0)
  // A goal that is not a number is not a goal: back to the default.
  assert.strictEqual(Model.normalizeLedger({ goalSeconds: -10 }).goalSeconds, 7200)
  assert.strictEqual(Model.normalizeLedger({ goalSeconds: "abc" }).goalSeconds, 7200)
  assert.strictEqual(Model.normalizeLedger({ goalSeconds: 1e9 }).goalSeconds, 43200)
  assert.strictEqual(Model.normalizeLedger({ goalSeconds: 1000 }).goalSeconds, 900)
  assert.strictEqual(Model.normalizeLedger({ goalSeconds: 1100 }).goalSeconds, 900)
  assert.strictEqual(Model.normalizeLedger({ goalSeconds: 1600 }).goalSeconds, 1800)
})

test("clampGoal snaps to quarter hours inside the limits", () => {
  assert.strictEqual(Model.clampGoal(7200), 7200)
  assert.strictEqual(Model.clampGoal(7200 + 449), 7200)
  assert.strictEqual(Model.clampGoal(7200 + 450), 8100)
  assert.strictEqual(Model.clampGoal(0), 900)
  assert.strictEqual(Model.clampGoal(999999), 43200)
  assert.strictEqual(Model.clampGoal("nope"), 7200)
})

test("formatDuration spells hours and minutes", () => {
  assert.strictEqual(Model.formatDuration(0), "0m")
  assert.strictEqual(Model.formatDuration(59), "0m")
  assert.strictEqual(Model.formatDuration(60), "1m")
  assert.strictEqual(Model.formatDuration(5400), "1h 30m")
  assert.strictEqual(Model.formatDuration(7200), "2h")
  assert.strictEqual(Model.formatDuration(7260), "2h 1m")
  assert.strictEqual(Model.formatDuration(-5), "0m")
  assert.strictEqual(Model.formatDuration(5400, (n) => "[" + n + "]"), "[1]h [30]m")
})

test("prettyAppName turns a window class into a name", () => {
  assert.strictEqual(Model.prettyAppName("org.mozilla.firefox"), "Firefox")
  assert.strictEqual(Model.prettyAppName("kitty"), "Kitty")
  assert.strictEqual(Model.prettyAppName("com.mitchellh.ghostty"), "Ghostty")
  assert.strictEqual(Model.prettyAppName("my-app_name"), "My app name")
  assert.strictEqual(Model.prettyAppName("/usr/bin/foo"), "Foo")
  assert.strictEqual(Model.prettyAppName(""), "")
  assert.strictEqual(Model.prettyAppName("..."), "...")
})

test("appRows sorts by time and reports each share", () => {
  const rows = Model.appRows(
    { total: 100, apps: { a: 20, b: 70, c: 10, d: 0 } },
    (id) => id.toUpperCase()
  )
  same(rows.map((r) => r.id), ["b", "a", "c"])
  assert.strictEqual(rows[0].name, "B")
  assert.strictEqual(rows[0].share, 0.7)
  assert.strictEqual(rows[2].share, 0.1)
  same(Model.appRows(null, () => ""), [])
  assert.deepStrictEqual(Model.appRows({ total: 0, apps: { a: 5 } }, () => "a")[0].share, 0)
})

test("appRows breaks ties by name", () => {
  const rows = Model.appRows({ total: 20, apps: { z: 10, a: 10 } }, (id) => id)
  same(rows.map((r) => r.id), ["a", "z"])
})

test("applyFloor raises time that was edited away", () => {
  const ledger = Model.normalizeLedger({
    days: {
      "2026-12-03": { total: 600, apps: { firefox: 600 } },
      "2026-12-02": { total: 900, apps: { firefox: 900 } }
    }
  })
  const changed = Model.applyFloor(ledger, {
    days: {
      "2026-12-03": { total: 3600, apps: { firefox: 1800, kitty: 1800 } },
      "2026-12-01": { total: 300, apps: { kitty: 300 } }
    }
  })
  assert.strictEqual(changed, true)
  assert.strictEqual(ledger.days["2026-12-03"].total, 3600)
  assert.strictEqual(ledger.days["2026-12-03"].apps.firefox, 1800)
  assert.strictEqual(ledger.days["2026-12-03"].apps.kitty, 1800)
  assert.strictEqual(ledger.days["2026-12-01"].total, 300)
  assert.strictEqual(Model.applyFloor(ledger, ledger), false)
  assert.strictEqual(Model.applyFloor(ledger, null), false)
  assert.strictEqual(Model.applyFloor(ledger, { days: "x" }), false)
})

test("applyFloor never lowers what the ledger already has", () => {
  const ledger = Model.normalizeLedger({ days: { "2026-12-03": { total: 5000, apps: { firefox: 5000 } } } })
  const changed = Model.applyFloor(ledger, { days: { "2026-12-03": { total: 100, apps: { firefox: 100 } } } })
  assert.strictEqual(changed, false)
  assert.strictEqual(ledger.days["2026-12-03"].total, 5000)
})

test("pruneDays keeps the newest days", () => {
  const ledger = Model.emptyLedger()
  for (let day = 1; day <= 10; day++) {
    ledger.days["2026-12-" + Model.pad2(day)] = Model.emptyDay()
  }
  Model.pruneDays(ledger, 3)
  same(Object.keys(ledger.days), ["2026-12-08", "2026-12-09", "2026-12-10"])
  same(Model.sortedDayKeys(ledger), ["2026-12-10", "2026-12-09", "2026-12-08"])
})

test("placement choices map to bar sections", () => {
  same(Model.SECTIONS, { left: "left", center: "centerEnd", right: "right" })
})

if (failures > 0) {
  console.log("\n" + failures + " failing")
  process.exit(1)
}
console.log("\nall passing")

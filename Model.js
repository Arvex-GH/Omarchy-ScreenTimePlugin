.pragma library

// Pure helpers shared by Service.qml, BarWidget.qml and Window.qml. Nothing in
// here touches a QML object, so the same file runs under node for the tests in
// tests/ (which strip the pragma line before evaluating it).

var PLUGIN_ID = "arvex.screentime"
var DEFAULT_GOAL_SECONDS = 7200   // 2 h
var GOAL_STEP_SECONDS = 900       // 15 min
var MIN_GOAL_SECONDS = 900        // 15 min
var MAX_GOAL_SECONDS = 43200      // 12 h
var NOTIFY_EVERY_SECONDS = 1800   // every half hour of counted time
var KEEP_DAYS = 90
var IDLE_SECONDS = 60
var DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/

var WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
              "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

// Where a choice from the first-run dialog lands in shell.json's bar layout.
// "center" means beside the clock, which Omarchy keeps in centerEnd so the
// clock itself stays in the middle.
var SECTIONS = { left: "left", center: "centerEnd", right: "right" }

function pad2(n) {
  return (n < 10 ? "0" : "") + n
}

// Local calendar day, the key every record is filed under.
function dayKey(date) {
  return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate())
}

// A day key back to a Date at local midnight, or null when the key is not one.
function parseDay(key) {
  if (!DAY_KEY_RE.test(String(key || ""))) return null
  var parts = String(key).split("-")
  var date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
  if (isNaN(date.getTime())) return null
  if (dayKey(date) !== String(key)) return null
  return date
}

// `delta` calendar days from `key`; the date arithmetic is DST-safe because it
// works on the calendar fields, not on milliseconds.
function shiftDay(key, delta) {
  var date = parseDay(key)
  if (!date) return String(key || "")
  date.setDate(date.getDate() + Number(delta) || 0)
  return dayKey(date)
}

// "Mon, 1 Dec"
function formatDayLabel(key) {
  var date = parseDay(key)
  if (!date) return String(key || "")
  return WEEKDAYS[date.getDay()] + ", " + date.getDate() + " " + MONTHS[date.getMonth()]
}

function num(value, fallback) {
  var n = Number(value)
  return (isFinite(n) && n >= 0) ? n : fallback
}

function emptyDay() {
  return { total: 0, apps: {}, notified: 0, goalAnnounced: false }
}

function emptyLedger() {
  return {
    version: 1,
    goalSeconds: DEFAULT_GOAL_SECONDS,
    placement: "",
    setupDone: false,
    // The newest request a bar widget left in request.json that was applied.
    // Keeping it here means a request is applied once, and a file left over
    // from a crash is not applied again after a restart.
    requestSeq: 0,
    days: {}
  }
}

function clampGoal(value) {
  var stepped = Math.round(num(value, DEFAULT_GOAL_SECONDS) / GOAL_STEP_SECONDS) * GOAL_STEP_SECONDS
  return Math.max(MIN_GOAL_SECONDS, Math.min(MAX_GOAL_SECONDS, stepped))
}

// Anything read from disk is untrusted: keep the shape, drop the rest.
function normalizeLedger(parsed) {
  var out = emptyLedger()
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out
  out.goalSeconds = clampGoal(parsed.goalSeconds)
  var placement = String(parsed.placement || "")
  out.placement = Object.prototype.hasOwnProperty.call(SECTIONS, placement) ? placement : ""
  out.setupDone = parsed.setupDone === true
  out.requestSeq = num(parsed.requestSeq, 0)
  var days = parsed.days
  if (!days || typeof days !== "object" || Array.isArray(days)) return out
  for (var key in days) {
    if (!parseDay(key)) continue
    var src = days[key]
    if (!src || typeof src !== "object" || Array.isArray(src)) continue
    var day = emptyDay()
    day.total = num(src.total, 0)
    day.notified = num(src.notified, 0)
    day.goalAnnounced = src.goalAnnounced === true
    var apps = src.apps
    if (apps && typeof apps === "object" && !Array.isArray(apps)) {
      for (var id in apps) {
        var seconds = num(apps[id], 0)
        if (seconds > 0) day.apps[String(id)] = seconds
      }
    }
    out.days[key] = day
  }
  return out
}

// The root guard keeps a copy of the ledger that the user cannot edit, and the
// tracker reads it as a floor: time that was edited out of the user's copy
// comes back from it. Returns true when anything was raised.
function applyFloor(ledger, floor) {
  if (!floor || typeof floor !== "object" || Array.isArray(floor)) return false
  var days = floor.days
  if (!days || typeof days !== "object" || Array.isArray(days)) return false
  var changed = false
  for (var key in days) {
    if (!parseDay(key)) continue
    var kept = days[key]
    if (!kept || typeof kept !== "object" || Array.isArray(kept)) continue
    var keptTotal = num(kept.total, 0)
    var keptApps = (kept.apps && typeof kept.apps === "object" && !Array.isArray(kept.apps))
      ? kept.apps : {}
    var day = ledger.days[key]
    if (!day) {
      if (keptTotal <= 0) continue
      day = dayRecord(ledger, key)
      changed = true
    }
    if (keptTotal > day.total) {
      day.total = keptTotal
      changed = true
    }
    for (var id in keptApps) {
      var seconds = num(keptApps[id], 0)
      if (seconds > (day.apps[id] || 0)) {
        day.apps[id] = seconds
        changed = true
      }
    }
  }
  return changed
}

function dayRecord(ledger, key) {
  if (!ledger.days[key]) ledger.days[key] = emptyDay()
  return ledger.days[key]
}

// Keep the newest `keep` days so the file stays small.
function pruneDays(ledger, keep) {
  var keys = Object.keys(ledger.days).sort()
  while (keys.length > keep) delete ledger.days[keys.shift()]
}

// Newest first.
function sortedDayKeys(ledger) {
  if (!ledger || !ledger.days) return []
  return Object.keys(ledger.days).sort().reverse()
}

// "1h 23m", "45m", "0m". `fmt` writes the digits in the user's locale.
function formatDuration(seconds, fmt) {
  var f = typeof fmt === "function" ? fmt : String
  var minutes = Math.floor(num(seconds, 0) / 60)
  var h = Math.floor(minutes / 60)
  var m = minutes % 60
  if (h > 0 && m > 0) return f(h) + "h " + f(m) + "m"
  if (h > 0) return f(h) + "h"
  return f(m) + "m"
}

// The last segment of a window class, as a name to show when no desktop entry
// claims it: "org.mozilla.firefox" reads as "Firefox".
function prettyAppName(appId) {
  var id = String(appId || "")
  if (id === "") return ""
  var tail = id
  var slash = id.lastIndexOf("/")
  if (slash >= 0) tail = id.slice(slash + 1)
  var dot = tail.lastIndexOf(".")
  if (dot > 0 && dot < tail.length - 1) tail = tail.slice(dot + 1)
  tail = tail.replace(/[-_]+/g, " ").replace(/^\s+|\s+$/g, "")
  if (tail === "") return id
  return tail.charAt(0).toUpperCase() + tail.slice(1)
}

// One row per app, longest first. `nameFor` turns an app id into a label.
function appRows(record, nameFor) {
  var rows = []
  if (!record || !record.apps) return rows
  var total = num(record.total, 0)
  for (var id in record.apps) {
    var seconds = num(record.apps[id], 0)
    if (seconds <= 0) continue
    rows.push({
      id: id,
      name: typeof nameFor === "function" ? String(nameFor(id)) : id,
      seconds: seconds,
      share: total > 0 ? Math.min(1, seconds / total) : 0
    })
  }
  rows.sort(function(a, b) {
    if (b.seconds !== a.seconds) return b.seconds - a.seconds
    return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0)
  })
  return rows
}

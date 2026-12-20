// FoodLog backend — pure logic, no Google APIs.
//
// Runs in two places:
//   * Google Apps Script (V8), as a second file next to Code.js. Top-level
//     declarations are global there, so Code.js calls these directly.
//   * Node, for unit tests (tests/js/core.test.js), via the module.exports
//     guard at the bottom (Apps Script has no `module`, so the guard is skipped).

// Column order of the `meals` sheet. Append new columns at the END only:
// existing sheets are matched by header name, but appending keeps old exports
// readable by position too.
var FOODLOG_HEADERS = [
  "id",
  "meal_time",
  "utc_offset",
  "logged_at",
  "updated_at",
  "deleted_at",
  "meal_type",
  "description",
  "notes",
  "made_by",
  "bolus_u", // her bolus in units, as she entered it ("3.2")
  "menucontrol_items",
  "app_version",
  "carbs_g", // her carb estimate in grams: "45" or a range "40-50"
  // reserved: not asked for in the UI (see DiabetesControl/FOODLOG.md §4)
  "carb_confidence",
  "portion",
  "tags",
  "prebolus_min",
  "activity_after",
  // "how it went", filled in later from the Diario
  "outcome", // "" | "low" | "ok" | "high"
  "outcome_note",
  "outcome_at",
];

var OUTCOMES = ["", "low", "ok", "high"];
var AMOUNT_RE = /^\d+(\.\d+)?(-\d+(\.\d+)?)?$/;
var AMOUNT_MAX = { carbs_g: 400, bolus_u: 40 };

// "" or a positive amount / range "lo-hi" with lo <= hi <= max. Returns error or null.
function checkAmount(name, v) {
  if (v === undefined || v === null || v === "") return null;
  var s = String(v);
  if (!AMOUNT_RE.test(s)) return "invalid " + name;
  var parts = s.split("-").map(Number);
  if (parts[0] <= 0 || parts[parts.length - 1] > AMOUNT_MAX[name] || parts[0] > parts[parts.length - 1])
    return name + " out of range";
  return null;
}

var MEAL_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
var UTC_OFFSET_RE = /^[+-]\d{2}:\d{2}$/;
var ID_RE = /^[A-Za-z0-9-]{8,64}$/;
var MAX_TEXT = 2000;

// Returns an error string, or null if the entry is acceptable.
function validateEntry(entry) {
  if (!entry || typeof entry !== "object") return "entry missing";
  if (typeof entry.id !== "string" || !ID_RE.test(entry.id)) return "invalid id";
  if (typeof entry.description !== "string" || entry.description.trim() === "")
    return "description required";
  if (typeof entry.meal_time !== "string" || !MEAL_TIME_RE.test(entry.meal_time))
    return "invalid meal_time (expected YYYY-MM-DDTHH:MM)";
  if (entry.utc_offset != null && entry.utc_offset !== "" && !UTC_OFFSET_RE.test(entry.utc_offset))
    return "invalid utc_offset (expected +HH:MM)";
  if (typeof entry.updated_at !== "string" || entry.updated_at === "")
    return "updated_at required";
  var amountErr = checkAmount("carbs_g", entry.carbs_g) || checkAmount("bolus_u", entry.bolus_u);
  if (amountErr) return amountErr;
  if (entry.outcome != null && OUTCOMES.indexOf(String(entry.outcome)) === -1) return "invalid outcome";
  for (var i = 0; i < FOODLOG_HEADERS.length; i++) {
    var v = entry[FOODLOG_HEADERS[i]];
    if (typeof v === "string" && v.length > MAX_TEXT) return FOODLOG_HEADERS[i] + " too long";
  }
  return null;
}

// Every cell is stored as text (the sheet is formatted "@"), so Sheets never
// turns "2026-12-20T19:42" into a Date or "1.5" into a locale number.
function cellText(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function entryToRow(entry, headers) {
  return headers.map(function (h) {
    return cellText(entry[h]);
  });
}

function rowToEntry(row, headers) {
  var e = {};
  for (var i = 0; i < headers.length; i++) {
    var v = row[i];
    e[headers[i]] = v === undefined || v === null ? "" : String(v);
  }
  return e;
}

// values: 2D array incl. header row. Returns 0-based index into values, or -1.
function findRowIndex(values, headers, id) {
  var col = headers.indexOf("id");
  for (var r = 1; r < values.length; r++) {
    if (String(values[r][col]) === id) return r;
  }
  return -1;
}

// Decide what to store when `incoming` arrives for an id that may exist.
// Last write wins by updated_at, so a stale replay from the phone's offline
// queue can't overwrite a newer edit. ISO strings in the same format compare
// correctly as strings.
// Returns {action: "insert"|"update"|"skip", entry}.
function mergeEntry(existing, incoming, nowIso) {
  if (!existing) {
    var created = Object.assign({}, incoming);
    if (!created.logged_at) created.logged_at = nowIso;
    return { action: "insert", entry: created };
  }
  if (existing.updated_at && incoming.updated_at <= existing.updated_at) {
    return { action: "skip", entry: existing };
  }
  var merged = Object.assign({}, existing, incoming);
  merged.logged_at = existing.logged_at || incoming.logged_at || nowIso; // creation time is immutable
  return { action: "update", entry: merged };
}

// Headers actually present in the sheet, extended with any FOODLOG_HEADERS
// missing from it (new columns appended at the end).
function reconcileHeaders(existingHeaders) {
  var out = (existingHeaders || []).map(String).filter(function (h) {
    return h !== "";
  });
  FOODLOG_HEADERS.forEach(function (h) {
    if (out.indexOf(h) === -1) out.push(h);
  });
  return out;
}

function listEntries(values, headers, includeDeleted) {
  var out = [];
  for (var r = 1; r < values.length; r++) {
    var e = rowToEntry(values[r], headers);
    if (!e.id) continue;
    if (!includeDeleted && e.deleted_at) continue;
    out.push(e);
  }
  out.sort(function (a, b) {
    return a.meal_time < b.meal_time ? 1 : a.meal_time > b.meal_time ? -1 : 0;
  });
  return out;
}

// Parse and authenticate a POST body. Returns {error} or {req}.
function parseRequest(body, expectedToken) {
  if (!expectedToken) return { error: "server not configured: set TOKEN script property" };
  var req;
  try {
    req = JSON.parse(body || "");
  } catch (err) {
    return { error: "body is not JSON" };
  }
  if (!req || typeof req !== "object") return { error: "body is not an object" };
  if (req.token !== expectedToken) return { error: "unauthorized" };
  if (["ping", "list", "upsert", "delete"].indexOf(req.action) === -1)
    return { error: "unknown action" };
  return { req: req };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    FOODLOG_HEADERS: FOODLOG_HEADERS,
    OUTCOMES: OUTCOMES,
    validateEntry: validateEntry,
    entryToRow: entryToRow,
    rowToEntry: rowToEntry,
    findRowIndex: findRowIndex,
    mergeEntry: mergeEntry,
    reconcileHeaders: reconcileHeaders,
    listEntries: listEntries,
    parseRequest: parseRequest,
  };
}

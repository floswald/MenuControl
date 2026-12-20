// FoodLog backend — Google Apps Script web app bound to the "FoodLog" Sheet.
// Setup and deployment: see backend/README.md.
//
// Every request is a POST with Content-Type text/plain and a JSON body
// (text/plain avoids a CORS preflight, which Apps Script cannot answer):
//   {"token": "...", "action": "ping"}
//   {"token": "...", "action": "list"}                     -> {ok, entries:[...]}
//   {"token": "...", "action": "upsert", "entry": {...}}   -> {ok, result:"insert"|"update"|"skip"}
//   {"token": "...", "action": "delete", "id": "...", "updated_at": "..."}
// The token travels in the body, never in the URL, so it stays out of logs.
// Pure logic lives in FoodLogCore.js (unit-tested in Node).

var SHEET_NAME = "meals";

function doGet() {
  // No data over GET. Lets you open the URL in a browser to check it is live.
  return json_({ ok: true, service: "foodlog", hint: "use POST" });
}

function doPost(e) {
  var token = PropertiesService.getScriptProperties().getProperty("TOKEN");
  var parsed = parseRequest(e && e.postData ? e.postData.contents : "", token);
  if (parsed.error) return json_({ ok: false, error: parsed.error });
  var req = parsed.req;

  if (req.action === "ping") return json_({ ok: true, now: new Date().toISOString() });

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return json_({ ok: false, error: "busy, retry" });
  try {
    var sheet = getSheet_();
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
    var values = sheet.getDataRange().getValues();

    if (req.action === "list") {
      return json_({ ok: true, entries: listEntries(values, headers, !!req.include_deleted) });
    }

    var nowIso = new Date().toISOString();
    var incoming;
    if (req.action === "upsert") {
      incoming = req.entry;
      var err = validateEntry(incoming);
      // rejected: true marks a problem with THIS entry (client may set it aside);
      // every other error means "keep the queue and retry later".
      if (err) return json_({ ok: false, error: err, rejected: true });
    } else {
      // delete = soft delete (tombstone), so the analysis keeps an audit trail
      // and offline replicas learn about the deletion on their next list.
      if (typeof req.id !== "string" || typeof req.updated_at !== "string")
        return json_({ ok: false, error: "id and updated_at required", rejected: true });
      incoming = { id: req.id, deleted_at: req.updated_at, updated_at: req.updated_at };
    }

    var rowIdx = findRowIndex(values, headers, incoming.id);
    var existing = rowIdx >= 0 ? rowToEntry(values[rowIdx], headers) : null;
    if (!existing && req.action === "delete") return json_({ ok: true, result: "missing" });

    var merged = mergeEntry(existing, incoming, nowIso);
    if (merged.action === "skip") return json_({ ok: true, result: "skip" });

    var row = entryToRow(merged.entry, headers);
    var target =
      merged.action === "insert"
        ? sheet.getRange(sheet.getLastRow() + 1, 1, 1, headers.length)
        : sheet.getRange(rowIdx + 1, 1, 1, headers.length);
    target.setNumberFormat("@").setValues([row]);
    return json_({ ok: true, result: merged.action });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// Get (or create) the meals sheet, and make sure every FOODLOG_HEADERS column exists.
function getSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
  var lastCol = sheet.getLastColumn();
  var current = lastCol > 0 ? sheet.getRange(1, 1, 1, lastCol).getValues()[0] : [];
  var wanted = reconcileHeaders(current);
  if (wanted.length !== current.length || wanted.some(function (h, i) { return h !== String(current[i]); })) {
    sheet.getRange(1, 1, 1, wanted.length).setNumberFormat("@").setValues([wanted]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// Run once from the editor (Run → setup) to create the sheet and headers.
function setup() {
  getSheet_();
}

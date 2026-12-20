const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../../backend/apps-script/FoodLogCore.js");

const H = core.FOODLOG_HEADERS;
const base = () => ({
  id: "0b6f3c2e-1111-4a2b-9c3d-123456789abc",
  meal_time: "2026-12-20T19:42",
  utc_offset: "+01:00",
  updated_at: "2026-12-20T18:45:00.000Z",
  description: "gratin di patate del nonno",
});

test("validateEntry accepts minimal entry", () => {
  assert.equal(core.validateEntry(base()), null);
});

test("validateEntry rejects missing or blank description", () => {
  assert.match(core.validateEntry({ ...base(), description: "   " }), /description/);
  const e = base();
  delete e.description;
  assert.match(core.validateEntry(e), /description/);
});

test("validateEntry rejects bad meal_time, offset, id, updated_at", () => {
  assert.match(core.validateEntry({ ...base(), meal_time: "20/12/2026 19:42" }), /meal_time/);
  assert.match(core.validateEntry({ ...base(), utc_offset: "CET" }), /utc_offset/);
  assert.match(core.validateEntry({ ...base(), id: "x" }), /id/);
  assert.match(core.validateEntry({ ...base(), updated_at: "" }), /updated_at/);
  assert.match(core.validateEntry({ ...base(), notes: "a".repeat(3000) }), /notes too long/);
  assert.match(core.validateEntry(null), /entry missing/);
});

test("entryToRow / rowToEntry round-trip as text, objects become JSON", () => {
  const e = { ...base(), bolus_u: 1.5, menucontrol_items: [{ name: "Mela", carbs_g: 20 }] };
  const row = core.entryToRow(e, H);
  assert.equal(row.length, H.length);
  assert.ok(row.every((c) => typeof c === "string"));
  const back = core.rowToEntry(row, H);
  assert.equal(back.bolus_u, "1.5");
  assert.deepEqual(JSON.parse(back.menucontrol_items), [{ name: "Mela", carbs_g: 20 }]);
  assert.equal(back.carbs_g, "");
});

test("findRowIndex skips header and finds by id", () => {
  const values = [H, core.entryToRow({ id: "a1234567" }, H), core.entryToRow({ id: "b1234567" }, H)];
  assert.equal(core.findRowIndex(values, H, "b1234567"), 2);
  assert.equal(core.findRowIndex(values, H, "id"), -1);
  assert.equal(core.findRowIndex(values, H, "zzz"), -1);
});

test("mergeEntry inserts new and stamps logged_at", () => {
  const r = core.mergeEntry(null, base(), "NOW");
  assert.equal(r.action, "insert");
  assert.equal(r.entry.logged_at, "NOW");
});

test("mergeEntry: newer update wins, logged_at immutable", () => {
  const existing = { ...base(), logged_at: "2026-12-20T18:45:00.000Z" };
  const incoming = { ...base(), description: "gratin", updated_at: "2026-12-21T08:00:00.000Z", logged_at: "LATER" };
  const r = core.mergeEntry(existing, incoming, "NOW");
  assert.equal(r.action, "update");
  assert.equal(r.entry.description, "gratin");
  assert.equal(r.entry.logged_at, "2026-12-20T18:45:00.000Z");
});

test("mergeEntry: stale or duplicate replay is skipped", () => {
  const existing = { ...base(), updated_at: "2026-12-21T08:00:00.000Z" };
  assert.equal(core.mergeEntry(existing, { ...base(), updated_at: "2026-12-20T00:00:00.000Z" }, "NOW").action, "skip");
  assert.equal(core.mergeEntry(existing, { ...existing }, "NOW").action, "skip");
});

test("mergeEntry: tombstone keeps description", () => {
  const existing = { ...base(), logged_at: "L" };
  const r = core.mergeEntry(existing, { id: existing.id, deleted_at: "2026-12-22T00:00:00Z", updated_at: "2026-12-22T00:00:00Z" }, "NOW");
  assert.equal(r.action, "update");
  assert.equal(r.entry.description, existing.description);
  assert.equal(r.entry.deleted_at, "2026-12-22T00:00:00Z");
});

test("reconcileHeaders: empty sheet gets all headers; extra columns kept, missing appended", () => {
  assert.deepEqual(core.reconcileHeaders([]), H);
  const r = core.reconcileHeaders(["id", "description", "my_extra", ""]);
  assert.deepEqual(r.slice(0, 3), ["id", "description", "my_extra"]);
  assert.equal(r.length, H.length + 1);
});

test("listEntries hides deleted, sorts newest meal first", () => {
  const values = [
    H,
    core.entryToRow({ ...base(), id: "a1234567", meal_time: "2026-12-19T12:00" }, H),
    core.entryToRow({ ...base(), id: "b1234567", meal_time: "2026-12-20T12:00" }, H),
    core.entryToRow({ ...base(), id: "c1234567", meal_time: "2026-12-21T12:00", deleted_at: "x" }, H),
    core.entryToRow({}, H), // blank row
  ];
  assert.deepEqual(core.listEntries(values, H, false).map((e) => e.id), ["b1234567", "a1234567"]);
  assert.equal(core.listEntries(values, H, true).length, 3);
});

test("parseRequest checks config, JSON, token, action", () => {
  assert.match(core.parseRequest("{}", null).error, /not configured/);
  assert.match(core.parseRequest("nope", "t").error, /JSON/);
  assert.equal(core.parseRequest('{"token":"x","action":"ping"}', "t").error, "unauthorized");
  assert.match(core.parseRequest('{"token":"t","action":"drop"}', "t").error, /unknown action/);
  assert.equal(core.parseRequest('{"token":"t","action":"list"}', "t").req.action, "list");
});

test("validateEntry checks her carbs, bolus and outcome", () => {
  for (const ok of [{ carbs_g: "45" }, { carbs_g: 45 }, { carbs_g: "40-50" }, { carbs_g: "12.5" }, { bolus_u: "3.2" }, { bolus_u: "" }, { outcome: "high" }, { outcome: "" }]) {
    assert.equal(core.validateEntry({ ...base(), ...ok }), null, JSON.stringify(ok));
  }
  assert.match(core.validateEntry({ ...base(), carbs_g: "tanti" }), /invalid carbs_g/);
  assert.match(core.validateEntry({ ...base(), carbs_g: "50-40" }), /carbs_g out of range/);
  assert.match(core.validateEntry({ ...base(), carbs_g: "0" }), /carbs_g out of range/);
  assert.match(core.validateEntry({ ...base(), bolus_u: "55" }), /bolus_u out of range/);
  assert.match(core.validateEntry({ ...base(), bolus_u: "3,2" }), /invalid bolus_u/);
  assert.match(core.validateEntry({ ...base(), outcome: "meh" }), /invalid outcome/);
});

test("outcome columns are appended at the end of the sheet", () => {
  assert.deepEqual(H.slice(-3), ["outcome", "outcome_note", "outcome_at"]);
  const old = H.slice(0, -3);
  assert.deepEqual(core.reconcileHeaders(old).slice(-3), ["outcome", "outcome_note", "outcome_at"]);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../../web/foodlog-logic.js");
const core = require("../../backend/apps-script/FoodLogCore.js");

const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi);

test("localMinute and parseLocalMinute round-trip", () => {
  const d = at(2026, 12, 20, 9, 5);
  assert.equal(L.localMinute(d), "2026-12-20T09:05");
  assert.equal(L.parseLocalMinute("2026-12-20T09:05").getTime(), d.getTime());
  assert.equal(L.parseLocalMinute("2026-12-20T09:05:33").getMinutes(), 5);
  assert.equal(L.parseLocalMinute("garbage"), null);
});

test("utcOffset has +HH:MM form", () => {
  assert.match(L.utcOffset(at(2026, 12, 20, 12, 0)), /^[+-]\d{2}:\d{2}$/);
});

test("mealTypeFor by clock time", () => {
  assert.equal(L.mealTypeFor(at(2026, 1, 1, 7, 30)), "colazione");
  assert.equal(L.mealTypeFor(at(2026, 1, 1, 12, 40)), "pranzo");
  assert.equal(L.mealTypeFor(at(2026, 1, 1, 16, 30)), "merenda");
  assert.equal(L.mealTypeFor(at(2026, 1, 1, 20, 0)), "cena");
  assert.equal(L.mealTypeFor(at(2026, 1, 1, 23, 30)), "spuntino");
  assert.equal(L.mealTypeFor(at(2026, 1, 1, 3, 0)), "spuntino");
});

test("normalize strips accents, case and spaces", () => {
  assert.equal(L.normalize("  Purè  di PATATE "), "pure di patate");
});

test("makeEntry derives everything except description and passes backend validation", () => {
  const now = at(2026, 12, 20, 19, 42);
  const e = L.makeEntry({ description: "  gratin di patate del nonno ", now, id: "0b6f3c2e-1111-4a2b-9c3d-123456789abc" });
  assert.equal(e.description, "gratin di patate del nonno");
  assert.equal(e.meal_time, "2026-12-20T19:42");
  assert.equal(e.meal_type, "cena");
  assert.equal(e.updated_at, now.toISOString());
  assert.equal(e.app_version, L.APP_VERSION);
  assert.equal(core.validateEntry(e), null);
});

test("makeEntry with backfilled time and optional extras (empty extras omitted)", () => {
  const now = at(2026, 12, 20, 19, 42);
  const e = L.makeEntry({ description: "pizza", now, mealDate: at(2026, 12, 19, 13, 0), extra: { notes: "", made_by: "nonno" } });
  assert.equal(e.meal_time, "2026-12-19T13:00");
  assert.equal(e.meal_type, "pranzo");
  assert.equal(e.made_by, "nonno");
  assert.ok(!("notes" in e));
  assert.equal(core.validateEntry(e), null);
});

test("editEntry keeps id, bumps updated_at, can change time and clear extras", () => {
  const e = L.makeEntry({ description: "pasta", now: at(2026, 12, 20, 12, 0), extra: { notes: "x" } });
  const later = at(2026, 12, 20, 18, 0);
  const ed = L.editEntry(e, { description: "pasta al pesto", mealDate: at(2026, 12, 20, 12, 30), extra: { notes: "" } }, later);
  assert.equal(ed.id, e.id);
  assert.equal(ed.description, "pasta al pesto");
  assert.equal(ed.meal_time, "2026-12-20T12:30");
  assert.equal(ed.notes, "");
  assert.ok(ed.updated_at > e.updated_at);
});

test("visibleEntries applies pending upserts and deletes over the cache, newest first", () => {
  const cache = [
    { id: "a", meal_time: "2026-12-18T12:00", description: "old" },
    { id: "b", meal_time: "2026-12-19T12:00", description: "b" },
    { id: "z", meal_time: "2026-12-17T12:00", description: "gone", deleted_at: "x" },
  ];
  const pending = [
    { op: "upsert", entry: { id: "a", meal_time: "2026-12-18T12:00", description: "edited" } },
    { op: "upsert", entry: { id: "c", meal_time: "2026-12-20T12:00", description: "new" } },
    { op: "delete", id: "b" },
  ];
  const v = L.visibleEntries(cache, pending);
  assert.deepEqual(v.map((e) => e.id), ["c", "a"]);
  assert.equal(v[1].description, "edited");
  assert.ok(v[0]._pending);
});

test("suggestions: word match, accent-insensitive, most used first, deduped", () => {
  const es = [
    { description: "Gratin di patate del nonno", meal_time: "2026-12-01T19:00" },
    { description: "gratin di patate del nonno", meal_time: "2026-12-10T19:00" },
    { description: "Purè di patate", meal_time: "2026-12-15T19:00" },
    { description: "pasta", meal_time: "2026-12-16T12:00" },
  ];
  assert.deepEqual(L.suggestions(es, "patate"), ["gratin di patate del nonno", "Purè di patate"]);
  assert.deepEqual(L.suggestions(es, "pure"), ["Purè di patate"]);
  assert.deepEqual(L.suggestions(es, "nonno gratin"), ["gratin di patate del nonno"]);
  assert.deepEqual(L.suggestions(es, "p"), []); // too short
  assert.deepEqual(L.suggestions(es, "pasta"), []); // exact match: nothing to suggest
});

test("searchEntries over description, notes, made_by, meal type", () => {
  const es = [
    { description: "gratin", notes: "", made_by: "nonno", meal_type: "cena" },
    { description: "pizza", notes: "molto unta", made_by: "", meal_type: "cena" },
    { description: "mela", notes: "", made_by: "", meal_type: "merenda" },
  ];
  assert.equal(L.searchEntries(es, "").length, 3);
  assert.deepEqual(L.searchEntries(es, "nonno").map((e) => e.description), ["gratin"]);
  assert.deepEqual(L.searchEntries(es, "unta").map((e) => e.description), ["pizza"]);
  assert.deepEqual(L.searchEntries(es, "cena pizza").map((e) => e.description), ["pizza"]);
});

test("setup code round-trip and helpful errors", () => {
  const url = "https://script.google.com/macros/s/AKfyTEST_abc-123/exec";
  const token = "a".repeat(48);
  const code = L.encodeSetupCode({ url, token });
  assert.ok(code.startsWith("MC1."));
  assert.deepEqual(L.decodeSetupCode(" " + code.slice(0, 20) + "\n" + code.slice(20) + " "), { url, token });
  assert.throws(() => L.decodeSetupCode("hello"), /MC1/);
  assert.throws(() => L.decodeSetupCode("MC1.!!!"), /incompleto/);
  assert.throws(() => L.decodeSetupCode(L.encodeSetupCode({ url: "https://evil.example/exec", token })), /indirizzo/);
  assert.throws(() => L.decodeSetupCode(L.encodeSetupCode({ url, token: "short" })), /chiave/);
});

test("legacy tray logs become valid entries with stable ids", () => {
  const tray = [
    { timestamp: "2026-10-15T12:35:10", items: [{ name: "Pasta al pomodoro", carbs_g: 45 }, { name: "Mela", carbs_g: 20 }], total_carbs_g: 65, bolus_units: 4.3 },
    { timestamp: "2026-10-16T12:30:00", items: [] },
  ];
  const now = at(2026, 12, 20, 10, 0);
  const out = L.legacyTrayToEntries(tray, now);
  assert.equal(out.length, 1);
  const e = out[0];
  assert.equal(e.id, "tray-20261015123510");
  assert.equal(e.description, "Pasta al pomodoro, Mela");
  assert.equal(e.meal_time, "2026-10-15T12:35");
  assert.equal(e.carbs_g, 65);
  assert.ok(!("bolus_units" in e));
  assert.deepEqual(JSON.parse(e.menucontrol_items), tray[0].items);
  assert.equal(core.validateEntry(e), null);
  assert.equal(L.legacyTrayToEntries(tray, now)[0].id, e.id);
});

test("parseAmount normalizes her carbs and bolus, rejects nonsense", () => {
  assert.deepEqual(L.parseAmount("45", "carbs_g"), { value: "45" });
  assert.deepEqual(L.parseAmount(" 12,5 ", "bolus_u"), { value: "12.5" });
  assert.deepEqual(L.parseAmount("40 – 50", "carbs_g"), { value: "40-50" });
  assert.deepEqual(L.parseAmount("", "carbs_g"), { value: "" });
  assert.match(L.parseAmount("tanti", "carbs_g").error, /Carboidrati/);
  assert.match(L.parseAmount("50-40", "carbs_g").error, /tra 0 e 300/);
  assert.match(L.parseAmount("31", "bolus_u").error, /Bolo tra 0 e 30/);
  assert.match(L.parseAmount("0", "bolus_u").error, /Bolo/);
});

test("amountsLine and lastTime: hint from the latest same food with values", () => {
  const es = [
    { id: "a", meal_time: "2026-12-01T13:00", description: "Pollo al latte del nonno", carbs_g: "40", bolus_u: "2.5" },
    { id: "b", meal_time: "2026-12-10T13:00", description: "pollo al latte del NONNO", carbs_g: "45", bolus_u: "3.2", outcome: "high" },
    { id: "c", meal_time: "2026-12-15T13:00", description: "Pollo al latte del nonno" }, // nothing to show
    { id: "d", meal_time: "2026-12-16T13:00", description: "Pizza", carbs_g: "80" },
  ];
  assert.equal(L.amountsLine(es[1]), "45 g · 3.2 U · ⬆ alta");
  assert.equal(L.amountsLine(es[2]), "");
  assert.equal(L.lastTime(es, "pollo al latte del nonno").id, "b");
  assert.equal(L.lastTime(es, "pollo al latte del nonno", "b").id, "a"); // editing b: hint from earlier one
  assert.equal(L.lastTime(es, "pollo"), null); // exact food only
});

test("outcomeFields stamps outcome_at only on change; needsOutcome window", () => {
  const now = new Date("2026-12-20T20:00:00Z");
  const set = L.outcomeFields({}, "high", "ipo dopo", now);
  assert.deepEqual(set, { outcome: "high", outcome_note: "ipo dopo", outcome_at: now.toISOString() });
  const later = new Date("2026-12-21T08:00:00Z");
  assert.equal(L.outcomeFields(set, "high", "ipo dopo", later).outcome_at, now.toISOString());
  assert.equal(L.outcomeFields(set, "ok", "ipo dopo", later).outcome_at, later.toISOString());
  assert.deepEqual(L.outcomeFields(set, "", "", later), { outcome: "", outcome_note: "", outcome_at: "" });
  const at = (h) => new Date(2026, 11, 20, h, 0);
  const meal = { meal_time: "2026-12-20T12:00" };
  assert.equal(L.needsOutcome(meal, at(13)), false); // too soon
  assert.equal(L.needsOutcome(meal, at(15)), true);
  assert.equal(L.needsOutcome({ ...meal, outcome: "ok" }, at(15)), false);
  assert.equal(L.needsOutcome(meal, new Date(2026, 11, 24, 12, 0)), false); // older than 3 days
});

test("search finds words in her outcome note", () => {
  const es = [{ id: "a", meal_time: "2026-12-01T13:00", description: "Risotto", outcome_note: "ipo alle 16" }];
  assert.equal(L.searchEntries(es, "ipo").length, 1);
});

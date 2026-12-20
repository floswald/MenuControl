// FoodLog — pure logic for the Diario tab (no DOM, no network).
// Plain script: globals in the browser, module.exports in Node (tests/js/logic.test.js).

(function (root) {
  const APP_VERSION = "pwa-3";
  const SETUP_PREFIX = "MC1.";

  const pad = (n) => String(n).padStart(2, "0");

  // "YYYY-MM-DDTHH:MM" in the device's local time.
  function localMinute(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  // "+01:00" for the device's offset at date d (handles DST per date).
  function utcOffset(d) {
    const m = -d.getTimezoneOffset();
    const a = Math.abs(m);
    return `${m >= 0 ? "+" : "-"}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
  }

  // Meal type from local clock time. Derived, never asked.
  function mealTypeFor(d) {
    const h = d.getHours() + d.getMinutes() / 60;
    if (h >= 5 && h < 10.5) return "colazione";
    if (h >= 10.5 && h < 15) return "pranzo";
    if (h >= 15 && h < 18.5) return "merenda";
    if (h >= 18.5 && h < 22) return "cena";
    return "spuntino";
  }

  // Lowercase, strip accents and extra spaces: "Purè  di Patate" -> "pure di patate".
  function normalize(s) {
    return String(s || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  function newId() {
    return root.crypto && root.crypto.randomUUID
      ? root.crypto.randomUUID()
      : "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
  }

  // A new entry. Only `description` comes from her; everything else is derived.
  function makeEntry({ description, mealDate, now = new Date(), extra = {}, id = newId() }) {
    const when = mealDate || now;
    const entry = {
      id,
      meal_time: localMinute(when),
      utc_offset: utcOffset(when),
      updated_at: now.toISOString(),
      meal_type: mealTypeFor(when),
      description: String(description || "").trim(),
      app_version: APP_VERSION,
    };
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== null && v !== "") entry[k] = v;
    }
    return entry;
  }

  // Edited copy: same id, fresh updated_at (last write wins on the server).
  function editEntry(entry, { description, mealDate, extra = {} }, now = new Date()) {
    const out = { ...entry, updated_at: now.toISOString() };
    if (description !== undefined) out.description = String(description).trim();
    if (mealDate) {
      out.meal_time = localMinute(mealDate);
      out.utc_offset = utcOffset(mealDate);
      out.meal_type = mealTypeFor(mealDate);
    }
    for (const [k, v] of Object.entries(extra)) out[k] = v === undefined || v === null ? "" : v;
    return out;
  }

  // Parse "YYYY-MM-DDTHH:MM" as a local Date.
  function parseLocalMinute(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(s || "");
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
  }

  // What she sees: server cache with not-yet-sent local changes applied on top.
  function visibleEntries(cache, pendingOps) {
    const byId = new Map((cache || []).filter((e) => !e.deleted_at).map((e) => [e.id, e]));
    for (const op of pendingOps || []) {
      if (op.op === "upsert") byId.set(op.entry.id, { ...op.entry, _pending: true });
      else if (op.op === "delete") byId.delete(op.id);
    }
    return [...byId.values()].sort((a, b) => (a.meal_time < b.meal_time ? 1 : a.meal_time > b.meal_time ? -1 : 0));
  }

  // Past descriptions matching the query (every word must appear), most used first.
  function suggestions(entries, query, limit = 5) {
    const q = normalize(query);
    if (q.length < 2) return [];
    const words = q.split(" ");
    const stats = new Map(); // normalized -> {text, count, last}
    for (const e of entries || []) {
      const n = normalize(e.description);
      if (!n || n === q) continue;
      if (!words.every((w) => n.includes(w))) continue;
      const s = stats.get(n) || { text: e.description.trim(), count: 0, last: "" };
      s.count += 1;
      if (e.meal_time > s.last) {
        s.last = e.meal_time;
        s.text = e.description.trim();
      }
      stats.set(n, s);
    }
    return [...stats.values()]
      .sort((a, b) => b.count - a.count || (a.last < b.last ? 1 : -1))
      .slice(0, limit)
      .map((s) => s.text);
  }

  // Full-text search over description, notes, made_by, meal type and outcome note. Empty query: all.
  function searchEntries(entries, query) {
    const words = normalize(query).split(" ").filter(Boolean);
    if (!words.length) return entries || [];
    return (entries || []).filter((e) => {
      const hay = normalize([e.description, e.notes, e.made_by, e.meal_type, e.outcome_note].join(" "));
      return words.every((w) => hay.includes(w));
    });
  }

  // ---- her carbs (g) and bolus (U) ----

  const AMOUNT_MAX = { carbs_g: 300, bolus_u: 30 };

  // What she typed -> stored text. "45", "12,5" -> "12.5", "40 - 50" / "40–50" -> "40-50".
  // Returns {value} ("" if empty) or {error}.
  function parseAmount(raw, field) {
    const s = String(raw ?? "").trim().replace(/,/g, ".").replace(/\s*[-–—]\s*/g, "-");
    if (!s) return { value: "" };
    if (!/^\d+(\.\d+)?(-\d+(\.\d+)?)?$/.test(s)) return { error: field === "bolus_u" ? "Unità di insulina non valide" : "Carboidrati non validi" };
    const parts = s.split("-").map(Number);
    const lo = parts[0];
    const hi = parts[parts.length - 1];
    if (lo <= 0 || lo > hi || hi > AMOUNT_MAX[field])
      return { error: field === "bolus_u" ? `Bolo tra 0 e ${AMOUNT_MAX.bolus_u} U` : `Carboidrati tra 0 e ${AMOUNT_MAX.carbs_g} g` };
    return { value: parts.map(String).join("-") };
  }

  const OUTCOME_LABELS = { low: "⬇ bassa", ok: "✓ ok", high: "⬆ alta" };

  // "45 g · 3.2 U · ⬆ alta" (only the parts she filled in).
  function amountsLine(e) {
    return [
      e.carbs_g !== undefined && e.carbs_g !== "" ? `${e.carbs_g} g` : "",
      e.bolus_u !== undefined && e.bolus_u !== "" ? `${e.bolus_u} U` : "",
      OUTCOME_LABELS[e.outcome] || "",
    ]
      .filter(Boolean)
      .join(" · ");
  }

  // Latest past entry with the same description (accents/case ignored) that has
  // carbs, bolus or an outcome. A hint for her, never used to fill the form.
  function lastTime(entries, description, excludeId) {
    const n = normalize(description);
    if (!n) return null;
    let best = null;
    for (const e of entries || []) {
      if (e.id === excludeId || normalize(e.description) !== n || !amountsLine(e)) continue;
      if (!best || e.meal_time > best.meal_time) best = e;
    }
    return best;
  }

  // Outcome set/changed: stamp outcome_at. Cleared: clear it.
  function outcomeFields(prev, outcome, note, now = new Date()) {
    const o = outcome || "";
    const changed = o !== (prev.outcome || "") || (note || "") !== (prev.outcome_note || "");
    return {
      outcome: o,
      outcome_note: note || "",
      outcome_at: !o && !note ? "" : changed ? now.toISOString() : prev.outcome_at || now.toISOString(),
    };
  }

  // Meals between 2 h and 3 days old without an outcome: candidates for "com'è andata?".
  function needsOutcome(e, now = new Date()) {
    if (e.outcome) return false;
    const d = parseLocalMinute(e.meal_time);
    if (!d) return false;
    const age = (now - d) / 3600000;
    return age >= 2 && age <= 72;
  }

  // ---- setup code: URL + token in one paste ("MC1." + base64url(JSON)) ----

  function b64urlEncode(str) {
    const b64 = typeof Buffer !== "undefined" ? Buffer.from(str, "utf8").toString("base64") : btoa(unescape(encodeURIComponent(str)));
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function b64urlDecode(s) {
    const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
    return typeof Buffer !== "undefined" ? Buffer.from(b64, "base64").toString("utf8") : decodeURIComponent(escape(atob(b64)));
  }

  function encodeSetupCode({ url, token }) {
    return SETUP_PREFIX + b64urlEncode(JSON.stringify({ u: url, t: token }));
  }

  // Returns {url, token} or throws with a message she/you can act on.
  function decodeSetupCode(code) {
    const c = String(code || "").replace(/\s+/g, "");
    if (!c.startsWith(SETUP_PREFIX)) throw new Error("Codice non valido (deve iniziare con MC1.)");
    let obj;
    try {
      obj = JSON.parse(b64urlDecode(c.slice(SETUP_PREFIX.length)));
    } catch {
      throw new Error("Codice incompleto o danneggiato: ricopialo per intero");
    }
    const url = obj && obj.u;
    const token = obj && obj.t;
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url || ""))
      throw new Error("Nel codice manca l'indirizzo del server");
    if (typeof token !== "string" || token.length < 32) throw new Error("Nel codice manca la chiave");
    return { url, token };
  }

  // One-time move of old MenuControl tray logs into the food log. Ids are
  // derived from the timestamp, so running it twice can't duplicate.
  function legacyTrayToEntries(trayEntries, now = new Date()) {
    return (trayEntries || [])
      .filter((t) => t && t.timestamp && Array.isArray(t.items) && t.items.length)
      .map((t) => {
        const d = parseLocalMinute(t.timestamp) || now;
        return makeEntry({
          id: "tray-" + t.timestamp.replace(/[^0-9]/g, ""),
          description: t.items.map((i) => i.name).join(", "),
          mealDate: d,
          now,
          extra: {
            menucontrol_items: JSON.stringify(t.items),
            carbs_g: Math.round(t.total_carbs_g),
            made_by: "scuola",
          },
        });
      });
  }

  const exported = {
    APP_VERSION,
    localMinute,
    utcOffset,
    mealTypeFor,
    normalize,
    makeEntry,
    editEntry,
    parseLocalMinute,
    visibleEntries,
    suggestions,
    searchEntries,
    parseAmount,
    amountsLine,
    lastTime,
    outcomeFields,
    needsOutcome,
    OUTCOME_LABELS,
    encodeSetupCode,
    decodeSetupCode,
    legacyTrayToEntries,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  else root.FoodLogLogic = exported;
})(typeof globalThis !== "undefined" ? globalThis : this);

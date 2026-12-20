// FoodLog — Diario and Impostazioni screens: entry form, search list, sync.
// Depends on foodlog-api.js (FoodLogApi, FoodLogOutbox, FoodLogConfig) and
// foodlog-logic.js (FoodLogLogic). Exposes window.FoodLogUI for app.js.
//
// Data flow: every save goes to the outbox in localStorage first (so nothing
// is lost offline or before setup), then sync() sends the outbox and refreshes
// the cache of server entries. What she sees = cache + pending outbox ops.

(function () {
  const L = FoodLogLogic;
  const CACHE_KEY = "foodlog.cache.v1";
  const LAST_SYNC_KEY = "foodlog.lastSync.v1";
  const LEGACY_TRAY_KEY = "menucontrol.mealLog.v1";
  const MIGRATED_KEY = "foodlog.trayMigrated.v1";

  const store = window.localStorage;
  const outbox = new FoodLogOutbox(store);
  const $ = (id) => document.getElementById(id);

  let syncing = false;
  let lastError = null;
  let editing = null; // entry being edited, or null
  let chosenTime = null; // Date chosen for "eaten earlier", or null = now
  let deleteArmed = false;

  // ---------- storage ----------

  function cache() {
    try {
      return JSON.parse(store.getItem(CACHE_KEY) || "[]");
    } catch {
      return [];
    }
  }
  function visible() {
    return L.visibleEntries(cache(), outbox.pending());
  }

  // ---------- helpers ----------

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  const DAYS = ["dom", "lun", "mar", "mer", "gio", "ven", "sab"];
  const MONTHS = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"];
  function dayLabel(d, now = new Date()) {
    const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((startOf(now) - startOf(d)) / 86400000);
    if (diff === 0) return "oggi";
    if (diff === 1) return "ieri";
    return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
  }
  const hhmm = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

  function showMsg(id, text, kind = "ok") {
    const el = $(id);
    el.textContent = text;
    el.className = "msg " + kind;
  }

  // ---------- time choice ----------

  function setTime(d) {
    chosenTime = d;
    $("time-label").textContent = d ? `${dayLabel(d)} alle ${hhmm(d)}` : "adesso";
    document.querySelectorAll("#time-options .chip[data-minus]").forEach((b) => b.classList.remove("active"));
  }

  function onTimeChip(e) {
    const b = e.target.closest(".chip");
    if (!b) return;
    if (b.dataset.minus === "custom") {
      const input = $("custom-time");
      input.max = L.localMinute(new Date());
      input.value = L.localMinute(chosenTime || new Date());
      input.classList.remove("hidden");
      input.focus();
      if (input.showPicker) {
        try {
          input.showPicker();
        } catch {}
      }
      return;
    }
    const d = new Date(Date.now() - Number(b.dataset.minus) * 60000);
    setTime(d);
    b.classList.add("active");
    $("custom-time").classList.add("hidden");
  }

  function onCustomTime() {
    const d = L.parseLocalMinute($("custom-time").value);
    if (!d) return;
    if (d.getTime() > Date.now() + 60000) {
      showMsg("save-msg", "L'orario non può essere nel futuro", "error");
      return;
    }
    setTime(d);
  }

  // ---------- form ----------

  function resetForm() {
    editing = null;
    deleteArmed = false;
    $("log-form").reset();
    setTime(null);
    $("time-options").classList.add("hidden");
    $("custom-time").classList.add("hidden");
    $("more").classList.add("hidden");
    $("form-title").textContent = "Cosa hai mangiato?";
    $("save-button").textContent = "Salva";
    $("cancel-edit").classList.add("hidden");
    $("delete-entry").classList.add("hidden");
    $("delete-entry").textContent = "Elimina";
    $("suggest").innerHTML = "";
  }

  function startEdit(id) {
    const e = visible().find((x) => x.id === id);
    if (!e) return;
    resetForm();
    editing = e;
    $("desc").value = e.description || "";
    $("made-by").value = e.made_by || "";
    $("notes").value = e.notes || "";
    $("bolus").value = e.bolus_u || "";
    setTime(L.parseLocalMinute(e.meal_time));
    $("time-options").classList.remove("hidden");
    if (e.made_by || e.notes || e.bolus_u) $("more").classList.remove("hidden");
    $("form-title").textContent = "Modifica pasto";
    $("save-button").textContent = "Salva modifiche";
    $("cancel-edit").classList.remove("hidden");
    $("delete-entry").classList.remove("hidden");
    $("log-screen").scrollTop = 0;
    showMsg("save-msg", "");
  }

  function extras() {
    const bolus = $("bolus").value.trim().replace(",", ".");
    return { made_by: $("made-by").value.trim(), notes: $("notes").value.trim(), bolus_u: bolus };
  }

  function onSave(ev) {
    ev.preventDefault();
    const description = $("desc").value.trim();
    if (!description) {
      showMsg("save-msg", "Scrivi cosa hai mangiato", "error");
      $("desc").focus();
      return;
    }
    const bolus = extras().bolus_u;
    if (bolus && !(Number(bolus) > 0 && Number(bolus) < 30)) {
      showMsg("save-msg", "Unità di insulina non valide", "error");
      return;
    }
    let entry;
    if (editing) {
      entry = L.editEntry(editing, { description, mealDate: chosenTime || undefined, extra: extras() });
    } else {
      entry = L.makeEntry({ description, mealDate: chosenTime || undefined, extra: extras() });
    }
    outbox.enqueueUpsert(entry);
    const when = L.parseLocalMinute(entry.meal_time);
    resetForm();
    showMsg("save-msg", `Salvato ✓ (${dayLabel(when)} ${hhmm(when)})`);
    render();
    sync();
  }

  function onDelete() {
    if (!editing) return;
    if (!deleteArmed) {
      deleteArmed = true;
      $("delete-entry").textContent = "Tocca di nuovo per eliminare";
      return;
    }
    outbox.enqueueDelete(editing.id, new Date().toISOString());
    resetForm();
    showMsg("save-msg", "Eliminato");
    render();
    sync();
  }

  function renderSuggestions() {
    const box = $("suggest");
    const list = L.suggestions(visible(), $("desc").value);
    box.innerHTML = list.map((s) => `<button type="button" class="chip">${escapeHtml(s)}</button>`).join("");
  }

  // ---------- list ----------

  function render() {
    const all = visible();
    const shown = L.searchEntries(all, $("search").value);
    const list = $("log-list");
    list.innerHTML = shown
      .slice(0, 300)
      .map((e) => {
        const d = L.parseLocalMinute(e.meal_time);
        const sub = [e.made_by, e.notes, e.bolus_u ? `${e.bolus_u} U penna` : ""].filter(Boolean).join(" · ");
        return `<div class="log-entry" data-id="${escapeHtml(e.id)}">
          <div class="row"><span class="when">${d ? dayLabel(d) + " · " + hhmm(d) : escapeHtml(e.meal_time)}</span>
          <span class="type">${escapeHtml(e.meal_type || "")}${e._pending ? " · ⏳" : ""}</span></div>
          <div class="desc">${escapeHtml(e.description)}</div>
          ${sub ? `<div class="sub">${escapeHtml(sub)}</div>` : ""}
        </div>`;
      })
      .join("");
    $("log-empty").classList.toggle("hidden", all.length > 0);
    $("search").classList.toggle("hidden", all.length === 0);
    renderStatus();
  }

  function renderStatus() {
    const cfg = FoodLogConfig.load(store);
    const pending = outbox.pending().length;
    const failed = outbox.failed().length;
    $("setup-banner").classList.toggle("hidden", !!cfg);
    let s;
    const pasti = (n) => (n === 1 ? "1 pasto salvato" : `${n} pasti salvati`);
    if (!cfg) s = pending ? `${pasti(pending)} solo sul telefono` : "";
    else if (syncing) s = "Sincronizzazione…";
    else if (pending) s = `⏳ ${pending} da inviare${lastError ? " (offline?)" : ""}`;
    else s = "";
    $("sync-status").textContent = s;

    const last = store.getItem(LAST_SYNC_KEY);
    $("settings-status").innerHTML = [
      `Stato: <b>${cfg ? "collegato ✓" : "non collegato"}</b>`,
      `Da inviare: ${pending}`,
      failed ? `<span class="error">Rifiutati dal server: ${failed}</span>` : "",
      last ? `Ultima sincronizzazione: ${escapeHtml(dayLabel(new Date(last)))} ${hhmm(new Date(last))}` : "",
      lastError && cfg ? `<span class="error">Ultimo errore: ${escapeHtml(lastError)}</span>` : "",
    ]
      .filter(Boolean)
      .join("<br>");
  }

  // ---------- sync ----------

  async function sync() {
    const cfg = FoodLogConfig.load(store);
    if (!cfg || syncing) {
      render();
      return;
    }
    syncing = true;
    renderStatus();
    try {
      const api = new FoodLogApi(cfg);
      const r = await outbox.flush(api);
      lastError = r.error || null;
      if (!r.error) {
        store.setItem(CACHE_KEY, JSON.stringify(await api.list()));
        store.setItem(LAST_SYNC_KEY, new Date().toISOString());
      }
    } catch (e) {
      lastError = e.message;
    } finally {
      syncing = false;
      render();
    }
  }

  // ---------- settings ----------

  async function onSetupSave() {
    let cfg;
    try {
      cfg = L.decodeSetupCode($("setup-code").value);
    } catch (e) {
      showMsg("setup-msg", e.message, "error");
      return;
    }
    showMsg("setup-msg", "Verifica…");
    try {
      await new FoodLogApi(cfg).ping();
    } catch (e) {
      showMsg("setup-msg", `Il server non risponde: ${e.message}`, "error");
      return;
    }
    FoodLogConfig.save(store, cfg);
    $("setup-code").value = "";
    showMsg("setup-msg", "Collegato ✓ Puoi cancellare il codice dalla nota.");
    lastError = null;
    await sync();
  }

  // ---------- school tray ----------

  // Called by app.js when she logs a school tray.
  function saveTray(items, totalCarbs) {
    const entry = L.makeEntry({
      description: items.map((i) => i.name).join(", "),
      extra: { menucontrol_items: JSON.stringify(items), carbs_g: Math.round(totalCarbs), made_by: "scuola" },
    });
    outbox.enqueueUpsert(entry);
    render();
    sync();
    return entry;
  }

  // One-time: old tray history (localStorage only) moves into the food log.
  function migrateLegacyTray() {
    if (store.getItem(MIGRATED_KEY)) return;
    let legacy = [];
    try {
      legacy = JSON.parse(store.getItem(LEGACY_TRAY_KEY) || "[]");
    } catch {}
    for (const e of L.legacyTrayToEntries(legacy)) outbox.enqueueUpsert(e);
    store.setItem(MIGRATED_KEY, new Date().toISOString()); // legacy data itself is kept untouched
  }

  // ---------- init ----------

  function init() {
    migrateLegacyTray();
    $("log-form").addEventListener("submit", onSave);
    $("desc").addEventListener("input", renderSuggestions);
    $("suggest").addEventListener("click", (e) => {
      const b = e.target.closest(".chip");
      if (!b) return;
      $("desc").value = b.textContent;
      $("suggest").innerHTML = "";
    });
    $("time-toggle").addEventListener("click", () => $("time-options").classList.toggle("hidden"));
    $("time-options").addEventListener("click", onTimeChip);
    $("custom-time").addEventListener("change", onCustomTime);
    $("more-toggle").addEventListener("click", () => $("more").classList.toggle("hidden"));
    $("cancel-edit").addEventListener("click", () => {
      resetForm();
      showMsg("save-msg", "");
    });
    $("delete-entry").addEventListener("click", onDelete);
    $("search").addEventListener("input", render);
    $("log-list").addEventListener("click", (e) => {
      const item = e.target.closest(".log-entry");
      if (item) startEdit(item.dataset.id);
    });
    $("setup-save").addEventListener("click", onSetupSave);
    $("sync-now").addEventListener("click", sync);
    window.addEventListener("online", sync);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") sync();
    });
    resetForm();
    render();
    sync();
  }

  window.FoodLogUI = { init, saveTray, sync, render };
})();

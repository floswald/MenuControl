"""Headless browser test of the Diario tab, using the installed Google Chrome.

No backend is configured, so nothing leaves the machine: entries stay in the
outbox. Serves web/ itself on a free local port. Run from the repo root:

    uv run --no-project --with playwright python tests/ui/diario_ui_test.py [screenshot_dir]
"""
import functools, http.server, json, pathlib, sys, tempfile, threading
from playwright.sync_api import sync_playwright

WEB = pathlib.Path(__file__).resolve().parents[2] / "web"
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(WEB))
handler.log_message = lambda *a, **k: None
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{server.server_port}/"
SHOTS = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="diario-ui-")
errors = []

def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        errors.append(msg)

with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome", headless=True)
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="it-IT", timezone_id="Europe/Rome")
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.on("console", lambda m: m.type == "error" and errors.append(f"console: {m.text}"))
    # seed one legacy tray entry before the app runs, to test the one-time migration
    page.add_init_script("""
      if (!localStorage.getItem('seeded')) {
        localStorage.setItem('menucontrol.mealLog.v1', JSON.stringify([{timestamp:'2026-10-15T12:35:10', items:[{name:'Pasta al pomodoro',carbs_g:45},{name:'Mela',carbs_g:20}], total_carbs_g:65, bolus_units:4.3}]));
        localStorage.setItem('seeded','1');
      }""")
    page.goto(BASE)
    page.wait_for_selector("#log-form")
    check(page.locator("#screen-title").inner_text() == "Diario pasti", "opens on Diario")
    check(page.locator("#setup-banner").is_visible(), "not-configured banner shown")
    check("Pasta al pomodoro, Mela" in page.locator("#log-list").inner_text(), "legacy tray entry migrated into list")
    page.screenshot(path=f"{SHOTS}/1_diario_empty.png")

    # empty save -> inline error, nothing queued
    page.click("#save-button")
    check("Scrivi cosa hai mangiato" in page.locator("#save-msg").inner_text(), "empty description rejected inline")

    # invalid bolus rejected inline
    page.fill("#desc", "Gratin di patate del nonno")
    page.fill("#bolus", "50")
    page.click("#save-button")
    check("Bolo tra 0 e 30" in page.locator("#save-msg").inner_text(), "out-of-range bolus rejected inline")

    # save a meal now, with her carbs and bolus (comma decimal)
    page.fill("#carbs", "45")
    page.fill("#bolus", "3,2")
    page.click("#save-button")
    check("Salvato" in page.locator("#save-msg").inner_text(), "save confirmation shown")
    check(page.locator("#desc").input_value() == "", "form reset after save")
    check("Gratin di patate del nonno" in page.locator("#log-list").inner_text(), "entry appears in list")
    check(page.locator(".log-entry .amounts-line").first.inner_text().strip() == "45 g · 3.2 U", "list shows her carbs and bolus")
    check(page.locator("#carbs").input_value() == "" and page.locator("#bolus").input_value() == "", "carbs/bolus cleared after save")

    # backfill with -1 ora
    page.fill("#desc", "mela")
    page.click("#time-toggle")
    page.click("#time-options .chip[data-minus='60']")
    lbl = page.locator("#time-label").inner_text()
    check(lbl.startswith("oggi alle") or lbl.startswith("ieri alle"), f"-1 ora sets time label ({lbl})")
    page.click("#save-button")

    # custom date-time: yesterday 20:00
    page.fill("#desc", "pizza margherita")
    page.click("#time-toggle")
    page.click("#time-options .chip[data-minus='custom']")
    yest = page.evaluate("(() => { const d = new Date(Date.now()-86400000); d.setHours(20,0,0,0); return FoodLogLogic.localMinute(d); })()")
    page.fill("#custom-time", yest)
    page.dispatch_event("#custom-time", "change")
    check(page.locator("#time-label").inner_text() == "ieri alle 20:00", "custom time label = ieri alle 20:00")
    page.click("#more-toggle")
    page.fill("#made-by", "pizzeria")
    page.click("#save-button")

    # future time rejected
    page.click("#time-toggle")
    page.click("#time-options .chip[data-minus='custom']")
    fut = page.evaluate("FoodLogLogic.localMinute(new Date(Date.now()+3*3600000))")
    page.fill("#custom-time", fut)
    page.dispatch_event("#custom-time", "change")
    check("futuro" in page.locator("#save-msg").inner_text(), "future time rejected")
    page.click("#time-toggle")

    # suggestions
    page.fill("#desc", "")
    page.type("#desc", "gratin")
    sugg = page.locator("#suggest .chip").all_inner_texts()
    check(sugg == ["Gratin di patate del nonno"], f"suggestion offered ({sugg})")
    page.click("#suggest .chip")
    check(page.locator("#desc").input_value() == "Gratin di patate del nonno", "tap suggestion fills field")
    hint = page.locator("#last-time").inner_text()
    check(hint.startswith("ultima volta (oggi): 45 g · 3.2 U"), f"last-time hint shown ({hint!r})")
    check(page.locator("#carbs").input_value() == "" and page.locator("#bolus").input_value() == "", "hint does not fill carbs/bolus")
    page.screenshot(path=f"{SHOTS}/2_suggestion.png")
    page.fill("#desc", "")
    page.dispatch_event("#desc", "input")
    check(page.locator("#last-time").inner_text() == "", "hint cleared with description")

    # list order and search
    items = page.locator(".log-entry .desc").all_inner_texts()
    check(items[:2] == ["Gratin di patate del nonno", "mela"] and items[-1] == "Pasta al pomodoro, Mela", f"list newest first ({items})")
    page.fill("#search", "pizzeria")
    check(page.locator(".log-entry .desc").all_inner_texts() == ["pizza margherita"], "search matches made_by")
    page.fill("#search", "")

    # edit
    page.locator(".log-entry", has_text="mela").first.click()
    check(page.locator("#form-title").inner_text() == "Modifica pasto", "tap entry opens edit")
    page.fill("#desc", "mela e biscotti")
    page.click("#save-button")
    check("mela e biscotti" in page.locator("#log-list").inner_text(), "edit saved")
    n_before = page.locator(".log-entry").count()

    # "com'è andata?" added later, by editing the entry
    check(not page.locator("#outcome-box").is_visible(), "outcome hidden for new meals")
    page.locator(".log-entry", has_text="Gratin").click()
    check(page.locator("#outcome-box").is_visible(), "outcome shown when editing")
    check(page.locator("#carbs").input_value() == "45" and page.locator("#bolus").input_value() == "3.2", "edit loads carbs/bolus")
    page.click("#outcome-chips .chip[data-outcome='high']")
    page.fill("#outcome-note", "picco 250, poco bolo")
    page.screenshot(path=f"{SHOTS}/2b_outcome.png")
    page.click("#save-button")
    line = page.locator(".log-entry", has_text="Gratin").locator(".amounts-line").inner_text().strip()
    check(line == "45 g · 3.2 U · ⬆ alta", f"outcome shown in list ({line!r})")
    page.fill("#search", "poco bolo")
    check(page.locator(".log-entry .desc").all_inner_texts() == ["Gratin di patate del nonno"], "search matches outcome note")
    page.fill("#search", "")

    # delete needs two taps
    page.locator(".log-entry", has_text="mela e biscotti").click()
    page.click("#delete-entry")
    check(page.locator(".log-entry").count() == n_before, "first delete tap only arms")
    page.click("#delete-entry")
    check(page.locator(".log-entry").count() == n_before - 1, "second tap deletes")

    # school tray -> diario
    page.click(".tab-button[data-tab='tray']")
    page.wait_for_selector(".dish-row")
    page.locator(".dish-row").nth(0).click()
    page.locator(".dish-row").nth(1).click()
    page.screenshot(path=f"{SHOTS}/3_tray.png")
    page.click("#log-button")
    check(page.locator("#screen-title").inner_text() == "Diario pasti", "tray save switches to Diario")
    check("Vassoio salvato" in page.locator("#save-msg").inner_text(), "tray save message")

    # settings: bad code
    page.click(".tab-button[data-tab='settings']")
    page.fill("#setup-code", "ciao")
    page.click("#setup-save")
    check("MC1" in page.locator("#setup-msg").inner_text(), "bad setup code explained")
    status = page.locator("#settings-status").inner_text()
    check("non collegato" in status and "Da inviare: 8" in status, f"settings status counts queue ({status!r})")
    page.screenshot(path=f"{SHOTS}/4_settings.png")

    # outbox content: every op passes backend validation rules (checked in Node separately), persisted across reload
    page.reload(); page.wait_for_selector("#log-form")
    ops = page.evaluate("JSON.parse(localStorage.getItem('foodlog.outbox.v1'))")
    check(len(ops) == 8, f"outbox persisted across reload ({len(ops)} ops)")
    check(page.evaluate("localStorage.getItem('menucontrol.mealLog.v1') !== null"), "legacy tray data kept untouched")
    check(page.locator(".log-entry").count() == 4, "migration not repeated after reload")
    json.dump(ops, open(f"{SHOTS}/outbox.json", "w"))
    import subprocess
    bad = subprocess.run(["node", "-e", "const c=require('./backend/apps-script/FoodLogCore.js');const ops=require(process.argv[1]);"
                          "const bad=ops.filter(o=>o.op==='upsert').map(o=>c.validateEntry(o.entry)).filter(Boolean);console.log(JSON.stringify(bad))",
                          f"{SHOTS}/outbox.json"], capture_output=True, text=True, cwd=WEB.parent).stdout.strip()
    check(bad == "[]", f"every queued entry passes backend validation ({bad})")
    gr = [o["entry"] for o in ops if o["op"] == "upsert" and o["entry"]["description"].startswith("Gratin")][-1]
    check((gr["carbs_g"], gr["bolus_u"], gr["outcome"]) == ("45", "3.2", "high") and gr["outcome_at"], "queued entry carries carbs, bolus, outcome")
    page.click(".tab-button[data-tab='log']")
    page.screenshot(path=f"{SHOTS}/5_diario_list.png", full_page=True)
    b.close()

server.shutdown()
print("\nERRORS:" if errors else "\nALL OK", *errors, sep="\n")
print("screenshots:", SHOTS)
sys.exit(1 if errors else 0)

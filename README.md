# MenuControl

iOS/web companion app for estimating carbohydrate intake at school lunch,
for a T1D patient who doesn't know in advance exactly what will be on her
tray. See [specs.md](specs.md) for the full design doc.

The user picks, at the table, which items from a pre-loaded menu catalog are
actually on her tray that day; the app sums carbs for just those items and
keeps a log for cross-checking against
[DiabetesControl](https://github.com/)'s `Bolus.csv` carb entries.

## Live app

**https://floswald.github.io/MenuControl/** — open in Safari on her iPhone,
tap Share → **Add to Home Screen**. Works offline after first load, no
Apple Developer account needed (see "Two implementations" below for why).

## Data pipeline

The menu catalog comes from Milano Ristorazione's published school menus
(Scuola Secondaria, Inverno 2026/27 term):

```
data/Grammature al crudo_Scuole Inverno 2026-27.pdf   — official PDF, raw ingredient grams per dish
        ↓ (manually transcribed)
data/grammature_inverno_2026.json                   — structured: dish → ingredients → grams, by age group
        ↓
data/ingredient_carbs_per_100g.json                — CREA/INRAN-style reference table (g carbs per 100g)
        ↓ scripts/compute_dish_carbs.py
data/menu_catalog_carbs.json                       — final catalog: dish → carbs_g, by age group
```

Re-run the computation after editing either input:

```
python3 scripts/compute_dish_carbs.py
```

This writes `data/menu_catalog_carbs.json`, which both app versions bundle
directly (`MenuControlCore/Sources/MenuControlCore/Resources/` and
`web/data/`) — copy it to both places after regenerating.

**Caveat:** the catalog is a *lookup table* of all dishes the caterer might
serve this term, not tied to any single day's published schedule — the
whole point is that the caterer doesn't always serve what's scheduled, so
she looks up whatever's actually in front of her by name. Carb values
are reference estimates (not lab-measured for these specific suppliers);
treat as approximate.

The age group used for carb totals is `secondaria_adulti` (her school
level — larger portions than `infanzia`/`primaria`).

## Diario (food log)

The PWA's main tab is a food log: she types what she ate, and the time
defaults to now (−15 / −30 / −1 ora / any date for backfilling). Suggestions
come from past entries, and a search box covers the whole history. Tap an
entry to edit or delete it. A school tray logged in the Vassoio tab becomes a
Diario entry too, with the menu's carb total as its CHO.

Next to the description she can note her carb estimate (**CHO g**, e.g. `45`
or `40-50`) and the **bolus** she gave (U). Both are optional. Searching
"nonno" then shows e.g. `Pollo al latte del nonno · 45 g · 3.2 U`. When she
types a food she has logged before, a hint shows what she noted last time; it
never fills the fields, and the app never suggests a bolus.

**Com'è andata?** Later (the list asks for meals 2 h to 3 days old), she taps
an entry and picks ⬇ bassa / ✓ ok / ⬆ alta, with an optional note. The note
is searchable too.

Entries are stored in a private Google Sheet through a small Apps Script
backend (setup: [backend/README.md](backend/README.md)). Every save goes to
the phone's outbox first and is sent when online, so nothing is lost offline
or before the phone is connected. The app never needs pump or CGM data; the
pump's own records and the glucose response are joined later in
DiabetesControl.

### Connecting a phone (once per phone)

1. On the Mac, make the setup code (URL + token, never printed), in fish:
   ```
   env FOODLOG_TOKEN=$MENUCONTROL node scripts/make-setup-code.js '<web app /exec URL>' | pbcopy
   ```
2. Paste it into a note and AirDrop the note to the phone.
3. On the phone, open MenuControl **from the home screen** (not Safari: the
   home-screen app has its own storage), go to ⚙️ Impostazioni, paste the
   code, tap **Salva e verifica**. It should say "Collegato ✓".
4. Delete the note.

To revoke a phone or a leaked code: change the `TOKEN` script property,
then reconnect the phones with a new code. Unsent entries stay queued.

## Two implementations

| | `web/` (PWA) | `MenuControlCore` + Xcode (native) |
|---|---|---|
| Install | Safari → Add to Home Screen | Xcode → device, needs re-signing every 7 days on a free Apple ID (or $99/yr dev account) |
| Logic | vanilla JS, mirrors the Swift package | Swift, unit-tested |
| Persistence | Google Sheet via Apps Script (outbox in `localStorage`) | JSON file in app Documents |
| Status | **primary, in daily use** | kept for future native-only features (Shortcuts integration, etc.) |

Both read the same `menu_catalog_carbs.json`. The native app still keeps the
old local-only tray log (specs.md §5); the PWA has moved to the Diario.

## Repo layout

```
specs.md                   — design doc
data/                       — menu source PDF + computed catalog JSON
scripts/compute_dish_carbs.py
MenuControlCore/            — Swift package: models, carb logic, SwiftUI views, tests
  Sources/MenuControlCore/    — Dish, MenuCatalog, CatalogLoader, MealLogEntry
  Sources/MenuControlUI/      — TraySelectionView, MealLogHistoryView, view models
  Tests/
MenuControl/                — Xcode project (app target wrapping MenuControlCore)
web/                         — PWA: index.html, app.js, style.css, service worker
  foodlog-*.js                — Diario: API client + outbox, pure logic, screens
backend/                     — Apps Script backend for the Diario (Google Sheet)
scripts/make-setup-code.js  — one-paste setup code for connecting a phone
tests/js/                    — Node tests (npm test)
tests/ui/                    — headless Chrome test of the Diario
.github/workflows/pages.yml — deploys web/ to GitHub Pages on push to main
```

## Development

Swift package tests (requires full Xcode installed, not just Command Line
Tools — `xcode-select -s /Applications/Xcode.app/Contents/Developer`):

```
cd MenuControlCore && swift test
```

Diario tests:

```
npm test                                                        # logic, client, backend core
uv run --no-project --with playwright python tests/ui/diario_ui_test.py   # browser, offline
```

PWA local testing:

```
cd web && python3 -m http.server 8765
# open http://localhost:8765/ in a browser
```

# FoodLog backend (Google Sheet + Apps Script)

Durable storage for the user's food log. The PWA posts entries to an Apps Script
web app, which writes them to a Google Sheet in your Drive. Design:
`DiabetesControl/FOODLOG.md`.

**Privacy.** The Sheet holds a minor's health data. Never commit its contents,
the web app URL or the token to this public repo. Both live only in the
Apps Script project and on the devices that use them.

## Files

| File | Role |
|---|---|
| `apps-script/Code.js` | web app entry points (`doPost`, `doGet`) and Sheet access |
| `apps-script/FoodLogCore.js` | pure logic: validation, merge, row mapping. Unit-tested in Node (`npm test`) |

## One-time setup (about 10 minutes)

1. **Create the Sheet.** In Google Drive: New → Google Sheets. Name it `FoodLog`. Keep it private.
2. **Open the script editor.** In the Sheet: Extensions → Apps Script. Name the project `FoodLog backend`.
3. **Add the code.**
   - Replace the contents of `Code.gs` with `apps-script/Code.js`.
   - Click **+** next to Files → Script, name it `FoodLogCore`, paste `apps-script/FoodLogCore.js`.
   - Save (⌘S).
4. **Set the token.** Generate one in a terminal:
   ```
   openssl rand -hex 24
   ```
   In the editor: Project Settings (gear icon) → Script Properties → Add property: `TOKEN` = the generated value. Save.
5. **Create the sheet tab.** Back in the editor, pick the `setup` function in the toolbar and click Run. Google asks for permission: Review permissions → your account → Advanced → Go to FoodLog backend (unsafe) → Allow. This is your own script asking to edit your own Sheet. A `meals` tab with headers appears in the Sheet.
6. **Deploy.** Deploy → New deployment → gear → Web app.
   - Description: `v1`
   - Execute as: **Me**
   - Who has access: **Anyone** (no Google login; the token protects the data)
   - Deploy, then copy the **Web app URL** (ends in `/exec`).
7. **Quick check.** Open the URL in a browser. You should see `{"ok":true,"service":"foodlog","hint":"use POST"}`.

## Updating the code later

Deploy → Manage deployments → edit (pencil) → Version: **New version** → Deploy.
This keeps the same URL. A *new deployment* would create a new URL, and every phone would need reconfiguring.

## API

All requests: `POST <url>`, `Content-Type: text/plain`, JSON body with `token` and `action`.
`text/plain` avoids the CORS preflight, which Apps Script can't answer.

| action | extra fields | reply |
|---|---|---|
| `ping` | | `{ok, now}` |
| `list` | `include_deleted` (optional) | `{ok, entries}` newest meal first |
| `upsert` | `entry` (needs `id`, `description`, `meal_time`, `updated_at`) | `{ok, result: insert/update/skip}` |
| `delete` | `id`, `updated_at` | `{ok, result: update/missing/skip}` (soft delete: sets `deleted_at`) |

Rules:
- Last write wins by `updated_at`. A stale replay from a phone's offline queue is skipped, so it can't overwrite a newer edit.
- `logged_at` (first save) never changes.
- All cells are stored as text, so Sheets never converts times to dates or numbers to the Italian locale.

Command-line check (curl follows Google's redirect with `-L`):
```
curl -sL -H 'Content-Type: text/plain' -d '{"token":"<TOKEN>","action":"ping"}' '<URL>'
```

## Security notes

- Anyone with both the URL and the token can read and write the log. Treat the token like a password. To revoke it, change the `TOKEN` script property; every device then needs the new value.
- The script runs as you and can access only the Sheet it is bound to (`SpreadsheetApp.getActiveSpreadsheet`).
- The token travels in the POST body, never in the URL.

## Testing the connection (phase 1 check)

1. **Terminal:** run the curl `ping` above. Expect `{"ok":true,...}`.
2. **Mac browser:** `cd web && python3 -m http.server 8000`, open `http://localhost:8000/foodlog-spike.html`, save URL and token, press 1–4. (`localhost` is a secure context; a LAN IP like `192.168.x.x` is not, and the page will fail there.)
3. **Her iPhone (the test that matters):** needs https, so the page must be on GitHub Pages, which deploys only from `main`. After merging, open `https://floswald.github.io/MenuControl/foodlog-spike.html`, enter URL and token, press 1–4, then 4 to clean up. The page and `foodlog-api.js` contain no secrets, and the installed app is unaffected (the service worker doesn't cache them).

The phone keeps unsent entries in its outbox on every error except "this entry is invalid", which goes to a separate failed store. A wrong token or a Google outage never loses entries.

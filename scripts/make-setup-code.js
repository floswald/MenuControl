#!/usr/bin/env node
// Print the one-paste setup code (URL + token) for the Diario settings screen.
// The token is read from the environment, never from the command line, so it
// stays out of shell history. Pipe straight to the clipboard, e.g. in fish:
//
//   env FOODLOG_TOKEN=$MENUCONTROL node scripts/make-setup-code.js 'https://script.google.com/macros/s/…/exec' | pbcopy
//
// Then paste it into a note, AirDrop the note to the phone, paste into
// Diario → Impostazioni, and delete the note.
const { encodeSetupCode, decodeSetupCode } = require("../web/foodlog-logic.js");

const url = process.argv[2];
const token = process.env.FOODLOG_TOKEN;
if (!url || !token) {
  console.error("usage: FOODLOG_TOKEN=… node scripts/make-setup-code.js <web app /exec URL>");
  process.exit(2);
}
const code = encodeSetupCode({ url, token });
decodeSetupCode(code); // same checks the phone runs: fails here rather than on the phone
process.stdout.write(code);

// The pre-tool hook the ACP trial gives an agent (#843): notes every call it is shown in a file, and denies one that
// names a path on its list. `mode` makes it fail on purpose. Not part of Ledung.
//   node hook.mjs <log file> <ok|crash|garbage|hang> [denied text ...]
import fs from 'node:fs';

const [log, mode, ...denied] = process.argv.slice(2);
let raw = '';
for await (const d of process.stdin) raw += d;
fs.appendFileSync(log, `${raw.trim()}\n`);
if (mode === 'crash') process.exit(1);
if (mode === 'garbage') console.log('not json {');
if (mode === 'hang') await new Promise((r) => setTimeout(r, 60_000));
const hit = mode === 'ok' && denied.find((d) => raw.includes(d));
if (hit) console.log(JSON.stringify({ decision: 'deny', reason: `Ledung's check denies ${hit}` }));

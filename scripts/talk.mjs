// Try the assistant by typing instead of calling. Nothing is saved to disk and no phone is involved.
// With ANTHROPIC_API_KEY and ANTHROPIC_MODEL set it uses the model; otherwise the built-in rules.

import { createInterface } from 'node:readline';
import { Call, GREETING } from '../src/call.js';
import { makeThink } from '../src/claude.js';

const { ANTHROPIC_API_KEY: apiKey, ANTHROPIC_MODEL: model } = process.env;
const items = [];
const store = {
  list: async () => items,
  add: async (p, zone) => { const id = `p${items.length + 1}`; items.push({ ...p, zone, id }); return id; },
  remove: async (id) => { items.splice(items.findIndex((i) => i.id === id), 1); },
  zone: async () => {},
  code: async () => '123456',
};
const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'you: ' });
const call = new Call({
  store, known: true,
  zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  think: apiKey && model ? makeThink({ apiKey, model, fallbacks: process.env.MODEL_FALLBACKS !== 'off' }) : null,
  send: (m) => { if (m.type === 'text') process.stdout.write(m.token + (m.last ? '\n' : '')); else rl.close(); },
});
console.log(`(${call.think ? 'model' : 'rules only'}) ${GREETING}`);
rl.prompt();
for await (const line of rl) { await call.hear(line); if (call.over) break; rl.prompt(); }

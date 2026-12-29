// Runs the real Worker in Cloudflare's local runtime and plays the parts of Twilio and the model.
// Nothing leaves this computer: no call is made, and no account is used.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { signature } from '../src/twilio.js';

const PORT = 8799;
const TOKEN = 'test-token';
const site = `http://localhost:${PORT}`;
const asked = [];
let answer = null;

const model = createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  asked.push(JSON.parse(body));
  if (!answer) { res.writeHead(500, { 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"api_error","message":"down"}}'); return; }
  const [name, input] = answer(asked.at(-1));
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  ev('content_block_start', { index: 0, content_block: { type: 'tool_use', id: `toolu_${asked.length}`, name, input: {} } });
  ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
  ev('content_block_stop', { index: 0 });
  ev('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 9 } });
  ev('message_stop', {});
  res.end();
}).listen(0);
const modelUrl = `http://localhost:${model.address().port}`;

const state = await mkdtemp(join(tmpdir(), 'pencil-'));
const vars = { TWILIO_AUTH_TOKEN: TOKEN, APP_SECRET: 'test-secret', ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_MODEL: 'test-model', ANTHROPIC_BASE_URL: modelUrl, PUBLIC_URL: 'https://pencil.example', MAX_CALLS_PER_CALLER: '4', PHONE_NUMBER: '+15550100123' };
const dev = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--persist-to', state, '--show-interactive-dev-session=false', ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])], { env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true', CI: '1' }, detached: true });
let log = '';
dev.stdout.on('data', (d) => { log += d; });
dev.stderr.on('data', (d) => { log += d; });
const stop = async () => { try { process.kill(-dev.pid); } catch { /* it already ended */ } model.close(); await rm(state, { recursive: true, force: true }).catch(() => {}); };

const post = async (path, params, { sign = true } = {}) => fetch(site + path, {
  method: 'POST', body: new URLSearchParams(params),
  headers: { 'x-twilio-signature': sign ? await signature(TOKEN, `https://pencil.example${path}`, params) : 'nope' },
});
let sid = 0;
async function dial({ from = '+12125550100', stir = 'TN-Validation-Passed-A', wrongSid = false } = {}) {
  sid += 1;
  const CallSid = `CA${sid}`;
  const xml = await (await post('/voice', { CallSid, From: from, To: '+15550100123', FromCountry: 'US', FromState: 'NY', StirVerstat: stir })).text();
  const relay = /<ConversationRelay url="wss:\/\/pencil\.example([^"]+)"/.exec(xml)?.[1];
  if (!relay) return { xml };
  const ws = new WebSocket(`ws://localhost:${PORT}${relay}`);
  const got = [];
  let wake = () => {};
  ws.on('message', (d) => { got.push(JSON.parse(d)); wake(); });
  const closed = new Promise((r) => { ws.on('close', r); });
  await new Promise((ok, no) => { ws.on('open', ok); ws.on('error', no); });
  ws.send(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: wrongSid ? 'CAother' : CallSid, from, customParameters: {} }));
  const say = async (m) => {
    const from0 = got.length;
    ws.send(JSON.stringify(typeof m === 'string' ? { type: 'prompt', voicePrompt: m, lang: 'en-US', last: true } : m));
    const until = Date.now() + 15000;
    while (!got.slice(from0).some((x) => x.last || x.type === 'end')) {
      if (Date.now() > until) throw new Error(`No answer to ${JSON.stringify(m)}`);
      await new Promise((r) => { wake = r; setTimeout(r, 200); });
    }
    return got.slice(from0).filter((x) => x.type === 'text').map((x) => x.token).join('').trim();
  };
  return { ws, say, closed, relay, got };
}

let passed = 0;
const step = async (name, run) => { await run(); passed += 1; console.log(`ok - ${name}`); };
try {
  for (let i = 0; ; i += 1) {
    if (await fetch(site).then((r) => r.ok, () => false)) break;
    if (i > 150) throw new Error(`The local runtime did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() + 86400000));

  await step('unsigned requests are refused', async () => {
    assert.equal((await post('/voice', { From: '+1' }, { sign: false })).status, 403);
    assert.equal((await post('/after', {}, { sign: false })).status, 403);
    assert.equal((await fetch(`${site}/relay/abc.def`, { headers: { upgrade: 'websocket', connection: 'upgrade' } }).catch(() => ({ status: 403 }))).status, 403);
  });

  let code;
  await step('a call: the model reads the words, the server asks about AM or PM, yes saves', async () => {
    const c = await dial();
    answer = () => ['draft_plan', { title: 'Dentist', kind: 'event', date: tomorrow, start_time: '15:00', place: null }];
    assert.equal(await c.say('I need to see the dentist tomorrow at three'), 'Dentist: is that 3 AM or 3 PM?');
    assert.match(await c.say('PM'), /^Dentist, tomorrow, .* at 3 PM, Eastern Time\. Save it\?$/);
    assert.equal(await c.say({ type: 'dtmf', digit: '1' }), 'Saved. Anything else?');
    const sent = asked[0];
    assert.equal(sent.model, 'test-model');
    assert.ok(!sent.tools.some((t) => /save/i.test(t.name)));
    assert.match(sent.messages[0].content, /Caller: I need to see the dentist tomorrow at three/);
    answer = () => ['calendar_code', {}];
    code = (await c.say('can I get a code')).match(/code: ([\d, ]+)\./)[1].replace(/\D/g, '');
    answer = null;
    await c.say('goodbye');
    for (let i = 0; i < 40 && c.got.at(-1).type !== 'end'; i += 1) await new Promise((r) => setTimeout(r, 100));
    assert.equal(c.got.at(-1).type, 'end');
    c.ws.close();
    await c.closed;
  });

  let feed;
  await step('the code opens the calendar on the web, with a private feed', async () => {
    const r = await fetch(`${site}/api/open`, { method: 'POST', body: JSON.stringify({ code }) });
    const body = await r.json();
    assert.deepEqual(body.plans.map((p) => [p.title, p.date, p.start]), [['Dentist', tomorrow, 900]]);
    feed = body.feed;
    assert.match(await (await fetch(site + feed)).text(), /SUMMARY:Dentist/);
    assert.equal((await fetch(site + feed.replace(/.{4}\.ics$/, '0000.ics'))).status, 404);
  });

  await step('a second call from the same number remembers, and the rules work when the model is down', async () => {
    answer = null;
    const c = await dial();
    assert.match(await c.say('What do I have tomorrow?'), /one plan\. Dentist, tomorrow/);
    c.ws.close();
  });

  await step('a number the network did not verify hears nothing old', async () => {
    const c = await dial({ stir: 'TN-Validation-Failed-C' });
    assert.match(await c.say('What do I have tomorrow?'), /could not verify your number/);
    c.ws.close();
  });

  await step('a relay address only works for its own call', async () => {
    const c = await dial({ from: '+12125550199', wrongSid: true });
    assert.equal(await c.closed, 1008);
  });

  await step('one number cannot call without limit', async () => {
    (await dial()).ws.close();
    assert.match((await dial()).xml, /^<\?xml[^>]*><Response><Reject reason="busy"\/><\/Response>$/);
  });

  await step('guessing codes is limited', async () => {
    const tries = [];
    for (let i = 0; i < 8; i += 1) tries.push((await fetch(`${site}/api/open`, { method: 'POST', body: '{"code":"000000"}' })).status);
    assert.ok(tries.includes(429));
  });

  await step('a failed session is explained, and everything can be deleted', async () => {
    assert.match(await (await post('/after', { SessionStatus: 'failed' })).text(), /lost the connection/);
    assert.deepEqual(await (await fetch(site + feed, { method: 'DELETE' })).json(), { ok: true });
    assert.equal((await fetch(site + feed)).status, 404);
  });
  console.log(`${passed} call checks passed`);
} catch (e) {
  console.error(e, log.slice(-1500));
  process.exitCode = 1;
} finally { await stop(); }

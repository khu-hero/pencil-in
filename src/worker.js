import { Caller } from './caller.js';
import { Desk } from './desk.js';
import { GREETING } from './call.js';
import { CSS, HTML, JS } from './page.js';
import { callerId, connect, hangUp, makeTicket, readTicket, refuse, sayAndHangUp, signed } from './twilio.js';
import { guessZone, isZone } from './zone.js';

export { Caller, Desk };

const SAFE = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000',
};
const file = (body, type) => new Response(body, { headers: { ...SAFE, 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-cache' } });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...SAFE, 'content-type': 'application/json', 'cache-control': 'no-store' } });
const desk = (env) => env.DESK.get(env.DESK.idFromName('desk'));
const caller = (env, id) => env.CALLERS.get(env.CALLERS.idFromName(id));

/** Signatures cover the public address, which behind a tunnel differs from request.url. */
const base = (env, url) => (env.PUBLIC_URL || url.origin).replace(/\/$/, '');

async function twilioForm(request, env, url) {
  if (!env.TWILIO_AUTH_TOKEN || Number(request.headers.get('content-length') ?? 0) > 20000) return null;
  const params = Object.fromEntries(new URLSearchParams(await request.text()));
  return await signed(request, env.TWILIO_AUTH_TOKEN, base(env, url) + url.pathname + url.search, params) ? params : null;
}

async function voice(request, env, url) {
  const p = await twilioForm(request, env, url);
  if (!p) return new Response('Forbidden', { status: 403 });
  if (!env.APP_SECRET) return sayAndHangUp('This number is not set up yet.');
  // A withheld number gets a calendar of its own, deleted a day later.
  const hidden = !/^\+[1-9]\d{6,14}$/.test(p.From ?? '');
  const id = await callerId(env.APP_SECRET, hidden ? `call:${p.CallSid}` : p.From);
  if (!await desk(env).admit(id)) return refuse();
  const zone = guessZone(p, isZone(env.DEFAULT_TIME_ZONE) ? env.DEFAULT_TIME_ZONE : 'America/New_York');
  const known = !hidden && (env.TRUST_CALLER_ID === 'always' || p.StirVerstat === 'TN-Validation-Passed-A');
  const ticket = await makeTicket(env.APP_SECRET, { c: id, s: p.CallSid, z: zone, k: known, h: hidden, exp: Date.now() + 60000 });
  const root = base(env, url);
  return connect({ relay: `${root.replace(/^http/, 'ws')}/relay/${ticket}`, after: `${root}/after`, greeting: GREETING });
}

async function relay(request, env, ticket) {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
  const t = env.APP_SECRET ? await readTicket(env.APP_SECRET, ticket) : null;
  if (!t) return new Response('Forbidden', { status: 403 });
  const headers = new Headers(request.headers);
  headers.set('x-ticket', JSON.stringify(t));
  return caller(env, t.c).fetch(new Request(request, { headers }));
}

async function open(request, env) {
  if (Number(request.headers.get('content-length') ?? 0) > 200) return json({ error: 'That is not a code.' }, 400);
  const { code } = await request.json().catch(() => ({}));
  if (!/^\d{6}$/.test(code ?? '')) return json({ error: 'A code has six digits.' }, 400);
  const got = await desk(env).redeem(code, request.headers.get('cf-connecting-ip') ?? 'local');
  if (got.limited) return json({ error: 'Too many tries. Wait a minute and try again.' }, 429);
  if (!got.caller) return json({ error: 'That code is wrong or has expired. Ask for a new one on the phone.' }, 404);
  const who = caller(env, got.caller);
  const [list, key] = await Promise.all([who.list(), who.feedKey()]);
  return json({ ...list, plans: list.plans.map(({ title, kind, date, start, end, place }) => ({ title, kind, date, start, end, place })), feed: `/feed/${got.caller}/${key}.ics` });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const { method } = request;
    if (method === 'POST' && pathname === '/voice') return voice(request, env, url);
    if (method === 'POST' && pathname === '/after') {
      const p = await twilioForm(request, env, url);
      if (!p) return new Response('Forbidden', { status: 403 });
      return p.SessionStatus === 'failed' ? sayAndHangUp('Sorry, I lost the connection. Anything you said yes to is saved. Please call again.') : hangUp();
    }
    if (method === 'GET' && pathname.startsWith('/relay/')) return relay(request, env, pathname.slice(7));
    if (method === 'POST' && pathname === '/api/open') return open(request, env);
    const feed = /^\/feed\/([0-9a-f]{40})\/([0-9a-f]{32})\.ics$/.exec(pathname);
    if (feed && method === 'GET') {
      const ics = await caller(env, feed[1]).ics(feed[2]);
      return ics ? new Response(ics, { headers: { ...SAFE, 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'private, no-store' } }) : new Response('Not found', { status: 404 });
    }
    if (feed && method === 'DELETE') return json({ ok: await caller(env, feed[1]).forget(feed[2]) });
    if (method === 'GET' && pathname === '/') return file(HTML(/^\+[\d]{7,15}$/.test(env.PHONE_NUMBER ?? '') ? env.PHONE_NUMBER : ''), 'text/html');
    if (method === 'GET' && pathname === '/style.css') return file(CSS, 'text/css');
    if (method === 'GET' && pathname === '/app.js') return file(JS, 'text/javascript');
    return new Response('Not found', { status: 404 });
  },
};

// One Durable Object per caller: their plans, and the WebSockets of their calls.

import { DurableObject } from 'cloudflare:workers';
import { Call } from './call.js';
import { makeThink } from './claude.js';
import { limit } from './desk.js';
import { toIcs } from './ics.js';
import { hex, same } from './twilio.js';
import { isZone, local } from './zone.js';

const KEEP_DAYS = 60;
const MAX_PLANS = 300;
const random = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

export class Caller extends DurableObject {
  async zone() { return this.ctx.storage.get('zone'); }

  plans() { return this.ctx.storage.get('plans').then((p) => p ?? []); }

  async list() {
    const zone = (await this.zone()) ?? this.env.DEFAULT_TIME_ZONE;
    return { zone, today: local(new Date(), zone).today, plans: (await this.plans()).sort((a, b) => (a.date === b.date ? (a.start ?? -1) - (b.start ?? -1) : a.date < b.date ? -1 : 1)) };
  }

  /** The key in the calendar link. It is made once and stays valid until the data is deleted. */
  async feedKey() {
    let k = await this.ctx.storage.get('feed');
    if (!k) { k = random(16); await this.ctx.storage.put('feed', k); }
    return k;
  }
  async ics(key) {
    const k = await this.ctx.storage.get('feed');
    return k && same(k, key) ? toIcs(await this.plans()) : null;
  }
  async forget(key) {
    const k = await this.ctx.storage.get('feed');
    if (!k || !same(k, key)) return false;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return true;
  }
  /** Plans are deleted when nobody has called or saved for a while. */
  async alarm() { await this.ctx.storage.deleteAll(); }

  async fetch(request) {
    const ticket = JSON.parse(request.headers.get('x-ticket'));
    const { 0: client, 1: socket } = new WebSocketPair();
    socket.accept();
    this.converse(socket, ticket);
    return new Response(null, { status: 101, webSocket: client });
  }

  converse(socket, ticket) {
    const { env, ctx } = this;
    const { storage } = ctx;
    const send = (m) => { try { socket.send(JSON.stringify(m)); } catch { /* the caller hung up */ } };
    const store = {
      list: () => this.plans(),
      add: async (plan, zone) => {
        const plans = await this.plans();
        if (plans.length >= MAX_PLANS) return null;
        const id = random(8);
        const { title, kind, date, start, end, place } = plan;
        await storage.put('plans', [...plans, { id, title, kind, date, start, end, place, zone }]);
        return id;
      },
      remove: async (id) => storage.put('plans', (await this.plans()).filter((p) => p.id !== id)),
      zone: (zone) => storage.put('zone', zone),
      code: () => env.DESK.get(env.DESK.idFromName('desk')).issue(ticket.c),
    };
    const think = env.ANTHROPIC_API_KEY && env.ANTHROPIC_MODEL
      ? makeThink({ apiKey: env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL, baseURL: env.ANTHROPIC_BASE_URL || undefined, fallbacks: env.MODEL_FALLBACKS !== 'off' })
      : null;

    let call = null;
    let quiet;
    const listen = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        call?.say('Are you still there?');
        quiet = setTimeout(() => call?.end("I'll let you go. Goodbye."), 20000);
      }, 45000);
    };
    const longest = setTimeout(() => call?.end("We've reached the time limit for one call. Goodbye."), Math.min(limit(env.MAX_CALL_MINUTES, 5), 30) * 60000);
    const opened = (async () => {
      const saved = await this.zone();
      await storage.setAlarm(Date.now() + (ticket.h ? 1 : KEEP_DAYS) * 86400000);
      return isZone(saved) ? saved : ticket.z;
    })();

    socket.addEventListener('message', async ({ data }) => {
      let m;
      try { m = JSON.parse(data); } catch { return; }
      if (m.type === 'setup') {
        // The ticket was made for one call. A copied address is no use for another.
        if (m.callSid !== ticket.s || call) { socket.close(1008, 'wrong call'); return; }
        call = new Call({ send, store, think, zone: ticket.z, known: ticket.k, maxThinks: limit(env.MAX_MODEL_TURNS, 30) });
        call.zone = await opened;
        listen();
        return;
      }
      if (!call) return;
      listen();
      await opened;
      if (m.type === 'prompt' && m.last !== false) call.hear(m.voicePrompt);
      else if (m.type === 'dtmf') call.digit(m.digit);
      else if (m.type === 'interrupt') call.interrupted(m.utteranceUntilInterrupt);
    });
    const done = () => {
      clearTimeout(quiet);
      clearTimeout(longest);
      if (call) { call.over = true; call.abort?.abort(); }
      try { socket.close(1000, 'done'); } catch { /* already closed */ }
    };
    socket.addEventListener('close', done);
    socket.addEventListener('error', done);
  }
}

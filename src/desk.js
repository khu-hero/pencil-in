// One Durable Object for everyone: short codes for the web page, and daily limits that cap the bill.

import { DurableObject } from 'cloudflare:workers';

const CODE_MS = 30 * 60000;

/** A setting that is missing or mistyped falls back to the small default, never to "no limit". */
export const limit = (value, fallback) => (/^\d{1,6}$/.test(String(value ?? '').trim()) ? Number(value) : fallback);

export class Desk extends DurableObject {
  async issue(caller) {
    const codes = await this.codes();
    if (Object.keys(codes).length >= 500) return null;
    for (const c of Object.keys(codes)) if (codes[c].caller === caller) delete codes[c];
    let code;
    do code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0'); while (codes[code]);
    codes[code] = { caller, until: Date.now() + CODE_MS };
    await this.ctx.storage.put('codes', codes);
    return code;
  }

  async codes() {
    const codes = (await this.ctx.storage.get('codes')) ?? {};
    for (const c of Object.keys(codes)) if (codes[c].until < Date.now()) delete codes[c];
    return codes;
  }

  /** Six digits are few, so guesses are limited for each visitor and for everyone together. */
  async redeem(code, visitor) {
    const now = Date.now();
    this.tries = (this.tries ?? []).filter((t) => t.at > now - 60000);
    if (this.tries.length >= 30 || this.tries.filter((t) => t.visitor === visitor).length >= 6) return { limited: true };
    this.tries.push({ at: now, visitor });
    return { caller: (await this.codes())[code]?.caller ?? null };
  }

  async admit(caller) {
    const day = new Date().toISOString().slice(0, 10);
    let seen = await this.ctx.storage.get('calls');
    const month = day.slice(0, 7);
    const before = seen?.month === month ? seen.inMonth : 0;
    if (seen?.day !== day) seen = { day, month, inMonth: before, total: 0, by: {} };
    const mine = seen.by[caller] ?? 0;
    if (seen.inMonth >= limit(this.env.MAX_CALLS_PER_MONTH, 100)
      || seen.total >= limit(this.env.MAX_CALLS_PER_DAY, 20)
      || mine >= limit(this.env.MAX_CALLS_PER_CALLER, 10)) return false;
    seen.total += 1;
    seen.inMonth += 1;
    seen.by[caller] = mine + 1;
    await this.ctx.storage.put('calls', seen);
    return true;
  }
}

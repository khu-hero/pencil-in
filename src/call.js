// One phone call. Knows nothing about Twilio, Cloudflare or the model: it takes what the caller
// said and calls back with speech. Only `answerPending` can save or delete, and only on a plain yes.

import { addDays } from './parse/dates.js';
import * as en from './parse/en.js';
import { parse } from './parse/parse.js';
import { absolute, check, choose, hear } from './evidence.js';
import { sayDate, sayList, sayPlan, sayTime, verdict } from './speech.js';
import { isZone, local, zoneName } from './zone.js';

export const GREETING = "Hi, this is Pencil In. Tell me a plan, like dentist tomorrow at 3 PM, or ask what's on your calendar.";
const MORE = 'Anything else?';
const key = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(' ').filter((w) => w.length > 2 && !['the', 'and', 'with', 'for'].includes(w));

export class Call {
  /**
   * @param {object} o
   * @param {(m: object) => void} o.send      a ConversationRelay message for the caller
   * @param {object} o.store                  { list(), add(plan), remove(id), zone(z), code() }, all async
   * @param {Function|null} o.think           the model, or null to use the built-in rules only
   * @param {boolean} o.known                 whether earlier plans may be read out (see README, "Caller ID")
   */
  constructor({ send, store, think = null, zone, known = false, clock = () => new Date(), slowMs = 2500, limitMs = 9000, speakMs = (t) => 700 + t.length * 75, maxThinks = 30 }) {
    Object.assign(this, { send, store, think, zone, known, clock, slowMs, limitMs, speakMs, thinks: maxThinks });
    this.history = [];
    this.words = [];       // what the caller said since the current plan was started
    this.settled = {};     // answers to questions asked here
    this.queue = [];       // further plans from the same sentence
    this.pending = null;   // read back, waiting for yes
    this.question = null;  // asked, waiting for an answer
    this.before = null;    // the plan being corrected
    this.mine = new Set(); // ids saved during this call
    this.zoneSaid = false;
    this.notes = [];
    this.turn = 0;
    this.over = false;
  }

  get now() { return local(this.clock(), this.zone); }

  say(text, more = {}) { if (!this.over) this.send({ type: 'text', token: text, last: true, ...more }); }

  end(text) {
    if (this.over) return;
    this.say(text, { interruptible: false });
    this.over = true;
    this.abort?.abort();
    // "end" stops the session at once, so give the last words time to be spoken.
    setTimeout(() => this.send({ type: 'end', handoffData: JSON.stringify({ reason: 'finished' }) }), this.speakMs(text));
  }

  /** The caller talked over us. What they missed matters when it was the plan itself. */
  interrupted(heard = '') {
    this.notes.push(`The caller cut in. They only heard: "${heard.slice(-200)}"`);
    if (this.pending) this.pending.heard = heard.length >= this.pending.facts.length;
  }

  digit(d) {
    if (d === '1') return this.hear('yes');
    if (d === '2') return this.hear('no');
    return undefined;
  }

  /** Utterances are handled in order; a newer one stops a model reply still in progress. */
  hear(text) {
    const said = String(text ?? '').trim().slice(0, 1000);
    if (!said || this.over) return Promise.resolve();
    this.turn += 1;
    this.abort?.abort();
    const turn = this.turn;
    this.line = (this.line ?? Promise.resolve()).then(() => this.handle(said, turn)).catch(() => this.say('Sorry, something went wrong on my side. Could you say that again?'));
    return this.line;
  }

  async handle(text, turn) {
    if (this.pending) {
      const v = verdict(text);
      if (v) return this.answerPending(v === 'yes');
      // Anything else reopens the plan: a later "yes" must not save what was only half discussed.
      this.before = this.pending.plan ?? null;
      this.notes.push(`Not saved yet: ${this.pending.facts} Call the tool again with the full plan if it still stands or changes.`);
      this.pending = null;
      this.settled = {};
    }
    // "What time?" "Four."
    if (this.question?.field === 'time' && /^\W*(?:um+\W+|uh+\W+)?(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\W*$/i.test(text)) text = `at ${text}`;
    this.words.push(text);
    if (this.question) {
      const { input, field, options } = this.question;
      const picked = choose({ field, options }, text, this.now);
      if (picked !== undefined) {
        this.question = null;
        this.settled[field] = picked;
        return this.propose({ ...input, [field === 'date' ? 'date' : 'start_time']: picked });
      }
      if (verdict(text) === 'no') return this.drop();
      if (!this.think && field === 'title') {
        this.question = null;
        return this.propose({ ...input, title: text });
      }
    }
    // After the limit the built-in rules carry on, which cost nothing.
    if (this.think && this.thinks > 0) {
      this.thinks -= 1;
      if (await this.withModel(text, turn)) return undefined;
    }
    if (turn !== this.turn) return undefined;
    return this.withRules(text);
  }

  async answerPending(yes) {
    const { plan, remove } = this.pending;
    if (yes && !this.pending.heard) {
      // They said yes before the plan was read out in full, so read it once more, uninterrupted.
      this.pending.heard = true;
      return this.say(`Just so you hear all of it: ${this.pending.facts} Is that right?`, { interruptible: false });
    }
    this.pending = null;
    if (!yes) return this.drop();
    this.reset();
    if (remove) {
      await this.store.remove(remove.id);
      return this.next('Deleted.');
    }
    const id = await this.store.add(plan, this.zone);
    if (!id) return this.next("Your calendar is full, so I couldn't save that. Delete something first.");
    this.mine.add(id);
    return this.next('Saved.');
  }

  drop() {
    this.reset();
    this.pending = null;
    this.question = null;
    return this.next("Okay, I didn't save that.");
  }

  reset() { this.words = []; this.settled = {}; this.before = null; }

  next(lead) {
    const input = this.queue.shift();
    if (!input) return this.say(`${lead} ${MORE}`);
    this.words = [input.heard];
    return this.propose(input, `${lead} Next, `);
  }

  /** Checks a plan against the caller's words, then asks, or reads it back. Never saves. */
  async propose(input, lead = '') {
    const { today } = this.now;
    const got = check(input, this.words, this.now, { settled: this.settled, before: this.before });
    if (got.ask) {
      this.question = { input, field: got.ask, options: got.options };
      delete this.settled[got.ask];
      const name = String(input.title ?? '').trim();
      const passed = got.why === 'past' ? 'That time has already passed. ' : '';
      const [a, b] = got.options;
      let ask;
      if (got.ask === 'title') ask = 'What should I call it?';
      else if (got.ask === 'date') ask = got.options.length === 2 ? `do you mean ${sayDate(a, today)}, or ${sayDate(b, today)}?` : 'which day is that?';
      else ask = got.options.length === 2 ? `is that ${sayTime(a)} or ${sayTime(b)}?` : 'what time?';
      const text = name && got.ask !== 'title' ? `${name}: ${ask}` : ask;
      return this.say(`${lead}${passed}${text}`);
    }
    this.question = null;
    const { plan } = got;
    if (this.words.some((w) => /\b(?:every|each|weekly|daily|monthly)\b/i.test(w))) lead += "I can't repeat plans yet, so just this once: ";
    const zone = this.zoneSaid || plan.start === null ? '' : `, ${zoneName(this.zone, this.clock())}`;
    if (zone) this.zoneSaid = true;
    const facts = `${sayPlan(plan, today)}${zone}.`;
    const clash = plan.end === null ? null : (await this.visible()).find((e) => e.date === plan.date && e.end !== null && e.start < plan.end && plan.start < e.end);
    this.pending = { plan, facts: `${lead}${facts}`, heard: true };
    return this.say(`${lead}${facts}${clash ? ` It overlaps with ${clash.title}.` : ''} Save it?`);
  }

  /** Earlier plans are only read out when the phone network vouched for the caller's number. */
  async visible() {
    const all = await this.store.list();
    return (this.known ? all : all.filter((e) => this.mine.has(e.id))).sort((a, b) => (a.date + String(a.start ?? 0).padStart(4, '0') < b.date + String(b.start ?? 0).padStart(4, '0') ? -1 : 1));
  }

  async readOut({ from, to }) {
    const { today, minute } = this.now;
    const first = from && from > today ? from : today;
    const last = to && to >= first ? to : addDays(first, from ? 0 : 6);
    const list = (await this.visible()).filter((e) => e.date >= first && e.date <= last && !(e.date === today && e.start !== null && e.start < minute));
    const span = first === last ? sayDate(first, today) : `${sayDate(first, today)} through ${sayDate(last, today)}`;
    const hidden = this.known ? '' : ' I can only read plans from this call, because I could not verify your number.';
    if (!list.length) return this.say(`Nothing on your calendar for ${span}.${hidden} ${MORE}`);
    const some = list.slice(0, 5);
    return this.say(`You have ${list.length === 1 ? 'one plan' : `${list.length} plans`}. ${sayList(some.map((e) => sayPlan(e, today)))}.${list.length > 5 ? ` And ${list.length - 5} more.` : ''}${hidden} ${MORE}`);
  }

  async askRemove({ title, date }) {
    const want = key(String(title ?? ''));
    const { today } = this.now;
    const hits = (await this.visible()).filter((e) => e.date >= today && (!date || e.date === date) && (want.length ? want.some((w) => key(e.title).includes(w)) : Boolean(date)));
    if (!hits.length) return this.say(`I can't find that on your calendar. ${MORE}`);
    if (hits.length > 1) return this.say(`I found ${hits.length}: ${sayList(hits.slice(0, 4).map((e) => sayPlan(e, today)))}. Which one should I delete? Give me the name and the day.`);
    const facts = `Delete ${sayPlan(hits[0], today)}?`;
    this.pending = { remove: hits[0], facts, heard: true };
    return this.say(`${facts} Yes or no.`);
  }

  async setZone(zone) {
    if (!isZone(zone)) return this.say("I don't know that time zone. Which city are you in?");
    this.zone = zone;
    this.zoneSaid = false;
    await this.store.zone(zone);
    const said = `Okay, I'll use ${zoneName(zone, this.clock())}.`;
    // Dates and times may now mean something else, so a plan in progress is read back again.
    if (this.before) return this.propose({ ...this.before, start_time: undefined, date: undefined, ...asInput(this.before) }, `${said} `);
    return this.say(`${said} ${MORE}`);
  }

  async giveCode() {
    const code = await this.store.code();
    if (!code) return this.say(`I can't make a code right now. Please try again in a minute.`);
    const slow = [...code].join(', ');
    return this.say(`Open the Pencil In web page and type this code: ${slow}. Again, ${slow}. It works for thirty minutes. ${MORE}`);
  }

  async run({ name, input }, text) {
    switch (name) {
      case 'draft_plan': return this.propose({ ...input, heard: text });
      case 'read_calendar': return this.readOut(input);
      case 'delete_plan': return this.askRemove(input);
      case 'set_time_zone': return this.setZone(input.zone);
      case 'calendar_code': return this.giveCode();
      case 'end_call': return this.end('Goodbye.');
      default: return this.say('Sorry, could you say that another way?');
    }
  }

  /** Returns false when the model did not produce a usable turn, so the rules can take over. */
  async withModel(text, turn) {
    const { today, minute } = this.now;
    const notes = this.notes.splice(0);
    if (this.question) notes.push(`You asked about "${this.question.input.title ?? ''}": ${this.question.field}.`);
    const user = { role: 'user', content: `[${sayDate(today, '')} ${today}, ${sayTime(minute)}, ${this.zone}]${notes.map((n) => `\n[${n}]`).join('')}\nCaller: ${text}` };
    const abort = new AbortController();
    this.abort = abort;
    let spoke = false;
    const slow = setTimeout(() => { if (!spoke && turn === this.turn) this.send({ type: 'text', token: 'One moment. ', last: false }); }, this.slowMs);
    const limit = setTimeout(() => abort.abort(), this.limitMs);
    let reply = null;
    try {
      reply = await this.think({
        messages: [...this.history, user],
        signal: abort.signal,
        onText: (t) => { if (turn === this.turn && !this.over && t) { spoke = true; this.send({ type: 'text', token: t, last: false }); } },
      });
    } catch { /* timeout, refusal, network: the rules below answer instead */ }
    clearTimeout(slow);
    clearTimeout(limit);
    if (turn !== this.turn) {
      // The caller moved on. Keep their words, since the model never got to answer them.
      this.history.push(user);
      return true;
    }
    if (!reply) { if (spoke) this.send({ type: 'text', token: ' ', last: true }); return false; }
    this.history.push(user, { role: 'assistant', content: reply.content });
    if (!reply.calls.length) { this.send({ type: 'text', token: ' ', last: true }); return true; }

    const sent = [];
    const { send } = this;
    this.send = (m) => { if (m.type === 'text') sent.push(m.token); send(m); };
    try {
      const [first, ...rest] = reply.calls;
      const later = rest.filter((c) => c.name === 'draft_plan');
      if (first.name === 'draft_plan') this.queue = later.map((c) => ({ ...c.input, heard: text }));
      await this.run(first, text);
    } finally { this.send = send; }
    this.history.push({ role: 'user', content: reply.calls.map((c, i) => ({ type: 'tool_result', tool_use_id: c.id, content: i === 0 ? `Said to the caller: ${sent.join('')}` : c.name === 'draft_plan' ? 'Queued. It is read back after the first plan is settled.' : 'Not run. Ask again if it is still needed.' })) });
    return true;
  }

  /** Works without a model: fewer phrasings, same checks. */
  async withRules(spoken) {
    const text = absolute(spoken, this.now);
    const t = text.toLowerCase();
    const { today } = this.now;
    if (/\b(?:goodbye|bye|that's all|that is all|hang up|i'm done|nothing else)\b/.test(t) || (verdict(text) === 'no' && !this.question)) return this.end('Goodbye.');
    if (/\bcode\b/.test(t)) return this.giveCode();
    const dates = en.findDates(text, today).map((d) => d.options).filter((o) => o.length === 1).flat();
    if (/\b(?:what's|what is|what do i|what have i|do i have|anything on|read|list|check)\b/.test(t)) { this.reset(); return this.readOut({ from: dates[0] }); }
    const del = /\b(?:delete|cancel|remove)\b\s*(.*)/i.exec(text);
    if (del) { this.reset(); return this.askRemove({ title: parse(del[1], { today, lang: en })[0]?.title ?? '', date: dates[0] }); }

    const drafts = parse(text, { today, lang: en }).filter((d) => d.title || d.dateOptions.length || d.timeOptions.length);
    const said = hear([text], this.now);
    const base = this.question?.input ?? this.before;
    if (base && (said.dates.length || said.times.length)) {
      this.question = null;
      return this.propose({ ...asInput(base), ...(said.dates.length ? { date: undefined } : {}), ...(said.times.length ? { start_time: undefined } : {}) });
    }
    const inputs = drafts.map((d) => ({
      title: d.title, kind: d.kind, place: d.place, heard: text.slice(d.source.start, d.source.end) + (d.inherited ? ` ${d.dateOptions[0]}` : ''),
      date: d.dateOptions.length === 1 ? d.dateOptions[0] : undefined,
      start_time: d.timeOptions.length === 1 ? hhmm(d.timeOptions[0].start) : undefined,
    }));
    if (!inputs.length || (!said.dates.length && !said.times.length && !/\b(?:add|schedule|remind|book|put)\b/.test(t))) {
      this.reset();
      return this.say('I can add a plan, read your calendar, delete a plan, or give you a code for the web page. Tell me what it is, the day, and the time.');
    }
    const [first, ...rest] = inputs;
    this.queue = rest;
    this.words = [first.heard];
    return this.propose(first);
  }
}

const hhmm = (min) => `${String(Math.floor((min % 1440) / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const asInput = (p) => ({ ...p, start_time: typeof p.start === 'number' ? hhmm(p.start) : p.start_time });

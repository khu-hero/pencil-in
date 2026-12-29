// The model proposes a plan; this file checks it against the words the caller really said.
// It answers with a settled plan or with the one question that has to be asked first.

import * as en from './parse/en.js';
import { addDays, toIso } from './parse/dates.js';

const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twenty: 20, thirty: 30 };
const sayClock = (min) => `${Math.floor(min / 60) % 12 || 12}:${String(min % 60).padStart(2, '0')} ${min < 720 ? 'AM' : 'PM'}`;
const uniq = (a) => [...new Set(a)];

const FROM_NOW = /\bin\s+(?:about\s+)?(\d{1,3}|half an|an?|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty)\s+(minutes?|hours?)\b/gi;
const fromNow = (m) => Math.round((/^half/i.test(m[1]) ? 0.5 : NUM[m[1].toLowerCase()] ?? Number(m[1])) * (/^h/i.test(m[2]) ? 60 : 1));
/** "in 2 hours" as a clock time, for the parser. */
export const absolute = (text, now) => text.replace(FROM_NOW, (...m) => {
  const at = now.minute + fromNow(m);
  return `${at < 1440 ? 'today' : 'tomorrow'} at ${sayClock(at % 1440)}`;
});

/** Everything the caller has said about dates and times since the plan was started. */
export function hear(utterances, now) {
  const got = { dates: [], times: [], minutes: [], ends: [], allDay: false, halves: [] };
  for (const text of utterances) {
    got.dates.push(...en.findDates(text, now.today).map((d) => d.options));
    for (const t of en.findTimes(text)) {
      if (!t.options.length) continue;
      got.times.push(uniq(t.options.map((o) => o.start % 1440)));
      got.ends.push(...t.options.filter((o) => o.end !== null).map((o) => [o.start % 1440, o.end - o.start]));
    }
    got.minutes.push(...en.findDurations(text).map((d) => d.minutes));
    for (const m of text.matchAll(FROM_NOW)) {
      const at = now.minute + fromNow(m);
      got.times.push([at % 1440]);
      got.dates.push([addDays(now.today, Math.floor(at / 1440))]);
    }
    if (/\b(?:all|whole|entire)[ -]day\b/i.test(text)) got.allDay = true;
    if (/(?<!\bI\s)\ba\.?\s?m\b(?!\s+(?:i|not)\b)|\bmorning\b/i.test(text)) got.halves.push('am');
    if (/\b(?:p\.?\s?m\b|afternoon|evening|tonight)/i.test(text)) got.halves.push('pm');
  }
  return got;
}

const half = (min) => (min < 720 ? 'am' : 'pm');
const minuteOf = (s) => { const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s ?? ''); return m ? +m[1] * 60 + +m[2] : null; };
const dateOf = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? ''); return m ? toIso(+m[1], +m[2], +m[3]) : null; };

/**
 * `settled` holds answers to questions this server asked; `before` is the plan being corrected.
 * Returns { plan } or { ask: 'title' | 'date' | 'time', options, why }.
 */
export function check(input, utterances, now, { settled = {}, before = null } = {}) {
  const said = hear(utterances, now);
  const title = String(input.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!title) return { ask: 'title', options: [] };
  const kind = input.kind === 'deadline' ? 'deadline' : 'event';

  let date = settled.date ?? dateOf(input.date);
  if (!settled.date) {
    const sure = said.dates.filter((o) => o.length === 1).flat();
    const unsure = said.dates.filter((o) => o.length > 1);
    const doubt = unsure.find((o) => o.includes(date)) ?? (date ? null : unsure[0]);
    const carried = before && date === before.date;
    if (!date && sure.length) date = sure.at(-1);
    else if (doubt && !sure.includes(date) && !carried) return { ask: 'date', options: doubt.slice(0, 5) };
    else if (!date || (!sure.includes(date) && !carried)) return { ask: 'date', options: [] };
  }

  let start = settled.time ?? minuteOf(input.start_time);
  if (settled.time === undefined) {
    const sure = said.times.filter((o) => o.length === 1).flat();
    const unsure = said.times.filter((o) => o.length > 1);
    const carried = before && start !== null && start === before.start;
    if (start === null) {
      if (unsure.length || sure.length) {
        // "Make it four", said about a 3 PM plan, stays in the afternoon.
        const kept = before?.start != null ? unsure.at(-1)?.find((o) => half(o) === half(before.start)) : undefined;
        if (!unsure.length) start = sure.at(-1);
        else if (kept !== undefined) start = kept;
        else return { ask: 'time', options: unsure.at(-1) };
      } else if (kind !== 'deadline' && !said.allDay) return { ask: 'time', options: [] };
    } else if (!sure.includes(start) && !carried) {
      const doubt = unsure.find((o) => o.includes(start));
      if (!doubt) return { ask: 'time', options: unsure[0] ?? [] };
      // A later "PM", or the half of the day of the plan being corrected, settles it.
      const known = said.halves.at(-1) ?? (before?.start != null ? half(before.start) : null);
      if (known !== half(start)) return { ask: 'time', options: doubt };
    }
  }

  let length = 60;
  let saidEnd = false;
  if (start !== null) {
    const range = said.ends.filter(([s]) => s === start).at(-1);
    const minutes = range ? range[1] : said.minutes.at(-1);
    if (minutes) { length = minutes; saidEnd = true; }
  }
  if (date < now.today || (date === now.today && start !== null && start <= now.minute)) return { ask: start === null ? 'date' : 'time', options: [], why: 'past' };
  return {
    plan: {
      title, kind, date, start,
      place: String(input.place ?? '').trim().slice(0, 120),
      end: kind === 'deadline' || start === null ? null : start + length,
      saidEnd: saidEnd && kind !== 'deadline',
    },
  };
}

/** A short answer to a question with fixed options, such as "PM" or "the second one". */
export function choose(ask, text, now) {
  const t = text.toLowerCase();
  if (t.split(/\s+/).length > 8) return undefined;
  if (ask.field === 'time') {
    const times = en.findTimes(text).flatMap((x) => x.options.map((o) => o.start % 1440));
    const hits = ask.options.filter((o) => times.includes(o));
    if (hits.length === 1) return hits[0];
    const said = hear([text], now).halves;
    const inHalf = ask.options.filter((o) => said.includes(half(o)));
    if (inHalf.length === 1) return inHalf[0];
    if (!ask.options.length && uniq(times).length === 1) return times[0];
  } else {
    const dates = en.findDates(text, now.today);
    const hits = ask.options.filter((o) => dates.some((d) => d.options.length === 1 && d.options[0] === o));
    if (hits.length === 1) return hits[0];
    if (!ask.options.length && dates.length === 1 && dates[0].options.length === 1) return dates[0].options[0];
  }
  if (ask.options.length === 2) {
    if (/\b(?:first|earlier|sooner|this)\b/.test(t) && !/\b(?:second|later|next)\b/.test(t)) return ask.options[0];
    if (/\b(?:second|later|next|other)\b/.test(t) && !/\b(?:first|earlier|this)\b/.test(t)) return ask.options[1];
  }
  return undefined;
}

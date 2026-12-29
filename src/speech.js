// How the assistant says dates and times. Every fact a caller hears about a plan is written here,
// not by the model.

import { addDays, parts, weekday } from './parse/dates.js';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ordinal = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th'}`;

export const sayDate = (iso, today) => {
  const [, m, d] = parts(iso);
  const full = `${DAYS[weekday(iso)]}, ${MONTHS[m - 1]} ${ordinal(d)}`;
  if (iso === today) return `today, ${full}`;
  return today && iso === addDays(today, 1) ? `tomorrow, ${full}` : full;
};

export const sayTime = (min) => {
  const m = min % 1440;
  if (m === 720) return 'noon';
  if (m === 0) return 'midnight';
  const h = Math.floor(m / 60) % 12 || 12;
  return `${h}${m % 60 ? `:${String(m % 60).padStart(2, '0')}` : ''} ${m < 720 ? 'AM' : 'PM'}`;
};

export const sayPlan = (e, today) => {
  const day = sayDate(e.date, today);
  const place = e.place ? ` at ${e.place}` : '';
  if (e.kind === 'deadline') return `${e.title}, due ${day}${e.start === null ? '' : ` by ${sayTime(e.start)}`}`;
  if (e.start === null) return `${e.title}${place}, all day ${day}`;
  // Midnight belongs to two days in people's heads, so say which side of the night it is.
  if (e.start === 0) return `${e.title}${place}, at midnight as ${day} begins`;
  return `${e.title}${place}, ${day}${e.saidEnd ? ` from ${sayTime(e.start)} to ${sayTime(e.end)}` : ` at ${sayTime(e.start)}`}`;
};

export const sayList = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join('; ')}; and ${items.at(-1)}`);

const YES = /\b(?:yes|yeah|yep|yup|ya|sure|correct|right|exactly|perfect|great|good|okay|ok|absolutely|definitely|uh huh|mm hmm|that's|that is|it's|it is|sounds|looks|save|add|do|go|ahead|please|it|that|thanks|thank you|you|can|for me|delete|remove|confirm|confirmed)\b/g;
const SURE = /\b(?:yes|yeah|yep|yup|ya|sure|correct|right|exactly|perfect|good|great|okay|ok|absolutely|definitely|uh huh|mm hmm|save it|save that|add it|go ahead|do it|please do|delete it|remove it|confirm|confirmed)\b/;
const NO = /\b(?:no|nope|nah|not|don't|do not|never mind|nevermind|cancel|forget|scratch|stop|save|add|do|delete|remove|that's|it's|it|that|thanks|thank you|please|wrong|right)\b/g;
const NEG = /\b(?:no|nope|nah|not|don't|do not|never mind|nevermind|cancel|forget|scratch|stop|wrong)\b/;

/** 'yes' or 'no' only when the caller said nothing else. "Yes, but at four" is neither. */
export function verdict(text) {
  const t = text.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const rest = (re) => t.replace(re, '').replace(/\b(?:um|uh|oh|well|so|and|then)\b/g, '').trim();
  if (NEG.test(t)) return rest(NO) === '' ? 'no' : null;
  return SURE.test(t) && rest(YES) === '' ? 'yes' : null;
}

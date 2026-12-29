// Time zones. "Tomorrow at 3" only means something where the caller is.

import { addDays } from './parse/dates.js';

const STATES = {
  'America/New_York': 'CT DC DE FL GA IN KY MA MD ME MI NC NH NJ NY OH PA RI SC VA VT WV',
  'America/Chicago': 'AL AR IA IL KS LA MN MO MS ND NE OK SD TN TX WI',
  'America/Denver': 'CO MT NM UT WY ID',
  'America/Phoenix': 'AZ',
  'America/Los_Angeles': 'CA NV OR WA',
  'America/Anchorage': 'AK',
  'Pacific/Honolulu': 'HI',
};
const COUNTRIES = { KR: 'Asia/Seoul', JP: 'Asia/Tokyo', GB: 'Europe/London', IE: 'Europe/Dublin', FR: 'Europe/Paris', DE: 'Europe/Berlin', IN: 'Asia/Kolkata', SG: 'Asia/Singapore' };

export const isZone = (z) => {
  try { return typeof z === 'string' && z.includes('/') && Boolean(new Intl.DateTimeFormat('en', { timeZone: z })); } catch { return false; }
};
/** A first guess from the number. Callers can correct it, and hear it in the first read-back. */
export function guessZone({ FromCountry, FromState }, fallback) {
  if (FromCountry === 'US') return Object.keys(STATES).find((z) => STATES[z].split(' ').includes(FromState)) ?? fallback;
  return COUNTRIES[FromCountry] ?? fallback;
}
export function local(date, zone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date).map((x) => [x.type, x.value]));
  return { today: `${p.year}-${p.month}-${p.day}`, minute: +p.hour * 60 + +p.minute };
}
export const zoneName = (zone, date) => new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longGeneric' }).formatToParts(date).find((x) => x.type === 'timeZoneName').value;

/** The instant of a wall-clock time. A time the clocks skip moves forward with them. */
export function instant(iso, minute, zone) {
  const day = addDays(iso, Math.floor(minute / 1440));
  const wall = Date.parse(`${day}T00:00:00Z`) + (minute % 1440) * 60000;
  const offset = (t) => { const l = local(new Date(t), zone); return Date.parse(`${l.today}T00:00:00Z`) + l.minute * 60000 - Math.floor(t / 60000) * 60000; };
  let t = wall - offset(wall);
  if (offset(t) !== wall - t) t = wall - Math.min(offset(t), offset(t - 7200000));
  return new Date(t);
}

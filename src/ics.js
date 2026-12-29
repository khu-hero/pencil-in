import { addDays } from './parse/dates.js';
import { instant } from './zone.js';

const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
const fold = (line) => {
  const enc = new TextEncoder();
  let out = '';
  let size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > 74) { out += '\r\n '; size = 1; }
    out += ch;
    size += n;
  }
  return out;
};
const stamp = (d) => d.toISOString().replace(/[-:]|\.\d+/g, '');

/** Each plan keeps the zone it was made in, so a caller who moves does not shift old plans. */
export function toIcs(items, now = new Date()) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Pencil In//Phone//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Pencil In'];
  for (const e of items) {
    lines.push('BEGIN:VEVENT', `UID:${e.id}@pencil-in`, `DTSTAMP:${stamp(now)}`, `SUMMARY:${esc(e.kind === 'deadline' ? `Due: ${e.title}` : e.title)}`);
    if (e.start === null) lines.push(`DTSTART;VALUE=DATE:${e.date.replaceAll('-', '')}`, `DTEND;VALUE=DATE:${addDays(e.date, 1).replaceAll('-', '')}`);
    else {
      lines.push(`DTSTART:${stamp(instant(e.date, e.start, e.zone))}`);
      if (e.end !== null) lines.push(`DTEND:${stamp(instant(e.date, e.end, e.zone))}`);
    }
    if (e.place) lines.push(`LOCATION:${esc(e.place)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

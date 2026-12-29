import test from 'node:test';
import assert from 'node:assert/strict';
import { callerId, connect, makeTicket, readTicket, signature } from '../src/twilio.js';
import { guessZone, instant, isZone, local } from '../src/zone.js';
import { toIcs } from '../src/ics.js';

test('signatures match the ones made by the official twilio package', async () => {
  const p = { Digits: '1234', To: '+18005551212', From: '+14158675310', Caller: '+14158675310', CallSid: 'CA1234567890ABCDE' };
  assert.equal(await signature('12345', 'https://example.com/voice?foo=1&bar=2', p), '+7S5Nn3sX3HYXwIpV5Ufh7RfuBc=');
});

test('tickets expire and cannot be edited', async () => {
  const t = await makeTicket('s', { c: 'x', exp: 2000 });
  assert.equal((await readTicket('s', t, 1000)).c, 'x');
  assert.equal(await readTicket('s', t, 3000), null);
  assert.equal(await readTicket('other', t, 1000), null);
  assert.equal(await readTicket('s', `${btoa('{"c":"y","exp":9000}')}.${t.split('.')[1]}`, 1000), null);
  for (const bad of ['', '.', 'a.b.c', undefined]) assert.equal(await readTicket('s', bad), null);
});

test('callers are stored under a keyed hash', async () => {
  assert.match(await callerId('s', '+14155550100'), /^[0-9a-f]{40}$/);
  assert.notEqual(await callerId('s', '+14155550100'), await callerId('t', '+14155550100'));
});

test('TwiML is escaped', async () => {
  const x = await connect({ relay: 'wss://a/b?x=1&y="', after: 'https://a/after', greeting: 'Hi <you>' }).text();
  assert.match(x, /url="wss:\/\/a\/b\?x=1&amp;y=&quot;"/);
  assert.match(x, /welcomeGreeting="Hi &lt;you&gt;"/);
});

test('zones: guesses, summer time and skipped hours', () => {
  assert.equal(guessZone({ FromCountry: 'US', FromState: 'CO' }, 'x'), 'America/Denver');
  assert.equal(guessZone({ FromCountry: 'KR' }, 'x'), 'Asia/Seoul');
  assert.equal(guessZone({ FromCountry: 'ZZ' }, 'x'), 'x');
  assert.equal(isZone('Mars/Base'), false);
  assert.equal(instant('2027-01-06', 900, 'America/New_York').toISOString(), '2027-01-06T20:00:00.000Z');
  assert.equal(instant('2027-07-06', 900, 'America/New_York').toISOString(), '2027-07-06T19:00:00.000Z');
  assert.equal(instant('2027-01-06', 1500, 'Asia/Seoul').toISOString(), '2027-01-06T16:00:00.000Z');
  // 2:30 AM does not exist on March 14th 2027 in New York.
  assert.equal(local(instant('2027-03-14', 150, 'America/New_York'), 'America/New_York').minute, 210);
  // The morning the clocks change, and the evening before it.
  assert.equal(instant('2027-03-14', 600, 'America/New_York').toISOString(), '2027-03-14T14:00:00.000Z');
  assert.equal(instant('2027-03-13', 1380, 'America/New_York').toISOString(), '2027-03-14T04:00:00.000Z');
  assert.equal(instant('2027-11-07', 600, 'America/New_York').toISOString(), '2027-11-07T15:00:00.000Z');
});

test('ics uses instants, so any calendar shows the right time', () => {
  const ics = toIcs([{ id: 'a', title: 'Dentist, checkup', kind: 'event', date: '2027-01-06', start: 900, end: 960, place: '', zone: 'America/New_York' }], new Date(0));
  assert.match(ics, /DTSTART:20270106T200000Z\r\nDTEND:20270106T210000Z/);
  assert.match(ics, /SUMMARY:Dentist\\, checkup/);
});

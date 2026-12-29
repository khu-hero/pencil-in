import test from 'node:test';
import assert from 'node:assert/strict';
import { Call } from '../src/call.js';
import { verdict } from '../src/speech.js';

// Tuesday, January 5th 2027, 9:00 AM in New York.
const NOW = new Date('2027-01-05T14:00:00Z');
export function setup({ turns, ...opts } = {}) {
  const items = [];
  const out = [];
  const seen = [];
  const store = {
    list: async () => items,
    add: async (p, zone) => { const id = `e${items.length + 1}`; items.push({ ...p, zone, id }); return id; },
    remove: async (id) => { items.splice(items.findIndex((i) => i.id === id), 1); },
    zone: async () => {},
    code: async () => '482193',
  };
  const think = turns && (async (a) => {
    seen.push(a.messages);
    const t = turns.shift();
    if (typeof t === 'function') return t(a);
    if (!t) throw new Error('no model');
    if (t.text) a.onText(t.text);
    const calls = (t.calls ?? []).map(([name, input], i) => ({ id: `t${seen.length}${i}`, name, input }));
    return { content: [{ type: 'text', text: t.text ?? '-' }], calls };
  });
  const call = new Call({ send: (m) => out.push(m), store, think: think ?? null, zone: 'America/New_York', known: true, clock: () => NOW, speakMs: () => 0, ...opts });
  const said = async (text) => { out.length = 0; await call.hear(text); return out.filter((m) => m.type === 'text').map((m) => m.token).join('').trim(); };
  return { call, items, out, said, seen };
}

test('only a bare yes or no counts as an answer', () => {
  for (const y of ['Yes.', 'yeah', "Yes, that's right.", 'Sure, save it, please', 'OK', 'Sounds good, thank you', 'yep go ahead']) assert.equal(verdict(y), 'yes', y);
  for (const n of ['No.', "No, don't save it", 'nope', 'Cancel that', 'never mind', "No, that's wrong"]) assert.equal(verdict(n), 'no', n);
  for (const x of ['Yes, but at four', 'No, make it Thursday', 'What time was it?', 'I am not sure', 'yesterday', 'okay so the dentist is at 5', '', 'it', 'that']) assert.equal(verdict(x), null, x);
});

test('rules: a clear plan is read back, then saved on yes', async () => {
  const { said, items } = setup();
  assert.equal(await said('Dentist tomorrow at 3 PM'), 'Dentist, tomorrow, Wednesday, January 6th at 3 PM, Eastern Time. Save it?');
  assert.equal(items.length, 0);
  assert.equal(await said('Yes.'), 'Saved. Anything else?');
  assert.deepEqual({ ...items[0], id: 0 }, { id: 0, title: 'Dentist', kind: 'event', date: '2027-01-06', start: 900, end: 960, place: '', saidEnd: false, zone: 'America/New_York' });
});

test('rules: AM or PM is asked, and a short answer settles it', async () => {
  const { said, items } = setup();
  assert.equal(await said('Dentist tomorrow at 3'), 'Dentist: is that 3 AM or 3 PM?');
  assert.match(await said('In the afternoon'), /at 3 PM/);
  assert.match(await said('No'), /didn't save/);
  assert.equal(items.length, 0);
});

test('rules: a bare number answers "what time", and is still checked', async () => {
  const { said } = setup();
  assert.match(await said('Dentist tomorrow'), /what time\?/);
  assert.match(await said('Four.'), /4 AM or 4 PM/);
  assert.match(await said('4 PM'), /January 6th at 4 PM/);
});

test('rules: next Friday is asked, then the time', async () => {
  const { said } = setup();
  assert.match(await said('Trip next Friday at 2'), /do you mean Friday, January 8th, or Friday, January 15th\?/);
  assert.match(await said('the second one'), /2 AM or 2 PM/);
  assert.match(await said('PM'), /January 15th at 2 PM/);
});

test('rules: several plans in one sentence are settled one by one', async () => {
  const { said, items } = setup();
  assert.match(await said('Dentist tomorrow at 3 PM and the history essay is due Friday'), /^Dentist/);
  assert.match(await said('yes'), /^Saved\. Next, History essay, due Friday, January 8th\. Save it\?/);
  await said('yes');
  assert.deepEqual(items.map((i) => [i.title, i.kind, i.start]), [['Dentist', 'event', 900], ['History essay', 'deadline', null]]);
});

test('rules: a correction reopens the plan', async () => {
  const { said, items } = setup();
  await said('Dentist tomorrow at 3 PM');
  assert.match(await said('No, make it 4'), /at 4 PM/);
  await said('yes');
  assert.equal(items[0].start, 960);
});

test('rules: reading, deleting, the code and goodbye', async () => {
  const { said, items, out } = setup();
  await said('Dentist tomorrow at 3 PM'); await said('yes');
  assert.match(await said("What's on tomorrow?"), /one plan\. Dentist, tomorrow/);
  assert.match(await said('Cancel the dentist'), /Delete Dentist, tomorrow.*Yes or no/);
  assert.equal(items.length, 1);
  assert.match(await said('yes'), /Deleted/);
  assert.equal(items.length, 0);
  assert.match(await said('Can I get a code?'), /4, 8, 2, 1, 9, 3/);
  await said('Goodbye');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(out.at(-1).type, 'end');
});

test('model: a time the caller never said is not accepted', async () => {
  const { said, items } = setup({ turns: [{ calls: [['draft_plan', { title: 'Dentist', kind: 'event', date: '2027-01-06', start_time: '15:00' }]] }] });
  assert.equal(await said('I have to see the dentist tomorrow'), 'Dentist: what time?');
  assert.equal(items.length, 0);
});

test('model: its AM or PM guess is not accepted either', async () => {
  const { said } = setup({ turns: [{ calls: [['draft_plan', { title: 'Dentist', kind: 'event', date: '2027-01-06', start_time: '15:00' }]] }] });
  assert.equal(await said('dentist tomorrow at three'), 'Dentist: is that 3 AM or 3 PM?');
  assert.match(await said('three PM'), /Wednesday, January 6th at 3 PM/);
});

test('model: a wrong day is caught', async () => {
  const { said } = setup({ turns: [{ calls: [['draft_plan', { title: 'Dentist', kind: 'event', date: '2027-01-07', start_time: '15:00' }]] }] });
  assert.match(await said('dentist tomorrow at 3 PM'), /which day/);
});

test('model: "yes, but" never saves, and the old plan cannot be saved by a later yes', async () => {
  const { said, items } = setup({ turns: [
    { calls: [['draft_plan', { title: 'Dentist', kind: 'event', date: '2027-01-06', start_time: '15:00' }]] },
    { text: 'What should change?' },
    { text: 'Okay.' },
  ] });
  await said('dentist tomorrow at 3 PM');
  await said('Yes, but wait a second');
  await said('Yes');
  assert.equal(items.length, 0);
});

test('model: a yes over a read-back that was cut off gets the plan read again', async () => {
  const { call, said, items, out } = setup({ turns: [{ calls: [['draft_plan', { title: 'Dentist', kind: 'event', date: '2027-01-06', start_time: '15:00' }]] }] });
  await said('dentist tomorrow at 3 PM');
  call.interrupted('Dentist, tomorrow');
  assert.match(await said('yes'), /hear all of it: Dentist, tomorrow, Wednesday, January 6th at 3 PM/);
  assert.equal(out[0].interruptible, false);
  assert.equal(items.length, 0);
  await said('yes');
  assert.equal(items.length, 1);
});

test('model: failures and slow replies fall back to the rules', async () => {
  const broken = setup({ turns: [null] });
  assert.match(await broken.said('Dentist tomorrow at 3 PM'), /Save it\?/);
  const slow = setup({ slowMs: 10, limitMs: 40, turns: [({ signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('aborted'))))] });
  assert.match(await slow.said('Dentist tomorrow at 3 PM'), /^One moment\. .*Dentist, tomorrow.*Save it\?/);
});

test('model: after the limit the rules answer, and the model is not called', async () => {
  const { said, seen } = setup({ maxThinks: 1, turns: [{ text: 'Hi.' }, { text: 'Never used.' }] });
  await said('hello there');
  assert.match(await said('Dentist tomorrow at 3 PM'), /Save it\?/);
  assert.equal(seen.length, 1);
});

test('model: a newer sentence stops the older reply, and both reach the model', async () => {
  const { call, out, seen } = setup({ turns: [({ signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('aborted')))), { text: 'Sure.' }] });
  const first = call.hear('Dentist');
  await new Promise((r) => setTimeout(r, 5));
  await Promise.all([first, call.hear('actually, what can you do?')]);
  assert.equal(out.map((m) => m.token).join('').trim(), 'Sure.');
  assert.deepEqual(seen[1].map((m) => m.content.split('Caller: ')[1]), ['Dentist', 'actually, what can you do?']);
});

test('model: history alternates tool calls with their results', async () => {
  const { said, call } = setup({ turns: [{ calls: [['draft_plan', { title: 'A', kind: 'event', date: '2027-01-06', start_time: '15:00' }], ['draft_plan', { title: 'B', kind: 'deadline', date: '2027-01-08' }]] }] });
  await said('A tomorrow at 3 PM and B due Friday');
  assert.equal(call.history.at(-1).content.length, 2);
  assert.match(call.history.at(-1).content[0].content, /Said to the caller: A, tomorrow/);
  assert.match(await said('yes'), /Next, B, due Friday, January 8th/);
});

test('an unverified number hears only plans from this call', async () => {
  const { said, items } = setup({ known: false });
  items.push({ id: 'old', title: 'Secret', kind: 'event', date: '2027-01-06', start: 600, end: 660, place: '' });
  assert.match(await said('What do I have tomorrow?'), /Nothing on your calendar.*could not verify/);
  assert.match(await said('delete secret'), /can't find/);
  await said('Dentist tomorrow at 10 AM'); // overlaps with Secret, which must not leak
  assert.doesNotMatch(await said('What do I have tomorrow?'), /Secret/);
});

test('a changed time zone is used and said again', async () => {
  const { said } = setup({ turns: [{ calls: [['draft_plan', { title: 'Call', kind: 'event', date: '2027-01-06', start_time: '15:00' }]] }, { calls: [['set_time_zone', { zone: 'America/Denver' }]] }] });
  await said('Call tomorrow at 3 PM');
  assert.match(await said("I'm in Denver"), /Mountain Time.*Call, tomorrow, Wednesday, January 6th at 3 PM, Mountain Time\. Save it\?/);
});

test('rules: "in two hours" and repeating plans', async () => {
  const { said } = setup();
  assert.equal(await said('remind me to call mom in 2 hours'), 'Call mom, today, Tuesday, January 5th at 11 AM, Eastern Time. Save it?');
  await said('yes');
  assert.match(await said('gym every Monday at 7 PM'), /can't repeat plans yet, so just this once: Gym, Monday, January 11th at 7 PM/);
  await said('no');
  assert.match(await said('call Sam in 16 hours'), /tomorrow, Wednesday, January 6th at 1 AM/);
});

test('past times are refused', async () => {
  const { said } = setup();
  assert.match(await said('Coffee today at 8 AM'), /already passed.*what time/);
});

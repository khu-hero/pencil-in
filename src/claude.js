// The model's part: understand the caller and pick a tool. It has no tool that saves or deletes.

import Anthropic from '@anthropic-ai/sdk';

const SYSTEM = `You are Pencil In, a calendar assistant on a phone call. Your words are read aloud, so use short plain sentences with no lists, symbols or markup.

For anything to do with the calendar, call a tool and write no text of your own. The system speaks the result: it reads the plan back, asks what is missing, and saves only after the caller says yes. Never say that something is saved, changed or deleted, and never state a plan's date or time yourself.

draft_plan: call it as soon as you know what the plan is, even with details missing. Leave a field null when the caller did not say it. The system checks each date and time against the caller's own words and asks about AM or PM, so give your best reading and do not ask first. When the caller corrects a plan, call it again with the whole plan. Call it once per plan when there are several.
Write titles as the caller would write them on a calendar: "Dentist", "Lunch with Sam". Use kind "deadline" for things that are due.

Repeating plans are not supported yet. Say so in one sentence and offer to add the first one.
If the caller names their city or time zone, call set_time_zone.
If they want to see the calendar on a screen or add it to another calendar, call calendar_code.
If the caller is done, call end_call.
Without a tool, answer in one or two short sentences and steer back to the calendar. Lines in square brackets come from the system, not the caller.`;

const nullable = (description) => ({ anyOf: [{ type: 'string' }, { type: 'null' }], description });
const tool = (name, description, properties = {}) => ({
  name, description, strict: true,
  input_schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
});
export const TOOLS = [
  tool('draft_plan', 'Read a plan back to the caller, or ask for what is missing. Does not save.', {
    title: { type: 'string' },
    kind: { type: 'string', enum: ['event', 'deadline'] },
    date: nullable('YYYY-MM-DD, or null if the caller gave no day'),
    start_time: nullable('24-hour HH:MM, or null if the caller gave no time. For a deadline, the time it is due.'),
    place: nullable('Where, if the caller said so'),
  }),
  tool('read_calendar', 'Read plans out to the caller.', { from: nullable('First day, YYYY-MM-DD. Null means today.'), to: nullable('Last day, YYYY-MM-DD') }),
  tool('delete_plan', 'Find a plan and ask the caller to confirm deleting it. Does not delete.', { title: nullable('Words from its title'), date: nullable('YYYY-MM-DD') }),
  tool('set_time_zone', "Change the caller's time zone.", { zone: { type: 'string', description: 'IANA name, such as America/Denver' } }),
  tool('calendar_code', 'Give the caller a short code that opens their calendar on the web page.'),
  tool('end_call', 'Say goodbye and hang up.'),
];
const FIELDS = Object.fromEntries(TOOLS.map((t) => [t.name, Object.keys(t.input_schema.properties)]));

export function makeThink({ apiKey, model, baseURL, fallbacks = true }) {
  const client = new Anthropic({ apiKey, baseURL, maxRetries: 1, timeout: 8000 });
  return async ({ messages, signal, onText }) => {
    const stream = client.beta.messages.stream({
      model,
      max_tokens: 2000,
      output_config: { effort: 'low' },
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      tools: TOOLS,
      messages,
      ...(fallbacks ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
    }, { signal });
    stream.on('text', onText);
    const reply = await stream.finalMessage();
    if (reply.stop_reason !== 'end_turn' && reply.stop_reason !== 'tool_use') throw new Error(`Unusable turn: ${reply.stop_reason}`);
    const calls = reply.content.filter((b) => b.type === 'tool_use').map((b) => ({
      id: b.id,
      name: b.name,
      input: Object.fromEntries((FIELDS[b.name] ?? []).map((k) => [k, typeof b.input?.[k] === 'string' ? b.input[k] : undefined])),
    }));
    if (!calls.length && !reply.content.some((b) => b.type === 'text' && b.text.trim())) throw new Error('Empty turn');
    return { content: reply.content, calls };
  };
}

# Pencil In

A calendar you call. Say "dentist tomorrow at three" and it asks "3 AM or 3 PM?", reads the plan back, and saves it only when you say yes.

Built on [Twilio ConversationRelay](https://www.twilio.com/docs/voice/conversationrelay), Claude, and Cloudflare Workers.

## The idea

A voice agent that mishears a time and saves it anyway is worse than no agent. So the model in Pencil In has no tool that saves or deletes anything.

1. ConversationRelay turns the caller's speech into text and sends it over a WebSocket.
2. Claude works out what the caller wants and drafts a plan with a tool call.
3. The server compares the draft with the words the caller really said. If the caller never gave a time, it asks for one. If they said "at three", it asks which three. If they said "next Friday", it asks which Friday.
4. The server, not the model, reads the plan back with the weekday, the date and the time zone.
5. A plain "yes", or key 1, saves it. "Yes, but make it four" does not: it reopens the plan.

If the caller talks over the read-back and then says yes, the plan is read once more before it is saved, because they may not have heard the part that was wrong.

## Try it without a phone

```bash
npm install
```

```bash
npm run talk
```

This is the same conversation, typed. It uses the built-in rules unless `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL` are set.

## Tests

```bash
npm test
```

```bash
npm run test:worker
```

The second command runs the real Worker in Cloudflare's local runtime, with a script playing Twilio and another playing the model. Neither command makes a call or uses an account. They do not test speech recognition, real latency, or how well the model understands people. Only real calls do.

## Put it on a phone number

You need a Cloudflare account, a Twilio account with a voice number, and an Anthropic API key.

1. Set `ANTHROPIC_MODEL` in `wrangler.jsonc` to the Claude model you want. Models without server-side fallbacks also need `"MODEL_FALLBACKS": "off"`.
2. Sign in and deploy:

   ```bash
   npx wrangler login
   ```

   ```bash
   npm run deploy
   ```

3. Copy the `https://pencil-in.….workers.dev` address it prints into `PUBLIC_URL`, and your number into `PHONE_NUMBER` in the form `+12125550100`.
4. Add the secrets. Each command asks for the value, so it stays out of your shell history. `APP_SECRET` is any long random string. Changing it later disconnects callers from their saved plans.

   ```bash
   npx wrangler secret put TWILIO_AUTH_TOKEN
   ```

   ```bash
   npx wrangler secret put APP_SECRET
   ```

   ```bash
   npx wrangler secret put ANTHROPIC_API_KEY
   ```

5. Run `npm run deploy` again.
6. In the Twilio Console, turn on ConversationRelay for your account if it asks you to accept its AI terms. Then open your number, and under "A call comes in" choose Webhook, `https://YOUR-ADDRESS/voice`, HTTP POST.
7. Call it.

### Settings

| Name | Meaning |
| --- | --- |
| `DEFAULT_TIME_ZONE` | Used when the number does not suggest a zone. Callers can say "I'm in Denver" to change theirs. |
| `TRUST_CALLER_ID` | `verified` or `always`. See Caller ID. |
| `MAX_CALLS_PER_MONTH`, `MAX_CALLS_PER_DAY` | 100 and 20. Calls over the limit get a busy tone and are not picked up. Set the first to `0` to stop all calls. |
| `MAX_CALLS_PER_CALLER` | 10 a day from one number. |
| `MAX_CALL_MINUTES`, `MAX_MODEL_TURNS` | 5 minutes, and 30 requests to Claude in one call. After that the built-in rules take over. |

A setting that is missing or mistyped falls back to these defaults.

### Cost

Twilio listed these US prices in December 2026: $0.07 a minute for ConversationRelay, $0.0085 a minute for an incoming local call, and $1.15 a month for a local number. At the default limits of 100 calls of 5 minutes, that is at most about $40 a month. Claude usage is extra. Cloudflare's free plan covers about 28 hours of calls a day.

The limits in this code are a second line of defense. Set the first one with each company: use prepaid credit, and leave auto-recharge off at Twilio and auto-reload off at Anthropic. Then the most you can lose is what you paid in.

Your keys are never in this repository. They live in Cloudflare's secret storage, and someone who copies this code runs it on their own accounts.

## Privacy

- **Caller ID.** Phone numbers can be faked. Plans from earlier calls are read out only when the phone network fully vouches for the number (STIR/SHAKEN level A). Other callers can still add plans. Calls from outside the US are usually not vouched for. `TRUST_CALLER_ID` set to `always` turns this check off, so use it only for a demo with no real plans in it.
- **Numbers.** The database stores a keyed hash of the number, never the number.
- **Words.** Pencil In does not store or log what callers say. Twilio and Anthropic process it under their own terms.
- **Web page.** The code read out on the phone lasts 30 minutes and guesses are limited. The calendar link lasts until the caller chooses Delete everything.
- **Deletion.** Plans are deleted 60 days after the last call. Plans from a withheld number are deleted after a day.

## Limits

It speaks English only. It does not do repeating plans, and it does not send texts or reminders.

## Where things are

| File | What it does |
| --- | --- |
| `src/call.js` | The conversation: asking, reading back, saving on yes, interruptions |
| `src/evidence.js` | Checks a draft against the caller's words |
| `src/claude.js` | The prompt and tools |
| `src/parse/` | Finds dates and times in English |
| `src/worker.js`, `src/twilio.js` | Web addresses, Twilio signatures and TwiML |
| `src/caller.js`, `src/desk.js` | Storage, codes and limits |

## License

MIT

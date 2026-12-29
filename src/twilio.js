// Twilio request signatures, TwiML, and the short-lived ticket that ties a WebSocket to one call.

const enc = new TextEncoder();
const hmac = async (hash, secret, data) => {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
};
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const url64 = (bytes) => b64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
export function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** X-Twilio-Signature: HMAC-SHA1 of the public URL followed by the sorted form fields. */
export const signature = async (token, url, params) => b64(await hmac('SHA-1', token, url + Object.keys(params).sort().map((k) => k + params[k]).join('')));
export const signed = async (request, token, url, params) => same(request.headers.get('x-twilio-signature'), await signature(token, url, params));

/** Callers are stored under a keyed hash, so the database holds no phone numbers. */
export const callerId = async (secret, number) => hex(await hmac('SHA-256', secret, `caller:${number}`)).slice(0, 40);

export async function makeTicket(secret, data) {
  const body = url64(enc.encode(JSON.stringify(data)));
  return `${body}.${url64(await hmac('SHA-256', secret, `ticket:${body}`))}`;
}
export async function readTicket(secret, ticket, now = Date.now()) {
  const [body, mac, extra] = String(ticket).split('.');
  if (!body || !mac || extra !== undefined || !same(mac, url64(await hmac('SHA-256', secret, `ticket:${body}`)))) return null;
  const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))));
  return data.exp > now ? data : null;
}

const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xml = (inner) => new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`, { headers: { 'content-type': 'text/xml; charset=utf-8', 'cache-control': 'no-store' } });
export const sayAndHangUp = (text) => xml(`<Say>${attr(text)}</Say><Hangup/>`);
/** Not picked up, so Twilio does not bill it. The caller hears a busy tone. */
export const refuse = () => xml('<Reject reason="busy"/>');
export const hangUp = () => xml('<Hangup/>');
export function connect({ relay, after, greeting }) {
  const a = {
    url: relay, welcomeGreeting: greeting, language: 'en-US', interruptible: 'any', welcomeGreetingInterruptible: 'any',
    // "Mm-hmm" while a plan is being read out should not cut it off.
    ignoreBackchannel: 'true', dtmfDetection: 'true', hints: 'dentist,deadline,calendar,tomorrow,noon,midnight',
  };
  return xml(`<Connect action="${attr(after)}"><ConversationRelay ${Object.entries(a).map(([k, v]) => `${k}="${attr(v)}"`).join(' ')}/></Connect>`);
}

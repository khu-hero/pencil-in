import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// desk.js needs Cloudflare's runtime, so take only the one function out of it.
const src = readFileSync(new URL('../src/desk.js', import.meta.url), 'utf8');
const limit = new Function(`return ${/export const limit = (.*);/.exec(src)[1]}`)();

test('a missing or mistyped limit never means unlimited', () => {
  for (const bad of [undefined, null, '', 'abc', '-1', '1e9', 'Infinity', '99999999']) assert.equal(limit(bad, 20), 20, String(bad));
  assert.equal(limit('0', 20), 0);
  assert.equal(limit('7', 20), 7);
});

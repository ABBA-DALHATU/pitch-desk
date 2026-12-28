// The limit as the route uses it: the memory store counts a fixed window and stays bounded, two limiters on one
// shared store behave as one, two limiters on their own memory each give the limit again, and a shared store that
// fails or hangs leaves the limit counting in memory.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRateLimit, memoryStore, networkOf, storeFromEnvironment, tooManyRequests, upstashStore, visitorAddress,
} from './rateLimit.ts';
import type { StoreFetch } from './rateLimit.ts';

const MINUTE = 60_000;

// A stand-in for the database's REST API: it runs the count the script asks for, in memory, and records each call.
function playedRedis() {
  const keys = new Map<string, { count: number; endsAt: number }>();
  const calls: { url: string; authorization: string | null; command: string[] }[] = [];
  let now = 0;
  const send: StoreFetch = async (url, init) => {
    const command = JSON.parse(String(init.body)) as string[];
    calls.push({ url, authorization: new Headers(init.headers).get('authorization'), command });
    const [, , , key, windowMs] = command;
    let entry = keys.get(key);
    if (!entry || entry.endsAt <= now) {
      entry = { count: 0, endsAt: now + Number(windowMs) };
      keys.set(key, entry);
    }
    entry.count += 1;
    return Response.json({ result: [entry.count, entry.endsAt - now] });
  };
  return { send, calls, at: (time: number) => { now = time; } };
}

async function takeTimes(take: ReturnType<typeof createRateLimit>, address: string, times: number, now = 0) {
  let passed = 0;
  for (let count = 0; count < times; count += 1) {
    passed += (await take(address, now)).ok ? 1 : 0;
  }
  return passed;
}

test('the memory store passes the limit, refuses the next request with the time left, and starts again', async () => {
  const take = createRateLimit({ limit: 3, windowMs: MINUTE });
  assert.equal(await takeTimes(take, '203.0.113.5', 3), 3);
  assert.deepEqual(await take('203.0.113.5', 20_500), { ok: false, retryAfterSeconds: 40, store: 'memory' });
  assert.equal((await take('203.0.113.6', 20_500)).ok, true, 'another address has its own count');
  assert.equal((await take('203.0.113.5', MINUTE)).ok, true, 'the window ended');
});

test('the memory store counts a new address as over the limit while every place is taken', async () => {
  const take = createRateLimit({ limit: 3, windowMs: MINUTE, store: memoryStore(2) });
  assert.equal((await take('203.0.113.1', 0)).ok, true);
  assert.equal((await take('203.0.113.2', 1_000)).ok, true);
  assert.deepEqual(await take('203.0.113.3', 2_000), { ok: false, retryAfterSeconds: 58, store: 'memory' });
  assert.equal((await take('203.0.113.3', MINUTE)).ok, true, 'the first window ended and left its place');
});

test('an IPv6 address is counted with its /64 network, and an IPv4 address inside an IPv6 one as itself', () => {
  assert.equal(networkOf('2001:db8:aa:1:ffff:ffff:ffff:1'), '2001:db8:aa:1');
  assert.equal(networkOf('2001:0db8:00aa:0001::9'), '2001:db8:aa:1');
  assert.equal(networkOf('2001:db8::1'), '2001:db8:0:0');
  assert.equal(networkOf('::1'), '0:0:0:0');
  assert.equal(networkOf('::ffff:198.51.100.7'), '198.51.100.7');
  assert.equal(networkOf('198.51.100.7'), '198.51.100.7');
});

test('two copies of the server on one shared store give a visitor the limit once', async () => {
  const redis = playedRedis();
  const copy = () => createRateLimit({
    limit: 5, windowMs: MINUTE, store: upstashStore({ url: 'https://redis.test', token: 'secret', fetch: redis.send }),
  });
  const [first, second] = [copy(), copy()];
  const passed = await takeTimes(first, '203.0.113.9', 4) + await takeTimes(second, '203.0.113.9', 4);
  assert.equal(passed, 5);
  assert.deepEqual(await second('203.0.113.9', 0), { ok: false, retryAfterSeconds: 60, store: 'shared' });
  assert.equal(redis.calls[0].url, 'https://redis.test');
  assert.equal(redis.calls[0].authorization, 'Bearer secret');
  assert.deepEqual(redis.calls[0].command.slice(2), ['1', 'mcp-limit:203.0.113.9', '60000']);
});

test('two copies of the server on their own memory give a visitor the limit twice', async () => {
  const [first, second] = [createRateLimit({ limit: 5 }), createRateLimit({ limit: 5 })];
  const passed = await takeTimes(first, '203.0.113.9', 8) + await takeTimes(second, '203.0.113.9', 8);
  assert.equal(passed, 10);
});

test('a shared store that fails leaves the limit counting in memory, and says so once a minute', async () => {
  const failures: unknown[] = [];
  const refused: StoreFetch = async () => Response.json({ error: 'WRONGPASS' }, { status: 401 });
  const take = createRateLimit({
    limit: 2, windowMs: MINUTE, store: upstashStore({ url: 'https://redis.test', token: 'old', fetch: refused }),
    onStoreFailure: (failure) => failures.push(failure),
  });
  assert.deepEqual(await take('203.0.113.4', 0), { ok: true, retryAfterSeconds: 60, store: 'memory' });
  assert.equal((await take('203.0.113.4', 10)).ok, true);
  assert.equal((await take('203.0.113.4', 20)).ok, false, 'the memory of the copy still limits');
  assert.equal(failures.length, 1);
  assert.match(String(failures[0]), /the shared store answered 401 WRONGPASS/);
  await take('203.0.113.4', MINUTE + 20);
  assert.equal(failures.length, 2, 'a minute later it says so again');
});

test('a shared store that does not answer in time falls back too', async () => {
  const silent: StoreFetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  });
  const take = createRateLimit({
    limit: 2, store: upstashStore({ url: 'https://redis.test', token: 'secret', fetch: silent, timeoutMs: 20 }),
  });
  assert.equal((await take('203.0.113.4')).store, 'memory');
});

test('the environment picks the store: a database when it names one, and memory when told or when it names none', () => {
  const database = { KV_REST_API_URL: 'https://redis.test', KV_REST_API_TOKEN: 'secret' };
  assert.equal(storeFromEnvironment(database).name, 'shared');
  assert.equal(storeFromEnvironment({ UPSTASH_REDIS_REST_URL: 'https://r.test', UPSTASH_REDIS_REST_TOKEN: 's' }).name,
    'shared');
  assert.equal(storeFromEnvironment({ ...database, RATE_LIMIT_STORE: 'memory' }).name, 'memory');
  assert.equal(storeFromEnvironment({ KV_REST_API_URL: 'https://redis.test' }).name, 'memory');
  assert.equal(storeFromEnvironment({}).name, 'memory');
});

test('the address comes from the header the proxy sets, and a refusal carries Retry-After and the store', async () => {
  assert.equal(visitorAddress(new Headers({ 'x-real-ip': ' 198.51.100.7 ' })), '198.51.100.7');
  assert.equal(visitorAddress(new Headers({ 'cf-connecting-ip': '198.51.100.8' }), 'cf-connecting-ip'), '198.51.100.8');
  assert.equal(visitorAddress(new Headers()), 'unknown');
  const refused = tooManyRequests({ ok: false, retryAfterSeconds: 12, store: 'shared' });
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('retry-after'), '12');
  assert.equal(refused.headers.get('x-ratelimit-store'), 'shared');
  assert.equal((await refused.json()).error.code, -32000);
});

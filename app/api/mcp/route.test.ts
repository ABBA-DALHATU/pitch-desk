// The MCP route as the page's McpToolSource meets it: each POST is answered on its own with an event stream, the list
// holds the two read only tools, a search returns venues as JSON, the open hours need a real day and a venue the site
// lists, GET and DELETE get 405, an address past its 60 requests a minute gets 429 with Retry-After, and a body over
// 16 KB gets 413. The limiter keeps its counts for the whole file, so each of those tests sends from its own address.

import assert from 'node:assert/strict';
import test from 'node:test';
import { McpToolSource } from '@tensorpass/aiconnect';
import { DELETE, GET, POST } from './route.ts';

const MCP_URL = 'http://localhost:3000/api/mcp';
let nextId = 1;

// Sends one JSON-RPC request and returns its result, read from the event stream the transport answers with.
async function rpc(method: string, params: Record<string, unknown> = {}) {
  const response = await POST(new Request(MCP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/);
  assert.equal(response.headers.get('mcp-session-id'), null);
  const data = (await response.text()).split('\n').find((line) => line.startsWith('data: '));
  assert.ok(data, 'the stream carries the answer');
  return JSON.parse(data.slice('data: '.length)).result;
}

const call = (name: string, args: Record<string, unknown>) => rpc('tools/call', { name, arguments: args });
const idsOf = (json: string) => JSON.parse(json).map((venue: { id: string }) => venue.id);

test('initialize answers with the pitch desk server and no session', async () => {
  const result = await rpc('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' },
  });
  assert.equal(result.serverInfo.name, 'pitch-desk');
});

test('the list holds the two tools, both marked as reading only', async () => {
  const { tools } = await rpc('tools/list');
  assert.deepEqual(tools.map((tool: { name: string }) => tool.name), ['search_venues', 'open_slots']);
  for (const tool of tools) {
    assert.deepEqual(tool.annotations, { readOnlyHint: true, openWorldHint: false });
  }
  assert.ok(tools[0].inputSchema.properties.area.enum.includes('Jabi'));
});

test('a search returns the matching venues as JSON, and a price written as text still filters', async () => {
  const jabi = await call('search_venues', { area: 'Jabi' });
  assert.equal(jabi.isError, false);
  assert.deepEqual(idsOf(jabi.content[0].text), ['jabi-lakeside-fives']);
  const cheap = await call('search_venues', { maxPricePerHour: '12,000' });
  assert.deepEqual(idsOf(cheap.content[0].text), ['garki-school-pitch', 'maitama-tennis-courts']);
});

test('an area the site does not cover is a tool error the model can read', async () => {
  const result = await call('search_venues', { area: 'Lagos' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /area/);
});

test('the open hours of a venue come back for a real day, and a day that is none is a tool error', async () => {
  const day = await call('open_slots', { venueId: 'wuse-padel-house', date: '2027-01-15' });
  assert.equal(day.isError, false);
  const slots = JSON.parse(day.content[0].text);
  assert.equal(slots.venue, 'Wuse Padel House');
  assert.equal(slots.pricePerHour, 30_000);
  assert.ok(slots.open.every((hour: string) => /^\d{2}:00$/.test(hour)));
  const noDay = await call('open_slots', { venueId: 'wuse-padel-house', date: '2027-02-30' });
  assert.equal(noDay.isError, true);
  assert.match(noDay.content[0].text, /YYYY-MM-DD/);
});

test('the McpToolSource the panel builds lists the tools and calls one through the route', async () => {
  const tools = new McpToolSource(MCP_URL, 'test', {
    // The route's handler stands in for the network, so the test needs no server.
    fetch: (url, init) => POST(new Request(url, init)),
    announce: false,
  });
  const listed = await tools.listTools();
  assert.deepEqual(listed.map((tool) => tool.name), ['search_venues', 'open_slots']);
  const answer = await tools.callTool('search_venues', { sport: 'tennis' });
  assert.equal(typeof answer, 'string');
  assert.deepEqual(idsOf(answer as string), ['maitama-tennis-courts']);
});

test('GET and DELETE get 405', () => {
  assert.equal(GET().status, 405);
  assert.equal(DELETE().status, 405);
});

// The route's limit and body cap, as route.ts sets them.
const LIMIT = 60;
const MAX_BODY_BYTES = 16_384;

// One POST from `address`, as the proxy reports it in X-Real-IP, with the body sent as it is.
const postFrom = (address: string, body: string) => POST(new Request(MCP_URL, {
  method: 'POST',
  headers: {
    'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-real-ip': address,
  },
  body,
}));

const ping = () => JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'ping' });

// A ping padded with spaces after the JSON to exactly `bytes` bytes, which JSON.parse reads past.
function pingOfSize(bytes: number): string {
  const message = ping();
  return message + ' '.repeat(bytes - Buffer.byteLength(message));
}

test('an address past its limit gets 429 with Retry-After and the store, and another address still passes',
  async () => {
    for (let count = 1; count <= LIMIT; count += 1) {
      const response = await postFrom('198.51.100.7', ping());
      assert.equal(response.status, 200, `request ${count} of ${LIMIT} passes`);
      await response.text();
    }
    const refused = await postFrom('198.51.100.7', ping());
    assert.equal(refused.status, 429);
    const retryAfter = Number(refused.headers.get('retry-after'));
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60, `Retry-After is ${retryAfter}`);
    assert.equal(refused.headers.get('x-ratelimit-store'), 'memory');
    assert.deepEqual(await refused.json(), {
      jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Too many requests, retry later.' },
    });
    const other = await postFrom('198.51.100.8', ping());
    assert.equal(other.status, 200);
    await other.text();
  });

test('a body over 16 KB gets 413, and a body of 16 KB is answered', async () => {
  const refused = await postFrom('198.51.100.20', pingOfSize(MAX_BODY_BYTES + 1));
  assert.equal(refused.status, 413);
  const accepted = await postFrom('198.51.100.21', pingOfSize(MAX_BODY_BYTES));
  assert.equal(accepted.status, 200);
  assert.match(await accepted.text(), /"result":\{\}/);
});

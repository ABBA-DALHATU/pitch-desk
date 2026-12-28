// Counts how many requests one visitor gets through the MCP route's limit in one window.
//   node scripts/measure.mjs https://your-site.example/api/mcp [requests] [at once] [seconds]
// It sends JSON-RPC pings, which the route counts like any call, and prints how many were answered (200), how many
// were refused (429) and which store refused them. It stops sending after [seconds], 50 unless told, so the whole run
// fits in one window of a minute: with the limit at 60 a minute, more than 60 answered means the copies of the server
// are not sharing their counts.

const [url = 'http://localhost:3000/api/mcp', total = '150', atOnce = '10', seconds = '50'] = process.argv.slice(2);
const counts = new Map();
const stores = new Map();
let sent = 0;
const started = Date.now();

// One ping. A request the network loses is counted as 'no answer' and the run goes on.
async function ping(id) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' }),
    });
    await response.text();
  } catch {
    counts.set('no answer', (counts.get('no answer') ?? 0) + 1);
    return;
  }
  counts.set(response.status, (counts.get(response.status) ?? 0) + 1);
  const store = response.headers.get('x-ratelimit-store');
  if (store) {
    stores.set(store, (stores.get(store) ?? 0) + 1);
  }
}

async function worker() {
  while (sent < Number(total) && Date.now() - started < Number(seconds) * 1000) {
    sent += 1;
    await ping(sent);
  }
}

await Promise.all(Array.from({ length: Number(atOnce) }, worker));
const took = ((Date.now() - started) / 1000).toFixed(1);
console.log(`${sent} requests to ${url} in ${took} s, ${atOnce} at once`);
for (const [status, count] of [...counts].sort(([a], [b]) => String(a).localeCompare(String(b)))) {
  console.log(`  ${status}: ${count}`);
}
for (const [store, count] of stores) {
  console.log(`  refused by the ${store} store: ${count}`);
}

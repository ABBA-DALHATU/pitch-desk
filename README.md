# Pitch Desk

A small Next.js site that helps a visitor find a place to play sport in Abuja. Its assistant is [AI Connect](https://github.com/tensorpass/aiconnect)'s side panel: each answer runs on the visitor's own AI account, and the model reads the venues through an MCP server the site serves at `/api/mcp`.

The venues and their schedules are sample data, not real listings.

![The page with the assistant's panel open](docs/panel.png)

## Run it

```bash
npm install
npm run build
npm start
```

The page is at http://localhost:3000. Open the Pitch assistant, connect your AI, and ask for a pitch, such as "A five-a-side pitch in Jabi under 30,000 an hour". `npm test` runs the 22 tests with no server running.

## What is in it

| File | What it does |
|---|---|
| `app/page.tsx` | The page, a server component that lists the venues and renders the chat |
| `app/PitchChat.tsx` | The client component: the `AiConnect` client, `AiConnectProvider` and `AiChatPanel` |
| `app/api/mcp/route.ts` | The stateless MCP server with two read only tools, `search_venues` and `open_slots` |
| `lib/venues.ts` | The venues, their search and their open hours |
| `lib/chatPolicy.ts` | The instructions and the guard values shared by the panel and the route |
| `lib/rateLimit.ts` | The limit per visitor address, with its counts in a store |
| `scripts/measure.mjs` | Counts how many requests one visitor gets through the limit |

The route follows AI Connect's Next.js example: it is on the site's own origin, it keeps no session, its body is capped at 16 KB, and each tool result is checked with `checkToolResult` before it leaves the server.

## The rate limit

AI Connect's examples limit each visitor address to 60 requests a minute and keep the counts in the memory of the server process. Their comments say that a site running several copies keeps them in a shared store. This site is written for a serverless host, where each copy of the function has its own memory, so it does that:

1. The counts live behind a small `CounterStore` interface with two stores. One is the memory of the process, for a single server and for development. The other is a Redis database reached over HTTP (Upstash's REST API), which every copy shares.
2. The shared store counts a request and starts the window's clock in one step of the database, so two copies that count at the same moment cannot both read 1, and a key never stays without an end.
3. When the shared store fails or takes more than a second, the limit falls back to the memory of the copy that got the request, and the server's log says so once a minute. Both tools read published data, so a chat that keeps answering under a weaker limit is better than a chat that stops with the store. A route that writes or spends money would refuse instead.
4. A refusal is a 429 with `Retry-After`, and an `X-RateLimit-Store` header that says which store counted it.

The environment picks the store. With `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, or the `KV_REST_API_URL` and `KV_REST_API_TOKEN` that Vercel's Redis integration writes, the counts are shared. Without them, or with `RATE_LIMIT_STORE=memory`, they stay in memory. `TRUSTED_IP_HEADER` names the header your proxy sets with the visitor's address, and defaults to `X-Real-IP`.

## Measure it

```bash
node scripts/measure.mjs http://localhost:3000/api/mcp 150 10
```

It sends pings, 10 at once, stops sending after 50 seconds so the run fits in one window, and prints how many were answered and how many were refused. A request the network loses is counted as no answer.

On one local server, with the counts in memory, the limit holds. One request had been sent before the run, so 59 and 1 make the 60 of the limit:

```
150 requests to http://localhost:3210/api/mcp in 0.6 s, 10 at once
  200: 59
  429: 91
  refused by the memory store: 91
```

On Vercel, with the counts in memory, it depends on how many copies of the function are running. These two runs were made on 28 December 2026 against the production deployment (Hobby plan, region iad1), from Abuja on a slow connection. With 10 requests at once the limit held:

```
150 requests to https://pitch-desk-black.vercel.app/api/mcp in 38.7 s, 10 at once
  200: 56
  429: 91
  no answer: 3
  refused by the memory store: 91
```

With 100 at once, all sent within 45 seconds, 266 requests were answered where the limit is 60:

```
345 requests to https://pitch-desk-black.vercel.app/api/mcp in 92.6 s, 100 at once
  200: 266
  429: 67
  no answer: 12
  refused by the memory store: 67
```

So a visitor who sends requests one after another meets the limit, and one who sends many at once gets it several times over, once from each copy that answers. That second visitor is the one a limit is for.

## Licence

Apache License 2.0. `networkOf` in `lib/rateLimit.ts` follows the rule of AI Connect's hardening skill for IPv6 addresses.

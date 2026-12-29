# Pitch Desk

A small Next.js site that helps a visitor find a place to play sport in Abuja. Its assistant is [AI Connect](https://github.com/tensorpass/aiconnect)'s side panel: each answer runs on the visitor's own AI account, and the model reads the venues through an MCP server the site serves at `/api/mcp`.

It is live at https://pitch-desk-black.vercel.app. The venues and their schedules are sample data, not real listings. The idea comes from [Vantar](https://vantarsports.com), the venue booking platform I built and run.

![The page with the assistant's panel open](docs/panel.png)

## A question on the live site

The live site passes a TensorPass site key in `NEXT_PUBLIC_TENSORPASS_SITE_KEY`, so a visitor with no AI account and no extension gets AI Connect's free answers, 3 in 24 hours. On 29 December 2026, in Edge without AI Wallet and without a sign in, I asked the first suggested question:

![The assistant's answer to a question about a pitch in Jabi](docs/answer.png)

The model called `search_venues` with `area: Jabi`, `sport: five-a-side football` and `maxPricePerHour: 30000`, and answered with the one venue that matches.

For that first question the SDK's MCP client sent the route these requests. I read them with the SDK's own `McpToolSource` and a `fetch` that logs:

| Request | Protocol revision | Status |
|---|---|---|
| `POST server/discover` | 2026-07-28 | 400 |
| `POST initialize` | none yet | 200 |
| `POST notifications/initialized` | 2025-11-25 | 202 |
| `GET` | 2025-11-25 | 405 |
| `POST tools/list` | 2025-11-25 | 200 |
| `POST tools/call` | 2025-11-25 | 200 |

The client asks first for the 2026-07-28 revision. This route's server speaks the 2025 revisions, so it refuses, and the client does the 2025 handshake. The `GET` asks for a stream this stateless server does not open. Both refusals are expected, and the browser's console shows them in red. AI Connect's issue [#1275](https://github.com/tensorpass/aiconnect/issues/1275) measured the same six requests on two other sites, and the maintainers keep the examples on the 1.x MCP SDK for now, so this route stays on it too.

What it means for the limit here: a visitor's first question takes six of the 60 requests the limit allows in a minute.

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

It sends pings, 10 at once, stops sending after 50 seconds, and prints how many were answered and how many were refused. A request the network loses is counted as no answer. The limit is 60 a minute, so a run that ends inside a minute should see 60 answered at most.

On one local server, with the counts in memory, the limit holds. One request had been sent before the run, so 59 and 1 make the 60 of the limit:

```
150 requests to http://localhost:3210/api/mcp in 0.6 s, 10 at once
  200: 59
  429: 91
  refused by the memory store: 91
```

### On Vercel

Every run below was made on 28 December 2026 against the production deployment (Hobby plan, region iad1, the Redis database in the same region), from Abuja on a slow connection, which is why a few requests get no answer and why the runs differ in size. Each run started more than a minute after the one before it.

The same command, 40 at once and sending for 20 seconds, with the counts in memory and then in Redis:

```bash
node scripts/measure.mjs https://pitch-desk-black.vercel.app/api/mcp 250 40 20
```

| Counts kept in | Sent | Run took | Answered | Refused | No answer |
| --- | --- | --- | --- | --- | --- |
| Memory | 106 | 41.3 s | 100 | 1 | 5 |
| Memory | 141 | 30.8 s | 118 | 21 | 2 |
| Redis | 152 | 30.8 s | 60 | 88 | 4 |

With the counts in memory, 100 and 118 requests were answered inside one minute where the limit is 60. With the counts in Redis, exactly 60 were.

A longer run, 100 at once and sending for 45 seconds. Over this connection it took more than a minute and a half to finish, so it crossed into a second minute and a limit that holds allows 120:

| Counts kept in | Sent | Run took | Answered | Refused | No answer |
| --- | --- | --- | --- | --- | --- |
| Memory | 345 | 92.6 s | 266 | 67 | 12 |
| Redis | 347 | 99.3 s | 120 | 216 | 11 |

Memory is not always wrong. With 10 at once, Vercel answered from few enough copies that the limit held (150 sent in 38.7 s, 56 answered, 91 refused, 3 no answer). So a visitor who sends requests one after another meets the limit either way, and one who sends many at once gets it several times over from memory, once from each copy that answers. That second visitor is the one a limit is for.

What these runs do not show: the cost of the extra call to Redis on each request was not measured, and nothing here was run on a paid plan or in more than one region.

## Licence

Apache License 2.0. `networkOf` in `lib/rateLimit.ts` follows the rule of AI Connect's hardening skill for IPv6 addresses.

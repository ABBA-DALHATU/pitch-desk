// A fixed window rate limit per visitor address for the site's MCP route, with the counts in a store.
//
// AI Connect's examples keep the counts in the memory of the server process, and say that a site running several
// copies keeps them in a shared store. A site on a serverless host is such a site: each copy of the function has
// its own memory, so one visitor gets the limit once per copy. Here the counts live behind `CounterStore`, with two
// stores: the memory of the process, for one server and for development, and a Redis database reached over HTTP
// (Upstash's REST API), which every copy shares.
//
// When the shared store fails or is slow, the limit falls back to the memory of the copy that got the request. The
// route reads published data, so a chat that keeps answering under a weaker limit is better than a chat that stops
// with the store. A route that writes or spends money would refuse instead.
//
// An IPv6 address is counted with its /64 network, the range one visitor is given, as AI Connect's hardening skill
// does, so a visitor who moves through the addresses of that range stays one visitor.

export interface Count {
  // The requests counted in the running window, this one included.
  count: number;
  // The milliseconds until the window ends.
  msLeft: number;
}

export interface CounterStore {
  readonly name: 'memory' | 'shared';
  hit(key: string, windowMs: number, now: number): Promise<Count>;
}

export interface Verdict {
  ok: boolean;
  retryAfterSeconds: number;
  // The store that counted this request, which says whether the fallback answered.
  store: CounterStore['name'];
}

const IPV4_IN_IPV6 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i;
const NETWORK_GROUPS = 4;
const ADDRESS_GROUPS = 8;

// What an address is counted under: an IPv4 address as it is, also when it is written inside an IPv6 one, and the
// first four groups of an IPv6 address.
export function networkOf(address: string): string {
  const embedded = IPV4_IN_IPV6.exec(address);
  if (embedded) {
    return embedded[1];
  }
  if (!address.includes(':')) {
    return address;
  }
  const [head, tail] = address.toLowerCase().split('::');
  const first = head ? head.split(':') : [];
  const last = tail ? tail.split(':') : [];
  const skipped = tail === undefined ? 0 : ADDRESS_GROUPS - first.length - last.length;
  const groups = [...first, ...new Array<string>(Math.max(skipped, 0)).fill('0'), ...last];
  return groups.slice(0, NETWORK_GROUPS).map((group) => group.replace(/^0+(?=.)/, '')).join(':');
}

const DEFAULT_MAX_KEYS = 10_000;

// The counts in the memory of this process. The memory it takes is bounded: it counts `maxKeys` keys at once, drops
// each window as it ends, and counts a new key as over any limit while every place is taken.
export function memoryStore(maxKeys = DEFAULT_MAX_KEYS): CounterStore {
  // The windows in the order they started, which is the order a Map keeps what it is given.
  const windows = new Map<string, { start: number; windowMs: number; count: number }>();

  // With one window length the windows that ended are the first ones, so the reading stops at the first one still
  // running.
  function dropEnded(now: number): void {
    for (const [key, entry] of windows) {
      if (now - entry.start < entry.windowMs) {
        return;
      }
      windows.delete(key);
    }
  }

  return {
    name: 'memory',
    async hit(key, windowMs, now) {
      dropEnded(now);
      const entry = windows.get(key);
      if (entry) {
        entry.count += 1;
        return { count: entry.count, msLeft: entry.start + entry.windowMs - now };
      }
      if (windows.size >= maxKeys) {
        const [oldest] = windows.values();
        return { count: Number.MAX_SAFE_INTEGER, msLeft: oldest.start + oldest.windowMs - now };
      }
      windows.set(key, { start: now, windowMs, count: 1 });
      return { count: 1, msLeft: windowMs };
    },
  };
}

export type StoreFetch = (input: string, init: RequestInit) => Promise<Response>;

export interface UpstashOptions {
  // The database's REST address and token, as Upstash and Vercel's Redis integration give them.
  url: string;
  token: string;
  fetch?: StoreFetch;
  // How long the store may take before the limit falls back.
  timeoutMs?: number;
  prefix?: string;
}

// Counts the request and starts the window's clock on its first one, in one step of the database: two copies that
// count at the same moment cannot both read 1, and a key never stays without an end.
const COUNT_SCRIPT = [
  'local count = redis.call("INCR", KEYS[1])',
  'if count == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end',
  'return { count, redis.call("PTTL", KEYS[1]) }',
].join('\n');

const DEFAULT_TIMEOUT_MS = 1_000;

// The counts in a Redis database every copy of the server reaches over HTTP. The database ends each window itself,
// so nothing is left to clean.
export function upstashStore(options: UpstashOptions): CounterStore {
  const send = options.fetch ?? ((input, init) => fetch(input, init));
  const prefix = options.prefix ?? 'mcp-limit:';
  return {
    name: 'shared',
    async hit(key, windowMs) {
      const response = await send(options.url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${options.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(['EVAL', COUNT_SCRIPT, '1', `${prefix}${key}`, String(windowMs)]),
        signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
      const body = await response.json() as { result?: unknown; error?: unknown };
      const [count, msLeft] = Array.isArray(body.result) ? body.result as unknown[] : [];
      if (!response.ok || typeof count !== 'number' || typeof msLeft !== 'number') {
        throw new Error(`the shared store answered ${response.status} ${String(body.error ?? '')}`.trim());
      }
      // A key the database holds without an end reads -1: the window is counted as whole.
      return { count, msLeft: msLeft > 0 ? msLeft : windowMs };
    },
  };
}

export interface RateLimitOptions {
  limit?: number;
  windowMs?: number;
  store?: CounterStore;
  // The store that counts when `store` fails. Defaults to the memory of the process.
  fallback?: CounterStore;
  // Told once a minute at most while the store fails, so the server's log names the failure without filling up.
  onStoreFailure?: (failure: unknown) => void;
}

export type RateLimit = (address: string, now?: number) => Promise<Verdict>;

const DEFAULT_LIMIT = 60;
const DEFAULT_WINDOW_MS = 60_000;
const WARN_EVERY_MS = 60_000;

export function createRateLimit(options: RateLimitOptions = {}): RateLimit {
  const { limit = DEFAULT_LIMIT, windowMs = DEFAULT_WINDOW_MS } = options;
  const fallback = options.fallback ?? memoryStore();
  const store = options.store ?? fallback;
  let warnedAt = -Infinity;

  async function counted(key: string, now: number): Promise<Count & { by: CounterStore }> {
    try {
      return { ...await store.hit(key, windowMs, now), by: store };
    } catch (failure) {
      if (store === fallback) {
        throw failure;
      }
      if (now - warnedAt >= WARN_EVERY_MS) {
        warnedAt = now;
        options.onStoreFailure?.(failure);
      }
      return { ...await fallback.hit(key, windowMs, now), by: fallback };
    }
  }

  // Counts one request from `address`.
  return async function take(address, now = Date.now()) {
    const { count, msLeft, by } = await counted(networkOf(address), now);
    return { ok: count <= limit, retryAfterSeconds: Math.max(Math.ceil(msLeft / 1000), 1), store: by.name };
  };
}

// The shared store when the environment names one, and the memory of the process otherwise. Vercel's Redis
// integration writes the KV_ names, and Upstash's own page the UPSTASH_ names. RATE_LIMIT_STORE=memory keeps the
// counts in memory on a host that has a database, to measure the difference.
export function storeFromEnvironment(env: Record<string, string | undefined>): CounterStore {
  const url = env.UPSTASH_REDIS_REST_URL ?? env.KV_REST_API_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN ?? env.KV_REST_API_TOKEN;
  return url && token && env.RATE_LIMIT_STORE !== 'memory' ? upstashStore({ url, token }) : memoryStore();
}

// The visitor's address as the site's own proxy reports it. Name the header your proxy sets and overwrites
// (X-Real-IP on Vercel and behind nginx, CF-Connecting-IP behind Cloudflare); a header the visitor can send
// unchanged lets one visitor spread requests across invented addresses.
export function visitorAddress(headers: Headers, trustedHeader = 'x-real-ip'): string {
  return headers.get(trustedHeader)?.trim() || 'unknown';
}

export function tooManyRequests({ retryAfterSeconds, store }: Verdict): Response {
  return Response.json(
    { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Too many requests, retry later.' } },
    { status: 429, headers: { 'Retry-After': String(retryAfterSeconds), 'X-RateLimit-Store': store } },
  );
}

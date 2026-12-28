// The pitch finder's MCP server, served on the site's own origin at /api/mcp, so the browser needs no CORS setup.
// It is stateless: each POST gets a new McpServer and a new transport with no session id, and the transport answers
// it with an event stream. Both tools read published data, so the route asks for no login. It limits each visitor
// address to 60 requests a minute, with the counts in a store every copy of the server shares when the environment
// names one (lib/rateLimit.ts), caps the request body, and checks each result against the chat policy before it
// leaves, since anyone can call this route without the page.
// The imports are relative, with their extensions, so `npm test` can load this file in plain Node.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { checkToolResult } from '@tensorpass/aiconnect/guards';
import { z } from 'zod';
import { chatPolicy } from '../../../lib/chatPolicy.ts';
import { createRateLimit, storeFromEnvironment, tooManyRequests, visitorAddress } from '../../../lib/rateLimit.ts';
import {
  AREAS, DEAREST_HOUR, isCalendarDate, numberFromText, openSlots, searchVenues, SPORTS, VENUES,
} from '../../../lib/venues.ts';

// A JSON-RPC call to one tool is far below 16 KB. The transport counts the bytes as it reads them, whatever length
// the request declares.
const MAX_BODY_BYTES = 16_384;
const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
// X-Real-IP is the header Vercel and nginx overwrite with the visitor's address. Behind another proxy, name the
// header that proxy sets in TRUSTED_IP_HEADER.
const ADDRESS_HEADER = process.env.TRUSTED_IP_HEADER ?? 'x-real-ip';
const rateLimit = createRateLimit({
  limit: 60,
  windowMs: 60_000,
  store: storeFromEnvironment(process.env),
  onStoreFailure: (failure) => console.warn('The shared rate limit store failed, counting in memory:', failure),
});

const text = (value: string, isError = false) => ({ content: [{ type: 'text' as const, text: value }], isError });

// A result that names something the policy keeps internal never leaves the server.
const checked = (value: string) => (checkToolResult(value, chatPolicy).ok
  ? text(value)
  : text('This result is not available.', true));

const VENUE_IDS = VENUES.map((venue) => venue.id) as [string, ...string[]];

function venueServer(): McpServer {
  const server = new McpServer({ name: 'pitch-desk', version: '0.1.0' });
  server.registerTool('search_venues', {
    title: 'Search the venues',
    description: 'Find sports venues in Abuja by area, sport and highest price for one hour in naira, as JSON with '
      + 'each venue\'s id, name, area, sport, pricePerHour, surface, floodlit, opens and closes. Each filter narrows '
      + 'the results, so send only the ones the visitor named. With no arguments it lists every venue. If nothing '
      + 'matches, the answer is [] and a relaxed filter is the next try.',
    inputSchema: {
      area: z.enum(AREAS).optional().describe('The part of Abuja the visitor names. Leave it out for any area.'),
      sport: z.enum(SPORTS).optional().describe('The sport the visitor names. Leave it out for any sport.'),
      maxPricePerHour: z.preprocess(numberFromText, z.number().positive().max(DEAREST_HOUR).optional())
        .describe('The most naira one hour may cost. Leave it out for any price.'),
    },
    annotations: READ_ONLY,
  }, async (search) => checked(JSON.stringify(searchVenues(search))));
  server.registerTool('open_slots', {
    title: 'Read a venue\'s open hours',
    description: 'The hours a one hour booking may start at a venue on one day, as JSON with the venue\'s name, the '
      + 'date, pricePerHour in naira and open, a list of hours such as "18:00". An empty list means the day is full.',
    inputSchema: {
      venueId: z.enum(VENUE_IDS).describe('The id of a venue, as search_venues returned it.'),
      date: z.string().refine(isCalendarDate, 'date must be a real day written as YYYY-MM-DD')
        .describe('The day to read, written as YYYY-MM-DD.'),
    },
    annotations: READ_ONLY,
  }, async ({ venueId, date }) => checked(JSON.stringify(openSlots(venueId, date))));
  return server;
}

export async function POST(request: Request): Promise<Response> {
  const verdict = await rateLimit(visitorAddress(request.headers, ADDRESS_HEADER));
  if (!verdict.ok) {
    return tooManyRequests(verdict);
  }
  // enableJsonResponse stays out: with it the transport drops a call's progress notifications.
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    maxRequestBodySize: MAX_BODY_BYTES,
  });
  await venueServer().connect(transport);
  return transport.handleRequest(request);
}

// A stateless server opens no stream for GET and keeps no session for DELETE to end.
function methodNotAllowed(): Response {
  return Response.json({ error: 'Method not allowed' }, { status: 405, headers: { Allow: 'POST' } });
}

export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;

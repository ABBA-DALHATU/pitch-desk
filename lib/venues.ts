// The venues of the pitch finder and the two searches behind its tools. The page lists the venues on the server and
// the MCP route at app/api/mcp reads them for the visitor's model. The venues and their schedules are sample data:
// none of them is a real listing. It holds no framework code, so its test runs in plain Node.

export const AREAS = ['Garki', 'Gwarinpa', 'Jabi', 'Maitama', 'Wuse'] as const;
export const SPORTS = ['basketball', 'five-a-side football', 'padel', 'tennis'] as const;
export type Area = typeof AREAS[number];
export type Sport = typeof SPORTS[number];

export interface Venue {
  id: string;
  name: string;
  area: Area;
  sport: Sport;
  // In naira, for one hour.
  pricePerHour: number;
  surface: string;
  floodlit: boolean;
  // The first hour a booking may start and the hour the venue closes, on a 24 hour clock.
  opens: number;
  closes: number;
}

export const VENUES: Venue[] = [
  {
    id: 'jabi-lakeside-fives', name: 'Jabi Lakeside Fives', area: 'Jabi', sport: 'five-a-side football',
    pricePerHour: 25_000, surface: 'artificial turf', floodlit: true, opens: 7, closes: 23,
  },
  {
    id: 'gwarinpa-community-turf', name: 'Gwarinpa Community Turf', area: 'Gwarinpa', sport: 'five-a-side football',
    pricePerHour: 15_000, surface: 'artificial turf', floodlit: true, opens: 8, closes: 22,
  },
  {
    id: 'garki-school-pitch', name: 'Garki School Pitch', area: 'Garki', sport: 'five-a-side football',
    pricePerHour: 10_000, surface: 'grass', floodlit: false, opens: 9, closes: 18,
  },
  {
    id: 'wuse-indoor-court', name: 'Wuse Indoor Court', area: 'Wuse', sport: 'basketball',
    pricePerHour: 18_000, surface: 'hardwood', floodlit: true, opens: 8, closes: 22,
  },
  {
    id: 'maitama-tennis-courts', name: 'Maitama Tennis Courts', area: 'Maitama', sport: 'tennis',
    pricePerHour: 12_000, surface: 'hard court', floodlit: true, opens: 6, closes: 21,
  },
  {
    id: 'wuse-padel-house', name: 'Wuse Padel House', area: 'Wuse', sport: 'padel',
    pricePerHour: 30_000, surface: 'artificial grass', floodlit: true, opens: 7, closes: 23,
  },
];

// A price above the dearest venue filters nothing, so the schema stops there.
export const DEAREST_HOUR = Math.max(...VENUES.map((venue) => venue.pricePerHour));

// A model may write a price as text, such as "15000" or "15,000", so a numeric string counts as the number it
// names, and null counts as no limit. Any other value stays as it came, and the schema answers it with an error the
// model reads.
export function numberFromText(value: unknown): unknown {
  if (value === null) {
    return undefined;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value.replaceAll(',', ''));
    return Number.isFinite(number) ? number : value;
  }
  return value;
}

export interface VenueSearch {
  area?: string;
  sport?: string;
  maxPricePerHour?: number;
}

// The venues that pass every filter given. With no filter it lists every venue, and no match gives [].
export function searchVenues({ area, sport, maxPricePerHour = Infinity }: VenueSearch): Venue[] {
  return VENUES.filter((venue) => (!area || venue.area === area)
    && (!sport || venue.sport === sport)
    && venue.pricePerHour <= maxPricePerHour);
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

// Whether the text names a real day of the calendar as YYYY-MM-DD. 2027-02-30 has the shape and is no day.
export function isCalendarDate(text: string): boolean {
  const parts = DATE.exec(text);
  if (!parts) {
    return false;
  }
  const [year, month, day] = parts.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// A small hash of a text, the same on every server, so the sample schedule of a day never changes.
function hashOf(text: string): number {
  let hash = 2_166_136_261;
  for (const character of text) {
    hash = Math.imul(hash ^ character.codePointAt(0)!, 16_777_619);
  }
  return hash >>> 0;
}

const TAKEN_ONE_IN = 3;
const hourText = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

export interface OpenSlots {
  venue: string;
  date: string;
  pricePerHour: number;
  // The hours a one hour booking may start, such as "18:00".
  open: string[];
}

// The open hours of a venue on a day, or null for a venue the site does not list. The schedule is a sample: about
// one hour in three is taken, picked by a hash of the venue, the day and the hour, so the answer for a day is always
// the same.
export function openSlots(venueId: string, date: string): OpenSlots | null {
  const venue = VENUES.find((candidate) => candidate.id === venueId);
  if (!venue) {
    return null;
  }
  const open: string[] = [];
  for (let hour = venue.opens; hour < venue.closes; hour += 1) {
    if (hashOf(`${venue.id}|${date}|${hour}`) % TAKEN_ONE_IN !== 0) {
      open.push(hourText(hour));
    }
  }
  return { venue: venue.name, date, pricePerHour: venue.pricePerHour, open };
}

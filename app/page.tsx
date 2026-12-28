// The pitch finder's page, a server component: it lists the venues in the server's HTML, and renders the client
// component that holds the chat (PitchChat.tsx).

import { VENUES } from '../lib/venues.ts';
import { PitchChat } from './PitchChat.tsx';

const naira = new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 0 });

export default function Home() {
  return (
    <main>
      <header>
        <h1>Pitch Desk</h1>
        <p>
          Find a place to play in Abuja. Ask the assistant for a sport, an area or a budget, and it searches these
          venues and their open hours with your own AI account.
        </p>
      </header>
      <PitchChat />
      <ul className="venues">
        {VENUES.map((venue) => (
          <li key={venue.id}>
            <strong>{venue.name}</strong>
            <span>{venue.sport}, {venue.area}</span>
            <span className="detail">
              {naira.format(venue.pricePerHour)} an hour, {venue.surface}, {venue.floodlit ? 'floodlit' : 'daylight only'},
              {' '}open {venue.opens}:00 to {venue.closes}:00
            </span>
          </li>
        ))}
      </ul>
      <footer>
        <p>
          Demo data: these venues and their schedules are examples, not real listings. Built by Muhammad Dalhatu with
          {' '}<a href="https://github.com/tensorpass/aiconnect">AI Connect</a>.
        </p>
      </footer>
    </main>
  );
}

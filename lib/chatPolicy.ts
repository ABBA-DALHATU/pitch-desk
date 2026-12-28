// The pitch finder's values for its chat guards. The panel in app/PitchChat.tsx takes this object as `guards`, and
// the MCP route checks each tool result with it before the result leaves the server, so one change here reaches
// both. Public facts only: the page sends the instructions from the visitor's browser, where anyone can read them.

import type { GuardPolicy } from '@tensorpass/aiconnect/guards';

export const chatPolicy = {
  instructions: [
    'You help visitors find a sports venue in Abuja on this site and an open hour to play.',
    'Call search_venues before you name a venue, and name only the venues it returns.',
    'Call open_slots before you say when a venue is free, and give only the hours it returns.',
    'Send only the filters the visitor named. If nothing matches, relax one filter and search again.',
    'Prices are in naira for one hour. The site takes no booking in this chat, so do not say an hour is booked.',
    'Answer in the visitor\'s language.',
  ].join(' '),
  scope: 'The sports venues of this site, their prices and their open hours',
  // Internal names kept out of the answers and the tool results. The tools' names are two: a visitor needs only
  // what the tools found.
  denyPatterns: ['search_venues', 'open_slots'],
  sampleQuestions: ['A five-a-side pitch in Jabi under 30,000 an hour', 'Where can I play tennis after work?'],
} satisfies GuardPolicy & { instructions: string; sampleQuestions: string[] };

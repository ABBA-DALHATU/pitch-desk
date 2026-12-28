// The root layout, a server component. The chat's client component is rendered by the page.

import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Pitch Desk: find a pitch in Abuja',
  description: 'A demo pitch finder whose assistant answers with the visitor\'s own AI, through AI Connect.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

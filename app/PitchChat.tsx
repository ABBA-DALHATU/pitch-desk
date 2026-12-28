'use client';

// The pitch finder's chat: AI Connect's side panel, answered by the visitor's own AI account, with the tools of the
// MCP route at /api/mcp. This file is the client boundary of the site. The provider holds React state and reaches the
// visitor's wallet, and the panel calls the tools from the browser, so both live in a client component.

import { useState } from 'react';
import { AiConnect } from '@tensorpass/aiconnect';
import { AiChatPanel, AiConnectProvider } from '@tensorpass/aiconnect-react';
import '@tensorpass/aiconnect-react/styles.css';
import { chatPolicy } from '../lib/chatPolicy.ts';

// The site key is public, so the NEXT_PUBLIC_ prefix that inlines it in the browser bundle fits it.
function createClient() {
  return new AiConnect({ siteKey: process.env.NEXT_PUBLIC_TENSORPASS_SITE_KEY });
}

export function PitchChat() {
  // A lazy initial state builds one client for each page load.
  const [client] = useState(createClient);
  return (
    <AiConnectProvider client={client} locale="en">
      <AiChatPanel
        mcp="/api/mcp"
        system={chatPolicy.instructions}
        guards={chatPolicy}
        title="Pitch assistant"
        suggestions={chatPolicy.sampleQuestions}
        toolLabels={{ search_venues: 'Searching the venues', open_slots: 'Reading the open hours' }}
        credit
      />
    </AiConnectProvider>
  );
}

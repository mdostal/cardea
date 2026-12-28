// The agent card of one receptionist (channels plan 4.6): who it is, where its endpoint is, and that a
// peer needs a bearer token. It is made from the settings of `channel.a2a` and the endpoint's address
// and from nothing else, so nothing of the receptionist's memory, knowledge or other settings can be
// in it. The protocol changed the shape of the card between 0.3 and 1.0; both are made from the same
// facts, and the reader's `A2A-Version` header says which it gets, as in the SDK's own server.
import { AgentCard, type AgentInterface } from '@a2a-js/sdk';
import type { A2aSettings } from './settings.js';

/** The version of what this endpoint offers, not of Cardea: a card must not say what software runs. */
const CARD_VERSION = '1.0.0';

const TEXT = 'text/plain';

const SKILL = {
  id: 'leave-a-message',
  name: 'Leave a message',
  description: 'Leave a message for the person this receptionist answers for, or ask to be put through to them.',
  tags: ['message', 'receptionist'],
} as const;

const BEARER_DESCRIPTION = 'A token the operator gave to your agent.';

/** The card in the shape of protocol version 1.0, as JSON. */
export function cardV1(settings: A2aSettings, url: string): unknown {
  const speaks = (protocolVersion: string): AgentInterface => ({
    url,
    protocolBinding: 'JSONRPC',
    tenant: '',
    protocolVersion,
  });
  return AgentCard.toJSON({
    name: settings.name,
    description: settings.description,
    version: CARD_VERSION,
    provider: undefined,
    supportedInterfaces: [speaks('1.0'), speaks('0.3')],
    capabilities: { streaming: false, pushNotifications: false, extensions: [] },
    defaultInputModes: [TEXT],
    defaultOutputModes: [TEXT],
    securitySchemes: {
      bearer: {
        scheme: {
          $case: 'httpAuthSecurityScheme',
          value: { scheme: 'Bearer', bearerFormat: '', description: BEARER_DESCRIPTION },
        },
      },
    },
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
    skills: [
      { ...SKILL, tags: [...SKILL.tags], examples: [], inputModes: [], outputModes: [], securityRequirements: [] },
    ],
    signatures: [],
  });
}

/** The same card in the shape of protocol version 0.3. */
export function cardV03(settings: A2aSettings, url: string): unknown {
  return {
    protocolVersion: '0.3.0',
    name: settings.name,
    description: settings.description,
    version: CARD_VERSION,
    url,
    preferredTransport: 'JSONRPC',
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: [TEXT],
    defaultOutputModes: [TEXT],
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: BEARER_DESCRIPTION } },
    security: [{ bearer: [] }],
    skills: [{ ...SKILL, tags: [...SKILL.tags] }],
  };
}

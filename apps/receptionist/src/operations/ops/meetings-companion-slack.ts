// Where the internal assistant's private notes go in Slack (s18-private-notes): a direct message with one
// Slack user, verified by a code typed back at the terminal or in the signed-in browser (D41, D110), and
// nowhere else. The Settings screen does all four (PANT-3505).
//
// - `meetings.companion.slack.set` names the user or DM and sends the code there. A channel, a group or
//   something that is no Slack id is refused before anybody is asked; a group DM or a DM with anybody but the
//   verified user is refused when it is approved, and nothing is sent. Over the API, MCP and from the browser
//   it only creates a pending approval, so no client can make Cardea write to somebody in Slack by itself; a
//   signed-in person approves it in the page or at the terminal.
// - `meetings.companion.slack.verify` takes the code, typed at the terminal; over the API, MCP and from the
//   browser the person approving it types it, in the page with Approve or at the terminal. Never send the
//   code in a request: it travels only with the approval, and is in no log line, audit row or answer.
// - `meetings.companion.slack.status` reads whether there is a destination, a code waiting, or none.
// - `meetings.companion.slack.clear` removes it: notes then wait in the live view only. It only narrows where
//   notes go, so `write` may do it, after its confirmation.
import type { SecretBackend } from '@cardea/conversation';
import { z } from 'zod';
import { createLocalSecretBackend } from '../../adapters/secrets-local.js';
import {
  clearNoteDestination,
  destinationRefusal,
  type NoteDestinationDeps,
  noteDestinationState,
  noteSlackApi,
  setNoteDestination,
  verifyNoteDestination,
} from '../../meetings/companion/slack-destination.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';

/** The name the code is typed under at the terminal. */
export const NOTE_CODE_FIELD = 'CODE';

function destinationDeps(ctx: OperationContext): NoteDestinationDeps {
  const secrets: SecretBackend = createLocalSecretBackend({ home: ctx.home, env: {} });
  const slack = ctx.services.noteSlack;
  return {
    secrets,
    slack: (slug) => (slack === undefined ? noteSlackApi(secrets, slug) : slack(ctx.home, slug)),
    now: () => Date.now(),
  };
}

const destinationField = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .describe('A Slack user id (U… or W…) or the id of a direct message with one person (D…).');

const setInput = z.strictObject({ slug: slugField, destination: destinationField });
const setOutput = z.strictObject({
  user: z.string(),
  channel: z.string(),
  expires_at: z.string(),
  next: z.string(),
});

const setText = ({ slug }: z.infer<typeof setInput>): string =>
  `Send a code to that Slack direct message. Once you type it back, the private meeting notes of ${slug} go there.`;

/** Names the Slack DM private notes go to and sends the code to it. */
export const meetingsCompanionSlackSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'meetings.companion.slack.set',
  description:
    "Send the internal assistant's private notes to a direct message with one Slack user. Cardea sends a code to that DM; type it back with meetings companion slack verify. A channel, a group DM or a DM with anybody else is refused and nothing is sent there. Over the API, MCP and from the browser this creates a pending approval.",
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  // A channel or a group is refused before a person is asked to approve sending anything (PANT-3505).
  refuse: ({ destination }) => destinationRefusal(destination)?.reason,
  approvalSummary: byName(setText),
  confirm: {
    required: () => true,
    describe: setText,
    scriptable: false,
  },
  async handler(ctx, { slug, destination }) {
    const result = await setNoteDestination(destinationDeps(ctx), slug, destination);
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return {
      user: result.user,
      channel: result.channel,
      expires_at: new Date(result.expiresAt).toISOString(),
      next: `cardea meetings companion slack verify ${slug}`,
    };
  },
};

const slugInput = z.strictObject({ slug: slugField });
const verifyOutput = z.strictObject({ user: z.string(), channel: z.string(), verified: z.literal(true) });

/** Takes the code typed at the terminal and makes the DM the destination of private notes. */
export const meetingsCompanionSlackVerifyOperation: Operation<typeof slugInput, typeof verifyOutput> = {
  name: 'meetings.companion.slack.verify',
  description:
    'Type the code Cardea sent to the Slack direct message, at the terminal; from then on private notes go there. Over the API, MCP and from the browser this creates a pending approval, and the person approving it types the code, in the signed-in browser or at the terminal. Never send the code in a request.',
  input: slugInput,
  output: verifyOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  terminalSecrets: () => [
    { name: NOTE_CODE_FIELD, label: 'The six-digit code Cardea sent to the Slack direct message', required: true },
  ],
  approvalSummary: byName(
    ({ slug }: z.infer<typeof slugInput>) =>
      `Send the private meeting notes of ${slug} to your Slack direct message, once you type the code from it.`,
  ),
  async handler(ctx, { slug }) {
    const code = ctx.secrets?.get(NOTE_CODE_FIELD)?.reveal();
    if (code === undefined || code === '') {
      throw new RefusedOperationError(
        `Type the code with the approval, on the Settings screen or at the terminal: cardea meetings companion slack verify ${slug}`,
      );
    }
    const result = await verifyNoteDestination(destinationDeps(ctx), slug, code);
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return { user: result.user, channel: result.channel, verified: true as const };
  },
};

const statusOutput = z.strictObject({
  state: z.enum(['none', 'pending', 'verified']),
  user: z.string().optional(),
  channel: z.string().optional(),
  expires_at: z.string().optional(),
});

/** Whether private notes have a Slack destination. */
export const meetingsCompanionSlackStatusOperation: Operation<typeof slugInput, typeof statusOutput> = {
  name: 'meetings.companion.slack.status',
  description:
    'Whether the internal assistant\'s private notes go to a verified Slack direct message, a code is waiting to be typed, or none ("none": notes wait in the live view only).',
  input: slugInput,
  output: statusOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const state = await noteDestinationState(destinationDeps(ctx), slug);
    if (state.state === 'verified') return { state: 'verified', user: state.user, channel: state.channel };
    if (state.state === 'pending') {
      return { state: 'pending', user: state.user, expires_at: new Date(state.expiresAt).toISOString() };
    }
    return { state: 'none' };
  },
};

const clearOutput = z.strictObject({ cleared: z.boolean() });

/** Removes the Slack destination: private notes then wait in the live view only. */
export const meetingsCompanionSlackClearOperation: Operation<typeof slugInput, typeof clearOutput> = {
  name: 'meetings.companion.slack.clear',
  description:
    "Stop sending the internal assistant's private notes to Slack, and drop any code waiting. Notes then wait in the live view only.",
  input: slugInput,
  output: clearOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  // Clearing only narrows where notes go, like quarantining by hand: `write`, so the browser may do it (PANT-3505).
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug }) => `Stop sending ${slug}'s private meeting notes to Slack; they wait in the live view only.`,
    scriptable: true,
  },
  async handler(ctx, { slug }) {
    return { cleared: await clearNoteDestination(destinationDeps(ctx), slug) };
  },
};

export const MEETINGS_COMPANION_SLACK_OPERATIONS = [
  meetingsCompanionSlackSetOperation,
  meetingsCompanionSlackVerifyOperation,
  meetingsCompanionSlackStatusOperation,
  meetingsCompanionSlackClearOperation,
] as const;

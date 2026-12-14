// What `channel.meet-hosted` is and says about itself (j3-hosted-bot-join, D33): the service it uses,
// its one setting, and the statement a person accepts before a key is asked for.
//
// The service is Recall.ai. Its documentation was read on 2026-12-14 (docs.recall.ai); what the adapter
// relies on is noted where it is used.
import { z } from 'zod';

export const MEET_HOSTED_ID = 'channel.meet-hosted';

/** A key belongs to one region, and nothing is shared between them. */
export const HOSTED_REGIONS = ['us-west-2', 'us-east-1', 'eu-central-1', 'ap-northeast-1'] as const;
export type HostedRegion = (typeof HOSTED_REGIONS)[number];

export const MeetHostedSettingsSchema = z.strictObject({
  /** The region the account was opened in. */
  region: z.enum(HOSTED_REGIONS).default('us-west-2'),
});
export type MeetHostedSettings = z.infer<typeof MeetHostedSettingsSchema>;

/** The only host the key is ever sent to. */
export const serviceUrl = (region: HostedRegion): string => `https://${region}.recall.ai/api/v1`;

export const HOSTED_SECRETS = Object.freeze({ apiKey: 'API_KEY', signingSecret: 'SIGNING_SECRET' } as const);

/** What the operator reads before the joiner is added. */
export function setupText(region: HostedRegion): string {
  return [
    'This way in asks a company, Recall.ai, to send a bot of its own into the meeting. Nothing runs on this machine for it.',
    'A third party will hear the meeting: the bot receives everything that is said in it, and the company turns it into text. Cardea asks it to keep nothing; what it does is up to its own terms.',
    'The company charges for the time its bot is in a meeting. Cardea has no part in that bill. meetings.max_minutes and meetings.max_joins_per_day limit it.',
    'The bot joins as a guest with a name that says it is an AI assistant. It speaks with the voice set up for the receptionist, a little later than on a phone call, and understands English only.',
    '',
    `You need an account there, in the region ${region} (another one is the setting "region"). From its dashboard, under Developers, API Keys & Secrets, copy:`,
    '  1. an API key;',
    '  2. the workspace secret that its requests are signed with (it starts with whsec_).',
    'Cardea must be running, with its public address, so that the company can send it what is said.',
  ].join('\n');
}

/** What a person agrees to before the key is asked for. */
export const ACKNOWLEDGE = 'A third party will hear every meeting joined this way, and it charges for it.';

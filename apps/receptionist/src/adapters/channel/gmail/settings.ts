import type { Secret, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import { requestGrant } from '../../calendar/google/grant.js';
import { GOOGLE_CLIENT_SECRET, isClientId } from '../../calendar/google/settings.js';
import type { GoogleLimits } from '../../calendar/google/tokens.js';

export const GMAIL = 'channel.gmail';
export const GMAIL_GRANT = 'GMAIL_GRANT';
const presentation = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\r\n]+$/);
export const GmailSettings = z.strictObject({
  client_id: z.string().refine(isClientId),
  operator: presentation,
  organisation: presentation,
  name: presentation.default('Cardea'),
  signature: presentation.default('<name>, AI assistant to <operator>, <organisation>'),
  label: z
    .string()
    .regex(/^[a-zA-Z0-9_-]+$/)
    .default('INBOX'),
  rescan_days: z.number().int().min(1).max(365).default(7),
  exclude: z
    .string()
    .default('')
    .refine((value) => !value || value.split(',').every((v) => z.email().safeParse(v.trim()).success)),
});
export type MailSettings = z.infer<typeof GmailSettings>;
export function signed(text: string, s: MailSettings) {
  const signature = s.signature.replace(
    /<(name|operator|organisation)>/g,
    (_, key: 'name' | 'operator' | 'organisation') => s[key],
  );
  return [text, '', '-- ', signature].join('\n');
}

export const gmailStep: WizardStep = {
  id: 'gmail',
  title: 'Gmail (Personal)',
  help: [
    'Your chosen model provider reads the mail Cardea handles. Replies wait as drafts. Review, edit, send or delete them in Gmail.',
    'In https://console.cloud.google.com/apis/library enable Gmail API in your own project. Choose Personal in Google Auth Platform and create a Desktop app at https://console.cloud.google.com/auth/clients or reuse your Google Calendar client.',
    'Supply client_id, operator and organisation in channel settings. Enter the client secret here. Open the link on this computer and allow reading mail and composing drafts. Google also allows sending under compose. Cardea only creates drafts.',
    'After connecting, approve the guests audience to start handling mail.',
  ].join('\n'),
  fields: [{ name: GOOGLE_CLIENT_SECRET, label: 'Google Desktop client secret', kind: 'secret', required: true }],
};

export async function grantGmail(
  settings: unknown,
  secrets: ReadonlyMap<string, Secret>,
  show: (address: string) => void,
  limits: GoogleLimits = {},
) {
  const clientSecret = secrets.get(GOOGLE_CLIENT_SECRET);
  if (!clientSecret) throw new Error('Missing Google client secret');
  return requestGrant({
    clientId: GmailSettings.parse(settings).client_id,
    clientSecret,
    limits,
    show,
    signal: new AbortController().signal,
    scopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.compose'],
  });
}

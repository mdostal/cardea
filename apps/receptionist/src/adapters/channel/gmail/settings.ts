import type { Secret, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import { requestGrant } from '../../calendar/google/grant.js';
import { GOOGLE_CLIENT_SECRET, isClientId } from '../../calendar/google/settings.js';
import type { GoogleLimits } from '../../calendar/google/tokens.js';

export const GMAIL = 'channel.gmail';
export const GMAIL_GRANT = 'GMAIL_GRANT';
/**
 * The Google client id typed in the browser while approving a connect (PANT-3413). It is not secret; it travels
 * with the approval's typed values and becomes the connection's `client_id` setting, never a stored secret.
 */
export const GMAIL_CLIENT_ID = 'GMAIL_CLIENT_ID';
/** What Gmail asks Google for: reading the inbox and composing drafts, nothing more. */
export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
] as const;
export const POLL_SECONDS = { min: 60, max: 180, default: 90 } as const;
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
  /** Only the first run of a connection reads back this many days; after that, only what is new. */
  rescan_days: z.number().int().min(1).max(365).default(7),
  /** How often the mailbox is read, in seconds, with up to a tenth either way of jitter (PANT-2937). */
  poll_seconds: z.number().int().min(POLL_SECONDS.min).max(POLL_SECONDS.max).default(POLL_SECONDS.default),
  /** The receiving server whose Authentication-Results header is believed; any other is ignored. */
  auth_server: z
    .string()
    .regex(/^[a-z0-9.-]{1,253}$/)
    .default('mx.google.com'),
  exclude: z
    .string()
    .default('')
    .refine((value) => !value || value.split(',').every((v) => z.email().safeParse(v.trim()).success)),
});
export type MailSettings = Omit<z.infer<typeof GmailSettings>, 'client_id'>;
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
    'Supply client_id, operator and organisation in channel settings. Enter the client secret here. At a terminal, open the link on this computer; approving the connection in the browser sends you to Google in that browser instead (add its return address to the client when it is not http://127.0.0.1). Allow reading mail and composing drafts. Google also allows sending under compose. Cardea waits for approval unless you explicitly promote a reply kind in auto_screen.',
    'Once connected, Cardea reads the inbox and keeps a session per thread without drafting anything (observe). With the same read permission it also searches your mail with a person, by address, just before it sends them anything on any channel; what it finds is kept for a day at most. Approve the guests audience to let it prepare drafts.',
    'To let Cardea send each draft you approve, run cardea settings set <slug> autonomy.channel.gmail approve_before_send at this terminal (draft_only keeps sending in Gmail; observe_only drafts nothing).',
    'For automatic replies choose auto_screen and review cardea trust list <slug>. After five unchanged approvals use cardea trust promote <slug> <route> <kind> at the terminal. Use cardea trust demote with the same arguments to stop. Operator-only notice channels receive alerts and a UTC digest. Run cardea inbound report <slug> to read it.',
    'To link another Gmail account to the same receptionist, run cardea channels connect <slug> channel.gmail --account <label> (for example --account work): it asks for its own permission and keeps its own grant.',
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
    scopes: GMAIL_SCOPES,
  });
}

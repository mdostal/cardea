// Where the internal assistant's private notes go in Slack (s18-private-notes): a direct message with
// one Slack user, and nowhere else.
//
// - Setting it names a Slack user (`U…`/`W…`) or a direct message (`D…`). A channel (`C…`), a group DM
//   (`G…`, or a `D…` with several people in it), or a DM with somebody other than the verified user is
//   refused, and nothing is sent there.
// - Setting it sends a six-digit code to that DM. Typing the code back at the terminal, or with the approval in
//   the signed-in browser (D110), verifies it (D41); until then no note goes there. Five wrong codes, or ten minutes, and the code is gone.
// - Both the waiting code and the verified DM are kept in secrets under `channel.slack`, never in settings,
//   and are not among the adapter's declared secrets, so no other path can write them past the code.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { type SecretBackend, secretKey } from '@cardea/conversation';
import { createSlackConnection } from '../../adapters/channel/chat-sdk/index.js';
import type { SlackConversationInfo, SlackTransport } from '../../adapters/channel/chat-sdk/types.js';
import { SLACK_CHANNEL_ID, SLACK_SECRETS } from '../../adapters/channel/slack/settings.js';

export const NOTE_DM_SECRET = 'NOTE_DM';
export const NOTE_DM_PENDING_SECRET = 'NOTE_DM_PENDING';
export const NOTE_CODE_TTL_MS = 10 * 60_000;
export const NOTE_CODE_ATTEMPTS = 5;

/** Why a destination was refused; the words the operator sees are in `reason`. */
export type NoteDestinationRefusal =
  | 'shape'
  | 'channel'
  | 'group'
  | 'other_user'
  | 'not_dm'
  | 'no_slack'
  | 'slack_failed'
  | 'no_code'
  | 'expired'
  | 'wrong_code';

export type NoteDestinationResult<T> =
  ({ ok: true } & T) | { ok: false; refusal: NoteDestinationRefusal; reason: string };

export interface NoteDestinationDeps {
  readonly secrets: SecretBackend;
  /** The Slack Web API for this receptionist's Slack connection, or undefined when it has none. */
  slack(slug: string): Promise<SlackTransport | undefined>;
  now(): number;
  /** The code sent; a random six digits unless a test names it. */
  code?(): string;
}

/** The verified direct message: the one user and the DM's id. */
export interface VerifiedDm {
  readonly user: string;
  readonly channel: string;
  readonly verifiedAt: number;
}

interface PendingDm {
  readonly user: string;
  readonly channel: string;
  readonly expiresAt: number;
  readonly attempts: number;
  readonly salt: string;
  readonly hash: string;
}

const ID = /^[A-Z0-9]{7,}$/;
const key = (slug: string, name: string) => secretKey(slug, SLACK_CHANNEL_ID, name);
const hashOf = (salt: string, code: string) => createHash('sha256').update(`${salt}:${code}`).digest('hex');

function parseVerified(value: string | undefined): VerifiedDm | undefined {
  const [user, channel, at] = value?.split(':') ?? [];
  if (user === undefined || channel === undefined || !ID.test(user) || !ID.test(channel)) return undefined;
  return { user, channel, verifiedAt: Number(at) || 0 };
}

function parsePending(value: string | undefined): PendingDm | undefined {
  const [user, channel, expires, attempts, salt, hash] = value?.split(':') ?? [];
  if (user === undefined || channel === undefined || salt === undefined || hash === undefined) return undefined;
  if (!ID.test(user) || !ID.test(channel)) return undefined;
  return { user, channel, expiresAt: Number(expires) || 0, attempts: Number(attempts) || 0, salt, hash };
}

const pendingValue = (p: PendingDm) => [p.user, p.channel, p.expiresAt, p.attempts, p.salt, p.hash].join(':');

/** The verified DM of a receptionist, when there is one. */
export async function verifiedNoteDm(secrets: SecretBackend, slug: string): Promise<VerifiedDm | undefined> {
  return parseVerified(await secrets.read(key(slug, NOTE_DM_SECRET)));
}

export type NoteDestinationState =
  | { state: 'none' }
  | { state: 'pending'; user: string; expiresAt: number }
  | { state: 'verified'; user: string; channel: string };

/** Whether notes have a Slack destination: none, a code waiting, or a verified DM. */
export async function noteDestinationState(deps: NoteDestinationDeps, slug: string): Promise<NoteDestinationState> {
  const verified = await verifiedNoteDm(deps.secrets, slug);
  if (verified !== undefined) return { state: 'verified', user: verified.user, channel: verified.channel };
  const pending = parsePending(await deps.secrets.read(key(slug, NOTE_DM_PENDING_SECRET)));
  if (pending !== undefined && pending.expiresAt > deps.now()) {
    return { state: 'pending', user: pending.user, expiresAt: pending.expiresAt };
  }
  return { state: 'none' };
}

const refused = (refusal: NoteDestinationRefusal, reason: string) => ({ ok: false as const, refusal, reason });

/**
 * Why `destination` can never be a destination, told from the id alone and before Slack is asked: not an id, a
 * channel or a group. Fixed words with nothing of the id in them, so every surface may show them.
 */
export function destinationRefusal(
  destination: string,
): { refusal: NoteDestinationRefusal; reason: string } | undefined {
  const id = destination.trim();
  if (ID.test(id) && id.startsWith('C')) {
    return {
      refusal: 'channel',
      reason: 'Notes go to a direct message with one person, never to a channel. Nothing changed.',
    };
  }
  if (ID.test(id) && id.startsWith('G')) {
    return {
      refusal: 'group',
      reason: 'Notes go to a direct message with one person, never to a group. Nothing changed.',
    };
  }
  if (!ID.test(id) || !/^[UWD]/.test(id)) {
    return { refusal: 'shape', reason: 'That is not a Slack user or direct message id. Nothing changed.' };
  }
  return undefined;
}

/** Checks that `info` is a direct message with one person, and names that person. */
function dmUser(info: SlackConversationInfo): string | undefined {
  if (!info.isIm || info.isMpim || info.isChannel) return undefined;
  return info.user !== undefined && ID.test(info.user) ? info.user : undefined;
}

/**
 * Names the Slack DM notes go to and sends the code to it. Refuses a channel, a group DM, and a DM with
 * anybody but the verified user; nothing is sent to a refused destination.
 */
export async function setNoteDestination(
  deps: NoteDestinationDeps,
  slug: string,
  destination: string,
): Promise<NoteDestinationResult<{ user: string; channel: string; expiresAt: number }>> {
  const id = destination.trim();
  const wrong = destinationRefusal(id);
  if (wrong !== undefined) return refused(wrong.refusal, wrong.reason);
  const slack = await deps.slack(slug);
  if (slack?.conversationInfo === undefined || slack.openDm === undefined) {
    return refused('no_slack', `${slug} has no Slack connection to send the code with. Nothing changed.`);
  }

  let user: string | undefined;
  let channel: string;
  try {
    if (id.startsWith('D')) {
      user = dmUser(await slack.conversationInfo(id));
      if (user === undefined) {
        return refused('not_dm', 'That is not a direct message with one person. Nothing changed.');
      }
      channel = id;
    } else {
      user = id;
      channel = (await slack.openDm(id)).channel;
      // What Slack opened is checked as well: only a DM with exactly that person counts.
      if (dmUser(await slack.conversationInfo(channel)) !== user) {
        return refused('not_dm', 'Slack did not open a direct message with that person. Nothing changed.');
      }
    }
  } catch {
    return refused('slack_failed', 'Slack could not be asked about that destination. Nothing changed.');
  }

  const verified = await verifiedNoteDm(deps.secrets, slug);
  if (verified !== undefined && verified.user !== user) {
    return refused(
      'other_user',
      'Notes already go to a verified direct message with somebody else. Clear it first. Nothing changed.',
    );
  }

  const code = deps.code?.() ?? String(randomInt(0, 1_000_000)).padStart(6, '0');
  const salt = randomBytes(8).toString('hex');
  const expiresAt = deps.now() + NOTE_CODE_TTL_MS;
  try {
    await slack.postMessage(
      channel,
      `Cardea: your code to receive ${slug}'s private meeting notes here is ${code}. Type it where you asked: on the Settings screen or at the terminal. If you did not ask, ignore this message.`,
    );
  } catch {
    return refused('slack_failed', 'Slack did not take the code message. Nothing changed.');
  }
  await deps.secrets.write(
    key(slug, NOTE_DM_PENDING_SECRET),
    pendingValue({ user, channel, expiresAt, attempts: 0, salt, hash: hashOf(salt, code) }),
  );
  return { ok: true, user, channel, expiresAt };
}

/** Takes the code typed at the terminal or in the browser; the right one makes the waiting DM the verified one. */
export async function verifyNoteDestination(
  deps: NoteDestinationDeps,
  slug: string,
  code: string,
): Promise<NoteDestinationResult<{ user: string; channel: string }>> {
  const pendingKey = key(slug, NOTE_DM_PENDING_SECRET);
  const pending = parsePending(await deps.secrets.read(pendingKey));
  if (pending === undefined) {
    return refused('no_code', `No code is waiting for ${slug}. Set the destination first.`);
  }
  if (pending.expiresAt <= deps.now() || pending.attempts >= NOTE_CODE_ATTEMPTS) {
    await deps.secrets.remove(pendingKey);
    return refused('expired', 'That code is no longer valid. Set the destination again for a new one.');
  }
  const given = Buffer.from(hashOf(pending.salt, code.trim()), 'hex');
  const wanted = Buffer.from(pending.hash, 'hex');
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
    const attempts = pending.attempts + 1;
    if (attempts >= NOTE_CODE_ATTEMPTS) await deps.secrets.remove(pendingKey);
    else await deps.secrets.write(pendingKey, pendingValue({ ...pending, attempts }));
    return refused('wrong_code', 'That is not the code. Nothing changed.');
  }
  await deps.secrets.write(key(slug, NOTE_DM_SECRET), `${pending.user}:${pending.channel}:${deps.now()}`);
  await deps.secrets.remove(pendingKey);
  return { ok: true, user: pending.user, channel: pending.channel };
}

/** Removes the verified DM and any waiting code: notes then wait in the live view only. */
export async function clearNoteDestination(deps: Pick<NoteDestinationDeps, 'secrets'>, slug: string): Promise<boolean> {
  const had = (await verifiedNoteDm(deps.secrets, slug)) !== undefined;
  await deps.secrets.remove(key(slug, NOTE_DM_SECRET));
  await deps.secrets.remove(key(slug, NOTE_DM_PENDING_SECRET));
  return had;
}

/** The Slack Web API with the bot token of a receptionist's Slack connection; undefined without one. */
export async function noteSlackApi(secrets: SecretBackend, slug: string): Promise<SlackTransport | undefined> {
  const botToken = await secrets.read(key(slug, SLACK_SECRETS.BOT_TOKEN));
  return botToken === undefined || botToken === '' ? undefined : createSlackConnection({ botToken });
}

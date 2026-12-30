// `send_approvals.human_review` (PANT-3807, cardea#726): files what Cardea wants to send in the owner's name with
// the owner's own Human Review service (github.com/mdostal/human-review), which shows the exact text and
// applies Votum's rules when Votum is connected. A small client of its HTTP API; nothing else is sent there.
import type { AdapterDescriptor, Secret } from '@cardea/conversation';
import { z } from 'zod';
import {
  type ApprovalAsk,
  type ApprovalElsewhere,
  ApprovalError,
  type ApprovalStatus,
  type ApprovalsClient,
  type ApprovedContent,
  TOO_MUCH_OPEN,
} from '../contracts/send-approvals.js';

const TOKEN = 'HUMAN_REVIEW_TOKEN';

const statusShape = z.object({
  requestId: z.string().min(1),
  requestHash: z.string().min(1),
  state: z.enum(['pending', 'approved', 'denied', 'expired', 'cancelled', 'replaced', 'used']),
  replacedBy: z.string().min(1).optional(),
  reason: z.string().optional(),
});

const contentShape = z.object({
  content: z.object({
    body: z.string(),
    to: z.array(z.string()),
    subject: z.string().optional(),
  }),
});

const errorShape = z.object({ error: z.object({ code: z.string(), message: z.string().optional() }) });

function toStatus(data: unknown): ApprovalStatus {
  const parsed = statusShape.parse(data);
  return {
    requestId: parsed.requestId,
    requestHash: parsed.requestHash,
    state: parsed.state,
    ...(parsed.replacedBy !== undefined && { replacedBy: parsed.replacedBy }),
    ...(parsed.reason !== undefined && { reason: parsed.reason }),
  };
}

/** The service takes at most this many characters of `why`, and has no field for what is out on other channels. */
const WHY_MAX = 2000;
const oneLine = (text: string, max: number) => {
  const line = text.replace(/[\p{C}\s]+/gu, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
};
const day = (at: string) => `${at.slice(0, 16).replace('T', ' ')} UTC`;
/** How much of our own words is shown, less of them when more is open. */
const WORDS = [300, 120, 40, 0];

/**
 * Why it is sent, and what the approver has to know beside the thread. Every message their yes counts for is named,
 * theirs by channel, number and the last time; when that is more than the service takes, nothing is filed.
 */
export function whyOf({ why, elsewhere }: { why: string; elsewhere?: ApprovalElsewhere | undefined }): string {
  if (elsewhere === undefined) return why;
  const { unanswered, newer, unread } = elsewhere;
  const theirs = new Map<string, string[]>();
  for (const { channel, at } of newer) theirs.set(channel, [...(theirs.get(channel) ?? []), at].sort());
  for (const max of WORDS) {
    const text = [
      why,
      ...unanswered.map(({ channel, at, byAnother, text }) =>
        byAnother
          ? `Already sent, no answer yet: another of your assistants wrote on ${channel}, ${day(at)}.`
          : `Already sent, no answer yet: ${channel}, ${day(at)}${text === undefined || max === 0 ? '' : `: "${oneLine(text, max)}"`}.`,
      ),
      ...[...theirs].map(([channel, at]) =>
        at.length === 1
          ? `They wrote since on ${channel}, ${day(at[0] as string)}.`
          : `They wrote ${at.length} times since on ${channel}, the last ${day(at.at(-1) as string)}.`,
      ),
      ...unread,
    ].join('\n');
    if (text.length <= WHY_MAX) return text;
  }
  throw new ApprovalError(TOO_MUCH_OPEN, 'More is open with this person than a request can show.');
}

/** The Human Review client. `fetchImpl` is for tests. */
export function humanReviewClient(
  url: string,
  token: Secret,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): ApprovalsClient {
  const base = url.replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? 10_000;
  const doFetch = options.fetchImpl ?? fetch;

  async function call(method: 'GET' | 'POST', path: string, body?: object): Promise<unknown> {
    let response: Response;
    try {
      response = await doFetch(base + path, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Authorization: `Bearer ${token.reveal()}`,
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ApprovalError('unreachable', 'Human Review could not be reached.');
    }
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      data = undefined;
    }
    if (!response.ok) {
      const parsed = errorShape.safeParse(data);
      // Only the code is kept: the service's message may quote the text that was filed.
      throw new ApprovalError(
        parsed.success ? parsed.data.error.code : `http-${response.status}`,
        'Human Review refused.',
      );
    }
    return data;
  }

  return {
    async ask(ask: ApprovalAsk) {
      const content = {
        type: 'message',
        channel: ask.channel.slice(0, 60),
        account: ask.account.slice(0, 200),
        to: ask.to.slice(0, 50),
        ...(ask.subject !== undefined && { subject: ask.subject }),
        body: ask.body,
      };
      return toStatus(
        await call('POST', '/v1/requests', {
          key: ask.key,
          kind: 'message.send',
          content,
          why: whyOf(ask),
          contactType: ask.contactType,
          askedBy: 'cardea',
          ...(ask.thread === undefined
            ? { newConversation: true }
            : {
                thread: {
                  id: ask.thread.id,
                  state: ask.thread.state,
                  unanswered: ask.thread.unanswered,
                  messages: ask.thread.messages.slice(-50),
                },
              }),
        }),
      );
    },
    async status(requestId) {
      return toStatus(await call('GET', `/v1/requests/${encodeURIComponent(requestId)}?wait=0`));
    },
    async use(requestId, requestHash, threadState): Promise<ApprovedContent> {
      const { content } = contentShape.parse(
        await call('POST', `/v1/requests/${encodeURIComponent(requestId)}/use`, { requestHash, threadState }),
      );
      return { body: content.body, to: content.to, ...(content.subject !== undefined && { subject: content.subject }) };
    },
    async result(requestId, outcome, note) {
      await call('POST', `/v1/requests/${encodeURIComponent(requestId)}/result`, {
        outcome,
        ...(note !== undefined && note !== '' && { note: note.slice(0, 500) }),
      });
    },
  };
}

export const humanReview: AdapterDescriptor<'send_approvals'> = {
  id: 'send_approvals.human_review',
  capability: 'send_approvals',
  descriptorVersion: 1,
  firstParty: true,
  title: 'Human Review',
  summary:
    'Shows what Cardea wants to send in your name, word for word, and sends it only after you approve that exact text.',
  settingsVersion: 1,
  settingsSchema: z.strictObject({
    url: z
      .string()
      .url()
      .refine((value) => /^https?:\/\//.test(value), 'An http or https address.')
      .default('http://127.0.0.1:7806'),
  }),
  secrets: [{ name: TOKEN, purpose: 'File requests with your Human Review', required: true, receptionistOnly: true }],
  wizardSteps: [
    {
      id: 'human_review_token',
      title: 'Human Review token',
      help: 'In Human Review open Settings → Apps, add Cardea with the message.send kind and paste the token it shows once. Only messages Cardea wants to send in your name, and the conversation they answer, are filed there.',
      fields: [{ name: TOKEN, label: 'Human Review token', kind: 'secret', required: true }],
    },
  ],
  async doctor(ctx) {
    return (await ctx.hasSecret(TOKEN))
      ? [{ level: 'ok', message: 'Human Review token present.' }]
      : [{ level: 'fail', message: 'Missing Human Review token.', fix: 'Run the approvals settings wizard.' }];
  },
  async create(scope, raw) {
    const settings = humanReview.settingsSchema.parse(raw ?? {}) as { url: string };
    const token = await scope.secrets.get(TOKEN);
    if (!token) throw new Error('Missing Human Review token');
    return humanReviewClient(settings.url, token);
  },
};

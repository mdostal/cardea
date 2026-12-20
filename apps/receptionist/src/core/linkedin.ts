import { ActionSchema, type LlmAdapter, type LlmRequest, memoryPart, type Secret } from '@cardea/conversation';
import { z } from 'zod';
import {
  bridge,
  type DirectMessage,
  DM,
  party,
  SIGNING_KEY,
  type SignedMessage,
  signedReceipt,
  validKey,
} from '../adapters/channel/dm-bridge.js';
import { draftMessage, LINKEDIN, type Paste } from '../adapters/channel/linkedin-paste.js';
import type { RecallHook } from '../calls/recall.js';
import { TEXT_CONVERSATION_LIMITS } from '../channels/text/limits.js';
import { deriveContactId } from '../contracts/contact.js';
import type { SellersConfig } from '../contracts/index.js';
import { noteInbound } from '../dispatch/service.js';
import { RefusedOperationError } from '../operations/registry.js';
import { getHeldReply, holdReply } from '../replies/store.js';
import { createPitchController, PITCH_CLOSING_LINE } from '../screening/pitch.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { getThreadOwner } from '../threads/owners.js';
import { recordInbound } from '../triage/inbound.js';
import { threadQuarantined } from '../triage/quarantine.js';
import { decideTriage, recordTriage } from '../triage/service.js';
import { createTriage } from '../triage/triage.js';
import type { LiveSide } from './live-side.js';
import type { AdapterMechanism } from './main.js';
import { outreachGuard } from './outreach.js';
import { openReceptionistRuntime } from './receptionist-runtime.js';

// Pasted profiles are claimed. Never raise assurance or read private contact
// memory. Only replay recorded party text and replies confirmed sent by hand.
function threadHistory(store: Store, channelId: string): RecallHook {
  return async ({ contact }) => {
    const rows = await store.all<{ message: string; sent: string | null }>(
      `SELECT t.text AS message, r.sent_text AS sent
       FROM held_replies r JOIN calls c ON c.id = r.session_id
       JOIN call_turns t ON t.call_id = c.id AND t.role = 'party'
       WHERE r.channel_id = ? AND r.thread_id = ? AND c.contact_id = ?
         AND c.channel_id = r.channel_id AND c.recording_state != 'off'
       ORDER BY r.rowid DESC LIMIT 6`,
      [channelId, contact.contactId, contact.contactId],
    );
    return rows.map((row) => memoryPart(JSON.stringify(row)));
  };
}

// Classify in the same guarded turn. The model sees the operator's signs and
// fit criteria in fixed rules. Strip the routing field before engine validation.
function sellerTurn(model: LlmAdapter, config: SellersConfig, state: { pitch: boolean; kept: number }): LlmAdapter {
  return {
    id: model.id,
    async generate<T>(request: LlmRequest<T>) {
      const schema = request.schema;
      if (!(schema instanceof z.ZodObject) || !schema.shape.say) return model.generate(request);
      const response = await model.generate({
        ...request,
        schema: schema.extend({
          pitch: z.boolean().describe('Is the sender pitching or selling to the operator, based on the pitch signs?'),
        }),
      });
      const { pitch, ...answer } = response.value;
      state.pitch = pitch === true;
      if (state.pitch && typeof answer.say === 'string') {
        const controller = createPitchController(config);
        if (state.kept >= config.keepLimit) {
          answer.say = PITCH_CLOSING_LINE;
          answer.action = { type: 'end', reason: 'no_fit' };
        } else {
          answer.say = controller.evaluateReply(answer.say).say;
          const action = ActionSchema.safeParse(answer.action);
          if (
            action.success &&
            (action.data.type === 'select' || action.data.type === 'forward' || action.data.type === 'send_link')
          )
            answer.action = null;
        }
      }
      return { ...response, value: answer as T };
    },
  };
}

// Reserve before invoking a model. Retain only an opaque id past restarts.
async function reserveMessage(store: Store, ref: string) {
  const now = Math.floor(Date.now() / 1000);
  await store.run('DELETE FROM dm_receipts WHERE expires_at < ?', [now]);
  return (
    (await store.run('INSERT OR IGNORE INTO dm_receipts (ref,expires_at) VALUES (?,?)', [ref, now + 86400])).changes ===
    1
  );
}

export function linkedinService(
  mechanism: AdapterMechanism,
  readPolicy: (store: Store) => Promise<{ sellers: SellersConfig; expireDays: number }>,
  live?: LiveSide,
) {
  async function draft(home: HomePath, slug: Slug, input: DirectMessage | SignedMessage) {
    const sender = party(input);
    if (!sender) throw new RefusedOperationError('Expected a LinkedIn profile address.');
    const { kind, profile } = sender;
    const channelId = kind === 'linkedin' ? LINKEDIN : DM;
    if (!mechanism.stored) throw new RefusedOperationError('Stored settings are unavailable.');
    const runtime = mechanism.open(home, live);
    try {
      if ((await runtime.access.receptionist(slug))?.state !== 'ready') {
        throw new RefusedOperationError('This receptionist is not ready. Run cardea doctor.');
      }
      const file = await openReceptionistFile(home, slug);
      try {
        if ('signature' in input) {
          const key = await runtime.access.secretsFor(slug, bridge).get(SIGNING_KEY);
          const receipt = key && signedReceipt(slug, input, key.reveal());
          if (!receipt || !(await reserveMessage(file.store, receipt)))
            throw new RefusedOperationError('Invalid, expired or repeated DM.');
        }
        const { sellers, expireDays } = await readPolicy(file.store);
        const state = { pitch: false, kept: 0 };
        const opened = await openReceptionistRuntime({
          home,
          slug,
          runtime,
          registry: mechanism.registry,
          settings: mechanism.stored,
          path: { channelId, channelKind: 'message', runtimeId: 'text', runtimeAudioRecording: false },
          limits: TEXT_CONVERSATION_LIMITS,
          store: file.store,
          sellers,
          turnModel: (model) => sellerTurn(model, sellers, state),
          threadHistory: threadHistory(file.store, channelId),
          ...(live ? { live } : {}),
        });
        try {
          const threadId = deriveContactId(opened.salt, kind, profile);
          const inbound = {
            channel: { id: channelId, kind: 'message' as const },
            thread: threadId,
            ...('id' in input ? { messageId: input.id } : {}),
            from: { address: profile, displayName: input.name },
            body: input.text,
            receivedAt: new Date().toISOString(),
          };
          // DM handles are claims. Never look up an apparent mail domain or grant mail assurance.
          const triage = createTriage({
            domains: {
              id: 'dm',
              async registered() {
                return { kind: 'failed', reason: 'not_found' };
              },
            },
          });
          const decision = await decideTriage({ store: file.store, triage }, inbound);
          if (decision.route === 'quarantine_scam') {
            await recordTriage({ store: file.store }, inbound, decision);
            throw new RefusedOperationError('Message quarantined. See Inbox.');
          }
          const check = outreachGuard(runtime, slug, file.store, channelId);
          const guard = async () => {
            const owner = await getThreadOwner(file.store, channelId, threadId);
            if ((owner && owner.owner !== 'cardea') || (await threadQuarantined(file.store, channelId, threadId)))
              throw new RefusedOperationError('Thread taken over or quarantined.');
            if (kind === 'linkedin' && (await check(profile, threadId)))
              throw new RefusedOperationError('Outreach check stopped this reply. See Waiting replies.');
          };
          await guard();
          const count = await file.store.get<{ n: number }>(
            "SELECT count(*) AS n FROM held_replies WHERE channel_id=? AND thread_id=? AND state='sent' AND in_reply_to LIKE 'pitch:%'",
            [channelId, threadId],
          );
          state.kept = count?.n ?? 0;
          const draft = await draftMessage(opened.host, opened.salt, input);
          await guard();

          const result = await holdReply(file.store, {
            sessionId: draft.sessionId,
            channelId,
            threadId: draft.thread.id,
            inReplyTo: state.pitch ? `pitch:${draft.inReplyTo}` : draft.inReplyTo,
            contactId: draft.contactId,
            draftText: draft.text,
            expireDays,
          });
          if (!result.ok) throw new RefusedOperationError(result.reason);
          await recordInbound(file.store, inbound, decision, draft.sessionId);
          // A message from someone Cardea wrote to first is their reply: record it against the dispatch.
          await noteInbound(file.store, { connection: channelId, thread: draft.thread.id, ref: draft.inReplyTo });
          return result.reply;
        } finally {
          await opened.close();
        }
      } finally {
        await file.close();
      }
    } catch (error) {
      if (error instanceof RefusedOperationError) throw error;
      throw new RefusedOperationError(
        'Could not draft a direct reply. Check model and recording setup with cardea doctor.',
      );
    } finally {
      await runtime.close();
    }
  }
  return {
    paste(home: HomePath, slug: Slug, { profile, name, text }: Paste) {
      return draft(home, slug, { source: 'linkedin', sender: profile, name, text });
    },
    intake(home: HomePath, slug: Slug, input: SignedMessage) {
      return draft(home, slug, input);
    },
    async configure(home: HomePath, slug: Slug, key: Secret | undefined, disable: boolean) {
      const runtime = mechanism.open(home);
      try {
        if (!(await runtime.access.receptionist(slug))) throw new RefusedOperationError('Unknown receptionist.');
        const secrets = runtime.access.secretsFor(slug, bridge);
        if (disable) await secrets.delete(SIGNING_KEY);
        else {
          if (!key || !validKey(key.reveal())) throw new RefusedOperationError('Use 64 lowercase hex digits.');
          await secrets.set(SIGNING_KEY, key);
        }
        if ((await secrets.get(SIGNING_KEY))?.reveal() !== (disable ? undefined : key?.reveal()))
          throw new RefusedOperationError('An environment override masks the DM key. Check the service environment.');
      } finally {
        await runtime.close();
      }
    },

    // A single conditional write records the operator's action. There is no delivery step.
    async markSent(home: HomePath, slug: Slug, id: string) {
      const file = await openReceptionistFile(home, slug);
      try {
        const now = new Date().toISOString();
        const result = await file.store.run(
          `UPDATE held_replies SET state = 'sent', sent_text = COALESCE(edited_text, draft_text),
             sent_at = ?, updated_at = ? WHERE id = ? AND channel_id IN (?,?) AND state = 'held' AND expires_at > ?`,
          [now, now, id, LINKEDIN, DM, now],
        );
        const reply = result.changes ? await getHeldReply(file.store, id) : undefined;
        if (!reply) throw new RefusedOperationError('No waiting direct reply with that id.');
        return reply;
      } finally {
        await file.close();
      }
    },
  };
}

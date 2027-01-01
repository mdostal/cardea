// PANT-3807 (cardea#726): with `human_review.reply` on, approving a held reply in Cardea does not send it; the
// approval has to come from Human Review. With it off, approving sends as before.
import { describe, expect, it } from 'vitest';
import { HUMAN_REVIEW_REASON } from '../../src/replies/review.js';
import { createRepliesService } from '../../src/replies/service.js';
import type { Slug } from '../../src/store/slug.js';
import { settingsHome } from '../settings/helpers.js';

const SLUG = 'studio' as Slug;

async function held(on: boolean) {
  const h = await settingsHome();
  if (on) await h.storeBlock('studio', 'human_review', { reply: true });
  const delivered: string[] = [];
  const replies = createRepliesService({
    deliver: async (_slug, _reply, text) => {
      delivered.push(text);
    },
  });
  const reply = await replies.hold(h.home, SLUG, {
    sessionId: 'sess-hr-1',
    channelId: 'channel.telegram',
    thread: { id: 'thread-hr-1' },
    inReplyTo: 'msg-1',
    contactId: 'contact-1',
    draftText: 'Tuesday at ten works.',
    expireDays: 7,
  });
  if (!reply.ok) throw new Error(reply.reason);
  return { replies, home: h.home, id: reply.reply.id, delivered };
}

describe('PANT-3807 approving a held reply while Human Review is on', () => {
  it('refuses to send and leaves the reply held', async () => {
    const { replies, home, id, delivered } = await held(true);
    const approved = await replies.approve(home, SLUG, id);
    expect(approved.ok).toBe(false);
    if (!approved.ok) expect(approved.reason).toBe(HUMAN_REVIEW_REASON);
    expect(delivered).toEqual([]);
  });

  it('sends as before when Human Review is off', async () => {
    const { replies, home, id, delivered } = await held(false);
    const approved = await replies.approve(home, SLUG, id);
    expect(approved.ok).toBe(true);
    expect(delivered).toEqual(['Tuesday at ten works.']);
  });
});

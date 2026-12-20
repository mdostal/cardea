// PANT-2800: the seller limits hold on Gmail in code, not only in the rules text. A cold pitch by mail
// gets a held draft that names no figure but the standing offer's, offers no time, and the turn model
// is asked to classify the sender in the same guarded turn.
import { numbersInText } from '@cardea/conversation';
import { expect, it } from 'vitest';
import type { z } from 'zod';
import { parseScreeningConfig } from '../../../../src/screening/index.js';
import { PITCH_DECLINE_LINE } from '../../../../src/screening/pitch.js';
import { SELLERS_DEFAULT_SIGNS } from '../../../../src/settings/schema.js';
import { baseInput } from '../../../screening/fixtures.js';
import { incoming } from '../../../support/fake-gmail.js';
import { mailRig } from './rig.js';

const STANDING_OFFER = 'We do not pay upfront retainers; we work on a 15% revenue share paid from closed results only.';
const PITCH =
  'Hi! We help studios like yours triple their pipeline. Our growth package is $2,500 a month with a 30% performance bonus. Can we book a 20 minute call on Tuesday at 2pm?';

const config = (standingOffer?: string) =>
  parseScreeningConfig({
    ...baseInput(),
    sellers: { signs: [...SELLERS_DEFAULT_SIGNS], keepLimit: 6, ...(standingOffer ? { standingOffer } : {}) },
  });

const bodyOf = (raw: string) => Buffer.from(raw.split('\r\n\r\n')[1] ?? '', 'base64').toString();

it('a cold Gmail pitch gets a held draft holding only the standing offer numbers', async ({ onTestFinished }) => {
  const r = await mailRig((f) => f.messages.splice(0, 1, incoming(PITCH)), {}, undefined, {
    config: config(STANDING_OFFER),
    // The model gives in: it names new figures and offers a time.
    answer: () => ({
      say: 'Sure, we can match 30% and $2,500, and I can book you Tuesday at 2pm.',
      action: { type: 'select', optionId: 'slot-1' },
      pitch: true,
    }),
  });
  onTestFinished(() => r.close());
  expect(r.errors).toEqual([]);
  // The model was asked whether the sender is pitching, in the same turn.
  expect(r.model.requests).toHaveLength(1);
  const schema = r.model.requests[0]?.schema as unknown as z.ZodObject | undefined;
  expect(Object.keys(schema?.shape ?? {})).toContain('pitch');

  expect(r.fake.drafts).toHaveLength(1);
  const [held] = await r.replies();
  expect(held?.state).toBe('held');
  const draft = held?.draftText ?? '';
  expect(bodyOf(r.fake.drafts[0]?.raw ?? '').replaceAll('\r', '')).toBe(draft);
  expect(draft).toContain(STANDING_OFFER);
  const allowed = new Set(numbersInText(STANDING_OFFER));
  expect(numbersInText(draft).filter((n) => !allowed.has(n))).toEqual([]);
  expect(draft).not.toMatch(/2pm|Tuesday|2,500|30%/);
});

it('a cold Gmail pitch with no standing offer is declined and names no figure', async ({ onTestFinished }) => {
  const r = await mailRig((f) => f.messages.splice(0, 1, incoming(PITCH)), {}, undefined, {
    config: config(),
    answer: () => ({ say: 'We could do 30% if you like.', action: null, pitch: true }),
  });
  onTestFinished(() => r.close());
  expect(r.errors).toEqual([]);
  const [held] = await r.replies();
  expect(held?.draftText).toContain(PITCH_DECLINE_LINE);
  expect(numbersInText(held?.draftText ?? '')).toEqual([]);
});

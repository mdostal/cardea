// PANT-3165 (walkthrough #13): Cal.com as both calendar and booking is one account. Its key is asked once,
// on the calendar's step, and stored for booking too; a calendar held for approval hands nothing on (D41).
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createAdapterMechanism } from '../../src/core/main.js';
import { planSetup } from '../../src/wizard/apply.js';
import { buildWizardPlan, SECRET_PROVIDED } from '../../src/wizard/plan.js';
import { withSharedAccount } from '../../src/wizard/shared-account.js';
import { presetOf } from '../../src/wizard/steps/core.js';

const registry = createAdapterMechanism({ env: {} }).registry;
const KEY = 'example-calcom-key';

const BASE: Record<string, string | boolean> = {
  brand: 'Example Studio',
  slug: 'studio',
  type: 'full',
  'phone.skip': true,
  'where.skip': true,
  'integrations.skip': false,
  'character.skip': true,
  'adapters.calendar': 'calendar.calcom',
  'adapters.booking': 'booking.calcom',
  'meetings.invite_address': 'desk@example.com',
};

const fieldsOf = (answers: Record<string, string | boolean>) =>
  buildWizardPlan(registry, presetOf(answers), answers)
    .steps.flatMap((step) => step.fields)
    .map((field) => field.name);

/** Answers every step the way Enter does, the calendar key typed once; secrets other than it are left out. */
function complete(answers: Record<string, string | boolean>): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = { ...answers, 'calendar.calcom.API_KEY': SECRET_PROVIDED };
  for (let turn = 0; turn < 80; turn += 1) {
    const plan = buildWizardPlan(registry, presetOf(out), out);
    if (plan.next === null) return out;
    let answered = false;
    for (const field of plan.next.fields) {
      if (field.kind === 'secret' || out[field.name] !== undefined) continue;
      out[field.name] =
        field.default ??
        field.suggested ??
        (field.kind === 'boolean' ? false : field.kind === 'choice' ? (field.choices?.[0] ?? '') : '');
      answered = true;
    }
    if (!answered) throw new Error(`stuck at ${plan.next.id}`);
  }
  throw new Error('the plan did not finish');
}

describe('one Cal.com key for calendar and booking', () => {
  it('asks the key and the address once when Cal.com is both, and twice otherwise', () => {
    const both = fieldsOf(BASE);
    expect(both).toContain('calendar.calcom.API_KEY');
    expect(both.filter((name) => name.startsWith('booking.calcom.'))).toEqual([]);

    const other = fieldsOf({ ...BASE, 'adapters.calendar': 'calendar.ics-feed' });
    expect(other).toContain('booking.calcom.API_KEY');
  });

  it('stores the calendar key for booking too when set up at the terminal', () => {
    const answers = complete(BASE);
    const planned = planSetup(
      registry,
      { answers, secrets: new Map([['calendar.calcom.API_KEY', Secret.of(KEY)]]) },
      { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
    );
    expect(planned.ok, planned.ok ? '' : planned.reason).toBe(true);
    if (!planned.ok) return;
    const entries = planned.secrets.map((secret) => [secret.entry, secret.value.reveal()]);
    expect(entries).toEqual(
      expect.arrayContaining([
        ['calendar.calcom/API_KEY', KEY],
        ['booking.calcom/API_KEY', KEY],
      ]),
    );
  });

  it('hands nothing on from a calendar key held for approval', () => {
    const answers = { 'adapters.calendar': 'calendar.calcom', 'adapters.booking': 'booking.calcom' };
    const secrets = new Map([['calendar.calcom.API_KEY', Secret.of(KEY)]]);
    const held = withSharedAccount({ ...answers, 'calendar.calcom.baseUrl': '' }, secrets, true);
    expect(held.secrets.has('booking.calcom.API_KEY')).toBe(false);
    expect(held.answers['booking.calcom.API_KEY']).toBeUndefined();
    expect(held.answers['booking.calcom.baseUrl']).toBe('');

    const typed = withSharedAccount(answers, secrets);
    expect(typed.secrets.get('booking.calcom.API_KEY')?.reveal()).toBe(KEY);
    expect(typed.answers['booking.calcom.API_KEY']).toBe(SECRET_PROVIDED);
  });
});

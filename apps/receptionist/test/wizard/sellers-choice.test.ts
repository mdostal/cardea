// PANT-3540: setup offers what to do with sellers and would-be partners, ticked "hear them out once, ask for
// one page, put it on file, tell me later". One choice turns that into "decline politely" or "send them to me";
// another way than the default is the protected `sellers.handling` (D41), taken at the terminal only.
import { describe, expect, it } from 'vitest';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { SELLERS_HANDLING_KEY, sellersHandlingOf } from '../../src/wizard/steps/screening.js';
import { plainAnswers, setupHome } from './setup-support.js';
import { IDENTITY, testRegistry } from './support.js';

const handlingLine = (shown: string) => shown.split('\n').find((line) => line.startsWith('sellers.handling '));

describe('PANT-3540 the sellers choice in setup', { timeout: 120_000 }, () => {
  it('is offered on the screening step, heard out by default, with two other ways', () => {
    const field = buildWizardPlan(testRegistry(), presetOf(IDENTITY), IDENTITY)
      .steps.find((step) => step.id === 'screening')
      ?.fields.find((f) => f.name === SELLERS_HANDLING_KEY);
    expect(field?.default).toBe('hear_out');
    expect(field?.options?.map((o) => o.label)).toEqual([
      'Sellers and would-be partners: hear them out once, ask for one page, put it on file, tell me later',
      'Decline them politely',
      'Send them to me',
    ]);
    expect(sellersHandlingOf({})).toBe('hear_out');
    expect(sellersHandlingOf({ [SELLERS_HANDLING_KEY]: 'decline' })).toBe('decline');
    expect(sellersHandlingOf({ [SELLERS_HANDLING_KEY]: 'ignore' })).toBeUndefined();
  });

  it('stores another way at the terminal, and refuses it from the API (D41)', async () => {
    const h = setupHome();
    const init = await h.run([
      'init',
      '--yes',
      '--receptionist',
      'studio',
      ...['--brand', 'Example Studio'],
      ...['--blurb', 'Design consulting.'],
      '--no-record-audio',
    ]);
    expect(init.err).toBe('');
    expect(handlingLine((await h.run(['settings', 'show', 'studio'])).out)).toMatch(/hear_out$/);

    const terminal = createOperationContext({ home: h.home, via: 'cli', services: h.services });
    await operations.invoke(terminal, 'receptionist.add', {
      ...plainAnswers('team'),
      [SELLERS_HANDLING_KEY]: 'send_through',
    });
    expect(handlingLine((await h.run(['settings', 'show', 'team'])).out)).toMatch(/send_through$/);

    const remote = createOperationContext({ home: h.home, via: 'api', services: h.services });
    const refused = await operations
      .invoke(remote, 'receptionist.add', { ...plainAnswers('desk'), [SELLERS_HANDLING_KEY]: 'decline' })
      .catch((error: unknown) => error);
    expect(JSON.stringify(refused, Object.getOwnPropertyNames(refused ?? {}))).toContain('confirmed at the terminal');
    // The default from the API is fine: it stores nothing.
    await operations.invoke(remote, 'receptionist.add', {
      ...plainAnswers('front'),
      [SELLERS_HANDLING_KEY]: 'hear_out',
    });
    expect(handlingLine((await h.run(['settings', 'show', 'front'])).out)).toMatch(/hear_out$/);
  });
});

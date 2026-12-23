// `numbers.existing.list|add|verify|retire` (s11-one-phone, D27): the operator's old lines brought to
// the receptionist's one number, on every surface. A line counts as forwarded only after a test call
// to it came back to the receptionist, and is retired only after that (or after its port completed).
//
// Nothing here changes a carrier setting or places a call: forwarding is switched on by the operator
// at the old carrier, the test call is the operator's own from a phone they name (J3.50: Cardea's only
// outbound call is the meeting dial-in), and a port-in order is placed in the carrier's own console, so
// no step needs the terminal approval of D41. Labels are operator text and go out as `untrusted` data.
import { z } from 'zod';
import { insideRoleRefusal, roleAudienceOf } from '../../assistants/audience.js';
import { untrusted } from '../../control/untrusted.js';
import {
  addExistingNumber,
  EXISTING_NUMBER_STATES,
  type ExistingNumber,
  ExistingNumberRefusal,
  forwardingSteps,
  listExistingNumbers,
  OLD_LINE_KINDS,
  portSteps,
  retireExistingNumber,
  startPort,
  TEST_RESULTS,
  verifyCommand,
  verifyExistingNumber,
} from '../../phone/existing-numbers.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import type { Slug } from '../../store/slug.js';
import type { Store } from '../../store/sqlite.js';
import { normalisedNumber } from '../../wizard/steps/phone.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import type { ExistingNumberServices, Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';

/** The CLI subgroup under `cardea numbers`. */
export const EXISTING_NUMBERS_COMMAND = 'existing';

const numberField = z.string().transform((value, ctx): string => {
  const e164 = normalisedNumber(value);
  if (e164 === undefined) {
    ctx.addIssue({ code: 'custom', message: 'must be a phone number in international form, for example +1…' });
    return z.NEVER;
  }
  return e164;
});

const numberView = z.strictObject({
  number: z.string(),
  label: untrusted(z.string(), { source: 'operator' }),
  carrier: z.enum(OLD_LINE_KINDS),
  state: z.enum(EXISTING_NUMBER_STATES),
  last_test_at: z.string().nullable(),
  last_test_result: z.enum(TEST_RESULTS).nullable(),
  verified_by: z.enum(['forward', 'port']).nullable(),
});

const view = (n: ExistingNumber): z.input<typeof numberView> => ({
  number: n.e164,
  label: n.label,
  carrier: n.carrier,
  state: n.state,
  last_test_at: n.last_test_at,
  last_test_result: n.last_test_result,
  verified_by: n.verified_by,
});

function existing(ctx: OperationContext): ExistingNumberServices {
  const services = ctx.services.existingNumbers;
  if (services === undefined) {
    throw new OperationError('This build has no phone path wired; run it from the cardea command on the machine.');
  }
  return services;
}

/** Runs `use` over the receptionist's own file; a refusal becomes a refused operation naming the next step. */
async function withFile<T>(ctx: OperationContext, slug: Slug, use: (store: Store) => Promise<T>): Promise<T> {
  const file = await openReceptionistFile(ctx.home, slug);
  try {
    return await use(file.store);
  } catch (error) {
    if (error instanceof ExistingNumberRefusal) throw new RefusedOperationError(error.message);
    throw error;
  } finally {
    await file.close();
  }
}

const listInput = z.strictObject({ slug: slugField });
const listOutput = z.strictObject({
  receptionist: z.string(),
  /** The receptionist's own number, which every old line forwards to; null until phone setup finishes. */
  own_number: z.string().nullable(),
  numbers: z.array(numberView),
  next: z.string(),
});

export const existingNumbersListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'numbers.existing.list',
  description:
    'List the operator’s existing numbers for a receptionist, each forward-pending, forward-verified, porting, ported or retired.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const line = await existing(ctx).line(ctx.home, slug);
    const numbers = await withFile(ctx, slug, listExistingNumbers);
    return {
      receptionist: slug,
      own_number: line.e164 ?? null,
      numbers: numbers.map(view),
      next:
        numbers.length === 0
          ? `cardea numbers existing add ${slug} <number>`
          : `cardea numbers existing verify ${slug} <number>`,
    };
  },
};

const addInput = z.strictObject({
  slug: slugField,
  number: numberField,
  label: z.string().trim().max(60).optional(),
  carrier: z.enum(OLD_LINE_KINDS).optional(),
  /** `forward`: the old line forwards every call to the receptionist; `port`: it moves to the receptionist's carrier. */
  how: z.enum(['forward', 'port']).default('forward'),
});
const addOutput = z.strictObject({
  receptionist: z.string(),
  added: z.boolean(),
  line: numberView,
  /** What the operator does now, at the old carrier or the receptionist's. */
  steps: z.array(z.string()),
  next: z.string(),
});

export const existingNumbersAddOperation: Operation<typeof addInput, typeof addOutput> = {
  name: 'numbers.existing.add',
  description:
    'Add an existing number for a receptionist and show how to forward it to the receptionist’s number, or how to port it in. It counts only after verify.',
  input: addInput,
  output: addOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, number, label, carrier, how }) {
    if ((await roleAudienceOf(ctx.home, slug)) === 'inside') {
      throw new OperationError(insideRoleRefusal(slug, 'adding a public number to it'));
    }
    const line = await existing(ctx).line(ctx.home, slug);
    return withFile(ctx, slug, async (store) => {
      const added = await addExistingNumber(store, { e164: number, label, carrier, own: line.e164 });
      if (how === 'port') {
        const porting = await startPort(store, number);
        return {
          receptionist: slug,
          added: added.added,
          line: view(porting),
          steps: portSteps(line.adapterId).steps,
          next: verifyCommand(slug, number),
        };
      }
      return {
        receptionist: slug,
        added: added.added,
        line: view(added.number),
        steps: forwardingSteps(added.number.carrier, line.e164),
        next: verifyCommand(slug, number),
      };
    });
  },
};

const verifyInput = z.strictObject({
  slug: slugField,
  number: numberField,
  /** The phone the operator will call the old line from; needed to test a forward, not a port. */
  from: numberField.optional(),
});
const verifyOutput = z.strictObject({
  receptionist: z.string(),
  line: numberView,
  /** `waiting`: the test is open and the operator now calls the old line. */
  result: z.enum(['waiting', 'port_complete', 'port_pending']),
  detail: z.string(),
  /** Empty when the line is proven. */
  next: z.array(z.string()),
});

export const existingNumbersVerifyOperation: Operation<typeof verifyInput, typeof verifyOutput> = {
  name: 'numbers.existing.verify',
  description:
    'Test an existing number: open a short test window in which the operator calls the old number from the phone named in from; the line is forward-verified when that call comes back to the receptionist (for a port, check the carrier account owns it).',
  input: verifyInput,
  output: verifyOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, number, from }) {
    const services = existing(ctx);
    const line = await services.line(ctx.home, slug);
    return withFile(ctx, slug, async (store) => {
      const outcome = await verifyExistingNumber(store, slug, number, {
        from,
        own: line.e164,
        carrierOwns: (e164) => services.carrierOwns(ctx.home, slug, e164),
      });
      return {
        receptionist: slug,
        line: view(outcome.number),
        result: outcome.result,
        detail: outcome.detail,
        next: outcome.next,
      };
    });
  },
};

const retireInput = z.strictObject({ slug: slugField, number: numberField });
const retireOutput = z.strictObject({ receptionist: z.string(), line: numberView, next: z.string() });

export const existingNumbersRetireOperation: Operation<typeof retireInput, typeof retireOutput> = {
  name: 'numbers.existing.retire',
  description:
    'Mark an existing number retired once its forwarding test passed or its port completed; refused before that, naming the test to run.',
  input: retireInput,
  output: retireOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, number }) {
    return withFile(ctx, slug, async (store) => {
      const line = await retireExistingNumber(store, slug, number);
      return {
        receptionist: slug,
        line: view(line),
        next:
          line.verified_by === 'port'
            ? 'Nothing more: the number now rings the receptionist directly.'
            : 'Keep the old line’s forward on; cancel only plans you no longer need at the old carrier.',
      };
    });
  },
};

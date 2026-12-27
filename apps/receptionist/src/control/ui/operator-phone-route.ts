// The operator's own phone, set by a person in the signed-in browser (PANT-3665, D141). Trust rules:
// - only a browser session that may write, from a page of this listener, and that reaches the whole install. It is
//   not an operation: an API token, the operator token, MCP and the setup chat have no form of it;
// - typing a number rings nobody but that number, once, for its code. It counts as the operator's only when the
//   code typed here was keyed on that call;
// - the answer shows the last two digits of the number and never the code.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createLocalSecretBackend } from '../../adapters/secrets-local.js';
import type { HomePath } from '../../home/resolve.js';
import { slugField } from '../../operations/ops/fields.js';
import type { OperationServices } from '../../operations/types.js';
import { masked, offerNumber, operatorCode, operatorNumber } from '../../operator-call/number.js';
import { OperatorCallRefusal, REFUSED } from '../../operator-call/service.js';
import { changeOperatorPhone, readOperatorCalls, readOperatorPhone, readUpdate } from '../../operator-call/store.js';
import { SETUP_HELPER_SLUG } from '../../setup-chat/helper.js';
import { apiError } from '../api/errors.js';
import type { OriginPolicy } from '../guards.js';
import { signedInPerson } from './person-route.js';

export const OPERATOR_PHONE_ROUTE = '/api/v1/ui/operator-phone';

const body = z.union([
  z.strictObject({}),
  z.strictObject({ number: operatorNumber, code: operatorCode }),
  z.strictObject({ call: z.literal('now') }),
  z.strictObject({ role: slugField.nullable() }),
  z.strictObject({ agents: z.boolean() }),
  z.strictObject({ allow: z.literal(true) }),
]);

export interface OperatorPhoneRouteDeps {
  home: HomePath;
  policy: OriginPolicy;
  services: OperationServices;
}

export function registerOperatorPhoneRoute(app: FastifyInstance, deps: OperatorPhoneRouteDeps): void {
  const { home, services } = deps;
  const secrets = createLocalSecretBackend({ home, env: {} });

  async function view(roles: string[]) {
    const calls = services.operatorCalls;
    const [phone, update, placed] = await Promise.all([
      readOperatorPhone(home),
      readUpdate(home),
      readOperatorCalls(home, 1),
    ]);
    const last = placed[0];
    const purpose = phone.number === null ? 'confirm' : 'status';
    const why = await calls?.why(purpose, 'person');
    return {
      number: phone.number === null ? null : masked(phone.number),
      waiting: phone.pending === null ? null : masked(phone.pending),
      role: phone.role,
      roles,
      agents: phone.agents,
      locked: phone.locked,
      update_at: update === undefined ? null : new Date(update.set_at).toISOString(),
      // What keeps a call from being placed now; nothing typed yet is no problem to show.
      problem: why === undefined || why === REFUSED.noPending ? null : why,
      last:
        last === undefined
          ? null
          : {
              purpose: last.purpose,
              state: last.state,
              at: new Date(last.placed_at).toISOString(),
              lines: last.lines,
              follow_ups: last.follow_ups,
            },
    };
  }

  app.post(OPERATOR_PHONE_ROUTE, { bodyLimit: 4096 }, async (request, reply) => {
    const caller = signedInPerson(request, reply, deps.policy);
    if (caller === undefined) return reply;
    const every = (await services.listReceptionists(home))
      .map((row) => String(row.slug))
      .filter((slug) => slug !== SETUP_HELPER_SLUG);
    if (!every.every((slug) => caller.receptionists.includes(slug))) return apiError(reply, 'forbidden');
    const calls = services.operatorCalls;
    if (calls === undefined) return apiError(reply, 'unsupported_surface');
    const parsed = body.safeParse(request.body);
    if (!parsed.success) {
      return apiError(
        reply,
        'invalid_input',
        'Type the number with + and the country code, and a code of four digits.',
      );
    }
    const ask = parsed.data;
    try {
      if ('role' in ask) {
        if (ask.role !== null && !every.includes(ask.role)) return apiError(reply, 'invalid_input');
        await changeOperatorPhone(home, { role: ask.role });
      } else if ('agents' in ask) await changeOperatorPhone(home, { agents: ask.agents });
      else if ('allow' in ask) await changeOperatorPhone(home, { locked: false, bad_calls: 0 });
      else if ('number' in ask) {
        if (calls.busy()) throw new OperatorCallRefusal(REFUSED.running);
        await offerNumber(home, secrets, ask.number, ask.code);
        await calls.start('confirm', 'person');
      } else if ('call' in ask) await calls.start('status', 'person');
      return await view(every);
    } catch (error) {
      if (error instanceof OperatorCallRefusal) return apiError(reply, 'invalid_input', error.message);
      throw error;
    }
  });
}

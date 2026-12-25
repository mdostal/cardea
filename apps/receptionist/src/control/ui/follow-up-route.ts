// D110: booking and authorizing the scheduled join are one same-origin browser decision.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { HomePath } from '../../home/resolve.js';
import { followUpOf, madeBySetup, rememberFollowUp } from '../../intake/follow-up.js';
import { removeReceptionist } from '../../lifecycle/remove.js';
import { drainThroughService } from '../../lifecycle/service-drain.js';
import { slugField } from '../../operations/ops/fields.js';
import type { OperationServices } from '../../operations/types.js';
import { SETUP_HELPER_SLUG, SETUP_INTERVIEW } from '../../setup-chat/helper.js';
import { apiError } from '../api/errors.js';
import type { OriginPolicy } from '../guards.js';
import { signedInPerson } from './person-route.js';

const body = z.strictObject({
  slug: slugField,
  choice: z.strictObject({ start: z.iso.datetime(), email: z.email().max(254) }).optional(),
});
export function registerFollowUp(
  app: FastifyInstance,
  { home, services, policy }: { home: HomePath; services: OperationServices; policy: OriginPolicy },
) {
  const busy = new Set<string>();
  let removing = false;
  app.post('/api/v1/ui/remove-setup-helper', { bodyLimit: 1024 }, async (request, reply) => {
    const caller = signedInPerson(request, reply, policy);
    if (!caller) return reply;
    const parsed = z
      .strictObject({ created: slugField, interview: z.string().regex(SETUP_INTERVIEW), confirm: z.literal('remove') })
      .safeParse(request.body);
    if (!parsed.success) return apiError(reply, 'invalid_input');
    if (removing || busy.size) return apiError(reply, 'invalid_input', 'Wait for the current request to finish.');
    removing = true;
    try {
      const { created, interview } = parsed.data;
      const rows = await services.listReceptionists(home);
      if (
        !caller.scopes.includes('read_sensitive') ||
        !rows.every((row) => caller.receptionists.includes(row.slug)) ||
        !rows.some((row) => row.slug === created && row.state === 'ready')
      )
        return apiError(reply, 'forbidden');
      const plan = followUpOf(home, created);
      if (
        !plan ||
        plan.host !== SETUP_HELPER_SLUG ||
        plan.host === created ||
        plan.name !== interview ||
        !caller.receptionists.includes(plan.host) ||
        !madeBySetup(home, plan.host)
      )
        return apiError(reply, 'forbidden');
      const original = await (await services.intakes?.(home, plan.host))?.get(interview);
      if (!original || original.createdAt !== plan.interviewStarted) return apiError(reply, 'forbidden');
      const result = await removeReceptionist(home, {
        slug: plan.host,
        via: 'api',
        hooks: { drainSessions: (opts) => drainThroughService(home, opts) },
      });
      if (!result.ok) throw new Error('Removal incomplete');
      return { removed: true };
    } catch {
      return apiError(
        reply,
        'invalid_input',
        'Could not finish removing the helper. Check its status before trying again.',
      );
    } finally {
      removing = false;
    }
  });
  app.post('/api/v1/ui/setup-follow-up', { bodyLimit: 2048 }, async (request, reply) => {
    const caller = signedInPerson(request, reply, policy);
    if (!caller) return reply;
    const parsed = body.safeParse(request.body);
    if (!parsed.success) return apiError(reply, 'invalid_input');
    const { slug, choice } = parsed.data;
    if (!caller.receptionists.includes(slug) || !caller.scopes.includes('read_sensitive'))
      return apiError(reply, 'forbidden');
    if (removing || busy.has(slug)) return apiError(reply, 'invalid_input', 'A request is already in progress.');
    busy.add(slug);
    try {
      const plan = followUpOf(home, slug);
      if (!plan || plan.booking || !caller.receptionists.includes(plan.host)) return { available: false };
      const interview = await (await services.intakes?.(home, plan.host))?.get(plan.name);
      if (interview?.createdAt !== plan.interviewStarted) return { available: false };
      const result = await services.booking?.setupFollowUp?.(home, slug, choice);
      if (!result) return { available: false };
      if (result.booking) rememberFollowUp(home, slug, { ...plan, booking: result.booking });
      return { available: true, host: plan.host, times: result.times, booked: !!result.booking, link: result.link };
    } catch {
      return apiError(
        reply,
        'invalid_input',
        choice ? 'Check Bookings before trying again. The time may have changed.' : 'Could not check the calendar.',
      );
    } finally {
      busy.delete(slug);
    }
  });
}

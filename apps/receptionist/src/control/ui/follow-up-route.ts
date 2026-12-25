// D110: booking and authorizing the scheduled join are one same-origin browser decision.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { HomePath } from '../../home/resolve.js';
import { followUpOf, rememberFollowUp } from '../../intake/follow-up.js';
import { slugField } from '../../operations/ops/fields.js';
import type { OperationServices } from '../../operations/types.js';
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
  app.post('/api/v1/ui/setup-follow-up', { bodyLimit: 2048 }, async (request, reply) => {
    const caller = signedInPerson(request, reply, policy);
    if (!caller) return reply;
    const parsed = body.safeParse(request.body);
    if (!parsed.success) return apiError(reply, 'invalid_input');
    const { slug, choice } = parsed.data;
    if (!caller.receptionists.includes(slug) || !caller.scopes.includes('read_sensitive'))
      return apiError(reply, 'forbidden');
    if (busy.has(slug)) return apiError(reply, 'invalid_input', 'A request is already in progress.');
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

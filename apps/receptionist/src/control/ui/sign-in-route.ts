import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SignInView } from '../../adapters/channel/meet-browser/sign-in-view.js';
import type { HomePath } from '../../home/resolve.js';
import { callerOf } from '../../http/auth.js';
import { isSameOrigin, type OriginPolicy } from '../guards.js';
import { consumeViewApproval } from './view-approval.js';

const coordinate = z.number().min(0).lt(1);
const requestBody = z.strictObject({
  slug: z.string().min(1).max(128),
  action: z.union([
    z.strictObject({ approval: z.string().regex(/^[a-f0-9]{32}$/) }),
    z.strictObject({
      id: z.string(),
      event: z.union([
        z.literal('frame'),
        z.literal('close'),
        z.strictObject({ key: z.string().max(12) }),
        z.strictObject({ x: coordinate, y: coordinate }),
      ]),
    }),
  ]),
});

export function registerSignInRoute(
  app: FastifyInstance,
  home: HomePath,
  policy: OriginPolicy,
  open: (slug: string) => Promise<SignInView>,
) {
  // Only one hidden Chrome at once. A lost tab or revoked session stops renewing the lease.
  let active:
    | { owner: string; slug: string; id: string; view: Promise<SignInView>; deadline: number; idle: number }
    | undefined;
  let closing = false;
  async function stop() {
    const current = active;
    if (!current) return;
    active = undefined;
    closing = true;
    try {
      await (await current.view).close();
    } catch {
      /* Never log browser errors or page content. */
    } finally {
      closing = false;
    }
  }
  const timer = setInterval(() => {
    if (active && Date.now() >= Math.min(active.deadline, active.idle)) void stop();
  }, 1000).unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await stop();
  });
  app.post('/api/v1/ui/joiner-sign-in', { bodyLimit: 1024 }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const caller = callerOf(request);
    const deny = () => reply.code(403).send({ error: 'forbidden' });
    if (caller?.kind !== 'ui' || !caller.scopes.includes('write') || !isSameOrigin(request, policy)) return deny();
    const parsed = requestBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'bad_request' });
    const { slug, action } = parsed.data;
    if (!caller.receptionists.includes(slug)) return deny();
    const unavailable = () => reply.code(409).send({ error: 'view_unavailable' });
    if ('approval' in action) {
      if (active || closing) return unavailable();
      try {
        if (!consumeViewApproval(home, slug, action.approval)) return deny();
        const id = randomUUID();
        const view = open(slug);
        active = { owner: caller.id, slug, id, view, deadline: Date.now() + 600000, idle: Date.now() + 90000 };
        await view;
        if (active?.id !== id) return unavailable();
        active.idle = Date.now() + 15000;
        return { id };
      } catch {
        await stop();
        return unavailable();
      }
    }
    const current = active;
    if (!current || current.owner !== caller.id || current.slug !== slug || current.id !== action.id) return deny();
    if (Date.now() >= Math.min(current.deadline, current.idle)) {
      await stop();
      return deny();
    }
    current.idle = Date.now() + 15000;
    try {
      const view = await current.view;
      if (action.event === 'close') await stop();
      else if (action.event === 'frame') {
        const frame = await view.frame();
        return current === active ? { frame } : unavailable();
      } else await view.input(action.event);
      return {};
    } catch {
      if (active === current) await stop();
      return unavailable();
    }
  });
}

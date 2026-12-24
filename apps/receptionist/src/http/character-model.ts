// The character model route (PANT-3421): `GET /api/v1/character/model?slug=<receptionist>` or `?id=<character>`
// answers the character's own 3D model file, so the operator UI can draw it moving on Talk, in the live view and
// on the character's page.
//
// Trust rules: it is mounted on the operator listener only, never on the public one, and like every route there it
// is closed behind the bearer token taken from the Authorization header. A caller also needs `read` and the
// receptionist, or every receptionist for a character named by its id. It is not an operation: a model file has no
// place in the API's JSON envelope or in MCP, and the exclusion is written in control/exclusions.ts
// (`character.model`). Only a file the character's own manifest names, still inside the character's folder, is
// read; the bytes are data for the browser to draw, never run.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { type InstalledCharacter, isCharacterId } from '../character/library.js';
import type { HomePath } from '../home/resolve.js';
import { characterRef } from '../operations/ops/character-ref.js';
import { parseSlug } from '../store/slug.js';
import { callerOf } from './auth.js';
import type { OperatorRouteMount } from './operator.js';

export const CHARACTER_MODEL_ROUTE = '/api/v1/character/model';

/** The largest model sent to a browser. */
export const MAX_MODEL_BYTES = 50 * 1024 * 1024;

/** True when the caller may read characters of `slug`, or of every receptionist when it is undefined. */
function mayRead(request: Parameters<typeof callerOf>[0], slug: string | undefined): boolean {
  const caller = callerOf(request);
  if (caller === undefined) return false;
  if (caller.kind === 'operator') return true;
  if (!(caller.scopes as readonly string[]).includes('read')) return false;
  const reach: 'all' | readonly string[] = caller.receptionists;
  return reach === 'all' || (slug !== undefined && reach.includes(slug));
}

/** The character's first model, or undefined when it has none that can be read inside its own folder. */
export function characterModelBytes(character: Pick<InstalledCharacter, 'dir' | 'models'>): Buffer | undefined {
  const model = character.models[0];
  if (model === undefined) return undefined;
  try {
    const real = realpathSync(join(character.dir, model.path));
    const inside = relative(realpathSync(character.dir), real);
    if (inside.startsWith('..') || isAbsolute(inside)) return undefined;
    if (statSync(real).size > MAX_MODEL_BYTES) return undefined;
    return readFileSync(real);
  } catch {
    return undefined;
  }
}

/** The model route for the operator listener; it needs the token like every closed route there. */
export function characterModelMount(deps: { home: HomePath }): OperatorRouteMount {
  return {
    openRoutes: [],
    register(app: FastifyInstance) {
      app.get<{ Querystring: { slug?: unknown; id?: unknown } }>(CHARACTER_MODEL_ROUTE, async (request, reply) => {
        const { slug, id } = request.query;
        const missing = () => reply.code(404).send({ error: 'not_found' });
        if ((slug === undefined) === (id === undefined)) return missing();
        let ref: { slug: string } | { id: string };
        if (slug !== undefined) {
          const parsed = typeof slug === 'string' ? parseSlug(slug) : undefined;
          if (!parsed?.ok) return missing();
          ref = { slug: parsed.slug };
        } else {
          if (typeof id !== 'string' || !isCharacterId(id)) return missing();
          ref = { id };
        }
        if (!mayRead(request, 'slug' in ref ? ref.slug : undefined))
          return reply.code(403).send({ error: 'forbidden' });
        const { character } = characterRef(deps.home, ref);
        const bytes = character === null ? undefined : characterModelBytes(character);
        if (bytes === undefined) return reply.code(404).send({ error: 'no_model' });
        return reply
          .code(200)
          .header('content-type', 'model/gltf-binary')
          .header('cache-control', 'no-store')
          .header('x-content-type-options', 'nosniff')
          .header('content-disposition', 'attachment')
          .send(bytes);
      });
    },
  };
}

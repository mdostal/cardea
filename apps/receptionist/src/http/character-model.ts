// The character model route (PANT-3421): `GET /api/v1/characters/:ref/model` sends a character's 3D model to
// the operator UI's live face, as one self-contained GLB, and to nothing else.
//
// Trust rules: it is mounted on the operator listener only, never on the public one, and like every route
// there it is closed behind the bearer token taken from the Authorization header. `ref` is a library id or a
// receptionist slug, as in the character operations: the slug form needs `read` and that receptionist, the id
// form names no receptionist and needs a token for all of them. `?answering=1` with a slug sends the model of the
// assistant that answers for that receptionist (PANT-3708). The file is read only from inside the
// character's own folder, within the size limit of `docs/character-format.md`, and only when it names no
// file or address outside itself (character/model-file.ts). It is not an operation: a binary model has no
// place in the API's JSON envelope or in MCP, and the exclusion is written in control/exclusions.ts
// (`characters.model`).
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { InstalledCharacter } from '../character/library.js';
import { isCharacterId, readLibraryCharacter } from '../character/library.js';
import { modelForBrowser } from '../character/model-file.js';
import { readInstalledCharacter } from '../character/store.js';
import type { HomePath } from '../home/resolve.js';
import { parseSlug } from '../store/slug.js';
import { callerOf } from './auth.js';
import type { OperatorRouteMount } from './operator.js';

export const CHARACTER_MODEL_ROUTE = '/api/v1/characters/:ref/model';

export interface CharacterModelRouteDeps {
  home: HomePath;
  /**
   * The character of the assistant that answers for a receptionist, or undefined when it answers as itself. Handed
   * in, because the listener may not reach the install's store (R0.7).
   */
  answering(slug: string): Promise<{ character: InstalledCharacter | null } | undefined>;
}

/** True when the caller may read the character of receptionist `slug`, or with `slug` null a library id. */
function mayRead(request: FastifyRequest, slug: string | null): boolean {
  const caller = callerOf(request);
  if (caller === undefined) return false;
  if (caller.kind === 'operator') return true;
  const receptionists: 'all' | readonly string[] = caller.receptionists;
  if (!(caller.scopes as readonly string[]).includes('read')) return false;
  if (receptionists === 'all') return true;
  return slug !== null && receptionists.includes(slug);
}

/** The model bytes from inside the character's folder; undefined when they cannot be read. */
function modelBytes(character: InstalledCharacter): Buffer | undefined {
  const model = character.models[0];
  if (model === undefined) return undefined;
  try {
    const real = realpathSync(join(character.dir, model.path));
    const inside = relative(realpathSync(character.dir), real);
    if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) return undefined;
    return readFileSync(real);
  } catch {
    return undefined;
  }
}

/** The model route for the operator listener; it needs the token like every closed route there. */
export function characterModelMount(deps: CharacterModelRouteDeps): OperatorRouteMount {
  return {
    openRoutes: [],
    register(app: FastifyInstance) {
      app.get<{ Params: { ref: string }; Querystring: { answering?: string } }>(
        CHARACTER_MODEL_ROUTE,
        async (request, reply) => {
          const ref = request.params.ref;
          const byId = isCharacterId(ref);
          const slug = byId ? undefined : parseSlug(ref);
          if (slug !== undefined && !slug.ok) return reply.code(404).send({ error: 'not_found' });
          if (!mayRead(request, slug?.ok ? slug.slug : null)) return reply.code(403).send({ error: 'forbidden' });
          let character: InstalledCharacter | null;
          try {
            const paired = !byId && request.query.answering === '1' ? await deps.answering(ref) : undefined;
            if (paired) character = paired.character;
            else character = byId ? readLibraryCharacter(deps.home, ref) : readInstalledCharacter(deps.home, ref);
          } catch {
            character = null;
          }
          if (character === null || character.models.length === 0) return reply.code(404).send({ error: 'no_model' });
          const bytes = modelBytes(character);
          if (bytes === undefined) return reply.code(404).send({ error: 'no_model' });
          const file = modelForBrowser(bytes);
          if (!file.ok) {
            request.log.warn({ route: CHARACTER_MODEL_ROUTE, reason: file.reason }, 'a character model was refused');
            return reply.code(422).send({ error: 'model_refused', reason: file.reason });
          }
          return reply
            .code(200)
            .header('content-type', 'model/gltf-binary')
            .header('content-length', String(file.glb.length))
            .header('x-content-type-options', 'nosniff')
            .header('cache-control', 'no-store')
            .header('content-disposition', 'inline')
            .send(file.glb);
        },
      );
    },
  };
}

import type { OperatorUiOptions } from '../../../src/control/ui/mount.js';
import { saveAdapterKeys } from '../../../src/settings/adapter-keys.js';
import { saveInstallModel } from '../../../src/settings/install-model.js';
// Shared set-up for the operator UI sign-in tests (ui-auth-session): a home made by `cardea init`,
// a pairing code printed by `cardea ui pair` at a (pretend) terminal, and an operator listener with
// the UI mounted the way the composition root mounts it.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import { cliServices } from '../../../src/cli/services.js';
import { createApiPlugin } from '../../../src/control/api/plugin.js';
import { registerGuards } from '../../../src/control/guards.js';
import { createOperatorUi } from '../../../src/control/ui/mount.js';
import { recordUiAudit } from '../../../src/core/main.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { createTokenReader, secretsPath } from '../../../src/home/token.js';
import { createOperatorServer } from '../../../src/http/operator.js';
import type { Logger } from '../../../src/log/logger.js';
import { operations } from '../../../src/operations/index.js';
import { cardea, cardeaWith } from '../../cli/helpers.js';
import { captureLogger, track } from '../../http/support.js';
import { testHomeRoot } from '../../support/test-home.js';

export const HOST = '127.0.0.1:8752';
export const ORIGIN = `http://${HOST}`;
export const SESSION = '/api/v1/ui/session';

/** The headers a page of the operator UI sends with the pairing exchange. */
export const SAME_ORIGIN = { host: HOST, origin: ORIGIN, 'content-type': 'application/json' } as const;

/** A home with an instance and the receptionists `studio` and `annex`. */
export async function initialised(): Promise<HomePath> {
  const home = join(testHomeRoot(), 'instance') as HomePath;
  const env = { CARDEA_HOME: home };
  const init = await cardea(
    env,
    'init',
    '--yes',
    '--receptionist',
    'studio',
    '--brand',
    'Example Studio',
    '--blurb',
    'Design consulting.',
    '--no-record-audio',
  );
  expect(init.exitCode, init.err).toBe(0);
  const add = await cardea(
    env,
    'receptionist',
    'add',
    'annex',
    '--brand',
    'Example Annex',
    '--blurb',
    'Front desk.',
    '--no-record-audio',
    '--yes',
  );
  expect(add.exitCode, add.err).toBe(0);
  return home;
}

/** Runs `cardea ui pair` at a pretend terminal and returns the printed code and the whole output. */
export async function pair(home: HomePath, ...args: string[]): Promise<{ code: string; out: string }> {
  const run = await cardeaWith({ isTerminal: true }, { CARDEA_HOME: home }, 'ui', 'pair', ...args);
  expect(run.exitCode, run.err).toBe(0);
  const code = /\b([A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4})\b/.exec(run.out)?.[1];
  if (code === undefined) throw new Error('ui pair printed no code');
  return { code, out: run.out };
}

export function operatorTokenOf(home: HomePath): string {
  const token = /^CARDEA_OPERATOR_TOKEN=(.+)$/m.exec(readFileSync(secretsPath(home), 'utf8'))?.[1];
  if (token === undefined) throw new Error('no operator token in secrets.env');
  return token;
}

/** An operator listener with the UI mounted, as core/main.ts mounts it. */
export function uiServer(
  home: HomePath,
  opts: {
    openSignIn?: OperatorUiOptions['openSignIn'];
    services?: ReturnType<typeof cliServices>;
    log?: Logger;
    dist?: string;
    clock?: () => number;
    env?: Record<string, string>;
    fetch?: typeof globalThis.fetch;
    voice?: OperatorUiOptions['voice'];
    dictation?: OperatorUiOptions['dictation'];
    installs?: OperatorUiOptions['installs'];
  } = {},
): FastifyInstance {
  return track(
    createOperatorServer({
      version: '9.9.9-test',
      host: '127.0.0.1',
      port: 0,
      logger: opts.log ?? captureLogger().log,
      api: { readToken: createTokenReader(secretsPath(home)), listReceptionists: async () => [] },
      // The guards the composition root puts in front of every route, so a test sees what a browser would.
      control: Object.assign(
        async (app: FastifyInstance) => {
          registerGuards(app, { bindHost: '127.0.0.1', env: opts.env ?? {}, failedAuthLimit: 100_000 });
          await app.register(createApiPlugin(operations, { home, services: cliServices() }));
        },
        { [Symbol.for('skip-override')]: true },
      ),
      ui: createOperatorUi({
        person: {
          ops: operations,
          services: opts.services ?? cliServices(),
          saveModel: saveInstallModel,
          saveKeys: saveAdapterKeys,
          ...(opts.fetch === undefined ? {} : { fetch: opts.fetch }),
        },
        openSignIn:
          opts.openSignIn ??
          (async () => {
            throw new Error('No test browser');
          }),
        home,
        env: opts.env ?? {},
        bindHost: '127.0.0.1',
        audit: (kind) => recordUiAudit(home, kind),
        ...(opts.dist === undefined ? {} : { dist: opts.dist }),
        ...(opts.clock === undefined ? {} : { clock: opts.clock }),
        ...(opts.voice === undefined ? {} : { voice: opts.voice }),
        ...(opts.dictation === undefined ? {} : { dictation: opts.dictation }),
        ...(opts.installs === undefined ? {} : { installs: opts.installs }),
      }),
    }),
  );
}

/** Posts `body` to the pairing exchange as a page of the operator UI would. */
export function exchange(server: FastifyInstance, body: unknown, headers: Record<string, string> = SAME_ORIGIN) {
  return server.inject({ method: 'POST', url: SESSION, headers, payload: JSON.stringify(body) });
}

/** Signs a browser in and returns its token and session id. */
export async function signIn(server: FastifyInstance, home: HomePath): Promise<{ token: string; id: string }> {
  const { code } = await pair(home);
  const response = await exchange(server, { code, device: 'Test phone' });
  expect(response.statusCode).toBe(200);
  const { token, id } = response.json() as { token: string; id: string };
  return { token, id };
}

/** What a real browser sends when Google sends the person back: a cross-site, top-level page load. */
export const FROM_GOOGLE = {
  'sec-fetch-site': 'cross-site',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-dest': 'document',
};

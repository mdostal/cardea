// s46-gate (PANT-4339, D41): "it did not go out" clears the way for a second message, so a client with a token only
// asks for it. The signed-in person and the one at the terminal looked themselves, and decide.
import { describe, expect, it } from 'vitest';
import { cliServices } from '../../src/cli/services.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import type { Slug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { cardeaWith } from '../cli/helpers.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { initialised, SAME_ORIGIN, signIn, uiServer } from './ui/support.js';

const SETTLE = '/api/v1/operations/outgoing.settle';

async function withInstall<T>(home: HomePath, fn: (store: Awaited<ReturnType<typeof openSystemStore>>) => Promise<T>) {
  const store = await openSystemStore(home);
  try {
    return await fn(store);
  } finally {
    await store.close();
  }
}

/** A send nobody can say the end of. */
const unknown = (home: HomePath, sendId: string) =>
  withInstall(home, async (store) => {
    const row = await store.getReceptionist('studio' as Slug);
    await store.outgoing.adopt({
      sendId,
      receptionistId: row?.id ?? '',
      channelId: 'channel.slack',
      purpose: 'answer',
      messageRef: sendId,
      at: '2026-12-20T10:00:00.000Z',
      people: ['ct_000000000000000000000001'],
    });
  });
const stateOf = (home: HomePath, sendId: string) =>
  withInstall(home, async (store) => (await store.outgoing.get(sendId))?.state);

describe('saying what became of a message', () => {
  it('over the API "it did not" only asks, and "it did" is taken', async () => {
    const home = await initialised();
    await unknown(home, 'snd_a');
    const services = cliServices();
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, {
        home,
        services,
        approvals: createTerminalApprovals({ home, ops: operations, services }),
      }),
    });
    await app.ready();
    const settle = (id: string, left: string) =>
      app.inject({ method: 'POST', url: SETTLE, headers: bearer(TOKEN), payload: { slug: 'studio', id, left } });
    try {
      const asked = await settle('snd_a', 'no');
      expect(asked.statusCode, asked.body).toBe(202);
      expect(asked.json().data.pending_approval.id).toEqual(expect.any(String));
      expect(await stateOf(home, 'snd_a')).toBe('unknown');
      // Nothing to ask about.
      expect((await settle('snd_none', 'no')).statusCode).toBeGreaterThanOrEqual(400);

      const approved = await cardeaWith(
        { isTerminal: true, ask: async (q: string) => /Type "([A-Z0-9]+)" to apply/.exec(q)?.[1] ?? '' },
        { CARDEA_HOME: home },
        'approve',
        asked.json().data.pending_approval.id,
      );
      expect(approved.exitCode, approved.err).toBe(0);
      expect(await stateOf(home, 'snd_a')).toBeUndefined();

      await unknown(home, 'snd_b');
      const took = await settle('snd_b', 'yes');
      expect(took.statusCode, took.body).toBe(200);
      expect(await stateOf(home, 'snd_b')).toBe('sent');
    } finally {
      await app.close();
    }
  });

  it('the signed-in browser and the terminal decide at once', async () => {
    const home = await initialised();
    await unknown(home, 'snd_c');
    const app = uiServer(home);
    const { token } = await signIn(app, home);
    const said = await app.inject({
      method: 'POST',
      url: SETTLE,
      headers: { ...SAME_ORIGIN, authorization: `Bearer ${token}` },
      payload: { slug: 'studio', id: 'snd_c', left: 'no' },
    });
    expect(said.statusCode, said.body).toBe(200);
    expect(await stateOf(home, 'snd_c')).toBeUndefined();

    await unknown(home, 'snd_d');
    const typed = await cardeaWith(
      { isTerminal: true, ask: async (q: string) => /Type "([A-Z0-9]+)" to apply/.exec(q)?.[1] ?? 'yes' },
      { CARDEA_HOME: home },
      ...['outgoing', 'settle', 'studio', 'snd_d', '--left', 'no'],
    );
    expect(typed.exitCode, typed.err).toBe(0);
    expect(await stateOf(home, 'snd_d')).toBeUndefined();
  });
});

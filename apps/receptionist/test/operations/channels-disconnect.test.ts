// C4.23: disconnect finishes, then removes (channels plan 4.2). The channel's two open sessions are
// finished and recorded while its entry, secret and route binding still exist; then all three are gone,
// and the receptionist's other channel keeps running.
import { afterEach, describe, expect, it } from 'vitest';
import { createRouteBindings } from '../../src/public/binding.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { CHAT, channelsHome, OTHER } from '../channels/harness.js';

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

describe('C4.23 channels.disconnect', () => {
  it('disconnect finishes, then removes', async () => {
    /** What was still there when the channel finished its sessions. */
    const finished: { sessions: string[]; entry: boolean; secret: boolean; bindings: number }[] = [];
    let h: Awaited<ReturnType<typeof channelsHome>> | undefined;
    const bindingsOf = async () => {
      const system = await openSystemStore(h!.home);
      try {
        const row = await system.getReceptionist('studio');
        return (await system.listRouteBindings(row!.id)).filter((binding) => binding.adapterId === CHAT);
      } finally {
        await system.close();
      }
    };
    h = await channelsHome([
      {
        id: CHAT,
        opts: {
          sessions: 2,
          async onStop() {
            const home = h!;
            finished.push({
              sessions: [...(home.hosts.get(CHAT)?.begun ?? [])],
              entry: (await home.channelsDoc())?.some((entry) => entry.id === CHAT) === true,
              secret: (await home.secret(CHAT)) !== undefined,
              bindings: (await bindingsOf()).length,
            });
          },
        },
      },
      { id: OTHER },
    ]);
    close = h.close;

    for (const id of [CHAT, OTHER]) {
      expect((await h.run(['channels', 'connect', 'studio', id], h.person)).code).toBe(0);
    }
    await h.connected.sync();
    const system = await openSystemStore(h.home);
    try {
      const row = await system.getReceptionist('studio');
      await createRouteBindings(system).bindRoute({ receptionistId: row!.id } as never, CHAT);
    } finally {
      await system.close();
    }
    expect(await bindingsOf()).toHaveLength(1);
    expect(h.connected.list().find((view) => view.id === CHAT)).toMatchObject({ state: 'running', sessionsToday: 2 });

    // Without a confirmation nothing happens.
    const unconfirmed = await h.api('channels.disconnect', { slug: 'studio', adapter: CHAT });
    expect(unconfirmed.statusCode).toBeGreaterThanOrEqual(400);
    expect(finished).toEqual([]);

    const done = await h.run(['channels', 'disconnect', 'studio', CHAT, '--yes']);
    expect(done.err).toBe('');
    expect(done.code).toBe(0);

    // The two sessions were finished first, while everything was still there.
    expect(finished).toEqual([
      { sessions: [`${CHAT}-session-0`, `${CHAT}-session-1`], entry: true, secret: true, bindings: 1 },
    ]);
    expect(h.probes.get(CHAT)?.aborts).toBe(1);
    // Then the entry, the secret and the binding are gone.
    expect((await h.channelsDoc())?.map((entry) => entry.id)).toEqual([OTHER]);
    expect(await h.secret(CHAT)).toBeUndefined();
    expect(await bindingsOf()).toEqual([]);
    // The other channel keeps running, never stopped.
    expect(h.connected.list()).toMatchObject([{ id: OTHER, state: 'running' }]);
    expect(h.probes.get(OTHER)?.aborts).toBe(0);
    expect(h.probes.get(OTHER)?.runs).toHaveLength(1);
    expect(await h.secret(OTHER)).toBeDefined();
  });
});

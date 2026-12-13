import { describe, expect, it } from 'vitest';
import { createAdapterMechanism, startService } from '../../src/core/main.js';
import { runStartHooks, type StartHook, type StartHookContext, startHooks } from '../../src/core/start-hooks.js';
import { captureLogger } from '../http/support.js';
import { CHANNEL, fakeInstance, LOOPBACK, routedDescriptor, send } from '../public/support.js';
import { onCleanup } from '../store/fixtures.js';
import { homeWith } from '../support/adapter-home.js';

/** A hook that writes what happens to it into `events`. */
function fakeHook(
  name: string,
  events: string[],
  opts: { failStart?: boolean; failStop?: boolean; onStart?: (ctx: StartHookContext) => Promise<void> } = {},
): StartHook {
  return {
    name,
    async start(ctx) {
      await opts.onStart?.(ctx);
      if (opts.failStart) {
        events.push(`${name} start failed`);
        throw new Error(`${name} could not start`);
      }
      events.push(`${name} started`);
    },
    async stop() {
      events.push(`${name} stopped`);
      if (opts.failStop) throw new Error(`${name} could not stop`);
    },
  };
}

const ctx = {
  home: '/nowhere',
  env: {},
  log: captureLogger().log,
  operatorUrl: 'http://127.0.0.1:1',
} as StartHookContext;

describe('S1.77 start hooks', () => {
  it('order, reverse stop, failure naming', async () => {
    // In order, and stopped in reverse.
    let events: string[] = [];
    const stop = await runStartHooks([fakeHook('first', events), fakeHook('second', events)], ctx);
    expect(events).toEqual(['first started', 'second started']);
    await stop();
    expect(events).toEqual(['first started', 'second started', 'second stopped', 'first stopped']);
    // Stopping twice stops nothing twice.
    await stop();
    expect(events).toHaveLength(4);

    // A failing hook stops the ones already started, newest first, is not stopped itself, and is named.
    events = [];
    const failing = runStartHooks(
      [
        fakeHook('first', events),
        fakeHook('second', events),
        fakeHook('third', events, { failStart: true }),
        fakeHook('fourth', events),
      ],
      ctx,
    );
    await expect(failing).rejects.toThrow('Cardea did not start: the start hook "third" failed: third could not start');
    expect(events).toEqual([
      'first started',
      'second started',
      'third start failed',
      'second stopped',
      'first stopped',
    ]);

    // A hook that fails to stop is reported by name and the rest still stop.
    events = [];
    const stopErrors: string[] = [];
    const stopAll = await runStartHooks(
      [fakeHook('first', events), fakeHook('second', events, { failStop: true })],
      ctx,
      (name, error) => stopErrors.push(`${name}: ${(error as Error).message}`),
    );
    await expect(stopAll()).resolves.toBeUndefined();
    expect(events.slice(2)).toEqual(['second stopped', 'first stopped']);
    expect(stopErrors).toEqual(['second: second could not stop']);

    // The list of this build is static and frozen.
    expect(Object.isFrozen(startHooks)).toBe(true);
    expect(startHooks.every((hook) => typeof hook.name === 'string')).toBe(true);
  });

  it('the service starts its hooks after the listeners and stops them before the listeners close', async () => {
    const home = await homeWith('studio');
    const adapter = routedDescriptor('channel.fake', (scopeId) => fakeInstance(scopeId));
    const mechanism = createAdapterMechanism({
      env: {},
      capabilities: [CHANNEL],
      adapters: [adapter],
      choose: () => null,
    });
    const config = { operator: { host: LOOPBACK, port: 0 }, public: { host: LOOPBACK, port: 0 } };
    const events: string[] = [];
    const seen: StartHookContext[] = [];
    const probe = async (given: StartHookContext) => {
      seen.push(given);
      // Both listeners answer by the time a hook starts.
      events.push(`operator ${(await send(`${given.operatorUrl}/health`)).status}`);
      events.push(`public ${(await send(`${given.publicUrl}/_cardea/ping`)).status}`);
    };
    const { log, text } = captureLogger();

    const service = await startService({
      home,
      logger: log,
      env: { EXAMPLE: '1' },
      config,
      mechanism,
      hooks: [fakeHook('first', events, { onStart: probe }), fakeHook('second', events, { failStop: true })],
    });
    onCleanup(() => service.close());
    expect(events).toEqual(['operator 200', 'public 200', 'first started', 'second started']);
    expect(seen[0]).toMatchObject({
      home,
      env: { EXAMPLE: '1' },
      operatorUrl: service.operatorUrl,
      publicUrl: service.publicUrl,
    });
    expect(seen[0]?.bindings).toBeDefined();

    const stillUp: number[] = [];
    const original = service.listeners.operator.close.bind(service.listeners.operator);
    service.listeners.operator.close = (async () => {
      stillUp.push(events.length);
      await original();
    }) as typeof service.listeners.operator.close;
    await service.close();
    expect(events.slice(4)).toEqual(['second stopped', 'first stopped']);
    // The listeners closed only after both hooks had stopped.
    expect(stillUp).toEqual([6]);
    expect(text()).toContain('start hook failed to stop');

    // A hook that fails at start leaves nothing listening and names itself.
    const failedEvents: string[] = [];
    let urls: { operatorUrl: string; publicUrl?: string } | undefined;
    const failed = startService({
      home,
      logger: log,
      config,
      mechanism,
      hooks: [
        fakeHook('first', failedEvents, {
          onStart: async (given) => {
            urls = given;
          },
        }),
        fakeHook('tunnel-fake', failedEvents, { failStart: true }),
      ],
    });
    await expect(failed).rejects.toThrow(/the start hook "tunnel-fake" failed: tunnel-fake could not start/);
    expect(failedEvents).toEqual(['first started', 'tunnel-fake start failed', 'first stopped']);
    await expect(send(`${urls?.operatorUrl}/health`)).rejects.toThrow();
    await expect(send(`${urls?.publicUrl}/_cardea/ping`)).rejects.toThrow();

    // Without the public listener a hook still runs, with no public address and no bindings.
    const offSeen: StartHookContext[] = [];
    const off = await startService({
      home,
      logger: log,
      config: { operator: { host: LOOPBACK, port: 0 } },
      mechanism,
      hooks: [fakeHook('first', [], { onStart: async (given) => void offSeen.push(given) })],
    });
    onCleanup(() => off.close());
    expect(offSeen[0]?.publicUrl).toBeUndefined();
    expect(offSeen[0]?.bindings).toBeUndefined();
    await off.close();
  });
});

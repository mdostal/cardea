// PANT-3652: the phone line stays up by itself. The way in is opened again when it did not open, replaced when it
// stopped answering, and the numbers say what is wrong until it is repaired. Then the same through the running
// service, on the fake carrier.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLineKeeper, type LineKeeperDeps, NO_WAY_IN, WAY_IN_SILENT } from '../../src/phone/line-keeper.js';
import { lines } from '../../src/phone/lines.js';
import { checkReachable } from '../../src/tunnel/check.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { freePorts } from '../support/fake-livekit.js';
import { type FakeInstall, fakeInstall } from '../support/fake-providers.js';
import { fakeProvider } from '../support/fake-tunnel-seams.js';

const FIRST = 'https://first.example.test';
const SECOND = 'https://second.example.test';

/** A keeper over a fake way in; `state` is what the world does next. */
function rig(over: Partial<LineKeeperDeps> = {}, urls = [FIRST, SECOND, 'https://third.example.test']) {
  const tunnel = fakeProvider('cloudflared', urls);
  const state = { opens: true, up: true, ours: true, calls: 0, binds: true, now: 0, address: '' };
  const did: string[] = [];
  const keeper = createLineKeeper({
    async open() {
      did.push('open');
      if (!state.opens) throw new Error('no network');
      return tunnel.provider.start({ host: '127.0.0.1', port: 1 });
    },
    stillOurs: async () => state.ours,
    address: async () => state.address || undefined,
    async store(address) {
      state.address = address;
    },
    async bind(address) {
      did.push(`bind ${address}`);
      return state.binds;
    },
    async tell(problem) {
      did.push(problem === NO_WAY_IN ? 'tell: no way in' : problem === WAY_IN_SILENT ? 'tell: silent' : problem);
    },
    answers: async () => state.up,
    liveCalls: async () => state.calls,
    warn: () => undefined,
    now: () => state.now,
    later: () => () => undefined,
    ...over,
  });
  /** `minutes` checks, one a minute; returns what they did. */
  const pass = async (minutes: number) => {
    did.length = 0;
    for (let i = 0; i < minutes; i += 1) {
      state.now += 60_000;
      await keeper.check();
    }
    return [...did];
  };
  return { keeper, tunnel, state, did, pass };
}

describe('keeping the phone line up', () => {
  it('opens a way in that did not open at the start, with growing pauses, and says so meanwhile', async () => {
    const { keeper, state, did, pass } = rig();
    state.opens = false;
    await keeper.start();
    expect(did).toEqual(['open', 'tell: no way in']);
    // After 1, 2, 4, then every 5 minutes.
    expect((await pass(17)).filter((one) => one === 'open')).toHaveLength(5);
    state.opens = true;
    expect((await pass(5)).filter((one) => !one.startsWith('tell'))).toEqual(['open', `bind ${FIRST}`]);
    expect(await pass(3)).toEqual([]);
  });

  it('says when the address stops answering and takes the words back when it answers again', async () => {
    const { keeper, state, pass } = rig();
    await keeper.start();
    // It answered once, so it is an address that lost the network: it keeps the longer wait.
    expect(await pass(1)).toEqual([]);
    state.up = false;
    expect(await pass(2)).toEqual([]);
    expect(await pass(1)).toEqual(['tell: silent']);
    expect(await pass(3)).toEqual([]);
    state.up = true;
    expect(await pass(2)).toEqual([`bind ${FIRST}`]);
  });

  it('opens a new way in after ten misses of an address that answered before, never during a call', async () => {
    const { keeper, tunnel, state, pass } = rig();
    await keeper.start();
    expect(await pass(1)).toEqual([]);
    state.up = false;
    state.calls = 1;
    expect(await pass(15)).toEqual(['tell: silent']);
    expect(tunnel.handles[0]?.stopped).toBe(0);
    state.calls = 0;
    expect(await pass(1)).toEqual(['open', `bind ${SECOND}`]);
    expect(tunnel.handles[0]?.stopped).toBe(1);
    // The old way in announces nothing any more.
    tunnel.handles[0]?.emit('https://late.example.test');
    // SECOND never answered: the numbers say so at once, and it is replaced after two misses.
    expect(await pass(1)).toEqual(['tell: silent']);
    expect(await pass(1)).toEqual(['open', 'bind https://third.example.test']);
  });

  it('replaces an address that never answered after two minutes, not ten (PANT-3755)', async () => {
    const { keeper, tunnel, state, did, pass } = rig();
    state.up = false;
    await keeper.start();
    expect(did).toEqual(['open', `bind ${FIRST}`]);
    expect(await pass(1)).toEqual([]);
    expect(await pass(1)).toEqual(['open', `bind ${SECOND}`]);
    expect(tunnel.handles[0]?.stopped).toBe(1);
    // The new one answers: from now on it keeps the ten-minute wait.
    state.up = true;
    expect(await pass(1)).toEqual([]);
    state.up = false;
    expect(await pass(9)).toEqual(['tell: silent']);
    expect(tunnel.handles).toHaveLength(2);
  });

  it('never replaces a never-answered address during a call, and falls back to ten minutes after three in a row', async () => {
    const urls = Array.from({ length: 8 }, (_, n) => `https://way-${n}.example.test`);
    const { keeper, tunnel, state, pass } = rig({}, urls);
    state.up = false;
    state.calls = 1;
    await keeper.start();
    expect(await pass(5)).toEqual(['tell: silent']);
    expect(tunnel.handles).toHaveLength(1);
    state.calls = 0;
    // Three fresh replacements, two minutes apart (the first is due at once).
    await pass(5);
    expect(tunnel.handles).toHaveLength(4);
    // Then the machine is likely offline: the ten-minute pace.
    await pass(9);
    expect(tunnel.handles).toHaveLength(4);
    await pass(1);
    expect(tunnel.handles).toHaveLength(5);
  });

  it('replaces an address that never resolves, checked for real (PANT-3755)', async () => {
    // `.invalid` never resolves (RFC 2606), like a quick tunnel's address that never appeared in DNS.
    const { keeper, tunnel, state, pass } = rig(
      { answers: async (address) => (await checkReachable(address, fetch, 2_000)).outcome === 'reachable' },
      ['https://never-in-dns.invalid', 'https://also-never.invalid'],
    );
    await keeper.start();
    expect(state.address).toBe('https://never-in-dns.invalid');
    expect(await pass(2)).toEqual(['open', 'bind https://also-never.invalid']);
    expect(tunnel.handles[0]?.stopped).toBe(1);
  }, 20_000);

  it('gives a number its address again when the phone company did not take it', async () => {
    const { keeper, state, did, pass } = rig();
    state.binds = false;
    await keeper.start();
    expect(did).toEqual(['open', `bind ${FIRST}`]);
    expect(await pass(7)).toEqual([`bind ${FIRST}`, `bind ${FIRST}`, `bind ${FIRST}`]);
    state.binds = true;
    expect(await pass(6)).toEqual([`bind ${FIRST}`]);
  });

  it('leaves an address of the operator alone: it is checked and never replaced', async () => {
    const { keeper, tunnel, state, pass } = rig({ open: undefined } as never);
    state.address = 'https://calls.example.org';
    state.up = false;
    await keeper.start();
    expect(await pass(30)).toEqual(['tell: silent']);
    expect(tunnel.handles).toHaveLength(0);
  });

  it('writes nothing over an address the operator chose while the way in was open', async () => {
    const { keeper, tunnel, state, did } = rig();
    await keeper.start();
    state.ours = false;
    state.address = 'https://calls.example.org';
    did.length = 0;
    tunnel.handles[0]?.emit(SECOND);
    await keeper.check();
    expect(state.address).toBe('https://calls.example.org');
    expect(did).toEqual([]);
  });

  it('stops a way in that is still opening, and does nothing after that', async () => {
    const tunnel = fakeProvider('cloudflared', [FIRST]);
    let letGo: () => void = () => undefined;
    const { keeper, did, pass } = rig({
      open: async (signal) => {
        await new Promise<void>((resolve) => {
          letGo = resolve;
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return tunnel.provider.start({ host: '127.0.0.1', port: 1 });
      },
    });
    const started = keeper.start();
    await vi.waitFor(() => expect(letGo).not.toBeUndefined());
    await new Promise((resolve) => setTimeout(resolve, 5));
    await keeper.stop();
    await started;
    expect(tunnel.handles[0]?.stopped).toBe(1);
    expect(did).toEqual([]);
    expect(await pass(3)).toEqual([]);
  });

  it('one failed step does not end the checks', async () => {
    let first = true;
    const { keeper, state, pass } = rig({
      answers: async () => {
        if (!first) return true;
        first = false;
        throw new Error('broken');
      },
    });
    await keeper.start();
    state.binds = true;
    expect(await pass(2)).toEqual([]);
  });
});

describe('the phone line of a running service', () => {
  let install: FakeInstall | undefined;
  afterEach(async () => {
    await install?.close();
    install = undefined;
  });

  it('the number says calls do not arrive while the address is silent, and is right again after it answers', async () => {
    let up = true;
    let step: () => void = () => undefined;
    install = fakeInstall({
      env: { CARDEA_PORT: String(await freePorts(1)) },
      lineKeeper: {
        answers: async () => up,
        later: (next) => {
          step = next;
          return () => undefined;
        },
      },
    });
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile()])).exitCode).toBe(0);
    expect((await h.run(['start'])).exitCode).toBe(0);
    const updates = () => h.twilio.calls('incoming.update');
    const before = updates().length;
    expect(String(updates().at(-1)?.data.VoiceUrl)).toContain(`${TEST_PUBLIC_URL}/hooks/`);
    const minute = async () => {
      const at = step;
      at();
      // The next check is planned once this one is through.
      await vi.waitFor(() => expect(step).not.toBe(at), 10_000);
    };
    const line = async () => (await lines(h.home))[0];
    expect(await line()).toMatchObject({ bound: 1, problem: null });
    up = false;
    for (let i = 0; i < 3; i += 1) await minute();
    expect(await line()).toMatchObject({ bound: 0, problem: WAY_IN_SILENT });
    up = true;
    await minute();
    expect(await line()).toMatchObject({ bound: 1, problem: null });
    // The company had the address already, so nothing was written there again.
    expect(updates()).toHaveLength(before);
  });
});

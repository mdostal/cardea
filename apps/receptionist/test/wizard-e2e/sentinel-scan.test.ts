// S1.122: after a whole setup, a start and two calls, every file of the home is read (the database
// files with their `-wal` and `-shm` beside them), with everything that was printed or logged and
// every audit row. The model key and the carrier's account id and token are in the secrets file and
// nowhere else. The forward number is in the receptionist's own settings and nowhere else: not in a
// log line, not in an audit row, not in the registry.
//
// The carrier's speech needs no key of its own in this build (the carrier does speech to text and
// text to speech under the account already entered), so there is no speech key to scan for.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { FakeCarrier, TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import {
  CARRIER_SID,
  CARRIER_TOKEN,
  type FakeInstall,
  FORWARD_NUMBER,
  fakeInstall,
  MODEL_KEY,
  SLUG,
  SPEECH_KEY,
} from '../support/fake-providers.js';
import { SECRETS_FILE } from '../support/secrets-file.js';

const cleanups: Array<() => Promise<void> | void> = [];
let install: FakeInstall | undefined;
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await install?.close();
  install = undefined;
});

function filesUnder(root: string, rel = ''): string[] {
  return readdirSync(join(root, rel)).flatMap((name) => {
    const path = join(rel, name);
    return statSync(join(root, path)).isDirectory() ? filesUnder(root, path) : [path];
  });
}

/** The files under `root` whose bytes hold `needle`, relative to it. */
function holding(root: string, needle: string): string[] {
  return filesUnder(root)
    .filter((file) => readFileSync(join(root, file)).includes(needle))
    .map((file) => relative(root, join(root, file)))
    .sort();
}

describe('where the protected values end up (S1.122)', () => {
  it('secrets only in the secrets file', async () => {
    install = fakeInstall();
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile()])).err).toBe('');
    await h.run(['doctor']);
    await h.run(['settings', 'show', SLUG]);
    await h.run(['adapters', 'check', SLUG, 'numbers']);
    expect((await h.run(['start'])).err).toBe('');

    // A forwarded call and a message, so the call store, the message and the logs are all written.
    const voiceUrl = String(h.twilio.calls('incoming.update').at(-1)?.data.VoiceUrl);
    const routeId = voiceUrl.slice(`${TEST_PUBLIC_URL}/hooks/`.length, -'/voice'.length);
    const transport = loopbackTransport(h.started[0]?.publicUrl ?? '');
    cleanups.push(() => transport.close());
    const carrier = new FakeCarrier({ transport, routeId });
    const talk = async (fixture: string, lines: string[]) => {
      h.script(
        (await fixtureDecisions(fixture)).map((decision) =>
          decision.action?.type === 'forward'
            ? { ...decision, action: { ...decision.action, targetId: 'operator' } }
            : decision,
        ),
      );
      const call = await carrier.call();
      const relay = await call.connect();
      for (const line of lines) {
        const before = relay.texts().length;
        relay.say(line);
        await waitFor(() => relay.texts().length > before);
      }
      await waitFor(() => relay.handoff() !== undefined && !relay.isOpen());
      await call.sessionEnded();
      return call;
    };
    const fit = await talk('fit-forward.convo.yaml', [
      'Hello, my name is Riley Sample.',
      'I am calling from Example Publishing.',
      'We have another phase of our current book design project, starting next month.',
    ]);
    expect(fit.dial?.number.text).toBe(FORWARD_NUMBER);
    await fit.operator({ kind: 'accept' });
    await fit.bridgedCallEnds();
    await talk('no-fit-message.convo.yaml', [
      'Hi, this is Jordan Example.',
      'I am with Example Retail, we sell garden furniture.',
      'I wanted to offer a supplier discount.',
    ]);
    await h.run(['messages', 'list', SLUG]);
    await h.run(['calls', 'list', SLUG]);
    await h.run(['status']);

    // While the service still runs, the `-wal` and `-shm` files are there to be read.
    const whileRunning = filesUnder(h.home);
    expect(whileRunning.some((file) => file.endsWith('-wal'))).toBe(true);
    const scan = () => {
      for (const secret of [MODEL_KEY, SPEECH_KEY, CARRIER_TOKEN, CARRIER_SID]) {
        expect(holding(h.home, secret), secret.slice(0, 12)).toEqual([SECRETS_FILE]);
      }
      // The forward number: the receptionist's own database (and its journal), nothing else.
      const withNumber = holding(h.home, FORWARD_NUMBER);
      expect(withNumber.length).toBeGreaterThan(0);
      for (const file of withNumber) expect(file).toMatch(new RegExp(`^receptionists/${SLUG}/[^/]+\\.db(-wal)?$`));
    };
    scan();

    // The audit rows of the receptionist and of the install hold none of them.
    const system = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, system);
    try {
      const store = await stores.get(SLUG as Slug);
      const audit = JSON.stringify([
        await store.all('select * from audit_log'),
        await system.listSystemAudit(),
        await system.installSettings(),
      ]);
      expect(audit.length).toBeGreaterThan(100);
      for (const value of [
        MODEL_KEY,
        SPEECH_KEY,
        CARRIER_TOKEN,
        CARRIER_SID,
        FORWARD_NUMBER,
        FORWARD_NUMBER.slice(1),
      ]) {
        expect(audit).not.toContain(value);
      }
      // The number is where it belongs: the stored screening rules.
      const settings = await store.get<{ document: string }>('select document from settings where singleton = 1');
      expect(settings?.document).toContain(FORWARD_NUMBER);
    } finally {
      await stores.closeAll();
      await system.close();
    }

    // Standard output, standard error and the log.
    const printed = h.printed();
    expect(printed.length).toBeGreaterThan(200);
    for (const value of [MODEL_KEY, SPEECH_KEY, CARRIER_TOKEN, CARRIER_SID, FORWARD_NUMBER, FORWARD_NUMBER.slice(1)]) {
      expect(printed).not.toContain(value);
    }

    // And again once the service has stopped and the journals are folded back in.
    await h.close();
    scan();
  });
});

// The meetings operations over a real install (J3-04 tests): `cardea init`, a joiner added by a person
// at the terminal, and, where a test asks for it, the running service with its operator API. What a
// joiner would do at a platform is scripted (test/support/scripted-joiner.ts); nothing reaches a
// network. Placeholder names, example domains, invented links and fictional numbers only.
import type { AdapterDescriptor } from '@cardea/conversation';
import { Secret } from '@cardea/conversation';
import { z } from 'zod';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { readOperatorToken } from '../../src/home/token.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { buildJoinerKinds, type JoinerKinds } from '../../src/meetings/joiners.js';
import { createMeetingStore, type MeetingOccurrence, type MeetingStore } from '../../src/meetings/store.js';
import { operations } from '../../src/operations/index.js';
import type { WayKind } from '../../src/settings/schema.js';
import { readSettings, writeSettings } from '../../src/settings/service.js';
import { openReceptionistFile, type ReceptionistStore } from '../../src/store/receptionist-store.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { hold, occurrence } from '../meetings/store-rig.js';
import { slug as toSlug } from '../store/fixtures.js';
import { type CliRun, type FakeInstallOptions, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';
import { freePort } from '../support/free-port.js';
import { type ScriptedJoiner, scriptedJoiner } from '../support/scripted-joiner.js';

export const LINK_JOINER = 'channel.test-meet';
export const SPARE_JOINER = 'channel.test-spare';
export const DIAL_JOINER = 'channel.test-phone';
export const OTHER_SLUG = 'second-desk';
export const TYPED_KEY = 'test-joiner-key-0000';
export const MARKER = 'MARKER-LINK-7f3a';
export const LINK = `https://example.zoom.us/j/00000000000?pwd=${MARKER}`;
export const NUMBER = '+14155550100';
export const DIGITS = '4815162342#';

const KINDS: Readonly<Record<string, ReturnType<JoinerKinds>>> = {
  [LINK_JOINER]: 'browser',
  [SPARE_JOINER]: 'hosted',
  [DIAL_JOINER]: 'dial_in',
};

/** A channel adapter whose instance is `joiner`: one setting, one secret, one wizard step. */
function joinerAdapter(id: `channel.${string}`, joiner: ScriptedJoiner): AdapterDescriptor<string> {
  const dials = id === DIAL_JOINER;
  joiner.canJoin = (target) => (dials ? target.dialIn : target.link) !== undefined;
  return {
    descriptorVersion: 1,
    id,
    capability: 'channel',
    title: `Test joiner ${id}`,
    summary: 'Joins invented meetings.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: z.strictObject({ region: z.string().optional(), numberE164: z.string().optional() }),
    secrets: dials ? [] : [{ name: 'JOINER_KEY', purpose: 'Signs in to the test service.', required: true }],
    wizardSteps: [
      {
        id: `${id}-step`,
        title: 'Test service',
        fields: dials ? [] : [{ name: 'JOINER_KEY', label: 'Service key', kind: 'secret', required: true }],
      },
    ],
    doctor: async () => [{ level: 'ok', message: `${id} is ready` }],
    // One scripted joiner stands for every instance, so disposing of one ends no other's meeting.
    create: async () =>
      Object.assign(joiner, {
        traits: { kind: 'live', features: ['can_join_meeting'] },
        dispose: async () => {},
      }),
  } as AdapterDescriptor<string>;
}

/** The person at the terminal: confirms what is asked and types the invented key. */
export const person = {
  isTerminal: true,
  confirm: true,
  ask: async (question: string) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? 'yes',
  askSecret: async () => Secret.of(TYPED_KEY),
};

export interface ApiAnswer {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: each test reads the fields of the operation it called.
  body: any;
}

export interface MeetingsHomeOptions extends FakeInstallOptions {
  /** The way in by link can record the audio of a meeting. */
  linkRecords?: boolean;
  /** The way in by link hands over the sound of the meeting (PANT-4250). */
  linkSound?: boolean;
  /** The joiners of this build are ways in too, beside the test ones. */
  realJoiners?: boolean;
  /** Its services keep the orders a new receptionist gets; else it is one from before there were any (PANT-4311). */
  newOrders?: boolean;
  /** Ways of more adapters of a test. */
  kinds?: Readonly<Record<string, WayKind>>;
}

export async function meetingsHome({
  linkRecords = false,
  linkSound = false,
  realJoiners = false,
  newOrders = false,
  kinds = {},
  ...opts
}: MeetingsHomeOptions = {}) {
  const link = scriptedJoiner({ id: LINK_JOINER, records: linkRecords, sound: linkSound });
  const spare = scriptedJoiner({ id: SPARE_JOINER });
  const dial = scriptedJoiner({ id: DIAL_JOINER, media: 'runtime' });
  const install = fakeInstall({
    publicListener: false,
    ...opts,
    // A Plivo line turns the public listener on: never on the default port, which a real Cardea may hold.
    env: { CARDEA_PUBLIC_DEFAULT_PORT: String(await freePort()), ...opts.env },
    adapters: [
      joinerAdapter(LINK_JOINER, link),
      joinerAdapter(SPARE_JOINER, spare),
      joinerAdapter(DIAL_JOINER, dial),
      ...(opts.adapters ?? []),
    ],
    joinerKinds: (id) => kinds[id] ?? KINDS[id] ?? (realJoiners ? buildJoinerKinds(id) : undefined),
  });
  const { home, services } = install;
  const approvals = createTerminalApprovals({ home, ops: operations, services });
  const logs = captureLogger();
  const app = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: logs.log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    control: createApiPlugin(operations, { home, services, approvals }),
  });
  await app.ready();
  const mcp = createMcpServer(operations, { home, services, approvals }, { scope: 'full' });

  const must = async (argv: string[], as: Parameters<typeof install.run>[1] = {}): Promise<CliRun> => {
    const run = await install.run(argv, as);
    if (run.err !== '' || run.exitCode !== 0) throw new Error(`${argv.join(' ')}: ${run.err}`);
    return run;
  };
  await must(['init', '--answers', install.answersFile(NO_PHONE)]);
  const second = ['--yes', '--brand', 'Second Desk', '--blurb', 'Second.', '--no-record-audio'];
  await must(['receptionist', 'add', OTHER_SLUG, ...second]);

  const withStore = async <T>(
    run: (meetings: MeetingStore, store: ReceptionistStore) => Promise<T>,
    name = SLUG,
  ): Promise<T> => {
    const file = await openReceptionistFile(home, toSlug(name));
    try {
      return await run(createMeetingStore(file.store), file.store);
    } finally {
      await file.close();
    }
  };

  for (const name of newOrders ? [] : [SLUG, OTHER_SLUG]) {
    await withStore(async (_meetings, store) => {
      const { document } = await readSettings(store);
      const { orders: _new, ...meetings } = document.meetings ?? {};
      await writeSettings(store, { ...document, meetings });
    }, name);
  }

  return {
    ...install,
    must,
    approvals,
    mcp,
    /** What the operator API wrote to its log. */
    logText: logs.text,
    link,
    spare,
    dial,
    withStore,
    addJoiner: (adapter = LINK_JOINER, name = SLUG) => must(['meetings', 'joiners', 'add', name, adapter], person),
    /** Gives `studio` a phone channel, with a number of its own in the United States, that may call meetings. */
    async addPhone({ adapter = DIAL_JOINER, allowed = true } = {}) {
      const settings = { numberE164: '+14155550199' };
      const made = await services.setAdapter(
        home,
        { slug: toSlug(SLUG), capability: 'channel', adapter, settings },
        { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
      );
      if (!made.ok) throw new Error(made.reason);
      if (allowed) await must(['settings', 'set', SLUG, 'meetings.dial_in.allowed', 'true'], person);
    },
    /** Stores a held invitation that starts in half an hour from now, and returns its id. */
    async hold(change: Partial<MeetingOccurrence> = {}, name = SLUG): Promise<string> {
      const soon = Date.now() + 30 * 60_000;
      const given = occurrence({
        originalStart: new Date(soon).toISOString(),
        startsAt: new Date(soon).toISOString(),
        endsAt: new Date(soon + 30 * 60_000).toISOString(),
        ...change,
      });
      return (await withStore((meetings) => meetings.put(given, hold), name)).id;
    },
    states: (name = SLUG) =>
      withStore(async (meetings) => (await meetings.list(50)).map(({ state, reason }) => [state, reason]), name),
    audit: (name = SLUG) =>
      withStore(
        (_meetings, store) =>
          store.all<Record<string, unknown>>(
            "select subject_id, reason, surface, via, actor from audit_log where kind = 'meeting_action' order by rowid",
          ),
        name,
      ),
    /** The operator API over this home, with no service running. */
    async api(name: string, payload: Record<string, unknown>): Promise<ApiAnswer> {
      const url = `/api/v1/operations/${name}`;
      const response = await app.inject({ method: 'POST', url, headers: bearer(TOKEN), payload });
      return { status: response.statusCode, body: response.json() };
    },
    /** Starts the service as `cardea start` does; returns its operator API. */
    async start() {
      await must(['start']);
      const url = install.started.at(-1)?.operatorUrl;
      const headers = {
        authorization: `Bearer ${readOperatorToken(home).reveal()}`,
        'content-type': 'application/json',
      };
      const call = async (name: string, input: Record<string, unknown>): Promise<ApiAnswer> => {
        const request = { method: 'POST', headers, body: JSON.stringify(input) };
        const response = await fetch(`${url}/api/v1/operations/${name}`, request);
        return { status: response.status, body: await response.json() };
      };
      return {
        call,
        /** The same, sending the confirmation the first answer asks for. */
        async confirmed(name: string, input: Record<string, unknown>): Promise<ApiAnswer> {
          const asked = await call(name, input);
          if (asked.body.error?.code !== 'confirm_required') return asked;
          const confirm = String(asked.body.error.message).replace(/^Confirmation required: /, '');
          return call(name, { ...input, confirm });
        },
      };
    },
    async close() {
      await mcp.close();
      await app.close();
      await install.close();
    },
  };
}
export type MeetingsHome = Awaited<ReturnType<typeof meetingsHome>>;

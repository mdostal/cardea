// The way into Cardea for an AI agent (PANT-3396), and for anyone who asks "where am I?":
//
//   setup.overview  what this install holds, the one next step, and what waits for a person, each with
//                   the exact command or link (read). It never approves anything and never shows a key,
//                   a token or a sign-in code: where one is needed it names the command a person runs.
//   setup.prepare   creates the instance home, the registry and the operator token where missing, and no
//                   receptionist (write). The token stays in the home: the answer only names what was
//                   created. Not on the API, whose listener only runs on a prepared home.
//
// `cardea mcp` on a home that is not prepared offers these two and the wizard's own two reads, and every
// other tool once the home is prepared (control/mcp/server.ts).
import type { Registry } from '@cardea/conversation';
import { z } from 'zod';
import { withApprovalsStore } from '../../control/approvals/store.js';
import { untrusted } from '../../control/untrusted.js';
import { isInitialised, prepareInstance } from '../../core/init.js';
import { cardeaCommand } from '../../core/launcher.js';
import { type HomePath, resolveHome } from '../../home/resolve.js';
import { runningService } from '../../home/run-file.js';
import type { Slug } from '../../store/slug.js';
import { OperationError } from '../registry.js';
import { mayReach, type Operation, type OperationContext } from '../types.js';
import { receptionistStateField } from './fields.js';

/** What `cardea mcp` offers before the home is prepared; every other tool needs a prepared home. */
export const BEFORE_PREPARED: ReadonlySet<string> = new Set([
  'setup.overview',
  'setup.prepare',
  'wizard.next',
  'wizard.stack',
]);

const shellWord = (text: string): string =>
  /^[\w./:@%+=-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;

/** A command a person pastes at a terminal, which reaches this home and not another install's. */
export function personCommand(home: HomePath, words: string, env: NodeJS.ProcessEnv = process.env): string {
  let usual: string | undefined;
  try {
    usual = resolveHome({ env: { ...env, CARDEA_HOME: undefined } });
  } catch {
    // No usual home here (a test run, or one that is not safe): the command names this one.
  }
  return `${usual === home ? '' : `CARDEA_HOME=${shellWord(home)} `}${cardeaCommand()} ${words}`;
}

const waitingOutput = z.strictObject({
  /** `approval`: a change asked for over the API or MCP; `protected_value`: a key only a person types. */
  kind: z.enum(['approval', 'protected_value', 'choose_model']),
  receptionist: z.string().nullable(),
  /** What waits, in Cardea's own words. */
  what: z.string(),
  /** What the person runs at a terminal on this machine. */
  command: z.string(),
  approval_id: z.string().optional(),
  expires_at: z.string().optional(),
});
type Waiting = z.infer<typeof waitingOutput>;

const nextOutput = z.strictObject({
  step: z.enum(['prepare', 'create_receptionist', 'wait_for_person', 'test_talk']),
  /** What to do, in one or two sentences. */
  say: z.string(),
  /** The operation that does it; null when only a person can. */
  tool: z.string().nullable(),
  /** The arguments to start it with. */
  arguments: z.record(z.string(), z.unknown()).nullable(),
});

const overviewInput = z.strictObject({});
const overviewOutput = z.strictObject({
  home: z.string(),
  prepared: z.boolean(),
  receptionists: z.array(
    z.strictObject({
      slug: z.string(),
      brand: untrusted(z.string(), { source: 'operator' }),
      state: receptionistStateField,
      reason: z.string().optional(),
      /** The adapter it thinks with; null when none is chosen. */
      model: z.string().nullable(),
      /** True when `try.start` can hold a test talk with it now. */
      test_talk_ready: z.boolean(),
      /** True when it is allowed to answer callers; false until a person approves that. */
      answers_callers: z.boolean(),
    }),
  ),
  service: z.strictObject({
    running: z.boolean(),
    /** The command that starts it, when it is not running. */
    command: z.string().optional(),
  }),
  /** The browser app: where it is while the service runs, and the command that prints a sign-in code to a person. */
  browser: z.strictObject({ link: z.string().nullable(), command: z.string() }),
  /** Only a person can do these, at a terminal. An AI client passes the command on and never runs it. */
  waiting_for_person: z.array(waitingOutput),
  next: nextOutput,
});
type Overview = z.infer<typeof overviewOutput>;
/** One receptionist of the overview (named, so no path-like string literal appears in this file). */
type OverviewReceptionist = Overview extends { receptionists: (infer R)[] } ? R : never;

/** The protected values a receptionist's chosen adapters need and do not have. Names, never values. */
async function missingValues(
  ctx: OperationContext,
  registry: Registry,
  slug: Slug,
  adapters: readonly { capability: string; adapter: string | null }[],
): Promise<{ capability: string; title: string; names: string[] }[]> {
  const missing: { capability: string; title: string; names: string[] }[] = [];
  for (const { capability, adapter: id } of adapters) {
    const adapter = registry.byCapability(capability).find((one) => one.id === id);
    if (adapter === undefined) continue;
    const names: string[] = [];
    for (const { name, required } of adapter.secrets) {
      if (!required) continue;
      if (!(await ctx.services.wizard?.secretPresent(ctx.home, { slug, adapterId: adapter.id, name })))
        names.push(name);
    }
    if (names.length > 0) missing.push({ capability, title: adapter.title, names });
  }
  return missing;
}

function nextStep(overview: Omit<Overview, 'next'>): Overview['next'] {
  const [first] = overview.receptionists;
  if (first === undefined) {
    const asked = overview.waiting_for_person.find((one) => one.kind === 'approval');
    if (asked !== undefined) {
      return {
        step: 'wait_for_person',
        say: `There is no receptionist yet, and a change waits for a person. Ask them to run: ${asked.command}`,
        tool: null,
        arguments: null,
      };
    }
    return {
      step: 'create_receptionist',
      say: 'There is no receptionist yet. Ask the person what it is for, answer the wizard step by step with wizard.next until its `next` is null, then send the same answers to receptionist.add.',
      tool: 'wizard.next',
      arguments: { answers: {} },
    };
  }
  const ready = overview.receptionists.find((one) => one.test_talk_ready);
  if (ready !== undefined) {
    return {
      step: 'test_talk',
      say: `Hold a test talk with ${ready.slug}: try.start, then try.say with what a caller would say, then try.end. Nothing is stored and nobody is called.`,
      tool: 'try.start',
      arguments: { slug: ready.slug },
    };
  }
  const blocking =
    overview.waiting_for_person.find((one) => one.receptionist === first.slug && one.kind !== 'approval') ??
    overview.waiting_for_person[0];
  if (blocking !== undefined) {
    return {
      step: 'wait_for_person',
      say: `${blocking.what} Ask the person to run: ${blocking.command}`,
      tool: null,
      arguments: null,
    };
  }
  return {
    step: 'wait_for_person',
    say: `${first.slug} is not ready for a conversation. Read doctor.run for what is wrong and how to fix it.`,
    tool: 'doctor.run',
    arguments: {},
  };
}

/** What this install holds, what waits for a person, and the next step. Reads only. */
export const setupOverviewOperation: Operation<typeof overviewInput, typeof overviewOutput> = {
  name: 'setup.overview',
  description:
    'Start here: say what this Cardea install holds, the next step of the setup with the tool for it, and what waits for a person with the exact command. Reads only; it never approves anything and never shows a key or a sign-in code.',
  input: overviewInput,
  output: overviewOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const { home } = ctx;
    const command = (words: string) => personCommand(home, words);
    if (!isInitialised(home)) {
      return {
        home,
        prepared: false,
        receptionists: [],
        service: { running: false },
        browser: { link: null, command: command('setup browser') },
        waiting_for_person: [],
        next: {
          step: 'prepare',
          say: 'This home holds no Cardea instance yet. setup.prepare creates it, with no receptionist. It needs write access: an MCP client gets that from `cardea mcp --scope write`.',
          tool: 'setup.prepare',
          arguments: {},
        },
      };
    }

    const waiting: Waiting[] = [];
    const pending = await withApprovalsStore(home, (store) => store.listPending());
    for (const one of pending) {
      if (one.receptionistSlug !== null && !mayReach(ctx, one.receptionistSlug)) continue;
      waiting.push({
        kind: 'approval',
        receptionist: one.receptionistSlug,
        what: one.summary,
        command: command(`approve ${one.id}`),
        approval_id: one.id,
        expires_at: new Date(one.expiresAt).toISOString(),
      });
    }

    const registry = ctx.services.wizard?.registry;
    const receptionists: OverviewReceptionist[] = [];
    for (const row of await ctx.services.receptionistStatus(home)) {
      if (!mayReach(ctx, row.slug)) continue;
      const shown = await ctx.services.showSettings(home, row.slug as Slug).catch(() => undefined);
      const adapters = shown?.ok === true ? shown.adapters : [];
      const model = adapters.find((one) => one.capability === 'llm')?.adapter ?? null;
      const missing = registry === undefined ? [] : await missingValues(ctx, registry, row.slug as Slug, adapters);
      for (const { capability, title, names } of missing) {
        waiting.push({
          kind: 'protected_value',
          receptionist: row.slug,
          what: `${row.slug} needs a key for ${title} (${names.join(', ')}). Only a person types it, at a terminal.`,
          command: command(`settings wizard ${row.slug} ${capability}`),
        });
      }
      if (shown?.ok === true && model === null) {
        waiting.push({
          kind: 'choose_model',
          receptionist: row.slug,
          what: `${row.slug} has no model to think with, so it cannot talk yet.`,
          command: command(`settings wizard ${row.slug} llm`),
        });
      }
      receptionists.push({
        slug: row.slug,
        brand: row.brand,
        state: row.state,
        ...(row.reason === undefined ? {} : { reason: row.reason }),
        model,
        test_talk_ready: row.state === 'ready' && model !== null && !missing.some((one) => one.capability === 'llm'),
        answers_callers:
          shown?.ok === true &&
          shown.settings.some((one) => one.setting === 'response_rules.may_respond' && one.value === true),
      });
    }

    const service = runningService(home);
    const overview = {
      home,
      prepared: true,
      receptionists,
      service: service === undefined ? { running: false, command: command('start') } : { running: true },
      browser:
        service === undefined
          ? { link: null, command: command('setup browser') }
          : { link: `${service.operatorUrl}/ui/`, command: command('ui pair') },
      waiting_for_person: waiting,
    };
    return { ...overview, next: nextStep(overview) };
  },
};

const prepareInput = z.strictObject({});
const prepareItem = z.enum(['home', 'registry', 'operator token']);
const prepareOutput = z.strictObject({
  home: z.string(),
  created: z.array(prepareItem),
  existed: z.array(prepareItem),
  next: z.string(),
});

/** Prepares an empty home. A home that is already prepared is left exactly as it is. */
export const setupPrepareOperation: Operation<typeof prepareInput, typeof prepareOutput> = {
  name: 'setup.prepare',
  description:
    'Prepare an empty Cardea home: create the home directory, the registry and the operator token where missing, and no receptionist. What exists is left unchanged, and the token is never shown.',
  input: prepareInput,
  output: prepareOutput,
  surfaces: { cli: true, api: false, mcp: true },
  scopes: ['write'],
  mutates: true,
  async handler(ctx) {
    const result = await prepareInstance(ctx.home);
    if (!result.ok) throw new OperationError(result.reason);
    // No receptionist is ever made here, so the list holds only the three items.
    const named = (items: readonly string[]) => items.map((item) => prepareItem.parse(item));
    return {
      home: ctx.home,
      created: named(result.created),
      existed: named(result.existed),
      next: 'Every other tool works now. If your client still shows only a few, have it read the tool list again, or connect again. Call setup.overview for the next step.',
    };
  },
};

export const SETUP_GUIDE_OPERATIONS = [setupOverviewOperation, setupPrepareOperation] as const;

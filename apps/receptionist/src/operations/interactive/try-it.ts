// `cardea try <slug>` (PANT-3007): a short conversation with a receptionist in the terminal, to get the feel of
// how it sounds, and the step the setup wizard offers once a receptionist is set up. It is an interactive session,
// not a request/response operation, so it is listed in operations/exclusions.ts; the `try.*` operations are its
// API and MCP form, held by the operator service.
//
// The receptionist runs on its stored rules, model and knowledge with no memory: the caller is a throwaway label,
// nothing of a real caller is read or written, and nothing of the conversation is stored. A line about how it
// sounds ("fewer fillers", "more casual", "shorter answers") changes it for the rest of the try; when the operator
// finishes, they are asked whether to keep it. Keeping it is `settings.set` on the protected persona keys, run here
// with the person's confirmation at this terminal (D41); nothing else can change from this conversation.
import type { LlmAdapter } from '@cardea/conversation';
import type { ConsoleTimers } from '../../channels/console/session.js';
import { type HomePath, resolveHome } from '../../home/resolve.js';
import { parseSlug, type Slug } from '../../store/slug.js';
import {
  startTryConversation,
  type TrialReceptionist,
  type TriedPersona,
  type TryTurn,
} from '../../tryit/conversation.js';
import type { TuningChange } from '../../tryit/tuning.js';
import { REACH_BROWSER_VOICE_KEY } from '../../wizard/steps/reach.js';
import { SUGGESTED_FIRST_LINE } from '../../wizard/steps/sound.js';
import type { CliRuntime, CommandSpec } from '../commander.js';
import { createOperationContext } from '../context.js';
import { stdinLines } from './talk.js';
import { runTalkVoice } from './talk-voice.js';

export interface TryItIo {
  /** Opens the receptionist for trying; absent where no instance home is wired. */
  openTrial?(
    home: HomePath,
    input: { slug: Slug; llm?: LlmAdapter; persona(): TriedPersona; write(line: string): void },
  ): Promise<TrialReceptionist>;
  /** The operator's lines; the iterator finishing, or an empty line, finishes the try. */
  lines: AsyncIterable<string>;
  write(line: string): void;
  /** Asks the person at this terminal whether to keep what was tried; true keeps it. */
  confirm(question: string): Promise<boolean>;
  /** Keeps one change: `settings.set` with the person's confirmation at this terminal. */
  keep(slug: Slug, change: TuningChange): Promise<void>;
  timers?: ConsoleTimers;
  /** The model in place of the stored one (a replayed fixture). */
  llm?: LlmAdapter;
}

const realTimers: ConsoleTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

const said = (line: string): string => `receptionist: ${line}`;

/** How a turn reads in the terminal. */
function linesOf(turn: TryTurn): string[] {
  if (turn.kind === 'refused') return [`(not changed) ${turn.reason}`];
  if (turn.kind === 'tuned') {
    return [
      ...turn.words.map((words) => `(for this try) ${words}`),
      ...(turn.changes.length === 0 ? [] : ['(starting again with it)']),
      ...(turn.openingLine === undefined ? [] : [said(turn.openingLine)]),
    ];
  }
  return [
    ...turn.replies.map(said),
    ...(turn.ended === undefined ? [] : ['(the conversation ended; type again to start a new one)']),
  ];
}

const changeText = (change: TuningChange): string => `${change.key} ${change.value}`;

/** What `runTryIt` did: what was tried and differs from the settings, and whether the person kept it. */
export interface TryItResult {
  tried: TuningChange[];
  kept: boolean;
}

/** Runs one try-it conversation in the terminal, then asks whether to keep what was tried. */
export async function runTryIt(opts: { slug: Slug; home: HomePath }, io: TryItIo): Promise<TryItResult> {
  if (io.openTrial === undefined) {
    throw new Error('cardea try needs an instance home with this receptionist; run cardea init first.');
  }
  const open = io.openTrial;
  const conversation = await startTryConversation({
    slug: opts.slug,
    timers: io.timers ?? realTimers,
    open: (persona) =>
      open(opts.home, {
        slug: opts.slug,
        persona,
        write: io.write,
        ...(io.llm === undefined ? {} : { llm: io.llm }),
      }),
  });
  let tried: TuningChange[];
  try {
    io.write(
      `Try ${opts.slug}: you are the caller. Nothing is remembered or stored. Try "${SUGGESTED_FIRST_LINE}" first.`,
    );
    io.write(
      'Say "fewer fillers", "more casual" or "shorter answers" to change how it sounds; an empty line finishes.',
    );
    if (conversation.openingLine !== undefined) io.write(said(conversation.openingLine));
    for await (const line of io.lines) {
      if (line.trim() === '') break;
      for (const out of linesOf(await conversation.say(line))) io.write(out);
    }
    tried = await conversation.pending();
  } finally {
    await conversation.end();
  }
  if (tried.length === 0) {
    io.write(`Finished. Nothing changed; try it again any time with cardea try ${opts.slug}.`);
    return { tried, kept: false };
  }
  const kept = await io.confirm(`Keep this in ${opts.slug}'s settings: ${tried.map(changeText).join(', ')}?`);
  if (!kept) {
    io.write('Nothing changed. To keep it later, run:');
    for (const change of tried) io.write(`  cardea settings set ${opts.slug} ${changeText(change)}`);
    return { tried, kept };
  }
  for (const change of tried) await io.keep(opts.slug, change);
  io.write(`Kept. Change it any time with cardea settings set ${opts.slug}.`);
  return { tried, kept };
}

/** What the terminal parts of a try need of the CLI. */
export type TryTerminal = Pick<
  CliRuntime,
  'registry' | 'services' | 'confirm' | 'ask' | 'isTerminal' | 'openTry' | 'openTryVoice' | 'stdout'
>;

/**
 * Keeps one tried change: `settings.set` through the registry, confirmed by the person at this terminal, so the
 * audit names the prompt. Nothing else is set from a try.
 */
export function keepAtTerminal(runtime: TryTerminal, home: HomePath): TryItIo['keep'] {
  return async (slug, change) => {
    const ctx = createOperationContext({
      home,
      via: 'cli',
      actor: 'operator',
      confirmedVia: 'prompt',
      services: runtime.services,
    });
    await runtime.registry.invoke(
      ctx,
      'settings.set',
      { slug, key: change.key, value: change.value },
      { confirmed: true },
    );
  };
}

/** Asks the person at this terminal; off a terminal nothing is kept. */
export function confirmAtTerminal(runtime: TryTerminal): TryItIo['confirm'] {
  return async (question) => {
    if (runtime.confirm !== undefined) return runtime.confirm(question);
    if (runtime.isTerminal !== true || runtime.ask === undefined) return false;
    return (await runtime.ask(`${question} Type yes to keep it.`)).trim().toLowerCase() === 'yes';
  };
}

/** The answer to the wizard's last question that starts a typed try, and the one that starts a spoken one. */
export const TRY_TYPED = 't';
export const TRY_SPOKEN = 'v';

/**
 * After a receptionist was set up at the terminal, offers to try it (PANT-3007): typed, or spoken on the local
 * voice page when browser voice was set up. Skippable with Enter; a script, `--yes` or a run off a terminal is
 * never asked.
 */
export async function offerTryAfterSetup(
  runtime: TryTerminal,
  input: {
    home: HomePath;
    slug: Slug;
    voice: boolean;
    lines(): AsyncIterable<string>;
    spoken?(): Promise<void>;
  },
): Promise<void> {
  if (runtime.isTerminal !== true || runtime.ask === undefined || runtime.openTry === undefined) return;
  const spoken = input.voice && input.spoken !== undefined;
  const choice = (
    await runtime.ask(
      spoken
        ? `Try ${input.slug} now? Type ${TRY_TYPED} to chat with it, ${TRY_SPOKEN} to talk by voice, or press Enter to finish.`
        : `Try ${input.slug} now? Type ${TRY_TYPED} to chat with it, or press Enter to finish.`,
    )
  )
    .trim()
    .toLowerCase();
  const write = (line: string) => runtime.stdout(`${line}\n`);
  if (choice === TRY_SPOKEN && spoken) {
    await input.spoken?.();
    return;
  }
  if (choice !== TRY_TYPED) {
    write(`Skipped. Try it any time with cardea try ${input.slug}.`);
    return;
  }
  await runTryIt(
    { slug: input.slug, home: input.home },
    {
      openTrial: runtime.openTry,
      lines: input.lines(),
      write,
      confirm: confirmAtTerminal(runtime),
      keep: keepAtTerminal(runtime, input.home),
    },
  );
}

/**
 * A spoken try on the local voice page (PANT-3007): the receptionist with no memory, nothing stored, until Ctrl-C.
 * The page opens only when the person chose it; its one-time link is printed here, never logged.
 */
export async function runSpokenTry(
  runtime: Pick<CliRuntime, 'env' | 'stdout' | 'openTryVoice'>,
  input: { slug: Slug; home: HomePath },
): Promise<void> {
  if (runtime.openTryVoice === undefined) {
    throw new Error('Browser voice is not part of this build; try it typed with cardea try <slug>.');
  }
  const stop = new AbortController();
  const abort = (): void => stop.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    runtime.stdout(`Talk to ${input.slug} on the page below; nothing is remembered or stored. Ctrl-C ends it.\n`);
    await runTalkVoice(
      { slug: input.slug, home: input.home },
      {
        env: runtime.env,
        write: (line) => runtime.stdout(`${line}\n`),
        signal: stop.signal,
        openStored: runtime.openTryVoice,
      },
    );
  } finally {
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}

/**
 * The setup commands' last step at the terminal (PANT-3007): once a person answered the wizard and confirmed its
 * review, offer to try the receptionist just set up.
 */
export const tryAfterSetup: NonNullable<CommandSpec['after']> = async ({ runtime, home, input, output, reviewed }) => {
  if (!reviewed) return;
  const made = output as { slug?: unknown; receptionist?: unknown };
  const named = typeof made.slug === 'string' ? made.slug : made.receptionist;
  if (typeof named !== 'string') return;
  const slug = parseSlug(named);
  if (!slug.ok) return;
  await offerTryAfterSetup(runtime, {
    home,
    slug: slug.slug,
    voice: input[REACH_BROWSER_VOICE_KEY] === true,
    lines: () => stdinLines(),
    spoken: () => runSpokenTry(runtime, { slug: slug.slug, home }),
  });
};

/** `cardea try <slug> [--voice]`: a typed try at this terminal, or a spoken one on the local voice page. */
export async function runTryCommand(
  runtime: TryTerminal & Pick<CliRuntime, 'env'>,
  named: string,
  flags: { voice?: boolean; home?: string },
): Promise<void> {
  const slug = parseSlug(named);
  if (!slug.ok) throw new Error(`cardea try: ${slug.reason}`);
  const home = resolveHome({ flag: flags.home, env: runtime.env });
  if (flags.voice === true) {
    await runSpokenTry(runtime, { slug: slug.slug, home });
    return;
  }
  await runTryIt(
    { slug: slug.slug, home },
    {
      ...(runtime.openTry === undefined ? {} : { openTrial: runtime.openTry }),
      lines: stdinLines(),
      write: (line) => runtime.stdout(`${line}\n`),
      confirm: confirmAtTerminal(runtime),
      keep: keepAtTerminal(runtime, home),
    },
  );
}

// How the conversation host runs a setup interview in place of a call (S16-09). The same engine, guard,
// monitor, recording and events as any conversation; none of the receptionist's own business: no
// forwarding, booking, knowledge, caller memory or background brain, and nothing of its settings in the
// rules. Speech-to-speech is refused, because there no code stands between the voice and the model.
import type {
  ContactRef,
  ConversationLimits,
  ConversationMonitor,
  ScriptedLines,
  TrustedRules,
  Turn,
} from '@cardea/conversation';
import { LlmError } from '@cardea/conversation';
import { createCallHost } from '../calls/host.js';
import type { ConversationHostDeps, HostedConversation, HostMode, HostSessionInfo } from '../channels/host.js';
import type { EndHow, ScreeningConfig } from '../contracts/index.js';
import { agreesTo, isNothing } from './hearing.js';
import { INTAKE_LINES } from './lines.js';
import { intakeRules } from './rules-text.js';
import { INTAKE_LIMITS, type IntakeSession } from './session.js';

/** What the runtime hands the host for one interview. */
export interface IntakeRun {
  session: Pick<IntakeSession, 'mask' | 'opening' | 'model' | 'handler'> &
    Partial<Pick<IntakeSession, 'waitingUntil' | 'names'>>;
  /** The rules, fixed lines and limits of another kind of interview (the setup chat, PANT-3394); the interview's own when left out. */
  rules?: TrustedRules;
  /** The part of those rules that is never said; all of them when left out. A manner and a name may be said. */
  protects?: string;
  lines?: ScriptedLines;
  limits?: ConversationLimits;
  /** In a meeting: what it is and what is kept, said before the opening. */
  announced?: string;
}

/** An interview stays quiet this long before it says that it is still there. */
export const INTAKE_WAIT_LINE_AFTER_MS = 12_000;

export const INTAKE_LIVE_REFUSAL =
  'A setup interview does not run on a speech-to-speech voice: passwords read out could not be kept from it.';

const noSummary = Object.freeze({
  id: 'llm.none',
  async generate(): Promise<never> {
    throw new LlmError('unavailable', false, 'an interview has no written summary; its draft is the summary');
  },
});

/** The receptionist's config with everything about its own callers left out. */
const bare = (config: ScreeningConfig): ScreeningConfig => {
  const { sellers: _sellers, persona: _persona, characterPersona: _character, desk: _desk, ...rest } = config;
  return Object.freeze({ ...rest, operatorSegments: [], fitCriteria: [], forwardTargets: [] });
};

const AGREED = Object.freeze([Object.freeze({ type: 'text', text: 'Yes.', origin: 'party' })] as const);
/**
 * The monitor takes the same words said again for a caller caught in a loop. An interview asks "Is that right?" of
 * everything it reads back, so the same "Yes, that's right" is its normal answer: the monitor is shown a bare yes,
 * which it counts as a turn and never as a repeat. Everything else it sees as it was said.
 */
export const allowingAgreement = (monitor: ConversationMonitor): ConversationMonitor => ({
  observe(event) {
    if (event.type !== 'turn') return monitor.observe(event);
    const said = event.turn.parts.map((part) => (part.type === 'text' ? part.text : '')).join(' ');
    if (!agreesTo(said) && !isNothing(said)) return monitor.observe(event);
    return monitor.observe({ ...event, turn: { ...event.turn, parts: AGREED } });
  },
});

export async function beginIntake(
  deps: ConversationHostDeps,
  name: string,
  init: { channelSessionRef: string; contact: ContactRef; mode: HostMode; saysOpening?: boolean },
): Promise<HostedConversation> {
  const { channelSessionRef, contact, mode } = init;
  if (deps.realtime !== undefined) throw new Error(INTAKE_LIVE_REFUSAL);
  if (deps.intake === undefined) throw new Error('This way in does not run setup interviews.');
  const config = bare(await deps.loadConfig());
  const sessionId = deps.newId();
  const run = await deps.intake({ name, sessionId, contact });
  const { session, announced, limits = INTAKE_LIMITS, lines = INTAKE_LINES, rules = intakeRules() } = run;
  const protects = run.protects ?? rules.text;
  const recording = await deps.recording?.begin({
    sessionId,
    channelSessionRef,
    cover: (turn: Turn) => session.mask(turn),
  });
  const model = session.model(await deps.llm());
  const info: HostSessionInfo = Object.freeze({
    sessionId,
    contact,
    mode,
    rulesText: protects,
    config,
    neverSay: [],
    limits,
    refusal: lines.refusal,
  });
  const calls = createCallHost({
    engine: {
      rules,
      onSignal: (signal) => deps.onSignal?.(sessionId, signal),
      limits,
      llm: recording ? recording.llm(model) : model,
      guard: deps.guardFactory(info),
      clock: deps.clock,
      allowedTargets: [],
      // The model has no action here: code ends the interview, and nothing else can be done in one.
      gate: (action) => (action.type === 'end' ? action : null),
      monitor: allowingAgreement(deps.monitorFactory(info)),
      scriptedLines: lines,
      protectedTexts: [protects],
    },
    finish: {
      summary: { llm: noSummary },
      sink: deps.outcomeSink,
      newMessageId: deps.newId,
      now: () => new Date(deps.clock.now()).toISOString(),
    },
    newSessionId: () => sessionId,
  });
  const live = await (deps.wrapEngine?.(calls) ?? calls).begin({ channelSessionRef, contact, mode });
  const handler = session.handler(live.handler);
  const openingLine = session.opening(announced);
  return Object.freeze({
    sessionId: live.sessionId,
    handler: recording ? recording.handler(handler) : handler,
    signal: live.signal,
    // Asked to wait: silence is not counted, the duration limit is.
    tick: () => {
      if (session.waitingUntil?.() !== undefined) live.noteActivity?.();
      return live.tick();
    },
    waitingUntil: () => session.waitingUntil?.(),
    // Thinking between two questions is ordinary here, and the page shows it: no "one moment" in between.
    waitLineAfterMs: INTAKE_WAIT_LINE_AFTER_MS,
    names: session.names?.() ?? [],
    outcome: () => live.outcome(),
    noteInterrupted: (heard: string) => live.noteInterrupted?.(heard),
    noteActivity: () => live.noteActivity?.(),
    noteExchange: (line: Parameters<NonNullable<typeof live.noteExchange>>[0]) => live.noteExchange?.(line),
    noteSpeaker: (label: string, saidAt?: number) => {
      recording?.noteSpeaker(label, saidAt);
      live.noteSpeaker?.(label, saidAt);
    },
    discard: (how?: EndHow) => {
      live.discard?.(how);
      void recording?.finish();
    },
    finish: async (how: EndHow) => {
      try {
        return await live.finish(how);
      } finally {
        await recording?.finish();
      }
    },
    contact,
    mode,
    openingLine: recording && init.saysOpening !== true ? recording.openingLine(openingLine) : openingLine,
  }) as HostedConversation;
}

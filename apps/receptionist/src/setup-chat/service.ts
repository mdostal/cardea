// The setup chat of an install (PANT-3394), for the `setup.chat.*` operations. It works with no receptionist and
// with no running service: every turn is one short conversation on the interview's host, and what lasts between
// turns (the draft and the lines) is in the registry. Nothing here creates an assistant or a receptionist;
// that is create.ts, when a person chooses Create.
import { randomUUID } from 'node:crypto';
import type { LlmAdapter, LlmErrorKind, Registry } from '@cardea/conversation';
import { createLocalChannel } from '../channels/local/adapter.js';
import type { HomePath } from '../home/resolve.js';
import { beginIntake } from '../intake/host.js';
import { withoutNumbers, withoutSecrets } from '../intake/secrets.js';
import { createSafetyFactories } from '../safety/factories.js';
import { change, type DraftChange, DraftError, gapsOf, remove, settle } from './draft.js';
import { FAILED_LINES, greeting, SETUP_LINES } from './lines.js';
import { type InstallModel, installModel, openInstallModel, SETUP_MODEL_COMMAND } from './model.js';
import { ask, createSetupTurn, onlyWantsItDone, SETUP_LIMITS, stepsAway } from './session.js';
import { beginChat, CHAT_LINES_MAX, hasRegistry, openChat, readChat, type SetupChat, updateChat } from './store.js';

/** A failure the operations show as it is; it names the fix and holds nothing anybody said. */
export class SetupChatError extends Error {
  override readonly name = 'SetupChatError';
}

/** Whether the chat can think, and what to do when it cannot. */
export interface SetupModelState {
  ready: boolean;
  /** What answers, such as `Google Gemini`; absent when nothing is chosen. */
  provider?: string;
  model?: string;
  /** The one step for the key, at the terminal. */
  command: string;
  /** What went wrong in the last turn, in Cardea's own words. */
  problem?: string;
}

export interface SetupChats {
  /** Opens the chat of this install; `fresh` starts over. */
  start(home: HomePath, input: { fresh: boolean }): Promise<SetupChat>;
  /** The chat with this id, else the open one. */
  get(home: HomePath, id: string | undefined): Promise<SetupChat>;
  /**
   * One line of the person, and the reply. `llm` is the model of the conversation the line was heard in, such as a
   * receptionist's on a call (PANT-3398); the install's own model when left out.
   */
  say(
    home: HomePath,
    input: { id: string | undefined; text: string; llm?: LlmAdapter },
  ): Promise<{ chat: SetupChat; failed?: LlmErrorKind }>;
  /** One change by hand. `frozen` are the parts Create already made or asked for. */
  edit(
    home: HomePath,
    input: { id: string | undefined; change: DraftChange; remove: boolean; frozen: ReadonlySet<string> },
  ): Promise<SetupChat>;
  model(home: HomePath, failed?: LlmErrorKind): Promise<SetupModelState>;
  /** The provider and model a new receptionist is given; undefined when none is set. */
  choice(home: HomePath): Promise<InstallModel | undefined>;
  readonly registry: Registry;
}

export interface SetupChatsDeps {
  registry: Registry;
  env: Readonly<Record<string, string | undefined>>;
  warn?(error: unknown, message: string): void;
}

/** What the engine's host is told of a receptionist: there is none. */
const NOBODY = Object.freeze({
  receptionistName: 'Cardea setup',
  operatorSegments: [],
  fitCriteria: [],
  questions: [],
  forwardTargets: [],
  greeting: '',
  closingLines: { forwarded: '', messageTaken: '', limit: '' },
});

const NO_CHAT = 'No setup chat is open. Start one with setup.chat.start (cardea setup chat start).';
const noTimers = { setInterval: () => undefined, clearInterval: () => undefined };

export function createSetupChats(deps: SetupChatsDeps): SetupChats {
  /** Homes with a turn in progress: the next line waits for its answer. */
  const busy = new Set<string>();
  const clock = { now: () => Date.now() };

  const get = async (home: HomePath, id: string | undefined): Promise<SetupChat> => {
    const chat = !hasRegistry(home) ? undefined : id === undefined ? await openChat(home) : await readChat(home, id);
    if (chat === undefined) throw new SetupChatError(NO_CHAT);
    return chat;
  };
  const stillOpen = (chat: SetupChat): SetupChat => {
    if (chat.state !== 'open') throw new SetupChatError('That setup chat is closed. Start a new one.');
    return chat;
  };
  const stored = async (home: HomePath, id: string, fn: (chat: SetupChat) => void): Promise<SetupChat> => {
    const chat = await updateChat(home, id, (current) => fn(stillOpen(current)));
    if (chat === undefined) throw new SetupChatError(NO_CHAT);
    return chat;
  };

  /** A model that is never asked: "just set it up" needs none. */
  const none: LlmAdapter = {
    id: 'llm.none',
    generate: async () => {
      throw new Error('no model is set');
    },
  };

  /** One turn on the interview's host. */
  const turn = async (home: HomePath, chat: SetupChat, text: string, removed: boolean, llm: LlmAdapter) => {
    const setup = createSetupTurn({
      text,
      removed,
      history: chat.lines.map((line) => ({ role: line.who === 'you' ? 'party' : 'assistant', text: line.text })),
      frozen: new Set(Object.keys(chat.made)),
      read: async () => (await get(home, chat.id)).draft,
    });
    const safety = createSafetyFactories({ limits: SETUP_LIMITS, clock });
    const channel = createLocalChannel({ salt: chat.id, timers: noTimers, maxSessions: 1 });
    const host = {
      begin: (init: Parameters<typeof beginIntake>[2]) =>
        beginIntake(
          {
            loadConfig: async () => NOBODY,
            llm: async () => llm,
            intake: async () => setup.run,
            guardFactory: safety.guardFactory,
            monitorFactory: safety.monitorFactory,
            clock,
            newId: () => randomUUID(),
            // Nothing of a setup chat is a call: no record, no message and no memory is kept of it.
            outcomeSink: { record: async () => undefined },
            limits: SETUP_LIMITS,
          },
          'setup',
          init,
        ),
    };
    const { sessionId } = await channel.start(host, 'setup');
    try {
      const { replies } = await channel.say(sessionId, text);
      return { said: replies.join(' ').trim(), result: setup.result() };
    } finally {
      await channel.end(sessionId).catch((error: unknown) => deps.warn?.(error, 'a setup chat turn did not close'));
      await channel.dispose();
    }
  };

  return {
    registry: deps.registry,
    get,
    choice: (home) => installModel(home, deps.registry, deps.env),

    async start(home, { fresh }) {
      if (!hasRegistry(home)) {
        throw new SetupChatError('This Cardea home is not prepared yet. Run cardea setup browser first.');
      }
      const { chat, resumed } = await beginChat(home, fresh);
      if (resumed) return chat;
      return stored(home, chat.id, (current) => {
        const gap = gapsOf(current.draft)[0];
        if (gap === undefined || current.lines.length > 0) return;
        current.lines.push({ who: 'assistant', text: greeting(ask(current.draft, gap)) });
      });
    },

    async say(home, { id, text: typed, llm: given }) {
      const chat = stillOpen(await get(home, id));
      if (busy.has(home)) throw new SetupChatError('The last message is still being answered. Wait for the reply.');
      if (chat.lines.length >= CHAT_LINES_MAX) {
        throw new SetupChatError('This chat is full. Finish the draft by hand, or start a new chat.');
      }
      const cleaned = withoutSecrets(typed);
      const text = withoutNumbers(cleaned.text).trim();
      const removed = cleaned.removed;
      if (!removed && stepsAway(text)) {
        return {
          chat: await stored(home, chat.id, (current) => {
            current.lines.push({ who: 'you', text });
            current.waiting = true;
          }),
        };
      }
      const choice =
        onlyWantsItDone(text) || given !== undefined ? undefined : await installModel(home, deps.registry, deps.env);
      if (choice === undefined && given === undefined && !onlyWantsItDone(text)) {
        throw new SetupChatError(
          `The chat needs a model before it can answer. Choose one on this page, run ${SETUP_MODEL_COMMAND} at the terminal, or fill in the draft by hand.`,
        );
      }
      busy.add(home);
      try {
        let llm = given ?? none;
        if (given === undefined && choice !== undefined) {
          try {
            llm = await openInstallModel(home, deps.registry, deps.env, choice);
          } catch (error) {
            deps.warn?.(error, 'the setup model could not be opened');
            throw new SetupChatError(`The model could not be opened. Run ${SETUP_MODEL_COMMAND} again.`);
          }
        }
        // Kept before the model is asked: a turn that fails loses nothing.
        await stored(home, chat.id, (current) => {
          current.lines.push({ who: 'you', text });
          current.waiting = false;
        });
        const { said, result } = await turn(home, chat, text, removed, llm);
        const after = await stored(home, chat.id, (current) => {
          if (result?.pause === true) {
            current.waiting = true;
            return;
          }
          if (result?.commit !== undefined) result.commit(current.draft);
          current.lines.push({ who: 'assistant', text: said === '' ? SETUP_LINES.apology : said });
        });
        return { chat: after, ...(result?.failed === undefined ? {} : { failed: result.failed }) };
      } finally {
        busy.delete(home);
      }
    },

    async edit(home, input) {
      const chat = stillOpen(await get(home, input.id));
      const about = input.change.what === 'company' ? undefined : input.change.id;
      if (about !== undefined && input.frozen.has(about)) {
        throw new SetupChatError(
          'That part was created already or waits for your approval, so the draft no longer changes it. Change it in the settings.',
        );
      }
      try {
        return await stored(home, chat.id, (current) => {
          if (input.remove) {
            if (about === undefined || !remove(current.draft, about)) throw new DraftError('That is not in the draft.');
          } else {
            change(current.draft, input.change, 'edited');
          }
          settle(current.draft);
        });
      } catch (error) {
        if (error instanceof DraftError) throw new SetupChatError(error.message);
        throw error;
      }
    },

    async model(home, failed) {
      const choice = await installModel(home, deps.registry, deps.env);
      const title = choice === undefined ? undefined : deps.registry.get(choice.adapter)?.title;
      return {
        ready: choice !== undefined && failed !== 'auth',
        command: SETUP_MODEL_COMMAND,
        ...(title === undefined ? {} : { provider: title }),
        ...(choice === undefined ? {} : { model: choice.settings.model }),
        ...(failed === undefined ? {} : { problem: FAILED_LINES[failed] }),
      };
    },
  };
}

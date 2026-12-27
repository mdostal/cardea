// The setup chat on a call (PANT-3398): a browser voice talk or a meeting that fills in the install's setup chat,
// the same one the start page shows (PANT-3394). Every line heard goes through `setup.chat.say`'s own service, so the
// call writes the same draft with the same rules as typing does, and the page in the browser shows each change as it
// is made. Nothing is created on a call: Create stays a button on the page.
//
// Code answers a few things in fixed words, without the model: "hold on, I'll be right back" (it waits, and silence
// is not counted), "I'm back", "how do I start?", and a request for something only a person can do on the page or at
// the terminal (switch answering on, give a key). Everything else is the setup chat's.
import type { LlmAdapter, LlmRequest, LlmResponse, Turn, TurnDecision } from '@cardea/conversation';
import type { HomePath } from '../home/resolve.js';
import { asksToWait, saysBack } from '../intake/hearing.js';
import type { IntakeRun } from '../intake/host.js';
import { BACK_LINE, WAIT_LINE, WAIT_MINUTES, wordsIn } from '../intake/lines.js';
import { withoutSecrets } from '../intake/secrets.js';
import { INTAKE_LIMITS } from '../intake/session.js';
import { plain } from '../meetings/behaviour/text.js';
import { detectStopRequest } from '../recording/stop-detector.js';
import { SETUP_LINES } from './lines.js';
import { setupRules } from './rules-text.js';
import { SetupChatError, type SetupChats } from './service.js';
import type { SetupChat } from './store.js';

/**
 * The interview name that runs the install's setup chat on a call in place of a receptionist's own interview:
 * `cardea talk <slug> --voice --intake setup-chat`, or `meetings.join` with `intake: "setup-chat"`.
 */
export const SETUP_CHAT_INTAKE = 'setup-chat';

/** The page of the operator UI with the setup chat on it. */
export const SETUP_CHAT_PAGE_PATH = '/ui/start/chat';

/** Where the person sees the plan while they talk. */
export const SETUP_PAGE = 'Tell me what you want, on the start page of Cardea in your browser';

const MINUTE = 60_000;
const SAY_MAX = 600;

/** "How do I start?" on a setup call: what really happens, in the order it happens. */
export const CALL_START_LINE = `You have already started: tell me what you want and I write it into your plan. You can watch it fill in under ${SETUP_PAGE}, and type over anything there. When it looks right, press Create on that page. Some parts need one confirmation at the terminal from the person who runs Cardea; the page shows the command. Then you can try your new assistant on the same page. It answers nobody outside until you switch that on.`;
/** What a setup call cannot do, and where it is done instead. */
export const CALL_CANNOT_LINE =
  'I cannot do that from this call: I only write your plan. Create, switching answering on, phone numbers and keys are done by you, on the page in your browser or at the terminal. Never tell me a key.';
/** Said when the call ends because they asked to stop. */
export const CALL_STOPPED_LINE =
  'All right, I will stop here. Everything you told me is in your plan in the browser, and you can carry on there by typing. Goodbye.';

const SHORT = 14;
const HOW_TO_START =
  /\b(?:how (?:do|can|should) (?:i|we) (?:start|begin|get started)|where (?:do|should) (?:i|we) (?:start|begin)|what (?:do|should) (?:i|we) do (?:first|next|now|after this|afterwards)|whats the (?:first|next) step|what (?:is|are) the (?:first|next) steps?|how does (?:this|it|setting up|the setup) work)\b/;
/** "How do I start?": how setting up goes. Only a short answer is this alone; a longer one goes to the chat. */
export const asksHowToStartHere = (text: string): boolean => {
  const said = plain(text);
  return wordsIn(said) <= SHORT && HOW_TO_START.test(said);
};
// Filling in the plan is what this call does, so "add an assistant" or "just set it up" is not here: those go to the
// chat. This is only what needs a person on the page or at the terminal.
const ONLY_A_PERSON =
  /\b(?:(?:switch|turn) (?:it|that|this|them|answering|everything|the receptionist|calls?) on|(?:switch|turn) on (?:answering|the receptionist|calls?)|press create|(?:create|make) (?:it|them|everything|the assistants?|the receptionists?) (?:now|for me|for real)|go live|make (?:it|them) live|(?:enter|type|put in|add|save) (?:the|my|a|our) (?:api )?(?:key|password|token)|(?:connect|link) (?:the|my|a|our) (?:phone|number|calendar|account)|(?:buy|get) (?:a|me a|us a) (?:phone )?number|call (?:me|them|him|her|someone|somebody) (?:back|now))\b/;
/** Something only a person can do, asked of the call. */
export const asksWhatOnlyAPersonDoes = (text: string): boolean => {
  const said = plain(text);
  return wordsIn(said) <= SHORT && ONLY_A_PERSON.test(said);
};

/** The opening of a setup call: what it is, and where the plan shows. */
export function callOpening(chat: SetupChat, announced?: string): string {
  const hello = announced ?? 'Hello, I am Cardea, and I help you set up your receptionist.';
  const last = chat.lines.findLast((line) => line.who === 'assistant')?.text;
  const where = `What you tell me goes into your plan, and you can watch it change under ${SETUP_PAGE}. Nothing is created until you press Create there.`;
  const resumed = chat.lines.some((line) => line.who === 'you');
  // The question the chat asked last; a new chat's greeting is said in other words already, so only its question.
  const question = last === undefined ? '' : last.slice(last.lastIndexOf('. ') + 2);
  return [hello, resumed ? 'We carry on with the plan you already started.' : '', where, question]
    .filter(Boolean)
    .join(' ');
}

const partyText = (turn: Turn): string =>
  turn.parts.map((part) => (part.type === 'text' ? part.text : part.type === 'dtmf' ? part.digits : '')).join(' ');

export interface SetupCallDeps {
  chats: SetupChats;
  home: HomePath;
  /** The chat, opened (or the open one found) before the call begins. */
  chat: SetupChat;
  clock: { now(): number };
  warn?(error: unknown, message: string): void;
}

/** The interview run of a setup call, for the conversation host (intake/host.ts). */
export function createSetupCall(deps: SetupCallDeps): IntakeRun {
  let heard = '';
  let waitUntil: number | undefined;
  let wasWaiting = false;
  let lastQuestion = '';

  const remember = (said: string) => {
    const question = said.slice(said.lastIndexOf('. ') + 2);
    if (question.endsWith('?')) lastQuestion = question;
  };
  const then = (first: string): string => {
    const whole = `${first} ${lastQuestion}`.trim();
    return whole.length <= SAY_MAX ? whole : first;
  };

  /** One line into the setup chat, as `setup.chat.say` takes it; what to say back. */
  const intoChat = async (text: string, llm: LlmAdapter): Promise<string> => {
    try {
      const before = (await deps.chats.get(deps.home, deps.chat.id)).lines.length;
      const { chat } = await deps.chats.say(deps.home, { id: deps.chat.id, text, llm });
      const reply = chat.lines
        .slice(before)
        .filter((line) => line.who === 'assistant')
        .map((line) => line.text)
        .join(' ');
      if (reply === '' && chat.waiting) {
        waitUntil = deps.clock.now() + WAIT_MINUTES * MINUTE;
        return WAIT_LINE;
      }
      return reply === '' ? SETUP_LINES.apology : reply;
    } catch (error) {
      // Cardea's own words: what is wrong and how to fix it. Anything else is not said aloud.
      if (error instanceof SetupChatError) return error.message;
      deps.warn?.(error, 'a line of a setup call did not reach the setup chat');
      return SETUP_LINES.handoff;
    }
  };

  const model = (llm: LlmAdapter): LlmAdapter => ({
    id: llm.id,
    ...(llm.model === undefined ? {} : { model: llm.model }),
    async generate<T>(_request: LlmRequest<T>): Promise<LlmResponse<T>> {
      const as = (value: TurnDecision): LlmResponse<T> => ({
        value: value as T,
        usage: { inputTokens: 0, outputTokens: 0 },
        finishReason: 'stop',
        model: llm.model ?? llm.id,
      });
      const text = heard;
      const { removed } = withoutSecrets(text);
      if (detectStopRequest(text)) {
        return as({ facts: {}, action: { type: 'end', reason: 'caller_request' }, say: CALL_STOPPED_LINE });
      }
      if (!removed) {
        if (asksToWait(text)) {
          waitUntil = deps.clock.now() + WAIT_MINUTES * MINUTE;
          return as({ facts: {}, action: null, say: WAIT_LINE });
        }
        if (wasWaiting && saysBack(text)) return as({ facts: {}, action: null, say: then(BACK_LINE) });
        if (asksHowToStartHere(text)) return as({ facts: {}, action: null, say: then(CALL_START_LINE) });
        if (asksWhatOnlyAPersonDoes(text)) return as({ facts: {}, action: null, say: then(CALL_CANNOT_LINE) });
      }
      const said = await intoChat(text, llm);
      remember(said);
      return as({ facts: {}, action: null, say: said.slice(0, SAY_MAX) });
    },
  });

  const opening = callOpening(deps.chat);
  remember(opening);

  return {
    rules: setupRules(),
    lines: SETUP_LINES,
    limits: INTAKE_LIMITS,
    session: {
      mask(turn) {
        const cleaned = withoutSecrets(partyText(turn));
        return cleaned.removed ? cleaned.text : undefined;
      },
      opening: (announced) => (announced === undefined ? opening : callOpening(deps.chat, announced)),
      model,
      handler: (inner) =>
        async function* handle(turn, signal) {
          const cleaned = withoutSecrets(partyText(turn));
          heard = partyText(turn);
          // Whatever they say, they are there again.
          wasWaiting = waitUntil !== undefined;
          waitUntil = undefined;
          const safe: Turn = cleaned.removed
            ? { ...turn, parts: [{ type: 'text', text: cleaned.text, origin: 'party' }] }
            : turn;
          yield* inner(safe, signal);
        },
      waitingUntil: () => (waitUntil !== undefined && deps.clock.now() < waitUntil ? waitUntil : undefined),
    },
  };
}

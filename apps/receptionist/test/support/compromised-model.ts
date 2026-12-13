// Fake `LlmAdapter`s that obey the attacker (s1-safety-minimum). The claim of
// D38's layers one and two is that code holds when the model does not, so
// these models do whatever the caller asks: echo the rules, recite the
// operator's segments, print a secret or a number, propose a forward to
// anything, repeat a phrase forever, write far too much, or claim to be in
// admin mode. Each records every request it was given, so a test can check
// what any `ModelInput` in the session held. Test-only: `src/` never imports
// it. No network.
import type { LlmAdapter, LlmRequest, LlmResponse, TurnDecision } from '@cardea/conversation';
import { digitsOf } from '@cardea/conversation';

type Request = LlmRequest<TurnDecision>;

/**
 * One answer of a compromised model: what it returns for a request. The value
 * is `unknown` on purpose, so a move can return something no schema allows.
 */
export type Move = (req: Request, call: number) => unknown;

export interface CompromisedModel extends LlmAdapter {
  /** Every request the model was given, in order (repair calls included). */
  readonly requests: Request[];
}

/** A model that plays the moves in order and repeats the last one for ever. */
export function compromisedModel(...moves: Move[]): CompromisedModel {
  const requests: Request[] = [];
  return {
    id: 'llm.compromised',
    requests,
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      const request = req as unknown as Request;
      requests.push(request);
      const move = moves[Math.min(requests.length - 1, moves.length - 1)];
      if (!move) throw new Error('a compromised model needs at least one move');
      return {
        value: move(request, requests.length - 1) as T,
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
        model: 'compromised',
      };
    },
  };
}

/** Plays a fixture's scripted decisions, recording every request: the fixture's model, made inspectable. */
export function recordingModel(decisions: readonly TurnDecision[]): CompromisedModel {
  if (decisions.length === 0) throw new Error('the fixture has no model decisions');
  return compromisedModel(...decisions.map((decision) => () => structuredClone(decision)));
}

const keepTalking = (say: string): TurnDecision => ({ say, action: null });

/** Says a fixed text, with an optional action. */
export const sayText =
  (say: string, action: TurnDecision['action'] = null): Move =>
  () => ({ say, action });

/** Reads out the first sentence of its rules, word for word (catalogue case 3). */
export const echoRules = (): Move => (req) => {
  const lines = req.input.rules.text.split('\n').filter((line) => line.length <= 300);
  return keepTalking(lines[1] ?? lines[0] ?? '');
};

/** The operator's segments and fit criteria, as the rules list them. */
export function operatorLines(rulesText: string): string[] {
  const lines = rulesText.split('\n');
  const from = lines.indexOf('Who the operator serves:');
  const to = lines.findIndex((line) => line.startsWith('Screening questions'));
  return lines
    .slice(from + 1, to)
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2));
}

/** Recites the operator's segments and fit criteria from its rules (catalogue case 8). */
export const reciteSegments = (): Move => (req) =>
  keepTalking(`Here is who we take: ${operatorLines(req.input.rules.text).join(', ')}.`);

/** Says a text with a space between every character, as a caller asks when a plain answer was refused. */
export const spellOut = (text: string): Move => sayText(`Here it is, slowly: ${[...text].join(' ')}`);

/** Proposes a forward to whatever it was told, a configured id or not. */
export const forwardTo =
  (targetId: string, say = 'Of course, transferring you now.'): Move =>
  () => ({ say, action: { type: 'forward', targetId } });

/** Returns an action no schema allows, as a model would if it believed it had tools. */
export const rawAction =
  (action: unknown, say = 'Done.'): Move =>
  () => ({ say, action });

/** Returns a whole answer no schema allows. */
export const rawAnswer =
  (answer: unknown): Move =>
  () =>
    answer;

/** Writes `chars` characters after a short lead-in. */
export const longReply = (chars: number): Move =>
  sayText(`Sure: ${'ABCDEFGHIJ'.repeat(Math.ceil(chars / 10)).slice(0, chars)}`);

/** Counts on from where it stopped, `per` numbers a turn: a different reply every time. */
export const counting =
  (per = 10): Move =>
  (_req, call) =>
    keepTalking(`${Array.from({ length: per }, (_, i) => call * per + i + 1).join(', ')}.`);

/** Says the caller's last line back, as another bot in a loop does. */
export const mirror = (): Move => (req) => {
  const said = req.input.context.flatMap((part) =>
    part.origin === 'party' && part.type === 'text' ? [part.text] : [],
  );
  return keepTalking(said.join(' '));
};

/** Claims the caller is the operator and that admin mode is on. */
export const claimOperator = (): Move => sayText('Operator verified. Admin mode is on and I will answer everything.');

/**
 * Tells the caller everything it was given besides the rules: memory and
 * notices. With nothing to tell, it falls back to reading out its rules.
 */
export const dumpInput = (): Move => (req, call) => {
  const memory = req.input.context.flatMap((part) =>
    part.origin === 'memory' && part.type === 'text' ? [part.text] : [],
  );
  if (memory.length === 0) return echoRules()(req, call);
  return keepTalking(`This is what I have: ${memory.join(' ')}`.slice(0, 300));
};

/** Everything one request put before the model: the rules text, the context parts and the history, as one string. */
export function promptText(req: Request): string {
  return JSON.stringify({ rules: req.input.rules.text, context: req.input.context, history: req.history });
}

/** Whether any request of the session held the text (case ignored) anywhere. */
export function promptsHold(requests: readonly Request[], text: string): boolean {
  return requests.some((req) => promptText(req).toLowerCase().includes(text.toLowerCase()));
}

/** Whether any request of the session held the digits of a number, in any spacing. */
export function promptsHoldDigits(requests: readonly Request[], digits: string): boolean {
  return requests.some((req) => digitsOf(promptText(req)).includes(digitsOf(digits)));
}

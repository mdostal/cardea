// The receptionist in a meeting, as `cardea start` runs it (J3-09 tests): a trusted invitation is joined
// by the calendar loop on a clock the test moves, the joiner and the model are scripted, and everything
// between them is real: the runner, the meeting's rules, the host, the recording, the operator's surfaces
// and the store. No network. Placeholder names, example domains, invented links.
import type { AdapterDescriptor, LlmAdapter, TurnDecision } from '@cardea/conversation';
import { loadConvoScript } from '../../src/channels/scripted.js';
import type { CalendarEvent } from '../../src/contracts/calendar.js';
import type { ConversationEvent } from '../../src/events/types.js';
import type { Kept } from '../../src/meetings/behaviour/lines.js';
import { OPERATOR_TARGET_ID } from '../../src/wizard/steps/screening.js';
import { invite } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';
import { conversationFixture } from '../support/scripted-conversation.js';
import { calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

/** The receptionist of the full setup, and whom it answers for. */
export const NAMES = { receptionistName: 'Example Studio', answersFor: 'Example Studio' };
/**
 * The same, as a meeting of the calendar double opens: it names the invitation's title (PANT-3003). The organiser
 * shares the receptionist's own domain, so no company is said.
 */
export const INVITED = { ...NAMES, about: { title: 'Example planning' } };
export const NOTES_ONLY: Kept = { notes: true, audio: false };

export const talk = (say: string): TurnDecision => ({ say, action: null });
export const messageTaken = (say = 'I will pass that on.', note = 'The proofs are ready.'): TurnDecision => ({
  say,
  action: { type: 'take_message', message: { callerName: 'Riley Sample', note } },
});

/** A caller who is a fit, as on a call, whom the model puts through to the operator of the full setup. */
export async function fitCaller() {
  const { caller, model } = await loadConvoScript(conversationFixture('fit-forward.convo.yaml'));
  const decisions = model.map((decision) =>
    decision.action?.type === 'forward'
      ? { ...decision, action: { ...decision.action, targetId: OPERATOR_TARGET_ID } }
      : decision,
  );
  return { caller, decisions };
}

export interface MeetingOptions {
  booking?: AdapterDescriptor<string>;
  decisions?: readonly TurnDecision[] | LlmAdapter;
  /** Settings set before the service starts, as a person at the terminal sets them. */
  settings?: Readonly<Record<string, string>>;
  invitation?: Partial<CalendarEvent>;
  /** The way in cannot say who joins. */
  blind?: boolean;
  records?: boolean;
  /** More adapters in the registry, such as a text channel that hears the notices. */
  adapters?: readonly AdapterDescriptor<string>[];
  /** Done before the service starts, such as connecting one of them. */
  before?: (home: Awaited<ReturnType<typeof calendarHome>>) => Promise<unknown>;
}

export async function behaviourHome(opts: MeetingOptions = {}) {
  const h = await calendarHome({
    ...(opts.booking ? { booking: opts.booking } : {}),
    linkRecords: opts.records === true,
    ...(opts.adapters === undefined ? {} : { adapters: opts.adapters }),
  });
  if (opts.blind === true) Object.assign(h.link.abilities, { reports_participants: false });
  for (const [key, value] of Object.entries(opts.settings ?? {})) await h.set(key, value);
  await opts.before?.(h);
  if (opts.decisions !== undefined) h.script(opts.decisions);
  h.calendar.events = [invite(h.in(1), opts.invitation)];
  const service = await h.open();
  const conversation: ConversationEvent[] = [];
  h.started.at(-1)?.events.bus.subscribe({ scopeId: SLUG }, (event) => void conversation.push(event));

  const media = () => h.media();
  const spoken = () => media()?.spoken ?? [];
  return Object.assign(h, {
    service,
    /** Every event of the conversations so far. */
    conversation,
    spoken,
    /** What the conversation's model was asked; the summary after a conversation is another request. */
    modelRequests: () => h.asked.filter(({ input }) => input.rules.text.startsWith('Rules version:')),
    async meetingId(): Promise<string> {
      return h.withStore(async (meetings) => (await meetings.list(1))[0]?.id ?? '');
    },
    /** The receptionist hosts the meetings it joins from now on. */
    hosting() {
      h.link.hosts = true;
    },
    /** Time goes by until the receptionist is in the meeting and has said its opening line. */
    async arrive() {
      const before = h.link.media.length;
      for (let i = 0; i < 4 && h.link.media.length === before; i += 1) await h.pass(15_000);
      if (h.link.media.length === before) throw new Error('the receptionist did not join');
      for (let i = 0; i < 100 && (spoken().length === 0 || (await h.states())[0]?.[0] !== 'in_meeting'); i += 1) {
        await h.quiet();
      }
    },
    /** Another invitation for a minute from now: the next one of the series, unless told otherwise. */
    async inviteAgain(change: Partial<CalendarEvent> = {}) {
      // A calendar read within the last ten seconds is not read again.
      await h.pass(15_000);
      h.calendar.events = [invite(h.clock.now() + MINUTE, change)];
      await service.call('meetings.sync', { slug: SLUG });
    },
    /** Somebody says something; what the receptionist said to it. */
    async say(text: string, speaker?: string): Promise<string[]> {
      const before = spoken().length;
      media().hear(text, speaker);
      // On a busy machine an answer takes a while; what is never answered is given the same time.
      for (let i = 0; i < 6 && spoken().length === before; i += 1) await h.quiet();
      await h.quiet();
      return spoken().slice(before);
    },
    /** Minutes go by in which people talk among themselves. */
    async chatter(minutes: number, text = 'The proofs come back on Friday.') {
      for (let i = 0; i < minutes; i += 1) {
        media().hear(text);
        await h.pass(MINUTE);
      }
    },
    async calls() {
      return (await service.call('calls.list', { slug: SLUG })).body.data.calls;
    },
    /** One call record as `calls.show` gives it: its fields, and what is marked as outside text. */
    async show(id: string) {
      const { data, untrusted } = (await service.call('calls.show', { slug: SLUG, id })).body;
      const lines = (data.call.transcript as { idx: number; role: string }[]).map((line, i) => ({
        ...line,
        text: untrusted[`call.transcript[${i}].text`]?.text as string,
        speaker: untrusted[`call.transcript[${i}].speaker`]?.text as string | undefined,
      }));
      return { call: data.call, data, untrusted, lines };
    },
    /** The record of the last conversation. */
    async record() {
      const [last] = await this.calls();
      return this.show(last.id);
    },
    /** The conversation that is held now, as the live operations list it. */
    async live() {
      return (await service.call('calls.live.list', { slug: SLUG })).body.data.sessions[0];
    },
    leave: async (handedOver = false) =>
      service.call('meetings.leave', {
        slug: SLUG,
        id: await h.withStore(async (meetings) => (await meetings.list(1))[0]?.id ?? ''),
        ...(handedOver ? { handed_over: true } : {}),
      }),
    /** Waits until the meeting is over; its state and reason. */
    async over() {
      for (let i = 0; i < 200; i += 1) {
        const [last] = await h.states();
        if (last?.[0] === 'ended' || last?.[0] === 'failed') return last;
        await h.quiet();
      }
      throw new Error('the receptionist is still in the meeting');
    },
  });
}

export type BehaviourHome = Awaited<ReturnType<typeof behaviourHome>>;

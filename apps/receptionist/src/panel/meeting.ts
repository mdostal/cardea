// What the Google Meet side panel may see and do in the one meeting it is open in (PANT-4315, D197).
//
// - The meeting is the one whose link holds the code Google's kit gave the page. No answer names a meeting's id, title,
//   link or time, or says that another receptionist of the install is in this one; a refusal may say how many run.
// - What it does are the operations the operator's own page calls, under the pass's receptionist and only the scopes
//   those need: join to take notes, leave, stop hearing from this computer, ask. So the rules on telling everybody,
//   on a "no" and on limits are the same ones, and the audit names the pass.
// - The page may be shared and Google's script can read it. So a question is answered from what was said, the points
//   and the agenda alone (`sharedPage`): never from private notes, the operator's own notes, the brief or knowledge.
// - What was said and by whom is outside text: it leaves here only under `untrusted`.
import { z } from 'zod';
import { untrusted } from '../control/untrusted.js';
import { withReceptionistFile } from '../core/meetings-access.js';
import type { HomePath } from '../home/resolve.js';
import { createOperationContext } from '../operations/context.js';
import { bindOperations } from '../operations/registry.js';
import type { OperationRegistry, OperationScope, OperationServices } from '../operations/types.js';
import type { Slug } from '../store/slug.js';
import type { PanelPass } from './passes.js';

/** Google's kit gives the code in this form. */
export const MEETING_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
/** The newest lines a panel is sent. */
export const PANEL_LINES = 200;

const SCOPES: readonly OperationScope[] = ['read', 'read_sensitive', 'write'];

export const panelViewSchema = z.strictObject({
  /**
   * `not_here`: Cardea is not in it and can be sent. `joining`: on its way, or waiting to be let in. `listening`.
   * `stopped`: it is in the meeting, but somebody asked that nothing more is written down.
   */
  state: z.enum(['not_here', 'joining', 'listening', 'stopped']),
  /** How it hears the meeting; null while it does not. */
  from: z.enum(['in_the_meeting', 'this_computer']).nullable(),
  /**
   * How it is while it is in the meeting (PANT-4524): told to be quiet, only listening, or it may speak. The same state
   * as on the operator's own page; absent while it is not in it.
   */
  how: z.enum(['quiet', 'only_listens', 'may_speak']).optional(),
  /** The newest lines, the oldest first. */
  lines: z.array(
    z.strictObject({
      by: z.enum(['guest', 'cardea', 'you']),
      name: untrusted(z.string(), { source: 'party' }).nullable(),
      text: untrusted(z.string(), { source: 'party' }),
    }),
  ),
  /** What Cardea noted: its points, and what was agreed or is open. */
  points: z.array(
    z.strictObject({
      kind: z.enum(['point', 'agreed', 'open']),
      text: untrusted(z.string(), { source: 'companion_note' }),
    }),
  ),
});
export type PanelView = z.infer<typeof panelViewSchema>;

interface Row {
  id: string;
  state: 'held' | 'scheduled' | 'joining' | 'in_meeting';
  link: string;
  capture: number;
  silenced: string | null;
}

const NOWHERE: PanelView = { state: 'not_here', from: null, lines: [], points: [] };

const codeOf = (link: string): string | undefined => {
  try {
    const { hostname, pathname } = new URL(link);
    return hostname === 'meet.google.com' ? pathname.replace(/^\/|\/$/g, '') : undefined;
  } catch {
    return undefined;
  }
};

export interface PanelDeps {
  home: HomePath;
  ops: OperationRegistry;
  services: OperationServices;
}

/** Acts for one pass in the meeting with this code. */
export function panelMeeting({ home, ops, services }: PanelDeps, pass: PanelPass, code: string) {
  const slug = pass.receptionist as Slug;
  const bound = bindOperations(ops, { id: pass.id, scopes: SCOPES, receptionists: [slug] });
  const ctx = {
    ...createOperationContext({ home, services, via: 'api', actor: 'operator', tokenId: pass.id, scopes: SCOPES }),
    sharedPage: true as const,
  };
  // biome-ignore lint/suspicious/noExplicitAny: each caller below reads the fields of the operation it names.
  const invoke = (name: string, input: object, confirmed = false): Promise<any> =>
    bound.invoke(ctx, name, { slug, ...input }, { confirmed });

  /** The meeting of this code that Cardea is in or hears now. Only a meeting that is ahead or on keeps its link. */
  const running = () =>
    withReceptionistFile(home, slug, async (store) => {
      const rows = await store.all<Row>(
        `select m.id, m.state, t.link, r.silenced,
                exists (select 1 from meeting_captures c where c.meeting_id = m.id and c.stopped_at is null) as capture
           from meetings m
           join meeting_targets t on t.meeting_id = m.id
           left join meeting_runs r on r.meeting_id = m.id
          where t.link is not null order by m.starts_at desc`,
      );
      const here = rows.filter(({ link }) => codeOf(link) === code);
      const inside = here.find(({ state }) => state === 'joining' || state === 'in_meeting');
      const found = inside ?? here.find(({ capture }) => capture === 1);
      if (found === undefined) return undefined;
      const lines =
        inside === undefined
          ? []
          : await store.all<{ role: string; text: string; speaker: string | null }>(
              `select * from (
                 select l.role, l.text, l.speaker, v.started_at, l.idx from meeting_live_lines l
                   join meeting_live v on v.call_id = l.call_id
                  where v.meeting_id = ? order by v.started_at desc, l.idx desc limit ?)
                order by started_at, idx`,
              [found.id, PANEL_LINES],
            );
      return { id: found.id, inside: inside !== undefined, state: found.state, silenced: found.silenced, lines };
    });

  return {
    async view(): Promise<PanelView> {
      const found = await running();
      if (found === undefined) return NOWHERE;
      const { id, inside } = found;
      if (!inside) {
        const heard = await invoke('meetings.capture.status', { id, limit: PANEL_LINES });
        if (!heard.capturing) return NOWHERE;
        return {
          state: 'listening',
          from: 'this_computer',
          lines: heard.recent.map((one: { speaker: string; name: string | null; text: string }) => ({
            by: one.speaker === 'operator' ? 'you' : 'guest',
            name: one.name,
            text: one.text,
          })),
          points: await noted(id),
        };
      }
      const state = found.state === 'joining' ? 'joining' : found.silenced === null ? 'listening' : 'stopped';
      const { meeting } = await invoke('meetings.stance.status', { id });
      const how = meeting.quiet !== undefined ? 'quiet' : meeting.stance === 'notes' ? 'only_listens' : 'may_speak';
      return {
        state,
        from: state === 'joining' ? null : 'in_the_meeting',
        ...(state === 'joining' ? {} : { how }),
        lines: found.lines.map(({ role, text, speaker }) => ({
          by: role === 'assistant' ? 'cardea' : role === 'operator' ? 'you' : 'guest',
          name: speaker,
          text,
        })),
        points: await noted(id),
      };
    },

    /** Sends the receptionist in, only to take notes. Without the yes to exactly this sentence it answers with it. */
    async takeNotes(confirm: string | undefined): Promise<{ confirm: string } | { sent: true }> {
      const input = { way_in: `https://meet.google.com/${code}`, notes: true };
      const op = ops.get('meetings.join');
      const asked = `${op?.confirm?.describe({ slug, ...input } as never)} It takes notes and tells everybody there that it does.`;
      if (confirm !== asked) return { confirm: asked };
      await invoke('meetings.join', input, true);
      return { sent: true };
    },

    /** The operator's stop on the page: it leaves the meeting, or stops hearing it from this computer. */
    async stop(): Promise<{ stopped: boolean }> {
      const found = await running();
      if (found === undefined) return { stopped: false };
      await invoke(found.inside ? 'meetings.leave' : 'meetings.capture.stop', { id: found.id });
      return { stopped: true };
    },

    /** One question about this meeting, answered to the operator alone; undefined when Cardea is not in it. */
    async ask(question: string): Promise<{ state: string; answer: string | null } | undefined> {
      const found = await running();
      if (found === undefined) return undefined;
      const { state, answer } = await invoke('screen.ask', { id: found.id, question });
      return { state, answer };
    },
  };

  /** Cardea's points on the call screen; none in a process, or a meeting, without one. */
  async function noted(id: string): Promise<PanelView['points']> {
    if (services.screen === undefined) return [];
    const { points, agenda } = await invoke('screen.show', { id });
    return [
      ...points
        .filter((one: { hidden: boolean; text: string | null }) => !one.hidden && one.text !== null)
        .map((one: { text: string }) => ({ kind: 'point', text: one.text })),
      ...agenda
        .filter((one: { text: string | null }) => one.text !== null)
        .map((one: { kind: string; text: string }) => ({
          kind: one.kind === 'agreed' ? 'agreed' : 'open',
          text: one.text,
        })),
    ];
  }
}

// Changes to the setup plan that are on screen but not yet saved (PANT-3515). The page draws the server's draft with
// these laid over it, so a click shows at once, and sends them one at a time in order. A change is kept as what the
// operator did (tick Otto), not as the request, and becomes a request only when its turn comes: a list of who may do
// a role is worked out then, from the draft that already holds every earlier change. Something added gets a
// stand-in id until the server answers with its real one; changes made to it meanwhile follow it.
import type { SetupChatEdit } from '../api/operations';
import type { ChatView, PlanAssistant, PlanRole } from './view';

export type PlanChange =
  | { kind: 'edit'; edit: SetupChatEdit }
  | { kind: 'tick'; role: string; assistant: string; on: boolean }
  | { kind: 'first'; role: string; assistant: string };

export interface Waiting {
  change: PlanChange;
  /** The stand-in id of what this change adds. */
  adds?: string;
}

/** Stand-in id → the real id the server gave it, or null when adding it failed. */
export type Born = Map<string, string | null>;

const STAND_IN = 'new-';
let made = 0;
export const standIn = (): string => `${STAND_IN}${++made}`;
const isStandIn = (id: string): boolean => id.startsWith(STAND_IN);

/** A plan part with the key the page draws it under: a stand-in id keeps its key once the real id comes. */
export type Keyed<T> = T & { key: string };
export interface DrawnChat extends Omit<ChatView, 'assistants' | 'roles'> {
  assistants: Keyed<PlanAssistant>[];
  roles: Keyed<PlanRole>[];
}

/** The id a part has on the server: the real one for a stand-in once known; undefined while not, null if failed. */
export function realId(id: string, born: Born): string | null | undefined {
  if (!isStandIn(id)) return id;
  return born.get(id);
}

function asText(text: string | undefined, before: ChatView['company']): ChatView['company'] {
  if (text === undefined) return before;
  return text === '' ? null : { text, source: 'edited' };
}

function laid(view: DrawnChat, { change, adds }: Waiting, born: Born): DrawnChat {
  const id = (one: string) => realId(one, born) ?? one;
  if (change.kind === 'tick' || change.kind === 'first') {
    const role = id(change.role);
    const who = id(change.assistant);
    return {
      ...view,
      roles: view.roles.map((one) => {
        if (one.id !== role) return one;
        const others = one.assistants.filter((other) => other !== who);
        if (change.kind === 'first') return { ...one, assistants: [who, ...others] };
        return { ...one, assistants: change.on ? [...others, who] : others };
      }),
    };
  }
  const { edit } = change;
  if (edit.what === 'company') return { ...view, company: asText(edit.name, view.company) };
  const target = edit.id === undefined ? undefined : id(edit.id);
  if (edit.what === 'assistant') {
    if (target === undefined) {
      if (adds === undefined) return view;
      return {
        ...view,
        assistants: [...view.assistants, { id: adds, key: adds, name: null, manner: null, character: null }],
      };
    }
    if (edit.remove) {
      return {
        ...view,
        assistants: view.assistants.filter((one) => one.id !== target),
        roles: view.roles.map((role) => ({ ...role, assistants: role.assistants.filter((one) => one !== target) })),
      };
    }
    return {
      ...view,
      assistants: view.assistants.map((one) =>
        one.id === target
          ? {
              ...one,
              name: asText(edit.name, one.name),
              manner: asText(edit.manner, one.manner),
              character: asText(edit.character, one.character),
            }
          : one,
      ),
    };
  }
  if (target === undefined) {
    if (adds === undefined) return view;
    return {
      ...view,
      roles: [...view.roles, { id: adds, key: adds, kind: null, kindSource: null, job: null, assistants: [] }],
    };
  }
  if (edit.remove) return { ...view, roles: view.roles.filter((one) => one.id !== target) };
  return {
    ...view,
    roles: view.roles.map((one) =>
      one.id === target
        ? {
            ...one,
            ...(edit.kind === undefined ? {} : { kind: edit.kind, kindSource: 'edited' as const }),
            job: asText(edit.job, one.job),
          }
        : one,
    ),
  };
}

/** The draft as the page draws it: what the server holds with every waiting change laid over it, in order. */
export function drawn(server: ChatView, waiting: readonly Waiting[], born: Born): DrawnChat {
  const keyOf = new Map<string, string>();
  for (const [stand, real] of born) if (real !== null) keyOf.set(real, stand);
  const start: DrawnChat = {
    ...server,
    assistants: server.assistants.map((one) => ({ ...one, key: keyOf.get(one.id) ?? one.id })),
    roles: server.roles.map((one) => ({ ...one, key: keyOf.get(one.id) ?? one.id })),
  };
  return waiting.reduce((view, one) => laid(view, one, born), start);
}

/**
 * The request for the change whose turn it is, worked out from the draft the server holds now (which holds every
 * earlier change). Null when there is nothing left to send: what it was about is gone, or adding it failed.
 */
export function requestFor({ change }: Waiting, server: ChatView, born: Born): SetupChatEdit | null {
  if (change.kind === 'edit') {
    const { edit } = change;
    if (edit.id === undefined) return edit;
    const id = realId(edit.id, born);
    return id === null || id === undefined ? null : { ...edit, id };
  }
  const role = realId(change.role, born);
  const who = realId(change.assistant, born);
  const held = server.roles.find((one) => one.id === role);
  if (held === undefined || who === null || who === undefined) return null;
  if (!server.assistants.some((one) => one.id === who)) return null;
  const others = held.assistants.filter((other) => other !== who);
  const next = change.kind === 'first' ? [who, ...others] : change.on ? [...others, who] : others;
  if (next.join() === held.assistants.join()) return null;
  return { what: 'role', id: held.id, assistants: next };
}

/** The real id of what an add made: the server puts a new part last. */
export function addedId(change: PlanChange, answer: ChatView): string | null {
  if (change.kind !== 'edit') return null;
  const list = change.edit.what === 'assistant' ? answer.assistants : answer.roles;
  return list.at(-1)?.id ?? null;
}

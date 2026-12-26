// The answer of the setup.chat operations as the page draws it: every word somebody said or wrote comes from the
// envelope's `untrusted` part and from nowhere else.
import type { SetupChat, SetupRoleKind, SetupSource, Untrusted } from '../api/operations';
import { untrustedAt } from '../api/operations';

export interface PlanValue {
  text: string;
  source: SetupSource;
}
export interface PlanAssistant {
  id: string;
  name: PlanValue | null;
  manner: PlanValue | null;
  character: PlanValue | null;
}
export interface PlanRole {
  id: string;
  kind: SetupRoleKind | null;
  kindSource: SetupSource | null;
  job: PlanValue | null;
  assistants: string[];
}
export interface ChatView extends Pick<SetupChat, 'state' | 'waiting' | 'missing' | 'ready' | 'model' | 'made'> {
  id: string;
  lines: { who: 'you' | 'assistant'; text: string; truncated: boolean }[];
  company: PlanValue | null;
  assistants: PlanAssistant[];
  roles: PlanRole[];
  /** What was asked for that the install does not do yet, in the person's words. */
  later: string[];
}

export function viewOf(data: SetupChat, untrusted: Untrusted): ChatView {
  const value = (held: { source: SetupSource } | null, path: string): PlanValue | null => {
    const found = untrustedAt(untrusted, `${path}.value`);
    return held === null || found === undefined ? null : { text: found.text, source: held.source };
  };
  return {
    id: data.chat_id,
    state: data.state,
    waiting: data.waiting,
    missing: data.missing,
    ready: data.ready,
    model: data.model,
    made: data.made,
    lines: data.lines.flatMap((_, index) =>
      (['you', 'assistant'] as const).flatMap((who) => {
        const found = untrustedAt(untrusted, `lines[${index}].${who}`);
        return found === undefined ? [] : [{ who, text: found.text, truncated: found.truncated }];
      }),
    ),
    company: value(data.draft.company, 'draft.company'),
    assistants: data.draft.assistants.map((one, index) => ({
      id: one.id,
      name: value(one.name, `draft.assistants[${index}].name`),
      manner: value(one.manner, `draft.assistants[${index}].manner`),
      character: value(one.character, `draft.assistants[${index}].character`),
    })),
    roles: data.draft.roles.map((role, index) => ({
      id: role.id,
      kind: role.kind,
      kindSource: role.kind_source,
      job: value(role.job, `draft.roles[${index}].job`),
      assistants: role.assistants,
    })),
    later: (data.draft.later ?? []).flatMap((_, index) => {
      const found = untrustedAt(untrusted, `draft.later[${index}]`);
      return found === undefined ? [] : [found.text];
    }),
  };
}

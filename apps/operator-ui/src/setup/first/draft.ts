// The one receptionist the first five minutes suggest (PANT-3527), drafted through the setup chat's own edits so
// the server holds it, and a copy of it for another role or another assistant. Needs no model.
import type { CallResult, OperationsClient } from '../../api/client';
import type { SetupChat, SetupChatEdit, SetupRoleKind } from '../../api/operations';
import { personOf } from '../../app/whom';
import { type ChatView, viewOf } from '../view';

export const FIRST_NAME = 'Ada';
export const SECOND_NAME = 'Sam';
export const FIRST_MANNER = 'Warm and brief';

export const ROLE_WORDS: Record<SetupRoleKind, string> = {
  'external-receptionist': 'Receptionist',
  'general-screener': 'Call screener',
  sales: 'Sales',
  'internal-assistant': 'Team assistant',
};

export function jobOf(kind: SetupRoleKind, company: string): string {
  // A person is spoken of by name, or as "me" without one (PANT-4260).
  const person = personOf(company);
  const who = (person === undefined ? company.trim().slice(0, 60) : person || 'me') || 'us';
  if (person !== undefined && kind === 'internal-assistant') return `Help ${who} with questions, and take notes.`;
  if (person !== undefined && kind === 'sales')
    return `Hear out people who want something from ${who}, and take a message.`;
  switch (kind) {
    case 'sales':
      return `Talk with people who want to buy from ${who}, answer what they ask and book them in.`;
    case 'general-screener':
      return `Screen calls for ${who}: put through who should get through and take a message from the rest.`;
    case 'internal-assistant':
      return `Help the team of ${who} with questions about the company.`;
    default:
      return `Answer people who call ${who}: help them, or take a message.`;
  }
}

const shown = (result: CallResult<SetupChat>): ChatView | null =>
  result.kind === 'done' ? viewOf(result.data, result.untrusted) : null;

/** Adds the company, one assistant and one role it does to an empty draft; a draft with an assistant stays. */
export async function suggest(
  client: OperationsClient,
  chat: ChatView,
  wanted: { company: string; name?: string; manner?: string; kind?: SetupRoleKind },
): Promise<ChatView> {
  if (chat.state !== 'open' || chat.assistants.length > 0) return chat;
  let view = chat;
  const edit = async (change: SetupChatEdit) => {
    const next = shown(await client.call('setup.chat.edit', { chat_id: view.id, ...change }));
    if (next) view = next;
  };
  if (wanted.company.trim() && view.company === null)
    await edit({ what: 'company', name: wanted.company.trim().slice(0, 60) });
  await edit({ what: 'assistant', name: wanted.name ?? FIRST_NAME, manner: wanted.manner ?? FIRST_MANNER });
  const assistant = view.assistants[0]?.id;
  const kind = wanted.kind ?? 'external-receptionist';
  await edit({
    what: 'role',
    kind,
    job: jobOf(kind, wanted.company),
    ...(assistant ? { assistants: [assistant] } : {}),
  });
  return view;
}

/** A new draft copied from a made one: the same company, and the same assistant or a second one, for a role. */
export async function copyOf(
  client: OperationsClient,
  from: ChatView,
  change: { kind?: SetupRoleKind; another?: boolean },
): Promise<ChatView | null> {
  const fresh = shown(await client.call('setup.chat.start', { fresh: true }));
  if (fresh === null) return null;
  const first = from.assistants[0];
  return suggest(client, fresh, {
    company: from.company?.text ?? '',
    name: change.another ? SECOND_NAME : (first?.name?.text ?? FIRST_NAME),
    manner: first?.manner?.text ?? FIRST_MANNER,
    kind: change.kind ?? from.roles[0]?.kind ?? 'external-receptionist',
  });
}

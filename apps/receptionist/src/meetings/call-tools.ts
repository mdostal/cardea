import type { Stance } from './behaviour/stance.js';

export const tools = [
  'leave',
  'end_for_all',
  'remove_person',
  'remove_recorders',
  'send_chat',
  'take_note',
  'book',
  'forward',
  'take_message',
] as const;
export type Tool = (typeof tools)[number];
export type Incident = 'disruption' | 'overstay';
export type RoomResult = 'empty' | 'not_confirmed';
export type ToolAction = 'end_for_all' | 'remove_person' | 'remove_recorders' | Incident;
export interface ToolRequest {
  id: string;
  action: ToolAction;
  person?: string | undefined;
}
export const confirmation = (slug: string, input: ToolRequest) =>
  `Run ${input.action} in meeting ${input.id} of ${slug}${input.person ? ' for the selected display name' : ''}?`;
export type ToolResult = 'warned' | 'removed' | 'unavailable' | 'ended' | 'cleared';
export const validRules = (rules: string) =>
  rules === 'default' ||
  (rules.length <= 2048 &&
    rules
      .split(',')
      .every(
        (rule) =>
          /^(?:(?:host|meeting|screen|notes|@[a-zA-Z0-9_.:-]{1,128})\/)?[a-z_]+=(?:on|off)$/.test(rule) &&
          tools.some((tool) => tool !== 'leave' && tool === rule.split('=')[0]?.split('/').at(-1)),
      ));
export function permissions(rules: string, kind: () => Stance, id: string) {
  const values = new Map(
    rules.split(',').map((rule) => {
      const [key, value] = rule.split('=');
      return [key, value === 'on'] as const;
    }),
  );
  return (tool: Tool) =>
    tool === 'leave' || (values.get(`@${id}/${tool}`) ?? values.get(`${kind()}/${tool}`) ?? values.get(tool) ?? true);
}

// Only trusted observations enter here. Never infer an incident from captions, names or a model decision.
export function moderator(
  allowed: () => Promise<boolean>,
  say: (line: string) => Promise<void>,
  remove: (person: string) => Promise<void>,
  record: (reason: string) => void,
) {
  const warned = new Map<string, Incident>();
  let busy = false;
  return async (person: string, reason: Incident): Promise<ToolResult> => {
    if (busy) return 'unavailable';
    busy = true;
    try {
      if (!(await allowed())) return 'unavailable';
      if (warned.get(person) !== reason) {
        await say(
          reason === 'disruption'
            ? 'Please stop disrupting the meeting or I will remove you.'
            : 'Your time has ended. Please leave now or I will remove you.',
        );
        warned.set(person, reason);
        record(`warned_${reason}`);
        return 'warned';
      }
      await say(
        reason === 'disruption'
          ? 'I am removing the participant for continued disruption.'
          : 'I am removing the participant for staying past their time.',
      );
      if (!(await allowed())) return 'unavailable';
      await remove(person);
      warned.delete(person);
      record(`removed_${reason}`);
      return 'removed';
    } finally {
      busy = false;
    }
  };
}

export async function closeRoom(room: {
  end(): Promise<boolean>;
  recorders(): Promise<void>;
  leave(): Promise<void>;
  empty(): Promise<boolean>;
}): Promise<RoomResult> {
  if (!(await room.end().catch(() => false))) {
    await room.recorders().catch(() => {});
    await room.leave().catch(() => {});
  }
  return (await room.empty().catch(() => false)) ? 'empty' : 'not_confirmed';
}

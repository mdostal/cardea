import { z } from 'zod';

// Grants and entries reference immutable ids. Renaming a display name cannot transfer access.
export const levelId = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,39}$/)
  .refine((id) => id !== 'none');
export const grants = z
  .array(levelId)
  .max(64)
  .refine((ids) => new Set(ids).size === ids.length);
export const levelSchema = z.strictObject({
  id: levelId,
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[\p{L}\p{N} _-]+$/u),
  kind: z.enum(['sayable', 'judgement', 'private']),
  per_contact: z.boolean().default(false),
});
export type KnowledgeLevel = z.infer<typeof levelSchema>;
export const defaults: readonly KnowledgeLevel[] = [
  { id: 'public', name: 'public', kind: 'sayable', per_contact: false },
  { id: 'role', name: 'role', kind: 'judgement', per_contact: true },
  { id: 'receptionist', name: 'receptionist', kind: 'judgement', per_contact: false },
  { id: 'private', name: 'private', kind: 'private', per_contact: false },
];

export function catalogue(raw?: string): readonly KnowledgeLevel[] {
  if (raw === undefined) return defaults;
  const levels = z.array(levelSchema).max(64).parse(JSON.parse(raw));
  if (
    new Set(levels.map((l) => l.id)).size !== levels.length ||
    new Set(levels.map((l) => l.name)).size !== levels.length ||
    !preservesLevels(defaults, levels)
  )
    throw new Error('Invalid knowledge levels');
  return levels;
}

export function preservesLevels(previous: readonly KnowledgeLevel[], next: readonly KnowledgeLevel[]): boolean {
  return previous.every((old) =>
    next.some((l) => l.id === old.id && l.kind === old.kind && l.per_contact === old.per_contact),
  );
}

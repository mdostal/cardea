// Assistants (who) and roles (what), kept apart (PANT-3333, D108).
//
// A role is a receptionist: its audience, job, knowledge levels, permissions, rules and memory, behind the
// walls of D10, D58 and D103. An assistant is only a name and a manner: the name callers hear, a personality
// and, optionally, the character of a receptionist whose installed character it wears. One assistant may hold
// several roles; each role has one default assistant and may allow others. Which pair answers is fixed per
// call by what brought the call (a line, an invitation, a desk rule) and never by what the caller says.
import { z } from 'zod';
import { stripControl } from '../screening/config.js';
import { SCREENING_CAPS } from '../screening/index.js';
import { parseSlug, type Slug } from '../store/slug.js';

/** Who a role serves: people outside, or the team only. */
export const ROLE_AUDIENCES = ['outside', 'inside'] as const;
export type RoleAudience = (typeof ROLE_AUDIENCES)[number];

export const ASSISTANT_CAPS = Object.freeze({
  name: SCREENING_CAPS.receptionistName,
  tone: SCREENING_CAPS.personaTone,
  bio: SCREENING_CAPS.personaBio,
  allowed: 16,
});

const SINGLE_LINE = /^[^\p{Cc}]+$/u;

const operatorText = (max: number) =>
  z
    .string()
    .transform(stripControl)
    .pipe(z.string().min(1, 'must not be empty').max(max, `at most ${max} characters`));

/** An assistant or role slug, checked by parseSlug. */
export const assistantSlugField = z.string().transform((value, ctx): Slug => {
  const parsed = parseSlug(value);
  if (!parsed.ok) {
    ctx.addIssue({ code: 'custom', message: parsed.reason });
    return z.NEVER;
  }
  return parsed.slug;
});

/** The name callers hear: one line, at most 60 characters. */
export const assistantNameField = z
  .string()
  .trim()
  .min(1, 'name is empty; pass the name callers hear')
  .max(ASSISTANT_CAPS.name, `name is at most ${ASSISTANT_CAPS.name} characters`)
  .regex(SINGLE_LINE, 'name must be on one line');

/** How the assistant sounds: its tone and a short bio. The role's job is not here. */
export const personalitySchema = z.strictObject({
  tone: operatorText(ASSISTANT_CAPS.tone).optional(),
  bio: operatorText(ASSISTANT_CAPS.bio).optional(),
});
export type Personality = z.infer<typeof personalitySchema>;

export interface Assistant {
  slug: string;
  /** The name callers hear. */
  name: string;
  personality: Personality;
  /** The receptionist whose installed character (look, voice, manner) it wears; null wears none. */
  characterOf: string | null;
  /**
   * True for a receptionist's own name and character before any pairing is stored: the assistant every
   * existing receptionist has, locked to it. Nothing is written for it until the operator changes it.
   */
  derived: boolean;
}

export interface RolePairing {
  /** The receptionist slug: the role. */
  role: string;
  audience: RoleAudience;
  /** The assistant used when what brought the call names none. */
  defaultAssistant: string;
  /** Other assistants this role allows; the default is always allowed. */
  allowed: string[];
  /** True while nothing is stored: the receptionist's own assistant, locked to it, audience outside. */
  derived: boolean;
}

/** The three ready-made roles (PANT-3333). Each is a receptionist set up with this audience and level. */
export const ROLE_TEMPLATES = Object.freeze([
  {
    id: 'external-receptionist',
    title: 'External receptionist',
    audience: 'outside',
    knowledge: 'public',
    description: 'Answers people outside with the public information.',
  },
  {
    id: 'general-screener',
    title: 'General screener',
    audience: 'outside',
    knowledge: 'base',
    description: 'Screens people outside with the base information only.',
  },
  {
    id: 'internal-assistant',
    title: 'Internal assistant',
    audience: 'inside',
    knowledge: 'private',
    description: 'Serves the team only; may read information that must not leave.',
  },
] as const satisfies readonly {
  id: string;
  title: string;
  audience: RoleAudience;
  knowledge: string;
  description: string;
}[]);

/** The assistants a role may use: its default first, then the others it allows, each once. */
export function allowedAssistants(pairing: Pick<RolePairing, 'defaultAssistant' | 'allowed'>): string[] {
  return [...new Set([pairing.defaultAssistant, ...pairing.allowed])];
}

export type PairingResolution =
  | { assistant: string; refused: false }
  /** The requested assistant is not one this role allows: the call goes on with the role's default. */
  | { assistant: string; refused: true; requested: string };

/**
 * The assistant that answers a call for this role. `requested` comes only from what brought the call (the
 * line, the invitation, the desk rule); a pairing outside the role's list is refused and the default answers.
 */
export function resolvePairing(pairing: RolePairing, requested?: string): PairingResolution {
  if (requested === undefined || requested === pairing.defaultAssistant) {
    return { assistant: pairing.defaultAssistant, refused: false };
  }
  if (pairing.allowed.includes(requested)) return { assistant: requested, refused: false };
  return { assistant: pairing.defaultAssistant, refused: true, requested };
}

/**
 * The assistants that would hold both an outside and an inside role once `next` replaces the stored pairing
 * of its role, limited to the assistants `next` names. Non-empty means the change needs the warning and a
 * person at the terminal (D41): the same name and manner would then answer on both sides of the wall.
 */
export function wallCrossings(next: RolePairing, all: readonly RolePairing[]): string[] {
  const pairings = [...all.filter((p) => p.role !== next.role), next];
  const holders = new Map<string, Set<RoleAudience>>();
  for (const pairing of pairings) {
    for (const assistant of allowedAssistants(pairing)) {
      const sides = holders.get(assistant) ?? new Set<RoleAudience>();
      sides.add(pairing.audience);
      holders.set(assistant, sides);
    }
  }
  return allowedAssistants(next).filter((assistant) => holders.get(assistant)?.size === 2);
}

/** The warning shown before a pairing change that puts one assistant on both sides of the wall. */
export function wallWarning(role: string, crossings: readonly string[]): string {
  return `Assistant ${crossings.join(', ')} would answer for ${role} and for a role that serves the team. It reads nothing internal on an outside call and never says it holds other roles, but callers on both sides hear the same name and manner.`;
}

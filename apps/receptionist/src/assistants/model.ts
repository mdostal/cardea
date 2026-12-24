// Assistants (who) and roles (what), kept apart (PANT-3333, D108).
//
// A role is a receptionist: its audience, job, knowledge levels, permissions, rules and memory, behind the
// walls of D10, D58 and D103. An assistant is only a name and a manner: the name callers hear, a personality
// and, optionally, a character from the install's library that it wears (PANT-3378). One assistant may hold
// several roles; each role has one default assistant and may allow others. Which pair answers is fixed per
// call by what brought the call (a line, an invitation, a desk rule) and never by what the caller says.
import { z } from 'zod';
import type { CharacterVoice } from '../character/format.js';
import { CHARACTER_ID_PATTERN } from '../character/library.js';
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
  /** The name a meeting shows, as `meetings.display_name` allows. */
  meetingName: 120,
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

/** A character id in the install's library: `default`, or `chr_` and 16 hex digits (PANT-3378). */
export const characterIdField = z
  .string()
  .regex(CHARACTER_ID_PATTERN, 'not a character id; cardea character list shows them');

/** The name callers hear: one line, at most 60 characters. */
export const assistantNameField = z
  .string()
  .trim()
  .min(1, 'name is empty; pass the name callers hear')
  .max(ASSISTANT_CAPS.name, `name is at most ${ASSISTANT_CAPS.name} characters`)
  .regex(SINGLE_LINE, 'name must be on one line');

/** The name a meeting shows for the assistant, as written: one line, at most 120 characters (PANT-3338). */
export const meetingNameField = z
  .string()
  .trim()
  .min(1, 'meeting name is empty')
  .max(ASSISTANT_CAPS.meetingName, `meeting name is at most ${ASSISTANT_CAPS.meetingName} characters`)
  .regex(SINGLE_LINE, 'meeting name must be on one line');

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
  /** The id of the library character (look, voice, manner) it wears; null wears none. */
  character: string | null;
  /**
   * Its own voice (PANT-3338): the speech provider, model, voice and speaking style, in the character voice
   * format. Absent: the voice of the character it wears, or the role's speech settings when it wears none.
   */
  voice?: CharacterVoice;
  /** The name a meeting shows, as written (PANT-3338). Absent: its name followed by "(AI assistant)". */
  meetingName?: string;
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
    about: 'Answers people outside with the public information.',
  },
  {
    id: 'general-screener',
    title: 'General screener',
    audience: 'outside',
    knowledge: 'base',
    about: 'Screens people outside with the base information only.',
  },
  {
    id: 'sales',
    title: 'Sales',
    audience: 'outside',
    knowledge: 'public',
    about:
      'Talks with people outside about the work on offer; reads the background you clear for them, and nothing internal.',
  },
  {
    id: 'internal-assistant',
    title: 'Internal assistant',
    audience: 'inside',
    knowledge: 'private',
    about: 'Serves the team only; may read information that must not leave.',
  },
] as const satisfies readonly {
  id: string;
  title: string;
  audience: RoleAudience;
  knowledge: string;
  about: string;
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
  return `With this change to ${role}, assistant ${crossings.join(', ')} would answer both for people outside and for the team. It reads nothing internal on an outside call and never says it holds other roles, but callers on both sides hear the same name and manner.`;
}

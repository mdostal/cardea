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
  /** The largest weight one assistant may have in a role's mix (PANT-3359). */
  weight: 100,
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
  /**
   * How the assistant of a call is picked when what brought it names none (PANT-3359). Absent: the default
   * answers every call. Set: the assistants weighted here share the calls by weight.
   */
  mix?: RoleMix;
}

/** A role's mix (PANT-3359): which allowed assistants share its calls, and how often. */
export interface RoleMix {
  /** Assistant slug to weight (1 to 100). Every assistant named is on the role's list. */
  weights: Record<string, number>;
  /** True (the default): a person who calls again meets the assistant they met before. False varies it. */
  keepPerContact: boolean;
  /**
   * How often the mix picks (PANT-3532): for each call, by chance and weight (absent), or once a week, each in turn
   * for as many weeks as its weight.
   */
  turn?: 'week';
}

/** How a call's assistant was picked, as the call record keeps it (PANT-3359). */
export const ASSISTANT_FROM = ['default', 'requested', 'mix', 'returning'] as const;
export type AssistantFrom = (typeof ASSISTANT_FROM)[number];

/** True when the pick came from the role's mix: a fresh pick by weight, or a returning person's earlier one. */
export const fromMix = (from: AssistantFrom): boolean => from === 'mix' || from === 'returning';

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

/** Why a mix cannot be stored for this pairing, or null when it can (PANT-3359). */
export function mixProblem(pairing: Pick<RolePairing, 'defaultAssistant' | 'allowed' | 'mix'>): string | null {
  if (pairing.mix === undefined) return null;
  const allowed = new Set(allowedAssistants(pairing));
  const entries = Object.entries(pairing.mix.weights);
  if (entries.length === 0) return 'a mix needs at least one assistant with a weight';
  for (const [assistant, weight] of entries) {
    if (!allowed.has(assistant)) {
      return `assistant ${assistant} is not on this role's list; allow it before giving it a weight`;
    }
    if (!Number.isInteger(weight) || weight < 1 || weight > ASSISTANT_CAPS.weight) {
      return `the weight of ${assistant} must be a whole number from 1 to ${ASSISTANT_CAPS.weight}`;
    }
  }
  return null;
}

/** A pseudo-random number in [0, 1), the same for the same seed: for tests and replays. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One assistant from `weights`, by weight, with `random` in [0, 1). Assistants are taken in slug order. */
export function pickByWeight(weights: Record<string, number>, random: () => number): string | undefined {
  const entries = Object.entries(weights)
    .filter(([, weight]) => weight > 0)
    .sort(([a], [b]) => a.localeCompare(b));
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  if (total <= 0) return undefined;
  let point = random() * total;
  for (const [assistant, weight] of entries) {
    if (point < weight) return assistant;
    point -= weight;
  }
  return entries[entries.length - 1]?.[0];
}

/** The number of the week `now` is in, Monday first, in this computer's time zone. */
export function weekNumber(now: number): number {
  const at = new Date(now);
  // 1 January 1970 was a Thursday, so the Monday before it is day -3.
  return Math.floor((Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / 86_400_000 + 3) / 7);
}

/** The assistant whose week it is: in slug order, each for as many weeks as its weight (PANT-3532). */
export function pickByWeek(weights: Record<string, number>, now: number): string | undefined {
  const total = Object.values(weights).reduce((sum, weight) => sum + Math.max(0, weight), 0);
  if (total <= 0) return undefined;
  const turn = ((weekNumber(now) % total) + total) % total;
  return pickByWeight(weights, () => (turn + 0.5) / total);
}

export interface CallPick {
  assistant: string;
  from: AssistantFrom;
  /** Set when what brought the call asked for an assistant the role does not allow. */
  refused?: string;
}

/**
 * The assistant of one call of a role, before the first word (PANT-3359). An allowed assistant named by what
 * brought the call wins; one the role does not allow is refused and the default answers. Otherwise a role without a mix answers with its default; a role with one gives a person
 * the assistant they met before (`kept`, while it is still in the mix and the role keeps it per contact), and
 * anyone else one picked by weight. `random` is in [0, 1).
 */
export function pickAssistant(
  pairing: RolePairing,
  opts: { requested?: string; kept?: string; random: () => number; now?: number },
): CallPick {
  const resolved = resolvePairing(pairing, opts.requested);
  // A pairing outside the role's list is refused and the default answers, mix or not (D108).
  if (resolved.refused) return { assistant: resolved.assistant, from: 'default', refused: resolved.requested };
  if (opts.requested !== undefined) return { assistant: resolved.assistant, from: 'requested' };
  const mix = pairing.mix;
  if (mix === undefined || mixProblem(pairing) !== null)
    return { assistant: pairing.defaultAssistant, from: 'default' };
  if (mix.keepPerContact && opts.kept !== undefined && (mix.weights[opts.kept] ?? 0) > 0) {
    return { assistant: opts.kept, from: 'returning' };
  }
  const picked =
    mix.turn === 'week' ? pickByWeek(mix.weights, opts.now ?? Date.now()) : pickByWeight(mix.weights, opts.random);
  return { assistant: picked ?? pairing.defaultAssistant, from: 'mix' };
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

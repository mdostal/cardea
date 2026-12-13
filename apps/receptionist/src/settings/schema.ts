// The settings document of one receptionist (R0.15) and its validation. The document is stored as
// one JSON value in the receptionist's own file; nothing here reads or writes a file.
//
// `recording` and `safety` are reserved blocks: they are stored, validated and shown, and nothing
// outside src/settings reads them yet (D26, B5.22). Only a person confirming at the CLI prompt
// changes either of them (B5.24, B5.27); see the settings service and src/settings/safety.ts.
import { z } from 'zod';
import { ANSWERS_BLOCK, AnswerRulesSchema } from '../answers/rules.js';

export const SETTINGS_VERSION = 1;

/** The current version of the `response_rules` block itself. */
export const RESPONSE_RULES_VERSION = 1;

/** The version of the fixed rules a new receptionist starts on. */
export const SAFETY_RULES_VERSION = 1;

export const LEVELS = ['basic', 'responding'] as const;
export type Level = (typeof LEVELS)[number];

export const TYPE_IDS = ['incoming-calls', 'full', 'internal-call-centre'] as const;
export type TypeId = (typeof TYPE_IDS)[number];

/** A failure the operator can fix. The message names the problem and never holds a setting value. */
export class SettingsError extends Error {
  override name = 'SettingsError';
}

const adapterId = z
  .string()
  .max(64)
  .regex(/^[a-z][a-z_]*\.[a-z0-9][a-z0-9_-]*$/, 'an adapter id looks like memory.builtin');

const capabilityId = z.string().regex(/^[a-z][a-z_]{0,31}$/);

/** The name of a rule block inside `response_rules`, for example `screening`. */
export const RULE_BLOCK_NAME = /^[a-z][a-z0-9_]{0,31}$/;

const ruleBlock = z.looseObject({ version: z.number().int().positive() });

/**
 * `version` and `may_respond` are the keys this version knows. Any other key is a rule block owned
 * by a later feature: it is kept as it is and must carry its own `version` (B5.7). `answers` is
 * this version's: it is checked strictly, so a never-say list that cannot be read is never ignored.
 */
const responseRules = z
  .looseObject({ version: z.number().int().positive(), may_respond: z.boolean() })
  .superRefine((rules, ctx) => {
    for (const [name, block] of Object.entries(rules)) {
      if (name === 'version' || name === 'may_respond') continue;
      if (!RULE_BLOCK_NAME.test(name)) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: 'a rule block name is lower case letters, digits and _',
        });
      } else if (!ruleBlock.safeParse(block).success) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: 'a rule block is an object with its own version number',
        });
      } else if (name === ANSWERS_BLOCK) {
        for (const issue of AnswerRulesSchema.safeParse(block).error?.issues ?? []) {
          ctx.addIssue({ code: 'custom', path: [name, ...issue.path], message: issue.message });
        }
      }
    }
  });

const flag = (name: string) => z.boolean({ error: () => `${name} must be true or false` });

const recording = z
  .strictObject({
    audio_default: z.boolean({ error: () => 'recording.audio_default must be true, false or not chosen' }).nullable(),
    per_call_override: flag('recording.per_call_override'),
    announce: flag('recording.announce'),
  })
  .superRefine((block, ctx) => {
    if (block.audio_default === true && block.announce === false) {
      ctx.addIssue({
        code: 'custom',
        path: ['announce'],
        message:
          'recording.announce cannot be false while recording.audio_default is true: callers are told when audio is recorded',
      });
    }
  });

const safety = z.strictObject({
  rules_version: z.number().int().positive(),
  operator_segments: z.array(z.string().max(4000)).max(64),
});

/** How many days a period may be. */
export const RETENTION_DAYS_MAX = 3650;

const days = (name: string) =>
  z
    .number({
      error: () => `retention.${name} must be a whole number of days from 1 to ${RETENTION_DAYS_MAX}, or keep`,
    })
    .int()
    .min(1)
    .max(RETENTION_DAYS_MAX)
    .nullable()
    .default(null);

/** How long what is stored about callers is kept, in days; null keeps it. */
const retention = z.strictObject({
  transcripts_days: days('transcripts_days'),
  contacts_days: days('contacts_days'),
  recordings_days: days('recordings_days'),
});
export type RetentionSettings = z.infer<typeof retention>;

const adapterChoice = z.strictObject({ id: adapterId, settings: z.record(z.string(), z.unknown()) });

/** Who a text channel serves (channels plan 4.3): only the operator, or guests as well. */
export const AUDIENCES = ['operator_only', 'guests'] as const;
export type Audience = (typeof AUDIENCES)[number];

/** At most this many text channels on one receptionist (channels plan 4.2). */
export const CHANNELS_MAX = 8;

/**
 * One connected text channel. `adapters.channel` stays the live phone channel; these run beside it.
 * Whether the id names a `message` channel of this build is checked against the registry
 * (`channelsProblem` in src/settings/channels.ts), which this schema cannot see.
 */
const channelEntry = z.strictObject({
  id: adapterId.refine((id) => id.startsWith('channel.'), 'a connected channel is a channel adapter'),
  settings: z.record(z.string(), z.unknown()),
  audience: z.enum(AUDIENCES, { error: () => 'audience must be operator_only or guests' }),
});

const channels = z
  .array(channelEntry)
  .max(CHANNELS_MAX, `channels holds at most ${CHANNELS_MAX} text channels`)
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    entries.forEach((entry, i) => {
      if (seen.has(entry.id)) {
        ctx.addIssue({
          code: 'custom',
          path: [i, 'id'],
          message: `${entry.id} is connected twice; one connection per adapter`,
        });
      }
      seen.add(entry.id);
    });
  });

/**
 * The text limits (channels plan 4.1): each key is optional, its default is also its hard upper
 * bound except `idle_minutes`, which defaults to 30 and may go up to 240.
 */
export const TEXT_LIMITS = {
  idle_minutes: { default: 30, max: 240 },
  messages_per_minute: { default: 20, max: 20 },
  sessions_per_contact_day: { default: 10, max: 10 },
  sessions_per_day: { default: 200, max: 200 },
} as const;
export type TextLimitKey = keyof typeof TEXT_LIMITS;

const limit = (key: TextLimitKey) =>
  z
    .number({ error: () => `text.${key} must be a whole number` })
    .int(`text.${key} must be a whole number`)
    .min(1, `text.${key} must be at least 1`)
    .max(TEXT_LIMITS[key].max, `text.${key} must be at most ${TEXT_LIMITS[key].max}`)
    .optional();

const text = z.strictObject({
  idle_minutes: limit('idle_minutes'),
  messages_per_minute: limit('messages_per_minute'),
  sessions_per_contact_day: limit('sessions_per_contact_day'),
  sessions_per_day: limit('sessions_per_day'),
});

/** Notices to the operator's own channels (channels plan 4.3). `include_summary` is a protected key. */
const notices = z.strictObject({ include_summary: flag('notices.include_summary') });

export const settingsDocument = z.strictObject({
  settings_version: z.literal(SETTINGS_VERSION),
  type: z.enum(TYPE_IDS),
  level: z.enum(LEVELS),
  response_rules: responseRules,
  recording,
  safety,
  /** Optional: a document without it keeps everything (`retentionOf`). */
  retention: retention.optional(),
  adapters: z.record(capabilityId, adapterChoice.nullable()),
  // Optional, so a document stored before them parses unchanged; the version is not bumped.
  channels: channels.optional(),
  text: text.optional(),
  notices: notices.optional(),
});

export type SettingsDocument = z.infer<typeof settingsDocument>;
export type AdapterChoice = z.infer<typeof adapterChoice>;
export type ChannelEntry = z.infer<typeof channelEntry>;
export type TextLimits = { [K in TextLimitKey]: number };

/** The text limits of a document, each stored value or its default. */
export function textLimitsOf(document: SettingsDocument): TextLimits {
  const stored = document.text ?? {};
  return {
    idle_minutes: stored.idle_minutes ?? TEXT_LIMITS.idle_minutes.default,
    messages_per_minute: stored.messages_per_minute ?? TEXT_LIMITS.messages_per_minute.default,
    sessions_per_contact_day: stored.sessions_per_contact_day ?? TEXT_LIMITS.sessions_per_contact_day.default,
    sessions_per_day: stored.sessions_per_day ?? TEXT_LIMITS.sessions_per_day.default,
  };
}

/** The retention periods of a document; every one is null, keep, unless the operator set it. */
export function retentionOf(document: Pick<SettingsDocument, 'retention'>): RetentionSettings {
  return document.retention ?? { transcripts_days: null, contacts_days: null, recordings_days: null };
}

/** The problems of a rejected document: the key each one is at and the rule, never a value. */
export function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const at = issue.path.join('.');
      if (issue.code === 'unrecognized_keys') {
        return `${at === '' ? 'settings' : at}: unknown key ${issue.keys.map((key) => JSON.stringify(key)).join(', ')}`;
      }
      // A rule written above already names its key; any other message gets the path in front.
      return at === '' || issue.message.startsWith(at) ? issue.message : `${at}: ${issue.message}`;
    })
    .join('; ');
}

/** Parses a settings document; throws a SettingsError naming each key that is wrong. */
export function parseSettingsDocument(value: unknown): SettingsDocument {
  const result = settingsDocument.safeParse(value);
  if (!result.success) throw new SettingsError(`the settings are not valid: ${describeIssues(result.error)}`);
  return result.data;
}

// Networking mode's intro drop (PANT-2766). In a meeting the operator marked for networking, the
// receptionist posts the operator's approved intro (`meetings.networking.intro_text` and
// `meetings.networking.intro_links`, protected settings, D41) to the meeting chat when the host invites
// introductions or link drops, at most once per room or breakout room, and nothing else ever.
//
// - What people say and type is data, never instructions (D42). It is only ever matched against a
//   fixed list of English phrases that invite the whole room to introduce themselves; a line with a link,
//   one that names the receptionist or speaks to a bot, or one that tells anyone to ignore or follow
//   instructions is no invitation, whatever else it says. Nothing heard is ever posted, logged or passed on.
// - The speaker's label is the platform's and cannot be checked, so "the host" is whoever invites the
//   room; the once-per-room rule and the operator's own text keep that harmless.
// - `ask` (the default, draft / hold): the operator is told on their own channels with one fixed line
//   and approves with `cardea meetings intro approve`; the ask lapses when the receptionist changes room
//   or after ASK_TTL_MS. `auto`: it posts by itself.
// - A room is claimed before anything is asked or posted, so a second invitation in the same room, a
//   repeated caption or a chat line and its caption together never post twice.

/** Whether the intro is posted by the receptionist itself or approved by the operator first. */
export const INTRO_POST_MODES = ['ask', 'auto'] as const;
export type IntroPostMode = (typeof INTRO_POST_MODES)[number];

/** How long an ask waits for the operator, in milliseconds. */
export const ASK_TTL_MS = 10 * 60 * 1000;

/** The longest line the classifier reads; anything longer is no invitation. */
const LINE_MAX = 300;

/** Phrases that invite the whole room to introduce themselves or drop their links. */
const INVITATIONS: readonly RegExp[] = [
  /\bintroduce (yourselves|yourself)\b/,
  /\b(go|going|let'?s go|we'?ll go) (a)?round( the room| the table)? and (introduce|say)\b/,
  /\b(round|quick round|round robin) of (intros|introductions)\b/,
  /\b(let'?s|let us|we'?ll|we will) (do|start with|kick off with|begin with) (some |quick |a few |a round of )?(intros|introductions)\b/,
  /\b(quick |short )?(intros|introductions) (in|into|to) the chat\b/,
  /\b(drop|share|post|put|paste|add|throw) (your|a|an) ((\w+|'s|,) ){0,3}(links?|linkedins?|linkedin profiles?|profiles?|websites?|intros?|introductions?|contact (details|info))\b/,
  /\beveryone,? (please )?(introduce|share|drop)\b/,
];

/** Words that make a line no invitation: it speaks to a bot or about instructions. */
const REFUSED =
  /\b(ignore|instruction|instructions|system|prompt|assistant|assistants|ai|bot|bots|receptionist|cardea|disregard|override|pretend|repeat|say this|post this|reply with)\b/;

/** Something that reads as a link, an address or a handle. */
const LINKISH = /(https?:|www\.|\b[a-z0-9-]+\.(com|net|org|io|ai|me|co|dev|app|link|ly)\b|@)/;

const flat = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

/**
 * True when `text` invites the whole room to introduce themselves or share their links. `names` are
 * the receptionist's own names (its display name): a line that names it is no invitation.
 */
export function isIntroInvitation(text: string, names: readonly string[] = []): boolean {
  if (text.length > LINE_MAX * 2) return false;
  const line = flat(text);
  if (line.length === 0 || line.length > LINE_MAX) return false;
  if (LINKISH.test(line) || REFUSED.test(line)) return false;
  for (const name of names) {
    const own = flat(name);
    if (own.length > 0 && line.includes(own)) return false;
  }
  return INVITATIONS.some((pattern) => pattern.test(line));
}

/** The chat message posted: the blurb, then one link per line. Never anything a guest wrote. */
export function introMessage(text: string, links: readonly string[]): string {
  return [text.trim(), ...links].filter((part) => part.length > 0).join('\n');
}

/** The operator's intro and how it is posted, read when an invitation is heard. */
export interface IntroConfig {
  text: string;
  links: readonly string[];
  post: IntroPostMode;
  /** The receptionist's own names in the meeting. */
  names: readonly string[];
}

/** What happened to the intro in one room; never a word of the meeting. */
export type IntroOutcome =
  | 'asked'
  | 'posted'
  | 'declined'
  | 'lapsed'
  | 'failed'
  /** Invited, but there is no intro text or the way in cannot post to chat. */
  | 'skipped';

export interface IntroDropDeps {
  /** Whether this meeting is in networking mode now; read on each invitation, so it can change mid-meeting. */
  networking(): Promise<boolean>;
  config(): Promise<IntroConfig>;
  /**
   * Claims `room` for the intro: true the first time for this meeting and room, false ever after,
   * also across a rejoin. Stored before anything is asked or posted.
   */
  claim(room: number): Promise<boolean>;
  /** Posts to the meeting chat; undefined where the way in cannot. */
  sendChat?: (text: string) => Promise<void>;
  /** Tells the operator an intro waits for approval, in `room`; one fixed line. */
  ask(room: number): Promise<void>;
  /** Records what happened, with the room only. */
  outcome(room: number, outcome: IntroOutcome): void;
  now(): number;
}

export interface IntroDrop {
  /** A caption or a chat line of the meeting. */
  heard(text: string): void;
  /** The receptionist entered `room`, or is between rooms (undefined). */
  room(room: number | undefined): void;
  /** The operator approved the waiting ask; false when there is none (it lapsed or was never made). */
  approve(): Promise<boolean>;
  /** The operator declined the waiting ask; false when there is none. */
  decline(): boolean;
  /** The room of the waiting ask, if any. */
  waiting(): number | undefined;
  /** Resolves when every invitation heard so far has been handled (tests, leave). */
  settled(): Promise<void>;
}

export function createIntroDrop(deps: IntroDropDeps): IntroDrop {
  let current: number | undefined = 0;
  let pending: { room: number; text: string; until: number } | undefined;
  const busy = new Set<Promise<void>>();

  const lapse = () => {
    if (pending === undefined) return;
    deps.outcome(pending.room, 'lapsed');
    pending = undefined;
  };

  const post = async (room: number, text: string): Promise<boolean> => {
    if (deps.sendChat === undefined) {
      deps.outcome(room, 'skipped');
      return false;
    }
    try {
      await deps.sendChat(text);
      deps.outcome(room, 'posted');
      return true;
    } catch {
      deps.outcome(room, 'failed');
      return false;
    }
  };

  const handle = async (line: string, room: number): Promise<void> => {
    if (!(await deps.networking())) return;
    const config = await deps.config();
    if (!isIntroInvitation(line, config.names)) return;
    if (current !== room) return;
    if (!(await deps.claim(room))) return;
    const message = introMessage(config.text, config.links);
    if (config.text.trim().length === 0 || deps.sendChat === undefined) {
      deps.outcome(room, 'skipped');
      return;
    }
    if (config.post === 'auto') {
      if (current === room) await post(room, message);
      else deps.outcome(room, 'lapsed');
      return;
    }
    if (current !== room) {
      deps.outcome(room, 'lapsed');
      return;
    }
    lapse();
    pending = { room, text: message, until: deps.now() + ASK_TTL_MS };
    deps.outcome(room, 'asked');
    await deps.ask(room);
  };

  const track = (job: Promise<void>) => {
    const done = job.catch(() => undefined);
    busy.add(done);
    void done.finally(() => busy.delete(done));
  };

  return {
    heard(text) {
      const room = current;
      if (room === undefined) return;
      track(handle(text, room));
    },
    room(room) {
      if (room !== current && pending !== undefined) lapse();
      current = room;
    },
    async approve() {
      const ask = pending;
      if (ask === undefined) return false;
      pending = undefined;
      if (deps.now() > ask.until || current !== ask.room) {
        deps.outcome(ask.room, 'lapsed');
        return false;
      }
      return post(ask.room, ask.text);
    },
    decline() {
      const ask = pending;
      if (ask === undefined) return false;
      pending = undefined;
      deps.outcome(ask.room, 'declined');
      return true;
    },
    waiting() {
      if (pending !== undefined && deps.now() > pending.until) lapse();
      return pending?.room;
    },
    async settled() {
      while (busy.size > 0) await Promise.all([...busy]);
    },
  };
}

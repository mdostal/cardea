// Which way the receptionist is in one meeting (`meetings.stance`, PANT-2716 and PANT-3281). With `auto` code
// decides it: it hosts a meeting its own account organises and one with a single other person in it, and takes
// part as a guest in any other. The facts are the invitation and how many people the way in counts, never
// anything that is said. It is decided again whenever the count changes.
//
// `notes` (s29-just-take-notes, PANT-3660) is Just take notes: it says who it is and that it takes notes, and
// nothing else unless it is spoken to by name. Code never decides it; the operator chooses it for a meeting or as
// the receptionist's default.

/**
 * How it is in the meeting now: running the conversation, taking part as a guest, screening it as a call, or only
 * taking notes.
 */
export type Stance = 'host' | 'meeting' | 'screen' | 'notes';

/** `meetings.stance`: one of them always, or decided for each meeting. The settings schema takes the list from here. */
export const STANCE_SETTINGS = ['auto', 'host', 'meeting', 'screen', 'notes'] as const;
export type StanceSetting = (typeof STANCE_SETTINGS)[number];

export interface StanceFacts {
  /** The receptionist's own account organises the meeting. */
  organises: boolean;
  /** How many people are there besides the receptionist; undefined when nobody knows. */
  others: number | undefined;
}

/** Not knowing who is there is no reason to host: `meeting` may do less. */
export function decideStance(setting: StanceSetting, { organises, others }: StanceFacts): Stance {
  if (setting !== 'auto') return setting;
  return organises || others === 1 ? 'host' : 'meeting';
}

export interface StanceKeeper {
  now(): Stance;
  /** The way in counts this many people besides the receptionist. */
  people(others: number): void;
  /** Somebody came in. `heard`: somebody was already there and spoke. */
  joined(heard: boolean): void;
  /** Nobody else is there. */
  alone(): void;
  /** This many different voices were heard. */
  voices(count: number): void;
  /** The way in said that nobody else is there. */
  empty(): boolean;
}

export function createStanceKeeper(deps: {
  /** Asked each time: the operator may choose another one while the meeting runs (PANT-4301). */
  setting: () => StanceSetting;
  organises: boolean;
  /** How many people besides the receptionist the invitation names. */
  invited: number | undefined;
}): StanceKeeper {
  /** What the way in counted; it is taken over everything worked out here. */
  let counted: number | undefined;
  /** Worked out from who came and who spoke, where nothing counts them. It only grows until nobody is left. */
  let seen: number | undefined;
  const present = () => counted ?? seen;
  return {
    now() {
      const others = present();
      // Before anybody came, the invitation says who is expected.
      return decideStance(deps.setting(), {
        organises: deps.organises,
        others: others === undefined || others === 0 ? deps.invited : others,
      });
    },
    people(others) {
      counted = others;
    },
    joined(heard) {
      seen = (seen ?? (heard ? 1 : 0)) + 1;
    },
    alone() {
      seen = 0;
    },
    voices(count) {
      if (count > 1) seen = Math.max(seen ?? 0, count);
    },
    empty: () => present() === 0,
  };
}

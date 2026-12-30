// The one place every line passes on its way into a meeting (PANT-4301). While the receptionist only listens, a line
// is refused here unless it says why it may still be heard, so a part added later is quiet without having to know the
// rule. The runner puts it around the way in, and everything that speaks there (the conversation, the welcome, the
// fixed lines, a warning to a guest, the operator through it, the sound of a speech model) goes through it.
import type { MeetingMedia, MeetingPcm, RuntimeMeetingMedia, TextMeetingMedia } from '../contracts/meeting.js';

/**
 * Why a line may be said although it only listens. `required`: what everybody there has to be told (that notes are
 * taken, that the recording was stopped, that it is no person). `person`: the operator speaks through it. A function:
 * an answer, asked at the last moment whether it may still be given. Without a reason it is the receptionist's own.
 */
export type LineRight = 'required' | 'person' | (() => boolean);

/** A line that was not said, because it only listens now. */
export class LineRefused extends Error {
  constructor() {
    super('only listening: the line was not said');
  }
}

export type GatedTextMedia = Omit<TextMeetingMedia, 'speak'> & {
  speak(text: string, speechEnd?: number, right?: LineRight): Promise<void>;
};
export type GatedRuntimeMedia = Omit<RuntimeMeetingMedia, 'speak' | 'welcomeMedia'> & {
  speak?(text: string, opts?: { last?: boolean; right?: LineRight }): Promise<void>;
  welcomeMedia?(): GatedTextMedia;
};
export type GatedMedia = GatedTextMedia | GatedRuntimeMedia;

export interface VoiceGate {
  around(media: MeetingMedia): GatedMedia;
  /** It may only listen from now on: what is being said and may not be is cut off. */
  changed(): void;
}

/** `answering`: whether the answer the way in is giving by itself may be heard to its end. */
export function createVoiceGate(listens: () => boolean, answering: () => boolean = () => !listens()): VoiceGate {
  const may = (right: LineRight | undefined): boolean =>
    !listens() || right === 'required' || right === 'person' || (typeof right === 'function' && right());
  /** The lines being said now, with what stops each. */
  const saying = new Set<{ right: LineRight | undefined; stop(): void }>();
  /** Stops the sound of a speech model that is still playing. */
  const streams = new Set<() => void>();

  /** Stops the reply a way in that speaks by itself is giving; undefined where it cannot be taken back. */
  let cutReply: (() => void) | undefined;

  const pass = async (right: LineRight | undefined, stop: () => void, speak: () => Promise<void>): Promise<void> => {
    if (!may(right)) throw new LineRefused();
    const line = { right, stop };
    saying.add(line);
    try {
      await speak();
    } finally {
      saying.delete(line);
    }
  };

  const aroundPcm = (pcm: MeetingPcm, stop: () => void): MeetingPcm => {
    streams.add(stop);
    return {
      ...pcm,
      async play(bytes) {
        if (!listens()) await pcm.play(bytes);
      },
      stop() {
        streams.delete(stop);
        pcm.stop();
      },
    };
  };

  const aroundText = (media: TextMeetingMedia): GatedTextMedia => {
    const { pcm } = media;
    const stop = () => media.interrupt();
    return {
      ...media,
      speak: (text, speechEnd, right) =>
        pass(right, stop, () => (speechEnd === undefined ? media.speak(text) : media.speak(text, speechEnd))),
      ...(pcm === undefined ? {} : { pcm: () => aroundPcm(pcm(), stop) }),
    };
  };

  return {
    around(media) {
      cutReply = undefined;
      if (media.kind === 'text') return aroundText(media);
      const { speak, welcomeMedia, interrupt } = media;
      cutReply = interrupt && (() => interrupt());
      return {
        ...media,
        speak:
          speak &&
          ((text: string, { right, ...opts }: { last?: boolean; right?: LineRight } = {}) =>
            // A line that was handed over is said to its end: a phone line holds it, a voice worker cannot take it back.
            pass(
              right,
              () => {},
              () =>
                interrupt !== undefined
                  ? speak(text, { ...opts, stands: () => may(right) })
                  : opts.last === undefined
                    ? speak(text)
                    : speak(text, opts),
            )),
        welcomeMedia: welcomeMedia && (() => aroundText(welcomeMedia())),
      };
    },
    changed() {
      if (!listens()) return;
      const stops = new Set([...saying].filter(({ right }) => !may(right)).map(({ stop }) => stop));
      // A line everybody has to hear is not cut for the sound of a model behind it.
      if ([...saying].every(({ right }) => !may(right))) for (const stop of streams) stops.add(stop);
      for (const stop of stops) stop();
      // It cuts the reply alone: a line that was given to the way in, the operator's too, is still heard.
      if (!answering()) cutReply?.();
    },
  };
}

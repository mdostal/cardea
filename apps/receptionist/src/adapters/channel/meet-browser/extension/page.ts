// A Google Meet join through the Cardea extension (D96, PANT-3236): the same steps as meetPage, in the
// operator's signed-in Chrome, read and pressed by the extension's page calls instead of Playwright.

import { CHARACTER_DEFAULT_BACKGROUND, type CharacterState } from '../../../../character/format.js';
import type { JoinRefusal } from '../../../../contracts/meeting.js';
import type { MeetCameraConfig } from '../camera.js';
import { installVoice, others, snapshot } from '../meet-page.js';
import { installReceivers, toggleCapture } from '../remote-audio.js';
import { readRooms } from '../rooms.js';
import type { ExtensionLink, ExtensionTab } from './bridge.js';
import {
  cameraState,
  cameraStop,
  type DoorAction,
  type DoorView,
  frameShim,
  meetDoor,
  voiceDrained,
  voicePcm,
  voicePlay,
  voiceRoomSound,
  voiceStop,
  voiceStopRoomSound,
} from './door.js';

/** What the rest of the join uses of a tab: page calls by name (chat, knocks). */
export type MeetTab = Pick<ExtensionTab, 'evaluate'>;

const pauseFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const optional = <T>(value: T | null) => (value === null ? undefined : value);

export function extensionMeetPage(link: ExtensionLink, capture = false, pause = pauseFor, now = Date.now) {
  let tab: ExtensionTab | undefined;
  let admitted = false;
  let installed = false;
  /** The open tab, or a failure the join and every later call turn into `lost` or `provider_error`. */
  const current = () => {
    if (!tab || tab.gone.aborted) throw new Error('Meet window closed');
    return tab;
  };
  const door = (act: DoorAction = admitted ? 'read' : '') => current().evaluate(meetDoor, act);
  /** Reads the door every 250 ms until `done` says so, for up to `ms`; undefined when it never did. */
  async function until(ms: number, done: (view: DoorView) => boolean) {
    let last: unknown;
    for (const end = now() + ms; now() < end; ) {
      current();
      try {
        const view = await door();
        if (done(view)) return view;
      } catch (error) {
        last = error;
      }
      await pause(250);
    }
    // Google sent the tab off Meet (to sign in), where the extension has no access at all.
    if (/cannot access|permission/i.test(String((last as Error | undefined)?.message)))
      return { meet: false } as DoorView;
    return undefined;
  }
  const ensureCaptions = async () => {
    const view = await until(10_000, (v) => v.captions !== undefined);
    if (!view?.captions) throw new Error('Meet captions control not found');
    if (view.captions === 'off') await door('captions');
  };
  /** The tab as the knock and chat readers use it; it is there once the join opened it. */
  const meetTab: MeetTab = {
    evaluate: ((fn: never, arg?: never) => current().evaluate(fn, arg)) as MeetTab['evaluate'],
  };
  return {
    tab: meetTab,
    admitted: () => admitted,
    async enter(
      url: string,
      displayName: string,
      waiting: () => void,
      camera?: MeetCameraConfig,
      _liveKit?: { client: string },
    ): Promise<JoinRefusal | undefined> {
      // The live face needs code that the extension does not carry; the character's stills are used.
      const { liveFace: _face, ...stills } = camera ?? { background: CHARACTER_DEFAULT_BACKGROUND, states: {} };
      const inject: { fn: unknown; arg?: unknown }[] = [{ fn: installVoice, arg: { ...stills, displayName } }];
      if (capture) inject.push({ fn: frameShim }, { fn: installReceivers });
      tab = await link.open(url, inject, capture);
      installed = capture;
      const first = await until(
        30_000,
        (v) => !v.meet || !!v.door || v.guest || v.denied || v.signIn || v.inside || !!v.lobby,
      );
      if (!first) throw new Error('Meet did not load');
      if (!first.meet) return 'sign_in_required';
      if (first.denied) return 'not_admitted';
      // Only the operator's signed-in session joins: a name field means this profile is signed out.
      if (first.signIn || first.guest || !first.voice) return 'sign_in_required';
      if (first.muted) await door('unmute');
      const pressed = await door('join');
      const asked = pressed.door === 'ask';
      if (asked) waiting();
      let inLobby = false;
      const after = await until(300_000, (v) => {
        if (v.lobby && !inLobby) {
          inLobby = true;
          if (!asked) waiting();
        }
        return !v.meet || v.inside || v.denied || v.signIn || (inLobby && !v.lobby);
      });
      if (!after) throw new Error('Meet did not let the receptionist in');
      if (after.denied) return 'not_admitted';
      if (!after.meet || after.signIn) return 'sign_in_required';
      if (!after.inside) return 'not_admitted';
      admitted = true;
      if (after.muted) await door('unmute');
      await ensureCaptions();
    },
    async capture(cb?: (packet: unknown) => void) {
      current().onFrame(cb);
      return installed && current().evaluate(toggleCapture, !!cb);
    },
    ensureCaptions,
    /** What the tab shows about breakout rooms; with `act`, presses that prompt's button. */
    rooms: (act?: 'join' | 'return') => current().evaluate(readRooms, act ?? ''),
    async read() {
      const view = await door();
      if (!view.inside) return view.exit ?? ('lost' as const);
      return current().evaluate(snapshot);
    },
    /** Queues raw 24 kHz 16-bit mono PCM on the page's audio clock (live voice runtimes). */
    pcm: async (audio: Buffer) => {
      await current().evaluate(voicePcm, audio.toString('base64'));
    },
    /** Waits until what `pcm` was given has been heard, or was stopped. When it began, or nothing. */
    drained: async () => optional(await current().evaluate(voiceDrained)),
    play: async (audio: Uint8Array) =>
      optional(await current().evaluate(voicePlay, Buffer.from(audio).toString('base64'))),
    stop: async () => optional(await current().evaluate(voiceStop)),
    /** Starts the room sound: `wav` is one seamless loop at its level, played until stopped. */
    roomSound: async (wav: Uint8Array) => {
      await current().evaluate(voiceRoomSound, Buffer.from(wav).toString('base64'));
    },
    stopRoomSound: async () => {
      await current().evaluate(voiceStopRoomSound);
    },
    setCameraState: async (state: CharacterState) => {
      await current().evaluate(cameraState, state);
    },
    // The extension does not carry livekit-client: the join stays on captions (google-meet.ts never opens a room).
    joinLiveKit: async (_join: { serverUrl: string; accessToken: string }): Promise<void> => {
      throw new Error('LiveKit is not loaded on this page');
    },
    leaveLiveKit: async () => {},
    others: () => current().evaluate(others),
    // Host controls are not page calls yet, so the receptionist never ends the call for everyone or clears the room.
    hosts: async () => false,
    clearRoom: async (_onlyIfAlone = false): Promise<void> => {
      throw new Error('Host controls unavailable');
    },
    removePerson: async (_name: string): Promise<void> => {
      throw new Error('Host controls unavailable');
    },
    endRoom: async (_clear: boolean) => 'not_confirmed' as const,
    // The room picture is not carried by the extension either, so nobody is ever shown.
    setRoomAllowed: async (_ids: readonly string[]): Promise<void> => {},
    async leave(_everyone = false) {
      const open = tab;
      if (!open) return;
      if (admitted && !open.gone.aborted) {
        await open.evaluate(voiceStopRoomSound).catch(() => {});
        await open.evaluate(cameraStop).catch(() => {});
        await open.evaluate(meetDoor, 'leave').catch(() => {});
      }
      await open.close();
    },
  };
}

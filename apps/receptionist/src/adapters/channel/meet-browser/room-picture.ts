// The room picture (s20-room-picture): what the operator's live view may see of a meeting.
//
// THE ALLOW RULE (proposed D112): nothing of another person leaves the browser unless their Meet participant
// id is on the allowed list. The page enforces it here, before any pixel reaches the page bridge.
//
// The picture is drawn from Meet's participant `video` elements and their name labels only, never from a
// tab, window or screen capture. The character's own cell is drawn from the receptionist's own camera
// canvas. Every other tile is drawn only when its participant id is allowed and it is told apart for
// certain; otherwise it is a grey card with its shown name. Unknown means not drawn: a tile with no id, no
// label or two different labels, not exactly one video, or a name another tile also shows. A screen share
// is drawn only when its sharer is allowed (decision 2). Tile names are text from outside: they are painted
// as pixels on the card, never read as markup or instructions.
//
// The tile, label and share selectors fit the fake meetings in the tests and what Meet showed when the
// caption and roster readers were written. Meet's real DOM is checked by s20-rehearsal (PANT-3384); a
// selector that no longer matches fails closed, as a grey card or no tile at all.

/** The decoded room picture is at most this big; the page bridge refuses a longer data URL. */
const JPEG_DATA_URL = 'data:image/jpeg;base64,';
const MAX_ROOM_URL_LENGTH = JPEG_DATA_URL.length + Math.ceil((192 * 1024 * 4) / 3) + 4;

/** The bytes of a room picture, or undefined when it is not a JPEG data URL of at most 192 KB. */
export function roomPictureBytes(jpeg: unknown): Uint8Array | undefined {
  if (typeof jpeg !== 'string' || jpeg.length > MAX_ROOM_URL_LENGTH || !jpeg.startsWith(JPEG_DATA_URL))
    return undefined;
  const bytes = Buffer.from(jpeg.slice(JPEG_DATA_URL.length), 'base64');
  return bytes.byteLength > 0 ? new Uint8Array(bytes) : undefined;
}

/** How one tile was drawn in the last picture; the page's own account, for tests and the rehearsal. */
export interface RoomCell {
  name: string;
  drawn: boolean;
  share: boolean;
}

// The page's DOM, as much of it as the picture reads. Page code only: this module has no DOM types.
interface RoomTrack {
  id: string;
}
interface RoomElement {
  textContent: string | null;
  parentElement: RoomElement | null;
  getAttribute(name: string): string | null;
  matches(selector: string): boolean;
  closest(selector: string): RoomElement | null;
  querySelector(selector: string): RoomElement | null;
  querySelectorAll(selector: string): ArrayLike<RoomElement>;
}
interface RoomVideo extends RoomElement {
  videoWidth: number;
  videoHeight: number;
  readyState: number;
  srcObject: { getVideoTracks?(): RoomTrack[] } | null;
}
interface RoomContext {
  fillStyle: string;
  font: string;
  textAlign: string;
  textBaseline: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number, maxWidth: number): void;
  drawImage(source: unknown, x: number, y: number, w: number, h: number): void;
}
interface RoomCanvas {
  width: number;
  height: number;
  getContext(type: '2d', opts?: { alpha?: boolean }): RoomContext | null;
  toDataURL(type: string, quality?: number): string;
}
interface RoomWindow {
  top: RoomWindow;
  /** The receptionist's own camera, from `installVoice`. */
  cardeaCamera?: { picture?: RoomCanvas; ownTracks?(): string[] };
  /** The page bridge for the room picture; present only when `meetings.room_picture` is `ask`. */
  cardeaRoomPicture?: (jpeg: string) => Promise<void> | void;
  cardeaRoom?: {
    allow(ids: unknown): void;
    cells(): RoomCell[];
    pictures(): { count: number; maxMs: number };
  };
}
declare const window: RoomWindow;
declare const location: { origin: string };
declare const document: {
  querySelectorAll(selector: string): ArrayLike<RoomElement>;
  createElement(tag: 'canvas'): RoomCanvas;
};

/**
 * Serialized by Playwright after `installVoice`, before Meet's first script. Composes a 640x360 picture of
 * the meeting at most once a second and hands it to the page bridge, when the bridge is there.
 */
export function installRoomPicture() {
  if (location.origin !== 'https://meet.google.com' || window !== window.top) return;
  // Constants live inside: Playwright sends this function's source alone.
  const WIDTH = 640;
  const HEIGHT = 360;
  const EVERY_MS = 1000;
  const MAX_CELLS = 16;
  const MAX_ALLOWED = 200;
  /** A participant's tile; the roster's rows carry the same attribute and are skipped below. */
  const TILE = '[data-participant-id]';
  const ROSTER = '[role="list"]';
  /** The name on a tile. */
  const LABEL = '[data-participant-name], [data-self-name]';
  const MORE = 'button[aria-label^="More options for "]';
  /** The receptionist's own tile carries its camera controls. */
  const OWN = 'button[aria-label="Backgrounds and effects"], button[aria-label="Reframe"]';
  /** A screen share, by its marker or by Meet's caption on it. */
  const SHARE = '[data-screen-share="true"], [data-presentation="true"]';
  const SHARE_NAME = /\s*(?:\(presentation\)|is presenting|'s presentation)\s*$/i;
  const BACKDROP = '#202124';
  const CARD = '#5f6368';
  const CARD_TEXT = '#e8eaed';

  const allowed = new Set<string>();
  let cells: RoomCell[] = [];
  const stats = { count: 0, maxMs: 0 };

  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;

  const key = (name: string) => name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

  interface Reading {
    id: string;
    name: string;
    share: boolean;
    video?: RoomVideo;
    /** The tile itself is certain: one label, exactly one video, a participant id. */
    certain: boolean;
  }

  /** The tiles on the page now, the receptionist's own left out: it is drawn from its own canvas. */
  const read = (): Reading[] => {
    const own = new Set(window.cardeaCamera?.ownTracks?.() ?? []);
    const readings: Reading[] = [];
    for (const tile of Array.from(document.querySelectorAll(TILE))) {
      if (tile.closest(ROSTER) || tile.parentElement?.closest(TILE)) continue;
      const videos = Array.from(tile.querySelectorAll('video')) as RoomVideo[];
      const self =
        tile.getAttribute('data-self') === 'true' ||
        tile.querySelector(OWN) !== null ||
        videos.some((video) => (video.srcObject?.getVideoTracks?.() ?? []).some((track) => own.has(track.id)));
      if (self) continue;
      const labels = new Set<string>();
      for (const label of Array.from(tile.querySelectorAll(LABEL))) {
        const text = (label.textContent ?? '').trim();
        if (text) labels.add(text.slice(0, 120));
      }
      for (const more of Array.from(tile.querySelectorAll(MORE))) {
        const text = (more.getAttribute('aria-label') ?? '').slice('More options for '.length).trim();
        if (text) labels.add(text.slice(0, 120));
      }
      const shown = labels.size === 1 ? ([...labels][0] ?? '') : '';
      const share = tile.matches(SHARE) || SHARE_NAME.test(shown);
      const id = (tile.getAttribute('data-participant-id') ?? '').trim().slice(0, 256);
      readings.push({
        id,
        name: share ? shown.replace(SHARE_NAME, '').trim() : shown,
        share,
        ...(videos.length === 1 ? { video: videos[0] } : {}),
        certain: id !== '' && labels.size === 1 && videos.length === 1,
      });
    }
    return readings;
  };

  /** Which tiles may be drawn: the allow rule and every way of not being sure. */
  const decide = (readings: Reading[]) => {
    const people = readings.filter((r) => !r.share);
    const byName = new Map<string, Reading[]>();
    for (const r of people) {
      if (!r.name) continue;
      const k = key(r.name);
      byName.set(k, [...(byName.get(k) ?? []), r]);
    }
    return readings.map((r) => {
      if (!r.certain || !r.name || !allowed.has(r.id)) return false;
      const same = byName.get(key(r.name)) ?? [];
      // Two tiles with one name: neither is told apart, so neither is drawn.
      if (!r.share) return same.length === 1;
      // A share is its sharer's: drawn only when no other person shows the sharer's name.
      return same.every((person) => person.id === r.id) && same.length <= 1;
    });
  };

  const card = (name: string, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = CARD;
    ctx.fillRect(x, y, w, h);
    if (!name) return;
    ctx.fillStyle = CARD_TEXT;
    ctx.font = `${Math.max(10, Math.min(20, Math.floor(h / 6)))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(name.slice(0, 60), x + w / 2, y + h / 2, Math.max(1, w - 8));
  };

  /** Draws `source` of `sw` by `sh` into the cell, whole, centred. */
  const fit = (source: unknown, sw: number, sh: number, x: number, y: number, w: number, h: number) => {
    const scale = Math.min(w / sw, h / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    return [source, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh] as const;
  };

  const compose = () => {
    const readings = read();
    const drawn = decide(readings);
    const shown = readings.slice(0, MAX_CELLS - 1);
    const more = readings.length - shown.length;
    const count = 1 + shown.length + (more > 0 ? 1 : 0);
    const cols = Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / cols);
    const w = Math.floor(WIDTH / cols);
    const h = Math.floor(HEIGHT / rows);
    ctx.fillStyle = BACKDROP;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    const at = (i: number) => [(i % cols) * w + 2, Math.floor(i / cols) * h + 2, w - 4, h - 4] as const;

    // The character's own cell, from the receptionist's own camera canvas.
    const character = window.cardeaCamera?.picture;
    const [cx, cy, cw, ch] = at(0);
    if (character && character.width > 0 && character.height > 0) {
      ctx.drawImage(...fit(character, character.width, character.height, cx, cy, cw, ch));
    } else {
      card('', cx, cy, cw, ch);
    }
    shown.forEach((reading, index) => {
      const [x, y, cellW, cellH] = at(index + 1);
      const video = reading.video;
      if (drawn[index] && video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        ctx.drawImage(...fit(video, video.videoWidth, video.videoHeight, x, y, cellW, cellH));
      } else {
        card(reading.name, x, y, cellW, cellH);
      }
    });
    if (more > 0) card(`+${more}`, ...at(count - 1));
    cells = readings.map((reading, index) => ({
      name: reading.name,
      drawn: drawn[index] === true,
      share: reading.share,
    }));
  };

  setInterval(() => {
    const send = window.cardeaRoomPicture;
    if (typeof send !== 'function') return;
    const started = performance.now();
    try {
      compose();
      const jpeg = canvas.toDataURL('image/jpeg', 0.7);
      stats.count += 1;
      stats.maxMs = Math.max(stats.maxMs, performance.now() - started);
      void Promise.resolve(send(jpeg)).catch(() => {});
    } catch {
      /* A picture that fails is skipped; the meeting goes on. */
    }
  }, EVERY_MS);

  window.cardeaRoom = {
    /** Replaces the allowed list: Meet participant ids, filled by s20-guest-allow. */
    allow(ids: unknown) {
      allowed.clear();
      if (!Array.isArray(ids)) return;
      for (const id of ids.slice(0, MAX_ALLOWED)) {
        if (typeof id === 'string' && id.trim() && id.length <= 256) allowed.add(id.trim());
      }
    },
    cells: () => cells.map((cell) => ({ ...cell })),
    pictures: () => ({ ...stats }),
  };
}

// Reads the owner's chosen Drive folders (PANT-5011, D269). Read-only: the only requests are GETs of file
// metadata, folder listings, a file's text and Google's export of its own documents to text. Nothing is
// created, changed, moved or shared.
//
// The wall is here, in code, and does not rest on Google: `drive.file` also reaches files the owner picked
// outside any chosen folder, and files Cardea could reach for another reason. A file is read only when its
// folders, walked upwards at most DRIVE_DEPTH_MAX steps, reach a folder the owner chose; every other file is
// refused as `outside`, whatever Google would hand over. What a file says never goes into an error.
import type { Secret } from '@cardea/conversation';
import { z } from 'zod';
import { CalendarReadError } from '../../../contracts/calendar.js';
import type { AccessTokens, GoogleLimits } from '../../calendar/google/tokens.js';
import { fetchIcsFeed } from '../../calendar/ics-feed/index.js';
import {
  type ChosenFolder,
  DRIVE_DEPTH_MAX,
  DRIVE_FILES_URL,
  DRIVE_LIST_MAX,
  DRIVE_READ_MAX_BYTES,
  EXPORTED,
  FOLDER_MIME,
  isDriveId,
  isPlainText,
} from './settings.js';

/** Why a Drive request gave nothing: a fixed reason, never what Drive or the file said. */
export type DriveRefusalReason = 'outside' | 'not_found' | 'kind' | 'unauthorised' | 'unavailable';

const REFUSALS: Record<DriveRefusalReason, string> = {
  outside: 'That file is not in a folder you chose for Cardea, so Cardea does not read it.',
  not_found: 'Drive has no such file that Cardea may see.',
  kind: 'Cardea reads Google Docs, Sheets, Slides and plain text files only.',
  unauthorised: 'Google refused the Drive permission; run cardea drive connect again.',
  unavailable: 'Google Drive did not answer; try again.',
};

export class DriveRefusal extends Error {
  constructor(readonly reason: DriveRefusalReason) {
    super(REFUSALS[reason]);
    this.name = 'DriveRefusal';
  }
}

/** A file in a chosen folder. `name` is the owner's text as Drive has it. */
export interface DriveFile {
  id: string;
  name: string;
  mime: string;
  modified: string | null;
  /** The chosen folder it sits under. */
  folder: string;
}

export interface DriveText {
  file: DriveFile;
  text: string;
  /** True when the file was longer than Cardea reads. */
  truncated: boolean;
}

export interface DriveReader {
  /** The files of the chosen folders and their subfolders; with `words`, those whose name holds every word. */
  files(words: string | undefined, signal: AbortSignal): Promise<DriveFile[]>;
  /** One file's text, refused unless it sits in a chosen folder. */
  read(fileId: string, signal: AbortSignal): Promise<DriveText>;
}

const Meta = z.object({
  id: z.string(),
  name: z.string().default(''),
  mimeType: z.string().default(''),
  modifiedTime: z.string().optional(),
  parents: z.array(z.string()).default([]),
  trashed: z.boolean().default(false),
});
type Meta = z.infer<typeof Meta>;
const Listing = z.object({ nextPageToken: z.string().optional(), files: z.array(Meta).default([]) });

const META_FIELDS = 'id,name,mimeType,modifiedTime,parents,trashed';
const PAGE_SIZE = 100;
const PAGES_MAX = 10;
const ANSWER_MAX_BYTES = 512 * 1024;

/** A word of a Drive query, quoted as Drive asks: backslash and apostrophe escaped. */
const quoted = (id: string): string => `'${id.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export function createDriveReader(opts: {
  tokens: AccessTokens;
  folders: readonly ChosenFolder[];
  limits?: GoogleLimits;
}): DriveReader {
  const limits = opts.limits ?? {};
  const chosen = new Set(opts.folders.map((folder) => folder.id));

  async function get(url: URL, maxBytes: number, signal: AbortSignal): Promise<{ text: string; truncated: boolean }> {
    const once = async (token: Secret) => {
      let status = 0;
      try {
        return await fetchIcsFeed(url, {
          ...limits,
          maxBytes,
          signal,
          // The token goes to this one address, never one it names.
          maxRedirects: 0,
          statusReason: (given) => {
            status = given;
            return given === 401 || given === 403 ? 'unauthorised' : given === 404 ? 'http_error' : 'provider_error';
          },
          request: { method: 'GET', headers: { accept: '*/*', authorization: `Bearer ${token.reveal()}` } },
        });
      } catch (error) {
        if (status === 404) throw new DriveRefusal('not_found');
        throw error;
      }
    };
    const token = await tokens().catch(fail);
    try {
      return await once(token);
    } catch (error) {
      if (!(error instanceof CalendarReadError) || error.reason !== 'unauthorised') return fail(error);
      // A token that ran out early: one more try with a new one.
      opts.tokens.refused(token);
      return once(await tokens().catch(fail)).catch(fail);
    }
  }

  const tokens = (): Promise<Secret> => opts.tokens.get(new AbortController().signal);

  function fail(error: unknown): never {
    if (error instanceof DriveRefusal) throw error;
    if (error instanceof CalendarReadError && (error.reason === 'unauthorised' || error.reason === 'missing_secret'))
      throw new DriveRefusal('unauthorised');
    throw new DriveRefusal('unavailable');
  }

  async function meta(id: string, signal: AbortSignal): Promise<Meta> {
    if (!isDriveId(id)) throw new DriveRefusal('not_found');
    const url = new URL(`${DRIVE_FILES_URL}/${id}`);
    url.search = new URLSearchParams({ fields: META_FIELDS, supportsAllDrives: 'true' }).toString();
    const answer = await get(url, ANSWER_MAX_BYTES, signal);
    const parsed = answer.truncated ? undefined : Meta.safeParse(safeJson(answer.text));
    if (!parsed?.success || parsed.data.id !== id) throw new DriveRefusal('unavailable');
    return parsed.data;
  }

  /** The chosen folder `file` sits under, or undefined: walks the parents upwards, breadth first. */
  async function placeOf(file: Meta, signal: AbortSignal): Promise<string | undefined> {
    let level = file.parents;
    const seen = new Set<string>([file.id]);
    for (let depth = 0; depth < DRIVE_DEPTH_MAX && level.length > 0; depth++) {
      const hit = level.find((parent) => chosen.has(parent));
      if (hit !== undefined) return hit;
      const next: string[] = [];
      for (const parent of level) {
        if (seen.has(parent)) continue;
        seen.add(parent);
        // A folder Cardea may not see is no way in.
        const above = await meta(parent, signal).catch(() => undefined);
        if (above !== undefined && !above.trashed) next.push(...above.parents);
      }
      level = next;
    }
    return undefined;
  }

  async function children(folder: string, signal: AbortSignal): Promise<Meta[]> {
    const out: Meta[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < PAGES_MAX; page++) {
      const url = new URL(DRIVE_FILES_URL);
      url.search = new URLSearchParams({
        q: `${quoted(folder)} in parents and trashed = false`,
        fields: `nextPageToken,files(${META_FIELDS})`,
        pageSize: String(PAGE_SIZE),
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        ...(pageToken === undefined ? {} : { pageToken }),
      }).toString();
      const answer = await get(url, ANSWER_MAX_BYTES, signal);
      const parsed = answer.truncated ? undefined : Listing.safeParse(safeJson(answer.text));
      if (!parsed?.success) throw new DriveRefusal('unavailable');
      // Drive answered this query; the parent is checked again all the same.
      out.push(...parsed.data.files.filter((file) => file.parents.includes(folder) && !file.trashed));
      pageToken = parsed.data.nextPageToken;
      if (pageToken === undefined || out.length >= DRIVE_LIST_MAX) break;
    }
    return out;
  }

  const asFile = (file: Meta, folder: string): DriveFile => ({
    id: file.id,
    name: file.name,
    mime: file.mimeType,
    modified: file.modifiedTime ?? null,
    folder,
  });

  return {
    async files(words, signal) {
      const wanted = (words ?? '')
        .toLowerCase()
        .split(/\s+/)
        .filter((word) => word !== '');
      const out: DriveFile[] = [];
      const seen = new Set<string>();
      for (const root of opts.folders) {
        let level = [root.id];
        for (let depth = 0; depth < DRIVE_DEPTH_MAX && level.length > 0 && out.length < DRIVE_LIST_MAX; depth++) {
          const next: string[] = [];
          for (const folder of level) {
            for (const file of await children(folder, signal)) {
              if (seen.has(file.id)) continue;
              seen.add(file.id);
              if (file.mimeType === FOLDER_MIME) next.push(file.id);
              else if (wanted.every((word) => file.name.toLowerCase().includes(word))) out.push(asFile(file, root.id));
            }
          }
          level = next;
        }
      }
      return out.slice(0, DRIVE_LIST_MAX);
    },

    async read(fileId, signal) {
      const file = await meta(fileId, signal);
      if (file.trashed) throw new DriveRefusal('not_found');
      if (file.mimeType === FOLDER_MIME) throw new DriveRefusal('kind');
      const folder = await placeOf(file, signal);
      if (folder === undefined) throw new DriveRefusal('outside');
      const exportAs = EXPORTED[file.mimeType];
      if (exportAs === undefined && !isPlainText(file.mimeType)) throw new DriveRefusal('kind');
      const url = new URL(exportAs === undefined ? `${DRIVE_FILES_URL}/${file.id}` : `${DRIVE_FILES_URL}/${file.id}/export`);
      url.search = new URLSearchParams(
        exportAs === undefined ? { alt: 'media', supportsAllDrives: 'true' } : { mimeType: exportAs },
      ).toString();
      const answer = await get(url, DRIVE_READ_MAX_BYTES, signal);
      return { file: asFile(file, folder), text: answer.text, truncated: answer.truncated };
    },
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

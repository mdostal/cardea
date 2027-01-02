// What the owner's Drive connection asks Google for, and the addresses it talks to (PANT-5011, D130 (6), D269).
// One permission only: `drive.file`, which reaches the files and folders the owner picks in Google's own picker
// and nothing else of the Drive. Google's picker for desktop apps takes no other permission with it, so this is a
// grant of its own, never added to the Gmail or Calendar one.
import { z } from 'zod';

export const DRIVE_GOOGLE_ID = 'drive.google';
/** The one permission, and the only one ever asked for (D130 (6)). */
export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_SCOPES = [DRIVE_FILE_SCOPE] as const;
export const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';

/** A Drive file or folder id. It becomes one part of a path and one quoted word of a query. */
const FILE_ID = /^[A-Za-z0-9_-]{10,200}$/;
export const isDriveId = (value: string): boolean => FILE_ID.test(value);
export const driveIdField = z.string().refine(isDriveId, 'not a Drive file id; copy it from cardea drive files');

/** A folder the owner chose. The name is the owner's own, as Drive had it when it was chosen. */
export const ChosenFolderSchema = z.strictObject({
  id: driveIdField,
  name: z.string().max(500),
});
export type ChosenFolder = z.infer<typeof ChosenFolderSchema>;
export const ChosenFoldersSchema = z.array(ChosenFolderSchema).max(50);

/** The largest file Cardea reads, after Google turned it into text. */
export const DRIVE_READ_MAX_BYTES = 1_000_000;
/** How far up the folders a file may sit below a chosen one. */
export const DRIVE_DEPTH_MAX = 8;
/** The most files one listing names. */
export const DRIVE_LIST_MAX = 500;

/** Google's own documents, and the plain text each is read as. */
export const EXPORTED: Readonly<Record<string, string>> = Object.freeze({
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
  'application/vnd.google-apps.presentation': 'text/plain',
});

/** Files that are text already and are read as they are. */
export function isPlainText(mime: string): boolean {
  return (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/x-yaml' ||
    mime === 'application/yaml'
  );
}

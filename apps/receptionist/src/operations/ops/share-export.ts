// Exporting an approved share (s23-export, docs/plan.md section 5.1 of cardea-s23-improve-for-others), on the CLI,
// the operator API and MCP alike (D27):
//
//   share.export      writes an approved share's exact bytes as lesson-<id>.yaml and gives the prefilled issue link(s)
//   share.repository  sets or clears the public repository a link is made for, as owner/name
//
// Cardea sends nothing itself: a person opens the link in their own browser, signed in to their own GitHub account,
// and submits the form. This file and everything it imports at run time make no network call and hold no credential;
// test/boundary/share-export-imports.test.ts keeps it that way, so it stays apart from ops/share.ts, which reaches the
// judge model. Setting the address is protected (D41): over the API and MCP (and so the setup chat) it only stores a
// pending approval, applied when a person approves it at the terminal or, signed in, in the browser (D110); at the
// CLI a person confirms it in an interactive terminal, which a script cannot. The address has no default. Clearing
// it takes effect at once. Both need install authority (D10).
import { z } from 'zod';
import {
  exportFolder,
  isRepository,
  issueLinks,
  REPOSITORY_HELP,
  ShareExportRefusal,
  writeLessonFile,
} from '../../share/export.js';
import { buildInstallIndex } from '../../share/install-index.js';
import { parseLessonFileText, refusalLine } from '../../share/lesson.js';
import { checkShareFile } from '../../share/lesson-check.js';
import { loadScanRules } from '../../share/rule-table.js';
import {
  readShare,
  readShareOn,
  readShareRepository,
  setShareRepository,
  shareHash,
  withShareStore,
  writeAudit,
} from '../../share/store.js';
import { ForbiddenOperationError, RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { surfaceOf } from '../types.js';

const SHARE_ID = /^[0-9a-f]{16}$/;
export const shareIdField = z
  .string()
  .regex(SHARE_ID, 'A share id is 16 characters, 0-9 and a-f, as cardea share list shows it.');

function requireInstallAuthority(ctx: OperationContext, operation: string): void {
  if (ctx.receptionists !== undefined) throw new ForbiddenOperationError(operation);
}

const at = () => Date.now();

// ---------------------------------------------------------------------------------------------------------

const exportInput = z.strictObject({
  id: shareIdField,
  /** The folder to write into; only at the CLI. Over the API, MCP and the browser it is the exports folder. */
  to: z.string().min(1).max(4096).optional(),
});
const exportOutput = z.strictObject({
  id: z.string(),
  /** Where the file was written. */
  path: z.string(),
  /** The file exactly as written, byte for byte: the bytes a person approved. */
  file: z.string(),
  hash: z.string(),
  /** The prefilled issue link(s); empty when no repository address is set. */
  links: z.array(z.string()),
  next: z.string(),
});

export const shareExportOperation: Operation<typeof exportInput, typeof exportOutput> = {
  name: 'share.export',
  description:
    'Write an approved share as lesson-<id>.yaml, the exact bytes a person approved, and give a prefilled link to the lesson issue form of the repository address. The file goes into the exports folder of the instance home, or at the CLI into the folder given with --to, and never over a file that exists. The share must be approved, still have its approved hash, and pass the check again. Cardea makes no network call and holds no GitHub credential: a person opens the link in their own browser and files it themselves.',
  input: exportInput,
  output: exportOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['write'],
  mutates: true,
  // A file of five lessons and its link are a few kilobytes; links of single lessons are at most five of them.
  outputByteCap: 262_144,
  async handler(ctx, { id, to }) {
    requireInstallAuthority(ctx, 'share.export');
    const { share, repository } = await withShareStore(ctx.home, async (store) => {
      if (!(await readShareOn(store)))
        throw new RefusedOperationError(
          'Improve for others is off; nothing was exported. Run cardea share set on first.',
        );
      return { share: await readShare(store, id), repository: await readShareRepository(store) };
    });
    if (share === undefined) throw new RefusedOperationError('There is no such share; run cardea share list.');
    if (share.state !== 'approved' || share.body === null || share.hash === null)
      throw new RefusedOperationError(`Share ${id} is ${share.state}, not approved; nothing was exported.`);
    if (shareHash(share.body) !== share.hash)
      throw new RefusedOperationError(
        `Share ${id} no longer has the hash that was approved; nothing was exported. Drop it with cardea share drop ${id}.`,
      );
    const parsed = parseLessonFileText(share.body);
    if (!parsed.ok)
      throw new RefusedOperationError(
        `Share ${id} cannot be read back; nothing was exported. Drop it with cardea share drop ${id}.`,
      );
    // The install may have learned something since the share was approved: the check runs again on a fresh index.
    const checked = checkShareFile(parsed.file, {
      scanRules: loadScanRules(),
      privateIndex: await buildInstallIndex(ctx.home),
    });
    if (!checked.ok)
      throw new RefusedOperationError(
        `The check now refuses share ${id}; nothing was exported. ${checked.refused.map(refusalLine).join('; ')}. Drop it with cardea share drop ${id}.`,
      );
    let path: string;
    try {
      path = writeLessonFile(exportFolder(ctx.home, to, surfaceOf(ctx)), id, share.body);
    } catch (error) {
      if (error instanceof ShareExportRefusal) throw new RefusedOperationError(error.message);
      throw error;
    }
    await withShareStore(ctx.home, (store) =>
      writeAudit(store, {
        at: at(),
        action: 'exported',
        share_id: id,
        kinds: share.kinds,
        hash: share.hash as string,
        via: surfaceOf(ctx),
      }),
    );
    const links = repository === null ? [] : issueLinks(repository, share.body);
    return {
      id,
      path,
      file: share.body,
      hash: share.hash,
      links,
      next:
        repository === null
          ? 'No link was made: set the repository address first with cardea share repository <owner/name>, then export again into another folder.'
          : `Open ${links.length === 1 ? 'the link' : `each of the ${links.length} links`} in your own browser, signed in to GitHub, and submit the form. Cardea sends nothing itself.`,
    };
  },
};

// ---------------------------------------------------------------------------------------------------------

/** Exactly one of `repository` and `clear`: setting the address, or removing it. */
const repositoryInput = z
  .strictObject({
    repository: z.string().max(140).refine(isRepository, REPOSITORY_HELP).optional(),
    clear: z.boolean().optional(),
  })
  .refine((input) => (input.repository !== undefined) !== (input.clear === true), {
    message: 'pass either a repository address or clear, not both',
  });
const repositoryOutput = z.strictObject({
  repository: z.string().nullable(),
  changed: z.boolean(),
  next: z.string(),
});

const repositoryLine = (repository: string) =>
  `Set the repository address of improve for others to ${repository}: Export then makes prefilled links to the lesson issue form of https://github.com/${repository}.`;

export const shareRepositoryOperation: Operation<typeof repositoryInput, typeof repositoryOutput> = {
  name: 'share.repository',
  description:
    'Set the public repository, as owner/name, whose lesson issue form an exported share links to, or clear it. There is no default; without it Export writes the file and makes no link. Setting it is protected: over the API and MCP it only stores a pending approval, applied when a person approves it at the terminal (typing the code back) or, signed in, in the browser; at the CLI a person confirms it in an interactive terminal. Clearing takes effect at once.',
  input: repositoryInput,
  output: repositoryOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['write'],
  mutates: true,
  approvalRequiredWhen: ({ repository }) => repository !== undefined,
  approvalRequiredWhenLabel: 'setting the address',
  approvalSummary: ({ repository }) =>
    repository === undefined ? undefined : `Set the improve for others repository address to ${repository}`,
  approvalDetails: ({ repository }) => (repository === undefined ? [] : [repositoryLine(repository)]),
  // Clearing only stops links from being made, so it takes effect at once with nothing to confirm.
  confirm: {
    required: ({ repository }) => repository !== undefined,
    describe: ({ repository }) =>
      repository === undefined
        ? 'Clear the repository address of improve for others: Export then makes no link.'
        : repositoryLine(repository),
    scriptable: ({ clear }) => clear === true,
  },
  async handler(ctx, { repository }) {
    requireInstallAuthority(ctx, 'share.repository');
    // Over the API and MCP setting it never reaches here without an approval (the gate stores it); this is the
    // second wall. At the CLI a person confirmed it in an interactive terminal.
    if (repository !== undefined && ctx.approvalId === undefined && ctx.via !== 'cli')
      throw new RefusedOperationError('Setting the repository address needs a person to approve it; nothing changed.');
    const value = repository ?? null;
    const { changed } = await withShareStore(ctx.home, (store) =>
      setShareRepository(store, value, {
        at: at(),
        via: surfaceOf(ctx),
        ...(ctx.approvalId === undefined ? {} : { approvalId: ctx.approvalId }),
      }),
    );
    return { repository: value, changed, next: value === null ? 'cardea share list' : 'cardea share export <id>' };
  },
};

export const SHARE_EXPORT_OPERATIONS = [shareExportOperation, shareRepositoryOperation] as const;

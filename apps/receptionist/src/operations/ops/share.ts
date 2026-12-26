// "Improve for others" (s23-setting-and-approval, docs/plan.md sections 4.1 to 4.3 of
// cardea-s23-improve-for-others), on the CLI, the operator API and MCP alike (D27):
//
//   share.list     the setting, the line a person reads above each share, the help, and each share with its full file
//   share.set      switches the install-wide setting `share.improve_for_others` on or off
//   share.prepare  restates one receptionist's candidates as lessons and stores what the check passes as waiting shares
//   share.approve  approves one waiting share, by the hash of the bytes the person read
//   share.edit     rewords one lesson of a share; the whole file is checked again and waits for its own approval
//   share.drop     deletes a share's file; its candidates are not prepared again
//
// Switching on and approving a share are protected (D41): over the API and MCP (and so the setup chat) they only
// store a pending approval, applied when a person approves it at the terminal (typing the code back) or, signed in,
// in the browser (D110); at the CLI a person confirms in an interactive terminal, which a script cannot. Switching
// off is not protected and takes effect at once. All six need install authority (D10): a token limited to some
// receptionists is refused.
//
// A share's file is Cardea's own text, every field written by code or passed by the checker, so it is returned as it
// is and not marked untrusted: stripping or capping it would change the bytes, and the person approves exactly those
// bytes by their hash.
import { z } from 'zod';
import type { CallJudge } from '../../core/call-judge.js';
import { withReceptionistFile } from '../../core/meetings-access.js';
import { buildInstallIndex } from '../../share/install-index.js';
import {
  LESSON_CAPS,
  LESSON_FORMAT,
  LESSON_KINDS,
  type Lesson,
  type LessonKind,
  lessonFileText,
  newShareId,
  parseLessonFileText,
  type Refusal,
} from '../../share/lesson.js';
import { checkShareFile, type ShareCheckContext } from '../../share/lesson-check.js';
import { prepareLessons } from '../../share/prepare.js';
import type { RestateResult } from '../../share/restate.js';
import { modelRestater } from '../../share/restate-model.js';
import { loadScanRules } from '../../share/rule-table.js';
import {
  addShare,
  approveShare,
  dropShare,
  listShares,
  readShare,
  readShareOn,
  replaceShare,
  SHARE_STATES,
  type Share,
  setShareOn,
  usedSources,
  withShareStore,
} from '../../share/store.js';
import type { Slug } from '../../store/slug.js';
import type { Store } from '../../store/sqlite.js';
import { ForbiddenOperationError, RefusedOperationError, RejectedApprovalError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { surfaceOf } from '../types.js';
import { slugField } from './fields.js';

export const SHARE_APPROVE = 'share.approve';

/** The line above every share a person reads (section 4.2). */
export const SHARE_NOTICE =
  'This text will be public on GitHub under your own account. It holds no name, number or words from your calls; Cardea checked it against everything this install keeps.';

/** The help of the setting (section 4.3), shown before it is switched on. */
export const SHARE_HELP: readonly string[] = Object.freeze([
  'Improve for others lets this install share what its scored calls taught, so Cardea gets better for everybody.',
  'What can leave: four kinds of general lesson only. A reworded sentence of the fixed rules, a general wording of a screening question, a style note, and a scoring correction for one measure of the call scorecard. Each carries scores, counts and versions as numbers, and a random share id made fresh for each share.',
  'What never leaves: a transcript or any part of one, a name, a phone number, an email address, a company or brand name, a calendar or booking title, a memory or knowledge entry, persona text, an install id, a receptionist, a call id or time, a key or an address. Code checks every lesson against everything this install keeps and refuses what holds any of it.',
  'Cardea sends nothing itself. Nothing leaves until you read a share, approve it, and file it yourself from your own browser.',
  'Your GitHub account is visible on what you file, and a filed lesson is public under the MIT licence of the Cardea repository.',
  'Switching this off deletes every share not approved, and Cardea prepares no new ones.',
]);

const SHARE_ID = /^[0-9a-f]{16}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const idField = z.string().regex(SHARE_ID, 'A share id is 16 characters, 0-9 and a-f, as cardea share list shows it.');
const hashField = z.string().regex(SHA256, 'A hash is 64 characters, 0-9 and a-f, as cardea share list shows it.');

function requireInstallAuthority(ctx: OperationContext, operation: string): void {
  if (ctx.receptionists !== undefined) throw new ForbiddenOperationError(operation);
}

const at = () => Date.now();
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

const shareOutput = z.strictObject({
  id: z.string(),
  receptionist: z.string(),
  state: z.enum(SHARE_STATES),
  kinds: z.array(z.enum(LESSON_KINDS)),
  /** The sha256 of the file's UTF-8 bytes: what an approval names. Null once dropped. */
  hash: z.string().nullable(),
  created_at: z.string(),
  decided_at: z.string().nullable(),
  /** The file exactly as it will be written, byte for byte. Null once dropped. */
  file: z.string().nullable(),
});

const shareOf = (share: Share): z.infer<typeof shareOutput> => ({
  id: share.id,
  receptionist: share.receptionist,
  state: share.state,
  kinds: share.kinds,
  hash: share.hash,
  created_at: new Date(share.createdAt).toISOString(),
  decided_at: iso(share.decidedAt),
  file: share.body,
});

/** A refusal in words: the lesson, the layer, the field and the rule, never the text. */
const refusalLine = (r: Refusal) =>
  `${r.lesson === undefined ? '' : `lesson ${r.lesson + 1}: `}${r.layer} check, field ${r.field}, rule ${r.rule}`;

const kindsOf = (lessons: readonly Lesson[]): LessonKind[] => [...new Set(lessons.map((l) => l.kind))];

async function checkContext(ctx: OperationContext): Promise<ShareCheckContext> {
  return { scanRules: loadScanRules(), privateIndex: await buildInstallIndex(ctx.home) };
}

// ---------------------------------------------------------------------------------------------------------

const listInput = z.strictObject({});
const listOutput = z.strictObject({
  on: z.boolean(),
  /** The line shown above every share. */
  notice: z.string(),
  /** What leaves and what never does, said before switching on. */
  help: z.array(z.string()),
  shares: z.array(shareOutput),
  next: z.string(),
});

export const shareListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'share.list',
  description:
    'Show whether "improve for others" is on, what can and cannot leave this install, and every share with its full file byte for byte, its hash and its kinds. A share leaves only when a person approves it and files it from their own browser. Changes nothing.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read_sensitive'],
  mutates: false,
  // Five files of five lessons each are a few kilobytes; a long list may hold many.
  outputByteCap: 1_048_576,
  async handler(ctx) {
    requireInstallAuthority(ctx, 'share.list');
    const { on, shares } = await withShareStore(ctx.home, async (store) => ({
      on: await readShareOn(store),
      shares: await listShares(store),
    }));
    const waiting = shares.some((s) => s.state === 'waiting');
    return {
      on,
      notice: SHARE_NOTICE,
      help: [...SHARE_HELP],
      shares: shares.map(shareOf),
      next: !on
        ? 'cardea share set on'
        : waiting
          ? 'cardea share approve <id>, cardea share edit <id> or cardea share drop <id>'
          : 'cardea share prepare <slug>',
    };
  },
};

// ---------------------------------------------------------------------------------------------------------

const setInput = z.strictObject({
  on: z.union([z.boolean(), z.enum(['on', 'off']).transform((v) => v === 'on')]),
});
const setOutput = z.strictObject({
  on: z.boolean(),
  changed: z.boolean(),
  /** Shares not approved that switching off deleted. */
  deleted: z.number().int().min(0),
  next: z.string(),
});

export const shareSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'share.set',
  description:
    'Switch "improve for others" on or off for this install. On lets Cardea prepare shares a person reads and approves one by one; it sends nothing by itself. Switching on is protected: over the API and MCP it only stores a pending approval, applied when a person approves it at the terminal (typing the code back) or, signed in, in the browser; at the CLI a person confirms it in an interactive terminal. Switching off takes effect at once and deletes every share not approved.',
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['write'],
  mutates: true,
  approvalRequiredWhen: ({ on }) => on,
  approvalRequiredWhenLabel: 'switching it on',
  approvalSummary: ({ on }) => (on ? 'Switch improve for others on for this install' : undefined),
  // The person approving reads what leaves and what never does, at the terminal and in the browser.
  approvalDetails: ({ on }) => (on ? SHARE_HELP : []),
  confirm: {
    required: () => true,
    describe: ({ on }) =>
      on
        ? `Switch improve for others on for this install. ${SHARE_HELP.join(' ')}`
        : 'Switch improve for others off: every share not approved is deleted.',
    scriptable: ({ on }) => !on,
  },
  async handler(ctx, { on }) {
    requireInstallAuthority(ctx, 'share.set');
    // Over the API and MCP switching on never reaches here without an approval (the gate stores it); this is the
    // second wall. At the CLI a person confirmed it in an interactive terminal.
    if (on && ctx.approvalId === undefined && ctx.via !== 'cli')
      throw new RefusedOperationError('Switching improve for others on needs a person to approve it; nothing changed.');
    const result = await withShareStore(ctx.home, (store) =>
      setShareOn(store, on, {
        at: at(),
        via: surfaceOf(ctx),
        ...(ctx.approvalId === undefined ? {} : { approvalId: ctx.approvalId }),
      }),
    );
    return { on, ...result, next: on ? 'cardea share prepare <slug>' : 'cardea share list' };
  },
};

// ---------------------------------------------------------------------------------------------------------

const prepareInput = z.strictObject({ slug: slugField });
const prepareOutput = z.strictObject({
  /** The shares stored, waiting for a person. */
  prepared: z.array(z.strictObject({ id: z.string(), kinds: z.array(z.enum(LESSON_KINDS)), hash: z.string() })),
  /** Lessons the check refused; they are stored nowhere. */
  refused: z.number().int().min(0),
  /** Candidates not restated: the budget ran out, no measure reads the area, or the model failed. */
  skipped: z.number().int().min(0),
  spent_cents: z.number().min(0),
  next: z.string(),
});

async function requireOn(store: Store): Promise<void> {
  if (!(await readShareOn(store)))
    throw new RefusedOperationError('Improve for others is off; nothing was prepared. Run cardea share set on first.');
}

/** The receptionist's lessons: a test's own service, else its judge model. */
async function lessonsOf(ctx: OperationContext, slug: Slug, skip: ReadonlySet<string>): Promise<RestateResult> {
  if (ctx.services.shareLessons !== undefined) return ctx.services.shareLessons(ctx.home, slug, skip);
  if (ctx.services.callJudge === undefined)
    throw new RefusedOperationError('Preparing shares is not available in this process.');
  let judge: CallJudge | undefined;
  try {
    judge = await ctx.services.callJudge(ctx.home, slug);
    const restater = modelRestater(judge.llm);
    return await withReceptionistFile(ctx.home, slug, (store) => prepareLessons(ctx.home, store, restater, skip));
  } finally {
    await judge?.close();
  }
}

export const sharePrepareOperation: Operation<typeof prepareInput, typeof prepareOutput> = {
  name: 'share.prepare',
  description:
    "Prepare shares from one receptionist's kept changes and reviewed calls, only while improve for others is on. Its judge model rewords each as a general lesson within its improve.budget_cents; code checks each file against everything this install keeps, and what passes waits for a person, at most 5 lessons a share. A refused lesson is counted and stored nowhere. Sends nothing.",
  input: prepareInput,
  output: prepareOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  installWide: true,
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug }) {
    requireInstallAuthority(ctx, 'share.prepare');
    const skip = await withShareStore(ctx.home, async (store) => {
      await requireOn(store);
      return usedSources(store);
    });
    const restated = await lessonsOf(ctx, slug, skip);
    // A fresh index: the install may have changed while the model worded the lessons.
    const check = await checkContext(ctx);
    const files: { lessons: { from: string; lesson: Lesson }[] }[] = [];
    let refused = restated.refused.length;
    const passes = (group: { lesson: Lesson }[]) =>
      checkShareFile({ format: LESSON_FORMAT, share_id: newShareId(), lessons: group.map((l) => l.lesson) }, check);
    for (let i = 0; i < restated.lessons.length; i += LESSON_CAPS.lessons) {
      const group = restated.lessons.slice(i, i + LESSON_CAPS.lessons);
      if (passes(group).ok) {
        files.push({ lessons: group });
        continue;
      }
      // A file refused as a whole (the across-lessons check) falls back to one lesson per file.
      for (const one of group) {
        if (passes([one]).ok) files.push({ lessons: [one] });
        else refused += 1;
      }
    }
    // Switching off while the model worded the lessons deletes what waits, so nothing may be stored after it. The check
    // and the writes are one transaction: another process switches off wholly before or wholly after them.
    const prepared = await withShareStore(ctx.home, (store) =>
      store.transaction(async (tx) => {
        await requireOn(tx);
        const out: z.infer<typeof prepareOutput>['prepared'] = [];
        for (const file of files) {
          const id = newShareId();
          const lessons = file.lessons.map((l) => l.lesson);
          const body = lessonFileText({ format: LESSON_FORMAT, share_id: id, lessons });
          const kinds = kindsOf(lessons);
          const hash = await addShare(
            tx,
            { id, receptionist: slug, body, kinds, sources: [...new Set(file.lessons.map((l) => l.from))] },
            { at: at(), via: surfaceOf(ctx) },
          );
          out.push({ id, kinds, hash });
        }
        return out;
      }),
    );
    return {
      prepared,
      refused,
      skipped: restated.skipped.length,
      spent_cents: restated.spentCents,
      next: prepared.length > 0 ? 'cardea share list' : 'Nothing new to share yet.',
    };
  },
};

// ---------------------------------------------------------------------------------------------------------

const approveInput = z.strictObject({
  id: idField,
  /** The hash of the bytes the person read; required everywhere but the CLI, where the file is shown first. */
  hash: hashField.optional(),
});
const approveOutput = z.strictObject({
  id: z.string(),
  state: z.enum(SHARE_STATES),
  hash: z.string(),
  next: z.string(),
});

const approveLine = ({ id, hash }: z.infer<typeof approveInput>) =>
  `Approve share ${id}${hash === undefined ? '' : ` with hash ${hash}`}: once approved it may be exported and filed in public.`;

export const shareApproveOperation: Operation<typeof approveInput, typeof approveOutput> = {
  name: SHARE_APPROVE,
  description:
    'Approve one waiting share by the hash of the file the person read; there is no approve-all. Over the API and MCP it only stores a pending approval naming the share and its hash, applied when a person approves it at the terminal (typing the code back) or, signed in, in the browser; at the CLI the full file is shown and a person confirms it in an interactive terminal. The approval applies only while the stored file still has that hash.',
  input: approveInput,
  output: approveOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  class: 'approval_required',
  scopes: ['write'],
  mutates: true,
  approvalSummary: ({ id, hash }) => `Approve share ${id} with hash ${hash ?? 'none'} for improve for others`,
  // A share that is gone, not waiting or holds other bytes is said before anything is stored, so a person is never
  // asked to approve what would then be rejected.
  async precheck(check, { id, hash }) {
    if (hash === undefined) return 'Pass the hash shown with the share (cardea share list); nothing was asked.';
    const share = await withShareStore(check.home, (store) => readShare(store, id));
    if (share === undefined) return 'There is no such share; run cardea share list.';
    if (share.state !== 'waiting') return `Share ${id} is ${share.state}, not waiting; nothing was asked.`;
    if (share.hash !== hash)
      return `Share ${id} changed since that hash was shown; read it again with cardea share list.`;
    return undefined;
  },
  confirm: {
    required: () => true,
    describe: approveLine,
    scriptable: false,
    // At the terminal the person reads the whole file before they type yes or the code.
    async preview(ctx, { id, hash }) {
      const share = await withShareStore(ctx.home, (store) => readShare(store, id));
      if (share === undefined || share.body === null)
        throw new RefusedOperationError('There is no such share; run cardea share list.');
      if (share.state !== 'waiting')
        throw new RefusedOperationError(`Share ${id} is ${share.state}, not waiting; nothing changed.`);
      if (hash !== undefined && share.hash !== hash)
        throw new RefusedOperationError(
          `Share ${id} changed since that hash was shown; read it again with cardea share list.`,
        );
      return [SHARE_NOTICE, '', share.body.trimEnd(), '', `hash ${share.hash}`, `kinds ${share.kinds.join(', ')}`].join(
        '\n',
      );
    },
  },
  async handler(ctx, { id, hash }) {
    requireInstallAuthority(ctx, SHARE_APPROVE);
    if (ctx.approvalId === undefined && ctx.via !== 'cli')
      throw new RefusedOperationError('Approving a share needs a person to approve it; nothing changed.');
    const result = await withShareStore(ctx.home, async (store) => {
      const share = await readShare(store, id);
      const wanted = hash ?? (ctx.approvalId === undefined ? share?.hash : undefined);
      const ok =
        share !== undefined &&
        share.state === 'waiting' &&
        wanted !== undefined &&
        wanted !== null &&
        share.hash === wanted &&
        (await approveShare(store, id, wanted, {
          at: at(),
          via: surfaceOf(ctx),
          ...(ctx.approvalId === undefined ? {} : { approvalId: ctx.approvalId }),
        }));
      return ok ? wanted : undefined;
    });
    if (result === undefined) {
      const message = `Share ${id} is no longer waiting with the hash that was shown; nothing changed. Read it again with cardea share list.`;
      if (ctx.approvalId !== undefined) throw new RejectedApprovalError('stale', message);
      throw new RefusedOperationError(message);
    }
    return { id, state: 'approved', hash: result, next: `cardea share export ${id}` };
  },
};

// ---------------------------------------------------------------------------------------------------------

const editInput = z.strictObject({
  id: idField,
  /** The lesson to reword, counting from 1 as cardea share list shows them. */
  lesson: z.coerce.number().int().min(1).max(LESSON_CAPS.lessons),
  /** The new wording: the text of the lesson, or the phrase of a scoring correction. */
  text: z.string().min(1).max(LESSON_CAPS.rule),
});
const editOutput = z.strictObject({
  id: z.string(),
  state: z.enum(SHARE_STATES),
  kinds: z.array(z.enum(LESSON_KINDS)),
  hash: z.string(),
  file: z.string(),
  next: z.string(),
});

export const shareEditOperation: Operation<typeof editInput, typeof editOutput> = {
  name: 'share.edit',
  description:
    'Reword one lesson of a share (counting from 1). The whole file runs the full check again; a refusal names the lesson, the check, the field and the rule only, and nothing changes. A passing edit stores new bytes and a new hash and puts the share back to waiting, so it needs its own approval, even when it had been approved.',
  input: editInput,
  output: editOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { id, lesson, text }) {
    requireInstallAuthority(ctx, 'share.edit');
    const share = await withShareStore(ctx.home, (store) => readShare(store, id));
    if (share === undefined || share.body === null)
      throw new RefusedOperationError('There is no such share, or it was dropped; run cardea share list.');
    const parsed = parseLessonFileText(share.body);
    if (!parsed.ok)
      throw new RefusedOperationError(`Share ${id} cannot be read back; drop it with cardea share drop ${id}.`);
    const lessons = [...parsed.file.lessons];
    const old = lessons[lesson - 1];
    if (old === undefined)
      throw new RefusedOperationError(`Share ${id} has ${lessons.length} lesson(s); pick one of them.`);
    lessons[lesson - 1] = (old.kind === 'scoring_correction' ? { ...old, phrase: text } : { ...old, text }) as Lesson;
    const checked = checkShareFile({ format: LESSON_FORMAT, share_id: id, lessons }, await checkContext(ctx));
    if (!checked.ok)
      throw new RefusedOperationError(
        `The edit was refused; nothing changed. ${checked.refused.map(refusalLine).join('; ')}. Reword it and try again.`,
      );
    const body = lessonFileText(checked.file);
    const kinds = kindsOf(checked.file.lessons);
    const hash = await withShareStore(ctx.home, (store) =>
      replaceShare(store, id, body, kinds, { at: at(), via: surfaceOf(ctx) }),
    );
    return { id, state: 'waiting', kinds, hash, file: body, next: `cardea share approve ${id}` };
  },
};

// ---------------------------------------------------------------------------------------------------------

const dropInput = z.strictObject({ id: idField });
const dropOutput = z.strictObject({ id: z.string(), state: z.enum(SHARE_STATES), next: z.string() });

export const shareDropOperation: Operation<typeof dropInput, typeof dropOutput> = {
  name: 'share.drop',
  description:
    'Drop a share: its file is deleted, and the kept changes and reviewed calls it came from are not prepared again. An approved share can be dropped too.',
  input: dropInput,
  output: dropOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ id }) => `Drop share ${id}: its file is deleted and its lessons are not prepared again.`,
    scriptable: true,
  },
  async handler(ctx, { id }) {
    requireInstallAuthority(ctx, 'share.drop');
    await withShareStore(ctx.home, async (store) => {
      const share = await readShare(store, id);
      if (share === undefined) throw new RefusedOperationError('There is no such share; run cardea share list.');
      if (share.state !== 'dropped') await dropShare(store, id, { at: at(), via: surfaceOf(ctx) });
    });
    return { id, state: 'dropped', next: 'cardea share list' };
  },
};

export const SHARE_OPERATIONS = [
  shareListOperation,
  shareSetOperation,
  sharePrepareOperation,
  shareApproveOperation,
  shareEditOperation,
  shareDropOperation,
] as const;

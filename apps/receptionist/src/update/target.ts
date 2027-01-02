// Where an update is applied (PANT-3318): an installed Cardea laid out as `<base>/app` (the code that
// runs) beside `<base>/app.new` (the next version, built before anything stops) and `<base>/app.old`
// (the version before, kept until the next update). The installer and `cardea where move` both lay
// an install out this way. Every step is one sh script on a HostShell: this machine, or the server of
// a move over SSH, so the same steps serve both. The steps never print a secret: none reaches them.
//
// What makes a step safe to interrupt or repeat lives in the install folder, not in this process:
//   update.lock             a folder: one update at a time (a manual apply and the timer share it)
//   update.lock.takeover    a folder held for a moment while a dead owner's lock is taken over
//   update-journal          an update between its stop and its end: the next apply finishes it first
//   update-backup/pending   the databases in update-backup were copied and not yet put back or let go
//   update-backup/swapped   the code swap began: restoreCode puts app.old back
//   update-backup/restored  the copy was put back: it is never put back twice
//   update-backup/kept      when the update ended; the copy is deleted BACKUP_KEEP_DAYS after
//   update-aside/<time>/    the databases a restore replaced, which may hold calls taken since: set
//                           aside, never deleted by a restore (pruned after BACKUP_KEEP_DAYS)
//
// Several homes can run one program folder (PANT-3854): each home's databases go to folders of its own,
// update-backup<copies>, update-restore<copies> and update-aside<copies>, where `copies` is empty for the
// machine's first home and `-<tag>` for each other. The swap marker stays update-backup/swapped, of the code.
import { userServiceLine } from '../service-manager/index.js';
import type { HostResult, HostShell } from '../where/host.js';

/** One step on the target; throws an UpdateStepError naming it when it fails. */
export interface UpdateTarget {
  /** Where it is, for messages. */
  readonly where: string;
  /**
   * Takes the update lock for `owner` ("<host> <pid>"), or names who holds it. A lock older than three
   * hours is stale and taken over; every step times out well before.
   */
  lock(owner: string): Promise<{ taken: true } | { taken: false; owner: string }>;
  /** Takes the lock for `owner` only while `expected` still holds it: of two takers, one wins. */
  takeOver(owner: string, expected: string): Promise<{ taken: true } | { taken: false; owner: string }>;
  unlock(): Promise<void>;
  /** The journal an interrupted update left, as written. */
  readJournal(): Promise<string | undefined>;
  writeJournal(text: string): Promise<void>;
  /** Ends an update that is over: lets go of the backup and the swap marker, then the journal. */
  finish(): Promise<void>;
  /** Unpacks the archive into app.new and builds it there, beside the running version. */
  stage(archive: Uint8Array, version: string): Promise<void>;
  stop(): Promise<void>;
  /** Copies every database of the home aside (the service is stopped); refuses while an earlier copy is pending. */
  backupData(): Promise<void>;
  /** Puts app.new in place of app, keeping app as app.old. */
  swap(version: string): Promise<void>;
  /** Runs the new version's migrations on every database; throws naming those that failed. */
  migrate(version: string): Promise<void>;
  start(): Promise<void>;
  /** True once the started service answers its health check. */
  healthy(): Promise<boolean>;
  /** True when the service that runs now answers its health check, asked once. */
  answers(): Promise<boolean>;
  /** The homes this target updates together, when more than one (PANT-3854). */
  readonly homes?: readonly string[];
  /** The home whose service last failed its health check, when the target holds several. */
  unhealthy?(): string | undefined;
  /** The homes whose service was off when the update began: copied and migrated like the others, never started. */
  leftOff?(): Promise<readonly string[]>;
  /** What the operator should know about this target before it is updated: homes it leaves alone, and why. */
  readonly notes?: readonly string[];
  /** Puts app.old back in place of app, when the swap began; nothing otherwise. */
  restoreCode(): Promise<void>;
  /**
   * Puts the databases copied by backupData back, when they are pending and not put back already;
   * never deletes the copy. The databases it replaces are set aside in update-aside, named in `setAside`.
   */
  restoreData(): Promise<{ setAside?: string }>;
  /** Removes app.new after a failed build. */
  discardStaged(): Promise<void>;
  /** Deletes a copy and set-aside databases older than `days`, never a pending copy; names what went. */
  prune(days: number): Promise<string[]>;
  /** Deletes every copy and set-aside database (a caller's data was erased); true when a pending copy stays. */
  discardBackups(): Promise<{ pendingKept: boolean }>;
}

/** `target` with `notes`, when there are any. */
export function withNotes(target: UpdateTarget, notes: readonly string[]): UpdateTarget {
  return notes.length === 0 ? target : { ...target, notes };
}

export class UpdateStepError extends Error {
  override name = 'UpdateStepError';
}

export interface TargetPlan {
  shell: HostShell;
  /** The install folder: absolute, or relative to the home folder of the user on that host. */
  base: string;
  /** The Cardea home: absolute, or relative to the install folder. */
  home: string;
  /** sh run in the install folder to build app.new; "$3" is the version. */
  build: string;
  /** sh run in the install folder after the swap; "$3" is the version, "$h" the home. */
  migrate: string;
  stop: string;
  start: string;
  /**
   * sh that succeeds while the service runs. Given, a service that was off when the update stopped it stays off:
   * it is neither started nor asked for its health, after the update or after a rollback (PANT-4304). Without it
   * the service is always started.
   */
  runs?: string;
  /** The Podman Quadlet file whose Image= line follows the code, when the service is a container: a path under the user's config folder. */
  quadlet?: string;
  /** The image of a version, for that Image= line. */
  image?: (version: string) => string;
  healthy(): Promise<boolean>;
  /** One health check of the service that runs now; default healthy. */
  answers?(): Promise<boolean>;
  /** The suffix of this home's copy folders: empty (default) for the first home, `-<tag>` for each other. */
  copies?: string;
  /**
   * False for a home that runs the program folder another home's update replaces: its swap and restoreCode
   * touch only its own Quadlet Image= line, never the folders. Default true.
   */
  ownsCode?: boolean;
}

/** A suffix of copy folders: nothing, or a dash and plain letters, digits and dashes. */
const COPIES = /^(-[a-z0-9-]{1,80})?$/;

/** A lock older than this was left by an update that was killed. */
const STALE_LOCK_MINUTES = 180;
/** A takeover folder older than this was left by a process killed in the middle of one. */
const STALE_TAKEOVER_MINUTES = 10;
/** How long the database copy and set-aside databases are kept after an update ends. */
export const BACKUP_KEEP_DAYS = 7;

/**
 * sh run in the install folder: puts app.old back as app when a swap was killed between its two moves,
 * so the cardea command (which runs from app) can start and finish the update. The launchers and the
 * timer run it first. It holds no `$`, so it goes into a unit file as it is.
 */
export const HEAL_APP = 'if [ ! -d app ] && [ -d app.old ] && [ -f update-backup/swapped ]; then mv app.old app; fi';

/** The lock helpers: take, and take over from an owner that is still `$1` under a short mutex. */
const LOCK_FUNCTIONS = [
  'take() { mkdir update.lock 2>/dev/null && printf "%s\\n" "$o" > update.lock/owner && echo taken; }',
  'mutex() {',
  '  if mkdir update.lock.takeover 2>/dev/null; then return 0; fi',
  `  if [ -n "$(find update.lock.takeover -maxdepth 0 -mmin +${STALE_TAKEOVER_MINUTES} 2>/dev/null)" ]; then`,
  '    rm -rf update.lock.takeover',
  '    mkdir update.lock.takeover 2>/dev/null && return 0',
  '  fi',
  '  return 1',
  '}',
  'takeover() {',
  '  mutex || return 1',
  '  r=1',
  '  if [ -d update.lock ] && [ "$(cat update.lock/owner 2>/dev/null || true)" = "$1" ]; then rm -rf update.lock; fi',
  '  if take; then r=0; fi',
  '  rmdir update.lock.takeover 2>/dev/null || true',
  '  return $r',
  '}',
].join('\n');

const DATABASES = "-type f \\( -name '*.db' -o -name '*.db-wal' -o -name '*.db-shm' -o -name '*.db-journal' \\)";

const PRELUDE = [
  'set -e',
  'cd "$HOME"',
  'cd -- "$1"',
  'b=$(pwd)',
  'h=$(cd -- "$2" && pwd)',
  'k="update-backup$5"',
  'r="update-restore$5"',
  's="update-aside$5"',
  'n="update-was$5"',
  'q=',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template.
  'if [ -n "$4" ]; then q="${XDG_CONFIG_HOME:-$HOME/.config}/$4"; fi',
].join('\n');

function detail(result: HostResult): string {
  const text = (result.stderr.trim() || result.stdout.trim()).split('\n').slice(-3).join(' ').slice(0, 400);
  return text === '' ? '' : `: ${text}`;
}

/** How long one step may take. */
const STEP_MINUTES = 30;

/** The steps of one install, as sh scripts on its shell. */
export function shellTarget(plan: TargetPlan): UpdateTarget {
  const copies = plan.copies ?? '';
  if (!COPIES.test(copies)) throw new UpdateStepError(`${JSON.stringify(copies)} is not a suffix of copy folders`);
  const ownsCode = plan.ownsCode !== false;
  const run = async (what: string, body: string, version = '', input?: Uint8Array): Promise<HostResult> => {
    const script = `${PRELUDE}\n${body}`;
    const result = await plan.shell.run(
      ['sh', '-c', script, 'cardea-update', plan.base, plan.home, version, plan.quadlet ?? '', copies],
      input === undefined ? { timeoutMs: STEP_MINUTES * 60_000 } : { input, timeoutMs: STEP_MINUTES * 60_000 },
    );
    if (result.code !== 0) {
      const where = plan.shell.where;
      if (result.code === 124)
        throw new UpdateStepError(`${what} took longer than ${STEP_MINUTES} minutes on ${where}`);
      throw new UpdateStepError(`${what} failed on ${where} (exit ${result.code})${detail(result)}`);
    }
    return result;
  };
  /** Whether the service was off before the update stopped it, as `stop` wrote down. */
  const wasOff = async (): Promise<boolean> => {
    if (plan.runs === undefined) return false;
    return (await run('reading what ran', 'cat "$n" 2>/dev/null || true')).stdout.trim() === 'off';
  };
  const imageLine = (version: string) => (plan.image === undefined ? '' : `Image=${plan.image(version)}`);
  return {
    where: plan.shell.where,
    async lock(owner) {
      const result = await run(
        'taking the update lock',
        [
          'o=$3',
          LOCK_FUNCTIONS,
          'if take; then exit 0; fi',
          'held=$(cat update.lock/owner 2>/dev/null || true)',
          `if [ -n "$(find update.lock -maxdepth 0 -mmin +${STALE_LOCK_MINUTES} 2>/dev/null)" ]; then`,
          '  if takeover "$held"; then exit 0; fi',
          'fi',
          'echo held',
          'cat update.lock/owner 2>/dev/null || true',
        ].join('\n'),
        owner,
      );
      return lockAnswer(result);
    },
    async takeOver(owner, expected) {
      const result = await run(
        'taking over the update lock',
        [
          'o=$3',
          'e=$(cat)',
          LOCK_FUNCTIONS,
          'if takeover "$e"; then exit 0; fi',
          'echo held',
          'cat update.lock/owner 2>/dev/null || true',
        ].join('\n'),
        owner,
        new TextEncoder().encode(expected),
      );
      return lockAnswer(result);
    },
    async unlock() {
      await run('letting go of the update lock', 'rm -rf update.lock');
    },
    async readJournal() {
      const result = await run('reading the update journal', 'if [ -f update-journal ]; then cat update-journal; fi');
      const text = result.stdout.trim();
      return text === '' ? undefined : text;
    },
    async writeJournal(text) {
      await run(
        'writing the update journal',
        'umask 077\ncat > update-journal.new\nmv update-journal.new update-journal',
        '',
        new TextEncoder().encode(text),
      );
    },
    async finish() {
      await run(
        'ending the update',
        [
          'rm -f "$k/pending" "$k/restored" "$k/now" "$k/image-swapped"',
          ...(ownsCode ? ['rm -f update-backup/swapped'] : []),
          // The copy stays BACKUP_KEEP_DAYS from here, then prune deletes it.
          'if [ -f "$k/data.tar" ]; then date -u > "$k/kept"; fi',
          'rm -rf "$r"',
          'rm -f "$n"',
          ...(ownsCode ? ['rm -f update-journal'] : []),
        ].join('\n'),
      );
    },
    async stage(archive, version) {
      if (!ownsCode) return;
      await run(
        'building the new version',
        [
          'rm -rf app.new update.tar.gz',
          'umask 077',
          'cat > update.tar.gz',
          'mkdir app.new',
          'tar -xzf update.tar.gz -C app.new',
          'rm -f update.tar.gz',
          plan.build,
        ].join('\n'),
        version,
        archive,
      );
    },
    async stop() {
      // Written before the stop and kept until the update ends: an update that is taken up again finds every
      // service stopped, and must still know which one a person had switched off.
      const note =
        plan.runs === undefined
          ? []
          : [`if ${plan.runs}; then echo on > "$n"; elif [ ! -f "$n" ]; then echo off > "$n"; fi`];
      await run('stopping the service', [...note, plan.stop].join('\n'));
    },
    async backupData() {
      await run(
        'backing up the databases',
        [
          // A pending copy is the only one of databases an earlier update changed: never overwrite it.
          'if [ -f "$k/pending" ]; then',
          '  echo "$k holds databases an earlier update has not put back" >&2',
          '  exit 1',
          'fi',
          // The swap marker of the code shares the first home's folder: it is kept.
          'w=',
          'if [ -f "$k/swapped" ]; then w=1; fi',
          'rm -rf "$k"',
          'mkdir -m 700 "$k"',
          'if [ -n "$w" ]; then : > "$k/swapped"; fi',
          `(cd "$h" && find . ${DATABASES} -print) > "$k/files"`,
          '(cd "$h" && tar -cf - -T -) < "$k/files" > "$k/data.tar"',
          'if [ -n "$q" ] && [ -f "$q" ]; then grep "^Image=" "$q" > "$k/image" || true; fi',
          // Compare the stopped home with a fresh extraction before allowing any migration.
          'mkdir -m 700 "$k/check"',
          'tar -xpf "$k/data.tar" -C "$k/check"',
          'while IFS= read -r f; do cmp "$h/$f" "$k/check/$f" || exit 1; done < "$k/files"',
          'rm -rf "$k/check"',
          ': > "$k/pending"',
        ].join('\n'),
      );
    },
    async swap(version) {
      const lines = ownsCode
        ? [
            '[ -d app.new ]',
            'rm -rf app.old',
            'mkdir -p -m 700 update-backup',
            // Marked before the first move: an interruption anywhere after it is undone by restoreCode.
            ': > update-backup/swapped',
            'if [ -d app ]; then mv app app.old; fi',
            'mv app.new app',
          ]
        : [];
      if (plan.quadlet !== undefined) {
        lines.push(
          ...(ownsCode ? [] : ['mkdir -p -m 700 "$k"', ': > "$k/image-swapped"']),
          `sed "s|^Image=.*|${imageLine(version)}|" "$q" > "$q.new"`,
          'mv "$q.new" "$q"',
          userServiceLine.reload(),
        );
      }
      if (lines.length === 0) return;
      await run('putting the new version in place', lines.join('\n'), version);
    },
    async migrate(version) {
      await run('migrating the databases', plan.migrate, version);
    },
    async start() {
      if (await wasOff()) return;
      await run('starting the service', plan.start);
    },
    healthy: async () => (await wasOff()) || plan.healthy(),
    answers: async () => (await wasOff()) || (plan.answers ?? plan.healthy)(),
    leftOff: async () => ((await wasOff()) ? [plan.home] : []),
    async restoreCode() {
      const lines = ownsCode
        ? [
            'if [ ! -f update-backup/swapped ]; then exit 0; fi',
            // app.old exists from the first move of the swap on; before it, app is still the old code.
            'if [ -d app.old ]; then',
            '  rm -rf app.failed',
            '  if [ -d app ]; then mv app app.failed; fi',
            '  mv app.old app',
            '  rm -rf app.failed',
            'fi',
            'rm -rf app.new',
          ]
        : [];
      if (plan.quadlet !== undefined) {
        lines.push(
          ...(ownsCode ? [] : ['if [ ! -f "$k/image-swapped" ]; then exit 0; fi']),
          'if [ -s "$k/image" ]; then',
          '  old=$(cat "$k/image")',
          '  sed "s|^Image=.*|$old|" "$q" > "$q.new"',
          '  mv "$q.new" "$q"',
          `  ${userServiceLine.reload()}`,
          'fi',
        );
      }
      if (lines.length === 0) return;
      lines.push(ownsCode ? 'rm -f update-backup/swapped' : 'rm -f "$k/image-swapped"');
      await run('putting the old version back', lines.join('\n'));
    },
    async restoreData() {
      const result = await run(
        'putting the old databases back',
        [
          'if [ ! -f "$k/pending" ]; then exit 0; fi',
          // Put back once: from then on the service may have run on them again.
          'if [ -f "$k/restored" ]; then exit 0; fi',
          // Extracted beside and checked before a live database is touched; data.tar itself stays.
          'rm -rf "$r"',
          'mkdir -m 700 "$r"',
          'tar -xpf "$k/data.tar" -C "$r"',
          'while IFS= read -r f; do',
          '  if [ ! -f "$r/$f" ]; then echo "the backup lacks $f" >&2; exit 1; fi',
          'done < "$k/files"',
          // What is there now may hold calls taken since the copy: copied aside and checked, never deleted.
          `(cd "$h" && find . ${DATABASES} -print) > "$k/now"`,
          'if [ -s "$k/now" ]; then',
          '  a="$s/$(date -u +%Y%m%dT%H%M%SZ)-$$"',
          '  mkdir -p -m 700 "$s"',
          '  mkdir -m 700 "$a"',
          '  (cd "$h" && tar -cf - -T -) < "$k/now" | (cd "$a" && tar -xpf -)',
          '  while IFS= read -r f; do',
          '    if [ ! -f "$a/$f" ]; then echo "$f could not be set aside" >&2; exit 1; fi',
          '  done < "$k/now"',
          `  (cd "$h" && find . ${DATABASES} -exec rm -f {} +)`,
          '  echo "aside $a"',
          'fi',
          '(cd "$r" && tar -cf - -T -) < "$k/files" | (cd "$h" && tar -xpf -)',
          'while IFS= read -r f; do',
          '  if [ ! -f "$h/$f" ]; then echo "$f did not go back" >&2; exit 1; fi',
          'done < "$k/files"',
          ': > "$k/restored"',
          'rm -rf "$r" "$k/now"',
        ].join('\n'),
      );
      const aside = /^aside (.+)$/m.exec(result.stdout)?.[1];
      return aside === undefined ? {} : { setAside: aside };
    },
    async discardStaged() {
      if (!ownsCode) return;
      await run('removing the unfinished build', 'rm -rf app.new update.tar.gz');
    },
    async prune(days) {
      const minutes = Math.max(0, Math.floor(days * 1440));
      const result = await run(
        'deleting old database copies',
        [
          'm=$3',
          'old() { [ -n "$(find "$1" -maxdepth 0 -mmin +"$m" 2>/dev/null)" ]; }',
          'if [ -d "$k" ] && [ ! -f "$k/pending" ] && [ ! -f "$k/swapped" ]; then',
          '  t="$k/kept"',
          '  if [ ! -f "$t" ]; then t="$k/data.tar"; fi',
          '  if [ ! -e "$t" ] || old "$t"; then rm -rf "$k"; echo "$k"; fi',
          'fi',
          'if [ -d "$s" ]; then',
          '  for a in "$s"/*; do',
          '    if [ -d "$a" ] && old "$a"; then rm -rf "$a"; echo "$a"; fi',
          '  done',
          'fi',
        ].join('\n'),
        String(minutes),
      );
      return result.stdout.split('\n').filter((line) => line !== '');
    },
    async discardBackups() {
      const result = await run(
        'deleting the database copies',
        [
          'if [ -d "$k" ] && [ ! -f "$k/pending" ] && [ ! -f "$k/swapped" ]; then rm -rf "$k"; fi',
          'rm -rf "$s"',
          'if [ -f "$k/pending" ]; then echo pending; fi',
        ].join('\n'),
      );
      return { pendingKept: result.stdout.trim() === 'pending' };
    },
  };
}

function lockAnswer(result: HostResult): { taken: true } | { taken: false; owner: string } {
  const [first, ...rest] = result.stdout.trim().split('\n');
  return first === 'taken' ? { taken: true } : { taken: false, owner: rest.join(' ').trim() };
}

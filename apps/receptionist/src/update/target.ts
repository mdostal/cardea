// Where an update is applied (PANT-3318): an installed Cardea laid out as `<base>/app` (the code that
// runs) beside `<base>/app.new` (the next version, built before anything stops) and `<base>/app.old`
// (the version before, kept until the next update). scripts/install and `cardea where move` both lay
// an install out this way. Every step is one sh script on a HostShell: this machine, or the server of
// a move over SSH, so the same steps serve both. The steps never print a secret: none reaches them.
//
// What makes a step safe to interrupt or repeat lives in the install folder, not in this process:
//   update.lock             a folder: one update at a time (a manual apply and the timer share it)
//   update-journal          an update between its stop and its end: the next apply finishes it first
//   update-backup/pending   the databases in update-backup were copied and not yet put back or let go
//   update-backup/swapped   the code swap began: restoreCode puts app.old back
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
  /** Puts app.old back in place of app, when the swap began; nothing otherwise. */
  restoreCode(): Promise<void>;
  /** Puts the databases copied by backupData back, when they are pending; never deletes the copy. */
  restoreData(): Promise<void>;
  /** Removes app.new after a failed build. */
  discardStaged(): Promise<void>;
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
  /** The Podman Quadlet file whose Image= line follows the code, when the service is a container: a path under the user's config folder. */
  quadlet?: string;
  /** The image of a version, for that Image= line. */
  image?: (version: string) => string;
  healthy(): Promise<boolean>;
}

/** A lock older than this was left by an update that was killed. */
const STALE_LOCK_MINUTES = 180;

const DATABASES = "-type f \\( -name '*.db' -o -name '*.db-wal' -o -name '*.db-shm' -o -name '*.db-journal' \\)";

const PRELUDE = [
  'set -e',
  'cd "$HOME"',
  'cd -- "$1"',
  'b=$(pwd)',
  'h=$(cd -- "$2" && pwd)',
  'q=',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template.
  'if [ -n "$4" ]; then q="${XDG_CONFIG_HOME:-$HOME/.config}/$4"; fi',
].join('\n');

function detail(result: HostResult): string {
  const text = (result.stderr.trim() || result.stdout.trim()).split('\n').slice(-3).join(' ').slice(0, 400);
  return text === '' ? '' : `: ${text}`;
}

/** The steps of one install, as sh scripts on its shell. */
export function shellTarget(plan: TargetPlan): UpdateTarget {
  const run = async (what: string, body: string, version = '', input?: Uint8Array): Promise<HostResult> => {
    const script = `${PRELUDE}\n${body}`;
    const result = await plan.shell.run(
      ['sh', '-c', script, 'cardea-update', plan.base, plan.home, version, plan.quadlet ?? ''],
      input === undefined ? { timeoutMs: 30 * 60_000 } : { input, timeoutMs: 30 * 60_000 },
    );
    if (result.code !== 0) {
      throw new UpdateStepError(`${what} failed on ${plan.shell.where} (exit ${result.code})${detail(result)}`);
    }
    return result;
  };
  const imageLine = (version: string) => (plan.image === undefined ? '' : `Image=${plan.image(version)}`);
  return {
    where: plan.shell.where,
    async lock(owner) {
      const result = await run(
        'taking the update lock',
        [
          'o=$3',
          'take() { mkdir update.lock 2>/dev/null && printf "%s\\n" "$o" > update.lock/owner && echo taken; }',
          'if take; then exit 0; fi',
          `if [ -n "$(find update.lock -maxdepth 0 -mmin +${STALE_LOCK_MINUTES} 2>/dev/null)" ]; then`,
          '  rm -rf update.lock',
          '  if take; then exit 0; fi',
          'fi',
          'echo held',
          'cat update.lock/owner 2>/dev/null || true',
        ].join('\n'),
        owner,
      );
      const [first, ...rest] = result.stdout.trim().split('\n');
      return first === 'taken' ? { taken: true } : { taken: false, owner: rest.join(' ').trim() };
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
        'rm -f update-backup/pending update-backup/swapped\nrm -rf update-restore\nrm -f update-journal',
      );
    },
    async stage(archive, version) {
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
      await run('stopping the service', plan.stop);
    },
    async backupData() {
      await run(
        'backing up the databases',
        [
          // A pending copy is the only one of databases an earlier update changed: never overwrite it.
          'if [ -f update-backup/pending ]; then',
          '  echo "update-backup holds databases an earlier update has not put back" >&2',
          '  exit 1',
          'fi',
          'rm -rf update-backup',
          'mkdir -m 700 update-backup',
          `(cd "$h" && find . ${DATABASES} -print) > update-backup/files`,
          '(cd "$h" && tar -cf - -T -) < update-backup/files > update-backup/data.tar',
          'if [ -n "$q" ] && [ -f "$q" ]; then grep "^Image=" "$q" > update-backup/image || true; fi',
          ': > update-backup/pending',
        ].join('\n'),
      );
    },
    async swap(version) {
      const lines = [
        '[ -d app.new ]',
        'rm -rf app.old',
        // Marked before the first move: an interruption anywhere after it is undone by restoreCode.
        ': > update-backup/swapped',
        'if [ -d app ]; then mv app app.old; fi',
        'mv app.new app',
      ];
      if (plan.quadlet !== undefined) {
        lines.push(
          `sed "s|^Image=.*|${imageLine(version)}|" "$q" > "$q.new"`,
          'mv "$q.new" "$q"',
          'systemctl --user daemon-reload',
        );
      }
      await run('putting the new version in place', lines.join('\n'), version);
    },
    async migrate(version) {
      await run('migrating the databases', plan.migrate, version);
    },
    async start() {
      await run('starting the service', plan.start);
    },
    healthy: () => plan.healthy(),
    async restoreCode() {
      const lines = [
        'if [ ! -f update-backup/swapped ]; then exit 0; fi',
        // app.old exists from the first move of the swap on; before it, app is still the old code.
        'if [ -d app.old ]; then',
        '  rm -rf app.failed',
        '  if [ -d app ]; then mv app app.failed; fi',
        '  mv app.old app',
        '  rm -rf app.failed',
        'fi',
        'rm -rf app.new',
      ];
      if (plan.quadlet !== undefined) {
        lines.push(
          'if [ -s update-backup/image ]; then',
          '  old=$(cat update-backup/image)',
          '  sed "s|^Image=.*|$old|" "$q" > "$q.new"',
          '  mv "$q.new" "$q"',
          '  systemctl --user daemon-reload',
          'fi',
        );
      }
      lines.push('rm -f update-backup/swapped');
      await run('putting the old version back', lines.join('\n'));
    },
    async restoreData() {
      await run(
        'putting the old databases back',
        [
          'if [ ! -f update-backup/pending ]; then exit 0; fi',
          // Extracted beside and checked before a live database is touched; data.tar itself stays.
          'rm -rf update-restore',
          'mkdir -m 700 update-restore',
          'tar -xpf update-backup/data.tar -C update-restore',
          'while IFS= read -r f; do',
          '  if [ ! -f "update-restore/$f" ]; then echo "the backup lacks $f" >&2; exit 1; fi',
          'done < update-backup/files',
          `(cd "$h" && find . ${DATABASES} -exec rm -f {} +)`,
          '(cd update-restore && tar -cf - -T -) < update-backup/files | (cd "$h" && tar -xpf -)',
          'while IFS= read -r f; do',
          '  if [ ! -f "$h/$f" ]; then echo "$f did not go back" >&2; exit 1; fi',
          'done < update-backup/files',
          'rm -rf update-restore',
        ].join('\n'),
      );
    },
    async discardStaged() {
      await run('removing the unfinished build', 'rm -rf app.new update.tar.gz');
    },
  };
}

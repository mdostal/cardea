// A fake host for the "where it runs" tests (s11-where-it-runs): a `HostShell` that plays a machine
// with a systemd user manager, optionally Node and Podman, and keeps the files written to it in
// memory. It plays this machine (the fake service manager) and the operator's server (the fake SSH
// runner) alike. Nothing reaches systemd, Podman, SSH or a network. `tar` is the one program it may
// pass through to this machine, on files in the test's scratch folder only.
import type { HostResult, HostRunOptions, HostShell } from '../../src/where/host.js';
import { localShell } from '../../src/where/host.js';

export interface FakeHostOptions {
  where?: string;
  systemd?: boolean;
  podman?: boolean;
  /** `command -v node` and `node --version` there; leave out for a host with no Node. */
  node?: { path: string; version: string };
  npm?: boolean;
  /** Whether the user's services start at boot (`loginctl` Linger). */
  linger?: boolean;
  /** Pass `tar` through to this machine. */
  tar?: boolean;
  /** Answers a `sh -c` script the fake does not know itself; return undefined to answer code 0. */
  script?(script: string, args: readonly string[], input: Uint8Array | undefined): Promise<HostResult | undefined>;
}

export interface FakeCall {
  argv: readonly string[];
  input?: Uint8Array;
}

export interface FakeHost extends HostShell {
  calls: FakeCall[];
  /** Unit files, by their path below the config folder. */
  files: Map<string, string>;
  enabled: Set<string>;
  active: Set<string>;
  /** Every argument and input the host was given, as text, for a "no secret crossed" check. */
  everything(): string;
}

const ok = (stdout = ''): HostResult => ({ code: 0, stdout, stderr: '' });
const fail = (code = 1, stderr = ''): HostResult => ({ code, stdout: '', stderr });

function bytes(input: HostRunOptions['input']): Uint8Array | undefined {
  if (input === undefined) return undefined;
  return typeof input === 'string' ? new TextEncoder().encode(input) : input;
}

export function fakeHost(opts: FakeHostOptions = {}): FakeHost {
  const systemd = opts.systemd ?? true;
  const real = localShell();
  const host: FakeHost = {
    where: opts.where ?? 'this machine',
    calls: [],
    files: new Map(),
    enabled: new Set(),
    active: new Set(),
    everything() {
      return host.calls
        .map((call) => `${call.argv.join(' ')}\n${call.input ? Buffer.from(call.input).toString('latin1') : ''}`)
        .join('\n');
    },
    async run(argv, runOpts = {}) {
      const input = bytes(runOpts.input);
      host.calls.push({ argv: [...argv], ...(input ? { input } : {}) });
      const [program, ...args] = argv;
      if (program === 'tar' && opts.tar === true) return real.run(argv, runOpts);
      if (program === 'podman') return opts.podman === true ? ok('podman version 5.0.0\n') : fail(127, 'not found');
      if (program === 'systemd-run') return systemd ? ok() : fail(1, 'Failed to connect to bus');
      if (program === 'systemctl') {
        if (!systemd) return fail(1, 'Failed to connect to bus');
        const verb = args[1];
        const unit = args.at(-1);
        // Each unit has its own file (PANT-3662): X.service is systemd/user/X.service or the Quadlet
        // containers/systemd/X.container, and X.timer is systemd/user/X.timer.
        const stem = (unit ?? '').replace(/\.(service|timer)$/, '');
        const file = (unit ?? '').endsWith('.timer')
          ? [`systemd/user/${unit}`].find((path) => host.files.has(path))
          : [`systemd/user/${stem}.service`, `containers/systemd/${stem}.container`].find((path) =>
              host.files.has(path),
            );
        switch (verb) {
          case 'show-environment':
          case 'daemon-reload':
            return ok();
          case 'enable':
            if (file === undefined) return fail(1, `Unit ${unit} not found.`);
            host.enabled.add(unit ?? '');
            return ok();
          case 'start':
          case 'restart':
            if (file === undefined) return fail(5, `Unit ${unit} not found.`);
            host.active.add(unit ?? '');
            // A Quadlet file is enabled by its own [Install] section once the manager reloads.
            if (file.endsWith('.container')) host.enabled.add(unit ?? '');
            return ok();
          case 'disable':
          case 'stop':
            host.enabled.delete(unit ?? '');
            host.active.delete(unit ?? '');
            return ok();
          case 'is-enabled':
            if (file === undefined) return fail(1, `Failed to get unit file state for ${unit}`);
            if (file.endsWith('.container')) return { code: 0, stdout: 'generated\n', stderr: '' };
            return host.enabled.has(unit ?? '') ? ok('enabled\n') : { code: 1, stdout: 'disabled\n', stderr: '' };
          case 'is-active':
            return host.active.has(unit ?? '') ? ok('active\n') : { code: 3, stdout: 'inactive\n', stderr: '' };
          default:
            return fail(1, `unknown systemctl verb ${verb}`);
        }
      }
      if (program === 'sh' && args[0] === '-c') {
        const script = args[1] ?? '';
        const rest = args.slice(3);
        if (script.includes('cardea-unit-file')) {
          const unitFile = /^(systemd\/user\/cardea[^/]*\.service|containers\/systemd\/cardea[^/]*\.container)$/;
          return ok(
            [...host.files.entries()]
              .filter(([path]) => unitFile.test(path))
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([path, text]) => `\n==> cardea-unit-file ${path}\n${text}`)
              .join(''),
          );
        }
        if (script.includes('loginctl')) return ok(opts.linger === false ? 'no\n' : 'yes\n');
        if (script.includes('test -f "$f"')) return host.files.has(rest[0] ?? '') ? ok() : fail(1);
        if (script.includes('cat > "$f"')) {
          host.files.set(rest[0] ?? '', Buffer.from(input ?? new Uint8Array()).toString('utf8'));
          return ok();
        }
        if (script.includes('rm -f "$f"')) {
          host.files.delete(rest[0] ?? '');
          if (script.includes('${f%.timer}.service'))
            host.files.delete((rest[0] ?? '').replace(/\.timer$/, '.service'));
          return ok();
        }
        if (script.includes('node_version=')) {
          return ok(
            [
              `node=${opts.node?.path ?? ''}`,
              `node_version=${opts.node?.version ?? ''}`,
              `npm=${opts.npm === false || opts.node === undefined ? '' : `${opts.node.path.replace(/node$/, 'npm')}`}`,
              `podman=${opts.podman === true ? 'podman version 5.0.0' : ''}`,
              `systemd=${systemd ? 'yes' : 'no'}`,
              '',
            ].join('\n'),
          );
        }
        const answered = await opts.script?.(script, rest, input);
        return answered ?? ok();
      }
      return fail(127, `${program}: not on the fake host`);
    },
  };
  return host;
}

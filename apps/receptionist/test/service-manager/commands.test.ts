// The exact text of every command Cardea gives the service manager, pinned once (PANT-4968). Other tests ask
// the builders; this file and test/support/fake-host.ts are the only tests that spell the commands, so a
// change of wording shows up here and nowhere else.
import { describe, expect, it } from 'vitest';
import {
  CONFIG_FILE,
  hasConfigFile,
  LAUNCH_AGENT_LABEL,
  launchAgentPath,
  lingerNote,
  lingerState,
  listUnitFiles,
  macAgent,
  NO_USER_MANAGER,
  readConfigFile,
  removeConfigFile,
  removeTimerFiles,
  startAgainWhenGone,
  startsWithManager,
  stopByHand,
  UNIT_FILE_MARK,
  unitFilePresent,
  userService,
  userServiceLine,
  writeConfigFile,
} from '../../src/service-manager/index.js';

const UNIT = 'cardea.service';

describe('commands to the user service manager', () => {
  it('every command is the signed-in user’s own, as an argument list', () => {
    expect(userService.showEnvironment()).toEqual(['systemctl', '--user', 'show-environment']);
    expect(userService.reload()).toEqual(['systemctl', '--user', 'daemon-reload']);
    expect(userService.enable(UNIT)).toEqual(['systemctl', '--user', 'enable', UNIT]);
    expect(userService.enableNow('cardea-update.timer')).toEqual([
      'systemctl',
      '--user',
      'enable',
      '--now',
      'cardea-update.timer',
    ]);
    expect(userService.disableNow(UNIT)).toEqual(['systemctl', '--user', 'disable', '--now', UNIT]);
    expect(userService.start(UNIT)).toEqual(['systemctl', '--user', 'start', UNIT]);
    expect(userService.stop(UNIT)).toEqual(['systemctl', '--user', 'stop', UNIT]);
    expect(userService.restart(UNIT)).toEqual(['systemctl', '--user', 'restart', UNIT]);
    expect(userService.restartSoon(UNIT)).toEqual(['systemctl', '--user', '--no-block', 'restart', UNIT]);
    expect(userService.isActive(UNIT)).toEqual(['systemctl', '--user', 'is-active', UNIT]);
    expect(userService.isEnabled(UNIT)).toEqual(['systemctl', '--user', 'is-enabled', UNIT]);
    expect(userService.mainPid(UNIT)).toEqual(['systemctl', '--user', 'show', '--property=MainPID', '--value', UNIT]);
    // None of them asks for another user, a system unit or more rights.
    for (const build of Object.values(userService)) {
      const argv = (build as (unit: string) => string[])(UNIT);
      expect(argv.slice(0, 2)).toEqual(['systemctl', '--user']);
      expect(argv.join(' ')).not.toMatch(/sudo|--system|--global|--machine/);
    }
  });

  it('the same commands as lines for the scripts an update runs on the host', () => {
    expect(userServiceLine.reload()).toBe('systemctl --user daemon-reload');
    expect(userServiceLine.start(UNIT)).toBe('systemctl --user start cardea.service');
    expect(userServiceLine.stop(UNIT)).toBe('systemctl --user stop cardea.service');
    expect(userServiceLine.runs(UNIT)).toBe(
      "systemctl --user is-active cardea.service | grep -Eqx 'active|activating|reloading'",
    );
    expect(userServiceLine.probe()).toBe(
      'if systemctl --user show-environment >/dev/null 2>&1; then echo systemd=yes; else echo systemd=no; fi',
    );
    expect(stopByHand(UNIT)).toBe('systemctl --user stop cardea.service');
  });

  it('reads the answer about a unit file', () => {
    for (const answer of ['enabled', 'enabled-runtime', 'generated', 'enabled\n']) {
      expect(startsWithManager(answer)).toBe(true);
      expect(unitFilePresent(answer)).toBe(true);
    }
    for (const answer of ['disabled', 'static', 'linked', 'linked-runtime', 'indirect', 'transient']) {
      expect(startsWithManager(answer)).toBe(false);
      expect(unitFilePresent(answer)).toBe(true);
    }
    for (const answer of ['', 'not-found', 'masked']) {
      expect(startsWithManager(answer)).toBe(false);
      expect(unitFilePresent(answer)).toBe(false);
    }
  });

  it('files are read, written and removed below the user’s own config folder only', () => {
    const file = 'systemd/user/cardea.service';
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template.
    expect(CONFIG_FILE).toBe('f="${XDG_CONFIG_HOME:-$HOME/.config}/$1"');
    const at = (script: string) => ['sh', '-c', `${CONFIG_FILE}; ${script}`, 'sh', file];
    expect(writeConfigFile(file)).toEqual(at('umask 077; mkdir -p "$(dirname "$f")" && cat > "$f"'));
    expect(hasConfigFile(file)).toEqual(at('test -f "$f"'));
    expect(readConfigFile(file)).toEqual(at('if [ -f "$f" ]; then cat "$f"; fi'));
    expect(removeConfigFile(file)).toEqual(at('rm -f "$f"'));
    expect(removeTimerFiles('systemd/user/cardea-update.timer')).toEqual([
      'sh',
      '-c',
      `${CONFIG_FILE}; rm -f "$f" "\${f%.timer}.service"`,
      'sh',
      'systemd/user/cardea-update.timer',
    ]);
    // The path is an argument of the script, never part of its text.
    for (const build of [writeConfigFile, hasConfigFile, readConfigFile, removeConfigFile, removeTimerFiles]) {
      const argv = build('a b; c');
      expect(argv[2]).not.toContain('a b');
      expect(argv.at(-1)).toBe('a b; c');
    }
  });

  it('lists only Cardea’s own unit files', () => {
    expect(UNIT_FILE_MARK).toBe('==> cardea-unit-file ');
    expect(listUnitFiles()).toEqual([
      'sh',
      '-c',
      [
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template.
        'd="${XDG_CONFIG_HOME:-$HOME/.config}"',
        'for f in "$d"/systemd/user/cardea*.service "$d"/containers/systemd/cardea*.container; do',
        `  if [ -f "$f" ]; then printf '\\n%s%s\\n' '==> cardea-unit-file ' "\${f#"$d"/}"; cat "$f"; fi`,
        'done',
      ].join('\n'),
    ]);
  });

  it('asks whether the user’s services start at boot, and only tells the person how to change it', () => {
    expect(lingerState()).toEqual(['sh', '-c', 'loginctl show-user "$(id -un)" --property=Linger --value']);
    expect(lingerNote('this machine')).toBe(
      'On this machine the user\'s services start at the first login, not at boot: run sudo loginctl enable-linger "$(id -un)" there once so Cardea starts at boot.',
    );
    expect(NO_USER_MANAGER).toBe(
      'has no systemd user manager (systemctl --user does not answer); Cardea runs as a systemd user service or a Podman container started by one',
    );
  });

  it('the helper that starts Cardea again is a short-lived unit of the user’s own', () => {
    expect(startAgainWhenGone(UNIT, 4711, 1_700_000_000_000)).toEqual([
      'systemd-run',
      '--user',
      '--collect',
      '--quiet',
      '--unit=cardea-starts-again-4711-1700000000000',
      'sh',
      '-c',
      'while kill -0 4711 2>/dev/null; do sleep 1; done; exec systemctl --user start cardea.service',
    ]);
  });
});

describe('the macOS start-at-login agent', () => {
  it('has one label and one file, in the user’s own Library folder', () => {
    expect(LAUNCH_AGENT_LABEL).toBe('local.cardea');
    expect(launchAgentPath('/opt/example')).toBe('/opt/example/Library/LaunchAgents/local.cardea.plist');
  });

  it('is asked to start the new program in the session it was installed for', () => {
    expect(macAgent.domain('<plist/>', 501)).toBe('gui/501');
    expect(macAgent.domain('<key>LimitLoadToSessionType</key><string>Background</string>', 501)).toBe('user/501');
    expect(macAgent.bootstrap('gui/501', '/opt/example/agent.plist')).toEqual([
      'launchctl',
      'bootstrap',
      'gui/501',
      '/opt/example/agent.plist',
    ]);
    expect(macAgent.kickstart('gui/501')).toEqual(['launchctl', 'kickstart', 'gui/501/local.cardea']);
    expect(macAgent.stopByHand()).toBe('launchctl bootout gui/$(id -u)/local.cardea');
  });
});

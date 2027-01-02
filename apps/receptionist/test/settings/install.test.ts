import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { installDoctorFindings, publicBaseUrlFindings } from '../../src/settings/install.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, openSystemStore, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import { OS_USER, onCleanup, settingsHome } from './helpers.js';

const ADDRESS = 'https://cardea.example.com/base';

describe('R0.15 settings: install-level public_base_url (B5.14)', () => {
  it('public_base_url is validated, stored and audited', async () => {
    const h = await settingsHome();
    const install = (...args: string[]) => h.run(['settings', 'install', ...args]);
    const registryFile = async () => {
      const file = await openStore(join(h.home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
      try {
        return {
          settings: await file.all('select key, value from install_settings'),
          audit: await file.all<Record<string, unknown>>(
            "select kind, receptionist_id, setting_key, surface, os_user from system_audit where kind = 'install_setting_changed'",
          ),
          all: JSON.stringify(await file.all('select * from system_audit')),
        };
      } finally {
        await file.close();
      }
    };

    expect((await install('show')).out).toContain('public_base_url: -\n');
    expect(await registryFile()).toMatchObject({ settings: [], audit: [] });

    // An invalid address fails naming the rule; the address is not echoed and nothing is stored.
    const rules: [string, RegExp][] = [
      ['http://cardea.example.com', /must use https/],
      ['https://someone:placeholder@cardea.example.com', /must not contain credentials/],
      ['https://cardea.example.com/base?next=1', /must not contain a query/],
      ['https://cardea.example.com/base#part', /must not contain a fragment/],
      ['cardea.example.com', /must be an absolute https URL/],
    ];
    for (const [address, rule] of rules) {
      const refused = await install('set', 'public_base_url', address);
      expect(refused.code, address).toBe(1);
      expect(refused.err, address).toMatch(/^error: public_base_url: The public address /);
      expect(refused.err, address).toMatch(rule);
      expect(refused.err, address).not.toContain('example.com');
    }
    expect((await install('set', 'private_base_url', ADDRESS)).err).toBe(
      'error: that is not an install-level setting; choose one of: public_base_url, max_concurrent_meetings, meeting_seat_mb, phone_calls_at_once, callers.shared_memory, knowledge_levels, storage_adapter, storage_folder, storage_restic_repository, concierge.google.account, concierge.google.client_id, concierge.google.poll_seconds, flayr.base_url, approvals.wait_minutes, sign_up.referrals, sign_up.links, project.logo_url\n',
    );
    // Nothing chooses a receptionist for a known caller yet, so there is no setting for it (PANT-2796).
    expect((await install('set', 'callers.keep_receptionist', 'false')).err).toMatch(
      /^error: that is not an install-level setting; /,
    );
    expect(await registryFile()).toMatchObject({ settings: [], audit: [] });

    // A valid https URL is stored in the registry file, with one audit row that names the key only.
    const set = await install('set', 'public_base_url', `${ADDRESS}/`, '--json');
    expect(set.code).toBe(0);
    expect(JSON.parse(set.out)).toEqual({
      setting: 'public_base_url',
      changed: true,
      next: 'cardea settings install show',
    });
    const after = await registryFile();
    expect(after.settings).toEqual([{ key: 'public_base_url', value: ADDRESS }]);
    expect(after.audit).toEqual([
      {
        kind: 'install_setting_changed',
        receptionist_id: null,
        setting_key: 'public_base_url',
        surface: 'cli',
        os_user: OS_USER,
      },
    ]);
    expect(after.all).not.toContain('example.com');

    // `settings install show` prints it.
    expect((await install('show')).out).toContain(`public_base_url: ${ADDRESS}\n`);
    expect(JSON.parse((await install('show', '--json')).out)).toMatchObject({
      public_base_url: ADDRESS,
      knowledge_levels: expect.arrayContaining([expect.objectContaining({ id: 'role', per_contact: true })]),
    });

    // The same value again changes nothing and writes no row; a new value writes a second row.
    expect(JSON.parse((await install('set', 'public_base_url', ADDRESS, '--json')).out)).toMatchObject({
      changed: false,
    });
    expect((await registryFile()).audit).toHaveLength(1);
    expect((await install('set', 'public_base_url', 'https://calls.example.org')).code).toBe(0);
    expect((await registryFile()).audit).toHaveLength(2);
    const system = await openSystemStore(h.home);
    onCleanup(() => system.close());
    expect((await system.listSystemAudit()).filter((r) => r.kind === 'install_setting_changed').at(-1)).toMatchObject({
      kind: 'install_setting_changed',
      settingKey: 'public_base_url',
      surface: 'cli',
      osUser: OS_USER,
    });

    // A home that was never initialised is not created by either command.
    const empty = await h.run(['settings', 'install', 'show', '--home', join(h.home, '..', 'nowhere')]);
    expect(empty.err).toMatch(/holds no Cardea instance; run cardea init/);
  });

  it('doctor reads the stored value', async () => {
    const h = await settingsHome();
    const on = { publicListener: true };
    const fromEnv = { CARDEA_PUBLIC_BASE_URL: 'https://fallback.example.org' };

    // The public listener is off: nothing is checked.
    expect(await installDoctorFindings(h.home, { env: {}, publicListener: false })).toEqual([]);
    // On, with no address anywhere: a failure that names the command.
    expect(await installDoctorFindings(h.home, { env: {}, ...on })).toEqual([
      {
        id: 'install.public_base_url',
        level: 'fail',
        message: 'The public listener is on but public_base_url is not set.',
        fix: 'Run cardea settings install set public_base_url <https address>.',
      },
    ]);
    // The environment variable stays as the fallback while nothing is stored.
    expect(await installDoctorFindings(h.home, { env: fromEnv, ...on })).toEqual([
      {
        id: 'install.public_base_url',
        level: 'ok',
        message: 'public_base_url is an https address, read from the environment variable CARDEA_PUBLIC_BASE_URL.',
      },
    ]);
    expect(
      (
        await installDoctorFindings(h.home, { env: { CARDEA_PUBLIC_BASE_URL: 'http://fallback.example.org' }, ...on })
      )[0],
    ).toMatchObject({ level: 'fail', message: expect.stringMatching(/CARDEA_PUBLIC_BASE_URL\): .*must use https/) });

    // Once a value is stored, it is the one doctor checks: it replaces the environment variable.
    expect((await h.run(['settings', 'install', 'set', 'public_base_url', ADDRESS])).code).toBe(0);
    for (const env of [{}, fromEnv, { CARDEA_PUBLIC_BASE_URL: 'http://fallback.example.org' }]) {
      expect(await installDoctorFindings(h.home, { env, ...on })).toEqual([
        {
          id: 'install.public_base_url',
          level: 'ok',
          message: 'public_base_url is an https address, read from the stored setting.',
        },
      ]);
    }
    // A stored value that no longer passes the rules fails, whatever the environment says.
    expect(publicBaseUrlFindings({ stored: 'http://cardea.example.com', env: fromEnv, ...on })[0]).toMatchObject({
      level: 'fail',
      message: expect.stringMatching(/^public_base_url \(the stored setting\): .*must use https/),
    });
  });
});

import { chmodSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { createScopedSecrets, encodeSecretKey, parseSecretKey, Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import {
  createLocalSecretBackend,
  localSecretsPath,
  SECRETS_LOCAL_ID,
  secretsLocal,
} from '../../src/adapters/secrets-local.js';
import { createLogger } from '../../src/log/logger.js';
import { redact } from '../../src/log/redact.js';

// Not shaped like any provider's key, so the repository scan stays clean.
const VALUE = 'placeholder-secret-value-1234';
const key = parseSecretKey('studio/secrets.local/PROBE');
const NAME = encodeSecretKey(key);

function freshHome(): string {
  return mkdtempSync(join(tmpdir(), 'cardea-secrets-'));
}

function writePrivate(path: string, text: string, mode = 0o600): void {
  writeFileSync(path, text, { mode });
  chmodSync(path, mode);
}

describe('secrets.local (B4.9)', () => {
  it('resolves from the environment, then *_FILE, then secrets.env', async () => {
    const home = freshHome();
    const file = join(home, 'probe.txt');
    writePrivate(file, 'from-file\n');
    writePrivate(localSecretsPath(home), `CARDEA_OPERATOR_TOKEN=tok\n${NAME}=from-env-file\n`);

    expect(await createLocalSecretBackend({ home, env: { [NAME]: 'from-env' } }).read(key)).toBe('from-env');
    expect(await createLocalSecretBackend({ home, env: { [`${NAME}_FILE`]: file } }).read(key)).toBe('from-file');
    expect(await createLocalSecretBackend({ home, env: {} }).read(key)).toBe('from-env-file');
    expect(await createLocalSecretBackend({ home, env: {} }).read(parseSecretKey('other/secrets.local/PROBE'))).toBe(
      undefined,
    );
    // A missing secrets.env is simply empty.
    expect(await createLocalSecretBackend({ home: freshHome(), env: {} }).read(key)).toBeUndefined();
  });

  it('set and delete change only their own secrets.env line, at mode 0600', async () => {
    const home = freshHome();
    writePrivate(localSecretsPath(home), '# comment\nCARDEA_OPERATOR_TOKEN=tok\n');
    const backend = createLocalSecretBackend({ home, env: {} });
    const secrets = createScopedSecrets({
      scopeId: 'studio',
      adapterId: SECRETS_LOCAL_ID,
      specs: secretsLocal.secrets,
      backend,
    });

    await secrets.set('PROBE', Secret.of('one'));
    await secrets.set('PROBE', Secret.of('two'));
    expect(readFileSync(localSecretsPath(home), 'utf8')).toBe(`# comment\nCARDEA_OPERATOR_TOKEN=tok\n${NAME}=two\n`);
    expect(statSync(localSecretsPath(home)).mode & 0o777).toBe(0o600);
    expect((await secrets.get('PROBE'))?.reveal()).toBe('two');

    await secrets.delete('PROBE');
    expect(readFileSync(localSecretsPath(home), 'utf8')).toBe('# comment\nCARDEA_OPERATOR_TOKEN=tok\n');
    expect(await secrets.get('PROBE')).toBeUndefined();
    // Deleting from a home with no secrets.env creates nothing.
    const empty = freshHome();
    await createLocalSecretBackend({ home: empty, env: {} }).remove(key);
    expect(() => statSync(localSecretsPath(empty))).toThrow();
    // A value with a forbidden character is refused before anything is written.
    await expect(backend.write(key, 'a\nEVIL=1')).rejects.toThrow(/newline/);
    expect(readFileSync(localSecretsPath(home), 'utf8')).not.toContain('EVIL');
  });

  it('refuses loose modes', async () => {
    for (const mode of [0o640, 0o604, 0o644, 0o660, 0o666]) {
      const home = freshHome();
      writePrivate(localSecretsPath(home), `${NAME}=${VALUE}\n`, mode);
      const backend = createLocalSecretBackend({ home, env: {} });
      const error = await backend.read(key).catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(`chmod 600 ${localSecretsPath(home)}`);
      expect((error as Error).message).not.toContain(VALUE);
      // Writing through a loose file is refused too, and the file is left as it was.
      await expect(backend.write(key, 'new')).rejects.toThrow(/chmod 600/);
      expect(readFileSync(localSecretsPath(home), 'utf8')).toBe(`${NAME}=${VALUE}\n`);

      const file = join(home, 'probe.txt');
      writePrivate(file, VALUE, mode);
      const fromFile = createLocalSecretBackend({ home: freshHome(), env: { [`${NAME}_FILE`]: file } });
      await expect(fromFile.read(key)).rejects.toThrow(`chmod 600 ${file}`);
    }
    // 0400 is tighter than 0600 and allowed.
    const home = freshHome();
    writePrivate(localSecretsPath(home), `${NAME}=${VALUE}\n`, 0o400);
    expect(await createLocalSecretBackend({ home, env: {} }).read(key)).toBe(VALUE);
  });

  it('refuses a symlinked secrets.env', async () => {
    const home = freshHome();
    const elsewhere = join(freshHome(), 'real.env');
    writePrivate(elsewhere, `${NAME}=${VALUE}\n`);
    symlinkSync(elsewhere, localSecretsPath(home));
    await expect(createLocalSecretBackend({ home, env: {} }).read(key)).rejects.toThrow(/symlink/);
  });

  it('never leaks a secret', async () => {
    const home = freshHome();
    writePrivate(localSecretsPath(home), `${NAME}=${VALUE}\n`);
    const secrets = createScopedSecrets({
      scopeId: 'studio',
      adapterId: SECRETS_LOCAL_ID,
      specs: secretsLocal.secrets,
      backend: createLocalSecretBackend({ home, env: {} }),
    });
    const secret = await secrets.get('PROBE');
    expect(secret?.reveal()).toBe(VALUE);

    // A log line.
    let logged = '';
    const destination = new Writable({
      write(chunk, _encoding, done) {
        logged += String(chunk);
        done();
      },
    });
    const logger = createLogger({ destination });
    logger.info({ secret, nested: { probe: secret } }, 'resolved PROBE');
    logger.info({ value: String(secret), json: JSON.stringify({ secret }) }, 'stringified');
    await new Promise((resolve) => setImmediate(resolve));
    expect(logged).toContain('resolved PROBE');
    expect(logged).not.toContain(VALUE);

    // An audit row is a JSON record that passes redact().
    const auditRow = JSON.stringify(redact({ action: 'secret.set', name: 'PROBE', value: secret }));
    expect(auditRow).not.toContain(VALUE);

    // `adapters show` renders the descriptor and the receptionist's secret status; neither holds a value.
    const shown = JSON.stringify(
      redact({
        id: secretsLocal.id,
        capability: secretsLocal.capability,
        title: secretsLocal.title,
        summary: secretsLocal.summary,
        secrets: secretsLocal.secrets.map((spec) => ({ ...spec, set: secret !== undefined, value: secret })),
      }),
    );
    expect(shown).toContain('PROBE');
    expect(shown).not.toContain(VALUE);

    // Errors on the way name the file and the rule, never the value.
    chmodSync(localSecretsPath(home), 0o644);
    const error = await secrets.get('PROBE').catch((e: Error) => e);
    expect(String((error as Error).message)).not.toContain(VALUE);
    expect(String((error as Error).stack)).not.toContain(VALUE);
  });

  it('declares one optional PROBE secret, a strict empty settings schema and one informational step', async () => {
    expect(secretsLocal.id).toBe('secrets.local');
    expect(secretsLocal.capability).toBe('secrets');
    expect(secretsLocal.firstParty).toBe(true);
    expect(secretsLocal.secrets).toEqual([expect.objectContaining({ name: 'PROBE', required: false })]);
    expect(secretsLocal.settingsSchema.safeParse({}).success).toBe(true);
    expect(secretsLocal.settingsSchema.safeParse({ extra: 1 }).success).toBe(false);
    expect(secretsLocal.wizardSteps).toHaveLength(1);
    expect(secretsLocal.wizardSteps[0]?.fields).toEqual([]);
    const instance = (await secretsLocal.create({} as never, {})) as { dispose(): Promise<void> };
    await expect(instance.dispose()).resolves.toBeUndefined();
    const findings = await secretsLocal.doctor({
      scopeId: 'studio',
      displayName: 'Studio',
      dir: '/unused',
      hasSecret: async () => false,
      env: () => undefined,
    });
    expect(findings.every((finding) => finding.level !== 'fail')).toBe(true);
  });
});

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

  // PANT-2344. None of these is shaped like a real key; the scan stays clean.
  const AWKWARD: ReadonlyArray<readonly [string, string]> = [
    ['base64-like with = / +', 'placeholder/value==with+chars'],
    ['only padding', '=='],
    ['leading =', '=placeholder'],
    ['leading /', '/placeholder/value/'],
    ['inner # and a # after a space', 'placeholder#value #not-a-comment'],
    ['leading #', '#placeholder'],
    ['inner spaces', 'placeholder value with  spaces'],
    ['leading and trailing spaces', '  placeholder value  '],
    ['a single space', ' '],
    ['empty', ''],
    ['leading and trailing tabs', '\tplaceholder\t'],
    ['inner tab', 'placeholder\tvalue'],
    ['double quotes around', '"placeholder value"'],
    ['single quotes around', "'placeholder value'"],
    ['one leading double quote', '"placeholder'],
    ['quotes inside', 'place"holder\'value`x'],
    ['backslashes', 'place\\holder\\n\\'],
    ['trailing backslash and quote', 'placeholder\\"'],
    ['dollar and braces', '$placeholder $(value) {VALUE}$'],
    ['looks like another line', 'placeholder EVIL=1'],
    ['looks like the quoted form', '="placeholder"'],
    ['starts like the quoted form', '="placeholder'],
    ['looks like an export line', 'export OTHER=placeholder'],
    ['non-breaking spaces around', ' placeholder '],
    ['byte order mark first', '\uFEFFplaceholder'],
    ['line separator inside', 'place holder'],
    ['escape, DEL and a C1 control', 'place\u001bholder\u007f\u0085'],
    ['vertical tab and form feed', '\u000bplace\u000cholder\u000c'],
    ['non-ASCII text', 'plåcehölder-値-🔑'],
    ['unpaired high surrogate', 'place\ud83dholder'],
    ['unpaired low surrogate last', 'placeholder\udd11'],
    ['unpaired high surrogate last', 'placeholder\ud83d'],
    ['long', `placeholder/${'ab+/'.repeat(1024)}==`],
  ];

  it.each(AWKWARD)('an awkward value round-trips exactly: %s', async (_label, value) => {
    const home = freshHome();
    const before = '# comment\nCARDEA_OPERATOR_TOKEN=tok\n';
    writePrivate(localSecretsPath(home), before);
    const backend = createLocalSecretBackend({ home, env: {} });
    const other = parseSecretKey('other/secrets.local/PROBE');

    await backend.write(key, value);
    // A fresh backend reads what is on disk, so the value went through the file.
    expect(await createLocalSecretBackend({ home, env: {} }).read(key)).toBe(value);
    const text = readFileSync(localSecretsPath(home), 'utf8');
    // One line was added, every other line is as it was, and the mode is still private.
    expect(text.startsWith(before)).toBe(true);
    expect(text.split('\n')).toHaveLength(4);
    expect(text.endsWith('\n')).toBe(true);
    expect(statSync(localSecretsPath(home)).mode & 0o777).toBe(0o600);
    // The value never reads as a line of another name.
    expect(await backend.read(other)).toBeUndefined();

    // A neighbour written after it, an overwrite and a delete leave the rest alone.
    await backend.write(other, 'placeholder-neighbour');
    expect(await backend.read(key)).toBe(value);
    await backend.write(key, `${value}x`);
    expect(await backend.read(key)).toBe(`${value}x`);
    await backend.write(key, value);
    expect(await backend.read(key)).toBe(value);
    expect(await backend.read(other)).toBe('placeholder-neighbour');
    await backend.remove(key);
    expect(await backend.read(key)).toBeUndefined();
    await backend.remove(other);
    expect(readFileSync(localSecretsPath(home), 'utf8')).toBe(before);
  });

  it('every listed secret of a receptionist round-trips through the scoped handle', async () => {
    const home = freshHome();
    const specs = AWKWARD.map((_entry, index) => ({ name: `AWKWARD_${index}`, purpose: 'test', required: false }));
    const secrets = createScopedSecrets({
      scopeId: 'studio',
      adapterId: SECRETS_LOCAL_ID,
      specs,
      backend: createLocalSecretBackend({ home, env: {} }),
    });
    for (const [index, [, value]] of AWKWARD.entries()) await secrets.set(`AWKWARD_${index}`, Secret.of(value));
    // All of them are in one file, one line each, and each name still reads its own value.
    expect(readFileSync(localSecretsPath(home), 'utf8').split('\n')).toHaveLength(AWKWARD.length + 1);
    const listed = await Promise.all(specs.map(async (spec) => (await secrets.get(spec.name))?.reveal()));
    expect(listed).toEqual(AWKWARD.map(([, value]) => value));
    for (const spec of specs) await secrets.delete(spec.name);
    expect(readFileSync(localSecretsPath(home), 'utf8')).toBe('');
  });

  it('keeps the plain line form unless the value needs quoting', async () => {
    const home = freshHome();
    const backend = createLocalSecretBackend({ home, env: {} });
    await backend.write(key, 'placeholder/value==with+chars');
    expect(readFileSync(localSecretsPath(home), 'utf8')).toBe(`${NAME}=placeholder/value==with+chars\n`);
    await backend.write(key, ' padded "value" ');
    expect(readFileSync(localSecretsPath(home), 'utf8')).toBe(`${NAME}==" padded \\"value\\" "\n`);
  });

  it.each([
    ['newline', 'placeholder\nEVIL=1'],
    ['trailing newline', 'placeholder\n'],
    ['carriage return', 'placeholder\rvalue'],
    ['carriage return and newline', 'placeholder\r\n'],
    ['NUL', 'placeholder\0value'],
  ])('refuses a value with a %s, without writing or echoing it', async (_label, value) => {
    const home = freshHome();
    const before = `CARDEA_OPERATOR_TOKEN=tok\n${NAME}=kept\n`;
    writePrivate(localSecretsPath(home), before);
    const backend = createLocalSecretBackend({ home, env: {} });
    const secrets = createScopedSecrets({
      scopeId: 'studio',
      adapterId: SECRETS_LOCAL_ID,
      specs: secretsLocal.secrets,
      backend,
    });
    for (const attempt of [() => backend.write(key, value), () => secrets.set('PROBE', Secret.of(value))]) {
      const error = await attempt().catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/newline, carriage return or NUL/);
      expect((error as Error).message).not.toContain('placeholder');
      expect(String((error as Error).stack)).not.toContain('placeholder');
    }
    expect(readFileSync(localSecretsPath(home), 'utf8')).toBe(before);
    expect(await backend.read(key)).toBe('kept');
  });

  it('reads a file written in the earlier format as before', async () => {
    const home = freshHome();
    const quoted = parseSecretKey('studio/secrets.local/QUOTED');
    const single = parseSecretKey('studio/secrets.local/SINGLE');
    const hash = parseSecretKey('studio/secrets.local/HASH');
    const empty = parseSecretKey('studio/secrets.local/EMPTY');
    const padded = parseSecretKey('studio/secrets.local/PADDED');
    const twice = parseSecretKey('studio/secrets.local/TWICE');
    // The earlier version wrote `NAME=value` with no quoting; a hand-edited file may also hold comments,
    // blank lines, CRLF line ends, a repeated name and a key with `=` in it.
    const old = [
      '# written by an earlier version',
      'CARDEA_OPERATOR_TOKEN=tok',
      '',
      `${NAME}=placeholder-old-value`,
      `${encodeSecretKey(quoted)}="placeholder old"`,
      `${encodeSecretKey(single)}='placeholder old'`,
      `${encodeSecretKey(hash)}=placeholder #old\\n`,
      `${encodeSecretKey(empty)}=`,
      `  ${encodeSecretKey(padded)}=placeholder==old/value  \r`,
      `${encodeSecretKey(twice)}=first`,
      `${encodeSecretKey(twice)}=second`,
      '',
    ].join('\n');
    writePrivate(localSecretsPath(home), old);
    const backend = createLocalSecretBackend({ home, env: {} });

    expect(await backend.read(key)).toBe('placeholder-old-value');
    // Quotes were part of the value then and still are.
    expect(await backend.read(quoted)).toBe('"placeholder old"');
    expect(await backend.read(single)).toBe("'placeholder old'");
    expect(await backend.read(hash)).toBe('placeholder #old\\n');
    expect(await backend.read(empty)).toBe('');
    expect(await backend.read(padded)).toBe('placeholder==old/value');
    expect(await backend.read(twice)).toBe('second');

    // Writing one name leaves the old lines of every other name byte for byte.
    await backend.write(key, ' placeholder new ');
    const lines = readFileSync(localSecretsPath(home), 'utf8').split('\n');
    expect(lines.slice(0, 3)).toEqual(old.split('\n').slice(0, 3));
    expect(lines.slice(3, -2)).toEqual(old.split('\n').slice(4, -1));
    expect(await backend.read(key)).toBe(' placeholder new ');
    expect(await backend.read(quoted)).toBe('"placeholder old"');
    await backend.remove(twice);
    expect(await backend.read(twice)).toBeUndefined();
  });

  it('reads a line that starts like the quoted form but is not one as plain text', async () => {
    const home = freshHome();
    writePrivate(localSecretsPath(home), `${NAME}=="placeholder\\q"\n`);
    const backend = createLocalSecretBackend({ home, env: {} });
    expect(await backend.read(key)).toBe('="placeholder\\q"');
    writePrivate(localSecretsPath(home), `${NAME}=="placeholder" tail\n`);
    expect(await backend.read(key)).toBe('="placeholder" tail');
    writePrivate(localSecretsPath(home), `${NAME}=="\n`);
    expect(await backend.read(key)).toBe('="');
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

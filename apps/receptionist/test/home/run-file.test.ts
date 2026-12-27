// PANT-3632: an update is run by the version it replaces, so what a new service writes has to stay readable to
// the versions already installed.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { z } from 'zod';
import type { HomePath } from '../../src/home/resolve.js';
import { RUN_EXTRA_FILE, RUN_FILE, removeRunFile, runningService, writeRunFile } from '../../src/home/run-file.js';

/** The schema of 0.1.0-dev.27, word for word. Never change it: installs out there still read with it. */
const RELEASED = z.strictObject({
  pid: z.number().int().positive(),
  operator_url: z.string().regex(/^http:\/\/(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+):\d{1,5}$/),
  public_url: z
    .string()
    .regex(/^http:\/\/(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+):\d{1,5}$/)
    .optional(),
});

let home: HomePath;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cardea-run-file-')) as HomePath;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const service = {
  pid: process.pid,
  operatorUrl: 'http://127.0.0.1:7300',
  publicUrl: 'http://127.0.0.1:7301',
  restartsOnInstall: true,
};

it('a released version reads the file of a new service, whatever the new one adds', () => {
  writeRunFile(home, service);
  expect(RELEASED.parse(JSON.parse(readFileSync(join(home, RUN_FILE), 'utf8')))).toEqual({
    pid: process.pid,
    operator_url: 'http://127.0.0.1:7300',
    public_url: 'http://127.0.0.1:7301',
  });
  expect(runningService(home)).toEqual(service);
});

it('a field of a version still to come does not hide the service', () => {
  writeRunFile(home, service);
  const body = JSON.parse(readFileSync(join(home, RUN_FILE), 'utf8')) as object;
  writeFileSync(join(home, RUN_FILE), JSON.stringify({ ...body, later: true }));
  expect(runningService(home)?.pid).toBe(process.pid);
});

it('what another process said is not taken for this service', () => {
  writeRunFile(home, service);
  writeFileSync(join(home, RUN_EXTRA_FILE), JSON.stringify({ pid: process.pid + 1, restarts_on_install: true }));
  expect(runningService(home)?.restartsOnInstall).toBeUndefined();
  removeRunFile(home, process.pid);
  expect(runningService(home)).toBeUndefined();
});

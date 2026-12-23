import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { cardeaCommand } from '../../src/core/launcher.js';

const folder = mkdtempSync(join(tmpdir(), 'cardea-launcher-'));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it('names the launcher beside an install kept in one folder, else the plain command', () => {
  const app = join(folder, 'program/app');
  mkdirSync(app, { recursive: true });
  expect(cardeaCommand(app)).toBe('cardea');
  mkdirSync(join(folder, 'bin'));
  writeFileSync(join(folder, 'bin/cardea'), '#!/bin/sh\n', { mode: 0o755 });
  expect(cardeaCommand(app)).toBe(join(folder, 'bin/cardea'));
  expect(cardeaCommand()).toBe('cardea');
});

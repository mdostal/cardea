// S8.30 — Given a new install, When the wizard runs, Then storage is this machine unless changed.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDoctor } from '../../src/core/doctor.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import type { HomePath } from '../../src/home/resolve.js';
import { DEFAULT_STORAGE_ADAPTER, installStorageChoice } from '../../src/settings/install.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { applyWizard } from '../../src/wizard/apply.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { runWizard } from '../../src/wizard/runner.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { STORAGE_ADAPTER_KEY, STORAGE_FOLDER_KEY, STORAGE_STEP_ID } from '../../src/wizard/steps/storage.js';

const temps: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('S8.30 wizard storage step', () => {
  it('includes "Where your data is kept" with storage.local selected by default', () => {
    const { registry } = createAdapterMechanism();
    const plan = buildWizardPlan(registry, presetOf({}), {});
    const step = plan.steps.find((s) => s.id === STORAGE_STEP_ID);
    expect(step).toBeDefined();
    expect(step?.title).toBe('Where your data is kept');
    const field = step?.fields.find((f) => f.name === STORAGE_ADAPTER_KEY);
    expect(field?.default).toBe(DEFAULT_STORAGE_ADAPTER);
    expect(field?.choices).toEqual(['storage.local', 'storage.folder']);
  });

  it('defaults storage to this machine (storage.local) on a new install and shows it in doctor', async () => {
    const home = tempDir('cardea-s8-30-local-') as HomePath;
    const { registry } = createAdapterMechanism();

    const result = await runWizard({
      registry,
      scripted: true,
      answers: {
        slug: 'front-desk',
        brand: 'Example Studio',
        'recording.audio_default': false,
      },
      apply: async (input) => {
        const res = await applyWizard(
          { home, registry, mode: 'init', by: { actor: 'operator', via: 'cli', confirmedVia: 'yes-flag' } },
          input,
        );
        return res.ok ? { ok: true } : { ok: false, reason: res.reason };
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.answers[STORAGE_ADAPTER_KEY]).toBe('storage.local');

    const sys = await openSystemStore(home);
    try {
      const choice = installStorageChoice(await sys.installSettings());
      expect(choice).toEqual({ adapter: 'storage.local' });
    } finally {
      await sys.close();
    }

    const findings = await runDoctor({ home, env: { ...process.env, CARDEA_PORT: '0' } });
    expect(findings.some((f) => f.level === 'ok' && f.message.includes('storage.local'))).toBe(true);
  });

  it('stores storage.folder and folder path when changed in the wizard and shows it in doctor', async () => {
    const home = tempDir('cardea-s8-30-folder-') as HomePath;
    const destFolder = tempDir('cardea-s8-30-dest-');
    const { registry } = createAdapterMechanism();

    const result = await runWizard({
      registry,
      scripted: true,
      answers: {
        slug: 'front-desk',
        brand: 'Example Studio',
        [STORAGE_ADAPTER_KEY]: 'storage.folder',
        [STORAGE_FOLDER_KEY]: destFolder,
        'recording.audio_default': false,
      },
      apply: async (input) => {
        const res = await applyWizard(
          { home, registry, mode: 'init', by: { actor: 'operator', via: 'cli', confirmedVia: 'yes-flag' } },
          input,
        );
        return res.ok ? { ok: true } : { ok: false, reason: res.reason };
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const sys = await openSystemStore(home);
    try {
      const choice = installStorageChoice(await sys.installSettings());
      expect(choice).toEqual({ adapter: 'storage.folder', folder: destFolder });
    } finally {
      await sys.close();
    }

    const findings = await runDoctor({ home, env: { ...process.env, CARDEA_PORT: '0' } });
    expect(
      findings.some((f) => f.level === 'ok' && f.message.includes('storage.folder') && f.message.includes(destFolder)),
    ).toBe(true);
  });
});

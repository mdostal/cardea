// Checks the shipping files: the MIT licence and the manifests that name it
// (B1.15), the pull request template's required items and .env.example.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');

const manifests = ['package.json', 'packages/conversation/package.json', 'apps/receptionist/package.json'];

describe('licence', () => {
  it('licence file and manifests agree', () => {
    const licence = read('LICENSE');
    expect(licence.split('\n')[0]).toBe('MIT License');
    expect(licence).toMatch(/^Copyright \(c\) \d{4} Mathew Dostal$/m);
    expect(licence).toContain('Permission is hereby granted, free of charge, to any person obtaining a copy');
    expect(licence).toContain('THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND');
    for (const manifest of manifests) {
      expect(JSON.parse(read(manifest)).license, manifest).toBe('MIT');
    }
  });
});

describe('pull request template', () => {
  const template = read('.github/pull_request_template.md');

  it('asks for the ticket, phase and story', () => {
    expect(template).toMatch(/^Ticket: PANT-<n>$/m);
    expect(template).toContain('Phase:');
    expect(template).toContain('Story:');
  });

  it('asks for the verify output, the gate summary and the demonstration output', () => {
    expect(template).toContain('npm run verify');
    expect(template).toContain('VERIFY OK');
    expect(template).toContain('<!-- pantheon-gate -->');
    expect(template).toContain('<!-- /pantheon-gate -->');
    expect(template).toContain('scripts/gate-summary');
    expect(template).toMatch(/## Demonstration/);
  });

  it('carries the checklist, including the scrub diff read', () => {
    for (const item of [
      '- [ ] `npm run verify` passed locally',
      '- [ ] The gate summary is current',
      '- [ ] No personal data',
      '- [ ] Docs updated',
      '- [ ] A person read the `.pHive/` scrub diff',
    ]) {
      expect(template).toContain(item);
    }
  });
});

describe('.env.example', () => {
  const lines = read('.env.example').split('\n');

  it('lists setting names only, with no values', () => {
    for (const line of lines) {
      expect(line, line).not.toMatch(/=\s*\S/);
    }
  });

  it('names the instance settings', () => {
    for (const name of [
      'CARDEA_HOME',
      'CARDEA_HOST',
      'CARDEA_PORT',
      'CARDEA_PUBLIC_PORT',
      'CARDEA_PUBLIC_HOST',
      'CARDEA_PUBLIC_BASE_URL',
    ]) {
      expect(
        lines.some((line) => new RegExp(`^#\\s*${name}=?$`).test(line.trim())),
        name,
      ).toBe(true);
    }
  });
});

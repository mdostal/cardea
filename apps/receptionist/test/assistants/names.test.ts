// PANT-3519: each receptionist goes by its own name under the company, never the company four times.
import { describe, expect, it } from 'vitest';
import { jobOf, type NameInput, receptionistNames } from '../../src/assistants/names.js';

const namesOf = (all: NameInput[]): Record<string, string> =>
  Object.fromEntries([...receptionistNames(all)].map(([slug, one]) => [slug, one.name]));

describe('receptionistNames', () => {
  it('names four receptionists of one company by who answers and what it does', () => {
    const brand = 'Example Co';
    expect(
      namesOf([
        { slug: 'example', brand, job: 'external-receptionist', assistant: 'Emily' },
        { slug: 'example-screener', brand, job: 'general-screener', assistant: 'Emily' },
        { slug: 'example-sales', brand, assistant: 'Sam' },
        { slug: 'example-team', brand, assistant: brand },
      ]),
    ).toEqual({
      example: 'Emily, front desk',
      'example-screener': 'Emily, screener',
      'example-sales': 'Sam, sales',
      'example-team': 'Team assistant',
    });
  });

  it("uses the operator's own name, trimmed, and the default again when it is cleared", () => {
    const one: NameInput = { slug: 'acme', brand: 'Acme', job: 'general-screener', assistant: 'Ada' };
    expect(namesOf([{ ...one, label: '  Night line ' }])).toEqual({ acme: 'Night line' });
    expect(namesOf([{ ...one, label: '   ' }])).toEqual({ acme: 'Ada, screener' });
    expect(namesOf([{ ...one, label: null }])).toEqual({ acme: 'Ada, screener' });
  });

  it('adds the job on a clash, then the short name, so no two read the same', () => {
    const names = namesOf([
      { slug: 'a', brand: 'Acme', assistant: 'Ada', label: 'Desk' },
      { slug: 'b', brand: 'Acme', assistant: 'Ada', label: 'desk', job: 'sales' },
      { slug: 'c', brand: 'Acme', assistant: 'Ada' },
      { slug: 'd', brand: 'Acme', assistant: 'Ada' },
      { slug: 'e', brand: 'Acme', label: 'Ada (c)' },
    ]);
    expect(names.a).toBe('Desk');
    expect(names.b).toBe('desk, sales');
    expect(new Set(Object.values(names).map((n) => n.toLowerCase())).size).toBe(5);
    expect(names.c).toBe('Ada (c)');
    expect(names.d).toBe('Ada (d)');
    expect(names.e).toBe('Ada (c) (e)');
  });

  it('keeps names unique across two organisations of one install', () => {
    expect(
      namesOf([
        { slug: 'acme', brand: 'Acme', job: 'external-receptionist', assistant: 'Ada' },
        { slug: 'globex', brand: 'Globex', job: 'external-receptionist', assistant: 'Ada' },
        { slug: 'globex-sales', brand: 'Globex', assistant: 'Globex' },
      ]),
    ).toEqual({ acme: 'Ada, front desk (acme)', globex: 'Ada, front desk (globex)', 'globex-sales': 'Sales' });
  });

  it('falls back to the short name when nothing else says who or what', () => {
    expect(namesOf([{ slug: 'acme', brand: 'Acme', assistant: 'Acme' }])).toEqual({ acme: 'acme' });
  });
});

describe('jobOf', () => {
  it('prefers the stored job, then reads the slug ending setup gave', () => {
    expect(jobOf('acme-team', 'sales')).toBe('sales');
    expect(jobOf('acme-team')).toBe('internal-assistant');
    expect(jobOf('acme-front-desk', null)).toBe('external-receptionist');
    expect(jobOf('acme')).toBeNull();
  });
});

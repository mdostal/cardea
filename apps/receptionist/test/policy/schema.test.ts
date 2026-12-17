// S13.5 (PANT-2938): the calendar policy format. The example file in the repository parses, the
// operator's kind of rules can be written in it, and a file that could not be enforced is refused with
// problems that name the key and never echo the operator's links or reasons.
import { describe, expect, it } from 'vitest';
import { parseCalendarPolicy } from '../../src/policy/index.js';
import { CLIENTS_LINK, examplePolicy, exampleYaml, INSIDERS_LINK, OUTSIDERS_LINK } from './support.js';

const minimal = (extra = '') =>
  `version: 1\ntime_zone: America/Chicago\nbooking_tiers:\n  outsiders:\n    link: ${OUTSIDERS_LINK}\n${extra}`;

describe('S13.5 calendar policy format', () => {
  it('reads the example file: blocks, approval-only windows, tiers, segments and fallbacks', () => {
    const policy = examplePolicy();
    expect(policy.time_zone).toBe('America/Chicago');
    expect(policy.segment_minutes).toBe(60);
    expect(policy.hard_blocks.map((b) => [b.days.length, b.start, b.end])).toEqual([
      [5, '06:00', '10:00'],
      [7, '00:00', '06:00'],
    ]);
    expect(policy.approval_only).toHaveLength(1);
    expect(policy.booking_tiers.outsiders).toMatchObject({ levels: ['public'], link: OUTSIDERS_LINK });
    expect(policy.booking_tiers.clients).toMatchObject({ levels: ['client'], link: CLIENTS_LINK });
    expect(policy.booking_tiers.insiders).toMatchObject({ levels: ['insider'], link: INSIDERS_LINK });
    expect(policy.fallbacks).toEqual(['evening_window', 'async_video', 'screener_call']);
    expect(policy.evening_window).toEqual({ start: '21:00', end: '23:00' });
    expect(policy.screener_call_min_lead_days).toBe(7);
  });

  it('carries only invented example.com links', () => {
    const links = exampleYaml().match(/https?:\/\/[^\s\]]+/g) ?? [];
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(new URL(link).hostname.endsWith('example.com'), link).toBe(true);
  });

  it('fills the defaults of a short file and accepts day names written out', () => {
    const parsed = parseCalendarPolicy(
      minimal('hard_blocks:\n  - { days: [Monday, Fri], start: "06:00", end: "10:00" }\n'),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.policy).toMatchObject({ segment_minutes: 60, fallbacks: [], screener_call_min_lead_days: 7 });
    expect(parsed.policy.hard_blocks[0]?.days).toEqual(['mon', 'fri']);
  });

  it.each([
    ['a plain http page', minimal().replace('https://', 'http://'), 'booking_tiers.outsiders.link'],
    [
      'a block that ends before it starts',
      minimal('hard_blocks:\n  - { days: [mon], start: "10:00", end: "06:00" }\n'),
      'hard_blocks.0',
    ],
    ['an unknown key', minimal('weekends_off: true\n'), 'weekends_off'],
    ['an unknown time zone', minimal().replace('America/Chicago', 'Mars/Olympus'), 'time_zone'],
    ['an evening fallback without its window', minimal('fallbacks: [evening_window]\n'), 'evening_window'],
    ['segments of 50 minutes', minimal('segment_minutes: 50\n'), 'segment_minutes'],
    [
      'a level in two tiers',
      minimal('').replace('outsiders:\n', 'outsiders:\n    levels: [public]\n') +
        '  clients:\n    levels: [public]\n    link: https://example.com/book/clients\n',
      'booking_tiers.clients.levels',
    ],
    [
      'an insiders page under the outsiders page',
      `${minimal()}  insiders:\n    link: ${OUTSIDERS_LINK}/internal\n`,
      'booking_tiers.insiders',
    ],
    ['a second version', minimal().replace('version: 1', 'version: 2'), 'version'],
  ])('refuses %s, naming the key', (_name, yaml, key) => {
    const parsed = parseCalendarPolicy(yaml);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.problems.join('\n')).toContain(key);
  });

  it('never echoes a link or a reason in its problems', () => {
    const yaml = `${minimal('hard_blocks:\n  - { days: [mon], start: "10:00", end: "06:00", reason: "Private family thing" }\n')}  insiders:\n    link: ${OUTSIDERS_LINK}/internal\n`;
    const parsed = parseCalendarPolicy(yaml);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    const text = parsed.problems.join('\n');
    expect(text).not.toContain('example.com');
    expect(text).not.toContain('Private family thing');
  });

  it('refuses text that is not YAML, and YAML aliases', () => {
    expect(parseCalendarPolicy('version: [1').ok).toBe(false);
    expect(parseCalendarPolicy(`a: &x 1\nb: *x\n${minimal()}`).ok).toBe(false);
  });
});

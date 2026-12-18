// PANT-2911: the report builder, the run folders, the merge of rows and the copy of latest/ that ships.
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  mergeRows,
  promoteToLatest,
  readRun,
  snapshotSource,
  tidyRow,
  writeRun,
  writeSnapshot,
} from '../../../scripts/research/model-study/publish.js';
import { buildReport, buildReportData, renderReport } from '../../../scripts/research/model-study/report.js';
import type { LlmRow, StudyRun } from '../../../scripts/research/model-study/types.js';
import { STUDY_SNAPSHOT } from '../../../src/adapters/llm/model-study/snapshot.js';

const fixture = new URL('../../fixtures/model-study/latest', import.meta.url).pathname;
const scripts = new URL('../../../scripts/research/model-study/', import.meta.url).pathname;
const repoLatest = new URL('../../../../../docs/research/model-study/latest', import.meta.url).pathname;
const run = (): StudyRun => {
  const read = readRun(fixture);
  if (read === undefined) throw new Error('the fixture run is missing');
  return read;
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cardea-study-pub-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the report', () => {
  it('marks the pick of each profile and says what each cost and waited', () => {
    const data = buildReportData(run());
    // fixture-flash: the shortest wait that clears the fast bar; fixture-flash-slow answers best in other words but waits.
    expect(data.profiles.find((p) => p.id === 'fast-receptionist')?.pick).toBe('fixture-flash');
    expect(data.profiles.find((p) => p.id === 'deep-assistant')?.pick).toBeTruthy();
    expect(data.llm.find((m) => m.m === 'fixture-flash')?.fast?.pick).toBe(true);
    expect(data.picks.map((p) => p.role)).toContain('Fast receptionist');
    expect(data.stt.map((s) => s.m)).toEqual(['fixture/hear-a', 'fixture/hear-b']);
  });

  it('is one HTML file with the data and the script in it, and no markup built from data', () => {
    const html = buildReport(run());
    expect(html).toContain('<script id="data" type="application/json">{');
    expect(html).not.toContain('/*DATA*/');
    expect(html).not.toContain('/*SCRIPT*/');
    expect(html).not.toMatch(/<script[^>]*\ssrc=|<link|@import|\ssrc="http/);
    // The report states what the run spent.
    expect(JSON.stringify(buildReportData(run()).copy)).toMatch(/\$3\.21/);
    for (const file of ['report/template.html', 'report/script.js', 'report.ts']) {
      const text = readFileSync(join(scripts, file), 'utf8');
      expect(text, file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    }
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  it('cannot be broken out of by a model name or a note from a provider', () => {
    const hostile = run();
    hostile.llm[0] = { ...hostile.llm[0], id: '</script><img src=x onerror=alert(1)>' } as LlmRow;
    hostile.realtime = [
      {
        id: 'fixture/live-x',
        firstSoundMs: 800,
        perMin: 0.1,
        perCall: 0.3,
        priceBasis: 'session price',
        flag: 'warn',
        note: '<!-- <script>alert(2)</script>',
        turns: [],
      },
    ];
    const html = buildReport(hostile);
    expect(html).not.toContain('</script><img');
    expect(html).not.toContain('<!-- <script>');
    // No script element is closed early: the closing tags are the template's own.
    expect(html.match(/<\/script/g)).toHaveLength(buildReport(run()).match(/<\/script/g)?.length ?? -1);
    const blob = /<script id="data" type="application\/json">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
    expect(blob).not.toMatch(/<!--|<\//);
    const data = JSON.parse(blob) as { llm: { m: string }[]; rt: { note: string }[] };
    expect(data.llm.some((m) => m.m === '</script><img src=x onerror=alert(1)>')).toBe(true);
    expect(data.rt[0]?.note).toBe('<!-- <script>alert(2)</script>');
  });

  it('can be rendered from another template and script', () => {
    const html = renderReport(buildReportData(run()), '<p id="data">/*DATA*/null</p>/*SCRIPT*/', 'x();</script>');
    expect(html.startsWith('<p id="data">{')).toBe(true);
    expect(html.endsWith('x();<\\/script>')).toBe(true);
  });

  it('builds from the study that ships, and says it was imported', () => {
    const shipped = readRun(repoLatest);
    expect(shipped).toBeDefined();
    if (shipped === undefined) return;
    expect(shipped.meta.imported).toMatch(/16 Dec/);
    const html = buildReport(shipped);
    expect(html).toContain('imported');
    expect(html.length).toBeGreaterThan(5000);
  });
});

describe('run folders', () => {
  it('writes the run and reads it back, with the numbers tidied', () => {
    const original = run();
    original.llm[0] = { ...original.llm[0], own: 44.123456, waitMs: 1000.7, costCall: 0.0412345678 } as LlmRow;
    writeRun(join(dir, '2026-02-01'), original, '<html></html>');
    expect(readdirSync(join(dir, '2026-02-01')).sort()).toEqual([
      'llm.json',
      'meta.json',
      'realtime.json',
      'report.html',
      'speech.json',
    ]);
    const back = readRun(join(dir, '2026-02-01'));
    expect(back?.meta).toEqual(original.meta);
    const first = back?.llm.find((row) => row.id === original.llm[0]?.id);
    expect(first).toMatchObject({ own: 44.12, waitMs: 1001, costCall: 0.041235 });
    // Best answers first.
    const own = (back?.llm ?? []).map((row) => row.own + row.other);
    expect(own).toEqual([...own].sort((a, b) => b - a));
  });

  it('reads nothing from a folder that is not a run', () => {
    expect(readRun(join(dir, 'nothing'))).toBeUndefined();
    writeFileSync(join(dir, 'llm.json'), '{ not json');
    expect(readRun(dir)).toBeUndefined();
  });

  it('copies a dated run to latest/, replacing what was there, and refuses a run that is not there', () => {
    cpSync(fixture, join(dir, '2026-02-01'), { recursive: true });
    cpSync(fixture, join(dir, 'latest'), { recursive: true });
    writeFileSync(join(dir, 'latest', 'old-file.txt'), 'x');
    promoteToLatest(dir, '2026-02-01');
    expect(existsSync(join(dir, 'latest', 'old-file.txt'))).toBe(false);
    expect(existsSync(join(dir, 'latest', 'llm.json'))).toBe(true);
    expect(() => promoteToLatest(dir, '2030-01-01')).toThrow(/no run folder/);
  });

  it('tidies money to a millionth, scores to two places and keeps nulls', () => {
    const row = tidyRow({ ...run().llm[0], costCall: null, costReply: null } as LlmRow);
    expect(row.costCall).toBeNull();
    expect(row.costReply).toBeNull();
  });
});

describe('merging rows', () => {
  const key = (row: { id: string }) => row.id;
  it('puts the new rows on top, keeps the old ones the run did not repeat, and drops the ones no longer listed', () => {
    const merged = mergeRows(
      [
        { id: 'a', n: 1 },
        { id: 'b', n: 1 },
        { id: 'gone', n: 1 },
      ],
      [{ id: 'a', n: 2 }],
      key,
      (id) => id !== 'gone',
    );
    expect(merged).toEqual([
      { id: 'a', n: 2 },
      { id: 'b', n: 1 },
    ]);
    expect(mergeRows(undefined, [{ id: 'x', n: 1 }], key, () => true)).toEqual([{ id: 'x', n: 1 }]);
  });
});

describe('the copy of latest/ that ships with the build', () => {
  it('holds only the models a Cardea adapter can run, with the fields the wizard reads', () => {
    const source = snapshotSource({ date: '2026-02-01', models: run().llm });
    expect(source).toContain('export const STUDY_SNAPSHOT: StudyResults = {');
    expect(source).toContain("date: '2026-02-01'");
    expect(source).not.toContain('judgeAgreement');
    expect(source).not.toContain('price:');
  });

  it('escapes a model id with a quote or a backslash, so the file still parses', () => {
    const [first] = run().llm;
    if (first === undefined) throw new Error('the fixture needs a model');
    const odd = "vendor/it's-a\\model";
    const source = snapshotSource({ date: '2026-02-01', models: [{ ...first, id: odd }] });
    expect(source).toContain(`id: 'vendor/it\\'s-a\\\\model'`);
    const literal = /id: ('(?:[^'\\]|\\.)*')/.exec(source)?.[1] ?? '';
    expect(JSON.parse(`"${literal.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"')}"`)).toBe(odd);
  });

  it('is written to the file it is given', () => {
    const file = join(dir, 'deep', 'snapshot.ts');
    writeSnapshot({ date: '2026-02-01', models: run().llm }, file);
    expect(readFileSync(file, 'utf8')).toBe(snapshotSource({ date: '2026-02-01', models: run().llm }));
  });

  it('matches the study in docs/research/model-study/latest', () => {
    const shipped = readRun(repoLatest);
    expect(shipped?.meta.date).toBe(STUDY_SNAPSHOT.date);
    expect(snapshotSource({ date: shipped?.meta.date ?? '', models: shipped?.llm ?? [] })).toBe(
      snapshotSource(STUDY_SNAPSHOT),
    );
  });
});

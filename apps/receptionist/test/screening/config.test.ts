import { describe, expect, it } from 'vitest';
import { DEFAULT_QUESTIONS, parseScreeningConfig, ScreeningConfigError } from '../../src/screening/index.js';
import { baseInput, FICTIONAL_E164 } from './fixtures.js';

function rejectedFields(input: unknown): string[] {
  try {
    parseScreeningConfig(input);
  } catch (error) {
    expect(error).toBeInstanceOf(ScreeningConfigError);
    return (error as ScreeningConfigError).issues.map((issue) => issue.field);
  }
  return [];
}

describe('screening config', () => {
  it('validation table', () => {
    const target = baseInput().forwardTargets[0];
    const cases: [string, unknown, string][] = [
      [
        'invalid number',
        { ...baseInput(), forwardTargets: [{ ...target, e164: '+1 555 1234' }] },
        'forwardTargets.0.e164',
      ],
      [
        'duplicate target id',
        { ...baseInput(), forwardTargets: [target, { ...target, label: 'Other desk' }] },
        'forwardTargets.1.id',
      ],
      [
        'uppercase target id',
        { ...baseInput(), forwardTargets: [{ ...target, id: 'Studio-Desk' }] },
        'forwardTargets.0.id',
      ],
      [
        'uppercase question id',
        { ...baseInput(), questions: [{ id: 'Name', ask: 'Name?', required: true }] },
        'questions.0.id',
      ],
      [
        '11 segments',
        { ...baseInput(), operatorSegments: Array.from({ length: 11 }, (_, i) => `Segment ${'x'.repeat(i)}`) },
        'operatorSegments',
      ],
      ['unknown key', { ...baseInput(), dialAnything: true }, 'dialAnything'],
      [
        'number in a label',
        { ...baseInput(), forwardTargets: [{ ...target, label: 'Desk 0123' }] },
        'forwardTargets.0.label',
      ],
      ['long name', { ...baseInput(), receptionistName: 'x'.repeat(61) }, 'receptionistName'],
      [
        '7 questions',
        { ...baseInput(), questions: Array.from({ length: 7 }, (_, i) => ({ id: `q${i}`, ask: 'Why?' })) },
        'questions',
      ],
      [
        '4 targets',
        { ...baseInput(), forwardTargets: ['a', 'b', 'c', 'd'].map((id) => ({ ...target, id })) },
        'forwardTargets',
      ],
    ];
    for (const [name, input, field] of cases) {
      expect(rejectedFields(input), name).toContain(field);
    }

    const stripped = parseScreeningConfig({
      ...baseInput(),
      operatorSegments: ['Small\u0000 design\u001b agencies\n'],
    });
    expect(stripped.operatorSegments).toEqual(['Small design agencies']);
  });

  it('normalises numbers and fills the defaults', () => {
    const config = parseScreeningConfig({
      receptionistName: 'Example Studio',
      forwardTargets: [{ id: 'desk', label: 'Desk', e164: '+44 (0)20 7946 0123' }],
    });
    expect(config.forwardTargets[0]?.e164).toBe(FICTIONAL_E164);
    expect(config.questions.map((q) => q.id)).toEqual(DEFAULT_QUESTIONS.map((q) => q.id));
    expect(config.operatorSegments).toEqual([]);
    expect(config.greeting).toContain('Example Studio');
    expect(config.closingLines.messageTaken).toBeTruthy();
  });
});

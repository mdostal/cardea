// Puts the conversations of `date-cases.ts` through the real gate and the page's own look (s46-dates, PANT-4343).
import { expect, it } from 'vitest';
import { NAMES_TIME } from '../../src/outgoing/gate.js';
import type { Case } from './date-cases.js';
import { REASONS } from './date-cases-reasons.js';
import { FREE, MAIL, rig } from './date-rig.js';

export const NOW = Date.parse('2026-03-02T15:00:00.000Z');

/** The conversation, with everything of ours in it sent through the gate. */
export async function told(c: Case) {
  const parts = c.down
    ? [{ name: FREE.name }]
    : [
        {
          ...FREE,
          busy: [...(c.busy ?? []), ...(c.booked ? [c.booked] : [])].map(([start, end]) => ({ start, end })),
          meetings: c.booked ? [{ start: c.booked[0], end: c.booked[1], people: [MAIL] }] : [],
        },
      ];
  const r = await rig(parts, c.now === undefined ? NOW : Date.parse(c.now));
  if (c.booked) await r.booking(...c.booked);
  for (const line of c.talk)
    if (line.startsWith('T ')) await r.heard(line.slice(2));
    else expect(await r.why(line.slice(2))).toBe('it left');
  return r;
}
/** What happens to it by itself, and the reasons a person sees before their yes. */
export async function outcome(c: Case): Promise<{ alone: string; reasons: string[] }> {
  const r = await told(c);
  const reasons = (await r.look(c.ours)).map(({ text }) => text);
  return { alone: await r.why(c.ours, { automatic: true, to: { contactIds: [r.id] } }), reasons };
}

/** The one message among them that names no day and no time. */
const NAMES_NONE = 'Happy to have you. Which day suits you best?';

export const checked = (cases: readonly Case[]) =>
  it.each(cases.map((one) => [`${one.id}, ${one.hold ? 'wrong' : 'right'}: ${one.ours.slice(0, 80)}`, one] as const))(
    '%s',
    async (_name, one) => {
      const { alone, reasons } = await outcome(one);
      expect(alone).toBe(one.ours === NAMES_NONE ? 'it left' : NAMES_TIME);
      expect(reasons).toEqual(REASONS[one.id] ?? []);
      expect(reasons.length > 0).toBe(one.hold);
    },
  );

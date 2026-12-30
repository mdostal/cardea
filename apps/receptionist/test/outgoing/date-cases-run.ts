// Puts the conversations of `date-cases.ts` through the real gate and the page's own look (s46-dates, PANT-4343).
import { expect } from 'vitest';
import type { Case } from './date-cases.js';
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

// https://circleback.ai/docs/api/meetings/list-meetings
// No `presence` (PANT-2763): this adapter reads no status of Circleback's bot in a room, so a removal of
// the notetaker comes from the operator (meetings.fallback.report).
import type { AdapterDescriptor, DoctorFinding, Secret } from '@cardea/conversation';
import { z } from 'zod';
import type { NotesSource } from '../../contracts/notes-source.js';
import { circlebackGuide } from '../provider-guides.js';

const base = 'https://circleback.ai/api/meetings';
const meeting = z.object({
  id: z.string().regex(/^[\w-]+$/),
  createdAt: z.iso.datetime({ offset: true }),
  status: z.string(),
  attendees: z.array(z.object({ name: z.string().nullish(), email: z.string().nullish() })),
  notes: z.string().nullish(),
  duration: z.number().nonnegative().nullish(),
  actionItems: z.array(z.object({ title: z.string(), description: z.string().nullish() })).nullish(),
});
const transcript = z.array(z.object({ speaker: z.string(), text: z.string(), timestamp: z.number() }));
const windowMs = 600_000;

async function get(key: Secret, url: URL, signal: AbortSignal) {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${key.reveal()}` },
    redirect: 'error',
    signal,
  });
  if (!response.ok) throw new Error('Circleback request failed');
  return response;
}

async function page(key: Secret, url: URL, signal: AbortSignal) {
  const response = await get(key, url, signal);
  const rows = z.array(meeting).parse(await response.json());
  const link = response.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
  const next = link ? new URL(link, base) : undefined;
  if (next && (next.origin !== url.origin || next.pathname !== url.pathname)) throw new Error('Invalid pagination');
  return { rows, next };
}

// Called by the host with this adapter's scoped key. DoctorContext stays presence-only.
export async function checkCircleback(key: Secret): Promise<DoctorFinding> {
  try {
    await page(key, new URL(base), AbortSignal.timeout(10000));
    return { level: 'ok', message: 'Circleback accepted the key and returned a meeting list.' };
  } catch (error) {
    return {
      level: 'fail',
      message:
        error instanceof z.ZodError || error instanceof SyntaxError
          ? 'Unexpected Circleback meeting list format.'
          : 'Circleback request failed. Check the connection and API key.',
    };
  }
}

export function circlebackSource(key: Secret): NotesSource {
  return {
    async find(start, overlaps, signal) {
      let url: URL | undefined = new URL(base);
      url.searchParams.set('ownership', 'All');
      url.searchParams.set('createdAtGte', new Date(start - windowMs).toISOString());
      url.searchParams.set('createdAtLte', new Date(start + windowMs).toISOString());
      const candidates: z.infer<typeof meeting>[] = [];
      const seen = new Set<string>();
      while (url) {
        if (seen.has(url.href)) throw new Error('Repeated page');
        seen.add(url.href);
        const result = await page(key, url, signal);
        for (const row of result.rows) {
          if (
            Math.abs(Date.parse(row.createdAt) - start) <= windowMs &&
            row.attendees.some((a) => [a.email, a.name].some((v) => v?.trim() && overlaps(v.trim())))
          )
            candidates.push(row);
        }
        url = result.next;
      }
      const distance = (row: z.infer<typeof meeting>) => Math.abs(Date.parse(row.createdAt) - start);
      candidates.sort((a, b) => distance(a) - distance(b));
      const [match, other] = candidates;
      if (
        !match ||
        (other && distance(match) === distance(other)) ||
        match.status !== 'READY' ||
        match.notes == null ||
        match.duration == null ||
        !match.actionItems
      )
        return;
      const response = await get(key, new URL(`https://circleback.ai/api/meeting/${match.id}/transcript`), signal);
      const turns = transcript.parse(await response.json());
      if (!turns.length) return;
      return {
        notes: match.notes,
        seconds: match.duration,
        attendees: match.attendees.map((a) => [a.name, a.email].filter(Boolean).join(' ')).filter(Boolean),
        actions: match.actionItems.map((a) => [a.title, a.description].filter(Boolean).join(' — ')),
        transcript: turns.map((t) => `${t.speaker}: ${t.text}`).join('\n'),
      };
    },
  };
}

export const circleback: AdapterDescriptor<'notes_source'> = {
  id: 'notes_source.circleback',
  capability: 'notes_source',
  descriptorVersion: 1,
  firstParty: true,
  title: 'Circleback',
  summary: 'Compare recordings with Circleback using this receptionist’s model.',
  settingsVersion: 1,
  settingsSchema: z.strictObject({}),
  secrets: [
    { name: 'API_KEY', purpose: 'Read Circleback meetings and transcripts', required: true, receptionistOnly: true },
  ],
  guide: circlebackGuide,
  wizardSteps: [
    {
      id: 'api_key',
      title: 'Circleback API key',
      help: 'In Circleback, open Settings → API keys and create a key. Paste it here. Matching notes and transcripts go to this receptionist’s model after recording.',
      fields: [{ name: 'API_KEY', label: 'Circleback API key', kind: 'secret', required: true }],
    },
  ],
  async doctor(ctx) {
    return (await ctx.hasSecret('API_KEY')) ? [{ level: 'note', message: 'Circleback key is set.' }] : [];
  },
  async create(scope) {
    const key = await scope.secrets.get('API_KEY');
    if (!key) throw new Error('Missing Circleback key');
    return circlebackSource(key);
  },
};

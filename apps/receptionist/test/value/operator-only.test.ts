// S21.4 (s21-value-rating, PANT-3402, D38, D46): the rating is the operator's. A canary planted in a reason
// is absent from the guest channel, from a guest-scoped token, from the meeting opening, from drafts and
// from the contacts sink. The operator reads it through read_sensitive operations, with outside text in
// the untrusted envelope, and the value.rated event goes to the operator's stream only, with no text in
// it. Placeholder data only.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { valueEvent } from '../../src/core/value.js';
import { createEventBus } from '../../src/events/bus.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { rateBooking } from '../../src/value/service.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { slug } from '../store/fixtures.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';
import { fakeClock } from '../support/record-events.js';
import { giveBrief, kindModel, SLOT } from './fixtures.js';

const CANARY = 'canary-bluebird-7f3';
const PAGE = `https://${CANARY}.example/`;
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../../src');

let h: FakeInstall;
beforeEach(async () => {
  h = fakeInstall();
  expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
});
afterEach(async () => {
  await h.close();
  expect(h.outbound).toEqual([]);
});

async function rateWithCanary() {
  const file = await openReceptionistFile(h.home, slug(SLUG));
  try {
    const { openBookingStore } = await import('../../src/booking/index.js');
    const b = await (await openBookingStore(file.store)).create({
      eventTypeId: '101',
      slotStart: SLOT,
      state: 'booked',
      attendeeName: 'Avery Example',
      attendeeEmail: 'avery@northwind.example',
      attendeeTimeZone: 'UTC',
      note: 'We want to buy the yearly support plan.',
    });
    await giveBrief(file.store, b.id, PAGE);
    const rated = await rateBooking(file.store, b.id, { llm: kindModel('buy') });
    if (!rated) throw new Error('not rated');
    expect(JSON.stringify(rated.rating.reasons)).toContain(CANARY);
    return rated.rating;
  } finally {
    await file.close();
  }
}

/** Every source file a module reaches at run time through relative imports, the module itself included. */
function reach(entries: string[]): Set<string> {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    // Type-only imports carry no code at run time.
    const text = readFileSync(file, 'utf8').replace(/(?:import|export)\s+type\s[^;]*;/g, '');
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const spec = (m[1] as string).replace(/\.js$/, '.ts');
      const target = resolve(dirname(file), spec);
      const candidates = [target, `${target}.ts`, join(target, 'index.ts')];
      const found = candidates.find((c) => {
        try {
          return statSync(c).isFile();
        } catch {
          return false;
        }
      });
      if (found) queue.push(found);
    }
  }
  return seen;
}

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const path = join(dir, d.name);
    if (d.isDirectory()) return tsFiles(path);
    return d.name.endsWith('.ts') ? [path] : [];
  });
}

describe('S21.4: a canary in a reason stays with the operator', () => {
  it('the operator API returns it only in the untrusted envelope; a guest-scoped token is refused', async () => {
    const rating = await rateWithCanary();
    const deps = { home: h.home, services: h.services };
    const approvals = createTerminalApprovals({ ...deps, ops: operations });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { ...deps, approvals }),
    });
    await app.ready();
    const guest = createMcpServer(operations, { ...deps, approvals }, { scope: 'read' });
    const full = createMcpServer(operations, { ...deps, approvals }, { scope: 'full' });
    try {
      const shown = await app.inject({
        method: 'POST',
        url: '/api/v1/operations/value.rating.get',
        headers: bearer(TOKEN),
        payload: { slug: SLUG, item: 'booking', id: rating.item.id },
      });
      expect(shown.statusCode).toBe(200);
      const body = shown.json() as { data: { rating: { score: number; band: string } }; untrusted: unknown };
      expect(body.data.rating).toMatchObject({ score: rating.score, band: rating.band });
      expect(JSON.stringify(body.data)).not.toContain(CANARY);
      expect(JSON.stringify(body.untrusted)).toContain(CANARY);
      const listed = await app.inject({
        method: 'POST',
        url: '/api/v1/operations/value.ratings.list',
        headers: bearer(TOKEN),
        payload: { slug: SLUG },
      });
      expect(JSON.stringify((listed.json() as { data: unknown }).data)).not.toContain(CANARY);
      const unauthenticated = await app.inject({
        method: 'POST',
        url: '/api/v1/operations/value.rating.get',
        payload: { slug: SLUG, item: 'booking', id: rating.item.id },
      });
      expect(unauthenticated.statusCode).toBe(401);
      expect(unauthenticated.body).not.toContain(CANARY);

      for (const name of ['value.rating.get', 'value.ratings.list']) {
        expect(operations.get(name)).toMatchObject({ scopes: ['read_sensitive'], mutates: false });
        const refused = await guest.callTool(name, { slug: SLUG, item: 'booking', id: rating.item.id });
        expect(JSON.stringify(refused)).not.toContain(CANARY);
        expect(JSON.stringify(refused)).toMatch(/not allowed|forbidden|unknown tool|not found/i);
      }
      const viaMcp = await full.callTool('value.rating.get', { slug: SLUG, item: 'booking', id: rating.item.id });
      expect(JSON.stringify(viaMcp)).toContain(CANARY);
    } finally {
      await guest.close();
      await full.close();
      await app.close();
    }
  });

  it('the CLI shows the operator every reason with its source', async () => {
    const rating = await rateWithCanary();
    const out = await h.run(['value', 'show', SLUG, 'booking', rating.item.id]);
    expect(out.err).toBe('');
    expect(out.out).toContain(CANARY);
    expect(out.out).toContain('brief_company_found');
    const list = await h.run(['value', 'list', SLUG, '--band', rating.band]);
    expect(list.err).toBe('');
    expect(list.out).toContain(rating.item.id);
  });

  it('value.rated reaches only the operator stream, and carries no text from the reasons', async () => {
    const rating = await rateWithCanary();
    const bus = createEventBus({ clock: fakeClock() });
    const guestSeen: unknown[] = [];
    const operatorSeen: unknown[] = [];
    bus.subscribe({ scopeId: 'rc', sessionId: 'guest-session' }, (e) => guestSeen.push(e));
    bus.subscribe({ scopeId: 'rc' }, (e) => guestSeen.push(e));
    bus.subscribeAll((e) => guestSeen.push(e));
    bus.subscribeMeetings({ scopeId: 'rc' }, (e) => guestSeen.push(e));
    bus.subscribeChat({ scopeId: 'rc' }, (e) => guestSeen.push(e));
    bus.subscribeValue({ scopeId: 'rc' }, (e) => operatorSeen.push(e));
    bus.publishValue(valueEvent('rc', rating));
    expect(guestSeen).toEqual([]);
    expect(operatorSeen).toHaveLength(1);
    expect(operatorSeen[0]).toMatchObject({ type: 'value.rated', audience: 'operator_only' });
    expect(JSON.stringify(operatorSeen)).not.toContain(CANARY);
    expect(JSON.stringify(operatorSeen)).not.toContain('northwind');
  });

  it('the guest channel, meeting openings, drafts and the contacts sink never reach the rating code', () => {
    const value = join(SRC, 'value');
    const guestSide = [
      join(SRC, 'http/public.ts'),
      ...tsFiles(join(SRC, 'public')),
      ...tsFiles(join(SRC, 'channels')),
      ...tsFiles(join(SRC, 'meetings')),
      ...tsFiles(join(SRC, 'replies')),
      ...tsFiles(join(SRC, 'contacts-outbox')),
      join(SRC, 'core/contacts-sink.ts'),
      join(SRC, 'operations/ops/contacts-sink.ts'),
      ...tsFiles(join(SRC, 'screening')),
      ...tsFiles(join(SRC, 'answers')),
      join(SRC, 'intake/draft.ts'),
    ];
    const reached = [...reach(guestSide)].map((f) => relative(SRC, f));
    // The walk follows imports for real: the meeting opening is reached from the meetings code.
    expect(reached).toContain('meetings/welcome.ts');
    expect(reached.length).toBeGreaterThan(100);
    expect(reached.filter((f) => f.startsWith(`${relative(SRC, value)}/`) || f === 'core/value.ts')).toEqual([]);
    // Nothing on that side reads the table either.
    for (const file of reached) expect(readFileSync(join(SRC, file), 'utf8'), file).not.toContain('value_ratings');
  });
});

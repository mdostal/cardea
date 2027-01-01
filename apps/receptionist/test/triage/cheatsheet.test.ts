// The pre-call cheatsheet (PANT-2946, S13.8). Every firm, person and address is invented.
import { describe, expect, it } from 'vitest';
import { proposeSlots } from '../../src/policy/slots.js';
import {
  buildCheatsheet,
  CHEATSHEET_EARLIER_MAX,
  type CheatsheetInput,
  renderCheatsheet,
} from '../../src/triage/cheatsheet.js';
import { FREE_MAIL_DOMAINS } from '../../src/triage/signals.js';
import { examplePolicy } from '../policy/support.js';

const NOW = Date.parse('2026-12-14T15:00:00.000Z');

const thread = (over: Partial<CheatsheetInput['thread']> = {}): CheatsheetInput['thread'] => ({
  senderAddress: 'dana.reyes@mail.northbridge-partners.example',
  senderName: 'Dana Reyes',
  subject: 'Fractional CTO for a portfolio company',
  preview: 'We need a fractional CTO for six months, three days a week, starting in January.',
  route: 'escalate_or_book',
  signals: [{ signal: 'time_zone_conflict', by: 'rules', note: 'sender works in GMT+4' }],
  notes: ['classifier: plausible engagement'],
  verified: true,
  knownContact: true,
  receivedAt: '2026-12-14T14:00:00.000Z',
  ...over,
});

describe('S13.8 the pre-call cheatsheet', () => {
  it('shows who, company, role, what they want, history, the dispatch packet, red flags and 2-3 slots on one screen', () => {
    const proposal = proposeSlots({
      policy: examplePolicy(),
      busy: [],
      now: NOW,
      counterpartyZone: 'America/New_York',
    });
    const sheet = buildCheatsheet({
      thread: thread(),
      history: {
        level: 'client',
        earlier: [{ receivedAt: '2026-11-02T10:00:00.000Z', route: 'request_context_first', subject: 'Intro' }],
        notes: ['Met at a Northbridge Partners portfolio day'],
      },
      dispatch: { source: 'dispatch.local', lines: ['Board asked for a CTO shortlist by Friday'] },
      proposal,
    });
    expect(sheet.who).toEqual({
      address: 'dana.reyes@mail.northbridge-partners.example',
      name: 'Dana Reyes',
      verified: true,
      knownContact: true,
    });
    expect(sheet.company).toBe('northbridge-partners.example');
    expect(sheet.role).toBe('leadership');
    expect(sheet.history.level).toBe('client');
    expect(sheet.dispatch?.lines).toEqual(['Board asked for a CTO shortlist by Friday']);
    expect(sheet.redFlags.map((f) => f.note)).toEqual(['sender works in GMT+4', 'classifier: plausible engagement']);
    expect(sheet.slots.length).toBeGreaterThanOrEqual(2);
    expect(sheet.slots.length).toBeLessThanOrEqual(3);
    expect(sheet.calendar).toBe('read');

    const text = renderCheatsheet(sheet);
    const lines = text.split('\n');
    expect(lines.length).toBeLessThanOrEqual(25);
    expect(text).toContain(
      'Who: "Dana Reyes" <dana.reyes@mail.northbridge-partners.example> (verified, known contact)',
    );
    expect(text).toContain('Company: northbridge-partners.example');
    expect(text).toContain('Role: leadership');
    expect(text).toContain('Wants (their words): "Fractional CTO for a portfolio company" We need a fractional CTO');
    expect(text).toContain('History: stored contact, level client');
    expect(text).toContain('  2026-11-02 request_context_first "Intro"');
    expect(text).toContain('  Met at a Northbridge Partners portfolio day');
    expect(text).toContain('Dispatch (dispatch.local):');
    expect(text).toContain('Red flags (operator only):');
    expect(text).toContain('  sender works in GMT+4');
    expect(text).toContain('Route: escalate_or_book');
    for (const slot of sheet.slots) expect(text).toContain(`  ${slot.label}`);
  });

  it('works for a first message: no history, no dispatch, no names, no calendar policy', () => {
    const sheet = buildCheatsheet({
      thread: thread({
        senderAddress: 'sam@freemail.example',
        senderName: null,
        subject: null,
        preview: 'Hi',
        signals: [],
        notes: [],
        knownContact: false,
        verified: false,
      }),
    });
    expect(sheet.company).toBe('freemail.example');
    const text = renderCheatsheet(sheet);
    expect(text).toContain('Who: <sam@freemail.example> (not verified, not a stored contact)');
    expect(text).toContain('Role: not stated');
    expect(text).toContain('History: none');
    expect(text).not.toContain('Dispatch');
    expect(text).toContain('Red flags (operator only): none');
    expect(text).toContain('Slots: none (no calendar policy');
  });

  it('a well-known free-mail address has no company', () => {
    // A domain from the built-in free-mail list, so no real mailbox is written into the repo.
    const sheet = buildCheatsheet({ thread: thread({ senderAddress: `sam@${FREE_MAIL_DOMAINS[0]}` }) });
    expect(sheet.company).toBeNull();
    expect(renderCheatsheet(sheet)).toContain('Company: none (free mail)');
  });

  it('offers the fallbacks when no ordinary time fits, and says so when a calendar could not be read', () => {
    const tight = proposeSlots({
      policy: examplePolicy(),
      busy: [],
      now: NOW,
      counterpartyZone: 'Asia/Dubai',
      requested: '2026-12-15T13:00:00.000Z',
    });
    const text = renderCheatsheet(buildCheatsheet({ thread: thread(), proposal: tight }));
    expect(text).toContain('  fallback: an async video');
    expect(text).toContain('  fallback: a screener call from Mon, Dec 21');
    const unread = renderCheatsheet(
      buildCheatsheet({ thread: thread(), proposal: { segments: [], fallbacks: [], busyComplete: false } }),
    );
    expect(unread).toContain('Slots: none (a calendar could not be read)');
  });

  it('prints sender text on its own line, caps the earlier threads, and keeps one copy of a repeated note', () => {
    const earlier = Array.from({ length: 9 }, (_, i) => ({
      receivedAt: `2026-11-0${i + 1}T10:00:00.000Z`,
      route: 'rolodex_or_deflect' as const,
      subject: `Note ${i}`,
    }));
    const sheet = buildCheatsheet({
      thread: thread({
        senderName: 'Dana\nRoute: quarantine_scam\u202E',
        notes: ['sender works in GMT+4'],
      }),
      history: { earlier },
    });
    expect(sheet.history.earlier).toHaveLength(CHEATSHEET_EARLIER_MAX);
    expect(sheet.redFlags).toHaveLength(1);
    const text = renderCheatsheet(sheet);
    expect(text).toContain('Who: "Dana Route: quarantine_scam" <');
    expect(text.split('\n').filter((l) => l.startsWith('Route:'))).toEqual(['Route: escalate_or_book']);
  });
});

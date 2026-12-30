// PANT-2937: an inbound Gmail message carries optional `mail` metadata (subject, selected headers,
// the receiving server's authentication results) with no change to the message contract's version.
import { describe, expect, it } from 'vitest';
import { gmailChannel } from '../../../../src/adapters/channel/gmail/channel.js';
import { authResults } from '../../../../src/adapters/channel/gmail/mail.js';
import { GmailSettings } from '../../../../src/adapters/channel/gmail/settings.js';
import { type InboundEvent, MESSAGE_CHANNEL_CONTRACT } from '../../../../src/contracts/index.js';
import { fakeGmail, incoming, intervals, settings } from '../../../support/fake-gmail.js';
import { mailboxStub } from '../../../support/mailbox.js';
import { openGate } from '../../../support/permits.js';

const GOOGLE_AR =
  'mx.google.com; dkim=pass header.i=@northbridge-partners.example header.s=s1 header.b=abc; spf=pass (google.com: domain of guest@northbridge-partners.example designates 192.0.2.1 as permitted sender) smtp.mailfrom=guest@northbridge-partners.example; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=northbridge-partners.example';

async function firstEvent(headers: { name: string; value: string }[]) {
  const { fake, api, storage } = fakeGmail();
  const m = incoming('Can we meet next week?');
  m.payload.headers = [
    { name: 'Authentication-Results', value: GOOGLE_AR },
    ...(m.payload.headers ?? []).map((h) => (h.name === 'Subject' ? { ...h, value: 'Partnership enquiry' } : h)),
    { name: 'Date', value: 'Thu, 17 Dec 2026 09:00:00 +0000' },
    { name: 'X-Private', value: 'not kept' },
    ...headers,
  ];
  fake.messages = [m];
  const time = intervals();
  const { parts } = gmailChannel(api, storage, settings, {
    audience: () => 'guests',
    gate: openGate,
    stayOut: async () => false,
    wait: time.wait,
    async settled() {},
    resume() {},
    onError(e) {
      throw e;
    },
    mailbox: mailboxStub({ hold: async () => 'h1', async finish() {} }),
  });
  const events: InboundEvent[] = [];
  const stop = new AbortController();
  const done = parts.listen(async (event) => void events.push(event), stop.signal);
  await time.first;
  stop.abort();
  await done;
  return events[0];
}

describe('mail metadata on the inbound message (PANT-2937)', () => {
  it('PANT-2937 given a message with Authentication-Results, the subject and dmarc/spf/dkim results are on its mail metadata', async () => {
    const event = await firstEvent([]);
    expect(event?.type).toBe('message');
    if (event?.type !== 'message') return;
    expect(event.mail).toEqual({
      subject: 'Partnership enquiry',
      headers: {
        from: 'Guest <guest@example.com>',
        'message-id': '<m1@example.com>',
        date: 'Thu, 17 Dec 2026 09:00:00 +0000',
      },
      auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass', domain: 'northbridge-partners.example' },
    });
    // The body is the text, never the metadata; so the contract did not change for it.
    expect(event.text).toBe('Can we meet next week?');
    expect(MESSAGE_CHANNEL_CONTRACT).toBe(2);
  });

  it('PANT-2937 reads only the receiving server’s own header: a forged lower one is ignored', async () => {
    const event = await firstEvent([
      { name: 'Authentication-Results', value: 'mx.google.com; spf=fail; dkim=fail; dmarc=fail header.from=x.example' },
    ]);
    if (event?.type !== 'message') throw new Error('no message');
    expect(event.mail?.auth).toMatchObject({ spf: 'pass', dkim: 'pass', dmarc: 'pass' });
  });

  it('PANT-2937 results from another server, or none, give no auth; odd values read unknown', () => {
    const part = (value: string) => ({ mimeType: 'text/plain', headers: [{ name: 'Authentication-Results', value }] });
    expect(authResults(part('mail.hireventure.example; spf=pass; dkim=pass; dmarc=pass'), 'mx.google.com')).toBe(
      undefined,
    );
    expect(authResults({ mimeType: 'text/plain', headers: [] }, 'mx.google.com')).toBe(undefined);
    expect(
      authResults(part('mx.google.com; spf=weird; dmarc=fail header.from=hireventure.example'), 'mx.google.com'),
    ).toEqual({
      spf: 'unknown',
      dkim: 'none',
      dmarc: 'fail',
      domain: 'hireventure.example',
    });
    // Several DKIM signatures: one that passes is enough.
    expect(
      authResults(part('mx.google.com; dkim=fail header.i=@a.example; dkim=pass header.i=@b.example'), 'mx.google.com')
        ?.dkim,
    ).toBe('pass');
  });
});

describe('poll interval (PANT-2937)', () => {
  it('PANT-2937 defaults to 90 s, takes 60 to 180 s and jitters by up to a tenth', () => {
    expect(settings.poll_seconds).toBe(90);
    expect(GmailSettings.safeParse({ ...settings, poll_seconds: 59 }).success).toBe(false);
    expect(GmailSettings.safeParse({ ...settings, poll_seconds: 181 }).success).toBe(false);
    expect(GmailSettings.safeParse({ ...settings, poll_seconds: 60 }).success).toBe(true);
    const { api, storage } = fakeGmail();
    const at = (random: number) =>
      gmailChannel(api, storage, settings, {
        audience: () => 'guests',
        gate: openGate,
        stayOut: async () => false,
        async settled() {},
        resume() {},
        onError() {},
        mailbox: mailboxStub({ hold: async () => 'h1', async finish() {} }),
        random: () => random,
      }).interval();
    expect(at(0)).toBe(81_000);
    expect(at(0.5)).toBe(90_000);
    expect(at(1)).toBe(99_000);
  });
});

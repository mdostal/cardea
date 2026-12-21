// S1.123: the carrier refuses the purchase after the receptionist and its secrets are committed.
// The receptionist stays, its phone path is pending, `doctor` fails naming the command that
// finishes it, and running that command completes the setup. However often it is run, one number
// is bought.
import { afterEach, describe, expect, it } from 'vitest';
import { freePorts } from '../support/fake-livekit.js';
import { type FakeInstall, fakeInstall, SLUG } from '../support/fake-providers.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

const RETRY = `cardea settings wizard ${SLUG} phone`;

describe('a failed phone effect (S1.123)', () => {
  it('purchase failure is retryable and never double-buys', async () => {
    install = fakeInstall({
      env: { CARDEA_PORT: String(await freePorts(1)) },
      twilio: { errors: { 'incoming.create': { status: 503 } } },
    });
    const h = install;

    const init = await h.run(['init', '--answers', h.answersFile(), '--json']);
    expect(init.err).toBe('');
    const result = JSON.parse(init.out) as { created: string[]; phone: string; phone_notes: string[] };
    // The receptionist exists; only its phone path is unfinished.
    expect(result.created).toContain('receptionist');
    expect(result.phone).toBe('pending');
    expect(result.phone_notes.join('\n')).toContain('phone: pending');
    expect(result.phone_notes.join('\n')).toContain(RETRY);
    expect(h.twilio.calls('incoming.create')).toHaveLength(1);
    const listed = JSON.parse((await h.run(['receptionist', 'list', '--json'])).out) as {
      receptionists: { slug: string; state: string }[];
    };
    expect(listed.receptionists).toEqual([expect.objectContaining({ slug: SLUG, state: 'ready' })]);
    // No number is stored, so nothing can be bound to one.
    expect((await h.run(['settings', 'show', SLUG])).out).not.toMatch(/\+1415555/);

    // The doctor fails and names the command.
    const doctor = await h.run(['doctor', '--json']);
    expect(doctor.exitCode).toBe(1);
    const failing = (JSON.parse(doctor.out) as { level: string; message: string; fix?: string }[]).filter(
      (finding) => finding.level === 'fail',
    );
    expect(failing).toHaveLength(1);
    expect(failing[0]?.message).toContain('phone: pending');
    expect(failing[0]?.fix).toContain(RETRY);

    // The command needs a person: a script's --yes is not enough, and nothing is asked of the carrier.
    const before = h.twilio.requests.length;
    const scripted = await h.run(['settings', 'wizard', SLUG, 'phone', '--yes']);
    expect(scripted.exitCode).toBe(1);
    expect(scripted.err).toMatch(/A person must confirm this in an interactive terminal/);
    const declined = await h.run(['settings', 'wizard', SLUG, 'phone'], { confirm: false });
    expect(declined.exitCode).toBe(1);
    expect(declined.err).toMatch(/Cancelled; nothing changed/);
    expect(h.twilio.requests).toHaveLength(before);

    // Still failing at the carrier: still pending, exit code 1, the receptionist untouched.
    const again = await h.run(['settings', 'wizard', SLUG, 'phone', '--json'], { confirm: true });
    expect(again.exitCode).toBe(1);
    expect(JSON.parse(again.out)).toMatchObject({ phone: 'pending', next: RETRY });
    expect(h.twilio.calls('incoming.create')).toHaveLength(2);

    // The carrier recovers: the same command finishes the setup from what was kept.
    h.twilio.setError('incoming.create', undefined);
    const finished = await h.run(['settings', 'wizard', SLUG, 'phone', '--json'], { confirm: true });
    expect(finished.err).toBe('');
    expect(finished.exitCode).toBe(0);
    expect(JSON.parse(finished.out)).toMatchObject({ receptionist: SLUG, phone: 'ready' });
    expect(h.twilio.calls('incoming.create')).toHaveLength(3);
    const bought = String(h.twilio.calls('incoming.create').at(-1)?.data.PhoneNumber);
    expect((await h.run(['settings', 'show', SLUG])).out).toContain(bought);
    expect((await h.run(['doctor'])).exitCode).toBe(0);

    // Run again, and again after that: the stored number is used and nothing more is bought.
    for (let run = 0; run < 2; run++) {
      const repeat = await h.run(['settings', 'wizard', SLUG, 'phone', '--json'], { confirm: true });
      expect(JSON.parse(repeat.out)).toMatchObject({ phone: 'ready' });
    }
    expect(h.twilio.calls('incoming.create')).toHaveLength(3);
  });

  it('a number the account already owns is used, not bought again', async () => {
    // The purchase went through at the carrier but the answer was lost: the account owns the number.
    const owned = '+14155550107';
    install = fakeInstall({ twilio: { owned: [{ sid: 'PN00000000000000000000000000000107', phoneNumber: owned }] } });
    const h = install;
    const init = await h.run([
      'init',
      '--answers',
      h.answersFile({ 'phone.buy': undefined, 'phone.number': owned }),
      '--json',
    ]);
    expect(init.err).toBe('');
    expect(JSON.parse(init.out)).toMatchObject({ phone: 'ready' });
    expect(h.twilio.calls('incoming.create')).toEqual([]);
    expect((await h.run(['settings', 'show', SLUG])).out).toContain(owned);
  });
});

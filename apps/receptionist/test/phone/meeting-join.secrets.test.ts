// J3.51: the carrier account stays in the secret store. A join, a join that fails, a leave and `doctor`
// print, log, publish and store none of it, though the carrier's own errors are full of it.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { waitFor } from '../support/fake-carrier-net.js';
import { BRIDGE_NUMBER, callStartedBy } from '../support/fake-meeting-dial.js';
import { CARRIER_SID, CARRIER_TOKEN, SLUG } from '../support/fake-providers.js';
import { type LivePhone, livePhone, until } from '../support/live-phone.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { DIGITS, dialRig, MEETING_ID, settle } from './meeting-rig.js';

const MARKERS = [CARRIER_SID, CARRIER_TOKEN];

let phone: LivePhone | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
});

const filesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });

describe('joining a meeting by phone: the carrier account (J3.51)', () => {
  it('credentials stay in the secret store', async () => {
    phone = await livePhone();
    const { h, carrier } = phone;
    const answers: unknown[] = [];
    const way_in = `${BRIDGE_NUMBER},,${DIGITS}`;
    const joining = async () => {
      const joined = await (phone as LivePhone).confirmed('meetings.join', { slug: SLUG, way_in });
      answers.push(joined.body);
      return String(joined.body.data.id);
    };
    const show = async (id: string) => {
      const shown = await (phone as LivePhone).api('meetings.show', { slug: SLUG, id });
      answers.push(shown.body);
      return shown.body.data.meeting as { state: string; reason: string | null };
    };

    // The carrier refuses, in a message that holds the account's id and token.
    h.twilio.setError('call.create', { status: 401, message: `Authenticate: ${MARKERS.join(' ')}` });
    const refused = await joining();
    await until(async () => (await show(refused)).state === 'failed');
    expect((await show(refused)).reason).toBe('provider_error');
    h.twilio.setError('call.create', undefined);

    // A join, and a leave the carrier answers with an error of the same kind.
    const id = await joining();
    await waitFor(() => h.twilio.calls('call.create').length === 2);
    const call = callStartedBy(carrier, h.twilio.calls('call.create')[1]);
    await call.answer();
    h.twilio.setError('call.update', { status: 500, message: `Internal: ${MARKERS.join(' ')}` });
    answers.push((await phone.api('meetings.leave', { slug: SLUG, id })).body);
    await until(async () => (await show(id)).state !== 'joining');
    answers.push((await phone.api('calls.list', { slug: SLUG })).body);
    const doctor = await h.run(['doctor']);
    expect(doctor.out).toContain('phone');

    for (const marker of MARKERS) {
      expect(h.printed()).not.toContain(marker);
      expect(JSON.stringify(answers)).not.toContain(marker);
    }
    // On disk the values are in the secrets files only.
    for (const file of filesUnder(h.home).filter((path) => !path.endsWith(SECRETS_FILE))) {
      const contents = readFileSync(file);
      for (const marker of MARKERS) expect(contents.includes(marker), file).toBe(false);
    }
  });

  it('no event, warning or fixture holds them', async () => {
    const rig = dialRig({ twilio: { errors: { 'call.update': { status: 500 } } } });
    await rig.meet();
    await rig.channel.leave(MEETING_ID, 'operator');
    await settle(10);
    expect(rig.warnings.length).toBeGreaterThan(0);
    for (const marker of MARKERS) expect(rig.traces()).not.toContain(marker);
    await rig.stop();
    const fixtures = fileURLToPath(new URL('../fixtures', import.meta.url));
    for (const file of filesUnder(fixtures)) {
      for (const marker of MARKERS) expect(readFileSync(file).includes(marker), file).toBe(false);
    }
  });
});

// The acceptance run of the channels epic, step by step, on the install of `channels-rig.ts`. C4.94 checks
// the records it leaves and C4.101 reads everything it wrote, so the steps live here and hold their own
// expectations.
import { expect } from 'vitest';
import { PAIRING_CALL_LINES } from '../../src/channels/pairing-filter.js';
import { PAIRING_TEXT_LINES, TEXT_LINES } from '../../src/channels/text/lines.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { FAKE_CALLER } from '../support/fake-relay.js';
import { sayAll } from '../support/live-phone.js';
import {
  A2A,
  type Brain,
  type ChannelsInstall,
  DISCORD,
  discordAccount,
  memoryText,
  NOTICES,
  personFor,
  SLACK,
  SLUG,
  slackAccount,
  TELEGRAM,
  telegramAccount,
  thinking,
  until,
} from './channels-rig.js';

/** Somebody else's number, for the person who links their own account. */
const SECOND_CALLER = '+12025550163';
/** What was said on the phone and must be known in the chat afterwards. */
export const ON_THE_PHONE = 'The garden plan has to be ready by Friday.';

const brain: Brain = (said, req) => {
  if (said.includes('Please tell them')) {
    return {
      say: 'I will pass that on.',
      action: { type: 'take_message', message: { callerName: 'Riley Sample', note: 'The proofs are ready.' } },
    };
  }
  if (said.includes('What did I say')) {
    return {
      say: memoryText(req).includes('garden plan') ? 'You told me about the garden plan.' : 'I do not know.',
      action: null,
    };
  }
  return { say: `Noted, ${said.split(' ').slice(0, 4).join(' ').replace(/\W+$/, '')}. What else?`, action: null };
};

/** Every step of the run in order. Returns what a scan has to look for. */
export async function acceptanceRun(c: ChannelsInstall) {
  const model = thinking(brain);
  c.h.script(model);
  const riley = slackAccount('U0RILEY');
  const robin = telegramAccount('7000001');
  const alex = discordAccount('300000000000000001');

  // 1. Five channels on one receptionist: the phone from the setup, three text channels and the agents'.
  for (const id of [SLACK, TELEGRAM, DISCORD, A2A]) await c.connect(id);
  expect((await c.listed()).map(({ adapter, audience, state }) => [adapter, audience, state])).toEqual(
    [SLACK, TELEGRAM, DISCORD, A2A].map((id) => [id, 'operator_only', 'running']),
  );
  // Until a person says otherwise a stranger gets one fixed line and no model.
  expect(await c.write(riley, 'Hello?')).toBe(TEXT_LINES.operatorOnly);
  expect(model.turns).toEqual([]);
  for (const id of [SLACK, DISCORD, A2A]) await c.serveGuests(id);

  // 2. A guest on Slack and one on Discord, at the same time.
  expect(await c.write(riley, 'I have a question.')).toMatch(/^Noted, I have a question/);
  expect(await c.write(alex, 'Good morning there.')).toMatch(/^Noted, Good morning/);
  const onSlack = await c.liveOn(SLACK);
  expect((await c.live()).map((row) => [row.channel.id, row.channel.kind]).sort()).toEqual([
    [DISCORD, 'message'],
    [SLACK, 'message'],
  ]);

  // 3. A message taken on Discord is told to the operator on Telegram, which still serves only them.
  await c.write(alex, 'Please tell them the proofs are ready.');
  await until(async () => c.platforms().telegram.delivered(NOTICES[TELEGRAM]).length === 1);
  const [notice = ''] = c.platforms().telegram.delivered(NOTICES[TELEGRAM]);
  expect(notice).toContain('A message was taken on channel.discord at ');
  expect(notice).not.toContain('proofs');
  expect(c.platforms().slack.posts.filter((x) => x.channel === NOTICES[SLACK])).toEqual([]);

  // 4. Then Telegram serves guests too.
  await c.serveGuests(TELEGRAM);
  expect(await c.write(robin, 'Is this the studio?')).toMatch(/^Noted, Is this the studio/);

  // 5. Another agent, with its own token; without one it gets nothing.
  const peer = await c.peer();
  expect((await c.rpc(undefined, 'message/send', {})).status).toBe(401);
  const first = await c.ask(peer, 'I write for a client.');
  expect(first.said).toMatch(/^Noted, I write for a/);
  expect((await c.ask(peer, 'It is about an invoice.', first.contextId)).contextId).toBe(first.contextId);

  // 6. Somebody calls, and the operator approves that they and the Slack account are one person.
  const call = await c.carrier.call({ stirVerstat: 'TN-Validation-Passed-A' });
  const relay = await call.connect();
  await waitFor(() => relay.isOpen());
  await sayAll(relay, [ON_THE_PHONE]);
  const caller = c.contactOf(await c.liveOn('channel.phone-twilio'));
  await call.hangUp();
  await until(async () => (await c.live()).every((row) => row.channel.kind === 'message'));
  expect((await c.post(riley, 'What did I say?'), c.contactOf(onSlack))).not.toBe(caller);
  await until(async () => c.received(riley).at(-1) === 'I do not know.');

  const asked = await c.api('contacts.identities.link', {
    slug: SLUG,
    phone: FAKE_CALLER,
    channel: SLACK,
    external_id: riley.externalId,
  });
  expect(asked.status).toBe(202);
  expect(await c.links()).toEqual([]);
  await c.must(['approve', asked.body.data.pending_approval.id], personFor(SLACK));
  expect(await c.links()).toMatchObject([{ contactId: caller, aliasKind: 'slack', linkedBy: 'operator' }]);
  // The open conversation keeps the contact it began with; the next one has the memory of the call.
  expect((await c.confirmed('calls.live.end', { slug: SLUG, session_id: onSlack })).status).toBe(200);
  await until(async () => (await c.live()).every((row) => row.session_id !== onSlack));
  expect(await c.write(riley, 'What did I say?')).toBe('You told me about the garden plan.');
  const linked = await c.liveOn(SLACK);
  expect(c.contactOf(linked)).toBe(caller);

  // 7. Somebody links their own Telegram account with a code proved on both channels.
  await c.must(['settings', 'set', SLUG, 'identity.self_pairing', 'true']);
  const line = await c.write(robin, 'link');
  const code = /\b\d{6}\b/.exec(line)?.[0] ?? '';
  expect(line).toBe(PAIRING_TEXT_LINES.code(code));
  const second = await c.carrier.call({ from: SECOND_CALLER, stirVerstat: 'TN-Validation-Passed-A' });
  const keys = await second.connect();
  await waitFor(() => keys.isOpen());
  for (const digit of `*${code}`) keys.press(digit);
  await waitFor(() => keys.spoken().includes(PAIRING_CALL_LINES.question));
  // Long enough for the question to have been heard.
  await new Promise((resolve) => setTimeout(resolve, 3_100));
  keys.press('1');
  await waitFor(() => keys.spoken().includes(PAIRING_CALL_LINES.linked));
  const secondCaller = c.contactOf(await c.liveOn('channel.phone-twilio'));
  await second.hangUp();
  expect((await c.links()).map((one) => [one.contactId, one.aliasKind, one.linkedBy])).toEqual(
    expect.arrayContaining([
      [caller, 'slack', 'operator'],
      [secondCaller, 'telegram', 'pairing'],
    ]),
  );
  await until(async () => c.received(robin).at(-1) === PAIRING_TEXT_LINES.linked);

  // 8. The operator takes the Slack conversation over, writes in it, and gives it back.
  const steered = { slug: SLUG, session_id: linked };
  expect((await c.confirmed('calls.live.take', steered)).body.data).toMatchObject({ mode: 'operator' });
  const asks = model.turns.length;
  await c.post(riley, 'Are you a person?');
  expect((await c.confirmed('calls.live.say', { ...steered, line: 'Yes, this is the studio.' })).status).toBe(200);
  await until(async () => c.received(riley).at(-1) === 'Yes, this is the studio.');
  expect(model.turns).toHaveLength(asks);
  expect((await c.confirmed('calls.live.release', steered)).body.data).toMatchObject({ mode: 'model' });
  expect(await c.write(riley, 'Thank you for that.')).toMatch(/^Noted, Thank you for that/);

  // 9. One channel goes; its open conversation is finished and the others do not notice.
  await c.write(alex, 'One more thing here.');
  await c.liveOn(DISCORD);
  expect((await c.confirmed('channels.disconnect', { slug: SLUG, adapter: DISCORD })).status).toBe(200);
  expect((await c.listed()).map(({ adapter, state }) => [adapter, state])).toEqual(
    [SLACK, TELEGRAM, A2A].map((id) => [id, 'running']),
  );
  expect((await c.live()).map((row) => row.channel.id).sort()).toEqual([A2A, SLACK, TELEGRAM]);
  expect(await c.write(riley, 'Still there I hope.')).toMatch(/^Noted, Still there/);
  expect(await c.write(robin, 'And here as well.')).toMatch(/^Noted, And here/);
  expect((await c.ask(peer, 'Agents as well.', first.contextId)).said).toMatch(/^Noted, Agents/);

  return { model, peer, code, caller, secondCaller, riley, robin, alex };
}

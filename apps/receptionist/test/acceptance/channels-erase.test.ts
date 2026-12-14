// C4.99: a person who is erased takes the links of their chat accounts with them. The account that was
// linked starts again as itself and knows nothing. The epic shipped `removeForContact` for whoever would
// build the operation; that is `contacts forget`, so this goes through it, as an operator would.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { waitFor } from '../support/fake-carrier-net.js';
import { FAKE_CALLER } from '../support/fake-relay.js';
import { sayAll } from '../support/live-phone.js';
import {
  type ChannelsInstall,
  channelsInstall,
  memoryText,
  SLACK,
  SLUG,
  slackAccount,
  thinking,
  until,
} from './channels-rig.js';

let c: ChannelsInstall | undefined;
afterEach(async () => {
  await c?.close();
  c = undefined;
});

describe('erasing a person who is linked (C4.99)', () => {
  it('erasing a person removes links', async () => {
    c = await channelsInstall();
    const i = c;
    const model = thinking(() => ({ say: 'Noted. What else?', action: null }));
    i.h.script(model);
    const riley = slackAccount();
    await i.connect(SLACK);
    await i.serveGuests(SLACK);
    const end = async () => {
      await i.confirmed('calls.live.end', { slug: SLUG, session_id: await i.liveOn(SLACK) });
      await until(async () => (await i.live()).length === 0);
    };

    // Under their own id first, to know what it is.
    await i.write(riley, 'Hello there.');
    const own = i.contactOf(await i.liveOn(SLACK));
    await end();

    const call = await i.carrier.call({ stirVerstat: 'TN-Validation-Passed-A' });
    const relay = await call.connect();
    await waitFor(() => relay.isOpen());
    await sayAll(relay, ['The garden plan has to be ready by Friday.']);
    await call.hangUp();
    await until(async () => (await i.live()).length === 0);
    const identity = ['--phone', FAKE_CALLER, '--channel', SLACK, '--external-id', riley.externalId];
    await i.must(['contacts', 'identities', 'link', SLUG, ...identity]);
    await i.write(riley, 'It is me again.');
    const linked = i.contactOf(await i.liveOn(SLACK));
    expect(linked).not.toBe(own);
    expect(memoryText(model.turns.at(-1) as never)).toContain('garden plan');
    await end();
    expect(await i.links()).toMatchObject([{ aliasId: own, contactId: linked }]);

    await i.must(['contacts', 'forget', SLUG, '--phone', FAKE_CALLER]);
    expect(await i.links()).toEqual([]);
    await i.write(riley, 'And once more.');
    expect(i.contactOf(await i.liveOn(SLACK))).toBe(own);
    expect(memoryText(model.turns.at(-1) as never)).not.toMatch(/garden|me again|Hello there/);

    const handoff = readFileSync(new URL('../../../../docs/handoff-epic-4.md', import.meta.url), 'utf8');
    expect(handoff).toMatch(/`contacts forget`[^\n]*PANT-2379[^\n]*`removeForContact`/);
  });
});

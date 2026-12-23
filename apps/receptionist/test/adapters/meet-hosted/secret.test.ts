// J3.110: the key goes to the service and nowhere else, the signing secret goes nowhere at all, and
// both are gone with the joiner.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEET_HOSTED_ID } from '../../../src/adapters/channel/meet-hosted/settings.js';
import { secretsPath } from '../../../src/home/token.js';
import { type HostedHome, hostedHome } from '../../meetings/hosted-rig.js';
import { LINK } from '../../operations/meetings-home.js';
import { send } from '../../public/support.js';
import { readSecretsEnv } from '../../support/adapter-home.js';
import {
  HOSTED_KEY,
  HOSTED_SIGNING,
  moved,
  PUBLIC_URL,
  SERVICE_MARKER,
  signed,
} from '../../support/fake-hosted-bot.js';
import { SLUG } from '../../support/fake-providers.js';

let h: HostedHome | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.close();
  h = undefined;
});

/** Every file below `dir` that holds one of `markers`. */
function holding(dir: string, markers: readonly string[]): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((name) => join(dir, name))
    .filter((file) => statSync(file).isFile())
    .filter((file) => markers.some((marker) => readFileSync(file).includes(marker)))
    .map((file) => relative(dir, file));
}

describe('the secrets of the hosted bot (J3.110)', () => {
  it('key and signing secret stay secret', async () => {
    h = await hostedHome();
    await h.addHosted();
    const service = await h.open();
    const join_ = async () =>
      (h as HostedHome).run(['meetings', 'join', SLUG, '--json'], {
        confirm: true,
        isTerminal: true,
        ask: async () => LINK,
      });
    const out: string[] = [];
    // One meeting that is joined, one the service has trouble with, one with a key that was taken back.
    out.push(JSON.stringify(await join_()));
    await expect.poll(() => h?.bot.bots.length).toBe(1);
    const bot = h.bot.bots[0] as (typeof h.bot.bots)[number];
    const [endpoint] = (bot.body.recording_config as { realtime_endpoints: { url: string }[] }).realtime_endpoints;
    const url = String(endpoint?.url).replace(PUBLIC_URL, String(service.publicUrl));
    const arrival = moved(bot.id, { id: 7, name: 'Sam Example' }, true);
    await expect
      .poll(async () => {
        const request = signed(arrival, { at: Math.floor(Date.now() / 1000) });
        return (
          await send(url, {
            method: 'POST',
            headers: { ...(request.headers as Record<string, string>), 'content-type': 'application/json' },
            body: request.rawBody as Buffer,
          })
        ).status;
      })
      .toBe(204);
    await expect.poll(() => h?.said.length, { timeout: 15_000 }).toBeGreaterThan(0);
    h.bot.keys = [];
    out.push(JSON.stringify(await join_()));
    h.bot.keys = [HOSTED_KEY];
    out.push(JSON.stringify(await h.services.doctor(h.home)));
    out.push(JSON.stringify(await h.run(['meetings', 'list', SLUG, '--json'])));
    await service.close();

    for (const request of h.bot.requests) {
      expect(request.authorization).toBe(HOSTED_KEY);
      const { authorization: _key, ...headers } = request.headers;
      expect(JSON.stringify([request.path, request.body, headers])).not.toContain(HOSTED_KEY);
      expect(JSON.stringify(request)).not.toContain(HOSTED_SIGNING);
    }
    const everything = `${out.join('')}${h.printed()}`;
    for (const marker of [HOSTED_KEY, HOSTED_SIGNING, moved, PUBLIC_URL, SERVICE_MARKER, signed])
      expect(everything).not.toContain(marker);
    const secretsFile = relative(h.home, secretsPath(h.home));
    expect(holding(h.home, [HOSTED_KEY, HOSTED_SIGNING])).toEqual([secretsFile]);
    expect(holding(h.home, [SERVICE_MARKER])).toEqual([]);

    await h.must(['meetings', 'joiners', 'remove', SLUG, MEET_HOSTED_ID, '--yes']);
    expect(readSecretsEnv(h.home)).not.toContain(HOSTED_KEY);
    expect(readSecretsEnv(h.home)).not.toContain(HOSTED_SIGNING);
    expect(holding(h.home, [HOSTED_KEY, HOSTED_SIGNING])).toEqual([]);
  });
});

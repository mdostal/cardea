// The throwaway installs of the load test (PANT-4297): each is set up with `cardea init --answers` and runs a real
// `cardea start` of this program folder, on a home of its own that is marked as a test home. The marker and
// CARDEA_TEST_PACK (docs/testing/test-pack.md) are what the shipped program already has for this: the phone
// company, the listening, the text model, the voice and the tunnel are the stand-ins of world.mjs, and any other address is refused.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_URL } from './figures.mjs';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const CLI = join(ROOT, 'apps/receptionist/dist/cli/main.js');
export const SLUG = 'load-desk';
/** What one phone line takes at once unless its operator raises it (channel.phone-plivo, maxConcurrentCalls). */
export const CALLS_PER_INSTALL = 3;

/** Nothing of the person's environment: no home, no desktop, no keys, no CARDEA_ setting of the live install. */
export function bareEnv(folder) {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    HOME: join(folder, 'person'),
    XDG_CONFIG_HOME: join(folder, 'person', 'config'),
    XDG_DATA_HOME: join(folder, 'person', 'data'),
    XDG_CACHE_HOME: join(folder, 'person', 'cache'),
    TMPDIR: join(folder, 'tmp'),
  };
}

export async function freePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen({ host: '127.0.0.1', port: 0 }, resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

function answersText(folder, index, account, worldUrl) {
  const secret = (name, value) => {
    const file = join(folder, name);
    writeFileSync(file, `${value}\n`, { mode: 0o600 });
    return file;
  };
  const answers = {
    slug: SLUG,
    brand: `Example Studio ${index + 1}`,
    blurb: 'Design consulting.',
    'adapters.llm': 'llm.openai-compatible',
    'llm.openai-compatible.baseUrl': `${worldUrl}/v1`,
    'llm.openai-compatible.model': 'llama3.2',
    'stt.deepgram.DEEPGRAM_API_KEY_FILE': secret('ears.key', 'stand-in-ears-key'),
    'adapters.tts': 'tts.deepgram',
    'tts.deepgram.DEEPGRAM_API_KEY_FILE': secret('voice.key', 'stand-in-voice-key'),
    'screening.fit_criteria': 'Has a project starting within three months',
    'screening.greeting': 'Welcome to our studio.',
    'forward.number': '+14155550199',
    'forward.label': 'Studio desk',
    'recording.audio_default': false,
    'reach.browser_voice': false,
    'reach.phone': true,
    'reach.carrier': 'plivo',
    'numbers.plivo.AUTH_ID_FILE': secret('carrier.id', account.id),
    'numbers.plivo.AUTH_TOKEN_FILE': secret('carrier.token', account.token),
    'numbers.plivo.number_choice': 'search_and_buy',
    'phone.buy': 'first_match',
    'public_address.provider': 'cloudflared',
  };
  return `${Object.entries(answers)
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? JSON.stringify(value) : value}`)
    .join('\n')}\n`;
}

/**
 * Sets one throwaway install up in `folder` and starts it. `spawnOwn` starts a process this run is responsible for;
 * `world` is the stand-in. Returns the running install once its number is bound.
 */
export async function startInstall({ folder, index, world, spawnOwn, log }) {
  const home = join(folder, 'home');
  for (const dir of [folder, home, join(folder, 'tmp'), join(folder, 'person')]) mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(home, 'cardea-test-home'), '');
  const account = {
    id: `LOADTEST${index + 1}`,
    token: randomBytes(16).toString('hex'),
    number: `141555501${String(index % 100).padStart(2, '0')}`,
  };
  const operatorPort = await freePort();
  let publicPort = await freePort();
  while (publicPort === operatorPort) publicPort = await freePort();
  await world.ask({ do: 'install', ...account, publicPort });
  const pack = join(folder, 'pack.json');
  const hosts = ['api.plivo.com', 'api.deepgram.com'];
  writeFileSync(
    pack,
    JSON.stringify({ v: 1, publicUrl: PUBLIC_URL, hosts: Object.fromEntries(hosts.map((host) => [host, world.url])) }),
  );
  const env = {
    ...bareEnv(folder),
    CARDEA_HOME: home,
    CARDEA_PORT: String(operatorPort),
    CARDEA_PUBLIC_PORT: String(publicPort),
    CARDEA_TEST_PACK: pack,
  };
  const answers = join(folder, 'answers.yaml');
  writeFileSync(answers, answersText(folder, index, account, world.url), { mode: 0o600 });
  const init = spawnOwn(process.execPath, [CLI, 'init', '--answers', answers], { env, log: join(folder, 'init.log') });
  if ((await init.exited) !== 0) throw new Error(`cardea init did not finish:\n${tail(join(folder, 'init.log'))}`);
  const started = Date.now();
  const service = spawnOwn(process.execPath, [CLI, 'start'], { env, log: join(folder, 'start.log') });
  const until = Date.now() + 180_000;
  while ((await world.ask({ do: 'voice', id: account.id })) === null) {
    if (service.over()) throw new Error(`cardea start ended by itself:\n${tail(join(folder, 'start.log'))}`);
    if (Date.now() > until)
      throw new Error(`cardea start took longer than three minutes:\n${tail(join(folder, 'start.log'))}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  log(`Install ${index + 1} is up after ${Math.round((Date.now() - started) / 100) / 10} s.`);
  return { index, home, env, folder, account: account.id, pid: service.pid, service };
}

export function tail(file, bytes = 1500) {
  try {
    return readFileSync(file, 'utf8').slice(-bytes);
  } catch {
    return '';
  }
}

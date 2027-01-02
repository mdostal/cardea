// PANT-2808. Run in a separate process: loadTestPack guards sockets for the process lifetime.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Secret } from '@cardea/conversation';
import { createProgram } from '../../../apps/receptionist/dist/cli/program.js';
import { createLinePrompter } from '../../../apps/receptionist/dist/cli/prompt.js';
import { cliOpenTalk, cliWiring } from '../../../apps/receptionist/dist/cli/services.js';
import { operations } from '../../../apps/receptionist/dist/operations/index.js';
import { runTalk } from '../../../apps/receptionist/dist/operations/interactive/talk.js';
import { wizardNextOperation } from '../../../apps/receptionist/dist/operations/ops/wizard.js';
import { loadTestPack, TEST_HOME_MARKER } from '../../../apps/receptionist/dist/testing/pack.js';
import { runWizard } from '../../../apps/receptionist/dist/wizard/runner.js';
import { fakeCalcom } from '../../../apps/receptionist/test/support/fake-calcom-calendar.ts';
import { SENTINEL_SID, SENTINEL_TOKEN } from '../../../apps/receptionist/test/support/fake-twilio-http.ts';
import { freePort } from '../../../apps/receptionist/test/support/free-port.ts';
import {
  fakeCarrierServer,
  fetchFakeServer,
  stubModelServer,
} from '../../../apps/receptionist/test/support/pack-servers.ts';
import { browserReview, browserScreen, loadPersonas } from './run.mjs';

const recordings = JSON.parse(readFileSync(new URL('./answers.json', import.meta.url)));
function reader({ blurb: _blurb, ...recorded }, registry) {
  // The study predates assistants. The one-line description is now file-only.
  // Continue past the test talk so each person still sees their recorded phone and tools questions.
  const saved = {
    ...recorded,
    'assistant.1.name': 'Robin',
    'model.skip': recorded['adapters.llm'] === undefined,
    'talk.first': false,
  };
  const unused = new Set(Object.keys(saved));
  // The roles say what a receptionist is for now (PANT-3395), so nobody is asked for this line.
  unused.delete('blurb');
  // "Where the model runs" is asked no more (PANT-3459): the model chosen says it.
  unused.delete('where.models');
  const ids = registry.capabilities.flatMap((cap) => registry.byCapability(cap).map((a) => a.id));
  return {
    answer(field) {
      if (field.kind === 'boolean' && field.required && field.default === undefined) {
        assert.equal(typeof saved[field.name], 'boolean', `Missing explicit decision for ${field.name}`);
      }
      assert(!field.name.startsWith('voice_runtime.carrier_speech.'), 'Speech defaults should be silent');
      if (field.name === 'channel.phone-plivo.shared') assert.equal(field.default, false);
      if (field.name === 'reach.phone' && saved['phone.skip'] === false) assert.equal(field.suggested, true);
      unused.delete(field.name);
      // The recordings are older than the assistants page (PANT-3395), which asks for a name first.
      if (/^assistant\.\d+\.name$/.test(field.name) && saved[field.name] === undefined) return 'Robin';
      // They set the phone and the rest up before talking to it, which is now a choice of its own.
      if (field.name === 'talk.first' && saved[field.name] === undefined) return false;
      return saved[field.name] ?? field.suggested ?? field.default ?? '';
    },
    visible(text) {
      for (const id of ids)
        assert(!text.includes(id), `Raw adapter ${id} in ${text.split('\n').find((line) => line.includes(id))}`);
    },
    reviewed(lines) {
      assert(lines.length > 0, 'Empty review');
      this.visible(lines.join('\n'));
      if (saved['adapters.llm'] === 'llm.google') assert.match(lines.join('\n'), /Conversation model: Google Gemini/);
      // PANT-3164: the review says what the choices cost each month, or that nothing is paid.
      assert(/What\s+this\s+will\s+cost\s+you\s+each\s+month:/.test(lines.join('\n')), 'No monthly cost line');
      assert.deepEqual([...unused], [], 'Review skipped recorded answers');
    },
  };
}
async function browser(home, services, read) {
  const answers = {};
  const visited = new Set();
  for (let hops = 0; hops < 80; hops++) {
    const out = await wizardNextOperation.handler({ home, services }, { answers });
    const step = out.next;
    if (!step) {
      read.reviewed(browserReview(out));
      return answers;
    }
    assert(!visited.has(step.id), `${step.id} refused: ${JSON.stringify(out.problems)}`);
    visited.add(step.id);
    if (step.id === 'numbers.plivo.number') {
      const account = step.fields.find((field) => field.kind === 'secret');
      assert.equal(account?.label, 'Plivo Auth ID and Auth Token');
      const handoff = out.protected_values.find((value) => value.field === account.name);
      assert.equal(handoff?.after_apply, true);
      assert.equal(handoff.command, `cardea settings wizard ${answers.slug} numbers`);
    }
    for (const field of step.fields) {
      if (field.kind !== 'secret') answers[field.name] = read.answer(field);
    }
    read.visible(browserScreen(out, answers));
  }
  throw new Error('No review after 80 steps');
}
async function terminal(registry, read, apply) {
  const input = new PassThrough();
  const output = new PassThrough();
  let screen = '';
  output.on('data', (chunk) => {
    screen += chunk;
  });
  const prompt = createLinePrompter({ input, output });
  let reviewed = false;
  try {
    const result = await runWizard({
      registry,
      scripted: false,
      prompter: {
        ...prompt,
        async ask(field, validate) {
          const value = read.answer(field);
          input.write(`${typeof value === 'boolean' ? (value ? 'yes' : 'no') : value}\n`);
          const timer = setTimeout(() => input.end(), 5000);
          let answer;
          try {
            answer = await prompt.ask(field, validate);
          } finally {
            clearTimeout(timer);
          }
          assert.equal(answer, value, field.name);
          return answer;
        },
        async askSecret(field) {
          // A recorded "[later]" is the persona pressing Enter at the masked prompt (PANT-3163).
          if (read.answer(field) === '[later]') return undefined;
          return field.required ? Secret.of('fixture-only') : undefined;
        },
        problem(lines) {
          throw new Error(lines.join('\n'));
        },
        async confirm(message) {
          assert.equal(message, 'Create this receptionist?');
          read.reviewed(screen.split('\n'));
          reviewed = true;
          return true;
        },
      },
      apply: async ({ answers }) => {
        assert(reviewed, 'Applied before review');
        await apply(answers);
        return { ok: true };
      },
    });
    assert(result.ok, result.reason);
    assert(reviewed);
  } finally {
    input.destroy();
    output.destroy();
  }
}

// Keep the reviewed identity, rules and recording decisions. Bind external services to the
// pack's providers only. Never execute an archived command, install a service or dial a host.
function packed(answers, dir, model, calendar) {
  const file = (name, value) => {
    const path = join(dir, name);
    writeFileSync(path, value, { mode: 0o600 });
    return path;
  };
  const settings = Object.fromEntries(
    Object.entries(answers).filter(([key]) =>
      /^(slug$|brand$|blurb$|type$|screening\.|forward\.|recording\.|meetings\.|reach\.phone$|channel\.phone-twilio\.maxConcurrentCalls$)/.test(
        key,
      ),
    ),
  );
  if (answers['reach.phone']) {
    const choice =
      answers['numbers.twilio.number_choice'] ?? answers['numbers.plivo.number_choice'] ?? 'search_and_buy';
    Object.assign(settings, {
      'numbers.twilio.ACCOUNT_SID_FILE': file('account', SENTINEL_SID),
      'numbers.twilio.AUTH_TOKEN_FILE': file('token', SENTINEL_TOKEN),
      'numbers.twilio.number_choice': choice,
      'numbers.twilio.country': 'US',
      'numbers.twilio.area_code': '415',
      'channel.phone-twilio.same_account_as_number': true,
      'public_address.provider': 'tailscale',
      ...(choice === 'search_and_buy' ? { 'phone.buy': 'first_match' } : {}),
      ...(choice === 'use_existing' ? { 'phone.number': answers['phone.number'] } : {}),
    });
  }
  if (answers['adapters.calendar'] && answers['adapters.calendar'] !== 'none') {
    settings['adapters.calendar'] = 'calendar.calcom';
    settings['calendar.calcom.API_KEY_FILE'] = file('calendar', calendar.apiKey);
  }
  return file(
    'answers.json',
    JSON.stringify({
      ...settings,
      'adapters.llm': 'llm.openai-compatible',
      'llm.openai-compatible.baseUrl': `${model.url}/v1`,
      'llm.openai-compatible.model': 'llama3.2',
    }),
  );
}

async function replay(card, root, pack, model, calendar) {
  const dir = join(root, card.id);
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(join(home, TEST_HOME_MARKER), '');
  const env = { CARDEA_HOME: home, CARDEA_TEST_PACK: pack, CARDEA_PORT: String(await freePort()), HOME: dir };
  const loaded = loadTestPack(env, []);
  assert(loaded.ok && loaded.on, loaded.message);
  const { services, registry } = cliWiring(env, loaded.seams);
  // The recordings are older than 0.1.3, when a free link whose address changed at every start was a choice
  // (D264). It is gone. A person who chose it is given what the wizard offers first today, the free fixed address.
  const recorded = recordings[card.id];
  const saved =
    recorded['public_address.provider'] === 'cloudflared'
      ? { ...recorded, 'public_address.provider': 'tailscale' }
      : recorded;
  const read = reader(saved, registry);
  const cli = async (slug, ...args) => {
    let code = 0,
      output = '';
    const write = (text) => {
      output += text;
    };
    const program = createProgram({
      env,
      registry: operations,
      services,
      stdout: write,
      stderr: write,
      setExitCode: (value) => {
        code = value;
      },
    });
    await program.exitOverride().parseAsync(args, { from: 'user' });
    assert.equal(code, 0, output);
    assert(output.includes(slug), output);
    if (args[0] !== 'doctor') read.visible(output);
  };
  const apply = (answers) => cli(saved.slug, 'setup', '--answers', packed(answers, dir, model, calendar));
  if (card.front_end === 'browser') {
    // The operator panel adds to an existing instance.
    const initial = { slug: 'initial', brand: 'Example Desk', blurb: 'Initial desk', 'recording.audio_default': false };
    await cli(initial.slug, 'setup', '--answers', packed(initial, dir, model, calendar));
    const answers = await browser(home, services, read);
    await cli(saved.slug, 'receptionist', 'add', '--answers', packed(answers, dir, model, calendar));
  } else if (card.front_end === 'terminal') {
    await terminal(registry, read, apply);
  } else {
    assert.equal(card.front_end, 'answers-file');
    await apply(saved);
  }
  await cli(saved.slug, 'doctor');
  const reply = 'Welcome to the example desk.';
  const before = model.asked.length;
  model.script([{ say: reply, action: null, facts: {} }]);
  const transcript = [];
  await runTalk(
    { slug: saved.slug },
    {
      env,
      openStored: cliOpenTalk(env, loaded.seams),
      write: (line) => transcript.push(line),
      lines: (async function* () {
        yield 'Hello, can you help me?';
      })(),
    },
  );
  assert.equal(model.asked.length, before + 1, transcript.join('\n'));
  assert(transcript.join('\n').includes(reply), transcript.join('\n'));
  console.log(card.id, card.front_end, `CARDEA_PORT=${env.CARDEA_PORT}`, 'applied, doctor passed, heard model reply');
}
// Cardea keeps a provider's error text out of what it prints, so a call that fails here names its cause on stderr
// (PANT-4166): the replay's servers are on this machine, and a failure to reach one is a fault in the replay.
// Only the replay's own servers are logged: probes of services the replay doesn't start (the Mnemosyne health
// check on :8477) are refused on every run and would bury the one line that matters.
const bareFetch = globalThis.fetch;
const ownOrigin = (url) => servers.some((s) => typeof s.url === 'string' && new URL(s.url).origin === url.origin);
globalThis.fetch = async (input, init) => {
  try {
    return await bareFetch(input, init);
  } catch (error) {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (ownOrigin(url)) {
      const causes = [];
      for (let e = error; e && causes.length < 4; e = e.cause) causes.push(`${e.code ?? e.name}: ${e.message}`);
      console.error('fetch', url.href, 'failed:', causes.join(' <- '));
    }
    throw error;
  }
};
const originalFetch = globalThis.fetch;
const root = mkdtempSync(join(tmpdir(), 'cardea-personas-'));
const servers = [];
function track(server) {
  servers.push(server);
  return server;
}
try {
  const cards = loadPersonas();
  assert.equal(cards.length, 30);
  assert.deepEqual(Object.keys(recordings).sort(), cards.map((c) => c.id).sort());
  const model = track(await stubModelServer());
  const carrier = track(await fakeCarrierServer({ owned: [{ sid: 'PNexample', phoneNumber: '+12025550144' }] }));
  const calendar = track(await fakeCalcom());
  const api = track(await fetchFakeServer(calendar.fetchImpl, 'https://api.cal.com'));
  const pack = join(root, 'pack.json');
  writeFileSync(
    pack,
    JSON.stringify({
      v: 1,
      carrier: carrier.url,
      publicUrl: 'https://cardea.example.com',
      hosts: { 'api.cal.com': api.url },
    }),
  );
  for (const card of cards) {
    try {
      await replay(card, root, pack, model, calendar);
    } catch (error) {
      console.error(card.id, error.message);
      process.exitCode = 1;
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
} finally {
  for (const server of servers.reverse()) await server.close();
  rmSync(root, { recursive: true, force: true });
}

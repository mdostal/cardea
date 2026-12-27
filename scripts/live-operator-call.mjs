#!/usr/bin/env node
// The live check `operator-call-status` (PANT-3665, docs/live-checks.yaml): one real call from Cardea to the
// operator's own confirmed phone, through the operator's own running service. It takes no number, because Cardea
// itself takes none: the operator confirms their phone on the page first (Phone line, Your own phone).
//
// Without --place-the-call it only says whether a call could be placed now. With it, it leaves an example update
// when there is none, asks for one call, waits for its end and prints a record without any number or word said:
//
//   answered       the operator answers, keys the code, hears the update, asks two things and hangs up
//   not-answered   the operator lets it ring
//   voicemail      the call goes to voicemail, which never keys a code
//
// It ends `live operator call: PASS <case>` or FAIL. That output in a pull request is what moves the ledger entry,
// never this script. It costs a call of up to 22 minutes at the phone company, and the model, listener and voice.
//
// Usage: node scripts/live-operator-call.mjs [--case answered|not-answered|voicemail] [--place-the-call]
//          [--cardea <command>] [--home <dir>] [--update <file.yaml>] [--log <service log file>]
//   --cardea  the installed command; without it the build of this checkout (`npm run build`)
//   --log     the running service's log: the names of the fields Plivo sent are added to the record
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const MAIN = fileURLToPath(new URL('../apps/receptionist/dist/cli/main.js', import.meta.url));
const POST_LOG = 'Plivo post about a call to the operator';
const REFUSED_LOG = 'Plivo stream refused';
const RUNNING = ['ringing', 'code', 'talking'];
const LONGEST_MS = 25 * 60_000;
const LOOK_AGAIN_MS = 3_000;
const EXAMPLE = {
  headline: 'This is a test of the call that tells you how the work goes',
  done: ['The phone line rings you'],
  stuck: ['Nothing is stuck'],
  next: ['You ask one thing that is in this update and one thing that is not'],
  detail: 'The test was set up today. It takes about two minutes.',
};
/** What each case must end as. */
const WANTED = { answered: ['done'], 'not-answered': ['not_answered'], voicemail: ['no_code', 'not_answered'] };

const say = (line) => process.stdout.write(`live operator call: ${line}\n`);
const fail = (line) => {
  say(`FAIL: ${line}`);
  process.exit(1);
};

const { values } = parseArgs({
  options: {
    case: { type: 'string', default: 'answered' },
    'place-the-call': { type: 'boolean', default: false },
    cardea: { type: 'string' },
    home: { type: 'string' },
    update: { type: 'string' },
    log: { type: 'string' },
  },
});
const wanted = Object.hasOwn(WANTED, values.case) ? WANTED[values.case] : fail(`no such case: ${values.case}`);
const env = { ...process.env, ...(values.home ? { CARDEA_HOME: values.home } : {}) };

/** `cardea operator-call <args>` on the install, as JSON. */
function operatorCall(args, input) {
  const [command, before] = values.cardea ? [values.cardea, []] : [process.execPath, [MAIN]];
  const run = spawnSync(command, [...before, 'operator-call', ...args, '--json'], { env, encoding: 'utf8', input });
  if (run.status !== 0) fail(`operator-call ${args[0]}: ${(run.stderr || run.stdout || String(run.error)).trim()}`);
  return JSON.parse(run.stdout);
}

/** The log lines about the call written since `from`: names of fields only. */
function posts(from) {
  if (!values.log) return undefined;
  return readFileSync(values.log)
    .subarray(from)
    .toString('utf8')
    .split('\n')
    .flatMap((line) => {
      if (!line.includes(POST_LOG) && !line.includes(REFUSED_LOG)) return [];
      try {
        const { post, fields, fromLine, event, known, ticket } = JSON.parse(line.slice(line.indexOf('{')));
        return [{ post: post ?? 'stream refused', fields, fromLine, event, known, ticket }];
      } catch {
        return [];
      }
    });
}

const before = operatorCall(['show']);
if (!before.phone_confirmed) {
  fail('no phone is confirmed. On the page open Phone line, then Your own phone, and press Call me to confirm.');
}
if (values['place-the-call'] && (values.update || before.update_set_at === null)) {
  if (values.update) operatorCall(['update', values.update]);
  else operatorCall(['update', '-'], JSON.stringify(EXAMPLE));
  say('left an update for the call');
}
const ready = values['place-the-call'] ? operatorCall(['show']) : before;
if (ready.refused_now !== null) fail(`Cardea would not call now: ${ready.refused_now}`);
if (!values['place-the-call']) {
  say('nothing rang. Add --place-the-call to ring the confirmed phone once.');
  process.exit(0);
}

const from = values.log ? statSync(values.log).size : 0;
const { call } = operatorCall(['start']);
say(`ringing the confirmed phone, case ${values.case}`);
let shown;
let one;
const end = Date.now() + LONGEST_MS;
do {
  await new Promise((done) => setTimeout(done, LOOK_AGAIN_MS));
  shown = operatorCall(['show']);
  one = shown.calls.find((entry) => entry.call === call);
} while (one !== undefined && RUNNING.includes(one.state) && Date.now() < end);
if (one === undefined) fail('the call is not among the last ones any more');

const mine = shown.calls[0]?.call === call ? shown.transcript : [];
const said = (who) => mine.filter((line) => line.who === who).length;
const record = {
  case: values.case,
  state: one.state,
  seconds: one.seconds,
  machine: one.machine,
  said_by_operator: said('operator'),
  said_by_assistant: said('assistant'),
  kept_for_agents: one.follow_ups.length,
  ...(values.log ? { posts: posts(from) } : {}),
};
process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
if (!wanted.includes(one.state)) fail(`the call ended as ${one.state}, not ${wanted.join(' or ')}`);
if (values.case === 'answered' && (record.said_by_operator < 2 || record.said_by_assistant < 3)) {
  fail('the code was taken, but there was no talk both ways');
}
if (values.case !== 'answered' && mine.length > 0) fail('something of the update was said without a code');
say(`PASS ${values.case}`);

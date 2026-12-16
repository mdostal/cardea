// The operator's existing numbers (s11-one-phone, D74). Each old line is either forwarded to the
// receptionist's number or ported to its carrier. A forward counts only once a test call placed to
// the old number has come back to the receptionist; a line is retired only after that. Retiring is
// the operator's own act: Cardea never cancels service at another carrier.
import { randomUUID } from 'node:crypto';
import type { Store } from '../store/sqlite.js';

export const EXISTING_NUMBER_STATES = ['forward_pending', 'forward_verified', 'porting', 'ported', 'retired'] as const;
export type ExistingNumberState = (typeof EXISTING_NUMBER_STATES)[number];

/** How the old line's carrier turns on an unconditional forward. */
export const OLD_LINE_KINDS = ['gsm', 'verizon', 'voip', 'other'] as const;
export type OldLineKind = (typeof OLD_LINE_KINDS)[number];

export const TEST_RESULTS = ['reached', 'not_reached', 'call_failed'] as const;
export type TestResult = (typeof TEST_RESULTS)[number];

export interface ExistingNumber {
  id: string;
  e164: string;
  label: string;
  carrier: OldLineKind;
  state: ExistingNumberState;
  last_test_at: string | null;
  last_test_result: TestResult | null;
  verified_by: 'forward' | 'port' | null;
  created_at: string;
  updated_at: string;
}

interface Row extends ExistingNumber {
  test_started_at: string | null;
  test_arrived_at: string | null;
}

/** How long a forwarding test waits for the call to come back, and how long an arrival counts. */
export const TEST_WAIT_MS = 45_000;
const TEST_POLL_MS = 1_000;

const present = (row: Row): ExistingNumber => ({
  id: row.id,
  e164: row.e164,
  label: row.label,
  carrier: row.carrier,
  state: row.state,
  last_test_at: row.last_test_at,
  last_test_result: row.last_test_result,
  verified_by: row.verified_by,
  created_at: row.created_at,
  updated_at: row.updated_at,
});

/** The command that proves a line's forward, named in every refusal and failed test. */
export const verifyCommand = (slug: string, e164: string) => `cardea numbers existing verify ${slug} ${e164}`;

/** Why an existing-numbers change was refused; the message names the next step. */
export class ExistingNumberRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExistingNumberRefusal';
  }
}

async function row(store: Store, e164: string): Promise<Row | undefined> {
  return store.get<Row>('SELECT * FROM existing_numbers WHERE e164 = ?', [e164]);
}

async function mustRow(store: Store, e164: string): Promise<Row> {
  const found = await row(store, e164);
  if (found === undefined) {
    throw new ExistingNumberRefusal(`${e164} is not one of the existing numbers. Add it first.`);
  }
  return found;
}

export async function listExistingNumbers(store: Store): Promise<ExistingNumber[]> {
  const rows = await store.all<Row>('SELECT * FROM existing_numbers ORDER BY created_at, e164');
  return rows.map(present);
}

export async function showExistingNumber(store: Store, e164: string): Promise<ExistingNumber | undefined> {
  const found = await row(store, e164);
  return found === undefined ? undefined : present(found);
}

/**
 * Adds an old line. It starts forward-pending: nothing counts until a test call proves it. Adding a
 * line that is already listed keeps its state and only updates the label and carrier kind; a
 * retired line added again is forward-pending again.
 */
export async function addExistingNumber(
  store: Store,
  input: { e164: string; label?: string | undefined; carrier?: OldLineKind | undefined; own?: string | undefined },
  now = new Date().toISOString(),
): Promise<{ number: ExistingNumber; added: boolean }> {
  if (input.own !== undefined && input.own === input.e164) {
    throw new ExistingNumberRefusal(`${input.e164} is the receptionist's own number, not an old line.`);
  }
  const existing = await row(store, input.e164);
  if (existing !== undefined) {
    // A retired line added again starts over: it has to be proven again before it counts.
    const again = existing.state === 'retired';
    await store.run(
      `UPDATE existing_numbers SET label = ?, carrier = ?, updated_at = ?,
       state = CASE WHEN ? THEN 'forward_pending' ELSE state END,
       verified_by = CASE WHEN ? THEN NULL ELSE verified_by END
       WHERE id = ?`,
      [
        input.label ?? existing.label,
        input.carrier ?? existing.carrier,
        now,
        again ? 1 : 0,
        again ? 1 : 0,
        existing.id,
      ],
    );
    return { number: present(await mustRow(store, input.e164)), added: false };
  }
  await store.run(
    `INSERT INTO existing_numbers (id, e164, label, carrier, state, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'forward_pending', ?, ?)`,
    [`xn_${randomUUID()}`, input.e164, input.label ?? '', input.carrier ?? 'other', now, now],
  );
  return { number: present(await mustRow(store, input.e164)), added: true };
}

/** What the operator does at the old line's carrier to forward every call to `to`. */
export function forwardingSteps(kind: OldLineKind, to: string | undefined): string[] {
  const target = to ?? "the receptionist's number (finish phone setup first)";
  const digits = to?.replace(/^\+1(?=\d{10}$)/, '') ?? '<receptionist number>';
  switch (kind) {
    case 'gsm':
      return [
        `From the old phone, dial **21*${to ?? '<receptionist number>'}# and press call (unconditional forward).`,
        'Wait for the confirmation tone or message; dial ##21# later to turn it off.',
      ];
    case 'verizon':
      return [
        `From the old phone, dial *72${digits} and press call (unconditional forward).`,
        'Wait for the confirmation tone; dial *73 later to turn it off.',
      ];
    case 'voip':
      return [
        "Sign in to the old line's provider portal and open its call forwarding settings.",
        `Set "always forward" (unconditional, not "when busy" or "no answer") to ${target}.`,
      ];
    case 'other':
      return [
        `Ask the old line's carrier to turn on unconditional call forwarding to ${target}.`,
        'Forwarding only when busy or unanswered is not enough: every call must reach the receptionist.',
      ];
  }
}

/** What the operator does to port the old line to the receptionist's carrier. */
export function portSteps(numbersAdapter: string | undefined): { how: 'manual'; steps: string[] } {
  if (numbersAdapter === 'numbers.plivo') {
    // Plivo has no public port-in API: port-in orders are placed in its console (US and Canada) or
    // through its support for other countries. Cardea shows the steps; it places no order itself.
    return {
      how: 'manual',
      steps: [
        'Sign in to the Plivo console and open Phone Numbers > Port-In > New Port-In Order (US and Canada).',
        "Enter the number, the losing carrier's account number and PIN, and upload a recent bill as asked.",
        'Outside the US and Canada, open a Plivo support ticket to start the port instead.',
        'Keep the old line forwarded until the port completes, then run verify to confirm the carrier owns it.',
      ],
    };
  }
  if (numbersAdapter === 'numbers.twilio') {
    return {
      how: 'manual',
      steps: [
        'Sign in to the Twilio console and open Phone Numbers > Port & Host > Port a number.',
        "Enter the number, the losing carrier's account details and the letter of authorisation as asked.",
        'Keep the old line forwarded until the port completes, then run verify to confirm the carrier owns it.',
      ],
    };
  }
  return {
    how: 'manual',
    steps: [
      "Ask the receptionist's carrier to port the number in, with the losing carrier's account number and PIN.",
      'Keep the old line forwarded until the port completes, then run verify to confirm the carrier owns it.',
    ],
  };
}

/** Marks a line as being ported. The operator places the order at the carrier. */
export async function startPort(store: Store, e164: string, now = new Date().toISOString()): Promise<ExistingNumber> {
  const found = await mustRow(store, e164);
  if (found.state === 'retired' || found.state === 'ported') {
    throw new ExistingNumberRefusal(`${e164} is already ${found.state}; there is nothing to port.`);
  }
  await store.run("UPDATE existing_numbers SET state = 'porting', updated_at = ? WHERE id = ?", [now, found.id]);
  return present(await mustRow(store, e164));
}

/**
 * A call arrived at the receptionist's number from its own number: the forwarding test call came
 * back through an old line. Marks the newest test still waiting. Returns whether one was waiting.
 */
export async function recordForwardArrival(store: Store, now: Date = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - TEST_WAIT_MS * 2).toISOString();
  const waiting = await store.get<{ id: string }>(
    `SELECT id FROM existing_numbers
     WHERE test_started_at IS NOT NULL AND test_arrived_at IS NULL AND test_started_at >= ?
     ORDER BY test_started_at DESC LIMIT 1`,
    [since],
  );
  if (waiting === undefined) return false;
  await store.run('UPDATE existing_numbers SET test_arrived_at = ? WHERE id = ?', [now.toISOString(), waiting.id]);
  return true;
}

export interface ForwardTestDeps {
  /** Places the test call from the receptionist's number to the old line. */
  placeTestCall(to: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Whether the receptionist's carrier account now owns the number (a finished port). */
  carrierOwns?(e164: string): Promise<boolean>;
  now?(): Date;
  sleep?(ms: number): Promise<void>;
  waitMs?: number;
}

export interface ForwardTestOutcome {
  number: ExistingNumber;
  result: TestResult | 'port_complete' | 'port_pending';
  /** What happened, in a sentence. */
  detail: string;
  /** What to do next; empty when nothing is left to do. */
  next: string[];
}

const sleeper = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Proves a line: a test call to the old number must come back to the receptionist. Only then is the
 * line forward-verified; a failed test leaves (or puts) it back to forward-pending with the next step.
 * A line being ported is proven instead by the carrier account owning the number.
 */
export async function verifyExistingNumber(
  store: Store,
  slug: string,
  e164: string,
  deps: ForwardTestDeps,
): Promise<ForwardTestOutcome> {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? sleeper;
  const found = await mustRow(store, e164);
  if (found.state === 'retired') {
    throw new ExistingNumberRefusal(`${e164} is retired; add it again to forward it.`);
  }
  if (found.state === 'porting' || found.state === 'ported') {
    const owned = deps.carrierOwns === undefined ? false : await deps.carrierOwns(e164);
    const at = now().toISOString();
    if (owned) {
      await store.run(
        "UPDATE existing_numbers SET state = 'ported', verified_by = 'port', last_test_at = ?, updated_at = ? WHERE id = ?",
        [at, at, found.id],
      );
      return {
        number: present(await mustRow(store, e164)),
        result: 'port_complete',
        detail: `${e164} is now on the receptionist's carrier account.`,
        next: [],
      };
    }
    await store.run('UPDATE existing_numbers SET last_test_at = ?, updated_at = ? WHERE id = ?', [at, at, found.id]);
    return {
      number: present(await mustRow(store, e164)),
      result: 'port_pending',
      detail: `The receptionist's carrier account does not own ${e164} yet; the port has not completed.`,
      next: [
        'Keep the old line forwarded and check the port order at the carrier.',
        `Then run: ${verifyCommand(slug, e164)}`,
      ],
    };
  }

  // One test at a time: an arrival is credited to the test still waiting, so a second one running at
  // the same time could be credited to the wrong line. A test older than the arrival window is stale
  // (its run ended without clearing it) and does not block.
  const startedAt = now().toISOString();
  const stale = new Date(Date.parse(startedAt) - TEST_WAIT_MS * 2).toISOString();
  const claimed = await store.run(
    `UPDATE existing_numbers SET test_started_at = ?, test_arrived_at = NULL, updated_at = ?
     WHERE id = ? AND NOT EXISTS (
       SELECT 1 FROM existing_numbers WHERE test_started_at IS NOT NULL AND test_arrived_at IS NULL AND test_started_at >= ?
     )`,
    [startedAt, startedAt, found.id, stale],
  );
  if (claimed.changes === 0) {
    throw new ExistingNumberRefusal(
      `Another forwarding test is still running for this receptionist. Wait for it to finish, then run: ${verifyCommand(slug, e164)}`,
    );
  }
  const finish = async (result: TestResult, detail: string, next: string[]): Promise<ForwardTestOutcome> => {
    const at = now().toISOString();
    const state: ExistingNumberState = result === 'reached' ? 'forward_verified' : 'forward_pending';
    await store.run(
      `UPDATE existing_numbers
       SET state = ?, verified_by = ?, last_test_at = ?, last_test_result = ?, test_started_at = NULL, updated_at = ?
       WHERE id = ?`,
      [state, result === 'reached' ? 'forward' : null, at, result, at, found.id],
    );
    return { number: present(await mustRow(store, e164)), result, detail, next };
  };

  let placed: Awaited<ReturnType<ForwardTestDeps['placeTestCall']>>;
  try {
    placed = await deps.placeTestCall(e164);
  } catch {
    placed = { ok: false, reason: 'the carrier did not accept the call' };
  }
  if (!placed.ok) {
    return finish('call_failed', `The test call to ${e164} could not be placed: ${placed.reason}.`, [
      `Check that the receptionist's number is bound (cardea numbers bind ${slug}) and the carrier account has credit.`,
      `Then run: ${verifyCommand(slug, e164)}`,
    ]);
  }

  const waitMs = deps.waitMs ?? TEST_WAIT_MS;
  const deadline = Date.parse(startedAt) + waitMs;
  const polls = Math.ceil(waitMs / TEST_POLL_MS) + 1;
  for (let poll = 0; ; poll += 1) {
    const current = await row(store, e164);
    if (current?.test_arrived_at) {
      return finish('reached', `The test call to ${e164} reached the receptionist.`, []);
    }
    if (now().getTime() >= deadline || poll >= polls) break;
    await sleep(Math.min(TEST_POLL_MS, waitMs));
  }
  return finish(
    'not_reached',
    `The test call to ${e164} did not reach the receptionist within ${Math.round(waitMs / 1000)} seconds.`,
    [
      "Turn on unconditional forwarding at the old line (not only when busy or unanswered) to the receptionist's number.",
      "Make sure the receptionist's service is running (cardea start) so it can answer the test call.",
      `Then run: ${verifyCommand(slug, e164)}`,
    ],
  );
}

/**
 * Marks an old line retired: the operator may now cancel it at the old carrier. Refused until the
 * line's forward is verified or its port completed, naming the test to run.
 */
export async function retireExistingNumber(
  store: Store,
  slug: string,
  e164: string,
  now = new Date().toISOString(),
): Promise<ExistingNumber> {
  const found = await mustRow(store, e164);
  if (found.state === 'retired') return present(found);
  if (found.state !== 'forward_verified' && found.state !== 'ported') {
    const why =
      found.state === 'porting'
        ? `${e164} is still being ported`
        : `${e164} has no passing forwarding test${found.last_test_result ? ` (last test: ${found.last_test_result.replace('_', ' ')})` : ''}`;
    throw new ExistingNumberRefusal(
      `${why}, so it cannot be retired yet. Run the test first: ${verifyCommand(slug, e164)}`,
    );
  }
  await store.run("UPDATE existing_numbers SET state = 'retired', updated_at = ? WHERE id = ?", [now, found.id]);
  return present(await mustRow(store, e164));
}

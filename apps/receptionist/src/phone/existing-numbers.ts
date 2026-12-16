// The operator's existing numbers (s11-one-phone, D74). Each old line is either forwarded to the
// receptionist's number or ported to its carrier. A forward counts only once a test call to the old
// number has come back to the receptionist; a line is retired only after that. The test call is the
// operator's, from a phone they name: Cardea places no call for it (J3.50). Retiring is the operator's
// own act: Cardea never cancels service at another carrier.
import { randomUUID } from 'node:crypto';
import type { Store } from '../store/sqlite.js';

export const EXISTING_NUMBER_STATES = ['forward_pending', 'forward_verified', 'porting', 'ported', 'retired'] as const;
export type ExistingNumberState = (typeof EXISTING_NUMBER_STATES)[number];

/** How the old line's carrier turns on an unconditional forward. */
export const OLD_LINE_KINDS = ['gsm', 'verizon', 'voip', 'other'] as const;
export type OldLineKind = (typeof OLD_LINE_KINDS)[number];

export const TEST_RESULTS = ['reached', 'not_reached'] as const;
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
  test_from: string | null;
}

/** How long a forwarding test stays open for the operator's call to come back. */
export const TEST_WAIT_MS = 180_000;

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
export const verifyCommand = (slug: string, e164: string) =>
  `cardea numbers existing verify ${slug} ${e164} --from <the phone you will call from>`;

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

export async function listExistingNumbers(store: Store, now: Date = new Date()): Promise<ExistingNumber[]> {
  await settleExpired(store, now);
  const rows = await store.all<Row>('SELECT * FROM existing_numbers ORDER BY created_at, e164');
  return rows.map(present);
}

export async function showExistingNumber(
  store: Store,
  e164: string,
  now: Date = new Date(),
): Promise<ExistingNumber | undefined> {
  await settleExpired(store, now);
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
  await store.run(
    "UPDATE existing_numbers SET state = 'porting', test_started_at = NULL, test_from = NULL, updated_at = ? WHERE id = ?",
    [now, found.id],
  );
  return present(await mustRow(store, e164));
}

/** The last ten digits, so a national `ForwardedFrom` still matches an E.164 old line. */
function sameLine(a: string, b: string): boolean {
  const da = a.replace(/\D/g, '');
  const db = b.replace(/\D/g, '');
  if (da === '' || db === '') return false;
  return da === db || (da.length >= 10 && db.length >= 10 && da.slice(-10) === db.slice(-10));
}

/**
 * Closes tests whose window ran out with no arrival: each is a failed test, and the line goes back
 * to forward-pending. Run before every read or change, so a list shows how the last test ended.
 */
async function settleExpired(store: Store, now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - TEST_WAIT_MS).toISOString();
  const at = now.toISOString();
  await store.run(
    `UPDATE existing_numbers
     SET state = 'forward_pending', verified_by = NULL, last_test_at = ?, last_test_result = 'not_reached',
         test_started_at = NULL, test_from = NULL, updated_at = ?
     WHERE test_started_at IS NOT NULL AND test_started_at < ? AND state IN ('forward_pending', 'forward_verified')`,
    [at, at, cutoff],
  );
}

/**
 * A call came in to the receptionist's number. It is the forwarding test of an old line when a test
 * is open, the call is from the phone the operator named for it and, where the carrier reports the
 * number that forwarded it, that number is the old line. Then the line is forward-verified and the
 * test closed. Returns whether the call was a test call; any other call is screened as usual.
 */
export async function recordForwardArrival(
  store: Store,
  call: { from: string | undefined; forwardedFrom?: string | undefined },
  now: Date = new Date(),
): Promise<boolean> {
  if (call.from === undefined || call.from === '') return false;
  // Read-only unless a test is open: every inbound call passes here.
  const open = await store.get<Row>(
    `SELECT * FROM existing_numbers WHERE test_started_at IS NOT NULL AND test_started_at >= ?
     ORDER BY test_started_at DESC LIMIT 1`,
    [new Date(now.getTime() - TEST_WAIT_MS).toISOString()],
  );
  if (open?.test_from == null || !sameLine(open.test_from, call.from)) return false;
  if (call.forwardedFrom !== undefined && call.forwardedFrom !== '' && !sameLine(call.forwardedFrom, open.e164)) {
    return false;
  }
  const at = now.toISOString();
  await store.run(
    `UPDATE existing_numbers
     SET state = 'forward_verified', verified_by = 'forward', last_test_at = ?, last_test_result = 'reached',
         test_started_at = NULL, test_from = NULL, updated_at = ?
     WHERE id = ?`,
    [at, at, open.id],
  );
  return true;
}

export interface ForwardTestDeps {
  /** The phone the operator will call the old line from; required to test a forward. */
  from?: string | undefined;
  /** The receptionist's own number, which the old line forwards to. */
  own?: string | undefined;
  /** Whether the receptionist's carrier account now owns the number (a finished port). */
  carrierOwns?(e164: string): Promise<boolean>;
  now?(): Date;
}

export interface ForwardTestOutcome {
  number: ExistingNumber;
  result: 'waiting' | 'port_complete' | 'port_pending';
  /** What happened, in a sentence. */
  detail: string;
  /** What to do next; empty when nothing is left to do. */
  next: string[];
}

/**
 * Proves a line. Cardea places no call for it (J3.50: the meeting dial-in is its only outbound call):
 * this opens a test window, and the operator calls the old number from the phone they named. When
 * that call comes back to the receptionist through the forward, the service marks the line
 * forward-verified (`recordForwardArrival`); a window that runs out leaves it forward-pending with a
 * failed test. A line being ported is proven instead by the carrier account owning the number.
 */
export async function verifyExistingNumber(
  store: Store,
  slug: string,
  e164: string,
  deps: ForwardTestDeps,
): Promise<ForwardTestOutcome> {
  const now = deps.now ?? (() => new Date());
  await settleExpired(store, now());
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

  if (deps.own === undefined) {
    throw new ExistingNumberRefusal(
      `${slug} has no number of its own yet, so nothing can be forwarded to it. Run cardea settings wizard ${slug} phone first.`,
    );
  }
  if (deps.from === undefined) {
    throw new ExistingNumberRefusal(
      `Name the phone you will call ${e164} from, so the test call can be told apart: ${verifyCommand(slug, e164)}`,
    );
  }
  if (sameLine(deps.from, e164) || sameLine(deps.from, deps.own)) {
    throw new ExistingNumberRefusal(
      `Call from another phone: not from ${e164} itself and not from the receptionist's number. ${verifyCommand(slug, e164)}`,
    );
  }

  // One test at a time: an arrival is credited to the open test, so a second one open at the same time
  // could be credited to the wrong line. Running verify again for the same line restarts its window.
  const startedAt = now().toISOString();
  const claimed = await store.run(
    `UPDATE existing_numbers SET test_started_at = ?, test_from = ?, updated_at = ?
     WHERE id = ? AND NOT EXISTS (
       SELECT 1 FROM existing_numbers WHERE test_started_at IS NOT NULL AND id != ?
     )`,
    [startedAt, deps.from, startedAt, found.id, found.id],
  );
  if (claimed.changes === 0) {
    throw new ExistingNumberRefusal(
      `Another forwarding test is still open for this receptionist. Wait for it to finish, then run: ${verifyCommand(slug, e164)}`,
    );
  }
  const minutes = Math.round(TEST_WAIT_MS / 60_000);
  return {
    number: present(await mustRow(store, e164)),
    result: 'waiting',
    detail: `The forwarding test for ${e164} is open for ${minutes} minutes.`,
    next: [
      `Now call ${e164} from ${deps.from}. Keep the receptionist running (cardea start) so it can answer.`,
      'If the forward works, the receptionist says "Forwarding test received" and hangs up; the line is then forward-verified.',
      `See the result with: cardea numbers existing list ${slug}`,
    ],
  };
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
  await settleExpired(store, new Date(now));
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
  await store.run(
    "UPDATE existing_numbers SET state = 'retired', test_started_at = NULL, test_from = NULL, updated_at = ? WHERE id = ?",
    [now, found.id],
  );
  return present(await mustRow(store, e164));
}

// PANT-3215 executable examples. One fictional install and connection, no I/O.
import assert from 'node:assert/strict';

const rules = [
  { id: 'risk', match: { verdict: 'suspect' }, owner: 'screen', category: 'scam' },
  { id: 'sales', match: { source: 'linkedin', signal: 'proposal', class: 'lead' }, owner: 'leads', category: 'lead' },
  { id: 'check', match: { class: 'reverse-call check', level: 'public' }, owner: 'checks', category: 'reverse-call check' },
];
let active = { revision: 1, rules, fallback: 'general' };
const inbox = new Map();
const audit = [];
const stream = [];

function admit(id, verdict, classification = 'lead') {
  if (inbox.has(id)) return inbox.get(id);
  const item = { id, from: id + '@example.com', source: 'linkedin', body: 'Could we discuss a proposal?' };
  const facts = { source: item.source, signal: 'proposal', level: 'public', verdict,
    class: ['lead', 'reverse-call check', 'other'].includes(classification) ? classification : 'unknown' };
  const rule = active.rules.find(r => Object.entries(r.match).every(([key, value]) => facts[key] === value));
  const row = { item, revision: active.revision, rule: rule?.id ?? 'default', owner: rule?.owner ?? active.fallback,
    category: rule?.category ?? 'other', outcome: 'assigned', waiting: false };
  inbox.set(id, row);
  return row;
}

function screen(row, proof) {
  assert.equal(row.owner, 'screen');
  assert.equal(row.outcome, 'assigned');
  if (proof === 'denied') {
    Object.assign(row, { outcome: 'scam', status: 'quarantined', report: true });
  } else if (proof === 'confirmed') {
    const reason = 'Initially suspected impersonation. The published switchboard confirmed the request.';
    const event = { type: 'desk.handed_off', id: row.item.id, from: row.owner, to: 'leads', verdict: 'vetted real', reason };
    stream.push(event);
    audit.push(structuredClone(event));
    Object.assign(row, { outcome: event.verdict, owner: event.to, status: 'forwarded',
      draft: 'Thank you. We verified your request and passed it along.' });
    return { item: row.item, verdict: event.verdict, reason };
  } else {
    Object.assign(row, { outcome: 'unsure', status: 'held', waiting: true });
  }
}

const scam = admit('impersonation', 'suspect');
assert.equal(scam.rule, 'risk'); // Also matches sales.
screen(scam, 'denied');
assert.equal(scam.status, 'quarantined');
assert.equal(scam.report, true);
console.log('PASS scam quarantined and reported');

const cleared = admit('verified', 'suspect');
cleared.memory = 'private-canary';
const envelope = screen(cleared, 'confirmed');
assert.deepEqual(Object.keys(envelope), ['item', 'verdict', 'reason']);
assert.match(envelope.reason, /suspected.*switchboard/);
assert.equal(envelope.verdict, 'vetted real');
assert.equal(cleared.owner, 'leads');
assert.match(cleared.draft, /verified/);
assert.equal(admit('verified', 'suspect'), cleared);
assert.throws(() => screen(cleared, 'confirmed'));
assert.equal(stream.length, 1);
assert.deepEqual(audit, stream);
assert.ok(!JSON.stringify([envelope, audit, stream]).includes('private-canary'));
console.log('PASS vetted real forwarded once with note and sender draft');

const unsure = admit('unclear', 'suspect');
screen(unsure, 'unconfirmed');
assert.ok(unsure.waiting && unsure.outcome === 'unsure');
console.log('PASS unsure held for operator');

const lead = admit('prospect', 'clear');
assert.equal(lead.rule, 'sales');
assert.equal(lead.owner, 'leads');
assert.equal(admit('callback', 'clear', 'reverse-call check').owner, 'checks');
assert.equal(admit('unknown', 'clear', { class: 'lead', owner: 'screen' }).owner, 'general');
assert.equal(new Set([...inbox.values()].map(row => row.category)).size, 4);
console.log('PASS direct lead, reverse-call check and safe default');

// Simulate a pending edit. The test double represents a successful code challenge.
const pending = { base: active.revision, fallback: 'checks' };
function approve(surface, challengePassed) {
  if (surface !== 'terminal' || !challengePassed || pending.base !== active.revision) return false;
  active = { ...active, revision: active.revision + 1, fallback: pending.fallback };
  return true;
}
for (const surface of ['api', 'mcp']) assert.equal(approve(surface, true), false);
assert.equal(approve('terminal', false), false);
assert.equal(admit('before', 'clear', 'other').owner, 'general');
assert.equal(approve('terminal', true), true);
assert.equal(approve('terminal', true), false);
assert.equal(admit('after', 'clear', 'other').owner, 'checks');
assert.equal(inbox.get('before').revision, 1);
console.log('PASS rule change held for terminal approval and replay refused');

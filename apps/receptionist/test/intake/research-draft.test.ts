// PANT-3342: the setup interview drafts what a receptionist could do with the research brief in calls it hosts. A
// suggestion only: it is never in the part of the draft that is applied, and raising it is approved at the terminal.
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { emptyChecklist } from '../../src/intake/checklist.js';
import { draftFile, draftsOf } from '../../src/intake/draft.js';

function interviewed(purpose: string, callKinds = 'Every call that comes in') {
  const list = emptyChecklist();
  list.receptionists.push({
    id: 'r1',
    label: 'front desk',
    items: {
      purpose: { state: 'known', value: purpose },
      call_kinds: { state: 'known', value: callKinds },
    },
  });
  const [draft] = draftsOf(list);
  if (draft === undefined) throw new Error('no draft');
  return { draft, file: parse(draftFile(list, draft)) };
}

describe('the setup interview drafts the research settings (PANT-3342)', () => {
  it('suggests the sales start for a selling job, outside what is applied, for a person to approve', () => {
    const { draft, file } = interviewed('Talk to new leads and sell our design packages');
    expect(draft.research).toEqual({ in_calls: 'when_hosting', depth: 'deep', drive: true });
    expect(file.suggested_research).toEqual(draft.research);
    expect(JSON.stringify(file.setup)).not.toMatch(/research/);
    expect(file.needs_a_person).toContain(
      'Its job is selling: approve the suggested research at the terminal, or the defaults stay.',
    );
  });

  it('keeps the defaults for any other job, even one that turns sales calls down', () => {
    const { file } = interviewed('Answer when the front desk is busy', 'Patients; turn sales calls down politely');
    expect(file.suggested_research).toEqual({ in_calls: 'when_hosting', depth: 'basic', drive: false });
    expect(JSON.stringify(file.needs_a_person)).not.toContain('research');
  });
});

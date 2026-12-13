// UI.55: every operation name and input the live controls send is one the server's registry accepts.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import INDEX from '../../../receptionist/src/operations/index.ts?raw';
import { callsRecordingStartOperation } from '../../../receptionist/src/operations/ops/calls-recording.ts';
import { createOperationRegistry } from '../../../receptionist/src/operations/registry.ts';
import type { RecordingStartRefusal } from '../../../receptionist/src/recording/operator-start.ts';
import { OPERATOR_LINE_MAX, OPERATOR_LINE_REFUSALS } from '../../../receptionist/src/takeover/operator-line.ts';
import { TAKEOVER_REFUSALS } from '../../../receptionist/src/takeover/types.ts';
import { SAY_MAX } from '../../src/live/SayBox';
import { RECORDING_REFUSALS, REFUSALS, refusalText } from '../../src/live/text';
import { push } from '../support/live';
import { LIVE_OPERATIONS, renderLiveCall, takeover } from '../support/takeover';

const operations = createOperationRegistry(Object.values(LIVE_OPERATIONS));

describe('UI.55 the live controls and the operations', () => {
  it('controls match the operations', async () => {
    const listed = INDEX.slice(INDEX.indexOf('ALL_OPERATIONS'));
    for (const id of Object.keys(LIVE_OPERATIONS)) expect(listed, id).toContain(`  ${id},`);

    const user = userEvent.setup();
    const { server, services, ref } = renderLiveCall();
    const confirmed = async (button: string, go: string) => {
      await user.click(screen.getByRole('button', { name: button }));
      const sheet = await screen.findByRole('alertdialog');
      await user.click(within(sheet).getByRole('button', { name: go }));
    };
    await user.type(screen.getByRole('textbox'), 'Good morning.{Enter}');
    await confirmed('Take over', 'Take over');
    push(services, [takeover('take', 'operator')]);
    await user.click(screen.getByRole('button', { name: 'Release' }));
    await confirmed('Put through', 'Put through');
    await confirmed('End', 'End call');
    await waitFor(() => expect(server.ran).toHaveLength(5));

    expect(server.ran.map((r) => r.name)).toEqual([
      'calls.live.say',
      'calls.live.take',
      'calls.live.release',
      'calls.live.forward',
      'calls.live.end',
    ]);
    for (const { name, input } of server.ran) {
      const op = operations.get(name);
      expect(op, name).toBeDefined();
      const { confirm, ...sent } = input;
      const parsed = op?.input.safeParse(sent);
      expect(parsed?.success, `${name}: ${JSON.stringify(parsed?.error?.issues)}`).toBe(true);
      if (op?.confirm) expect(confirm, name).toBe(op.confirm.describe(parsed?.data));
      // The only free text any control sends is the line to speak; a target goes by its id.
      const free = Object.keys(sent).filter((key) => !(key in ref));
      expect(free, name).toEqual(
        name === 'calls.live.say' ? ['line'] : name === 'calls.live.forward' ? ['target_id'] : [],
      );
    }
  });

  it('every refused recording start has its words', () => {
    // The type is the list: a code the server adds is an error here until it has its words.
    const codes: Record<RecordingStartRefusal, true> = {
      not_live: true,
      already_recording: true,
      stopped_by_caller: true,
      unsupported_by_runtime: true,
      stopped: true,
      carrier_failed: true,
    };
    // The stop has one of its own.
    expect(Object.keys(RECORDING_REFUSALS).sort()).toEqual([...Object.keys(codes), 'carrier_unconfirmed'].sort());
    expect(callsRecordingStartOperation.surfaces.mcp).toBe(false);
  });

  it('every refusal of the server has its words, and the limits agree', () => {
    expect(Object.keys(REFUSALS).sort()).toEqual(Object.keys(TAKEOVER_REFUSALS).sort());
    expect(SAY_MAX).toBe(OPERATOR_LINE_MAX);
    const shown = Object.values(OPERATOR_LINE_REFUSALS).map((sentence) =>
      refusalText('invalid_input', `line_refused: ${sentence}`),
    );
    expect(new Set(shown).size).toBe(shown.length);
    expect(shown).not.toContain(REFUSALS.line_refused);
  });
});

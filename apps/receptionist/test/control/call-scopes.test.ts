// S1.60: transcripts and caller records need `read_sensitive`. A `read` token sees how a call
// ended and its counters, never the summary or transcript. Refusing an operation whose scopes a
// token lacks is the surface layer's job (f6b-scopes-tokens); here the declared scopes are checked
// and calls.show withholds its sensitive fields itself.
import { describe, expect, it } from 'vitest';
import { operations } from '../../src/operations/index.js';
import { callWithMessage, context, homeWith, invoke, seed } from '../calls-store/fixtures.js';

describe('call record scopes (S1.60)', () => {
  it('transcripts need read_sensitive', async () => {
    const f = await homeWith(['studio']);
    const call = callWithMessage(1);
    await seed(f, 'studio', [call]);

    type Shown = { call: Record<string, unknown> };
    const readOnly = (await invoke(context(f, ['read']), 'calls.show', { slug: 'studio', id: call.callId })) as Shown;
    expect(readOnly.call).toMatchObject({
      id: call.callId,
      outcome: call.outcome,
      counters: { turns: 3, guard_trips: 0 },
      recording_state: 'on',
      sensitive_withheld: true,
      summary: null,
      transcript: null,
    });
    expect(JSON.stringify(readOnly)).not.toContain('call back about a project');

    const sensitive = (await invoke(context(f, ['read', 'read_sensitive']), 'calls.show', {
      slug: 'studio',
      id: call.callId,
    })) as Shown;
    expect(sensitive.call.sensitive_withheld).toBe(false);
    expect(sensitive.call.summary).toBe(call.summary);
    expect(sensitive.call.transcript).toHaveLength(3);

    // The operator at the terminal holds every scope.
    const operator = (await invoke(context(f), 'calls.show', { slug: 'studio', id: call.callId })) as Shown;
    expect(operator.call.transcript).toHaveLength(3);
  });

  it('declares the scopes each operation needs', () => {
    const scopes = (name: string) => operations.get(name)?.scopes;
    expect(scopes('messages.list')).toEqual(['read_sensitive']);
    expect(scopes('messages.show')).toEqual(['read_sensitive']);
    expect(scopes('messages.mark_read')).toEqual(['write']);
    expect(scopes('calls.list')).toEqual(['read']);
    expect(scopes('calls.show')).toEqual(['read']);
  });
});

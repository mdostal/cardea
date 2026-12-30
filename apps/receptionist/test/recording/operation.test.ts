// S1.118: the operator stops the recording of a live call with `calls.recording.stop`, the same
// operation from the CLI, the operator API and MCP. It needs `write` and a confirmation, the audit
// row names the surface, a call that is not live fails with a named error, and one receptionist's
// call is never reachable through another.
import { describe, expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { operations } from '../../src/operations/index.js';
import { CALL_NOT_LIVE } from '../../src/operations/ops/calls-recording.js';
import type { OperationServices } from '../../src/operations/types.js';
import { STOP_NOTICES } from '../../src/recording/index.js';
import { apiClient, mcpClient } from '../support/control-clients.js';
import { fakeRecorder, recordingHome, STUDIO, wireRecording } from './support.js';

describe('S1.118 calls.recording.stop', () => {
  it('operator stop on every surface', async () => {
    const home = await recordingHome();
    await home.setAudio('true');
    await home.h.add('atelier');
    const carrier = fakeRecorder();
    const wired = wireRecording(home, 'phone', carrier.recorder);
    // The running service gives each receptionist its own live calls: `atelier` has none of `studio`'s.
    const other = wireRecording(home, 'phone');
    const services = {
      recording: async (_home: unknown, slug: string) => ({
        ...(slug === STUDIO ? wired.operatorStop : other.operatorStop),
        ...(slug === STUDIO ? wired.operatorStart : other.operatorStart),
      }),
    } as unknown as OperationServices;
    const deps = { home: home.h.home, services };
    const cli = async (argv: string[], confirm?: (description: string) => Promise<boolean>) => {
      const out: string[] = [];
      const err: string[] = [];
      let code = 0;
      const program = createProgram({
        registry: operations,
        services,
        env: { CARDEA_HOME: home.h.home, CARDEA_TEST: '1' },
        stdout: (text) => out.push(text),
        stderr: (text) => err.push(text),
        setExitCode: (value) => {
          code = value;
        },
        ...(confirm ? { confirm } : {}),
      });
      await program.parseAsync(argv, { from: 'user' });
      return { out: out.join(''), err: err.join(''), code };
    };

    // One registered operation: `write`, always confirmed, and listed as an MCP tool.
    const op = operations.get('calls.recording.stop');
    expect(op?.scopes).toEqual(['write']);
    expect(op?.confirm?.required({ slug: STUDIO, session_id: 'call-a' })).toBe(true);
    const write = { scopes: ['read', 'write'] as const };
    expect(
      mcpClient(deps, write)
        .listTools()
        .map((tool) => tool.name),
    ).toContain('calls.recording.stop');
    // The others are the operator's start (operator-start.test.ts) and the terminal's fetch (playback-route.test.ts).
    expect(operations.operations.map((o) => o.name).filter((name) => /^calls\..*record/.test(name))).toEqual([
      'calls.recording.fetch',
      'calls.recording.start',
      'calls.recording.stop',
    ]);

    // Three live calls, each recording audio.
    const live = async (sessionId: string) => {
      const session = await wired.recording.begin({ sessionId, channelSessionRef: `carrier-${sessionId}` });
      await wired.sessions.startAudio(sessionId, async () => {
        const { recordingId } = await carrier.recorder.start(`carrier-${sessionId}`);
        return { recordingId, stop: () => carrier.recorder.stop(`carrier-${sessionId}`, recordingId) };
      });
      return session;
    };
    const a = await live('call-a');
    await live('call-b');
    await live('call-c');
    expect(carrier.started).toHaveLength(3);
    const input = (session_id: string) => ({ slug: STUDIO, session_id });

    // Without `write`: refused on both remote surfaces, nothing stops.
    const readOnly = { scopes: ['read'] as const };
    expect(
      (await apiClient(deps, readOnly).post('calls.recording.stop', input('call-a'), { confirmed: true })).status,
    ).toBe(403);
    expect(
      (await mcpClient(deps, readOnly).callTool('calls.recording.stop', input('call-a'), { confirmed: true })).status,
    ).toBe(403);
    // Without a confirmation: refused on every surface, nothing stops.
    const unconfirmed = await apiClient(deps, write).post('calls.recording.stop', input('call-a'));
    expect(unconfirmed.status).toBe(400);
    expect(unconfirmed.error).toMatch(/needs confirmation: Stop recording live call call-a of studio\?/);
    expect((await mcpClient(deps, write).callTool('calls.recording.stop', input('call-a'))).status).toBe(400);
    const bare = await cli(['calls', 'recording-stop', 'studio', 'call-a']);
    expect(bare.code).not.toBe(0);
    expect(bare.err).toContain('Re-run with --yes to confirm.');
    const declined = await cli(['calls', 'recording-stop', 'studio', 'call-a'], async () => false);
    expect(declined.code).not.toBe(0);
    // A token limited to another receptionist cannot reach this one.
    const elsewhere = { scopes: ['read', 'write'] as const, receptionists: ['atelier'] };
    expect(
      (await apiClient(deps, elsewhere).post('calls.recording.stop', input('call-a'), { confirmed: true })).status,
    ).toBe(403);
    // The same call id under the other receptionist is not a live call there.
    const crossed = await apiClient(deps, write).post(
      'calls.recording.stop',
      { slug: 'atelier', session_id: 'call-a' },
      { confirmed: true },
    );
    expect(crossed.status).toBe(400);
    expect(crossed.error).toContain(CALL_NOT_LIVE);
    expect(carrier.stopped).toEqual([]);
    expect(wired.changes).toEqual([]);
    expect(await home.recordingAudit()).toEqual([]);
    for (const id of ['call-a', 'call-b', 'call-c']) expect(wired.sessions.state(id)).toBe('recording');

    // The API stops a live call.
    const viaApi = await apiClient(deps, write).post('calls.recording.stop', input('call-a'), { confirmed: true });
    expect(viaApi).toMatchObject({ status: 200, data: { session_id: 'call-a', recording: 'stopped', changed: true } });
    expect(viaApi.untrusted).toEqual([]);
    expect(carrier.stopped).toEqual([{ call: 'carrier-call-a', recordingId: 'RE0001fixture' }]);
    // The CLI stops another, with `--yes` or a person saying yes.
    const viaCli = await cli(['calls', 'recording-stop', 'studio', 'call-b', '--yes', '--json']);
    expect(viaCli.code).toBe(0);
    expect(JSON.parse(viaCli.out)).toEqual({ session_id: 'call-b', recording: 'stopped', changed: true });
    // MCP stops the third.
    const viaMcp = await mcpClient(deps, write).callTool('calls.recording.stop', input('call-c'), { confirmed: true });
    expect(viaMcp).toMatchObject({ status: 200, data: { changed: true } });
    expect(carrier.stopped).toHaveLength(3);

    // One audit row each, naming the surface, with no content.
    const row = (session_id: string, surface: string) => ({
      kind: 'recording_state_changed',
      actor: 'operator',
      session_id,
      from_value: 'recording',
      to_value: 'stopped',
      reason: 'operator',
      surface,
    });
    expect(await home.recordingAudit()).toEqual([row('call-a', 'api'), row('call-b', 'cli'), row('call-c', 'mcp')]);
    expect(wired.changes.map((change) => [change.sessionId, change.reason, change.surface])).toEqual([
      ['call-a', 'operator', 'api'],
      ['call-b', 'operator', 'cli'],
      ['call-c', 'operator', 'mcp'],
    ]);
    // The conversation is told why, once, in words that are not the caller's.
    expect(STOP_NOTICES.operator).toBe('recording was stopped by the operator');
    // The caller's control was never used: the audit rows and the reason are the operator's.
    expect(wired.callerStops).toEqual([]);

    // Stopping again changes nothing and writes no second row.
    const again = await apiClient(deps, write).post('calls.recording.stop', input('call-a'), { confirmed: true });
    expect(again).toMatchObject({ status: 200, data: { recording: 'stopped', changed: false } });
    expect(await home.recordingAudit()).toHaveLength(3);
    expect(carrier.stopped).toHaveLength(3);

    // A finished call, and an id that never was a call: the named error on every surface.
    await a.finish();
    for (const id of ['call-a', 'no-such-call']) {
      const api = await apiClient(deps, write).post('calls.recording.stop', input(id), { confirmed: true });
      expect(api.status).toBe(400);
      expect(api.error).toContain(`${CALL_NOT_LIVE}: this receptionist has no live call with that id`);
      const mcp = await mcpClient(deps, write).callTool('calls.recording.stop', input(id), { confirmed: true });
      expect(mcp.error).toContain(CALL_NOT_LIVE);
      const shell = await cli(['calls', 'recording-stop', 'studio', id, '--yes']);
      expect(shell.code).not.toBe(0);
      expect(shell.err).toContain(CALL_NOT_LIVE);
    }
    expect(await home.recordingAudit()).toHaveLength(3);

    // A process that runs no calls (a one-shot CLI) says so instead of pretending.
    const none = await apiClient({ home: home.h.home, services: {} as OperationServices }, write).post(
      'calls.recording.stop',
      input('call-b'),
      { confirmed: true },
    );
    expect(none.status).toBe(400);
    expect(none.error).toMatch(/only be stopped from the running Cardea service/);
  });
});

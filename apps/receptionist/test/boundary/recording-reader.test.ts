// S1.119: the recording block has one reader outside the settings modules, and the only recording
// control anything on the conversation path holds is `stop`. No module can start a recording
// except the recording module itself, and the engine's port stays exactly one method wide.
import { readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RecordingControl } from '@cardea/conversation';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import { createRecordingControl, createRecordingSessions } from '../../src/recording/index.js';
import { mentionsRecordingField } from '../support/recording-fields.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const engineSrc = fileURLToPath(new URL('../../../../packages/conversation/src', import.meta.url));
const read = (file: string) => readFileSync(file, 'utf8');
const under = (dir: string) => (file: string) => file.startsWith(`${resolve(appSrc, dir)}${sep}`);
const rel = (file: string) => relative(appSrc, file);

describe('S1.119 recording boundary', () => {
  it('one reader; stop is the only control', () => {
    const files = listSourceFiles(appSrc);
    expect(files.length).toBeGreaterThan(100);
    const outsideSettings = files.filter((file) => !under('settings')(file));

    // The stored block is read by `recording/reader.ts` only. The wizard's two modules write it,
    // and the setup operation maps the `--record-audio` flags to the wizard's answer key.
    const WRITERS = [
      // Says, to the person approving, whether the answers ask for call audio to be recorded.
      join('operations', 'ops', 'receptionist.ts'),
      join('operations', 'ops', 'setup.ts'),
      join('wizard', 'plan.ts'),
      join('wizard', 'steps', 'recording.ts'),
    ];
    const mentions = outsideSettings.filter(mentionsRecordingField).map(rel);
    expect(mentions.filter((file) => !WRITERS.includes(file))).toEqual([join('recording', 'reader.ts')]);
    // And one function reads it: nothing else calls the settings reader for it.
    const readers = files.filter((file) => /\breadRecordingPolicy\b/.test(read(file))).map(rel);
    expect(readers.sort()).toEqual([join('recording', 'index.ts'), join('recording', 'reader.ts')]);
    // The reader only reads: it imports no settings writer and runs no statement that changes a row.
    const reader = read(resolve(appSrc, 'recording', 'reader.ts'));
    expect(reader).not.toMatch(/\b(setSetting|writeSettings|saveSettings|insert into|update \w+ set|delete from)\b/i);

    // Starting audio is the recording module's own business: no file outside it names the start.
    const starters = files.filter((file) => /\bstartAudio\b/.test(read(file))).map(rel);
    for (const file of starters) expect(file.startsWith(`recording${sep}`), file).toBe(true);
    expect(starters.length).toBeGreaterThan(0);
    // The carrier recorder's `start` is called from one place, the recording host. A meeting's dial-in
    // only finds the call of the meeting the host asks it to record.
    const recorderStart = files.filter((file) => /\brecorder\s*\.\s*start\s*\(/.test(read(file))).map(rel);
    expect(recorderStart).toEqual([
      join('adapters', 'channel', 'phone-twilio', 'meeting.ts'),
      join('recording', 'host.ts'),
    ]);

    // The recording module uses the engine through its entry point only.
    for (const file of files.filter(under('recording'))) {
      for (const ref of collectModuleReferences(parseFile(file))) {
        expect(ref.specifier, rel(file)).not.toMatch(/packages\/conversation\/src|conversation\/src\//);
      }
    }

    // The engine's port: one method, `stop`. No start, resume, pause or setting anywhere in the engine.
    expectTypeOf<keyof RecordingControl>().toEqualTypeOf<'stop'>();
    const port = read(resolve(engineSrc, 'safety-types.ts')).match(/export interface RecordingControl \{([^}]*)\}/);
    expect(port?.[1]?.trim()).toBe('stop(sessionId: string): Promise<void>;');
    for (const file of listSourceFiles(engineSrc)) {
      expect(read(file), relative(engineSrc, file)).not.toMatch(
        /\b(startRecording|resumeRecording|pauseRecording|setRecording|recordingDefault|audio_default)\b/,
      );
    }
    // The action schema the model answers with still has exactly three actions, none about recording.
    expect(read(resolve(engineSrc, 'safety-types.ts'))).toMatch(
      /export type Action = \{ type: 'forward'; targetId: OperatorTargetId \} \| \{ type: 'take_message' \} \| \{ type: 'end' \};/,
    );

    // The object the host holds for the caller: frozen, one member, and its reason cannot be chosen per call.
    const control = createRecordingControl({ sessions: createRecordingSessions(), reason: 'caller_request' });
    expect(Object.keys(control)).toEqual(['stop']);
    expect(Object.isFrozen(control)).toBe(true);
    expect(control.stop.length).toBe(1);
  });
});

// Playing a call's recording (s7-recording-playback). A Twilio recording is streamed from the carrier with the key from
// the secret store and never copied to disk; a Plivo one is a file on this computer (PANT-3736). The retention sweep
// deletes either. The sound of a meeting is a file here too (PANT-4250); browser voice keeps none. The first recording of the call is played; the ids of later ones stay in the call record.
import type { CallRecordsAccess } from '../calls/records.js';
import type { HomePath } from '../home/resolve.js';
import type { Slug } from '../store/slug.js';
import type { CallRecorder, RecordingAudio } from './host.js';
import type { LocalRecordings } from './local-recordings.js';
import { CallRecorderError } from './recorder-error.js';

/** What came of asking for a call's audio. */
export type RecordingPlay =
  | { kind: 'audio'; audio: RecordingAudio }
  /** The receptionist has no such call. */
  | { kind: 'no_call' }
  /** The call was not recorded with audio: a transcript only, or browser voice. */
  | { kind: 'no_audio' }
  /** The call has audio, and its carrier offers no way to play it from here. */
  | { kind: 'no_player' };

export interface PlayOptions {
  /** One `bytes=` range, passed on to the carrier. */
  range?: string;
  signal?: AbortSignal;
}

export interface RecordingPlaybackDeps {
  callRecords(home: HomePath, slug: Slug): Promise<CallRecordsAccess>;
  /** The recordings kept on this computer. */
  local(home: HomePath, slug: Slug): LocalRecordings;
  /** The recorder of the channel the call came in on, with what releases what was opened to build it. */
  recorder(
    home: HomePath,
    slug: Slug,
    channelId: string,
  ): Promise<{ recorder: CallRecorder | undefined; close(): Promise<void> }>;
}

/** Streams the audio of one call from its carrier. Throws the carrier's `CallRecorderError` as it is. */
export async function playRecording(
  deps: RecordingPlaybackDeps,
  home: HomePath,
  slug: Slug,
  callId: string,
  opts: PlayOptions = {},
): Promise<RecordingPlay> {
  const found = await (await deps.callRecords(home, slug)).getCall(callId);
  if (found === undefined) return { kind: 'no_call' };
  const { call } = found;
  if (call.audioRecordingId === null) return { kind: 'no_audio' };
  if (!call.channelId.startsWith('channel.phone-')) {
    const local = deps.local(home, slug);
    if (!local.has(call.audioRecordingId))
      throw new CallRecorderError('missing', 'The recording is not here any more.');
    return { kind: 'audio', audio: local.read(call.audioRecordingId, opts.range) };
  }
  const opened = await deps.recorder(home, slug, call.channelId);
  try {
    if (opened.recorder?.fetch === undefined) return { kind: 'no_player' };
    // The answer's body streams on after the recorder is released: only the request needed the key.
    return { kind: 'audio', audio: await opened.recorder.fetch(call.audioRecordingId, opts) };
  } finally {
    await opened.close();
  }
}

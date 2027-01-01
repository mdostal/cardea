// Sounds of one's own behind the voice (PANT-4293): a file, or two minutes of the room this computer is in. What
// is added stays on the machine Cardea runs on. The sounds are the whole install's: no name is given twice, and a
// receptionist set to any of them can play a new one from its next call.
import { useEffect, useId, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import {
  canRecord,
  OWN_SOUND,
  type OwnSound,
  OwnSoundError,
  type RoomRecording,
  readOwnSound,
  recordRoom,
} from './own-sound';

export const clock = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export function AddOwnSound({ taken, onAdded }: { taken: readonly string[]; onAdded(name: string): void }) {
  const { client } = useServices();
  const base = useId();
  const [sound, setSound] = useState<OwnSound>();
  const [name, setName] = useState('');
  const [recording, setRecording] = useState(false);
  /** The browser is asking whether the microphone may be used. */
  const [asking, setAsking] = useState(false);
  const pressed = useRef(false);
  const [elapsed, setElapsed] = useState(0);
  const [busy, setBusy] = useState<'reading' | 'keeping' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const running = useRef<RoomRecording | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      running.current?.drop();
    };
  }, []);

  const read = async (blob: Blob, called: string) => {
    setBusy('reading');
    setProblem(null);
    setSaid(null);
    setSound(undefined);
    try {
      const made = await readOwnSound(blob);
      if (gone.current) return;
      setSound(made);
      setName((now) => now.trim() || called);
    } catch (error) {
      if (!gone.current) setProblem(error instanceof OwnSoundError ? error.message : 'That sound could not be read.');
    } finally {
      if (!gone.current) setBusy(null);
    }
  };

  const finish = async () => {
    const recorder = running.current;
    if (!recorder) return;
    running.current = null;
    setRecording(false);
    await read(await recorder.stop(), 'My room');
  };
  const ending = useRef(finish);
  ending.current = finish;
  useEffect(() => {
    if (!recording) return;
    const began = Date.now();
    setElapsed(0);
    const timer = setInterval(() => {
      const seconds = (Date.now() - began) / 1000;
      setElapsed(seconds);
      if (seconds >= OWN_SOUND.maxSeconds) void ending.current();
    }, 250);
    return () => clearInterval(timer);
  }, [recording]);

  const record = async () => {
    // One microphone at a time, also for two presses before the page has drawn the first.
    if (pressed.current) return;
    pressed.current = true;
    setAsking(true);
    setProblem(null);
    setSaid(null);
    setSound(undefined);
    try {
      const recorder = await recordRoom();
      if (gone.current) return recorder.drop();
      running.current = recorder;
      setRecording(true);
    } catch {
      if (!gone.current) setProblem('The microphone could not be used. Allow it in the browser, or choose a file.');
    } finally {
      pressed.current = false;
      if (!gone.current) setAsking(false);
    }
  };

  const keep = async () => {
    if (!sound) return;
    setBusy('keeping');
    setProblem(null);
    try {
      const result = await client.call('room_sound.upload', { name: name.trim(), audio: sound.audio });
      if (result.kind !== 'done') return;
      setSound(undefined);
      setName('');
      setSaid('Kept. It is among the sounds above, to hear and to use.');
      onAdded(result.data.name);
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Could not keep it. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const used = taken.includes(name.trim().toLowerCase());
  return (
    <details className="own-sound">
      <summary>Add a sound of your own</summary>
      <div className="own-sound-form">
        <p id={`${base}-hint`} className="small muted">
          A room sounds right when nothing happens in it: a minute or two of your kitchen, a fan, the street through a
          closed window. <strong>No other people's voices in it</strong>, and no music or radio: callers would hear
          them. {OWN_SOUND.minSeconds} seconds to 2 minutes. It is made as quiet as the others and stays on the machine
          Cardea runs on.
        </p>
        {recording ? (
          <div className="row">
            <Button onClick={() => void finish()} disabled={elapsed < OWN_SOUND.minSeconds}>
              Stop and use it
            </Button>
            <Button
              variant="quiet"
              onClick={() => {
                running.current?.drop();
                running.current = null;
                setRecording(false);
              }}
            >
              Cancel
            </Button>
            <span className="own-sound-clock" aria-hidden="true">
              Recording {clock(elapsed)} of {clock(OWN_SOUND.maxSeconds)}
            </span>
          </div>
        ) : (
          <div className="own-sound-ways">
            <label className="sound-field">
              <span>A sound file</span>
              <input
                type="file"
                accept="audio/*"
                disabled={busy !== null || asking}
                aria-describedby={`${base}-hint`}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void read(file, file.name.replace(/\.[^.]*$/, '').slice(0, 48));
                  event.target.value = '';
                }}
              />
            </label>
            {canRecord() ? (
              <Button variant="secondary" disabled={busy !== null || asking} onClick={() => void record()}>
                {asking ? 'Asking for the microphone...' : 'Record this room'}
              </Button>
            ) : (
              <p className="small muted">
                To record here, open this page on the computer Cardea runs on, or over https.
              </p>
            )}
          </div>
        )}
        {sound ? (
          <div className="own-sound-keep">
            <label className="sound-field">
              <span>What to call it</span>
              <input value={name} maxLength={48} onChange={(event) => setName(event.target.value)} />
            </label>
            {used ? (
              <p className="small">
                You already have a sound with this name, and an assistant may be using it. Give this one another name.
              </p>
            ) : null}
            <div className="row">
              <Button disabled={busy !== null || used || !/[a-z0-9]/i.test(name)} onClick={() => void keep()}>
                {busy === 'keeping' ? 'Keeping it...' : 'Keep it'}
              </Button>
              <Button variant="quiet" disabled={busy !== null} onClick={() => setSound(undefined)}>
                Drop it
              </Button>
            </div>
          </div>
        ) : null}
        <p role="status" className="small">
          {recording
            ? 'Recording. Be quiet, and stop after a minute or so.'
            : busy === 'reading'
              ? 'Reading the sound...'
              : sound
                ? `${clock(sound.seconds)} ready.${sound.cut ? ' Only the first two minutes are used.' : ''} Nothing is kept yet.`
                : said}
        </p>
        {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      </div>
    </details>
  );
}

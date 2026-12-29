// The round Play button beside every voice and persona: a triangle, a turning ring while the voice is being made,
// and moving bars while it speaks. Pressing it again stops it.
import type { Sampler } from './sampler';

export function PlayButton({
  id,
  label,
  sampler,
  onPlay,
}: {
  id: string;
  /** What is heard, for example "Kore". */
  label: string;
  sampler: Pick<Sampler, 'at' | 'state'>;
  onPlay(): void;
}) {
  const state = sampler.at === id ? sampler.state : 'idle';
  const words = state === 'idle' ? `Play ${label}` : `Stop ${label}`;
  return (
    <button type="button" className="play" data-state={state} aria-label={words} title={words} onClick={onPlay}>
      {state === 'playing' ? (
        <span className="play-bars" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      ) : state === 'making' ? (
        <span className="play-ring" aria-hidden="true" />
      ) : (
        <svg aria-hidden="true" viewBox="0 0 16 16">
          <path d="M5 2.8v10.4a.6.6 0 0 0 .92.5l8-5.2a.6.6 0 0 0 0-1l-8-5.2A.6.6 0 0 0 5 2.8z" fill="currentColor" />
        </svg>
      )}
    </button>
  );
}

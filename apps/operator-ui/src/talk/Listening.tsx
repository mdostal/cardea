// The mark beside a line that says what is happening in a talk. It has one meaning everywhere: its bars move while
// Cardea connects, thinks or speaks (motion.css), and on your turn they follow your own microphone, so you see that
// it hears you. The loudness is read here and kept nowhere. With less motion asked for, the mark is still.
import { useEffect, useRef } from 'react';
import { Mark } from '../components/Mark';

export function Listening({ hear }: { hear?: (() => number | undefined) | undefined }) {
  const box = useRef<HTMLSpanElement>(null);
  const latest = useRef(hear);
  latest.current = hear;
  const follows = hear !== undefined;
  useEffect(() => {
    if (!follows || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const bars = [...(box.current?.querySelectorAll<SVGElement>('.mark-bar, .mark-voice') ?? [])];
    let shown = 0;
    let id = requestAnimationFrame(function tick() {
      id = requestAnimationFrame(tick);
      const loud = latest.current?.() ?? 0;
      // Up at once, down slowly: a voice is seen without the bars trembling.
      shown = Math.max(loud, shown * 0.88);
      for (const bar of bars) bar.style.transform = `scaleY(${0.55 + 0.45 * shown})`;
    });
    return () => {
      cancelAnimationFrame(id);
      for (const bar of bars) bar.style.transform = '';
    };
  }, [follows]);
  return (
    <span ref={box} className="listening" data-hears={follows ? 'yes' : undefined} aria-hidden="true">
      <Mark />
    </span>
  );
}

/** One sign for "Cardea is working": the mark with moving bars and the words, shown wherever it thinks or makes. */
export function Working({ children }: { children: string }) {
  return (
    <p className="talk-speaker small muted" data-state="connecting">
      <Listening />
      <span>{children}</span>
    </p>
  );
}

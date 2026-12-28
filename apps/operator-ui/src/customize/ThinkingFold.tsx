// "How it thinks" on the Customize page (PANT-3612). The part is shared with setup and settings and asks for its own
// approval, so what is chosen in it but not saved is read here from its controls: they start on what is stored.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ThinkingPart, type ThinkingView } from '../thinking/ThinkingPart';
import { Fold, useUnsaved } from './Fold';

/** What the controls stand on: the way of thinking, and the model behind it when there is one. */
const chosenIn = (box: HTMLElement): string =>
  [
    ...[...box.querySelectorAll<HTMLInputElement>('input[type=radio]:checked')].map((one) => one.value),
    box.querySelector('select')?.value,
  ].join();

export function ThinkingFold({ slug, view, reload }: { slug: string; view: ThinkingView; reload(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const stored = useRef<string | undefined>(undefined);
  const [unsaved, setUnsaved] = useState(false);
  useUnsaved('thinking', unsaved);

  const look = useCallback(() => {
    if (box.current && stored.current !== undefined) setUnsaved(chosenIn(box.current) !== stored.current);
  }, []);
  // The part draws its controls anew once a change is in place: they stand on what is stored again.
  useEffect(() => {
    const at = box.current;
    if (!at) return;
    let controls: Element | null = null;
    const follow = () => {
      const found = at.querySelector('fieldset');
      if (found && found !== controls) {
        if (controls) reload();
        controls = found;
        stored.current = chosenIn(at);
      }
      look();
    };
    follow();
    const watch = new MutationObserver(follow);
    watch.observe(at, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [reload, look]);

  return (
    <Fold
      part="thinking"
      title="How it thinks"
      now={view.now === 'layered' ? 'quick with a deep thinker' : 'quick only'}
    >
      <div ref={box} onChange={look}>
        <ThinkingPart slug={slug} />
      </div>
    </Fold>
  );
}

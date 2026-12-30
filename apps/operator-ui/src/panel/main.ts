import '../styles/tokens.css';
import '../styles/base.css';
import './panel.css';
import { type PanelParts, runPanel } from './panel';

/** Google's kit puts itself on the window as `meet`. */
const loadKit: PanelParts['loadKit'] = (address) =>
  new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = address;
    script.onload = () => {
      const { meet } = window as { meet?: Awaited<ReturnType<PanelParts['loadKit']>> };
      if (meet === undefined) reject(new Error('the kit did not load'));
      else resolve(meet);
    };
    script.onerror = () => reject(new Error('the kit did not load'));
    document.head.append(script);
  });

let storage: Storage | undefined;
try {
  storage = window.localStorage;
} catch {
  // Some browsers keep nothing for a page in a frame.
}

void runPanel({
  page: document,
  framed: window.top !== window,
  fetch: (input, init) => window.fetch(input, init),
  loadKit,
  ...(storage === undefined ? {} : { storage }),
});

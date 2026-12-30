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

// This page never leaves itself. So nothing in it, Google's script included, can carry what it shows away by opening
// another address in its own frame; new windows and other frames are refused by the page's policy already.
(window as { navigation?: EventTarget }).navigation?.addEventListener('navigate', (event) => event.preventDefault());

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

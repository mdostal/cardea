// Meet page capture-and-scrub (PANT-2802). A page script, not a module.
//
// The operator pastes this file into the DevTools console of their own, real, signed-in Chrome tab
// while Meet shows the state to record, then runs for example
//
//   cardeaCapture('captions-two-speakers', { names: { 'Real Name': 'Example Person' } })
//
// It never drives the page and sends nothing anywhere: it reads the DOM once, scrubs a copy and
// downloads `<fixture>.html`. `node scripts/meet-fixtures.mjs import <file>` then checks the file again
// and puts it under apps/receptionist/test/fixtures/meet/recorded/. Never run it from a headless,
// Playwright or other test browser that holds a Google session.
//
// What the scrub does:
//   - keeps the structure the selectors read: tags, classes, roles, aria and data attribute names, text;
//   - records what was visible: an element that had no box, or was hidden, gets an inline
//     `display:none` / `visibility:hidden`, because the stylesheets are not kept;
//   - drops scripts, styles, frames, media, images' sources and every URL (avatars included);
//   - replaces the names given in `names`, the names it can find itself (the signed-in account,
//     "Admit <name>" buttons, caption speakers), addresses, phone numbers and the meeting code;
//   - replaces every id-like attribute value with `id-N` (the same value gets the same N).
// It reports what it could not judge: capitalised phrases left in the text, for the operator to read
// before committing.
(() => {
  const TOOL_VERSION = 1;
  const CODE = /\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b/g;
  const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
  const LINK = /\b(?:[a-z][a-z0-9+.-]*:)?\/\/[^\s'"<>)]+/gi;
  const PHONE = /\+?\d[\d\s().#-]{6,}\d#?/g;
  const DROP =
    'script,style,link,noscript,iframe,object,embed,video,audio,canvas,source,track,template,base,meta,picture>source';
  const TEXT_ATTRS = new Set([
    'aria-label',
    'title',
    'alt',
    'placeholder',
    'data-tooltip',
    'aria-description',
    'aria-valuetext',
  ]);
  const NAME_ATTRS = new Set(['data-self-name', 'data-speaker-name', 'data-participant-name', 'data-sender-name']);
  const KEEP_ATTRS = new Set([
    'class',
    'role',
    'type',
    'jsname',
    'lang',
    'dir',
    'tabindex',
    'disabled',
    'hidden',
    'colspan',
    'rowspan',
  ]);
  const SAFE_VALUE = /^(?:true|false|-?\d{1,5}|[a-z][a-z_-]{0,23})$/i;
  const PLACEHOLDER = /^(?:You|Example (?:Desk|Person|Guest|Visitor|Host))$/;
  const SPARE = ['Example Person', 'Example Guest', 'Example Visitor', 'Example Host'];
  const NAME_LABEL =
    /^(?:Admit|Deny entry to|Deny|Remove|Mute|Pin|Unpin|More options for|More actions for|View)\s+(.+?)(?:['’]s\b.*)?$/;
  const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function scrub(doc, state, options = {}) {
    const live = doc.documentElement;
    const copy = live.cloneNode(true);
    const view = doc.defaultView;

    // 1. Visibility, read from the live page and written onto the copy (same tree shape).
    const hide = new Map();
    const boxless = (el) => {
      let empty = true;
      for (const child of el.children) if (!boxless(child)) empty = false;
      const rect = el.getBoundingClientRect();
      const css = view.getComputedStyle(el);
      if (css.display === 'none') hide.set(el, 'display:none');
      else if (css.visibility !== 'visible') hide.set(el, 'visibility:hidden');
      if (rect.width > 0 && rect.height > 0 && css.display !== 'none') empty = false;
      if (empty && !hide.has(el) && el !== live && el !== doc.body && el.tagName !== 'HEAD')
        hide.set(el, 'display:none');
      return empty;
    };
    boxless(live);
    const liveAll = [live, ...live.querySelectorAll('*')];
    const copyAll = [copy, ...copy.querySelectorAll('*')];
    liveAll.forEach((el, index) => {
      const twin = copyAll[index];
      twin.removeAttribute('style');
      if (hide.has(el)) twin.setAttribute('style', hide.get(el));
      if ('value' in el && twin.hasAttribute('value')) twin.setAttribute('value', '');
    });

    // 2. Names: the operator's map first, then what the page itself marks as a name.
    const names = new Map(Object.entries(options.names ?? {}));
    let spare = 0;
    const learn = (raw) => {
      const name = (raw ?? '').trim();
      if (!name || name.length > 80 || PLACEHOLDER.test(name) || names.has(name)) return;
      names.set(name, SPARE[spare++ % SPARE.length]);
    };
    for (const attr of NAME_ATTRS) {
      for (const el of live.querySelectorAll(`[${attr}]`)) learn(el.getAttribute(attr));
    }
    for (const el of live.querySelectorAll('.NWpY1d, [data-speaker-name=""]')) learn(el.textContent);
    for (const el of live.querySelectorAll('[aria-label]')) learn(NAME_LABEL.exec(el.getAttribute('aria-label'))?.[1]);
    const ordered = [...names].sort((a, b) => b[0].length - a[0].length);
    const counts = { names: 0, emails: 0, links: 0, phones: 0, codes: 0, ids: 0, removed: 0 };
    const clean = (text) => {
      let out = text;
      for (const [from, to] of ordered) {
        out = out.replace(new RegExp(escapeRe(from), 'gi'), () => {
          counts.names += 1;
          return to;
        });
      }
      out = out.replace(EMAIL, () => {
        counts.emails += 1;
        return 'person@example.com';
      });
      out = out.replace(LINK, () => {
        counts.links += 1;
        return '';
      });
      out = out.replace(CODE, () => {
        counts.codes += 1;
        return 'abc-defg-hij';
      });
      out = out.replace(PHONE, () => {
        counts.phones += 1;
        return '000';
      });
      return out;
    };

    // 3. Elements that carry code, media or addresses.
    for (const el of copy.querySelectorAll(DROP)) {
      el.remove();
      counts.removed++;
    }
    for (const svg of copy.querySelectorAll('svg')) svg.replaceChildren();

    // 4. Attributes.
    const ids = new Map();
    const idFor = (value) => {
      if (!ids.has(value)) ids.set(value, `id-${ids.size + 1}`);
      counts.ids++;
      return ids.get(value);
    };
    for (const el of [copy, ...copy.querySelectorAll('*')]) {
      for (const { name, value } of [...el.attributes]) {
        if (name === 'style') continue;
        if (
          name.startsWith('on') ||
          [
            'src',
            'srcset',
            'href',
            'action',
            'poster',
            'jsdata',
            'jsaction',
            'jscontroller',
            'jsmodel',
            'jsshadow',
            'jslog',
            'nonce',
            'ping',
            'content',
            'xlink:href',
            'background',
          ].includes(name)
        ) {
          el.removeAttribute(name);
        } else if (TEXT_ATTRS.has(name) || NAME_ATTRS.has(name)) {
          el.setAttribute(name, clean(value));
        } else if (KEEP_ATTRS.has(name) || value === '') {
          // kept as it is
        } else if (clean(value) !== value) {
          // A name, address, link, number or the meeting code inside any other attribute.
          el.setAttribute(name, clean(value));
        } else if (SAFE_VALUE.test(value)) {
          // kept as it is
        } else if (name === 'value') {
          el.setAttribute(name, '');
        } else {
          el.setAttribute(name, value.split(/\s+/).filter(Boolean).map(idFor).join(' '));
        }
      }
    }

    // 5. Text.
    const walker = doc.createTreeWalker(copy, 4 /* NodeFilter.SHOW_TEXT */);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    for (const node of texts) node.nodeValue = clean(node.nodeValue);
    const comments = doc.createTreeWalker(copy, 128 /* NodeFilter.SHOW_COMMENT */);
    const dead = [];
    while (comments.nextNode()) dead.push(comments.currentNode);
    for (const node of dead) node.remove();

    // 6. A plain head; the title of a Meet tab is the meeting's name.
    const head = copy.querySelector('head');
    if (head) {
      const charset = doc.createElement('meta');
      charset.setAttribute('charset', 'utf-8');
      const title = doc.createElement('title');
      title.textContent = 'Meet';
      head.replaceChildren(charset, title);
    }

    // What is left for a person to read: capitalised phrases that might be names.
    const review = new Set();
    const shown = `${copy.textContent} ${[...copy.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label')).join(' ')}`;
    for (const match of shown.matchAll(/\b[A-Z][\p{L}'’-]+(?:\s+[A-Z][\p{L}'’-]+){1,3}\b/gu)) {
      if (!PLACEHOLDER.test(match[0])) review.add(match[0]);
    }

    const header = {
      state,
      provenance: 'recorded',
      captured: new Date().toISOString().slice(0, 10),
      tool: TOOL_VERSION,
    };
    // A line break inside each tag (before `>`), so the file has short lines and no text node changes.
    const html = `<!-- cardea-meet-fixture ${JSON.stringify(header)} -->\n<!doctype html>\n${copy.outerHTML.replace(/></g, '\n><')}\n`;
    return { html, counts, review: [...review].sort() };
  }

  function capture(state, options = {}) {
    if (!/^[a-z][a-z0-9-]{1,60}$/.test(String(state)))
      throw new Error('cardeaCapture: give the fixture id, e.g. "join-now"');
    const result = scrub(document, state, options);
    if (options.download !== false) {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([result.html], { type: 'text/html' }));
      link.download = `${state}.html`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    }
    console.log(`cardeaCapture ${state}: ${result.html.length} bytes`, result.counts);
    console.log('Read these before committing; add any real name to `names` and capture again:', result.review);
    return result;
  }

  window.cardeaCapture = capture;
  window.cardeaScrub = scrub;
})();

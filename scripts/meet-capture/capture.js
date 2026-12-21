// PANT-2802. Run only in the receptionist's hidden Chrome seat.
// The browser and the offline gate share a closed vocabulary. Unknown page
// content is discarded in memory. Unknown content in a file fails the gate.
(() => {
  const TOOL_VERSION = 2;
  const phrases = new Set([
    '2',
    '2 guests waiting',
    '3',
    'Admit',
    'Admit Example Guest',
    'Admit Example Visitor',
    'Admit all',
    'Allow microphone and camera',
    'Ask to join',
    'CC',
    'Call controls',
    'Call options',
    'Camera not found',
    'Captions',
    'Captions and translation',
    'Chat with everyone',
    'Continue without mic and camera',
    'Continue without microphone and camera',
    'Do you want people to see and hear you in the meeting?',
    'Example Guest',
    'Example Person',
    'Hello, Example Host, is this the right call?',
    'Hello, this is the desk.',
    'Here is the agenda.',
    'In-call messages',
    'Join',
    'Join breakout room',
    'Join now',
    'Join now without camera',
    'Later',
    'Leave',
    'Leave call',
    'Meet',
    'Microphone problem',
    'Microphone problem. Show more info',
    'Microphone: Permission needed',
    'More options',
    'Other ways to join',
    'Participants',
    'People',
    'Ready to join?',
    'Return to home screen',
    'Send a message',
    'Settings',
    'Shall we look at the plan?',
    'Show more info about microphone permission',
    'Someone in the call denied your request to join',
    'Thanks, got it.',
    'The host ended the call for everyone',
    'The meeting has ended',
    'Turn off camera',
    'Turn off captions',
    'Turn off microphone',
    'Turn on captions',
    'Turn on microphone',
    'View all',
    'Yes, I have ten minutes.',
    'You',
    "You can't join this call",
    "You've been invited to join a breakout room",
    "You've been removed from the meeting",
  ]);
  const tags = new Set(
    'html head meta title body main aside h1 h2 div span button textarea input section ul li p label'.split(' '),
  );
  const classes = new Set(['NWpY1d', 'nMcdL', 'uGOf1d', 'ygicle']);
  const roles = new Set(
    'alert button dialog list listitem menu menuitem region status toolbar textbox switch'.split(' '),
  );
  const label = (value) =>
    phrases.has(value) ||
    PLACEHOLDER.test(value) ||
    /^(?:Admit |Deny entry to )Example (?:Desk|Person|Guest|Visitor|Host)$/.test(value) ||
    /^\d{1,3}(?: guests? waiting)?$/.test(value);

  function allowed(name, value) {
    switch (name) {
      case 'lang':
        return value === 'en';
      case 'charset':
        return value === 'utf-8';
      case 'role':
        return roles.has(value);
      case 'aria-label':
        return label(value);
      case 'class':
        return value.split(' ').every((token) => classes.has(token));
      case 'style':
        return ['display:none', 'visibility:hidden'].includes(value);
      case 'disabled':
      case 'hidden':
      case 'data-caption-id':
      case 'data-caption-text':
        return value === '';
      case 'aria-disabled':
      case 'aria-hidden':
      case 'aria-pressed':
        return /^(true|false)$/.test(value);
      default:
        return NAME_ATTRS.has(name) && (!value || PLACEHOLDER.test(value));
    }
  }

  // Accept only the small HTML dialect emitted below. No entities, comments,
  // arbitrary attributes or free text, even in hidden elements.
  function reduced(body) {
    const tokens = /<!doctype html>|<\/?([a-z0-9]+)((?:\s+[a-z-]+(?:="[^"<>]*")?)*)\s*>|[^<]+/gy;
    let end = 0;
    for (const [token, tag, attrs] of body.matchAll(tokens)) {
      end += token.length;
      if (token === '<!doctype html>') continue;
      if (!tag) {
        if (token.trim() && !label(token.trim())) return false;
        continue;
      }
      if (!tags.has(tag)) return false;
      for (const [, key, value] of attrs.matchAll(/\s+([a-z-]+)(?:="([^"]*)")?/g))
        if (!allowed(key, value ?? '')) return false;
    }
    return end === body.length;
  }
  const CODE = /\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b/g;
  const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
  const LINK = /\b(?:[a-z][a-z0-9+.-]*:)?\/\/[^\s'"<>)]+/gi;
  const PHONE = /\+?\d[\d\s().#-]{6,}\d#?/g;
  const DROP =
    'script,style,link,noscript,iframe,object,embed,video,audio,canvas,source,track,template,base,meta,picture>source';
  const NAME_ATTRS = new Set(['data-self-name', 'data-speaker-name', 'data-participant-name', 'data-sender-name']);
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
    const counts = { names: 0, emails: 0, links: 0, phones: 0, codes: 0, removed: 0 };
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
        return '';
      });
      out = out.replace(LINK, () => {
        counts.links += 1;
        return '';
      });
      out = out.replace(CODE, () => {
        counts.codes += 1;
        return '';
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

    // Unwrap unknown containers without preserving arbitrary Google attributes.
    for (const el of [copy, ...copy.querySelectorAll('*')]) {
      if (!tags.has(el.localName)) {
        el.replaceWith(...el.childNodes);
        continue;
      }
      for (const { name, value } of [...el.attributes]) {
        let next = value;
        if (name === 'class')
          next = value
            .split(/\s+/)
            .filter((c) => classes.has(c))
            .join(' ');
        if (name === 'aria-label' || NAME_ATTRS.has(name)) next = clean(value).trim();
        if (name === 'data-caption-id' || name === 'data-caption-text') next = '';
        if (allowed(name, next)) el.setAttribute(name, next);
        else el.removeAttribute(name);
      }
    }
    const walker = doc.createTreeWalker(copy, 4);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    for (const node of texts) {
      const text = clean(node.nodeValue).trim();
      node.nodeValue = label(text) ? text : '';
    }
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

    const header = {
      state,
      provenance: 'recorded',
      captured: new Date().toISOString().slice(0, 10),
      tool: TOOL_VERSION,
    };
    // A line break inside each tag (before `>`), so the file has short lines and no text node changes.
    const html = `<!-- cardea-meet-fixture ${JSON.stringify(header)} -->\n<!doctype html>\n${copy.outerHTML.replace(/></g, '\n><')}\n`;
    if (!reduced(html.slice(html.indexOf('\n') + 1))) throw new Error('Capture outside reduced format');
    return { html, counts };
  }

  const states = [
    'join-now',
    'join-now-without-camera',
    'ask-to-join',
    'request-denied',
    'continue-without-mic-and-camera',
    'mic-permission-needed',
    'microphone-problem',
    'captions-two-speakers',
    'captions-menu',
    'participants-before',
    'participant-joined',
    'participant-swapped',
    'guests-waiting',
    'chat-panel',
    'breakout-prompt',
    'removed',
    'call-ended',
  ];
  function capture(state, options = {}) {
    if (!states.includes(state)) throw new Error('cardeaCapture: give the fixture id, e.g. "join-now"');
    const result = scrub(document, state, options);
    if (options.download !== false) {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([result.html], { type: 'text/html' }));
      link.download = `${state}.html`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    }
    console.log(`cardeaCapture ${state}: ${result.html.length} bytes`, result.counts);
    return result;
  }

  if (typeof window === 'undefined') module.exports = { reduced, states };
  else window.cardeaCapture = capture;
})();

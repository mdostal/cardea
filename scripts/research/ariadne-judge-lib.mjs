// The parts of the Ariadne judge (PANT-2703) that need no install: the crawl configuration Cardea gives Ariadne
// and the tables made from its digests. `ariadne-judge.e2e.ts` uses them; the unit test reads the config.

/**
 * Operations that only read. The crawler may send these; every other request that changes something is aborted
 * by Ariadne before it leaves the browser, so a button that writes is mapped but never carried out.
 */
export const READ_OPERATIONS = [
  'approvals.list',
  'booking.list',
  'calls.events',
  'calls.list',
  'calls.live.list',
  'calls.reviews',
  'calls.show',
  'character.gallery',
  'contacts.card.show',
  'contacts.levels.list',
  'meetings.list',
  'meetings.show',
  'messages.list',
  'messages.show',
  'receptionist.list',
  'replies.list',
  'replies.show',
  'settings.install.show',
  'settings.show',
  'ui.sessions.list',
  'wizard.next',
];

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * The five main flows (D76). Each ends at the screen where the operator does the task; the last control is
 * mapped and never pressed (`finalAction`), as everything that writes is.
 */
export const FLOWS = [
  {
    name: 'finish the wizard',
    description: 'From the live panel to the review step of the setup wizard for a new receptionist, then creating it.',
    goal: { route: '^/ui/settings/setup$', heading: '^review$' },
    finalAction: 'create the receptionist',
  },
  {
    name: 'approve a pending change',
    description: 'From the live panel to the waiting change and its Approve button (D110: a signed-in person decides).',
    goal: { route: '^/ui/(home|approvals)$' },
    finalAction: 'button "approve',
  },
  {
    name: 'take over a live call',
    description: 'From the live panel to the confirmation of taking over the call in progress, then taking it.',
    goal: { route: '^/ui/live$', dialog: 'take' },
    finalAction: '"take over"',
  },
  {
    name: 'read a message',
    description: 'From the live panel to the unread message, then marking it read.',
    goal: { route: '^/ui/messages$' },
    finalAction: 'mark read',
  },
  {
    name: 'book a meeting',
    description: 'From the live panel to the new meeting form on the Calendar screen, then creating the meeting.',
    steps: ['link "calendar', 'button "new meeting'],
    finalAction: 'create meeting',
  },
];

/**
 * Where each flow starts (PANT-2739): its first press from the live panel, made as a person at that size would make
 * it. A screen is opened from the main navigation; on a phone, a screen that is not in the bottom bar is opened
 * through More, which is then the first press. Ariadne counts every control in the page as visible, even one scrolled
 * out of the bar (its gap 9), so the judge measures these presses itself.
 */
export const STARTS = [
  { flow: 'finish the wizard', screen: 'Settings' },
  { flow: 'approve a pending change', screen: 'Approvals' },
  { flow: 'take over a live call', control: 'Take over' },
  { flow: 'read a message', screen: 'Messages' },
  { flow: 'book a meeting', screen: 'Calendar' },
];

/**
 * Screens that are checked and pictured whether or not the crawl reaches them: every screen of the menu comes from
 * the app's own routes, and these are the pages inside them that are easy to miss.
 */
export const EXTRA_SCREENS = [
  '/ui/start',
  '/ui/start/company',
  '/ui/start/receptionist',
  '/ui/start/talk',
  '/ui/start/connect',
  '/ui/start/interview',
  '/ui/start/chat',
  '/ui/settings/setup',
  '/ui/settings/phone',
  '/ui/settings/where',
  '/ui/settings/voices',
  '/ui/settings/rules',
  '/ui/settings/bookings',
  '/ui/settings/thinking',
  '/ui/settings/connections',
  '/ui/settings/share',
  '/ui/settings/all',
  '/ui/settings/reconfigure/booking',
  '/ui/settings/reconfigure/llm',
  '/ui/devices',
];

/** The smallest touch target, in px (WCAG 2.5.5, and the brand's `touch-target-min`). */
export const TOUCH = 44;

/** The flows each crawl measures: the live panel's own crawl has a call in progress, the main one does not. */
export const LIVE_FLOWS = FLOWS.filter((flow) => flow.name === 'take over a live call');
export const MAIN_FLOWS = FLOWS.filter((flow) => !LIVE_FLOWS.includes(flow));

/** What the crawler types: the wizard's two required answers and a new meeting. All invented. */
export const TYPING = [
  { match: '^slug$', value: 'front-desk' },
  { match: '^brand$', value: 'Front Desk' },
  // The identity labels since PANT-2741; the two above judge earlier builds.
  { match: '^name callers hear$', value: 'Front Desk' },
  { match: '^short name for commands$', value: 'front-desk' },
  { match: '^title$', value: 'Planning call' },
  { match: '^attendees', value: 'Sam Example <sam@example.com>' },
];

/** The crawler explores the screens of the five flows first (route weights, Ariadne D10). */
export const PRIORITIES = [
  '/ui/settings/setup=60',
  '/ui/live=30',
  '/ui/approvals=30',
  '/ui/messages=30',
  '/ui/calendar=30',
  '/ui/settings=10',
];

/** Ariadne's viewport presets, for the contrast pass. */
export const SIZES = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
};

/**
 * Controls Ariadne maps but never presses. Its own defaults first (a list in the config replaces them, so they are
 * repeated here), then Cardea's: the last press of two flows, which changes nothing a crawler can see (copying a
 * command, or a write the crawl blocks), and so is mapped to end the flow; and the edit button on each row of
 * Settings ("Change <setting>"), dozens of them, which would otherwise fill the screen's share of presses before
 * its links.
 */
export const ACTION_PATTERNS = [
  '\\bpost\\b',
  'subscribe',
  'upgrade',
  'start (free )?trial',
  'discard',
  'archive',
  'invite',
  '\\bsend\\b',
  'submit',
  'confirm',
  'schedule',
  'share',
  'boost',
  'report',
  'save',
  'create',
  'add to cart',
  '\\bbook\\b',
  'reserve',
  'apply',
  '\\bjoin\\b',
  '\\bfollow\\b',
  '\\blike\\b',
  '\\bvote\\b',
  'claim',
  'redeem',
  'copy the command',
  '^(button "?)?approve',
  'mark read',
  '^change ',
];

/** Operations the live crawl may send besides the reads: taking a call over and handing it back. */
export const LIVE_OPERATIONS = ['calls.live.take', 'calls.live.release'];

/**
 * The Ariadne crawl configuration for one test install: its origin, the signed-in browser state and the operations
 * that only read (the operations layer knows them all; the list above is what a build without it falls back to).
 */
export function crawlConfig({ origin, statePath, reads = READ_OPERATIONS }) {
  return {
    target: 'cardea-operator',
    startUrl: `${origin}/ui/`,
    role: { name: 'operator', storageState: statePath },
    budget: {
      maxStates: 110,
      // The wizard is one address with a step per screen; deep enough to reach its review.
      maxDepth: 16,
      timeLimitSec: 2400,
      perRouteCap: 18,
      maxActionsPerState: 50,
      maxSelectOptions: 2,
    },
    // A page settles once the network is idle and the screen holds still, or at this timeout (see the safety note).
    politeness: {
      actionDelayMs: 250,
      settleTimeoutMs: 3000,
      navigationTimeoutMs: 20000,
      maxLoadAvg: 64,
      loadWaitSec: 30,
    },
    safety: {
      allowedOrigins: [],
      // The event stream stays open, so a page with it never goes network-idle and Ariadne reads each page once
      // after its whole settle timeout, loaded or not. Nothing happens live in the main crawl, so it goes without.
      blockRequestPatterns: ['/api/v1/events/stream'],
      blockMutatingRequests: true,
      mutatingAllowPatterns: [`^${escaped(origin)}/api/v1/operations/(${reads.map(escaped).join('|')})$`],
      actionPatterns: ACTION_PATTERNS,
      // The wizard's Next is a form submit that only asks `wizard.next`; the request rule above still holds.
      blockFormSubmit: false,
      respectRobots: false,
      robotsOptOutReason: 'Our own operator UI on a local test install with invented data.',
    },
    signature: {
      // Timers, the transcript and the call banner change while a call goes on, and the navigation's counts arrive
      // a moment after the screen; none of them makes a new screen. The navigation is the same on every screen.
      ignoreSelectors: ['[role="timer"]', 'time', '[role="log"]', '.call-alert', 'nav'],
    },
    typing: TYPING,
    excludeRoutes: ['^/api/'],
    screenshots: { enabled: false },
    queue: { appVersionChange: 'warn' },
    outDir: 'runs',
    measure: { flows: MAIN_FLOWS },
    contrast: {
      themes: [
        { name: 'light', colorScheme: 'light' },
        { name: 'dark', colorScheme: 'dark' },
      ],
      maxStates: 120,
    },
  };
}

const cut = (text, n = 80) => (String(text ?? '').length > n ? `${String(text).slice(0, n - 1)}…` : String(text ?? ''));

/**
 * The crawl of the live panel while one call is in progress: short enough to finish inside the call (the phone
 * limits end a call after five minutes), and kept on the panel, since the main crawl maps every other screen.
 */
export function liveCrawlConfig({ origin, statePath, reads = READ_OPERATIONS }) {
  const main = crawlConfig({ origin, statePath, reads });
  return {
    ...main,
    target: 'cardea-operator-live',
    startUrl: `${origin}/ui/live`,
    budget: { ...main.budget, maxStates: 16, maxDepth: 3, timeLimitSec: 200 },
    excludeRoutes: ['^/api/', '^/ui/(?!live$)'],
    // The live panel needs the event stream: the settle then waits its whole timeout and reads the page once.
    // Take over asks the server first and shows its text in a sheet, so it is allowed here, on the invented call;
    // Put through, End and lines typed to the caller stay blocked, so the call lasts the crawl.
    safety: {
      ...main.safety,
      blockRequestPatterns: [],
      mutatingAllowPatterns: [
        `^${escaped(origin)}/api/v1/operations/(${[...reads, ...LIVE_OPERATIONS].map(escaped).join('|')})$`,
      ],
    },
    measure: { flows: LIVE_FLOWS },
  };
}

/** The map of one size, small enough to keep in the repository: screens and the actions between them. */
export function mapOf(run, origin) {
  const local = (url) => (typeof url === 'string' ? url.replace(origin, '') : null);
  // The actions found on (nearly) every screen, the navigation and the session buttons, are listed once, with the
  // number of screens they were found on, instead of once per screen.
  const key = (edge) => `${edge.label}\u0000${edge.to}`;
  const counts = new Map();
  for (const edge of run.graph.edges) counts.set(key(edge), (counts.get(key(edge)) ?? 0) + 1);
  const common = new Set([...counts].filter(([, n]) => n >= 0.8 * run.graph.states.length).map(([k]) => k));
  const listed = new Set();
  const everywhere = [];
  for (const edge of run.graph.edges) {
    if (!common.has(key(edge)) || listed.has(key(edge))) continue;
    listed.add(key(edge));
    everywhere.push({
      label: cut(edge.label),
      to: edge.to,
      screens: counts.get(key(edge)),
      ...(edge.risk ? { risk: edge.risk } : {}),
    });
  }
  return {
    phase: run.phase,
    viewport: run.size,
    states: run.graph.states.map((state) => ({
      id: state.id,
      route: state.route,
      entry: local(state.entryUrl),
      headings: (state.headings ?? []).slice(0, 4).map((h) => cut(h, 60)),
      dialogs: state.dialogs ?? [],
      depth: state.depth,
      controls: (state.controls ?? []).filter((c) => c.visibility !== 'hidden').length,
      explored: Boolean(state.explored),
    })),
    everywhere,
    edges: run.graph.edges
      .filter((edge) => !common.has(key(edge)))
      .map((edge) => ({
        from: edge.from,
        to: edge.to,
        label: cut(edge.label),
        activated: Boolean(edge.activated),
        ...(edge.risk ? { risk: edge.risk } : {}),
        ...(edge.note ? { note: cut(edge.note, 60) } : {}),
      })),
  };
}

/** The digest of one size without its config: per screen and per flow. */
export function measuresOf(run) {
  const m = run.measures;
  const actions = new Map();
  for (const edge of run.graph.edges) actions.set(edge.from, (actions.get(edge.from) ?? 0) + 1);
  return {
    phase: run.phase,
    viewport: run.size,
    screens: m.screens
      .map((s) => ({
        state: s.stateId,
        route: s.route,
        dialogs: s.dialogs,
        score: Math.round(s.score * 10) / 10,
        controls: s.controls,
        controlsAboveFold: s.controlsAboveFold,
        words: s.words,
        fields: s.fields,
        requiredFields: s.requiredFields,
        depth: s.depth,
        heavy: s.heavy,
        heavyReasons: s.heavyReasons,
        deadEnd: s.deadEnd,
        // Every screen Ariadne reads holds the navigation, so none has no actions; one with none was found but
        // not reached again to explore (see the doc's notes on Ariadne).
        actions: actions.get(s.stateId) ?? 0,
      }))
      .sort((a, b) => b.score - a.score),
    flows: m.flows.map((f) => ({
      name: f.name,
      found: f.found,
      reason: f.reason,
      steps: f.steps,
      clicks: f.clicks,
      typingFields: f.typingFields,
      screens: f.screens,
      branches: f.branches,
      deadEnds: f.deadEnds,
      long: f.long,
      path: f.path.map((step) => `${step.label}${step.activated ? '' : ' (not pressed)'}`),
    })),
    deadEnds: m.deadEnds,
  };
}

const row = (cells) => `| ${cells.join(' | ')} |`;

const deadEnd = (s) =>
  `${s.route}${s.dialogs.length ? ` (${s.dialogs.join(', ')})` : ''}${s.actions === 0 ? ' (no action recorded: Ariadne did not reach it again)' : ''}`;

const px = (n) => Math.round(n);

/** The table of where each flow starts: its first press, its box, and whether it is on screen and big enough. */
function startsMarkdown(starts) {
  const lines = ['## Where each flow starts', ''];
  lines.push(
    'The first press of each flow from the live panel. On screen: the whole control is inside the window and a press at its centre lands on it.',
    '',
  );
  lines.push(row(['Flow', 'Size', 'First press', 'Box (x, y, width × height)', 'On screen', `${TOUCH} px`]));
  lines.push(row(Array(6).fill('---')));
  for (const flow of STARTS) {
    for (const s of starts.filter((x) => x.flow === flow.flow)) {
      const box = s.box ? `${px(s.box.x)}, ${px(s.box.y)}, ${px(s.box.width)} × ${px(s.box.height)}` : '-';
      lines.push(
        row([
          s.flow,
          s.size,
          s.press,
          box,
          s.onScreen ? 'yes' : `**no**${s.reason ? `: ${s.reason}` : ''}`,
          s.box ? (s.bigEnough ? 'yes' : '**no**') : '-',
        ]),
      );
    }
  }
  const off = starts.filter((s) => !s.onScreen);
  lines.push('', `Flows that start off the screen: ${off.length} of ${starts.length}.`, '');
  return lines;
}

/** The markdown summary: the flow table at each size, the heaviest screens, dead ends and contrast failures. */
export function summaryMarkdown(measures, contrast, walks = [], starts = []) {
  const lines = ['# Ariadne judge: summary', ''];
  if (starts.length) lines.push(...startsMarkdown(starts));
  lines.push('## Flows', '');
  lines.push(row(['Flow', 'Size', 'Steps', 'Clicks', 'Typing', 'Screens', 'Branches', 'Dead ends', 'Found']));
  lines.push(row(Array(9).fill('---')));
  for (const flow of FLOWS) {
    for (const size of [...new Set(measures.map((m) => m.viewport))]) {
      const f = measures
        .filter((m) => m.viewport === size)
        .flatMap((m) => m.flows)
        .find((x) => x.name === flow.name);
      if (!f) continue;
      const walk = f.found ? undefined : walks.find((w) => w.name === flow.name && w.size === size && w.found);
      if (walk) {
        lines.push(
          row([
            flow.name,
            size,
            walk.steps,
            walk.clicks,
            walk.typingFields,
            walk.screens,
            '-',
            '-',
            `walked by script (Ariadne: ${f.reason})`,
          ]),
        );
        continue;
      }
      lines.push(
        row([
          flow.name,
          size,
          f.found ? f.steps : '-',
          f.found ? f.clicks : '-',
          f.found ? f.typingFields : '-',
          f.found ? f.screens : '-',
          f.found ? f.branches : '-',
          f.found ? f.deadEnds : '-',
          f.found ? 'yes' : `no: ${f.reason}`,
        ]),
      );
    }
  }
  lines.push('', '## Paths', '');
  for (const m of measures) {
    for (const f of m.flows.filter((x) => x.found)) lines.push(`- ${m.viewport}, ${f.name}: ${f.path.join(' → ')}`);
  }
  for (const w of walks) {
    lines.push(
      `- ${w.size}, ${w.name} (walked by script${w.found ? '' : `, not finished: ${w.reason}`}): ${w.path.join(' → ')}`,
    );
    if (w.wizardSteps.length) lines.push(`  - wizard steps passed: ${w.wizardSteps.join(', ')}`);
  }
  lines.push('', '## Heaviest screens', '');
  lines.push(row(['Size', 'Route', 'Dialog', 'Score', 'Controls', 'Words', 'Fields', 'Heavy']));
  lines.push(row(Array(8).fill('---')));
  for (const m of measures.filter((x) => x.phase === 'main')) {
    for (const s of m.screens.slice(0, 6)) {
      lines.push(
        row([
          m.viewport,
          s.route,
          s.dialogs.join(', ') || '-',
          s.score,
          s.controls,
          s.words,
          s.fields,
          s.heavy ? s.heavyReasons.join(', ') : 'no',
        ]),
      );
    }
  }
  lines.push('', '## Dead ends', '');
  for (const m of measures) {
    const dead = m.screens.filter((s) => s.deadEnd);
    lines.push(
      `- ${m.phase === 'live' ? 'live panel, ' : ''}${m.viewport}: ${dead.length ? dead.map(deadEnd).join('; ') : 'none'}`,
    );
  }
  lines.push('', '## Contrast (axe color-contrast, WCAG 2 AA)', '');
  const failing = contrast.filter((c) => c.failures !== 0);
  lines.push(
    `Screens checked: ${contrast.length} (sizes × themes × screens). Failing or not reached: ${failing.length}.`,
    '',
  );
  if (failing.length) {
    lines.push(row(['Size', 'Theme', 'Screen', 'Failures', 'First elements']));
    lines.push(row(Array(5).fill('---')));
    for (const c of failing) {
      const where = c.phase === 'live' ? `${c.screen}, a call in progress` : c.screen;
      const first = c.nodes
        .slice(0, 3)
        .map(
          (n) =>
            `\`${cut(n.target, 50)}\` ${n.data?.contrastRatio ?? ''}${n.data?.fgColor ? ` ${n.data.fgColor} on ${n.data.bgColor}` : ''}`,
        )
        .join('; ');
      lines.push(
        row([c.size, c.theme, where, c.failures < 0 ? `not reached: ${cut(c.error, 60)}` : c.failures, first || '-']),
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Every file the judge writes, by name. Addresses lose the test install's origin; nothing else is kept. */
export function summarize(runs, contrast, { origin, walks = [], starts = [] }) {
  const files = {};
  const measures = runs.map(measuresOf);
  const name = (thing, run) => `${thing}-${run.phase === 'live' ? 'live-' : ''}${run.viewport ?? run.size}.json`;
  for (const run of runs) files[name('map', run)] = `${JSON.stringify(mapOf(run, origin))}\n`;
  for (const m of measures) files[name('measures', m)] = `${JSON.stringify(m, null, 1)}\n`;
  files['contrast.json'] = `${JSON.stringify(contrast, null, 1)}\n`;
  files['walks.json'] = `${JSON.stringify(walks, null, 1)}\n`;
  if (starts.length) files['starts.json'] = `${JSON.stringify(starts, null, 1)}\n`;
  files['summary.md'] = summaryMarkdown(measures, contrast, walks, starts);
  return files;
}

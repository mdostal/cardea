// S12.13 and S12.14 (s12-phone-path-e2e): the phone path end to end, as a phone at its operator's private
// address meets it. `cardea init` from an answers file sets the operator address to an https proxy in front of
// the operator listener, with a certificate from a CA made for this run; Chromium at phone size trusts it only
// through that CA's SPKI hash. `cardea ui pair` runs at a real terminal and its code signs the phone in; the
// app subscribes to push; a pending approval is pushed as `{kind, id}`, delivered to the service worker and
// its notification opens that approval. A caller who asks for the operator has a handover push nobody opens,
// and after `handover.wait_seconds` hears the message line, and the handover ends `message_taken`.
//
// What a headless browser cannot do is stood in for, and only that: the browser's push subscription is the fake
// push service's (headless Chromium has no push service, and the run has no network), and the notification is
// clicked from inside the service worker, where `focus()` is given the window, as a person's click would.
import { join } from 'node:path';
import { type BrowserContext, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { waitFor } from '../../receptionist/test/support/fake-carrier-net.js';
import { SLUG } from '../../receptionist/test/support/fake-providers.js';
import { createFakePushService } from '../../receptionist/test/support/fake-push.js';
import { freePort } from '../../receptionist/test/support/free-port.js';
import { type LivePhone, livePhone, until } from '../../receptionist/test/support/live-phone.js';
import { testHomeRoot } from '../../receptionist/test/support/test-home.js';
import { atTerminal, httpsProxy, makeRunCa, PHONE_HOST, type RunCa, trustInProcess } from './phone-path-support.js';

const CLI = join(import.meta.dirname, '../../receptionist/dist/cli/main.js');
const CODE = /\b([A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4})\b/;
/** A phone's screen, as the other browser tests size it. */
const PHONE = { width: 390, height: 844 };
const WAIT_SECONDS = 5;

const pushService = createFakePushService();
let phone: LivePhone;
let ca: RunCa;
let context: BrowserContext;
let page: Page;
let origin: URL;
let operatorPort: number;
const undo: (() => Promise<void> | void)[] = [];

beforeAll(async () => {
  operatorPort = await freePort();
  const proxyPort = await freePort();
  origin = new URL(`https://${PHONE_HOST}:${proxyPort}`);
  // The operator's reverse proxy and its certificate are there before the wizard checks the address.
  ca = makeRunCa(join(testHomeRoot(), 'run-ca'));
  undo.push(trustInProcess(ca));
  const proxy = await httpsProxy(ca, proxyPort, operatorPort);
  undo.push(() => proxy.close());
  phone = await livePhone({
    operatorPort,
    env: { CARDEA_PORT: String(operatorPort) },
    localNames: [PHONE_HOST],
    pushFetch: pushService.fetch,
    answers: { 'operator_address.provider': 'own_url', 'operator_address.url': origin.origin, 'where.skip': false },
    async afterInit(h, printed) {
      if (printed.includes('was not set up')) throw new Error(`init did not set the operator address: ${printed}`);
      // An address set from a file waits for a person at the terminal (D41): they approve it here.
      const pending = /cardea approve (\S+?)\.?$/m.exec(printed)?.[1];
      if (pending === undefined) return;
      const approved = await h.run(['approve', pending], {
        isTerminal: true,
        ask: async (question) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? '',
      });
      if (approved.err !== '' || approved.exitCode !== 0) throw new Error(approved.err || approved.out);
    },
  });
  undo.push(() => phone.close());
  // A profile of its own, as a phone's browser has: an incognito window cannot install an app.
  context = await chromium.launchPersistentContext(join(testHomeRoot(), 'phone-profile'), {
    args: [
      '--disable-gpu',
      `--host-resolver-rules=MAP ${PHONE_HOST} 127.0.0.1`,
      `--ignore-certificate-errors-spki-list=${ca.spki}`,
    ],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
    viewport: PHONE,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
  });
  undo.push(() => context.close());
});

afterAll(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

it('S12.13: the operator address from the wizard is a secure, installable app for a phone that trusts the run CA', async () => {
  const stored = (await phone.api('operator_address.get', {})).body.data as { provider: string; url: string };
  expect(stored.provider).toBe('own_url');
  expect(new URL(stored.url).origin).toBe(origin.origin);

  // Without the CA's SPKI hash the same browser build refuses the address: the trust is that flag alone.
  const untrusting = await chromium.launch({
    args: ['--disable-gpu', `--host-resolver-rules=MAP ${PHONE_HOST} 127.0.0.1`],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  try {
    await expect((await untrusting.newPage()).goto(new URL('/ui/', origin).href)).rejects.toThrow(/ERR_CERT/);
  } finally {
    await untrusting.close();
  }

  const subscription = pushService.subscribe();
  await context.grantPermissions(['notifications'], { origin: origin.origin });
  await context.addInitScript((made) => {
    // chromium-headless-shell always answers "denied" here, even with the permission granted above; full Chrome
    // answers "granted".
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    // The fake push service's subscription in place of the browser's own push service; the key it was asked
    // to subscribe with is kept for the test.
    let current: PushSubscription | null = null;
    PushManager.prototype.subscribe = async function subscribe(options?: PushSubscriptionOptionsInit) {
      const key = new Uint8Array(options?.applicationServerKey as ArrayBuffer);
      (window as unknown as { cardeaPushKey: string }).cardeaPushKey = btoa(String.fromCharCode(...key))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
      current = {
        endpoint: made.endpoint,
        toJSON: () => ({ endpoint: made.endpoint, expirationTime: null, keys: made.keys }),
        unsubscribe: async () => {
          current = null;
          return true;
        },
      } as unknown as PushSubscription;
      return current;
    };
    PushManager.prototype.getSubscription = async () => current;
  }, subscription);
  page = await context.newPage();
  await page.goto(new URL('/ui/', origin).href);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  const session = await context.newCDPSession(page);
  expect((await session.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);
  await session.detach();
});

it('S12.14: a code from a real terminal signs the phone in, a push opens its approval, and an unopened handover takes a message', async () => {
  // `cardea ui pair` at a real terminal: the code is read from what it showed, with the phone's address.
  const shown = await atTerminal([process.execPath, CLI, 'ui', 'pair'], {
    PATH: process.env.PATH,
    CARDEA_HOME: phone.h.home,
    CARDEA_PORT: String(operatorPort),
  });
  expect(shown).toContain(`On a phone, open ${origin.origin}/ui/`);
  const code = CODE.exec(shown)?.[1];
  if (code === undefined) throw new Error(`no pairing code at the terminal: ${shown}`);
  await page.getByLabel('Pairing code').fill(code);
  await page.getByRole('button', { name: 'Sign in' }).tap();
  await page.locator('.shell-top .shell-who').waitFor();

  // The app subscribes to push with the install's key.
  await page.goto(new URL('/ui/devices', origin).href);
  await page.getByRole('heading', { level: 1, name: 'Devices' }).waitFor();
  await page.getByRole('button', { name: 'Turn push on' }).tap();
  await page.getByText('Notifications on').waitFor();
  const key = (await phone.api('ui.push.key', {})).body.data.public_key as string;
  expect(await page.evaluate(() => (window as unknown as { cardeaPushKey?: string }).cardeaPushKey)).toBe(key);

  // A change asked over the API waits for approval: what reaches the push service is `{kind, id}` only.
  const asked = await phone.api('settings.install.set', {
    key: 'public_base_url',
    value: 'https://reception.example.test',
  });
  expect(asked.status).toBe(202);
  const approvalId = asked.body.data.pending_approval.id as string;
  await until(async () => pushService.sent.length > 0);
  const [approvalPush] = pushService.sent;
  if (approvalPush === undefined) throw new Error('no push');
  expect(approvalPush.status).toBe(201);
  const body = pushService.decrypt(approvalPush) as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(['id', 'kind']);
  expect(body).toEqual({ kind: 'approval', id: approvalId });

  // Chromium delivers that body to the service worker as its push service would.
  const session = await context.newCDPSession(page);
  const registrations: { registrationId: string; scopeURL: string }[] = [];
  session.on('ServiceWorker.workerRegistrationUpdated', (event) => registrations.push(...event.registrations));
  await session.send('ServiceWorker.enable');
  await until(async () => registrations.some((r) => r.scopeURL === new URL('/ui/', origin).href));
  const registration = registrations.find((r) => r.scopeURL === new URL('/ui/', origin).href);
  const worker = context.serviceWorkers().find((w) => w.url().startsWith(new URL('/ui/', origin).href));
  if (worker === undefined) throw new Error('no service worker');
  // Headless Chromium has nowhere to show a notification (`getNotifications()` stays empty), so the worker
  // records what its push handler asked to show, and still shows it.
  await worker.evaluate(() => {
    const scope = self as unknown as { cardeaShown: unknown[] };
    scope.cardeaShown = [];
    const show = ServiceWorkerRegistration.prototype.showNotification;
    ServiceWorkerRegistration.prototype.showNotification = function record(title, options) {
      scope.cardeaShown.push({ title, options });
      return show.call(this, title, options);
    };
  });
  await session.send('ServiceWorker.deliverPushMessage', {
    origin: origin.origin,
    registrationId: registration?.registrationId ?? '',
    data: JSON.stringify(body),
  });
  const notified = () =>
    worker.evaluate(
      () => (self as unknown as { cardeaShown: { title: string; options: NotificationOptions }[] }).cardeaShown,
    );
  await until(async () => (await notified()).length === 1);
  const [notification] = await notified();
  const approvalUrl = new URL(`/ui/approvals/${encodeURIComponent(approvalId)}`, origin).href;
  expect(notification?.title).toBe('Approval waiting');
  expect(notification?.options).toMatchObject({ tag: `approval:${approvalId}`, data: { url: approvalUrl } });
  // The notification is clicked in the worker; a person's click lets it bring the window forward.
  await worker.evaluate(async (options) => {
    // The test's types know no worker globals; `WindowClient` is one in the service worker.
    const client = (self as unknown as { WindowClient: { prototype: { focus(): Promise<unknown> } } }).WindowClient;
    client.prototype.focus = function focus() {
      return Promise.resolve(this);
    };
    const click = new Event('notificationclick') as Event & { waitUntil(p: Promise<unknown>): void };
    Object.defineProperty(click, 'notification', { value: { tag: options.tag, data: options.data, close() {} } });
    const done: Promise<unknown>[] = [];
    click.waitUntil = (p) => done.push(p);
    self.dispatchEvent(click);
    await Promise.all(done);
  }, notification?.options ?? {});
  await page.waitForURL(approvalUrl);
  await page.locator(`[data-approval-id="${approvalId}"][aria-current="true"]`).waitFor();
  await session.detach();

  // The operator chose to be asked in the app (PANT-3653); without that the phone rings.
  const ring = await phone.h.run(['settings', 'set', SLUG, 'handover.ring', 'app']);
  expect(ring.exitCode, ring.err).toBe(0);
  // A caller asks for the operator. The handover push goes out and nobody opens it.
  const wait = await phone.h.run(['settings', 'set', SLUG, 'handover.wait_seconds', String(WAIT_SECONDS)]);
  expect(wait.exitCode, wait.err).toBe(0);
  phone.h.script([
    {
      say: 'I will put you through.',
      facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'a book design project' },
      action: { type: 'forward', targetId: 'operator' },
    },
    { say: 'I will pass that on.', action: { type: 'take_message', message: { note: 'Please call back.' } } },
  ]);
  const before = pushService.sent.length;
  const call = await phone.carrier.call();
  const relay = await call.connect();
  await waitFor(() => relay.isOpen());
  const asking = Date.now();
  relay.say('I am Riley Sample from Example Publishing, it is about a book design project. Please put me through.');
  await waitFor(() => relay.spoken().some((line) => line.startsWith('Please hold on while I fetch ')));
  const sessionId = (await phone.live())[0]?.session_id ?? '';
  await until(async () => pushService.sent.length > before);
  const handoverPush = pushService.sent[before];
  if (handoverPush === undefined) throw new Error('no handover push');
  expect(pushService.decrypt(handoverPush)).toEqual({ kind: 'handover', id: sessionId });
  expect(handoverPush.headers.urgency).toBe('high');

  // After the wait the caller hears the message line, and the handover ends with a message taken.
  const messageLine = /could not take your call just now\. I can take a message instead\./;
  await waitFor(() => relay.spoken().some((line) => messageLine.test(line)), (WAIT_SECONDS + 15) * 1000);
  expect(Date.now() - asking).toBeGreaterThanOrEqual(WAIT_SECONDS * 1000);
  relay.say('Please call back.');
  await until(async () => {
    const states = (await phone.events(sessionId)).events.filter((e) => e.type === 'handover.state');
    return states.at(-1)?.data.state === 'message_taken';
  }, 30_000);
  const states = (await phone.events(sessionId)).events
    .filter((e) => e.type === 'handover.state')
    .map((e) => e.data.state);
  expect(states).toEqual(['waiting', 'message_taken']);
  await call.hangUp();
});

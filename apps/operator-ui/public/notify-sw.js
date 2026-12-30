// Imported by the generated service worker (vite.config.ts, `workbox.importScripts`). Where a page
// cannot construct a notification itself (Chrome on Android), the page asks the service worker to
// show it; a click brings Cardea to the front on the screen the notification is about. Nothing here caches or fetches.
//
// Web push (s12-push): a push body is `{kind, id}` and nothing else, so what is shown is a fixed line
// per kind, never text from a caller. A click opens the screen for the kind with the item selected;
// the screen reads the rest from the install with this browser's own session.
const PUSH_KINDS = {
  approval: { title: 'Approval waiting', body: 'A change waits for approval at the terminal.', screen: 'approvals' },
  handover: { title: 'A caller asks for you', body: 'Take over the live call now.', screen: 'live' },
  // Bookings open in Calls until a bookings screen exists.
  booking: { title: 'New booking', body: 'A caller booked a slot.', screen: 'calls' },
  message: { title: 'Message taken', body: 'The receptionist took a message.', screen: 'messages' },
  notes: { title: 'Call notes ready', body: 'The notes and action items of a call are ready.', screen: 'calls' },
  // The live view shows the ask with its answers; the id is the meeting's.
  cover: { title: 'People are waiting', body: 'A meeting you are late for asks before it starts.', screen: 'live' },
  // A booking held for the operator's yes; the Inbox shows it first with Approve and Turn it down (PANT-3416).
  request: { title: 'A booking waits for your yes', body: 'Approve it or turn it down.', screen: 'inbox' },
  // A private note of the internal assistant (s18-private-notes): never the note, the id is the meeting's.
  companion: { title: 'New note', body: 'The internal assistant wrote you a note.', screen: 'live' },
  // A caller who got nobody (PANT-3654): the id is the call's, and Calls shows it as missed.
  missed: { title: 'Missed call', body: 'A caller got nobody. See Calls.', screen: 'calls' },
};
// The ids the install hands out (`EVENT_ID_PATTERN`, approval ids in base64url).
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:/-]{0,127}$/;

/** The page a push opens, under the app's own scope; null for a body that is not `{kind, id}`. */
function pushTarget(data) {
  const kind =
    data && typeof data.kind === 'string' && Object.hasOwn(PUSH_KINDS, data.kind) ? PUSH_KINDS[data.kind] : undefined;
  if (!kind || typeof data.id !== 'string' || !ID.test(data.id)) return null;
  return { kind, url: new URL(`${kind.screen}/${encodeURIComponent(data.id)}`, self.registration.scope).href };
}

self.addEventListener('push', (event) => {
  let data;
  try {
    data = event.data ? event.data.json() : undefined;
  } catch {
    data = undefined;
  }
  const target = pushTarget(data);
  if (!target) return;
  event.waitUntil(
    self.registration.showNotification(target.kind.title, {
      body: target.kind.body,
      tag: `${data.kind}:${data.id}`,
      icon: new URL('icon-192.png', self.registration.scope).href,
      badge: new URL('badge-96.png', self.registration.scope).href,
      requireInteraction: data.kind === 'handover',
      data: { url: target.url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows[0];
      if (typeof url === 'string') {
        if (!open) return self.clients.openWindow(url);
        return open.focus().then((focused) => (focused ?? open).navigate(url));
      }
      // Which receptionist, and which of its conversations: ids the page put there itself.
      const { open: what, receptionist, session } = event.notification.data ?? {};
      if (!open) {
        const one = typeof receptionist === 'string' && typeof session === 'string';
        const path = one ? `live/${encodeURIComponent(session)}?of=${encodeURIComponent(receptionist)}` : '';
        return self.clients.openWindow(new URL(path, self.registration.scope).href);
      }
      open.postMessage({
        type: what === 'meetings' ? 'cardea:open-meetings' : 'cardea:open-live',
        receptionist,
        session,
      });
      return open.focus();
    }),
  );
});

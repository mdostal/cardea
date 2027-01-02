// What a browser signed in with a pairing code may call (PANT-2312). It is a list, not a scope check:
// an operation that is not named here is refused, so a new operation never reaches a browser by
// accident. It holds what the screens of the operator UI call and nothing more; adding a line needs a
// screen that calls it (apps/operator-ui/test/contract/browser-access.test.ts).
//
// The list only opens the door. Everything else still applies to each call: the operator listener
// alone serves it; the Host, Origin and JSON guards run first (control/guards.ts); the token's record
// is read again on every request; the operation's scopes must be in the session's `read`,
// `read_sensitive` and `write`; and only the paired receptionists are reached.
import { type Registry, Secret } from '@cardea/conversation';
import type { AnyOperation } from '../../operations/types.js';
import { secretFieldOf, secretFields } from '../../wizard/secret-fields.js';

/**
 * `run`: the operation runs, with its confirmation. `request`: a change that needs approval at the
 * terminal (D41); the browser can only ask for it, which stores a pending approval and changes
 * nothing. A session has no `admin` scope and no way to approve, so it can never carry one out.
 */
export type BrowserAccess = 'run' | 'request';

export const BROWSER_OPERATIONS: Readonly<Record<string, BrowserAccess>> = {
  // The shell: the receptionist switcher, the approvals badge and screen, and the devices page.
  'character.gallery': 'run',
  'character.place': 'request',
  // Hearing a voice on the character screen (PANT-2918): a sample spends the operator's own speech
  // credits on one capped line and changes no setting.
  'character.voices': 'run',
  'character.sample': 'run',
  // The Customize page (PANT-3532): the speech providers and the starter personas to choose from, and the library
  // characters as pictures. Reading only; keeping a choice is `assistants.set`, which asks.
  'voices.providers': 'run',
  // The Background sound part of Customize (PANT-4293). A preview uses the voice service only when the person
  // pressed the button that says so. A sound that was sent is heard by nobody until a receptionist is set to it.
  'room_sound.show': 'run',
  'room_sound.set': 'run',
  'room_sound.preview': 'run',
  'room_sound.upload': 'run',
  'room_sound.remove': 'run',
  'assistants.starters': 'run',
  'character.list': 'run',
  // The Characters screen (PANT-3379): each assistant with the character it wears, and the library with
  // where each character came from, its licence and likeness consent. Reading only; a session sees the
  // assistants of its own receptionists' roles.
  'character.show': 'run',
  'assistants.list': 'run',
  // "Wear this" and "Change" on the Characters screen (PANT-3380): giving an assistant a character only asks.
  // The approval lists every field it stores, so a name or voice sent with it is seen before it applies (D41).
  'assistants.set': 'request',
  // The Greetings part of Customize (PANT-3657): reading the list and asking the model for ideas change nothing.
  // Saving the list only asks, and one approval covers the whole of it.
  'assistants.greetings.show': 'run',
  'assistants.greetings.suggest': 'run',
  'assistants.greetings.set': 'request',
  // The Face control on the character screen (PANT-3429): picture, 2D or 3D for one assistant. How it is drawn
  // for the operator and in meetings, nothing callers hear, so it runs; a session reaches only its own roles'.
  'assistants.face': 'run',
  // The linked Flayr account on the Characters screen (s20-flayr-link). Linking is the person route
  // /api/v1/ui/flayr; unlinking deletes a key, so the browser only asks for it.
  'character.flayr.status': 'run',
  'character.flayr.unlink': 'request',
  // "Add from Flayr" (s20-flayr-pick-import): the linked account's characters and their stills, then importing
  // one into the library, a confirmed change (decision 6). A browser imports from Flayr only (`browserRefusal`).
  // A refresh only asks. A previewed library refresh can be approved in the browser (D110).
  'character.flayr.changes': 'run',
  'character.flayr.list': 'run',
  'character.flayr.still': 'run',
  'character.import': 'run',
  'character.refresh': 'request',
  'receptionist.list': 'run',
  // The operator's own name for a receptionist (PANT-3519): shown in the app, never heard by a caller.
  'receptionist.rename': 'run',
  // Whom it answers for, a company or a person (PANT-4260): callers hear it, so a signed-in person approves it.
  'receptionist.answers_for': 'request',
  'approvals.list': 'run',
  // PANT-3542: what ran out, on the Approvals page; asking again is the person route, never an operation.
  'approvals.ran_out': 'run',
  // The start page of an install with no receptionist (PANT-3394). `finish` creates what the browser wizard may
  // create; what needs a person at the terminal is only asked for.
  'setup.chat.start': 'run',
  'setup.chat.say': 'run',
  'setup.chat.show': 'run',
  'setup.chat.edit': 'run',
  'setup.chat.finish': 'run',
  // Set up by talking (PANT-3461): makes the setup helper, answering and recording off.
  'setup.talk.start': 'run',
  'ui.sessions.list': 'run',
  'ui.sessions.revoke': 'run',
  // Web push on the devices page (s12-push): the browser's own session only.
  'ui.push.key': 'run',
  'ui.push.subscribe': 'run',
  'ui.push.unsubscribe': 'run',
  // The live panel and its controls.
  'calls.live.list': 'run',
  'calls.live.say': 'run',
  'calls.live.take': 'run',
  'calls.live.release': 'run',
  'calls.live.forward': 'run',
  'calls.live.end': 'run',
  'calls.recording.stop': 'run',
  'calls.recording.start': 'run',
  // The Interviews screen (S16-10). Creating receptionists from the cards waits for the terminal.
  'intake.list': 'run',
  // What was noted so far, beside the setup talk (PANT-3461).
  'intake.show': 'run',
  // Typing over one note beside the talk (PANT-3611): it changes a draft and nothing else.
  'intake.note': 'run',
  'intake.review': 'run',
  'intake.apply': 'request',
  'intake.test_calls': 'run',
  // The Knowledge screen (PANT-3520): reading a site, a file or an interview into a private list, and a person's choice
  // for each fact, run. Sharing only asks: a signed-in person approves the words and what each receptionist changes.
  'knowledge.site.read': 'run',
  'knowledge.site.stop': 'run',
  'knowledge.facts.list': 'run',
  'knowledge.facts.text': 'run',
  'knowledge.facts.talk': 'run',
  'knowledge.facts.add': 'run',
  'knowledge.facts.edit': 'run',
  'knowledge.facts.choose': 'run',
  'knowledge.scan': 'run',
  'knowledge.publish': 'request',
  'knowledge.look.choose': 'run',
  'knowledge.facts.share': 'request',
  // "Stop sharing" on the same screen: confirmed, and it only narrows what callers hear.
  'knowledge.remove': 'run',
  // Calls and messages. `calls.events` is also the event stream, which checks the same session.
  // Conversations only offers mail when this receptionist has a mailbox.
  'channels.list': 'run',
  'calls.list': 'run',
  // Conversations of everyone (PANT-3817). They read the receptionists the session reaches and no other.
  'conversations.list': 'run',
  'conversations.people': 'run',
  'conversations.find': 'run',
  'conversations.search': 'run',
  // What each of them did, in counts (PANT-3892); the same reach.
  'insights.show': 'run',
  'calls.show': 'run',
  'calls.compare': 'run',
  'calls.notes': 'run',
  // PANT-3400: send a call's action items on to the dispatch webhook a person approved at the terminal.
  'calls.actions.send': 'run',
  // PANT-3658: list a call's action items and tick them; a tick is an ordinary write.
  'calls.items.tick': 'run',
  'calls.label': 'run',
  'calls.archive': 'run',
  'calls.review': 'run',
  'calls.reviews': 'run',
  'calls.review.export': 'run',
  'calls.judge': 'run',
  'calls.score': 'run',
  'calls.events': 'run',
  'messages.list': 'run',
  'messages.show': 'run',
  'messages.mark_read': 'run',
  // The Meetings screen and the meeting on the live panel. Approving lets one held meeting in; what
  // widens an invitation's reach for good is a protected setting, which waits for the terminal.
  'meetings.list': 'run',
  'meetings.show': 'run',
  'meetings.approve': 'run',
  'meetings.decline': 'run',
  'meetings.join': 'run',
  'meetings.tool': 'run',
  'meetings.admit': 'run',
  'meetings.here': 'run',
  'meetings.leave': 'run',
  'meetings.open': 'run',
  'meetings.sync': 'run',
  // "On your calendars" on the Meetings page (PANT-3758). Sending is confirmed as joining is; no longer counting a
  // calendar as busy waits for Approve (`approvalRequiredWhen`).
  'meetings.yours.calendars': 'run',
  'meetings.yours.choose': 'run',
  'meetings.yours.list': 'run',
  // "Take notes in my meetings" (PANT-4248): one more calendar, or a higher number a day, waits for Approve.
  'meetings.yours.notes': 'run',
  'meetings.yours.send': 'run',
  'meetings.yours.unsend': 'run',
  // A saved meeting chat, imported as data and read back as text (PANT-2758).
  'meetings.chat.import': 'run',
  'meetings.chat.list': 'run',
  // The follow-up packet, read as text on the meeting card (PANT-2767).
  'meetings.followup.show': 'run',
  // Local capture on the operator's own machine (PANT-2762, D97): the "Local capture" panel under a
  // meeting's Details. Starting still needs the confirmation and, for room audio, the notice given.
  'meetings.start': 'run',
  'meetings.capture.start': 'run',
  'meetings.capture.status': 'run',
  'meetings.capture.stop': 'run',
  // The notetaker fallback (PANT-2763): "My notetaker was removed" and the offer, in the same panel.
  'meetings.fallback.dismiss': 'run',
  'meetings.fallback.report': 'run',
  'meetings.fallback.status': 'run',
  // The ways into each service's meetings (PANT-4311): what is set up and what is missing. Reading only; a new order
  // is `settings.set`, which waits for Approve.
  'meetings.ways': 'run',
  // The meeting service's own transcript (PANT-4312): a read, and asking for it once more.
  'meetings.transcript.status': 'run',
  'meetings.transcript.fetch': 'run',
  // Having Google write one by itself (PANT-4313) changes a meeting there: it waits for Approve.
  'meetings.transcript.auto': 'request',
  // Google Meet's side panel (PANT-4315): what it needs, the project number, and withdrawing a browser's pass. The yes
  // to a panel's code is the person route /api/v1/ui/panel, never an operation.
  'meetings.panel.show': 'run',
  'meetings.panel.set': 'run',
  'meetings.panel.withdraw': 'run',
  // Cover for me on a meeting card (s19): a meeting's own notes or cover. Cover for the role is the
  // protected setting and stays at the terminal; a meeting cannot ask for cover its role does not allow.
  'meetings.cover': 'run',
  'meetings.cover.status': 'run',
  'meetings.stance': 'run',
  'meetings.stance.status': 'run',
  // Cover for me, ask first (s19-ask-first): the ask's buttons in the live view, and late or wait on the card.
  'meetings.cover.reply': 'run',
  'meetings.cover.say': 'run',
  // The internal assistant sitting in (s18-sit-in): the switch on a meeting card. Its other settings stay at the terminal.
  'meetings.companion': 'run',
  'meetings.companion.status': 'run',
  // Where your private notes go, on the Settings screen (PANT-3505): naming the Slack DM and typing its code only ask,
  // and a signed-in person approves each in the page, the code typed with Approve (D110). Clearing only narrows.
  'meetings.companion.slack.set': 'request',
  'meetings.companion.slack.verify': 'request',
  'meetings.companion.slack.status': 'run',
  // Where the full notes of meetings go, on the Settings screen (PANT-4251): choosing only asks; off runs.
  'meetings.notes_to.show': 'run',
  'meetings.notes_to.set': 'request',
  // The call screen (s24-screen-shell): one read of a meeting's overview and private notes.
  'screen.show': 'run',
  // Hiding or pinning one of Cardea's quick points there (s24-points); the text never changes.
  'screen.point.hide': 'run',
  'screen.point.pin': 'run',
  // The operator's own notes under Quick notes (s24-own-notes): add with Enter, edit, delete and pin.
  'screen.note.add': 'run',
  'screen.note.edit': 'run',
  'screen.note.delete': 'run',
  'screen.note.pin': 'run',
  // A lookup on the call screen (s24-research): only a host goes out, on the operator's press.
  'screen.lookup': 'run',
  // Asking Cardea a question in the Cardea panel (s24-ask-cardea): the operator's own question, answered privately.
  'screen.ask': 'run',
  'meetings.companion.slack.clear': 'run',
  // The operator's private replies in the live view (s18-operator-replies): its own words, so they run.
  'meetings.companion.reply': 'run',
  'meetings.companion.reply.ask': 'run',
  'meetings.companion.reply.say': 'run',
  // Booking requests beside held meetings on the Meetings screen.
  'booking.list': 'run',
  'booking.approve': 'run',
  'booking.refuse': 'run',
  'booking.cancel': 'run',
  // The "New meeting" form (PANT-2718). `booking.reschedule` has no screen yet, so it stays off.
  'booking.create': 'run',
  // The value rating with reasons on booking cards and inbox threads (s21-value-rating, PANT-3402): reading
  // only, `read_sensitive`; `value.rating.get` has no screen of its own, so it stays off.
  'value.ratings.list': 'run',
  // The worth-it mark on the same panel (s21-value-feedback, PANT-3407). It stores the mark; a value policy
  // change it proposes is only a pending value.policy.apply approval, which a person approves separately.
  'value.feedback.mark': 'run',
  // The operator's answer to each value outcome (s21-suggest-confirm, PANT-3404): the suggestions list on the
  // Approvals screen. Confirmed operations, not approval-required (D117): a signed-in person confirms each.
  'value.suggestions.list': 'run',
  'value.suggestion.confirm': 'run',
  'value.suggestion.change': 'run',
  'value.suggestion.drop': 'run',
  // "Who takes a booking" on the Settings screen (PANT-3506, D117): the policy is read, and saving it only asks; a
  // signed-in person approves the pending value.policy.apply in the page (D110). A session holds no `admin`, so
  // `value.policy.propose` is asked as that same approval (`BROWSER_ASKS_AS`), checked against the base first.
  'value.policy.get': 'run',
  'value.policy.propose': 'request',
  'value.policy.apply': 'request',
  // How far Cardea assigns on its own, per request kind, on the same screen. Lowering runs after its confirmation;
  // a raise over the level in force waits for Approve (`approvalRequiredWhen`), and Cardea never raises itself.
  'value.autonomy.show': 'run',
  'value.autonomy.set': 'run',
  // Improve for others on the Settings screen (s23-setting-and-approval). Switching on waits for Approve in the
  // page (`approvalRequiredWhen`); switching off, preparing, rewording and dropping run. Approving a share only
  // asks, with the id and hash the page showed: one click per share, and a pending approval nothing else applies.
  'share.list': 'run',
  'share.set': 'run',
  'share.prepare': 'run',
  'share.approve': 'request',
  'share.edit': 'run',
  'share.drop': 'run',
  'share.export': 'run',
  'share.repository': 'run',
  // Waiting replies screen (s6-replies-that-wait).
  'linkedin.paste': 'run',
  'linkedin.mark_sent': 'run',
  // The Contacts outbox screen (PANT-2881): sending only asks, the terminal approves; dropping sends nothing.
  'contacts.outbox.list': 'run',
  'contacts.outbox.send': 'request',
  'contacts.outbox.drop': 'run',
  'replies.list': 'run',
  'replies.show': 'run',
  'replies.approve': 'run',
  'replies.edit': 'run',
  'replies.drop': 'run',
  // Messages whose end nobody knows (s46-gate): settling one sends nothing.
  'outgoing.list': 'run',
  'outgoing.settle': 'run',
  // The Inbox page (PANT-2943): triage cards. Quarantining by hand only narrows what Cardea does;
  // releasing a quarantine and handing a thread to another owner wait for the terminal (D41).
  'inbound.list': 'run',
  'inbound.report': 'run',
  // The install desk backlog and its daily report on the Inbox page (S13.19). Both need install
  // authority, so a session paired for some receptionists is refused them, counts included.
  'desk.backlog.list': 'run',
  'desk.backlog.report': 'run',
  'trust.list': 'run',
  'trust.demote': 'run',
  'quarantine.add': 'run',
  'quarantine.release': 'request',
  'threads.owner.set': 'request',
  // No screen offers it: the settings show the command. A browser that asks gets a pending approval.
  'meetings.joiners.add': 'request',
  // Settings and the setup wizard. A protected setting in `settings.set` becomes a pending approval.
  'settings.show': 'run',
  // How it thinks (PANT-3537): both models and what they cost, on the Settings and assistants' pages. Reading only.
  'settings.thinking': 'run',
  // The first words of a recorded call in a wording, before it is asked for (PANT-4294). Reading only.
  'settings.recording': 'run',
  'settings.set': 'run',
  'settings.install.show': 'run',
  'settings.install.set': 'request',
  'settings.wizard': 'request',
  'wizard.next': 'run',
  'receptionist.add': 'run',
  // Setup and Talk call cards receive only the count for a permitted receptionist (PANT-3518).
  'knowledge.list': 'run',
  // The talk page.
  'talk.start': 'run',
  'talk.say': 'run',
  'talk.end': 'run',
  'talk.voice': 'run',
  // Asked there, by voice, what the company does (PANT-3524): the answer is a public entry with answering
  // switched on, so the browser only asks; the signed-in person approves it in place (D41, D110).
  'knowledge.add': 'request',
  // "Try it now" after the setup wizard (PANT-3007): a typed try with no memory. Tuning it changes
  // nothing stored; keeping a change is `settings.set`, which for these keys is a pending approval.
  'try.start': 'run',
  'try.say': 'run',
  'try.end': 'run',
  // Works with your AI and Home (PANT-3534): when an assistant last used this install over MCP.
  'status.get': 'run',
  // The Your rules screen (PANT-3530). The never-say list is read and changed with the answer rules; a change that
  // lets callers hear more (dropping a phrase, the first answer rules) is a pending approval. Trying a scripted
  // caller is a try-it conversation: no memory is read or written and nothing is stored. Learning from calls only
  // suggests; each yes is a settings change with its own confirmation or approval.
  'settings.rules.show': 'run',
  'settings.rules.set': 'run',
  // Where callers are put through (PANT-3738, D152): changing it only asks, and a signed-in person approves it.
  'settings.forward.list': 'run',
  'settings.forward.set': 'request',
  'rules.try': 'run',
  'rules.learn': 'run',
  // The contacts page: the people a receptionist has talked to, and one person's card.
  'contacts.list': 'run',
  'contacts.card.show': 'run',
  'contacts.card.set': 'run',
  'contacts.card.remove': 'run',
  // Contact levels list (D55, D58, D68): people waiting at each level.
  'contacts.levels.list': 'run',
  // The Roles screen (PANT-3388): each role's assistants, one or a weighted mix, and how each does. A browser
  // only asks for a pairing change, always as a pending approval, and only for its own roles. `assistants.list` is above.
  'roles.show': 'run',
  // The Phone numbers screen and the card on Home (PANT-3521). Changing one is the person route /api/v1/ui/phone.
  'numbers.list': 'run',
  'roles.assign': 'request',
  'assistants.compare': 'run',
  // Settings, "Where it runs" (PANT-3529): where Cardea runs, starting it at boot, the newest release and the
  // prices of a rented server need no key. Moving it, installing an update and a backup are only asked for: each
  // waits for `cardea approve` at the terminal (`STILL_AT_THE_TERMINAL` in person-route.ts). Renting and giving
  // back a server take the provider's keys at the terminal, so the page shows those commands instead.
  'where.show': 'run',
  'where.service.install': 'run',
  'where.move': 'request',
  // The public https address (PANT-2886), on the phone set-up and on "Where it runs": looking and checking again
  // run, naming it asks and is approved in place.
  'public_address.show': 'run',
  'public_address.check': 'run',
  'public_address.set': 'request',
  'public_address.fixed': 'request',
  // The private address of the person's own devices (D92, PANT-3606), under Add a device and "Where it runs": asked for and
  // approved in place, and kept only once it answers.
  'operator_address.get': 'run',
  'operator_address.set': 'request',
  'update.check': 'run',
  'update.apply': 'request',
  // The notice at the top of every page while a newer version waits for a live call to end (PANT-3605).
  'update.pending': 'run',
  'host.quote': 'run',
  'receptionist.backup': 'request',
  // Settings, "How it runs" (PANT-3529): times the model when it runs on this machine.
  'where.model.check': 'run',
  // "Who answers the phone" on How it runs (PANT-3646): what each choice costs and who hears the call, the voices and
  // numbers of the chosen account, and what is on the number now. Publishing only asks, and is approved in place
  // (ALSO_IN_THE_BROWSER in person-route.ts). `phone_agent.remove` stays at the terminal: going back to Cardea is
  // `settings.adapter` with `none`, which removes the agent too and says what was removed.
  'phone_agent.options': 'run',
  'phone_agent.show': 'run',
  'phone_agent.publish': 'request',
  // Choosing the agent at Retell and going back to Cardea there (PANT-3646): asked for and approved in place.
  'settings.adapter': 'request',
};

/**
 * An operation whose only effect is to store a pending approval of another: from a browser it is asked as that
 * approval, with the same input, which is what the operation would store (PANT-3506).
 */
export const BROWSER_ASKS_AS: Readonly<Record<string, string>> = {
  'value.policy.propose': 'value.policy.apply',
};

/** True when a browser session with `scopes` may send `op` at all. */
export function browserMayCall(op: AnyOperation, scopes: readonly string[]): boolean {
  if (!Object.hasOwn(BROWSER_OPERATIONS, op.name)) return false;
  // Only an operation that waits for approval, always or when its change needs it, may be asked for without
  // its own scope; from a browser it then always waits (`browserAsksOnly`).
  if (BROWSER_OPERATIONS[op.name] === 'request') return asksForApproval(op) && scopes.includes('write');
  return op.scopes.every((scope) => scopes.includes(scope));
}

function asksForApproval(op: AnyOperation): boolean {
  return (
    op.class === 'approval_required' || op.approvalRequiredWhen !== undefined || Object.hasOwn(BROWSER_ASKS_AS, op.name)
  );
}

/**
 * True when a browser may only ask for `op`: whatever its change, it is stored as a pending approval and
 * nothing runs, since a session holds no `admin` scope (a conditional operation such as `roles.assign`).
 */
export function browserAsksOnly(op: AnyOperation): boolean {
  return BROWSER_OPERATIONS[op.name] === 'request' && asksForApproval(op);
}

/**
 * Asked of the person themselves: they looked in the service and say what they saw, so a signed-in browser does not
 * ask for the approval a client with a token needs (s46-gate).
 */
export const browserDecides = (op: AnyOperation): boolean => op.name === 'outgoing.settle';

/**
 * A fixed refusal of what a browser may not send to an operation it may call: `character.import` through another
 * adapter or onto a receptionist's assistant. The browser imports into the library: the bundled character, a
 * Flayr character, or a folder on this machine, which only asks and shows the path to whoever approves (PANT-3532).
 * Giving a character to an assistant is `assistants.set`, which asks.
 */
export function browserRefusal(op: AnyOperation, input: unknown): string | undefined {
  const fields = input !== null && typeof input === 'object' ? Object.keys(input) : [];
  if (op.name === 'knowledge.list' && fields.some((key) => key !== 'slug'))
    return 'The browser can only count all entries for a receptionist.';
  if (op.name !== 'character.import') return undefined;
  if (fields.length === 1 && ['flayr', 'folder', 'default'].includes(fields[0] ?? '')) return undefined;
  return 'From the browser, a character is imported into the library only.';
}

/** The fixed refusal of a protected value; it never repeats the value or the key. */
export const NO_SECRETS_FROM_A_BROWSER =
  'A protected value is never sent with these answers, and nothing was saved. Type it in the page when you approve the change, on the Approvals page.';

/**
 * True when a setup answers document holds a protected value, inline or as the path of a file that
 * holds one. Checked before the answers are used, stored with a pending approval or written anywhere.
 */
export function holdsProtectedValue(op: AnyOperation, input: unknown, registry: Registry | undefined): boolean {
  if (op.setup === undefined || input === null || typeof input !== 'object') return false;
  // Without the adapters there is no way to tell which answers are protected, so none is accepted.
  if (registry === undefined) return true;
  const fields = secretFields(registry);
  return Object.keys(input).some((key) => secretFieldOf(fields, key) !== undefined);
}

/**
 * The live picture and sound routes the live panel reads (s20-live-layout). They are not operations
 * (control/exclusions.ts `calls.live.camera`, `calls.live.room`, `calls.live.voice`): each answers bytes
 * from memory on the operator listener, to a session with `read_sensitive` and the conversation's
 * receptionist. Like the operations above, a route reaches the browser only when a screen reads it
 * (apps/operator-ui/test/contract/browser-access.test.ts).
 */
export const BROWSER_LIVE_ROUTES: readonly string[] = [
  '/api/live/:session/camera',
  '/api/live/:session/room',
  '/api/live/:session/voice',
];

/**
 * A new receptionist's calendar link, typed in the browser (D41): the one protected value a browser
 * may send. It is taken out of the answers and waits with the calendar's pending approval; nothing
 * of it is used, stored in the clear or shown until a person approves that at the terminal.
 * `undefined` when the call holds any other protected value, a file reference, or is no new
 * receptionist: those are refused as before.
 */
export function heldCalendarLink(
  op: AnyOperation,
  input: unknown,
  registry: Registry | undefined,
): { input: Record<string, unknown>; held: ReadonlyMap<string, Secret> } | undefined {
  if (op.setup?.wizard !== 'add' || registry === undefined) return undefined;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const fields = secretFields(registry);
  const rest: Record<string, unknown> = {};
  const held = new Map<string, Secret>();
  for (const [key, value] of Object.entries(input)) {
    const field = secretFieldOf(fields, key);
    if (field === undefined) {
      rest[key] = value;
      continue;
    }
    if (field.capability !== 'calendar' || fields.get(key) === undefined) return undefined;
    if (typeof value !== 'string') return undefined;
    if (value.trim() !== '') held.set(key, Secret.of(value.trim()));
  }
  return { input: rest, held };
}

// Calendar wizard step for `calendar.ics-feed` and reusable invitation-selection prompt
// (j3-calendar-contract-ics, plan section 4.5, J3.24, J3.25, J3.131).
//
// - Asks for the feed address (secret), refuses http and refuses private/loopback addresses
//   until the operator explicitly confirms at the prompt.
// - Tests the feed with one read over a 7-day window before storing or changing the adapter.
// - Stores the feed address in the secret store (never logged, never in settings or approvals).
// - Sets the adapter through the existing `settings.adapter` operation.
// - Asks which address invitations are sent to (`meetings.invite_address`) or whether every event
//   on the calendar is an invitation (`meetings.select: every_event`), reusable by CalDAV and Google.
import { Secret } from '@cardea/conversation';
import {
  CALENDAR_ICS_FEED_ID,
  createIcsFeedReader,
  type FetchLike,
  ICS_FEED_SECRET_NAME,
  parseFeedUrl,
} from '../../adapters/calendar/ics-feed/index.js';
import type { CalendarSelectMode } from '../../calendar/select.js';
import { CalendarReadError } from '../../contracts/calendar.js';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/** Minimal terminal prompt surface for the calendar wizard steps (injectable in tests). */
export interface CalendarWizardPrompter {
  secret(message: string): Promise<string>;
  text(message: string, defaultValue?: string): Promise<string>;
  confirm(message: string): Promise<boolean>;
  select<T extends string>(message: string, options: readonly { value: T; label: string }[]): Promise<T>;
  note?(message: string): void;
}

export interface InvitationSelectionAnswer {
  select: CalendarSelectMode;
  inviteAddress?: string;
}

/**
 * Reusable question for all calendar adapters (`ics-feed`, `caldav`, `google`):
 * asks which address invitations are sent to, or selects `every_event` for a dedicated calendar.
 */
export async function askInvitationSelection(
  prompter: CalendarWizardPrompter,
  opts: { defaultAddress?: string } = {},
): Promise<InvitationSelectionAnswer> {
  const mode = await prompter.select<CalendarSelectMode>(
    'Which calendar events are invitations for this receptionist?',
    [
      { value: 'attendee', label: 'Only events that invite a specific address (recommended)' },
      { value: 'every_event', label: 'Every event on this calendar (dedicated receptionist calendar)' },
    ],
  );
  if (mode === 'every_event') {
    return { select: 'every_event' };
  }
  const address = (
    await prompter.text('Address that meeting invitations are sent to (e.g. desk@example.com):', opts.defaultAddress)
  ).trim();
  if (!address?.includes('@')) {
    throw new Error('A valid invitation email address is required when meetings.select is attendee.');
  }
  return { select: 'attendee', inviteAddress: address };
}

export interface CalendarIcsWizardDeps {
  slug: string;
  prompter: CalendarWizardPrompter;
  /** Stores the feed URL secret in the receptionist's secret store. */
  storeSecret(name: string, value: Secret): Promise<void>;
  /** Sets the `calendar` adapter through the existing `settings.adapter` operation. */
  applyAdapter(settings: Record<string, unknown>): Promise<void>;
  /** Sets a `meetings.*` setting through the existing `settings.set` operation. */
  applySetting(key: 'meetings.select' | 'meetings.invite_address', value: string): Promise<void>;
  /** Test seam: custom fetch implementation for the test read. */
  fetchImpl?: FetchLike;
  /** Test seam: clock for the 7-day test window. */
  now?: () => Date;
}

export interface CalendarIcsWizardResult {
  adapter: typeof CALENDAR_ICS_FEED_ID;
  allowPrivate: boolean;
  selection: InvitationSelectionAnswer;
  testReadCount: number;
}

/**
 * Runs the interactive terminal setup step for `calendar.ics-feed`.
 * Never logs, prints or returns the feed address.
 */
export async function runCalendarIcsWizardStep(deps: CalendarIcsWizardDeps): Promise<CalendarIcsWizardResult> {
  const rawUrl = (await deps.prompter.secret('Private calendar feed address (https://...):')).trim();
  let allowPrivate = false;

  try {
    parseFeedUrl(rawUrl, { allowPrivate: false });
  } catch (err) {
    if (err instanceof CalendarReadError && err.reason === 'private_address') {
      const confirmed = await deps.prompter.confirm(
        'This feed address points to a private or loopback host. Only continue if this is your own self-hosted calendar. Allow it?',
      );
      if (!confirmed) {
        throw new CalendarReadError('private_address');
      }
      allowPrivate = true;
      // Re-validate with allowPrivate enabled (still enforces https).
      parseFeedUrl(rawUrl, { allowPrivate: true });
    } else {
      throw err;
    }
  }

  // Test the feed with one read over the next 7 days before persisting anything.
  const secret = Secret.of(rawUrl);
  const reader = createIcsFeedReader({
    getFeedUrl: async () => secret,
    allowPrivate,
    fetchImpl: deps.fetchImpl,
  });
  const now = (deps.now ?? (() => new Date()))();
  const window = {
    from: now.toISOString(),
    to: new Date(now.getTime() + SEVEN_DAYS_MS).toISOString(),
  };
  const testResult = await reader.list(window, AbortSignal.timeout(10_000));

  // Persist the secret, then set the adapter through `settings.adapter`.
  await deps.storeSecret(ICS_FEED_SECRET_NAME, secret);
  await deps.applyAdapter(allowPrivate ? { allowPrivate: true } : {});

  // Ask which address invitations are sent to so a wizard run alone is enough.
  const selection = await askInvitationSelection(deps.prompter);
  await deps.applySetting('meetings.select', selection.select);
  if (selection.select === 'attendee' && selection.inviteAddress) {
    await deps.applySetting('meetings.invite_address', selection.inviteAddress);
  }

  return {
    adapter: CALENDAR_ICS_FEED_ID,
    allowPrivate,
    selection,
    testReadCount: testResult.events.length,
  };
}

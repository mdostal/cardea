// "Open the meeting": asks `meetings.open` for the way in at that moment and hands it to the browser,
// or to the device's phone app for a meeting that has only a number. It is never shown, logged or kept.
import type { OperationsClient } from '../api/client';
import { untrustedAt } from '../api/operations';

/** Opens a meeting; `nothing` when its way in is gone. Throws what the operation throws. */
export async function openMeeting(
  client: OperationsClient,
  ref: { slug: string; id: string },
): Promise<'link' | 'number' | 'nothing'> {
  const result = await client.call('meetings.open', ref);
  const given = (field: string) => untrustedAt(result.untrusted, field)?.text;
  const link = given('link');
  // The server takes no other address; it is checked again because it came from an invitation.
  if (link !== undefined && URL.canParse(link) && new URL(link).protocol === 'https:') {
    window.open(link, '_blank', 'noopener,noreferrer');
    return 'link';
  }
  const number = given('number');
  if (number !== undefined && /^\+\d{7,15}$/.test(number)) {
    const digits = (given('digits') ?? '').replace(/[^0-9*#,]/g, '');
    window.open(`tel:${number}${digits === '' ? '' : `,,${encodeURIComponent(digits)}`}`, '_self');
    return 'number';
  }
  return 'nothing';
}

export const OPENED: Record<Awaited<ReturnType<typeof openMeeting>>, string> = {
  link: 'The meeting opens in a new tab.',
  number: 'The number and its digits went to the phone app of this device.',
  nothing: 'Its link is gone: it is over, or it will not be joined.',
};

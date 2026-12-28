// What the finished page offers first after the test talk (PANT-3459): the phone and the calendar, each a link to
// where it is set up, as "What's next" links them. Kept beside the settings screens because the wizard's own code
// names no capability (UI.80).
import { PHONE_PATH, reconfigurePath } from './Settings';

/** The setup sections offered first, by their id: the phone, and the calendar and other tools. */
export type ConnectPart = 'phone' | 'integrations';

export const CONNECT_LABELS: Record<ConnectPart, string> = {
  phone: 'Connect your phone',
  integrations: 'Connect your calendar',
};

/** Whether `capability` is what people book on, which has a page of its own (PANT-3608). */
export const isCalendarToBook = (capability: string): boolean => capability === 'booking';

/** Where each is set up; read when the page renders, since the settings screen imports the wizard. */
export function connectHref(part: ConnectPart): string {
  return part === 'phone' ? PHONE_PATH : reconfigurePath('booking');
}

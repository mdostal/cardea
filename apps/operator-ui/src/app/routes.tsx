// The screens, one line each. A screen story replaces its placeholder by changing its own line only.
import type { ComponentType, ReactNode } from 'react';
import { MeetingsBadge } from '../meetings/held';
import { Approvals } from '../screens/Approvals';
import { AssistantsCompare } from '../screens/AssistantsCompare';
import { CallsScreen } from '../screens/Calls';
import { Characters } from '../screens/Characters';
import { ContactCardScreen } from '../screens/ContactCard';
import { ContactsOutbox } from '../screens/ContactsOutbox';
import { Inbox } from '../screens/Inbox';
import { Interviews } from '../screens/Interviews';
import { Levels } from '../screens/Levels';
import { LinkedIn } from '../screens/LinkedIn';
import { LivePanel } from '../screens/LivePanel';
import { Meetings } from '../screens/Meetings';
import { Messages } from '../screens/Messages';
import { Roles } from '../screens/Roles';
import { Settings } from '../screens/Settings';
import { Talk } from '../screens/Talk';
import { WaitingReplies } from '../screens/WaitingReplies';
import { ApprovalsBadge } from './approvals';

export interface ScreenRoute {
  path: string;
  /** The route pattern when it differs from `path` (a screen with sub-pages); `path` is the nav link. */
  pattern?: string;
  label: string;
  screen: ReactNode;
  /** Shown inside the navigation item, e.g. a count. */
  badge?: ComponentType;
  /**
   * In the bottom bar on a phone (below 900 px). The bar holds where the daily flows start: Live, Messages,
   * Meetings and Approvals, the two with a count among them; every other screen is one tap further, in More.
   */
  bar?: true;
}

export const routes: readonly ScreenRoute[] = [
  { path: '/live', pattern: '/live/:id?', label: 'Live', screen: <LivePanel />, bar: true },
  { path: '/inbox', pattern: '/inbox/:id?', label: 'Inbox', screen: <Inbox /> },
  { path: '/calls', pattern: '/calls/:id?', label: 'Calls', screen: <CallsScreen /> },
  { path: '/contacts', pattern: '/contacts/:contactId?', label: 'Contacts', screen: <ContactCardScreen /> },
  { path: '/outbox', label: 'Contacts outbox', screen: <ContactsOutbox /> },
  { path: '/levels', label: 'Levels', screen: <Levels /> },
  { path: '/messages', pattern: '/messages/:id?', label: 'Messages', screen: <Messages />, bar: true },
  { path: '/replies', label: 'Waiting replies', screen: <WaitingReplies /> },
  { path: '/linkedin', label: 'LinkedIn', screen: <LinkedIn /> },
  { path: '/meetings', label: 'Meetings', screen: <Meetings />, badge: MeetingsBadge, bar: true },
  { path: '/talk', label: 'Talk', screen: <Talk /> },
  { path: '/characters', pattern: '/characters/:id?', label: 'Characters', screen: <Characters /> },
  { path: '/roles', label: 'Roles', screen: <Roles /> },
  { path: '/assistants', label: 'Compare assistants', screen: <AssistantsCompare /> },
  { path: '/settings', pattern: '/settings/:page?/:capability?', label: 'Settings', screen: <Settings /> },
  { path: '/interviews', label: 'Interviews', screen: <Interviews /> },
  {
    path: '/approvals',
    pattern: '/approvals/:id?',
    label: 'Approvals',
    screen: <Approvals />,
    badge: ApprovalsBadge,
    bar: true,
  },
];

export const HOME = '/live';

/** The old per-receptionist Character screen (PANT-3379); it redirects to Characters for one release. */
export const OLD_CHARACTER_PATH = '/character';

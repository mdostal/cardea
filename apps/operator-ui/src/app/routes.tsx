// The screens, one line each. A screen story replaces its placeholder by changing its own line only.
import type { ComponentType, ReactNode } from 'react';
import { Approvals } from '../screens/Approvals';
import { CallsScreen } from '../screens/Calls';
import { Character } from '../screens/Character';
import { ContactCardScreen } from '../screens/ContactCard';
import { ContactsOutbox } from '../screens/ContactsOutbox';
import { Inbox } from '../screens/Inbox';
import { Levels } from '../screens/Levels';
import { LinkedIn } from '../screens/LinkedIn';
import { LivePanel } from '../screens/LivePanel';
import { Meetings } from '../screens/Meetings';
import { Messages } from '../screens/Messages';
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
}

export const routes: readonly ScreenRoute[] = [
  { path: '/live', label: 'Live', screen: <LivePanel /> },
  { path: '/inbox', label: 'Inbox', screen: <Inbox /> },
  { path: '/calls', pattern: '/calls/:id?', label: 'Calls', screen: <CallsScreen /> },
  { path: '/contacts', pattern: '/contacts/:contactId?', label: 'Contacts', screen: <ContactCardScreen /> },
  { path: '/outbox', label: 'Contacts outbox', screen: <ContactsOutbox /> },
  { path: '/levels', label: 'Levels', screen: <Levels /> },
  { path: '/messages', label: 'Messages', screen: <Messages /> },
  { path: '/replies', label: 'Waiting replies', screen: <WaitingReplies /> },
  { path: '/linkedin', label: 'LinkedIn', screen: <LinkedIn /> },
  { path: '/meetings', label: 'Meetings', screen: <Meetings /> },
  { path: '/talk', label: 'Talk', screen: <Talk /> },
  { path: '/character', label: 'Character', screen: <Character /> },
  { path: '/settings', pattern: '/settings/:page?/:capability?', label: 'Settings', screen: <Settings /> },
  { path: '/approvals', label: 'Approvals', screen: <Approvals />, badge: ApprovalsBadge },
];

export const HOME = '/live';

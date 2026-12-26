// The screens, one line each, and the eight menu entries they sit under (PANT-3419). A screen story replaces its
// placeholder by changing its own line only. Every screen keeps its own address, so old links still work; the menu
// shows the eight entries, and an entry with several screens shows them as tabs above the screen.
import type { ComponentType, ReactNode } from 'react';
import type { MenuIconName } from '../components/icons';
import { useHeldRequests } from '../meetings/held';
import { Approvals } from '../screens/Approvals';
import { AssistantsCompare } from '../screens/AssistantsCompare';
import { Calendar } from '../screens/Calendar';
import { CallsScreen } from '../screens/Calls';
import { Characters } from '../screens/Characters';
import { ContactCardScreen } from '../screens/ContactCard';
import { ContactsOutbox } from '../screens/ContactsOutbox';
import { HomeScreen } from '../screens/Home';
import { Inbox } from '../screens/Inbox';
import { Interviews } from '../screens/Interviews';
import { Knowledge } from '../screens/Knowledge';
import { Levels } from '../screens/Levels';
import { LinkedIn } from '../screens/LinkedIn';
import { LivePanel } from '../screens/LivePanel';
import { Meetings } from '../screens/Meetings';
import { Messages } from '../screens/Messages';
import { PhoneNumbersScreen } from '../screens/PhoneNumbers';
import { Roles } from '../screens/Roles';
import { Settings } from '../screens/Settings';
import { Talk } from '../screens/Talk';
import { WaitingReplies } from '../screens/WaitingReplies';
import { AI_PATH, WithYourAi } from '../screens/WithYourAi';
import { useApprovals } from './approvals';
import { useSelection } from './services';

export interface ScreenRoute {
  path: string;
  /** The route pattern when it differs from `path` (a screen with sub-pages); `path` is the link. */
  pattern?: string;
  /** The screen's own name: its tab, and its heading. */
  label: string;
  screen: ReactNode;
}

export interface Section {
  /** Where the menu entry goes: its first screen. */
  path: string;
  label: string;
  icon: MenuIconName;
  /** The screens under this entry, shown as tabs when there are more than one. */
  screens: readonly ScreenRoute[];
  /** Shown inside the menu entry, e.g. a count. */
  badge?: ComponentType;
  /**
   * In the bottom bar on a phone (below 900 px): Home, Talk, Conversations and Calendar. The other entries are
   * one tap further, in More.
   */
  bar?: true;
}

/** Home's count, one number: approvals and booking requests that wait for a yes. A screen reader hears both. */
function WaitingBadge() {
  const { items } = useApprovals();
  const { slug } = useSelection();
  const { held } = useHeldRequests(slug);
  const count = items.length + held.length;
  if (count === 0) return null;
  const parts = [
    items.length > 0 ? `${items.length} waiting for approval` : null,
    held.length > 0
      ? held.length === 1
        ? '1 booking waits for your yes'
        : `${held.length} bookings wait for your yes`
      : null,
  ];
  const label = parts.filter(Boolean).join(', ');
  return (
    <span className="badge nav-badge" data-testid="approvals-badge" title={label}>
      <span aria-hidden="true">{count}</span>
      <span className="visually-hidden">{label}</span>
    </span>
  );
}

export const sections: readonly Section[] = [
  {
    path: '/home',
    label: 'Home',
    icon: 'home',
    badge: WaitingBadge,
    bar: true,
    screens: [
      { path: '/home', label: 'Home', screen: <HomeScreen /> },
      { path: '/approvals', pattern: '/approvals/:id?', label: 'Approvals', screen: <Approvals /> },
    ],
  },
  {
    path: '/talk',
    label: 'Talk',
    icon: 'talk',
    bar: true,
    screens: [{ path: '/talk', label: 'Talk', screen: <Talk /> }],
  },
  {
    path: '/calls',
    label: 'Conversations',
    icon: 'calls',
    bar: true,
    screens: [
      { path: '/calls', pattern: '/calls/:id?', label: 'Conversations', screen: <CallsScreen /> },
      { path: '/live', pattern: '/live/:id?', label: 'Live', screen: <LivePanel /> },
      { path: '/messages', pattern: '/messages/:id?', label: 'Messages', screen: <Messages /> },
      { path: '/meetings', label: 'Meetings', screen: <Meetings /> },
      { path: '/inbox', pattern: '/inbox/:id?', label: 'Mail threads', screen: <Inbox /> },
      { path: '/replies', label: 'Waiting replies', screen: <WaitingReplies /> },
      { path: '/linkedin', label: 'LinkedIn', screen: <LinkedIn /> },
    ],
  },
  {
    path: '/calendar',
    label: 'Calendar',
    icon: 'calendar',
    bar: true,
    screens: [{ path: '/calendar', label: 'Calendar', screen: <Calendar /> }],
  },
  {
    path: '/contacts',
    label: 'Contacts',
    icon: 'contacts',
    screens: [
      { path: '/contacts', pattern: '/contacts/:contactId?', label: 'Contacts', screen: <ContactCardScreen /> },
      { path: '/outbox', label: 'Contacts outbox', screen: <ContactsOutbox /> },
      { path: '/levels', label: 'Levels', screen: <Levels /> },
    ],
  },
  {
    path: '/knowledge',
    label: 'Knowledge',
    icon: 'knowledge',
    screens: [{ path: '/knowledge', label: 'Knowledge', screen: <Knowledge /> }],
  },
  {
    path: '/roles',
    label: 'Assistants',
    icon: 'roles',
    screens: [
      { path: '/roles', pattern: '/roles/:assistant?/:part?', label: 'Assistants', screen: <Roles /> },
      { path: '/characters', pattern: '/characters/:id?', label: 'Characters', screen: <Characters /> },
      { path: '/assistants', label: 'Compare assistants', screen: <AssistantsCompare /> },
      { path: '/interviews', label: 'Interviews', screen: <Interviews /> },
    ],
  },
  {
    path: '/numbers',
    label: 'Phone numbers',
    icon: 'numbers',
    screens: [{ path: '/numbers', label: 'Phone numbers', screen: <PhoneNumbersScreen /> }],
  },
  {
    path: '/settings',
    label: 'Settings',
    icon: 'settings',
    screens: [
      { path: '/settings', pattern: '/settings/:page?/:capability?', label: 'Settings', screen: <Settings /> },
      { path: AI_PATH, label: 'Works with your AI', screen: <WithYourAi /> },
    ],
  },
];

/**
 * Pages that keep their address under Settings and belong to another entry: connecting the calendar people book on is
 * part of Calendar, and getting a phone line part of Phone numbers (PANT-3612).
 */
export const ELSEWHERE: readonly { pattern: string; section: string }[] = [
  { pattern: '/settings/reconfigure/booking', section: '/calendar' },
  { pattern: '/settings/phone', section: '/numbers' },
];

/** True when the address is one of the section's screens; `matches` tests one route pattern. */
export function sectionMatches(section: Section, matches: (pattern: string) => boolean): boolean {
  const moved = ELSEWHERE.find((one) => matches(one.pattern));
  if (moved) return moved.section === section.path;
  return section.screens.some((screen) => matches(screen.pattern ?? screen.path));
}

/** Every screen, each at its own address. */
export const routes: readonly ScreenRoute[] = sections.flatMap((section) => section.screens);

/** The first screen after sign-in: what waits for you, today's meetings and the last conversations. */
export const HOME = '/home';

/** The live panel: what "Pop out" opens. */
export const LIVE_PATH = '/live';

/** The old per-receptionist Character screen (PANT-3379); it redirects to Characters for one release. */
export const OLD_CHARACTER_PATH = '/character';

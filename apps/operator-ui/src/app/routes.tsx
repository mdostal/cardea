// The screens, one line each. A screen story replaces its placeholder by changing its own line only.
import type { ReactNode } from 'react';
import { CallsScreen } from '../screens/Calls';
import { LivePanel } from '../screens/LivePanel';
import { Messages } from '../screens/Messages';
import { Placeholder } from '../screens/Placeholder';
import { Settings } from '../screens/Settings';

export interface ScreenRoute {
  path: string;
  /** The route pattern when it differs from `path` (a screen with sub-pages); `path` is the nav link. */
  pattern?: string;
  label: string;
  screen: ReactNode;
}

export const routes: readonly ScreenRoute[] = [
  { path: '/live', label: 'Live', screen: <LivePanel /> },
  { path: '/calls', pattern: '/calls/:id?', label: 'Calls', screen: <CallsScreen /> },
  { path: '/messages', label: 'Messages', screen: <Messages /> },
  { path: '/talk', label: 'Talk', screen: <Placeholder title="Talk" story="ui-talk-page" /> },
  { path: '/settings', pattern: '/settings/:page?/:capability?', label: 'Settings', screen: <Settings /> },
  { path: '/approvals', label: 'Approvals', screen: <Placeholder title="Approvals" story="ui-approvals-queue" /> },
];

export const HOME = '/live';

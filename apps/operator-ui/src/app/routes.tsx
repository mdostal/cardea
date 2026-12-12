// The screens, one line each. A screen story replaces its placeholder by changing its own line only.
import type { ReactNode } from 'react';
import { LivePanel } from '../screens/LivePanel';
import { Placeholder } from '../screens/Placeholder';

export interface ScreenRoute {
  path: string;
  label: string;
  screen: ReactNode;
}

export const routes: readonly ScreenRoute[] = [
  { path: '/live', label: 'Live', screen: <LivePanel /> },
  { path: '/calls', label: 'Calls', screen: <Placeholder title="Calls" story="ui-calls-messages" /> },
  { path: '/messages', label: 'Messages', screen: <Placeholder title="Messages" story="ui-calls-messages" /> },
  { path: '/talk', label: 'Talk', screen: <Placeholder title="Talk" story="ui-talk-page" /> },
  { path: '/settings', label: 'Settings', screen: <Placeholder title="Settings" story="ui-wizard-settings" /> },
  { path: '/approvals', label: 'Approvals', screen: <Placeholder title="Approvals" story="ui-approvals-queue" /> },
];

export const HOME = '/live';

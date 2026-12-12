// The screens, one line each. A screen story replaces its placeholder by changing its own line only.
import type { ComponentType, ReactNode } from 'react';
import { Approvals } from '../screens/Approvals';
import { Placeholder } from '../screens/Placeholder';
import { ApprovalsBadge } from './approvals';

export interface ScreenRoute {
  path: string;
  label: string;
  screen: ReactNode;
  /** Shown inside the navigation item, e.g. a count. */
  badge?: ComponentType;
}

export const routes: readonly ScreenRoute[] = [
  { path: '/live', label: 'Live', screen: <Placeholder title="Live" story="ui-live-panel" /> },
  { path: '/calls', label: 'Calls', screen: <Placeholder title="Calls" story="ui-calls-messages" /> },
  { path: '/messages', label: 'Messages', screen: <Placeholder title="Messages" story="ui-calls-messages" /> },
  { path: '/talk', label: 'Talk', screen: <Placeholder title="Talk" story="ui-talk-page" /> },
  { path: '/settings', label: 'Settings', screen: <Placeholder title="Settings" story="ui-wizard-settings" /> },
  { path: '/approvals', label: 'Approvals', screen: <Approvals />, badge: ApprovalsBadge },
];

export const HOME = '/live';

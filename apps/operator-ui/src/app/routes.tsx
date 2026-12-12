// The screens, one line each. A screen story replaces its placeholder by changing its own line only.
import type { ComponentType } from 'react';
import { placeholder } from '../screens/Placeholder';

export interface ScreenRoute {
  path: string;
  label: string;
  Screen: ComponentType;
}

export const routes: readonly ScreenRoute[] = [
  { path: '/live', label: 'Live', Screen: placeholder('Live', 'ui-live-panel') },
  { path: '/calls', label: 'Calls', Screen: placeholder('Calls', 'ui-calls-messages') },
  { path: '/messages', label: 'Messages', Screen: placeholder('Messages', 'ui-calls-messages') },
  { path: '/talk', label: 'Talk', Screen: placeholder('Talk', 'ui-talk-page') },
  { path: '/settings', label: 'Settings', Screen: placeholder('Settings', 'ui-wizard-settings') },
  { path: '/approvals', label: 'Approvals', Screen: placeholder('Approvals', 'ui-approvals-queue') },
];

export const HOME = '/live';

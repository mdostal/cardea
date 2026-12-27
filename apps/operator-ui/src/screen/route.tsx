// The call screen's address: `/screen/<meeting id>?receptionist=<slug>`, so a second window or a phone opens the
// right meeting without the shell's receptionist picker. Without `receptionist`, the one picked in this tab.
import { useParams, useRouter, useSearch } from 'wouter';
import { useSelection } from '../app/services';
import { CallScreen } from './CallScreen';

export const SCREEN_ROUTE = '/screen/:id';

export function screenPath(slug: string, id: string): string {
  return `/screen/${encodeURIComponent(id)}?receptionist=${encodeURIComponent(slug)}`;
}

/** Opens the call screen in a window of its own, for a second monitor. */
export function openCallScreen(base: string, slug: string, id: string): void {
  window.open(`${base}${screenPath(slug, id)}`, '_blank', 'noopener');
}

/** The `base` the app is served under, for `openCallScreen`. */
export function useScreenBase(): string {
  return useRouter().base;
}

export function CallScreenRoute() {
  const { id = '' } = useParams<{ id: string }>();
  const search = useSearch();
  const { slug: picked } = useSelection();
  const slug = new URLSearchParams(search).get('receptionist') || picked;
  return <CallScreen slug={slug} id={id} />;
}

// Which receptionist a screen shows, and what it says before there is one (PANT-3703). On a slow or busy computer the
// list of receptionists takes a while to arrive; until it answers the screen shows a loading line, never "No
// receptionist selected", since the top bar has no chooser yet either. When the list could not be read the screen
// says so and offers to try again. Only once the list answered and none is chosen is the empty state shown.
import type { ReactNode } from 'react';
import { EmptyState } from '../components/EmptyState';
import { Failed, Loading } from '../components/Loading';
import { useReceptionists } from './receptionists';
import { useSelection } from './services';

export type Chosen =
  | { state: 'chosen'; slug: string }
  | { state: 'loading'; slug: null }
  | { state: 'failed'; slug: null; retry(): void }
  | { state: 'none'; slug: null };

/** The chosen receptionist, or why there is none yet. A screen drawn without the list (on its own) knows only the choice. */
export function useChosen(): Chosen {
  const { slug } = useSelection();
  const { list, failed, reload, outside } = useReceptionists();
  if (slug) return { state: 'chosen', slug };
  if (outside) return { state: 'none', slug: null };
  if (failed) return { state: 'failed', slug: null, retry: () => void reload() };
  // Not answered yet, or answered with receptionists the top bar is about to choose from: still on its way.
  if (list === null || list.length > 0) return { state: 'loading', slug: null };
  return { state: 'none', slug: null };
}

/** What a screen shows in place of a receptionist's page while there is no chosen one. */
export function NoReceptionist({
  chosen,
  children = 'Choose a receptionist in the top bar.',
}: {
  chosen: Chosen;
  children?: ReactNode;
}) {
  if (chosen.state === 'chosen') return null;
  if (chosen.state === 'loading') return <Loading what="receptionists" lines={2} />;
  if (chosen.state === 'failed') {
    return <Failed retry={chosen.retry}>Could not read your receptionists.</Failed>;
  }
  return <EmptyState title="No receptionist selected">{children}</EmptyState>;
}

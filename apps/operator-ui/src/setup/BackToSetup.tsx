// The way back from a page that setup opened (PANT-3617): the address carries `from=setup`, so the link survives a
// reload and a sign-in in another tab. Elsewhere the page keeps its own way back.
import { Link, useSearch } from 'wouter';
import { BACK_TO_SETUP, openedFromSetup, SETUP_RETURN_PATH } from './paths';

/** True when the address says this page was opened from setup. */
export const useFromSetup = (): boolean => openedFromSetup(useSearch());

/** "Back to setup" when the page was opened from setup, the page's own way back otherwise. */
export function BackLink({ href, children }: { href: string; children: string }) {
  return useFromSetup() ? <Link href={SETUP_RETURN_PATH}>{BACK_TO_SETUP}</Link> : <Link href={href}>{children}</Link>;
}

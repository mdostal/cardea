// What the lists over several receptionists have in common (s34, PANT-3817): who could not be read, and the older pages.
import { useReceptionists } from '../app/receptionists';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import type { Pages } from './usePages';

/** Whose could not be read, by name; null when all could. */
export function useNotRead(pages: readonly { not_read: string[] }[] | null): string | null {
  const { nameOf } = useReceptionists();
  const slugs = [...new Set(pages?.flatMap((page) => page.not_read) ?? [])];
  return slugs.length === 0 ? null : new Intl.ListFormat('en').format(slugs.map(nameOf));
}

/** Some could not be read: said above the others, with the way to ask again. */
export function Partly({ who, retry }: { who: string; retry(): void }) {
  return (
    <div className="failed">
      <StatusLine tone="warn">{`${who}: the conversations could not be read. These are the others.`}</StatusLine>
      <Button variant="secondary" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

/** The next, older page. */
export function LoadMore({ list }: { list: Pages<unknown> }) {
  return (
    <>
      {list.moreFailed ? <StatusLine tone="warn">The older ones could not be read.</StatusLine> : null}
      {list.more ? (
        <Button variant="secondary" onClick={list.more}>
          Load more
        </Button>
      ) : null}
    </>
  );
}

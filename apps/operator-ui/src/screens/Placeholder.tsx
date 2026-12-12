import { EmptyState } from '../components/EmptyState';

export interface PlaceholderProps {
  title: string;
  /** The story that builds this screen. */
  story: string;
}

/** A screen that a later story replaces by editing its line in `src/app/routes.tsx`. */
export function Placeholder({ title, story }: PlaceholderProps) {
  return (
    <section aria-labelledby="screen-title">
      <h1 id="screen-title">{title}</h1>
      <EmptyState title="Not built yet">This screen comes with {story}.</EmptyState>
    </section>
  );
}

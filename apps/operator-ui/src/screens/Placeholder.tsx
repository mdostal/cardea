import { EmptyState } from '../components/EmptyState';

/** A screen that a later story replaces by editing its line in `src/app/routes.tsx`. */
export function placeholder(title: string, story: string) {
  function Screen() {
    return (
      <section aria-labelledby="screen-title">
        <h1 id="screen-title">{title}</h1>
        <EmptyState title="Not built yet">This screen comes with {story}.</EmptyState>
      </section>
    );
  }
  Screen.displayName = `Placeholder(${title})`;
  return Screen;
}

/** The first letter of a company's name, in a square. */
export function Tile({ name }: { name: string }) {
  return (
    <span className="tile-mark" aria-hidden="true">
      {[...name.trim()][0]?.toUpperCase() ?? '·'}
    </span>
  );
}

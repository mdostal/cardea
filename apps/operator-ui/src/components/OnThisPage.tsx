// Jump links to the parts of a long page. They stay in view on a wide screen while the page scrolls under them.
export function OnThisPage({ parts }: { parts: readonly (readonly [id: string, words: string])[] }) {
  return (
    <nav className="on-page" aria-label="On this page">
      {parts.map(([id, words]) => (
        <a key={id} href={`#${id}`}>
          {words}
        </a>
      ))}
    </nav>
  );
}

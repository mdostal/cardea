// The Doorway Voice mark (`.pHive/brand/logo/doorway-voice.svg`): the same geometry, coloured by the
// `.mark-*` classes in base.css so it follows the light and dark tokens.
export function Mark({ title = 'Cardea' }: { title?: string }) {
  return (
    <svg className="mark" viewBox="0 0 64 64" role="img" aria-label={title}>
      <path
        className="mark-arch"
        d="M11 57V30a21 21 0 0 1 42 0V57"
        fill="none"
        strokeWidth="5.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect className="mark-bar" x="19" y="34" width="6" height="12" rx="3" />
      <rect className="mark-voice" x="29" y="24" width="6" height="32" rx="3" />
      <rect className="mark-bar" x="39" y="30" width="6" height="20" rx="3" />
    </svg>
  );
}

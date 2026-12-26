// "Customize it" (PANT-3532): the optional entry after "Talk to it", on Home and on the start page's Connect. It
// opens on the spot to its three parts and is never counted as something missing.
import { useState } from 'react';
import { Link } from 'wouter';
import { Button } from '../components/Button';
import { customizeRolePath } from './paths';

const PARTS = [
  { part: 'voice', title: 'Voice', about: 'Hear them and pick one' },
  { part: 'persona', title: 'Persona', about: 'Ten to start from, or your own' },
  { part: 'character', title: 'Character', about: 'Give it a face, or none' },
] as const;

export function CustomizeParts({ slug }: { slug: string }) {
  return (
    <ul className="customize-parts">
      {PARTS.map(({ part, title, about }) => (
        <li key={part}>
          <Link href={customizeRolePath(slug, part)}>
            <strong>{title}</strong>
            <span className="small muted">{about}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The entry in the list "Get it ready". */
export function CustomizeIt({ slug }: { slug: string }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="customize-it" data-optional="yes">
      <span className="step-mark" aria-hidden="true">
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        >
          <path d="M2 5h7M12.5 5H14M2 11h2M7.5 11H14" />
          <circle cx="10.8" cy="5" r="1.7" />
          <circle cx="5.7" cy="11" r="1.7" />
        </svg>
      </span>
      <span className="step-text">
        <strong>Customize it</strong>
        <span className="small muted">Optional: its voice, how it comes across and its face.</span>
      </span>
      <Button variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Close' : 'Customize'}
      </Button>
      {open ? <CustomizeParts slug={slug} /> : null}
    </li>
  );
}

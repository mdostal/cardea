// An assistant as somebody you call (PANT-3518): its name, its look, what it does and a large "Call Emily" that
// starts a voice conversation right there. The live view under it says who is speaking, shows the transcript and
// has End. Typing is a small link. When voice cannot run, the button says what is missing and leads to it.
// Above the call button it says plainly when the assistant has been told nothing about the company yet.
import { Link } from 'wouter';
import { Initial } from '../customize/CharacterPart';
import { customizeRolePath } from '../customize/paths';
import { TalkWith } from '../screens/Talk';
import { useAssistantName } from './assistant-name';
import { KnowsNothing } from './knows';

export interface CallCardProps {
  /** The receptionist the call goes to. */
  slug: string;
  /** The assistant's name, as somebody wrote it. */
  name: string;
  /** What it does, in a few words. */
  does?: string | undefined;
  /** The company's name, for the line that says what it does not know yet. */
  company?: string | undefined;
}

/** What a card says while the assistant's name is not known. */
const UNNAMED = 'Your receptionist';

export function CallCard({ slug, name, does, company }: CallCardProps) {
  const title = `call-${slug}`;
  return (
    <article className="call-card card" aria-labelledby={title} data-slug={slug}>
      <div className="call-who">
        <div className="custom-face">
          <Initial name={name} />
        </div>
        <div>
          <h3 id={title}>{name}</h3>
          {does ? <p className="call-does">{does}</p> : null}
        </div>
      </div>
      <KnowsNothing slug={slug} name={name} company={company} />
      <TalkWith key={slug} slug={slug} name={name} embedded />
      <p className="small call-customize">
        <Link href={customizeRolePath(slug)}>Customize {name === UNNAMED ? 'it' : name}</Link>
      </p>
    </article>
  );
}

/** A call card for a receptionist known only by its short name: the assistant's name is read from the install. */
export function NamedCallCard({ slug, does }: { slug: string; does?: string | undefined }) {
  const name = useAssistantName(slug);
  return <CallCard slug={slug} name={name ?? UNNAMED} does={does} />;
}

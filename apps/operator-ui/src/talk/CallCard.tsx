// An assistant as somebody you call (PANT-3518): its name, its look, what it does and a large "Call Emily" that
// starts a voice conversation right there. The live view under it says who is speaking, shows the transcript and
// has End. Typing is a small link. When voice cannot run, the button says what is missing and leads to it.
// Above the call button it says plainly when the assistant has been told nothing about the company yet.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { useReceptionists } from '../app/receptionists';
import { useServices } from '../app/services';
import { UntrustedText } from '../components/UntrustedText';
import { Initial } from '../customize/CharacterPart';
import { heard, readyLines } from '../customize/FirstWordsPart';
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
  const { client } = useServices();
  const { list } = useReceptionists();
  const brand = company || list?.find((one) => one.slug === slug)?.organisation;
  const [inside, setInside] = useState(false);
  const [opening, setOpening] = useState<string>();
  useEffect(() => {
    let live = true;
    client.call('roles.show', {}).then(
      (result) => {
        if (live && result.kind === 'done')
          setInside(result.data.roles.some((role) => role.role === slug && role.audience === 'inside'));
      },
      () => {
        /* Keep the outside default when the roles are not visible. */
      },
    );
    client.call('settings.show', { slug }).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        const line = result.data.settings.find((row) => row.setting === 'calls.opening_line')?.value;
        if (typeof line === 'string' && line && line !== 'default') setOpening(line);
      },
      () => {
        /* A session without settings access keeps the introduction. */
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug]);
  const template = opening ?? readyLines('calls', inside)[0];
  const greeting =
    template && (brand || !template.includes('{answers_for}'))
      ? heard(template, name, brand || '')
      : `Hello, this is ${name}.`;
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
      <blockquote>
        <UntrustedText inline text={`“${greeting}”`} source="operator" label="First words" />
      </blockquote>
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

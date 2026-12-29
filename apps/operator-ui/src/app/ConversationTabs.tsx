import { useEffect, useState } from 'react';
import { Link, matchRoute, useRouter } from 'wouter';
import type { Section } from './routes';
import { useSelection, useServices } from './services';
import { useUnread } from './unread';
import { useWaiting } from './waiting';

function useMailbox(slug: string | null) {
  const { client } = useServices();
  const [connected, setConnected] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    setConnected(null);
    if (!slug) return;
    client.call('channels.list', { slug }).then(
      (result) => {
        if (
          current &&
          result.kind === 'done' &&
          result.data.channels.some(
            (row) => (row.adapter === 'channel.gmail' || row.adapter === 'channel.imap') && row.state !== 'failed',
          )
        )
          setConnected(slug);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [client, slug]);
  return !!slug && connected === slug;
}

export function ConversationTabs({ section, location }: { section: Section; location: string }) {
  const { parser } = useRouter();
  const { slug } = useSelection();
  const mail = useMailbox(slug);
  const { count: unread } = useUnread();
  const { count, label } = useWaiting();
  const active = section.screens.find((screen) => matchRoute(parser, screen.pattern ?? screen.path, location)[0])?.path;
  // One row (s34): the types of a conversation are buttons on the list itself; here stand the screens with a list of
  // their own.
  return (
    <nav aria-label="Conversations screens" className="section-tabs conversation-tabs">
      <ul>
        {section.screens.map(({ path, label: words }) => {
          if (path === '/inbox' && !mail) return null;
          const waiting = path === '/waiting';
          return (
            <li key={path} data-testid={waiting ? 'waiting-link' : undefined}>
              <Link href={path} aria-current={active === path ? 'page' : undefined}>
                {waiting ? <span className="sr-only">{`Waiting ${count}${label ? `, ${label}` : ''}`}</span> : null}
                <span aria-hidden={waiting || undefined}>{words}</span>
                {waiting ? (
                  <span aria-hidden="true" className="badge">
                    {count}
                  </span>
                ) : null}
                {path === '/messages' && unread ? (
                  <span className="badge">
                    {unread}
                    <span className="sr-only"> unread</span>
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

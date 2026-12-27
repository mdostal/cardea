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
  const all = active !== '/waiting' && active !== '/live';
  return (
    <>
      <nav aria-label="Conversations screens" className="section-tabs conversation-tabs">
        <ul>
          <li>
            <Link href="/calls" aria-current={all ? 'page' : undefined}>
              All
            </Link>
          </li>
          <li data-testid="waiting-link">
            <Link
              href="/waiting"
              aria-current={active === '/waiting' ? 'page' : undefined}
              aria-label={`Waiting ${count}${label ? `, ${label}` : ''}`}
            >
              Waiting{' '}
              <span aria-hidden="true" className="badge">
                {count}
              </span>
            </Link>
          </li>
          <li>
            <Link href="/live" aria-current={active === '/live' ? 'page' : undefined}>
              Live
            </Link>
          </li>
        </ul>
      </nav>
      {all && (
        <nav aria-label="Conversation kinds" className="section-tabs conversation-tabs">
          <ul>
            {section.screens.map(({ path, label }) => {
              if (path === '/waiting' || path === '/live' || (path === '/inbox' && !mail)) return null;
              return (
                <li key={path}>
                  <Link href={path} aria-current={active === path ? 'page' : undefined}>
                    {path === '/calls' ? 'Calls' : label}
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
      )}
    </>
  );
}

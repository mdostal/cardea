import { useEffect, useRef, useState } from 'react';
import { address, atDoor } from '../api/place';
import { useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';

export function JoinerSignIn({ slug }: { slug: string }) {
  if (!atDoor()) return <SignInView slug={slug} />;
  return (
    <section className="card settings-group" aria-label="Google sign-in">
      <h2>Sign in to Google Meet</h2>
      <p>Do this on this company's own page, on the computer it runs on.</p>
    </section>
  );
}

function SignInView({ slug }: { slug: string }) {
  const { session } = useServices();
  const [approval, setApproval] = useState('');
  const [message, setMessage] = useState('');
  const [frame, setFrame] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<{ stop: () => void; send: (event: unknown) => void } | null>(null);
  useEffect(() => {
    const leave = () => active.current?.stop();
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, []);

  async function start() {
    if (active.current) return;
    const token = session.token();
    if (!token || !window.isSecureContext) {
      setMessage('Use HTTPS or a localhost tunnel and sign in again.');
      return;
    }
    async function post(action: unknown) {
      const response = await fetch(address('/api/v1/ui/joiner-sign-in'), {
        method: 'POST',
        cache: 'no-store',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ slug, action }),
      });
      if (!response.ok) throw new Error('View unavailable');
      return response.json();
    }
    let id: string | undefined;
    let stopped = false;
    let queue = Promise.resolve();
    function stop() {
      if (stopped) return;
      stopped = true;
      active.current = null;
      setBusy(false);
      setFrame('');
      setMessage('Sign-in view closed.');
      if (id) void post({ id, event: 'close' }).catch(() => {});
    }
    function fail() {
      if (stopped) return;
      stop();
      setMessage(
        id
          ? 'The Google sign-in view ended. Check the joiner account before joining.'
          : 'Could not open Chrome. Check the separate display and profile, then request a new code.',
      );
    }
    active.current = {
      stop,
      send(event) {
        queue = queue
          .then(async () => {
            if (!stopped) await post({ id, event });
          })
          .catch(fail);
      },
    };
    setBusy(true);
    setMessage('Opening Chrome on the server…');
    setApproval('');
    try {
      id = (await post({ approval })).id;
      if (stopped) {
        await post({ id, event: 'close' });
        return;
      }
      while (!stopped) {
        const result = await post({ id, event: 'frame' });
        if (result.frame && !stopped) {
          setFrame(result.frame);
          setMessage('Click inside Google to type. Press Escape to return to the controls.');
        }
      }
    } catch {
      fail();
    }
  }
  return (
    <section className="card settings-group" aria-label="Google sign-in">
      <h2>Sign in to Google Meet</h2>
      {busy ? (
        <Button onClick={() => active.current?.stop()}>Close sign-in view</Button>
      ) : (
        <>
          <p>
            One browser session on the server for {slug} is approved with a one-time code made on the server, on
            purpose: no page makes that code. The view closes after ten minutes.
          </p>
          <AtATerminal command={`cardea ui pair --approve-joiner-sign-in ${slug}`} />
          <label>
            One-time approval code{' '}
            <input
              type="password"
              autoComplete="off"
              value={approval}
              onChange={(e) => setApproval(e.target.value.trim())}
            />
          </label>{' '}
          <Button disabled={!approval} onClick={start}>
            Open sign-in view
          </Button>
        </>
      )}
      <p role="status">{message}</p>
      {frame ? (
        <button
          type="button"
          className="joiner-view"
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            e.currentTarget.focus();
            active.current?.send({ x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.currentTarget.blur();
              return;
            }
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key !== 'Shift') active.current?.send({ key: e.shiftKey && e.key === 'Tab' ? 'Shift+Tab' : e.key });
          }}
        >
          <img draggable={false} src={`data:image/jpeg;base64,${frame}`} alt="Google sign-in on the separate display" />
        </button>
      ) : null}
    </section>
  );
}

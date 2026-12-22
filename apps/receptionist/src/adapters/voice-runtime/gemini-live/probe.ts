import { wsConnect } from './runtime.js';
import type { LiveConnect } from './session.js';
import type { LiveWire } from './wire.js';

// No conversation, guest data, tools or playback. Require actual output and a finished turn.
export function probeTurn(wire: LiveWire, voice: string, connect: LiveConnect = wsConnect): Promise<boolean> {
  return new Promise((resolve) => {
    const parse = wire.parser();
    const socket = connect(wire.url, wire.headers);
    let sent = false,
      heard = false,
      done = false;
    const timer = setTimeout(() => finish(false), 20000);
    function finish(ok: boolean) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok);
      socket.close();
    }
    socket.onClose(() => finish(false));
    socket.onMessage((frame) => {
      try {
        for (const event of parse(frame)) {
          if (event.type === 'ready' && !sent) {
            sent = true;
            socket.send(
              JSON.stringify({
                clientContent: { turns: [{ role: 'user', parts: [{ text: 'Say OK.' }] }], turnComplete: true },
              }),
            );
          } else if (sent && event.type === 'audio' && event.data) heard = true;
          else if (event.type === 'turn_complete') finish(heard);
        }
      } catch {
        finish(false);
      }
    });
    try {
      socket.send(wire.setup({ instructions: 'Answer briefly.', voice, functions: [], textOut: false }));
    } catch {
      finish(false);
    }
  });
}

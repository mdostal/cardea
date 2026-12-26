// A loopback transport for the fake carrier (s1-phone-twilio): the same signed webhooks and relay
// socket, sent over real HTTP and a real WebSocket to a listener on 127.0.0.1. The carrier signs the
// public address it believes it is calling; the bytes go to the local listener, as a tunnel would
// deliver them. The WebSocket client is a few lines of RFC 6455 (text frames and close only) because
// the built-in client cannot send the signature header. Test-only; loopback only.
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { Socket } from 'node:net';
import type { CarrierTransport } from './fake-carrier.js';

/** One client frame: FIN, the opcode, masked as a client must. */
function frame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  const length = payload.length;
  const header =
    length < 126
      ? Buffer.from([0x80 | opcode, 0x80 | length])
      : Buffer.from([0x80 | opcode, 0x80 | 126, length >> 8, length & 0xff]);
  if (length > 0xffff) throw new Error('the fake carrier sends short frames only');
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i++) masked[i] = (masked[i] as number) ^ (mask[i % 4] as number);
  return Buffer.concat([header, mask, masked]);
}

/** Reads the server's unmasked frames from a byte stream. */
function frameReader(onText: (text: string) => void, onClose: (code: number) => void): (chunk: Buffer) => void {
  let buffered = Buffer.alloc(0);
  return (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    for (;;) {
      if (buffered.length < 2) return;
      const opcode = (buffered[0] as number) & 0x0f;
      let length = (buffered[1] as number) & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffered.length < 4) return;
        length = buffered.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        throw new Error('the fake carrier reads short frames only');
      }
      if (buffered.length < offset + length) return;
      const payload = buffered.subarray(offset, offset + length);
      buffered = buffered.subarray(offset + length);
      if (opcode === 0x1) onText(payload.toString('utf8'));
      else if (opcode === 0x8) onClose(payload.length >= 2 ? payload.readUInt16BE(0) : 1005);
    }
  };
}

/** A transport that reaches Cardea at `localUrl` (`http://127.0.0.1:<port>`). Call `close()` after the test. */
export function loopbackTransport(localUrl: string): CarrierTransport & { close(): void } {
  const sockets = new Set<Socket>();
  return {
    // The wizard fixture rents the first 415 number from the loopback carrier.
    calledNumber: '+14155550100',
    post({ path, query, headers, body }) {
      return new Promise((resolve, reject) => {
        const req = httpRequest(
          `${localUrl}${path}${query === '' ? '' : `?${query}`}`,
          { method: 'POST', headers, agent: false },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
          },
        );
        req.on('error', reject);
        req.end(body);
      });
    },

    openRelay({ path, query, headers, relay }) {
      return new Promise((resolve, reject) => {
        const req = httpRequest(`${localUrl}${path}${query === '' ? '' : `?${query}`}`, {
          agent: false,
          headers: {
            connection: 'Upgrade',
            upgrade: 'websocket',
            'sec-websocket-version': '13',
            'sec-websocket-key': randomBytes(16).toString('base64'),
            ...headers,
          },
        });
        req.on('upgrade', (_res, socket, head) => {
          sockets.add(socket);
          let closedByServer = false;
          const read = frameReader(
            // A frame still on the wire when the caller hung up is dropped, as a carrier would.
            (text) => {
              if (relay.socket.isOpen()) relay.socket.send(text);
            },
            (code) => {
              closedByServer = true;
              relay.socket.close(code);
              socket.end(frame(0x8, Buffer.from([code >> 8, code & 0xff])));
            },
          );
          if (head.length > 0) read(head);
          socket.on('data', read);
          socket.on('close', () => {
            sockets.delete(socket);
            if (!closedByServer) relay.socket.close(1006);
          });
          socket.on('error', () => {});
          // What the scripted caller sends goes out as text frames; a hang-up closes the socket.
          relay.socket.onMessage((text) => {
            if (!socket.destroyed) socket.write(frame(0x1, Buffer.from(text, 'utf8')));
          });
          relay.socket.onClose(() => {
            if (!closedByServer && !socket.destroyed) socket.end(frame(0x8, Buffer.from([0x03, 0xe8])));
          });
          resolve();
        });
        // A refused handshake is an ordinary HTTP answer: the relay never opens.
        req.on('response', (res) => {
          res.resume();
          relay.socket.close(res.statusCode ?? 0);
          resolve();
        });
        req.on('error', reject);
        req.end();
      });
    },

    close() {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    },
  };
}

/** Waits on the clock, not on the event loop's turns, for something that crosses a real socket. */
export async function waitFor(check: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('the condition did not become true in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// A small IMAP server on the loopback address, so that the real client library runs against it and every command it
// sends can be read. It knows what the mail check uses: opening a folder, searching by address, fetching, waiting.
import { createServer, type Socket } from 'node:net';
import { ImapFlow } from 'imapflow';

export interface ServedMail {
  uid: number;
  raw: string;
  /** As IMAP writes it: `01-Mar-2026 09:00:00 +0000`. */
  at: string;
  flags?: string;
}

export async function imapServer() {
  const folders: Record<string, ServedMail[]> = { INBOX: [], Sent: [], Drafts: [] };
  const state = {
    folders,
    /** Every command, with the number of its connection in front. */
    commands: [] as string[],
    connections: 0,
    open: 0,
    /** Connections after this many are refused at login. */
    most: Number.POSITIVE_INFINITY,
    /** What a refused login is answered. */
    refusal: 'NO [UNAVAILABLE] too many connections',
    /** Flags of folders, such as `\\All`. */
    flags: {} as Record<string, string>,
    /** What the server says of whose folders are whose, as it stands in its answer to NAMESPACE. */
    namespace: undefined as undefined | string,
    /** Prefixes whose folders are listed only when asked for by that prefix; a refused one is not listed at all. */
    apart: {} as Record<string, 'listed' | 'refused'>,
    /** Folders that never answer once they are opened. */
    stuck: [] as string[],
    /** Called before each command is answered. */
    on: undefined as undefined | ((command: string) => void),
    /** Rows of these numbers are left out of what a header fetch gives, or come without a header. */
    missing: [] as number[],
    bare: [] as number[],
    /** Searches get no answer while this is set. */
    silent: false,
  };
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    const mine = ++state.connections;
    const refused = state.open >= state.most;
    state.open++;
    sockets.add(socket);
    socket.setNoDelay(true);
    let box: ServedMail[] = [];
    let idling = '';
    let rest = '';
    const say = (line: string) => socket.write(`${line}\r\n`);
    const answer = (line: string) => {
      if (idling) {
        if (line === 'DONE') say(`${idling} OK done`);
        idling = '';
        return;
      }
      const [, tag = '', command = '', args = ''] = /^(\S+) (UID \S+|\S+) ?(.*)$/i.exec(line) ?? [];
      const name = command.toUpperCase();
      state.commands.push(`${mine} ${name}${name === 'LOGIN' ? '' : ` ${args}`}`.trim());
      state.on?.(`${name} ${args}`);
      const [, reference = ''] = /^"?([^" ]*)"? /.exec(args) ?? [];
      if (name === 'LIST' && state.apart[reference] === 'refused') return say(`${tag} NO not allowed`);
      if (name === 'LIST' && !args.endsWith('""'))
        for (const path of Object.keys(folders))
          if (
            Object.keys(state.apart).every((prefix) => prefix === reference || !path.startsWith(prefix)) &&
            path.startsWith(reference) &&
            (/[*]/.test(args) || args.includes(path))
          )
            say(`* LIST (${state.flags[path] ?? ''}) "/" "${path}"`);
      if (name === 'CAPABILITY') say(`* CAPABILITY IMAP4rev1 IDLE${state.namespace ? ' NAMESPACE' : ''}`);
      if (name === 'NAMESPACE') say(`* NAMESPACE ${state.namespace}`);
      if (name === 'LOGIN' && refused) return say(`${tag} ${state.refusal}`);
      if (name === 'IDLE') {
        idling = tag;
        return say('+ idling');
      }
      if (name === 'EXAMINE' || name === 'SELECT') {
        const path = args.replaceAll('"', '');
        if (state.stuck.includes(path)) return;
        const found = folders[path];
        if (!found) return say(`${tag} NO [NONEXISTENT] no such folder`);
        box = found;
        say(`* ${box.length} EXISTS`);
        say('* OK [UIDVALIDITY 7] valid');
        say(`* OK [UIDNEXT ${Math.max(0, ...box.map(({ uid }) => uid)) + 1}] next`);
        return say(`${tag} OK [READ-ONLY] opened`);
      }
      if (name === 'UID SEARCH') {
        if (state.silent) return;
        const asked = [
          ...args.matchAll(/\b(?:HEADER "?)?(FROM|TO|CC|BCC|IN-REPLY-TO|MESSAGE-ID|REFERENCES)"? "?([^\s"()]+)/gi),
        ];
        const hits = box.filter(({ raw }) =>
          asked.some(([, field, value = '']) =>
            new RegExp(`^${field}:(.*)$`, 'im').exec(raw.split('\r\n\r\n')[0] ?? '')?.[1]?.includes(value),
          ),
        );
        say(`* SEARCH ${hits.map(({ uid }) => uid).join(' ')}`.trim());
      }
      if (name === 'UID FETCH') {
        const uids = (args.split(' ')[0] ?? '').split(',').flatMap((part) => {
          const [from = 0, to = from] = part.split(':').map(Number);
          return Array.from({ length: to - from + 1 }, (_, i) => from + i);
        });
        for (const [index, mail] of box.entries()) {
          if (!uids.includes(mail.uid) || state.missing.includes(mail.uid)) continue;
          const [head = ''] = mail.raw.split('\r\n\r\n');
          const partial = /BODY\.PEEK\[\]<0\.(\d+)>/i.exec(args);
          const names = /HEADER\.FIELDS \(([^)]*)\)/i.exec(args)?.[1]?.replaceAll('"', '');
          if (!partial && (!names || state.bare.includes(mail.uid))) {
            say(`* ${index + 1} FETCH (UID ${mail.uid} FLAGS () INTERNALDATE "${mail.at}")`);
            continue;
          }
          const heads = names
            ? `${head
                .split('\r\n')
                .filter((one) =>
                  names
                    .toLowerCase()
                    .split(' ')
                    .includes(one.split(':')[0]?.toLowerCase() ?? ''),
                )
                .join('\r\n')}\r\n\r\n`
            : undefined;
          // Both parts when both are asked for, as a mailbox search does.
          const items = [
            ...(heads === undefined || (partial && state.bare.includes(mail.uid))
              ? []
              : [`BODY[HEADER.FIELDS (${names})] {${Buffer.byteLength(heads)}}\r\n${heads}`]),
            ...(partial
              ? [
                  `BODY[]<0> {${Buffer.byteLength(mail.raw.slice(0, Number(partial[1])))}}\r\n${mail.raw.slice(0, Number(partial[1]))}`,
                ]
              : []),
          ];
          say(
            `* ${index + 1} FETCH (UID ${mail.uid} FLAGS (${mail.flags ?? ''}) INTERNALDATE "${mail.at}" ${items.join(' ')})`,
          );
        }
      }
      say(`${tag} OK done`);
    };
    socket.on('data', (data) => {
      const lines = (rest + data.toString()).split('\r\n');
      rest = lines.pop() ?? '';
      for (const line of lines) answer(line);
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      state.open--;
      sockets.delete(socket);
    });
    say(`* OK [CAPABILITY IMAP4rev1 IDLE${state.namespace ? ' NAMESPACE' : ''}] ready`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return Object.assign(state, {
    connect: () =>
      new ImapFlow({
        host: '127.0.0.1',
        port,
        secure: false,
        doSTARTTLS: false,
        logger: false,
        disableAutoIdle: true,
        auth: { user: 'desk@example.org', pass: 'x', loginMethod: 'LOGIN' },
      }),
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  });
}

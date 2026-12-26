// Shared set-up for the "improve for others" operation tests (s23-setting-and-approval, PANT-3499): a home with the
// receptionist `studio`, the real `cardea` program, the operator API and MCP over the real operations, the terminal
// approver, and a fake restater in place of the judge model. Invented slugs, lessons and words only; no network.
import { join } from 'node:path';
import { expect } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { LESSON_FORMAT, type Lesson, lessonFileText } from '../../src/share/lesson.js';
import type { RestateResult } from '../../src/share/restate.js';
import { addShare, approveShare, withShareStore } from '../../src/share/store.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { settingsHome } from '../settings/helpers.js';

export interface FakeLessons {
  /** What the fake restater gives, each with the version or call it came from. */
  lessons: { from: string; lesson: Lesson }[];
  refused: number;
  /** The `skip` set of every call, in order. */
  skips: string[][];
  /** Runs while the fake restater works, before it answers. */
  meanwhile?: () => Promise<unknown>;
}

/** The person at a terminal who types yes; `seen` keeps what they were shown. */
export function personAtTerminal() {
  const seen: string[] = [];
  return {
    seen,
    opts: {
      isTerminal: true,
      ask: async (question: string) => {
        seen.push(question);
        return 'yes';
      },
    },
  };
}

/** Stores a share of `lessons` from `studio` as the CLI would, approved when asked; returns its hash. */
export async function seedShare(home: string, id: string, lessons: readonly Lesson[], approve = false) {
  return withShareStore(home as never, async (store) => {
    const by = { at: 1, via: 'cli' };
    const hash = await addShare(
      store,
      {
        id,
        receptionist: 'studio',
        body: lessonFileText({ format: LESSON_FORMAT, share_id: id, lessons: [...lessons] }),
        kinds: [...new Set(lessons.map((l) => l.kind))],
        sources: [`src-${id}`],
      },
      by,
    );
    if (approve) expect(await approveShare(store, id, hash, by)).toBe(true);
    return hash;
  });
}

type ShareLessons = (home: string, slug: string, skip: ReadonlySet<string>) => Promise<RestateResult>;

/** `shareLessons` replaces the fake with a test's own (the s23-proof walk runs the real path with a fake judge). */
export async function shareHome(options: { shareLessons?: ShareLessons } = {}) {
  const fake: FakeLessons = { lessons: [], refused: 0, skips: [] };
  const fakeLessons: ShareLessons = async (_home, _slug, skip) => {
    fake.skips.push([...skip].sort());
    await fake.meanwhile?.();
    return {
      lessons: fake.lessons.filter((l) => !skip.has(l.from)),
      refused: Array.from({ length: fake.refused }, (_, i) => ({
        from: `refused-${i}`,
        kind: 'style_note' as const,
        refused: [{ layer: 'shape' as const, field: 'text', rule: 'digits' }],
      })),
      skipped: [],
      spentCents: 3,
      stopped: 'done',
    };
  };
  const shareLessons = options.shareLessons ?? fakeLessons;
  const h = await settingsHome({ services: () => ({ shareLessons }) });
  const services = { ...h.service, shareLessons } as unknown as OperationServices;
  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services });
  const app = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    control: createApiPlugin(operations, { home: h.home, services, approvals }),
  });
  await app.ready();
  const mcp = createMcpServer(operations, { home: h.home, services, approvals }, { scope: 'full' });

  /** POSTs one operation over the API with the full token. */
  const api = async (name: string, payload: object) => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/operations/${name}`,
      headers: bearer(TOKEN),
      payload,
    });
    return { status: res.statusCode, body: res.json() as Record<string, any> };
  };
  /** Calls one operation over MCP; the parsed envelope and whether it was an error. */
  const tool = async (name: string, input: object) => {
    const res = await mcp.callTool(name, input);
    // A result is the envelope after the line saying `untrusted` holds quoted data.
    const text = res.content[0]?.text ?? '{}';
    return { isError: res.isError === true, body: JSON.parse(text.slice(text.indexOf('{'))) as Record<string, any> };
  };
  /** `cardea <argv> --json` at the CLI, as a script with --yes when asked. */
  const cli = async (argv: string[], opts: Parameters<typeof h.run>[1] = {}) => {
    const res = await h.run([...argv, '--json'], opts);
    return { ...res, json: res.code === 0 && res.out !== '' ? JSON.parse(res.out) : undefined };
  };
  /** The person at the terminal types back the code shown; `shown` keeps what `cardea approve` printed and asked. */
  const approve = async (id: string) => {
    const shown: string[] = [];
    const res = await h.run(['approve', id], {
      isTerminal: true,
      ask: async (question: string) => {
        shown.push(question);
        return /Type "([A-Z0-9]{6})"/.exec(question)?.[1]?.toLowerCase() ?? '';
      },
    });
    return { ...res, shown: [res.out, ...shown].join('\n') };
  };
  const registry = async <T>(sql: string): Promise<T[]> => {
    const store = await openStore(join(h.home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    try {
      return await store.all<T>(sql);
    } finally {
      await store.close();
    }
  };
  /** Switches the setting on as a person at a terminal. */
  const switchOn = async () => {
    const res = await h.run(['share', 'set', 'on'], personAtTerminal().opts);
    expect(res.err, 'share set on').toBe('');
  };
  const list = async () => {
    const res = await cli(['share', 'list']);
    expect(res.err, 'share list').toBe('');
    return res.json as {
      on: boolean;
      repository: string | null;
      notice: string;
      help: string[];
      shares: { id: string; state: string; kinds: string[]; hash: string | null; file: string | null }[];
    };
  };
  const close = async () => {
    await mcp.close();
    await app.close();
  };
  return { h, fake, services, approvals, app, mcp, api, tool, cli, approve, registry, switchOn, list, close };
}

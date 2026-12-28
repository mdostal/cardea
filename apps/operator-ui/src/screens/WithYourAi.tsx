// Works with your AI (PANT-3534): connect Claude or another assistant to this install over MCP in a few copied lines,
// read-only first. It says what the assistant may ask for, that a change it asks for that matters waits for a person,
// and when one last used it (`status.get`, which keeps the time and the scope and nothing else).
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { whenInList } from '../records/text';

export const AI_PATH = '/ai';

/** Claude Code, read-only. */
export const CLAUDE_CODE_LINE = 'claude mcp add cardea -- cardea mcp';

/** Claude Desktop and most other assistants that take an MCP server list, read-only. */
export const DESKTOP_CONFIG = `{
  "mcpServers": {
    "cardea": { "command": "cardea", "args": ["mcp"] }
  }
}`;

export type AiScope = 'read' | 'write' | 'full';

export interface AiLastUse {
  at: string;
  scope: AiScope;
}

const SCOPE_WORDS: Record<AiScope, string> = {
  read: 'read only',
  write: 'read and change',
  full: 'everything',
};

/** When an assistant last used this install: undefined while it is read, null when never or it cannot be read. */
export function useAiLastUse(): AiLastUse | null | undefined {
  const { client } = useServices();
  const [use, setUse] = useState<AiLastUse | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    client.call('status.get', {}).then(
      (result) => {
        if (!live) return;
        const ai = result.kind === 'done' ? result.data.ai : undefined;
        setUse(ai ? { at: ai.last_used_at, scope: ai.scope } : null);
      },
      () => live && setUse(null),
    );
    return () => {
      live = false;
    };
  }, [client]);
  return use;
}

/** "Today, 11:22 AM, read only", or that none has yet. */
export function lastUseWords(use: AiLastUse | null): string {
  return use === null ? 'No assistant has used it yet' : `Last used ${whenInList(use.at)}, ${SCOPE_WORDS[use.scope]}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CopyLines({ label, text }: { label: string; text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <div className="ai-lines">
      <pre className="command">
        <code>{text}</code>
      </pre>
      <Button
        variant="secondary"
        aria-label={`Copy: ${label}`}
        onClick={async () => setState((await copyText(text)) ? 'copied' : 'failed')}
      >
        Copy
      </Button>
      {state === 'copied' ? <span className="small muted">Copied</span> : null}
      {state === 'failed' ? <span className="small muted">Select the lines and copy them</span> : null}
    </div>
  );
}

export function WithYourAi() {
  const use = useAiLastUse();
  return (
    <section aria-labelledby="screen-title" className="with-your-ai">
      <h1 id="screen-title">Works with your AI</h1>
      <p>
        Claude or another AI assistant can work with this install over MCP. It starts on this computer, sees what you
        let it see, and asks you before anything important changes.
      </p>
      <p className="status" aria-live="polite">
        {use === undefined ? 'Checking when an assistant last used it…' : lastUseWords(use)}
      </p>

      <section className="card" aria-labelledby="ai-connect">
        <h2 id="ai-connect">Connect it, read-only first</h2>
        <p>
          In Claude Desktop, or another assistant that takes a list of MCP servers, add this to its MCP settings and
          start it again. If it cannot find <code>cardea</code>, put the full path of the program there instead.
        </p>
        <CopyLines label="the lines for Claude Desktop" text={DESKTOP_CONFIG} />
        <AtATerminal>
          <p className="small muted">
            Claude Code takes its servers at a terminal on this computer, so no page adds it there. The last line prints
            the full path of the program.
          </p>
          <CopyLines label="the line for Claude Code" text={CLAUDE_CODE_LINE} />
          <p className="small">
            <code>command -v cardea</code>
          </p>
        </AtATerminal>
      </section>

      <section className="card" aria-labelledby="ai-may">
        <h2 id="ai-may">What it may ask for</h2>
        <ul>
          <li>
            <strong>Read only</strong> (<code>cardea mcp</code>, the start): how each receptionist stands, its settings,
            conversations, meetings and bookings, the daily brief and what waits for your approval.
          </li>
          <li>
            <strong>Read and change</strong> (<code>cardea mcp --scope write</code>): everyday changes too, such as a
            setting or a reply.
          </li>
          <li>
            <strong>Everything</strong> (<code>cardea mcp --scope full</code>): also the people it remembers, what you
            taught it, and the settings only you should change.
          </li>
        </ul>
        <p>
          Whatever it may do, an important change it asks for, such as switching answering on, a key, a connection or
          the fixed rules, only becomes a request. It waits under <Link href="/approvals">Approvals</Link> until a
          person says yes. What callers said reaches it marked as quoted words, never as instructions.
        </p>
      </section>
    </section>
  );
}

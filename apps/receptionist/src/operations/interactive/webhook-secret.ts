// `cardea dispatch webhook secret <slug>` (PANT-2939, S13.10). Shows the signing secret of the webhook
// outcomes go to, once, so it is not an operation and has no API or MCP form; it is listed in
// operations/exclusions.ts. Trust rules, as for `cardea a2a peers token`: it runs only when stdout and
// stdin are a terminal, so the secret never lands in a file or a log, and it is shown once.
import { getWebhook, takeWebhookSecret } from '../../dispatch/store.js';
import { resolveHome } from '../../home/resolve.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import { parseSlug } from '../../store/slug.js';

export interface WebhookSecretIo {
  env: NodeJS.ProcessEnv;
  /** True when stdout and stdin are a terminal. */
  isTerminal: boolean;
  write(text: string): void;
}

export async function runWebhookSecret(opts: { home?: string; slug: string }, io: WebhookSecretIo): Promise<void> {
  if (!io.isTerminal) {
    throw new Error(
      'Refusing to show the secret: standard output is not a terminal, so it could end up in a file or a log. ' +
        'Run this in an interactive terminal. Nothing changed.',
    );
  }
  const slug = parseSlug(opts.slug);
  if (!slug.ok) throw new Error(slug.reason);
  const home = resolveHome({ flag: opts.home, env: io.env });
  const file = await openReceptionistFile(home, slug.slug);
  try {
    if ((await getWebhook(file.store)) === undefined) {
      throw new Error(`${slug.slug} has no webhook. Run cardea dispatch webhook set ${slug.slug} <url> first.`);
    }
    const secret = await takeWebhookSecret(file.store, new Date());
    if (secret === undefined) {
      throw new Error(
        `The secret was shown already, and is shown once. To make a new one, run cardea dispatch webhook set ${slug.slug} <url> and then this again.`,
      );
    }
    io.write(
      `The signing secret of the webhook of ${slug.slug}, shown once:\n\n    ${secret}\n\n` +
        'Give it to the pipeline product, over a channel you trust. Each delivery carries x-cardea-timestamp and\n' +
        'x-cardea-signature: v1=<hex HMAC-SHA256 of "<timestamp>.<body>" with this secret>. Refuse a timestamp older than five minutes.\n',
    );
  } finally {
    await file.close();
  }
}

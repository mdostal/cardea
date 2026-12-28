import { deriveContactId } from '../contracts/contact.js';
import type { OutreachCheck, OutreachReason } from '../contracts/outreach.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { Store } from '../store/sqlite.js';

async function contact(store: Store, person: string) {
  return deriveContactId(await ensureContactSalt(store), person.startsWith('https://') ? 'linkedin' : 'email', person);
}
export async function markOutreach(store: Store, person: string, marked: boolean) {
  await store.run(
    marked ? 'INSERT OR IGNORE INTO outreach_marks(contact) VALUES (?)' : 'DELETE FROM outreach_marks WHERE contact=?',
    [await contact(store, person)],
  );
}

export async function stayOut(
  store: Store,
  channel: string,
  thread: string,
  person: string,
  resolve: () => Promise<OutreachCheck | undefined>,
) {
  const id = await contact(store, person);
  const marked = () => store.get('SELECT 1 FROM outreach_marks WHERE contact=?', [id]);
  let reason: OutreachReason | 'clear';
  try {
    if (await marked()) reason = 'marked';
    else {
      const tool = await resolve();
      reason = tool ? await tool.check(person) : 'clear';
      if (reason === 'clear' && (await marked())) reason = 'marked';
    }
  } catch {
    reason = 'unknown';
  }
  if (reason === 'clear') {
    await store.run('DELETE FROM outreach_skips WHERE channel=? AND thread=?', [channel, thread]);
    return false;
  }
  await store.run('INSERT OR REPLACE INTO outreach_skips(channel,thread,reason,checked_at) VALUES (?,?,?,?)', [
    channel,
    thread,
    reason,
    new Date().toISOString(),
  ]);
  return true;
}
export function outreachSkips(store: Store) {
  return store.all<{
    channel: 'channel.gmail' | 'channel.imap' | 'channel.linkedin-paste';
    thread: string;
    reason: OutreachReason;
    checked_at: string;
  }>('SELECT channel,thread,reason,checked_at FROM outreach_skips ORDER BY checked_at DESC LIMIT 50');
}

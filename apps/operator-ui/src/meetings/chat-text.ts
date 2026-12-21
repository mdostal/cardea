// Words for meeting chats (PANT-2758), from trusted codes and numbers only. Who wrote a message and
// what it says never pass through here: they go through `UntrustedText`.
import type { ChatImported } from '../api/operations';

export const CHAT_AUTHOR_LABEL = 'Written by, as the chat shows it, untrusted data';
export const CHAT_TEXT_LABEL = 'Chat message, untrusted data';

/** The largest chat the page sends, in UTF-8 bytes: the server's own limit. */
export const CHAT_MAX_BYTES = 1024 * 1024;

export const LAYOUTS: Record<string, string> = {
  panel_copy: 'copied from the chat panel',
  teams_copy: 'copied from Microsoft Teams',
  zoom_saved: 'saved by Zoom',
  zoom_recording: 'saved with a Zoom recording',
  meet_recording: 'saved with a Google Meet recording',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What an import found or stored, in one sentence; a dry run says what it would do. */
export function importSummary(result: ChatImported): string {
  const layout = LAYOUTS[result.layout] ?? 'a chat';
  const stored = result.dry_run ? `${result.added} would be stored` : `${result.added} stored`;
  const parts = [
    `${plural(result.found, 'message')} from ${plural(result.authors, 'person', 'people')}, ${layout}: ${stored}`,
  ];
  if (result.duplicates > 0) parts.push(`${plural(result.duplicates, 'duplicate')} left out`);
  if (result.system_lines > 0) parts.push(`${plural(result.system_lines, 'line')} the platform wrote left out`);
  if (result.unread_lines > 0) parts.push(`${plural(result.unread_lines, 'line')} not read`);
  if (result.shortened > 0) parts.push(`${plural(result.shortened, 'message')} shortened`);
  return `${parts.join('; ')}.`;
}

/** The time zone of this browser, which the operator's chat was copied in. */
export const browserTimeZone = (): string | undefined => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

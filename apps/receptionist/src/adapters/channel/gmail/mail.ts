import { z } from 'zod';
import type { MailSettings } from './settings.js';

const headers = z.array(z.object({ name: z.string(), value: z.string() }));
export interface Part {
  mimeType: string;
  headers?: { name: string; value: string }[] | undefined;
  filename?: string | undefined;
  body?: { data?: string | undefined; attachmentId?: string | undefined } | undefined;
  parts?: Part[] | undefined;
}
const part: z.ZodType<Part> = z.lazy(() =>
  z.object({
    mimeType: z.string(),
    headers: headers.optional(),
    filename: z.string().optional(),
    body: z.object({ data: z.string().optional(), attachmentId: z.string().optional() }).optional(),
    parts: z.array(part).optional(),
  }),
);
export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/);
export const message = z.object({ id, threadId: id, labelIds: z.array(z.string()).default([]), payload: part });
export type Message = z.infer<typeof message>;

export function header(p: Part, name: string) {
  return p.headers?.find((h) => h.name.toLowerCase() === name)?.value.trim() ?? '';
}

// Only descend into MIME containers, never attached messages, HTML or attachment references.
function plain(p: Part): string {
  if (p.filename || p.body?.attachmentId || /^attachment/i.test(header(p, 'content-disposition'))) return '';
  if (p.mimeType.startsWith('multipart/')) {
    for (const child of p.parts ?? []) {
      const text = plain(child);
      if (text) return text;
    }
  }
  if (p.mimeType !== 'text/plain' || !p.body?.data) return '';
  return (
    Buffer.from(p.body.data, 'base64url')
      .toString('utf8')
      .replaceAll('\r', '')
      .split(
        /^(?:\s*>|On .+ wrote:\s*$|-{2,}\s*(?:Original Message|Forwarded message).*|--\s*$|Sent from my .*)/im,
        1,
      )[0]
      ?.trim() ?? ''
  );
}

export function candidate(messages: Message[], address: string, s: MailSettings) {
  const last = messages.at(-1);
  if (
    !last ||
    !last.labelIds.includes(s.label) ||
    messages.some((m) => m.labelIds.some((l) => ['SENT', 'DRAFT', 'SPAM', 'TRASH'].includes(l)))
  )
    return;
  const p = last.payload;
  const from = header(p, 'from');
  const sender = (/^[^<>,\r\n]*<([^<>]+)>$/.exec(from)?.[1] ?? from).toLowerCase();
  const parent = header(p, 'message-id');
  const subject = header(p, 'subject');
  if (
    !z.email().safeParse(sender).success ||
    sender === address.toLowerCase() ||
    s.exclude.split(',').some((v) => v.trim().toLowerCase() === sender) ||
    !/^<[^<>\s]+@[^<>\s]+>$/.test(parent) ||
    /[\r\n]/.test(subject) ||
    Buffer.byteLength(subject) > 900 ||
    !/^(no)?$/i.test(header(p, 'auto-submitted'))
  )
    return;
  const text = plain(p);
  if (!text) return;
  return { sender, parent, subject, text, thread: last.threadId, ref: last.id };
}
export type Mail = NonNullable<ReturnType<typeof candidate>>;

export function draft(mail: Mail, address: string, text: string) {
  const raw = [
    'From: ' + z.email().parse(address),
    'To: ' + mail.sender,
    'Subject: ' + mail.subject,
    'In-Reply-To: ' + mail.parent,
    'References: ' + mail.parent,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(text.replace(/\r?\n/g, '\r\n'))
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? '',
  ].join('\r\n');
  return { message: { threadId: mail.thread, raw: Buffer.from(raw).toString('base64url') } };
}

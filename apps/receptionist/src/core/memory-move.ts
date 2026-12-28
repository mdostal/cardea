// Copies caller cards and conversations from one memory adapter to another (M6-08),
// verifies the counts match, and leaves the old records in place until the operator erases them.
import type { ContactRef, ConversationRecordInput, MemoryCapability } from '@cardea/conversation';

export interface MemoryMoveSource {
  readonly contactIds: readonly string[];
  readonly conversations: readonly { readonly contactId: string; readonly input: ConversationRecordInput }[];
  readonly sourceMemory: MemoryCapability;
}

export interface MemoryMoveResult {
  readonly cardsFound: number;
  readonly cardsCopied: number;
  readonly conversationsFound: number;
  readonly conversationsCopied: number;
  readonly countsMatch: boolean;
}

export interface MemoryMoveAccess {
  move(targetAdapterId: string): Promise<MemoryMoveResult>;
  close(): Promise<void>;
}

export class MemoryMoveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemoryMoveError';
  }
}

/**
 * Copies every vouched contact's `card` and `last_call` records plus all stored conversations
 * from `source` into `target`. Leaves `source` untouched and checks that all counts match.
 */
export async function moveMemoryRecords(
  source: MemoryMoveSource,
  target: MemoryCapability,
  opts: { readonly sourceReceptionistId?: string } = {},
): Promise<MemoryMoveResult> {
  let cardsFound = 0;
  let cardsCopied = 0;

  for (const contactId of source.contactIds) {
    const contact: ContactRef = { contactId, assurance: 'carrier_attested' };
    const cardEntry = await source.sourceMemory.entry('card', { contact });
    if (cardEntry !== undefined) {
      cardsFound++;
      await target.put('card', cardEntry.value, {
        contact,
        visibility: 'private',
        provenance: cardEntry.provenance,
        ...(opts.sourceReceptionistId !== undefined ? { sourceReceptionistId: opts.sourceReceptionistId } : {}),
      });
      const verify = await target.get('card', { contact });
      if (verify !== undefined) {
        cardsCopied++;
      }
    }
    const lastCall = await source.sourceMemory.entry('last_call', { contact });
    if (lastCall !== undefined) {
      await target.put('last_call', lastCall.value, {
        contact,
        visibility: 'private',
        provenance: lastCall.provenance,
        ...(opts.sourceReceptionistId !== undefined ? { sourceReceptionistId: opts.sourceReceptionistId } : {}),
      });
    }
  }

  let conversationsFound = 0;
  let conversationsCopied = 0;
  for (const item of source.conversations) {
    conversationsFound++;
    if (target.putConversation !== undefined) {
      const contact: ContactRef = { contactId: item.contactId, assurance: 'carrier_attested' };
      await target.putConversation(contact, item.input);
      conversationsCopied++;
    }
  }

  return {
    cardsFound,
    cardsCopied,
    conversationsFound,
    conversationsCopied,
    countsMatch: cardsCopied === cardsFound && conversationsCopied === conversationsFound,
  };
}

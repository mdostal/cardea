// Operator-side account memory service for `memory.account.set`, `memory.account.show`, and
// `memory.account.import` (M5-T, plan 4.8 & 4.11). Resolves phone numbers through `contactIdFor`
// and writes through the memory contract's `putForContact` on whichever memory adapter is selected.
import type { AdapterDescriptor, MemoryCapability } from '@cardea/conversation';
import { MEMORY_BUILTIN_ID, memoryBuiltin } from '../adapters/memory/builtin/index.js';
import { accountKeySchema, accountRulesOf } from '../answers/account-rules.js';
import { contactIdFor } from '../knowledge/contact-id.js';
import {
  checkFileSize,
  normaliseValidPhone,
  parseCsvRecords,
  sanitiseText,
} from '../knowledge/contact-import/parse.js';
import { KnowledgeRefusal } from '../knowledge/service.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { HomePath, Slug } from '../store/slug.js';
import { storeForScopeStorage } from '../store/storage.js';
import type { AdapterMechanism } from './main.js';

const REPORT_ROWS_MAX = 20;
const ACCOUNT_IMPORT_VALUE_MAX_CHARS = 4000;

export interface AccountRecord {
  readonly key: string;
  readonly value: string;
}

export interface AccountImportBucket {
  readonly count: number;
  readonly rows: readonly number[];
}

export interface AccountImportSkipped extends AccountImportBucket {
  readonly reasons: Readonly<Record<string, number>>;
}

export interface AccountImportReport {
  readonly file: string;
  readonly dry_run: boolean;
  readonly written: AccountImportBucket;
  readonly skipped: AccountImportSkipped;
}

export interface AccountMemoryAccess {
  set(input: { phone: string; key: string; value: string }): Promise<{ contactId: string; key: string }>;
  show(input: { phone: string; keys?: readonly string[] }): Promise<{ contactId: string; records: AccountRecord[] }>;
  importCsv(input: { fileName: string; text: string; dryRun: boolean }): Promise<AccountImportReport>;
  close(): Promise<void>;
}

function resolvePhoneContactId(contactSalt: string, phone: string): string {
  const normalised = normaliseValidPhone(phone);
  if (normalised === null) {
    throw new KnowledgeRefusal('Invalid phone number.');
  }
  return contactIdFor(contactSalt, 'phone', normalised);
}

export async function openAccountMemory(
  mechanism: Pick<AdapterMechanism, 'open' | 'registry'>,
  home: HomePath,
  slug: Slug,
): Promise<AccountMemoryAccess> {
  const runtime = mechanism.open(home);
  try {
    if ((await runtime.access.receptionist(slug)) === undefined) {
      throw new Error(`There is no receptionist ${slug}. Run cardea receptionist list to see them.`);
    }
    const descriptor =
      (mechanism.registry.get(MEMORY_BUILTIN_ID) as AdapterDescriptor<'memory'> | undefined) ?? memoryBuiltin;
    const scope = await runtime.access.scopeFor(slug, descriptor);
    const store = scope.storage === undefined ? undefined : storeForScopeStorage(scope.storage);
    if (store === undefined) {
      throw new Error(`The database of ${slug} could not be opened.`);
    }
    const contactSalt = await ensureContactSalt(store);
    const selected = await runtime.resolver.get(slug, 'memory');
    if (!selected.ok) {
      throw new KnowledgeRefusal(`Memory is not available: ${selected.reason}. Nothing was changed.`);
    }
    const memory = selected.instance as MemoryCapability;
    const adapterId = selected.adapterId;

    const requirePutForContact = () => {
      if (memory.putForContact === undefined) {
        throw new KnowledgeRefusal(`Account records are not supported by ${adapterId}.`);
      }
      return memory.putForContact.bind(memory);
    };

    const configuredKeys = async (): Promise<readonly string[]> => {
      const row = await store.getMeta('settings');
      if (typeof row !== 'string') return [];
      try {
        const parsed = JSON.parse(row) as { response_rules?: unknown };
        return accountRulesOf(parsed.response_rules)?.keys ?? [];
      } catch {
        return [];
      }
    };

    return {
      async set({ phone, key, value }) {
        const putForContact = requirePutForContact();
        const parsedKey = accountKeySchema.safeParse(key);
        if (!parsedKey.success) {
          throw new KnowledgeRefusal(parsedKey.error.issues[0]?.message ?? 'Invalid account key.');
        }
        const contactId = resolvePhoneContactId(contactSalt, phone);
        await putForContact(contactId, parsedKey.data, value);
        return { contactId, key: parsedKey.data };
      },

      async show({ phone, keys }) {
        const contactId = resolvePhoneContactId(contactSalt, phone);
        const targetKeys = keys !== undefined && keys.length > 0 ? keys : await configuredKeys();
        const records: AccountRecord[] = [];
        for (const key of targetKeys) {
          const val = await memory.get(key, {
            contact: { contactId, assurance: 'carrier_attested' },
          });
          if (val !== undefined) {
            records.push({ key, value: typeof val === 'string' ? val : JSON.stringify(val) });
          }
        }
        return { contactId, records };
      },

      async importCsv({ fileName, text, dryRun }) {
        const putForContact = requirePutForContact();
        checkFileSize(fileName, text);
        const records = parseCsvRecords(fileName, text);
        if (records.length === 0) {
          throw new KnowledgeRefusal(`${fileName}: CSV file is empty.`);
        }
        const header = records[0]!.fields.map((h) => h.trim().toLowerCase());
        const phoneIdx = header.indexOf('phone');
        const keyIdx = header.indexOf('key');
        const valueIdx = header.indexOf('value');
        if (phoneIdx === -1 || keyIdx === -1 || valueIdx === -1) {
          throw new KnowledgeRefusal(`${fileName}: CSV header must include phone, key, and value columns.`);
        }

        let writtenCount = 0;
        const writtenRows: number[] = [];
        let skippedCount = 0;
        const skippedRows: number[] = [];
        const skippedReasons: Record<string, number> = {};

        const recordSkip = (rowNumber: number, reason: string) => {
          skippedCount++;
          if (skippedRows.length < REPORT_ROWS_MAX) skippedRows.push(rowNumber);
          skippedReasons[reason] = (skippedReasons[reason] ?? 0) + 1;
        };

        for (let i = 1; i < records.length; i++) {
          const rowNumber = i;
          const fields = records[i]!.fields;
          const rawPhone = fields[phoneIdx] ?? '';
          const rawKey = fields[keyIdx] ?? '';
          const rawValue = fields[valueIdx] ?? '';

          const normalisedPhone = normaliseValidPhone(rawPhone);
          if (normalisedPhone === null) {
            recordSkip(rowNumber, 'invalid_phone');
            continue;
          }
          const parsedKey = accountKeySchema.safeParse(rawKey);
          if (!parsedKey.success) {
            recordSkip(rowNumber, 'invalid_key');
            continue;
          }
          const cleanValue = sanitiseText(rawValue, ACCOUNT_IMPORT_VALUE_MAX_CHARS);
          if (cleanValue.length === 0) {
            recordSkip(rowNumber, 'empty_value');
            continue;
          }

          if (!dryRun) {
            const contactId = contactIdFor(contactSalt, 'phone', normalisedPhone);
            await putForContact(contactId, parsedKey.data, cleanValue);
          }
          writtenCount++;
          if (writtenRows.length < REPORT_ROWS_MAX) writtenRows.push(rowNumber);
        }

        return {
          file: fileName,
          dry_run: dryRun,
          written: { count: writtenCount, rows: writtenRows },
          skipped: { count: skippedCount, rows: skippedRows, reasons: skippedReasons },
        };
      },

      close: () => runtime.close(),
    };
  } catch (error) {
    await runtime.close();
    throw error;
  }
}

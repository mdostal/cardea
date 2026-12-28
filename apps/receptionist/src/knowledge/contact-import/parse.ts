// Strict built-in CSV (RFC 4180) and vCard (3.0 / 4.0) reader for `contacts.import` (M5-K).
// Checks file size (10 MB), row count (20,000) and row size (16 KB) before any write.
// Strips control characters and bidirectional overrides, caps text fields at 200 characters,
// and normalises/validates email and phone values.
import { normaliseKey } from '@cardea/conversation/public';
import { KnowledgeRefusal } from '../service.js';

export const CONTACT_IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export const CONTACT_IMPORT_MAX_ROWS = 20_000;
export const CONTACT_IMPORT_MAX_ROW_BYTES = 16 * 1024;
export const CONTACT_TEXT_MAX_CHARS = 200;

export type ContactImportFormat = 'csv' | 'vcard';

export interface ColumnMap {
  readonly name?: string | undefined;
  readonly email?: string | undefined;
  readonly phone?: string | undefined;
  readonly org?: string | undefined;
}

export interface ParsedContactRow {
  /** 1-based data row number (excluding CSV header) or 1-based vCard index. */
  readonly rowNumber: number;
  readonly name: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly org: string | null;
  /** Count of non-empty email/phone values in this row that were dropped as invalid. */
  readonly droppedValues: number;
}

export interface ParseResult {
  readonly format: ContactImportFormat;
  readonly rows: readonly ParsedContactRow[];
}

// Control characters (C0, DEL, C1) and Unicode bidirectional formatting characters.
// biome-ignore lint/suspicious/noControlCharactersInRegex: strip C0/DEL/C1 control characters from imported contact text
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g;

/** Strips control chars and bidi overrides, trims, and caps to `max` characters. */
export function sanitiseText(raw: string, max = CONTACT_TEXT_MAX_CHARS): string {
  const cleaned = raw.replace(UNSAFE_CHARS, '').replace(/\s+/g, ' ').trim();
  return cleaned.length > max ? cleaned.slice(0, max).trim() : cleaned;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_PATTERN = /^\+?[0-9]{3,15}$/;

export function normaliseValidEmail(raw: string): string | null {
  const stripped = raw.replace(UNSAFE_CHARS, '').trim();
  if (stripped.length === 0) return null;
  const normalised = normaliseKey('email', stripped);
  if (normalised.length === 0 || normalised.length > 254) return null;
  return EMAIL_PATTERN.test(normalised) ? normalised : null;
}

export function normaliseValidPhone(raw: string): string | null {
  const stripped = raw.replace(UNSAFE_CHARS, '').trim().replace(/^tel:/i, '');
  if (stripped.length === 0) return null;
  // Must contain only phone-like characters before normalisation so arbitrary words with digits are rejected.
  if (!/^\+?[0-9 ().-]{3,32}$/.test(stripped)) return null;
  const normalised = normaliseKey('phone', stripped);
  if (normalised.length === 0) return null;
  return PHONE_PATTERN.test(normalised) ? normalised : null;
}

export function detectFormat(fileName: string, text: string, explicit?: ContactImportFormat): ContactImportFormat {
  if (explicit !== undefined) return explicit;
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.vcf') || lower.endsWith('.vcard')) return 'vcard';
  if (lower.endsWith('.csv')) return 'csv';
  const head = text
    .replace(/^\uFEFF/, '')
    .trimStart()
    .slice(0, 64)
    .toUpperCase();
  if (head.startsWith('BEGIN:VCARD')) return 'vcard';
  return 'csv';
}

export function checkFileSize(fileName: string, text: string): void {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > CONTACT_IMPORT_MAX_BYTES) {
    throw new KnowledgeRefusal(
      `${fileName}: file exceeds the 10 MB size limit (${bytes} bytes). Nothing was imported.`,
    );
  }
}

function checkRowSize(fileName: string, rowNumber: number, rowText: string): void {
  const bytes = Buffer.byteLength(rowText, 'utf8');
  if (bytes > CONTACT_IMPORT_MAX_ROW_BYTES) {
    throw new KnowledgeRefusal(
      `${fileName}: row ${rowNumber} exceeds the 16 KB row limit (${bytes} bytes). Nothing was imported.`,
    );
  }
}

function checkRowCount(fileName: string, count: number): void {
  if (count > CONTACT_IMPORT_MAX_ROWS) {
    throw new KnowledgeRefusal(`${fileName}: file exceeds the 20,000 row limit. Nothing was imported.`);
  }
}

// --- RFC 4180 CSV parser ------------------------------------------------------------------------

const DEFAULT_ALIASES: Readonly<Record<keyof ColumnMap, readonly string[]>> = {
  name: ['name', 'full name', 'fullname', 'fn'],
  email: ['email', 'e-mail', 'email address', 'mail'],
  phone: ['phone', 'telephone', 'tel', 'phone number', 'mobile'],
  org: ['org', 'organization', 'organisation', 'company'],
};

export interface RawCsvRecord {
  readonly fields: readonly string[];
  readonly rawText: string;
}

export function parseCsvRecords(fileName: string, input: string): RawCsvRecord[] {
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  const records: RawCsvRecord[] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let recordStart = 0;

  const pushRecord = (endIndex: number) => {
    fields.push(field);
    const rawText = text.slice(recordStart, endIndex);
    // Skip trailing completely empty line at EOF.
    if (fields.length === 1 && fields[0] === '' && endIndex >= text.length) {
      fields = [];
      field = '';
      return;
    }
    const rowNumber = records.length; // 0 = header, 1+ = data rows
    checkRowSize(fileName, rowNumber === 0 ? 1 : rowNumber, rawText);
    if (records.length > CONTACT_IMPORT_MAX_ROWS) {
      checkRowCount(fileName, records.length);
    }
    records.push({ fields, rawText });
    fields = [];
    field = '';
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      if (field.length === 0) {
        inQuotes = true;
      } else {
        field += ch;
      }
    } else if (ch === ',') {
      fields.push(field);
      field = '';
    } else if (ch === '\r') {
      pushRecord(i);
      if (text[i + 1] === '\n') i++;
      recordStart = i + 1;
    } else if (ch === '\n') {
      pushRecord(i);
      recordStart = i + 1;
    } else {
      field += ch;
    }
  }
  if (inQuotes) {
    throw new KnowledgeRefusal(`${fileName}: unterminated quoted field in CSV. Nothing was imported.`);
  }
  if (recordStart < text.length || fields.length > 0 || field.length > 0) {
    pushRecord(text.length);
  }
  return records;
}

function resolveCsvColumns(
  fileName: string,
  header: readonly string[],
  map?: ColumnMap,
): Record<keyof ColumnMap, number> {
  const lower = header.map((h) => h.trim().toLowerCase());
  const find = (key: keyof ColumnMap): number => {
    const explicit = map?.[key];
    if (explicit !== undefined) {
      const idx = lower.indexOf(explicit.trim().toLowerCase());
      if (idx === -1) {
        throw new KnowledgeRefusal(
          `${fileName}: mapped column "${explicit}" for ${key} was not found in the CSV header. Nothing was imported.`,
        );
      }
      return idx;
    }
    for (const alias of DEFAULT_ALIASES[key]) {
      const idx = lower.indexOf(alias);
      if (idx !== -1) return idx;
    }
    return -1;
  };
  return {
    name: find('name'),
    email: find('email'),
    phone: find('phone'),
    org: find('org'),
  };
}

function parseCsv(fileName: string, text: string, map?: ColumnMap): ParsedContactRow[] {
  const records = parseCsvRecords(fileName, text);
  if (records.length === 0) return [];
  const dataCount = records.length - 1;
  checkRowCount(fileName, dataCount);
  const cols = resolveCsvColumns(fileName, (records[0] as RawCsvRecord).fields, map);
  const rows: ParsedContactRow[] = [];
  for (let i = 1; i < records.length; i++) {
    const rec = records[i] as RawCsvRecord;
    const rawName = cols.name >= 0 ? (rec.fields[cols.name] ?? '') : '';
    const rawEmail = cols.email >= 0 ? (rec.fields[cols.email] ?? '') : '';
    const rawPhone = cols.phone >= 0 ? (rec.fields[cols.phone] ?? '') : '';
    const rawOrg = cols.org >= 0 ? (rec.fields[cols.org] ?? '') : '';

    const name = sanitiseText(rawName);
    const org = sanitiseText(rawOrg);
    let droppedValues = 0;

    let email: string | null = null;
    if (rawEmail.trim().length > 0) {
      email = normaliseValidEmail(rawEmail);
      if (email === null) droppedValues++;
    }

    let phone: string | null = null;
    if (rawPhone.trim().length > 0) {
      phone = normaliseValidPhone(rawPhone);
      if (phone === null) droppedValues++;
    }

    rows.push({
      rowNumber: i,
      name: name.length > 0 ? name : null,
      email,
      phone,
      org: org.length > 0 ? org : null,
      droppedValues,
    });
  }
  return rows;
}

// --- vCard 3.0 / 4.0 parser ---------------------------------------------------------------------

function unescapeVcard(value: string): string {
  return value.replace(/\\n/gi, ' ').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
}

function parseVcard(fileName: string, input: string): ParsedContactRow[] {
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  // Unfold RFC 2425 / 6350 folded lines: CRLF or LF followed by a single space or tab.
  const unfolded = text.replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);

  const rows: ParsedContactRow[] = [];
  let inCard = false;
  let cardLines: string[] = [];

  const finishCard = () => {
    const rowNumber = rows.length + 1;
    checkRowCount(fileName, rowNumber);
    const rawCard = cardLines.join('\n');
    checkRowSize(fileName, rowNumber, rawCard);

    let fn: string | null = null;
    let nName: string | null = null;
    let email: string | null = null;
    let phone: string | null = null;
    let org: string | null = null;
    let droppedValues = 0;

    for (const line of cardLines) {
      const colon = line.indexOf(':');
      if (colon === -1) continue;
      const head = line.slice(0, colon);
      const rawValue = line.slice(colon + 1);
      // Strip optional group prefix (e.g. "item1.EMAIL;TYPE=WORK") and parameters.
      const propPart = (head.split(';')[0] ?? '').trim();
      const dot = propPart.lastIndexOf('.');
      const prop = (dot >= 0 ? propPart.slice(dot + 1) : propPart).toUpperCase();

      if (prop === 'FN' && fn === null) {
        const cleaned = sanitiseText(unescapeVcard(rawValue));
        if (cleaned.length > 0) fn = cleaned;
      } else if (prop === 'N' && nName === null) {
        const parts = rawValue.split(';').map((p) => unescapeVcard(p).trim());
        const family = parts[0] ?? '';
        const given = parts[1] ?? '';
        const combined = sanitiseText([given, family].filter((p) => p.length > 0).join(' '));
        if (combined.length > 0) nName = combined;
      } else if (prop === 'EMAIL') {
        const val = unescapeVcard(rawValue).trim();
        if (val.length > 0) {
          const valid = normaliseValidEmail(val);
          if (valid === null) {
            droppedValues++;
          } else if (email === null) {
            email = valid;
          }
        }
      } else if (prop === 'TEL') {
        const val = unescapeVcard(rawValue).trim();
        if (val.length > 0) {
          const valid = normaliseValidPhone(val);
          if (valid === null) {
            droppedValues++;
          } else if (phone === null) {
            phone = valid;
          }
        }
      } else if (prop === 'ORG' && org === null) {
        const first = unescapeVcard(rawValue.split(';')[0] ?? '');
        const cleaned = sanitiseText(first);
        if (cleaned.length > 0) org = cleaned;
      }
      // All other properties are ignored.
    }

    rows.push({
      rowNumber,
      name: fn ?? nName,
      email,
      phone,
      org,
      droppedValues,
    });
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const upper = trimmed.toUpperCase();
    if (upper === 'BEGIN:VCARD') {
      inCard = true;
      cardLines = [line];
    } else if (upper === 'END:VCARD') {
      if (inCard) {
        cardLines.push(line);
        finishCard();
        inCard = false;
        cardLines = [];
      }
    } else if (inCard) {
      cardLines.push(line);
    }
  }
  return rows;
}

/** Parses a CSV or vCard contact file, enforcing size, row count and row size limits before any write. */
export function parseContactImport(
  fileName: string,
  text: string,
  opts: { format?: ContactImportFormat | undefined; map?: ColumnMap | undefined } = {},
): ParseResult {
  checkFileSize(fileName, text);
  const format = detectFormat(fileName, text, opts.format);
  const rows = format === 'vcard' ? parseVcard(fileName, text) : parseCsv(fileName, text, opts.map);
  return { format, rows };
}

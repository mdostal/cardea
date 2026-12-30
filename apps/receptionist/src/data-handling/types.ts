// What an operator holding other people's data can do with it (m5-forget-export-retention): erase one
// person, export a receptionist's knowledge, and delete what is older than the period they set. Types
// only, so the operations layer can name them without importing the code that deletes.
import type { AuditActor, AuditSurface } from '../log/audit.js';

/** One person, named by exactly one of these. A phone number and an email are turned into contact ids in code. */
export interface PersonRef {
  phone?: string;
  email?: string;
  /** A contact id as `calls show` and `messages show` print it. */
  contact?: string;
}

/** Who asked, for the audit row. */
export interface DataHandlingBy {
  actor: AuditActor;
  via: AuditSurface;
  client?: string;
  tokenId?: string;
}

/** What is stored about one person, as numbers only. */
export interface PersonCounts {
  people: number;
  knowledge: number;
  memory: number;
  calls: number;
  turns: number;
  events: number;
  messages: number;
  recordings: number;
  /** Meetings this person organised, when they were named by email. */
  meetings: number;
  audit: number;
}

export interface RecordingCounts {
  /** Deleted from this machine or at the provider. */
  deleted: number;
  /** Still held by the provider: it offers no deletion, or it refused. */
  held: number;
}

export interface ForgetResult {
  /** False when nothing about this person was found (an earlier erase may already have finished). */
  found: boolean;
  adapter: string;
  erased: Omit<PersonCounts, 'recordings'>;
  recordings: RecordingCounts;
  /** The provider's ids of the recordings it still holds, so they can be deleted there. */
  heldRecordingIds: string[];
  notes: string[];
}

export interface ExportInput {
  to: string;
  /** One person only; the whole knowledge without it. */
  person?: PersonRef;
  /** Over the API or MCP the file must be under `<home>/exports/`. */
  surface: AuditSurface;
}

export interface ExportCounts {
  nodes: number;
  keys: number;
  edges: number;
  /** Remembered calls and account records of one person; only in the export of one person. */
  remembered: number;
}

export interface ExportResult {
  file: string;
  counts: ExportCounts;
  notes: string[];
}

export interface RetentionReport {
  dryRun: boolean;
  /** The periods in force, in days; null keeps. */
  periods: { transcripts_days: number | null; contacts_days: number | null; recordings_days: number | null };
  transcripts: { calls: number; turns: number; events: number };
  recordings: RecordingCounts & { due: number };
  contacts: { people: number; calls: number; messages: number };
  /** Meetings that ended longer ago than `keep_days`; null keeps them. */
  meetings: { keep_days: number | null; deleted: number };
  notes: string[];
}

/** One receptionist's stored data, opened for these operations; the caller closes it. */
export interface DataHandlingAccess {
  /** What `forget` would delete. Changes nothing; refuses for the same reasons. */
  count(person: PersonRef): Promise<PersonCounts & { adapter: string }>;
  /** `approvalId`: the approval that is being carried out; every other one that names the person goes. */
  forget(person: PersonRef, by: DataHandlingBy, approvalId?: string): Promise<ForgetResult>;
  exportKnowledge(input: ExportInput): Promise<ExportResult>;
  retention(opts: { dryRun: boolean }, by: DataHandlingBy): Promise<RetentionReport>;
  close(): Promise<void>;
}

/** A refusal in Cardea's own words; it holds no name, number, address or stored text. */
export class DataHandlingRefusal extends Error {
  override name = 'DataHandlingRefusal';
}

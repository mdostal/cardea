// Inbound triage (PANT-2942, S13.7): vetting signals, the four-way router and the quarantine.
export { type Classification, ClassificationSchema, classify, SENDER_KINDS } from './classify.js';
export {
  getInboxThread,
  INBOUND_PREVIEW_MAX,
  INBOX_LANES,
  type InboxLane,
  type InboxReply,
  type InboxThread,
  laneOf,
  listInbox,
  OPERATOR_QUARANTINE_NOTE,
  quarantineThread,
  recordInbound,
} from './inbound.js';
export {
  displayNameOf,
  type MailMessage,
  type MailTriage,
  type MailTriageDeps,
  mailAuthOf,
  mailTriage,
  triageInputOf,
  utcOffsetOf,
  type VettedMail,
  workingHoursOf,
} from './mail.js';
export {
  getQuarantined,
  listQuarantine,
  type QuarantineEntry,
  quarantineMessage,
  releaseQuarantined,
  threadQuarantined,
  threadReleased,
} from './quarantine.js';
export { decideRoute, type RouteFacts } from './route.js';
export { decideTriage, recordTriage, type TriageOutcome, type TriageRecordDeps, triageMessage } from './service.js';
export { FREE_MAIL_DOMAINS, MIN_OVERLAP_MINUTES, YOUNG_DOMAIN_DAYS } from './signals.js';
export {
  createTriage,
  HELD_LOOKUP_NOTE,
  heldWhyOf,
  RELEASED_NOTE,
  TRIAGE_FAILED_NOTE,
  type Triage,
  type TriageDeps,
} from './triage.js';
export * from './types.js';

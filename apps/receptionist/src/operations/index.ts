import { CHEATSHEET_OPERATIONS } from './ops/cheatsheet.js';
import { DISPATCH_OPERATIONS } from './ops/dispatch.js';
import { INBOUND_OPERATIONS } from './ops/inbound.js';
import { dmConfigure, dmIntake, linkedinMarkSentOperation, linkedinPasteOperation } from './ops/linkedin.js';
import { mailSearchOperation, mailThreadOperation } from './ops/mail.js';
import { outreachMark, outreachUnmark } from './ops/outreach.js';
import { assignLine, fallbackLine, listLines, nameLookupLine, releaseLine } from './ops/phone-lines.js';
import { QUARANTINE_OPERATIONS } from './ops/quarantine.js';
import { setupApplyOperation } from './ops/setup-apply.js';
import { SETUP_GUIDE_OPERATIONS } from './ops/setup-guide.js';
import { SHARE_OPERATIONS } from './ops/share.js';
import { SHARE_EXPORT_OPERATIONS } from './ops/share-export.js';
import { THREADS_OPERATIONS } from './ops/threads.js';
import { TRUST_OPERATIONS } from './ops/trust.js';
import { VALUE_OPERATIONS } from './ops/value.js';
// The one operations registry. Add an operation by defining it under ops/ and listing it here; the
// CLI wraps it with registerOperationCommand and F6b exposes it on the operator API and MCP.

import { A2A_OPERATIONS } from './ops/a2a.js';
import { adaptersCheckOperation, adaptersListOperation, adaptersShowOperation } from './ops/adapters.js';
import { receptionistAnswersForOperation } from './ops/answers-for.js';
import { approvalsListOperation, approvalsRanOutOperation } from './ops/approvals.js';
import { ASSISTANT_GREETINGS_OPERATIONS } from './ops/assistant-greetings.js';
import { ASSISTANTS_OPERATIONS } from './ops/assistants.js';
import { BOOKING_OPERATIONS } from './ops/booking.js';
import { BRIEF_OPERATIONS } from './ops/brief.js';
import { callsEventsOperation, callsLiveListOperation } from './ops/call-events.js';
import { callsCompareOperation, callsListOperation, callsNotesOperation, callsShowOperation } from './ops/calls.js';
import { callsActionsSendOperation } from './ops/calls-actions.js';
import {
  callsImproveAcceptOperation,
  callsImproveApplyOperation,
  callsImproveListOperation,
  callsImproveOperation,
  callsImproveUndoOperation,
} from './ops/calls-improve.js';
import { callsItemsOperation, callsItemsTickOperation } from './ops/calls-items.js';
import { callsJudgeOperation, callsScoreOperation } from './ops/calls-judge.js';
import { callsArchiveOperation, callsLabelOperation } from './ops/calls-label.js';
import {
  callsLiveEndOperation,
  callsLiveForwardOperation,
  callsLiveReleaseOperation,
  callsLiveSayOperation,
  callsLiveTakeOperation,
} from './ops/calls-live.js';
import {
  callsRecordingFetchOperation,
  callsRecordingStartOperation,
  callsRecordingStopOperation,
} from './ops/calls-recording.js';
import { callsReviewExportOperation, callsReviewOperation, callsReviewsOperation } from './ops/calls-review.js';
import {
  channelsAudienceOperation,
  channelsConnectOperation,
  channelsDisconnectOperation,
  channelsListOperation,
} from './ops/channels.js';
import { CHARACTER_OPERATIONS } from './ops/character.js';
import { CHARACTER_FLAYR_OPERATIONS } from './ops/character-flayr.js';
import { CONTACTS_OPERATIONS } from './ops/contacts.js';
import { CONTACTS_CARD_OPERATIONS } from './ops/contacts-card.js';
import { contactsImportOperation } from './ops/contacts-import.js';
import { CONTACTS_LINKS_OPERATIONS } from './ops/contacts-links.js';
import { contactsListOperation } from './ops/contacts-list.js';
import { CONTACTS_OUTBOX_OPERATIONS } from './ops/contacts-outbox.js';
import { CONTACTS_SINK_OPERATIONS } from './ops/contacts-sink.js';
import { CONVERSATIONS_OPERATIONS } from './ops/conversations.js';
import { CUSTOMIZE_OPERATIONS } from './ops/customize.js';
import { contactsForgetOperation, memoryExportOperation, retentionRunOperation } from './ops/data-handling.js';
import { DESK_OPERATIONS } from './ops/desk.js';
import { doctorFixOperation, doctorRunOperation, setupChromeOperation } from './ops/doctor.js';
import {
  existingNumbersAddOperation,
  existingNumbersListOperation,
  existingNumbersRetireOperation,
  existingNumbersVerifyOperation,
} from './ops/existing-numbers.js';
import { FORWARD_OPERATIONS } from './ops/forward.js';
import { HANDOVER_OPERATIONS } from './ops/handover.js';
import { initOperation } from './ops/init.js';
import { insightsShowOperation } from './ops/insights.js';
import {
  intakeApplyOperation,
  intakeDraftOperation,
  intakeListOperation,
  intakeNoteOperation,
  intakeRemoveOperation,
  intakeReviewOperation,
  intakeShowOperation,
  intakeWaysOperation,
} from './ops/intake.js';
import { intakeRehearseOperation, intakeTestCallsOperation } from './ops/intake-test-calls.js';
import { KNOWLEDGE_OPERATIONS, knowledgePublicOperation } from './ops/knowledge.js';
import { KNOWLEDGE_DRAFT_OPERATIONS } from './ops/knowledge-draft.js';
import { KNOWLEDGE_FACTS_OPERATIONS } from './ops/knowledge-facts.js';
import { KNOWLEDGE_SCAN_OPERATIONS } from './ops/knowledge-scan.js';
import {
  receptionistBackupOperation,
  receptionistReleaseOperation,
  receptionistRemoveOperation,
  receptionistRestoreOperation,
} from './ops/lifecycle.js';
import { MEETING_CONTACT_OPERATIONS } from './ops/meeting-contacts.js';
import { MEETINGS_OPERATIONS } from './ops/meetings.js';
import { MEETINGS_CAPTURE_OPERATIONS } from './ops/meetings-capture.js';
import { MEETINGS_CHAT_OPERATIONS } from './ops/meetings-chat.js';
import { MEETINGS_COMPANION_OPERATIONS } from './ops/meetings-companion.js';
import { MEETINGS_COMPANION_REPLY_OPERATIONS } from './ops/meetings-companion-replies.js';
import { MEETINGS_COMPANION_SLACK_OPERATIONS } from './ops/meetings-companion-slack.js';
import { MEETINGS_COVER_OPERATIONS } from './ops/meetings-cover.js';
import { MEETINGS_FALLBACK_OPERATIONS } from './ops/meetings-fallback.js';
import { MEETINGS_NETWORKING_OPERATIONS } from './ops/meetings-networking.js';
import { MEETING_NOTES_TO_OPERATIONS } from './ops/meetings-notes-to.js';
import { MEETINGS_PANEL_OPERATIONS } from './ops/meetings-panel.js';
import { meetingsResearchOperation } from './ops/meetings-research.js';
import { meetingsStanceOperation, meetingsStanceStatusOperation } from './ops/meetings-stance.js';
import { meetingsSyncOperation } from './ops/meetings-sync.js';
import { MEETINGS_TEST_CALL_OPERATIONS } from './ops/meetings-test-call.js';
import { MEETINGS_TRANSCRIPT_OPERATIONS } from './ops/meetings-transcript.js';
import { MEETINGS_YOURS_OPERATIONS } from './ops/meetings-yours.js';
import { MEMORY_ACCOUNT_OPERATIONS } from './ops/memory-account.js';
import { MEMORY_CARDS_OPERATIONS } from './ops/memory-cards.js';
import { MEMORY_MOVE_OPERATIONS } from './ops/memory-move.js';
import { messagesListOperation, messagesMarkReadOperation, messagesShowOperation } from './ops/messages.js';
import {
  numbersBindOperation,
  numbersBuyOperation,
  numbersSearchOperation,
  tunnelStatusOperation,
} from './ops/numbers.js';
import { OPERATOR_ADDRESS_OPERATIONS } from './ops/operator-address.js';
import { OPERATOR_CALL_OPERATIONS } from './ops/operator-call.js';
import { OUTGOING_OPERATIONS } from './ops/outgoing.js';
import { PHONE_AGENT_OPERATIONS } from './ops/phone-agent.js';
import { POLICY_OPERATIONS } from './ops/policy.js';
import { PUBLIC_ADDRESS_OPERATIONS } from './ops/public-address.js';
import {
  receptionistAddOperation,
  receptionistListOperation,
  receptionistRenameOperation,
} from './ops/receptionist.js';
import { REPLIES_OPERATIONS } from './ops/replies.js';
import { ROOM_SOUND_OPERATIONS } from './ops/room-sound.js';
import { RULES_OPERATIONS } from './ops/rules.js';
import { scenarioApplyOperation } from './ops/scenario.js';
import { SCREEN_OPERATIONS } from './ops/screen.js';
import {
  settingsAdapterOperation,
  settingsInstallSetOperation,
  settingsInstallShowOperation,
  settingsRecordingOperation,
  settingsSetOperation,
  settingsShowOperation,
  settingsThinkingOperation,
  settingsWizardOperation,
} from './ops/settings.js';
import { SETUP_CHAT_OPERATIONS } from './ops/setup-chat.js';
import { setupTalkStartOperation } from './ops/setup-talk.js';
import { statusGetOperation } from './ops/status.js';
import { storageBackupOperation, storageBackupsOperation, storageConnectOperation } from './ops/storage.js';
import { talkEndOperation, talkSayOperation, talkStartOperation, talkVoiceOperation } from './ops/talk.js';
import { tokenRotateOperation } from './ops/token.js';
import { tryEndOperation, trySayOperation, tryStartOperation } from './ops/try.js';
import {
  uiPushKeyOperation,
  uiPushSubscribeOperation,
  uiPushUnsubscribeOperation,
  uiSessionsListOperation,
  uiSessionsRevokeOperation,
} from './ops/ui.js';
import { UPDATE_OPERATIONS } from './ops/update.js';
import { usageListOperation } from './ops/usage.js';
import { WHERE_OPERATIONS } from './ops/where.js';
import { wizardNextOperation, wizardStackOperation } from './ops/wizard.js';
import { YOUR_RULES_OPERATIONS } from './ops/your-rules.js';
import { createOperationRegistry } from './registry.js';

export const ALL_OPERATIONS = [
  initOperation,
  scenarioApplyOperation,
  receptionistAddOperation,
  ...SETUP_CHAT_OPERATIONS,
  setupTalkStartOperation,
  receptionistListOperation,
  receptionistRenameOperation,
  receptionistAnswersForOperation,
  receptionistBackupOperation,
  receptionistRestoreOperation,
  receptionistRemoveOperation,
  receptionistReleaseOperation,
  adaptersListOperation,
  adaptersShowOperation,
  adaptersCheckOperation,
  settingsShowOperation,
  settingsThinkingOperation,
  settingsRecordingOperation,
  settingsSetOperation,
  settingsAdapterOperation,
  settingsWizardOperation,
  settingsInstallShowOperation,
  settingsInstallSetOperation,
  channelsListOperation,
  channelsConnectOperation,
  channelsAudienceOperation,
  channelsDisconnectOperation,
  storageBackupsOperation,
  storageBackupOperation,
  storageConnectOperation,
  statusGetOperation,
  doctorRunOperation,
  doctorFixOperation,
  setupChromeOperation,
  tokenRotateOperation,
  approvalsListOperation,
  approvalsRanOutOperation,
  messagesListOperation,
  messagesShowOperation,
  messagesMarkReadOperation,
  callsListOperation,
  usageListOperation,
  callsShowOperation,
  callsCompareOperation,
  callsRecordingFetchOperation,
  callsNotesOperation,
  callsActionsSendOperation,
  callsItemsOperation,
  callsItemsTickOperation,
  callsLabelOperation,
  callsArchiveOperation,
  callsReviewOperation,
  callsReviewsOperation,
  callsReviewExportOperation,
  intakeListOperation,
  intakeShowOperation,
  intakeDraftOperation,
  intakeReviewOperation,
  intakeApplyOperation,
  intakeNoteOperation,
  intakeRemoveOperation,
  intakeWaysOperation,
  intakeRehearseOperation,
  intakeTestCallsOperation,
  callsJudgeOperation,
  callsScoreOperation,
  callsImproveOperation,
  callsImproveListOperation,
  callsImproveAcceptOperation,
  callsImproveUndoOperation,
  callsImproveApplyOperation,
  callsLiveListOperation,
  callsEventsOperation,
  uiSessionsListOperation,
  uiSessionsRevokeOperation,
  uiPushKeyOperation,
  uiPushSubscribeOperation,
  uiPushUnsubscribeOperation,
  callsRecordingStartOperation,
  callsRecordingStopOperation,
  callsLiveSayOperation,
  callsLiveTakeOperation,
  callsLiveReleaseOperation,
  callsLiveForwardOperation,
  callsLiveEndOperation,
  knowledgePublicOperation,
  contactsForgetOperation,
  memoryExportOperation,
  retentionRunOperation,
  setupApplyOperation,
  ...SETUP_GUIDE_OPERATIONS,
  wizardNextOperation,
  wizardStackOperation,
  numbersSearchOperation,
  assignLine,
  listLines,
  releaseLine,
  nameLookupLine,
  fallbackLine,
  numbersBuyOperation,
  numbersBindOperation,
  existingNumbersListOperation,
  existingNumbersAddOperation,
  existingNumbersVerifyOperation,
  existingNumbersRetireOperation,
  tunnelStatusOperation,
  talkStartOperation,
  talkSayOperation,
  talkEndOperation,
  talkVoiceOperation,
  tryStartOperation,
  trySayOperation,
  tryEndOperation,
  ...YOUR_RULES_OPERATIONS,
  ...KNOWLEDGE_OPERATIONS,
  ...KNOWLEDGE_DRAFT_OPERATIONS,
  ...KNOWLEDGE_FACTS_OPERATIONS,
  ...KNOWLEDGE_SCAN_OPERATIONS,
  ...CONTACTS_OPERATIONS,
  contactsListOperation,
  ...CONVERSATIONS_OPERATIONS,
  insightsShowOperation,
  ...CONTACTS_CARD_OPERATIONS,
  ...CONTACTS_SINK_OPERATIONS,
  ...CONTACTS_OUTBOX_OPERATIONS,
  ...CONTACTS_LINKS_OPERATIONS,
  ...A2A_OPERATIONS,
  ...PHONE_AGENT_OPERATIONS,
  ...OPERATOR_CALL_OPERATIONS,
  contactsImportOperation,
  ...RULES_OPERATIONS,
  ...FORWARD_OPERATIONS,
  ...MEMORY_ACCOUNT_OPERATIONS,
  ...MEMORY_CARDS_OPERATIONS,
  ...MEMORY_MOVE_OPERATIONS,
  ...MEETINGS_OPERATIONS,
  ...MEETINGS_TEST_CALL_OPERATIONS,
  ...MEETINGS_CHAT_OPERATIONS,
  ...MEETINGS_NETWORKING_OPERATIONS,
  ...MEETINGS_COVER_OPERATIONS,
  meetingsStanceOperation,
  meetingsStanceStatusOperation,
  ...MEETINGS_COMPANION_OPERATIONS,
  ...SCREEN_OPERATIONS,
  ...MEETINGS_COMPANION_SLACK_OPERATIONS,
  ...MEETINGS_COMPANION_REPLY_OPERATIONS,
  ...MEETINGS_CAPTURE_OPERATIONS,
  ...MEETINGS_FALLBACK_OPERATIONS,
  ...MEETINGS_TRANSCRIPT_OPERATIONS,
  ...MEETINGS_PANEL_OPERATIONS,
  ...MEETING_CONTACT_OPERATIONS,
  ...BOOKING_OPERATIONS,
  ...BRIEF_OPERATIONS,
  ...MEETING_NOTES_TO_OPERATIONS,
  ...CHARACTER_OPERATIONS,
  ...CHARACTER_FLAYR_OPERATIONS,
  ...ROOM_SOUND_OPERATIONS,
  ...POLICY_OPERATIONS,
  ...REPLIES_OPERATIONS,
  ...OUTGOING_OPERATIONS,
  outreachMark,
  outreachUnmark,
  ...THREADS_OPERATIONS,
  mailSearchOperation,
  mailThreadOperation,
  ...QUARANTINE_OPERATIONS,
  ...VALUE_OPERATIONS,
  ...SHARE_OPERATIONS,
  ...SHARE_EXPORT_OPERATIONS,
  ...TRUST_OPERATIONS,
  ...INBOUND_OPERATIONS,
  dmConfigure,
  dmIntake,
  ...CHEATSHEET_OPERATIONS,
  ...DISPATCH_OPERATIONS,
  linkedinPasteOperation,
  linkedinMarkSentOperation,
  meetingsSyncOperation,
  ...MEETINGS_YOURS_OPERATIONS,
  ...HANDOVER_OPERATIONS,
  ...WHERE_OPERATIONS,
  ...UPDATE_OPERATIONS,
  ...OPERATOR_ADDRESS_OPERATIONS,
  ...PUBLIC_ADDRESS_OPERATIONS,
  ...DESK_OPERATIONS,
  ...ASSISTANTS_OPERATIONS,
  ...ASSISTANT_GREETINGS_OPERATIONS,
  ...CUSTOMIZE_OPERATIONS,
  meetingsResearchOperation,
] as const;

export const operations = createOperationRegistry(ALL_OPERATIONS);

export { TEXT_LINES } from './lines.js';
export {
  INBOUND_TEXT_CAP,
  MAX_REPLY_PARTS,
  TEXT_LIMIT_DEFAULTS,
  TEXT_LIMIT_MAXIMUMS,
  TEXT_LIMITS_OFF,
  type TextChannelLimits,
  TextLimitError,
  textLimits,
} from './limits.js';
export {
  runTextChannel,
  type TextAudience,
  type TextChannel,
  type TextRunnerDeps,
  type TextRunnerNote,
  type TextTimers,
} from './runner.js';
export { cleanInbound, splitReply } from './text.js';

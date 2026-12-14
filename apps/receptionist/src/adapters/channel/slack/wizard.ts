// Wizard step for `channel.slack` (c4-slack-adapter, D45, C4.41).
// Prints the Slack app manifest and exact steps to create the app, asks for tokens with masked
// input, validates their shape offline before anything is stored, and asks for the notice
// destination.
import type { WizardStep } from '@cardea/conversation';
import {
  isValidAppToken,
  isValidBotToken,
  isValidNoticeDestination,
  isValidSigningSecret,
  SLACK_SECRETS,
} from './settings.js';

/** Minimal Slack app manifest for Cardea (Socket Mode enabled by default, DM events only). */
export const SLACK_APP_MANIFEST = [
  'display_information:',
  '  name: Cardea Receptionist',
  'features:',
  '  bot_user:',
  '    display_name: Cardea',
  '    always_online: true',
  'oauth_config:',
  '  scopes:',
  '    bot:',
  '      - chat:write',
  '      - im:history',
  '      - im:read',
  '      - im:write',
  '      - app_mentions:read',
  'settings:',
  '  event_subscriptions:',
  '    bot_events:',
  '      - message.im',
  '      - app_mention',
  '  socket_mode_enabled: true',
].join('\n');

export const SLACK_WIZARD_STEP: WizardStep = {
  id: 'slack',
  title: 'Slack',
  help: [
    'Create a Slack app from the manifest below:',
    '1. Open https://api.slack.com/apps and choose "Create New App" -> "From a manifest".',
    '2. Pick your workspace and paste this manifest:',
    '',
    SLACK_APP_MANIFEST,
    '',
    '3. Install the app to your workspace and copy the Bot User OAuth Token (starts with xoxb-).',
    '4. For socket mode (default, no public address needed): under Basic Information -> App-Level Tokens, create a token with connections:write (starts with xapp-).',
    '5. For webhook mode: copy the Signing Secret from Basic Information and point Event Subscriptions to the bound /hooks/<routeId>/events URL.',
    '6. Choose a notice destination (a private channel or DM id, e.g. C01234567) where operator notices will be sent. By default notices carry no caller text.',
  ].join('\n'),
  fields: [
    {
      name: 'mode',
      label: 'Connection mode',
      kind: 'select',
      required: true,
      choices: [
        { value: 'socket', label: 'Socket mode (default, outbound only, no public address)' },
        { value: 'webhook', label: 'Webhook mode (signed HTTP events on public listener)' },
      ],
    },
    {
      name: SLACK_SECRETS.BOT_TOKEN,
      label: 'Bot User OAuth Token (xoxb-...)',
      kind: 'secret',
      required: true,
    },
    {
      name: SLACK_SECRETS.APP_TOKEN,
      label: 'App-Level Token for socket mode (xapp-...)',
      kind: 'secret',
      required: false,
    },
    {
      name: SLACK_SECRETS.SIGNING_SECRET,
      label: 'Signing Secret for webhook mode',
      kind: 'secret',
      required: false,
    },
    {
      name: SLACK_SECRETS.NOTICE_DESTINATION,
      label: 'Notice destination (Slack channel or DM id, stored in secrets)',
      kind: 'secret',
      required: false,
    },
  ],
  check(answers) {
    const mode = answers.mode === 'webhook' ? 'webhook' : 'socket';
    const botToken = typeof answers[SLACK_SECRETS.BOT_TOKEN] === 'string' ? answers[SLACK_SECRETS.BOT_TOKEN].trim() : '';
    if (!isValidBotToken(botToken)) {
      return 'Bot token must start with xoxb- and be at least 15 characters.';
    }
    if (mode === 'socket') {
      const appToken =
        typeof answers[SLACK_SECRETS.APP_TOKEN] === 'string' ? answers[SLACK_SECRETS.APP_TOKEN].trim() : '';
      if (!isValidAppToken(appToken)) {
        return 'Socket mode requires an app-level token starting with xapp-.';
      }
    } else {
      const signingSecret =
        typeof answers[SLACK_SECRETS.SIGNING_SECRET] === 'string'
          ? answers[SLACK_SECRETS.SIGNING_SECRET].trim()
          : '';
      if (!isValidSigningSecret(signingSecret)) {
        return 'Webhook mode requires a signing secret (16 to 128 alphanumeric characters).';
      }
    }
    const dest =
      typeof answers[SLACK_SECRETS.NOTICE_DESTINATION] === 'string'
        ? answers[SLACK_SECRETS.NOTICE_DESTINATION].trim()
        : '';
    if (dest !== '' && !isValidNoticeDestination(dest)) {
      return 'Notice destination must be a Slack channel or DM id (e.g. C01234567 or D01234567).';
    }
    return undefined;
  },
};

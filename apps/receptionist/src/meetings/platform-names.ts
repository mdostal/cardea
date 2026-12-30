// What a meeting service is called in a sentence.
import type { MeetingPlatform } from '../contracts/meeting.js';

export const PLATFORM_NAMES: Readonly<Record<MeetingPlatform, string>> = Object.freeze({
  zoom: 'Zoom',
  google_meet: 'Google Meet',
  teams: 'Microsoft Teams',
  webex: 'Webex',
  unknown: 'meeting',
});

/** The name of the service, as it stands in a sentence. */
export const serviceName = (platform: MeetingPlatform): string =>
  platform === 'unknown' ? 'the meeting service' : PLATFORM_NAMES[platform];

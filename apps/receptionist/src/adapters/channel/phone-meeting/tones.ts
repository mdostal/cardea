// The tones a dial-in sends, as phone companies write them: `w` is half a second, `W` a second. Twilio's
// `<Play digits>` and Plivo's `<DTMF>` document the same two letters.

/** The tones for an invitation's digits: a comma is the two seconds a phone waits for one. */
export function bridgeTones(digits: string): string {
  // A second first: the bridge has just answered.
  return `W${digits.replaceAll(',', 'WW')}`;
}

/** How long the phone company takes to send `tones`: half a second for a tone or a `w`, one for a `W`. */
export function tonesMs(tones: string): number {
  return [...tones].reduce((ms, tone) => ms + (tone === 'W' ? 1000 : 500), 0);
}

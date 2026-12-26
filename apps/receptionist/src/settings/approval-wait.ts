// How long a change a helper asks for waits for a person (PANT-3542). It has no imports, so the approvals store
// reads it without loading the rest of the install settings.

/**
 * The install setting `approvals.wait_minutes`: a day unless set, from 15 minutes to 7 days. It is read when a
 * request is made; changing it never moves the end of a request already waiting.
 */
export const INSTALL_APPROVAL_WAIT_MINUTES = { default: 24 * 60, min: 15, max: 7 * 24 * 60 } as const;

/** Reads how long a request waits for a person, in minutes, from the stored value, with its default. */
export function approvalWaitMinutes(stored: string | undefined): number {
  const n = Number(stored);
  const { min, max } = INSTALL_APPROVAL_WAIT_MINUTES;
  return Number.isInteger(n) && n >= min && n <= max ? n : INSTALL_APPROVAL_WAIT_MINUTES.default;
}

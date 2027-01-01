// Shared UI session lifetime and device label constants (zero-dependency module so lightweight
// processes like `cardea door serve` do not pull in token/conversation/operations modules).

/** How long a `ui` token lasts: 12 hours, or 30 days when the browser asked to stay signed in. */
export const UI_SESSION_MS = 12 * 60 * 60 * 1000;
export const UI_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;

/** A device label: printable, short, never a secret. */
export const UI_DEVICE_LABEL = /^[\x20-\x7e]{1,64}$/;

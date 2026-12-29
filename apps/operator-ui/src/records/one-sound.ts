// One recording is heard at a time (PANT-3736): starting one stops the one before it, on the list or on a call's page.
let stopLast: (() => void) | null = null;

/** Called as a sound starts; `stop` runs when another one starts. */
export function takeSound(stop: () => void): void {
  if (stopLast !== stop) stopLast?.();
  stopLast = stop;
}

export function dropSound(stop: () => void): void {
  if (stopLast === stop) stopLast = null;
}

// The addresses of the start page, apart so the places can link to each other without importing the page itself.
export const START_PATH = '/start';
export const CHAT_PATH = `${START_PATH}/chat`;
/** "Talk it all through", the long spoken interview (PANT-3461); /start/talk is the Talk place of PANT-3527. */
export const TALK_SETUP_PATH = `${START_PATH}/interview`;

/** The small links to the other ways of setting up, under the first five minutes. */
export const START_TALK = 'Or talk it all through with Cardea';
export const START_TYPE = 'Type it instead';
export const START_STEPS = 'Step by step';

/** The Connect place, where the offers are; a page opened from setup leads back here (PANT-3617). */
export const SETUP_RETURN_PATH = `${START_PATH}/connect`;
/** The search part that says a page was opened from setup; it is in the address, so a reload keeps the way back. */
export const FROM_SETUP = 'from=setup';
export const BACK_TO_SETUP = 'Back to setup';

/** `path` opened from setup: the same page with the way back in its address. */
export function fromSetup(path: string): string {
  return `${path}${path.includes('?') ? '&' : '?'}${FROM_SETUP}`;
}

/** Whether a search part (with or without its "?") says the page was opened from setup. */
export function openedFromSetup(search: string): boolean {
  return new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('from') === 'setup';
}

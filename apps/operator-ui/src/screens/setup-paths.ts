/** Setting up a receptionist, step by step. */
export const SETUP_PATH = '/settings/setup';

/** Setting up another receptionist for the business that `slug` answers for, which is then not asked again. */
export const addAnotherPath = (slug: string | null | undefined) =>
  slug ? `${SETUP_PATH}/${encodeURIComponent(slug)}` : SETUP_PATH;

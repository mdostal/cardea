// Addresses of the Customize page (PANT-3532). It is one assistant's page; from a place that knows only the
// receptionist, `role` leads to the assistant that answers for it.
export type CustomizePart = 'voice' | 'persona' | 'words' | 'greetings' | 'sound' | 'character' | 'thinking' | 'who';

export function customizePath(assistant: string, opts: { role?: string; part?: CustomizePart } = {}): string {
  const query = opts.role ? `?role=${encodeURIComponent(opts.role)}` : '';
  return `/roles/${encodeURIComponent(assistant)}/customize${query}${opts.part ? `#${opts.part}` : ''}`;
}

/** The page of whoever answers for a receptionist. */
export const customizeRolePath = (role: string, part?: CustomizePart): string =>
  customizePath(role, { role, ...(part ? { part } : {}) });

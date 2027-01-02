export const REGISTRY: string;
export const PINNED_TARBALLS: Record<string, { url: RegExp; reason: string }>;
export const INSTALL_SCRIPTS: Record<string, string>;
export function lockfileProblems(lock: unknown, reviewed?: Record<string, string>): string[];

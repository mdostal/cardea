export const REGISTRY: string;
export const INSTALL_SCRIPTS: Record<string, string>;
export function lockfileProblems(lock: unknown, reviewed?: Record<string, string>): string[];

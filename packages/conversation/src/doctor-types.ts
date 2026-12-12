// Shared doctor types. `cardea doctor` collects findings from the core and
// from every configured adapter's `doctor(ctx)`.

/** One line of a doctor report. Any `fail` makes the doctor exit non-zero. */
export interface DoctorFinding {
  level: 'ok' | 'note' | 'warn' | 'fail';
  message: string;
  /** A short instruction that clears the finding. */
  fix?: string;
}

/**
 * The read-only view an adapter's doctor gets of its own receptionist: a
 * frozen object of closures. It offers no registry, resolver, enumeration or
 * other scope, and never a secret's value, only whether a declared secret is
 * set. `env` is injected by the host so the engine never reads `process`.
 */
export interface DoctorContext {
  readonly scopeId: string;
  readonly displayName: string;
  readonly dir: string;
  hasSecret(name: string): Promise<boolean>;
  env(name: string): string | undefined;
}

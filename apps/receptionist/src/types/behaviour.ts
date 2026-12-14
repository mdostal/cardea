// Receptionist type behaviour table (M5-T, D19).
// This table is the only place a receptionist type decides runtime conversation behaviour;
// `TYPE_PRESETS` in src/settings/presets.ts continues to decide initial defaults only.
import type { TypeId } from '../settings/schema.js';

/** What kind of knowledge a receptionist type may bring into a conversation. */
export type KnowledgeBehaviour = 'none' | 'public' | 'account';

export interface TypeBehaviour {
  readonly type: TypeId;
  /**
   * - `none`: no knowledge context hook is passed to the engine, whatever the settings document says.
   * - `public`: public knowledge answers provider may run when enabled.
   * - `account`: per-caller account answers provider (and optionally public answers) may run when enabled.
   */
  readonly knowledge: KnowledgeBehaviour;
}

export const TYPE_BEHAVIOUR: Readonly<Record<TypeId, TypeBehaviour>> = Object.freeze({
  'incoming-calls': Object.freeze({ type: 'incoming-calls', knowledge: 'none' }),
  full: Object.freeze({ type: 'full', knowledge: 'public' }),
  'internal-call-centre': Object.freeze({ type: 'internal-call-centre', knowledge: 'account' }),
});

/** Returns the runtime behaviour for a receptionist type. */
export function behaviourOf(type: TypeId): TypeBehaviour {
  return TYPE_BEHAVIOUR[type];
}

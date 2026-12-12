// Foundation seam (s1-contracts). The S1 stories compile against foundation
// types; most are already on `dev` from f4-engine-types (`turn.ts`,
// `transport.ts`) and f4-safety-types (`safety-types.ts`, `rules.ts`), so they
// are imported from those modules and not copied here. This file holds only
// the structural copies of foundation types that are not on `dev` yet,
// exactly as the foundation outline spells them.
//
// Retirement: f4-engine-types and f4-safety-types have merged, so nothing of
// theirs lives here. `NoToolsMarker` belongs to f5-memory-contract-builtin
// (`src/trust/no-tools.ts`); when that story is on `dev`, delete this file and
// re-point the imports. Nothing else in S1 changes.

/** Marks a model call that carries untrusted text: such a call may offer the model no tools (outline F5). */
export type NoToolsMarker = { readonly __noTools: true };

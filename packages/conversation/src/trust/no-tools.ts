// The no-tools invariant (D38, B5.13): a model call that carries untrusted
// text (what the other party said, a transcript, a memory value, a scraped
// page) offers the model no tools. The marker makes that a required field of
// the request type, so a call site cannot leave it out by accident.

/** Marks a model call that carries untrusted text: such a call may offer the model no tools. */
export type NoToolsMarker = { readonly __noTools: true };

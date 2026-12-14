// What keeps a token out of every log and error this boundary lets through: an error from the SDK or
// the network is rebuilt with each known secret taken out of it, and without its cause or stack.

/** Scrubs any known secret values from an error message so tokens never leak into logs or errors. */
export function redactSecrets(message: string, secrets: readonly (string | undefined)[]): string {
  let out = message;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

export function sanitizeError(err: unknown, secrets: readonly (string | undefined)[]): Error {
  const raw = err instanceof Error ? err.message : String(err);
  const clean = new Error(redactSecrets(raw, secrets));
  clean.name = err instanceof Error ? err.name : 'Error';
  return clean;
}

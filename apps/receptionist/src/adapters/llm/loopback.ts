// Whether a host name is this machine. A model server here may be reached over plain http
// (openai-compatible.ts) and is asked to load its model early (ai-sdk.ts).
export function isLoopback(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

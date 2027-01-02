export function tagVersion(tag: string): string | undefined;
export function imageLine(version: string, digest: string): string;
export function labels(input: {
  version: string;
  revision: string;
  created: string;
  source?: string;
}): Record<string, string>;
export function buildArgs(input: {
  version: string;
  context: string;
  metadataFile: string;
  push: boolean;
  latest?: boolean;
  out: string;
  labelSet: Record<string, string>;
}): string[];

export function normaliseProfile(input: string): string | undefined {
  const match = /^(?:https?:\/\/)?(?:(?:www|[a-z]{2})\.)?linkedin\.com\/in\/([a-z0-9_-]+)\/?(?:[?#].*)?$/i.exec(
    input.trim(),
  );
  return match?.[1] ? `https://www.linkedin.com/in/${match[1].toLowerCase()}` : undefined;
}

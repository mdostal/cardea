// The rule table of the security lint (scripts/security-lint.mjs).
//
// The lint does not judge whether a behaviour is safe. It keeps each sensitive behaviour in the files that are
// listed for it in scripts/security-allow.json, each with a reason, a review date and an expiry date, so the
// behaviour cannot spread to another file unnoticed. A hit outside the listed files fails the run.
//
// Every pattern is written so its own source does not match it (character classes), as in scan-rules.mjs:
// this file is linted like any other tracked file, and it is in no allow list.
//
// Rules, as printed by the lint:
//   service-manager     unit-file sections and keys, the unit folders, user-service and login-linger commands,
//                       helper-unit commands, the macOS start-at-login agents (folders, tools and the words),
//                       background-start tools, timers, Windows task tools, cron tables. The bare name of the
//                       service manager is not matched: it is also the value of a setting (the service kind),
//                       which says which kind is chosen and does nothing by itself.
//   shell-startup-file  a shell start-up file by name
//   key-file-path       the SSH folder and its key files, keychain tools, browser profile state files,
//                       a private-key header
//   secret-store-name   the name of the home's secrets file
//   pipe-to-shell       a download piped into a shell or an interpreter
//   dynamic-code        evaluating text as code: the eval builtin in JavaScript or shell, the Function
//                       constructor, node:vm run calls, decode-then-run
//   shell-string        a shell program passed as one string, a shell option on a process call, a
//                       synchronous exec of a template string
//   privilege           running as another user, adding users, firewall and VPN tools
//   browser-switch      browser switches for the debugging port, the sandbox, certificate exceptions,
//                       automation markers and fake media
//   tls-off             certificate checks or SSH host-key checks switched off
//   fetch-and-run       a file made executable, or an archive unpacked, in a file that also downloads
//   encoded-blob        a run of 200 or more base64-alphabet characters
//   weak-hash           MD5 or SHA-1
//
// A rule with `also` counts only in a file where the `also` pattern matches somewhere: it describes two
// things done by the same file.

/** @typedef {{ rule: string, about: string, pattern: RegExp, also?: RegExp }} Rule */

const any = (...sources) => new RegExp(sources.map((source) => `(?:${source})`).join('|'));

/** @type {Rule[]} */
export const RULES = [
  {
    rule: 'service-manager',
    about: 'service units, timers, start-at-login agents, login linger, scheduled tasks',
    pattern: any(
      String.raw`\b[s]ystemctl\b`,
      String.raw`\b[l]oginctl\b`,
      String.raw`\b[l]aunchctl\b`,
      String.raw`\b[s]chtasks\b`,
      String.raw`\b[c]rontab\b`,
      String.raw`[L]aunch(?:Agents|Daemons)`,
      String.raw`\.config\/[s]ystemd`,
      String.raw`\.config\/containers\/[s]ystemd`,
      String.raw`\/etc\/[s]ystemd\/`,
      String.raw`^\s*\[(?:[U]nit|[S]ervice|[I]nstall|[T]imer|[C]ontainer)\]\s*$`,
      String.raw`\b(?:[W]antedBy|[E]xecStart|[O]nCalendar|[O]nBootSec|[R]unAtLoad|[K]eepAlive)\b\s*=?`,
      String.raw`\b[e]nable-linger\b`,
      String.raw`\b[s]ystemd-run\b`,
      String.raw`(?:^|[\s"'\x60/(=])[s]ystemd\/user\b`,
      String.raw`\bcontainers\/[s]ystemd\b`,
      String.raw`\b[lL]aunch[ -](?:[aA]gent|[dD]aemon)s?\b`,
      String.raw`\b[L]aunch(?:Agent|Daemon)\b`,
      String.raw`\b[n]ohup\b`,
      String.raw`\b[s]etsid\b`,
      String.raw`\b[L]inger=`,
    ),
  },
  {
    rule: 'shell-startup-file',
    about: 'shell start-up files',
    pattern: any(String.raw`(?:^|[\s"'\x60\/~(=])\.(?:[b]ashrc|[z]shrc|[b]ash_profile|[z]profile|[z]shenv)\b`),
  },
  {
    rule: 'key-file-path',
    about: 'SSH keys, keychains, browser profile state, private-key headers',
    pattern: any(
      String.raw`(?:^|[\s"'\x60\/~(=])\.[s]sh(?:\/|\b)`,
      String.raw`\b[i]d_(?:rsa|ed25519|ecdsa|dsa)\b`,
      String.raw`\b[a]uthorized_keys\b`,
      String.raw`\b[k]nown_hosts\b`,
      String.raw`\b[s]ecurity\s+find-(?:identity|generic-password|internet-password)\b`,
      String.raw`\b[n]otarytool\b`,
      String.raw`\b[s]ecret-tool\b`,
      String.raw`['"\x60\/](?:[L]ogin Data|[W]eb Data|[L]ocal State)['"\x60]`,
      String.raw`-----BEGIN [A-Z ]*[P]RIVATE KEY-----`,
    ),
  },
  {
    rule: 'secret-store-name',
    about: "the home's secrets file by name",
    pattern: any(String.raw`\b[s]ecrets\.env\b`),
  },
  {
    rule: 'pipe-to-shell',
    about: 'a download piped into a shell or an interpreter',
    pattern: any(
      String.raw`\b(?:[c]url|[w]get)\b[^|\n]*\|\s*(?:[s]udo\s+(?:-\S+\s+)*)?(?:ba|z|da)?sh\b`,
      String.raw`\b(?:[c]url|[w]get)\b[^|\n]*\|\s*(?:[s]udo\s+)?(?:node|python3?|perl|ruby)\b`,
      String.raw`\b(?:[i]wr|[I]nvoke-WebRequest)\b[^|\n]*\|\s*(?:iex|Invoke-Expression)\b`,
    ),
  },
  {
    rule: 'dynamic-code',
    about: 'text evaluated as code',
    pattern: any(
      String.raw`(?:^|[^.\w$])[e]val\s*\(`,
      String.raw`(?:^|[\s;&|(])[e]val\s+["'$\x60]`,
      String.raw`\bnew\s+[F]unction\s*\(`,
      String.raw`\b[v]m\.(?:runInNewContext|runInThisContext|runInContext|compileFunction)\b`,
      String.raw`\bnew\s+(?:vm\.)?[S]cript\s*\(`,
      String.raw`\b[b]ase64\s+(?:-d|--decode)\b[^\n]*\|\s*(?:ba|z)?sh\b`,
    ),
  },
  {
    rule: 'shell-string',
    about: 'a shell program passed as one string',
    pattern: any(
      String.raw`['"\x60](?:ba|z|da)?[s]h['"\x60]\s*,\s*\[?\s*['"\x60]-[a-z]*c['"\x60]`,
      String.raw`\b(?:ba|z)?[s]h\s+-[a-z]*c\s+['"\x60$]`,
      String.raw`\b[s]hell\s*:\s*true\b`,
      String.raw`\b[e]xecSync\s*\(\s*\x60`,
      String.raw`\b[p]owershell(?:\.exe)?\b[^\n]*\s-[Cc]ommand\b`,
    ),
  },
  {
    rule: 'privilege',
    about: 'other users, firewall and VPN tools',
    pattern: any(
      String.raw`\b[s]udo\b`,
      String.raw`\b[r]unuser\b`,
      String.raw`\b[u]seradd\b`,
      String.raw`\b[u]sermod\b`,
      String.raw`\b[s]etcap\b`,
      String.raw`\b[n]ft\s+(?:-f|add|list|delete|flush)\b`,
      String.raw`\b[i]ptables\b`,
      String.raw`\b[u]fw\s+(?:allow|deny|enable|status)\b`,
      String.raw`\b[w]g(?:-quick)?\s+(?:genkey|pubkey|set|show|up|down|syncconf)\b`,
    ),
  },
  {
    rule: 'browser-switch',
    about: 'browser switches for debugging, sandbox, certificates, automation, fake media',
    pattern: any(
      String.raw`--[r]emote-debugging-(?:port|address|pipe)\b`,
      String.raw`--[n]o-sandbox\b`,
      String.raw`--[d]isable-setuid-sandbox\b`,
      String.raw`--[i]gnore-certificate-errors\b`,
      String.raw`--[d]isable-web-security\b`,
      String.raw`--[u]se-fake-(?:ui|device)-for-media-stream\b`,
      String.raw`--[d]isable-blink-features\b`,
      String.raw`--[e]nable-automation\b`,
      String.raw`--[a]llow-running-insecure-content\b`,
    ),
  },
  {
    rule: 'tls-off',
    about: 'certificate or host-key checks switched off',
    pattern: any(
      String.raw`\b[r]ejectUnauthorized\s*:\s*false\b`,
      String.raw`\b[N]ODE_TLS_REJECT_UNAUTHORIZED\b`,
      String.raw`\b[S]trictHostKeyChecking\s*=\s*no\b`,
      String.raw`\b[U]serKnownHostsFile\s*=\s*\/dev\/null\b`,
      String.raw`\b[c]url\b[^\n|]*\s(?:-[a-zA-Z]*k[a-zA-Z]*|--insecure)\s`,
      String.raw`\b[i]gnoreHTTPSErrors\s*:\s*true\b`,
    ),
  },
  {
    rule: 'fetch-and-run',
    about: 'a file made executable, or an archive unpacked, in a file that also downloads',
    pattern: any(
      String.raw`\b[c]hmod\s+(?:-R\s+)?(?:[ugoa]*\+x|0?[75][0-7][0-7])\b`,
      String.raw`\b[c]hmod(?:Sync)?\s*\([^)\n]*0o[75][0-7][0-7]`,
      String.raw`\b[m]ode\s*:\s*0o[75][0-7][0-7]\b`,
      String.raw`\b[t]ar\s+-?[a-zA-Z]*x[a-zA-Z]*\b`,
      String.raw`\b[d]pkg-deb\b`,
      String.raw`\b[u]nzip\b`,
      String.raw`\b[i]nstall\s+-m\s+0?[75][0-7][0-7]\b`,
    ),
    also: any(
      String.raw`\b[c]url\s+-`,
      String.raw`\b[w]get\s+`,
      String.raw`\b(?:await\s+)?(?:[d]ownload|[f]etch)\s*\(\s*(?:[a-zA-Z_.]+\s*[,)]|['"\x60]https?:)`,
      String.raw`\b[h]ttps?\.get\s*\(`,
    ),
  },
  {
    rule: 'encoded-blob',
    about: 'a long run of base64-alphabet characters',
    pattern: any(String.raw`[A-Za-z0-9+\/]{200,}={0,2}`),
  },
  {
    rule: 'weak-hash',
    about: 'MD5 or SHA-1',
    pattern: any(
      String.raw`\bcreate(?:Hash|Hmac)\s*\(\s*['"\x60](?:[m]d5|[s]ha-?1)['"\x60]`,
      String.raw`\b(?:[m]d5sum|[s]ha1sum)\b`,
      String.raw`\b[o]penssl\s+(?:dgst\s+)?-?(?:md5|sha1)\b`,
      String.raw`['"\x60](?:[S]HA-1|[M]D5)['"\x60]`,
    ),
  },
];

/** The names of all rules. */
export const RULE_NAMES = RULES.map(({ rule }) => rule);

/** Files that are never read: lockfiles (hashes by design) and anything that is not text. */
export const SKIPPED = [/(?:^|\/)package-lock\.json$/];

/**
 * The findings of one file: `[{ line, rule }]`, lines counted from 1. `text` is the file's content.
 * A rule with `also` is only looked for when the file matches `also`.
 */
export function findingsOf(text, rules = RULES) {
  const active = rules.filter((rule) => rule.also === undefined || rule.also.test(text));
  if (active.length === 0) return [];
  const found = [];
  const lines = text.split('\n');
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at];
    if (line.length === 0) continue;
    for (const rule of active) if (rule.pattern.test(line)) found.push({ line: at + 1, rule: rule.rule });
  }
  return found;
}

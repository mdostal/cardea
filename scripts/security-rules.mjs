// The rule table of the security lint (scripts/security-lint.mjs).
//
// The lint does not judge whether a behaviour is safe. It keeps each sensitive behaviour in the files that are
// listed for it in scripts/security-allow.json, each with a reason, a review date and an expiry date, so the
// behaviour cannot spread to another file unnoticed. A hit outside the listed files fails the run.
//
// Every pattern is written plainly, so this file names what it looks for. The lint does not read its own
// rule table (SELF in security-lint.mjs says so, in one place): a rule table cannot help naming its subjects.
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

/** @typedef {{ rule: string, about: string, pattern: RegExp, also?: RegExp, textOnly?: boolean, withBackslashes?: boolean }} Rule */

const any = (...sources) => new RegExp(sources.map((source) => `(?:${source})`).join('|'));

/** @type {Rule[]} */
export const RULES = [
  {
    rule: 'service-manager',
    about: 'service units, timers, start-at-login agents, login linger, scheduled tasks',
    pattern: any(
      String.raw`\bsystemctl\b`,
      String.raw`\bloginctl\b`,
      String.raw`\blaunchctl\b`,
      String.raw`\bschtasks\b`,
      String.raw`\bcrontab\b`,
      String.raw`Launch(?:Agents|Daemons)`,
      String.raw`\.config\/systemd`,
      String.raw`\.config\/containers\/systemd`,
      String.raw`\/etc\/systemd\/`,
      String.raw`^\s*\[(?:Unit|Service|Install|Timer|Container)\]\s*$`,
      String.raw`\b(?:WantedBy|ExecStart|OnCalendar|OnBootSec|RunAtLoad|KeepAlive)\b\s*=?`,
      String.raw`\benable-linger\b`,
      String.raw`\bsystemd-run\b`,
      String.raw`(?:^|[\s"'\x60/(=])systemd\/user\b`,
      String.raw`\bcontainers\/systemd\b`,
      String.raw`\b[lL]aunch[ -](?:[aA]gent|[dD]aemon)s?\b`,
      String.raw`\bLaunch(?:Agent|Daemon)\b`,
      String.raw`\bnohup\b`,
      String.raw`\bsetsid\b`,
      String.raw`\bLinger=`,
    ),
  },
  {
    rule: 'shell-startup-file',
    about: 'shell start-up files',
    pattern: any(String.raw`(?:^|[\s"'\x60\/~(=])\.(?:bashrc|zshrc|bash_profile|zprofile|zshenv)\b`),
  },
  {
    rule: 'key-file-path',
    about: 'SSH keys, keychains, browser profile state, private-key headers',
    pattern: any(
      String.raw`(?:^|[\s"'\x60\/~(=])\.ssh(?:\/|\b)`,
      String.raw`\bid_(?:rsa|ed25519|ecdsa|dsa)\b`,
      String.raw`\bauthorized_keys\b`,
      String.raw`\bknown_hosts\b`,
      String.raw`\bsecurity\s+find-(?:identity|generic-password|internet-password)\b`,
      String.raw`\bnotarytool\b`,
      String.raw`\bsecret-tool\b`,
      String.raw`['"\x60\/](?:Login Data|Web Data|Local State)['"\x60]`,
      String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`,
    ),
  },
  {
    rule: 'secret-store-name',
    about: "the home's secrets file by name",
    pattern: any(String.raw`\bsecrets\.env\b`),
  },
  {
    rule: 'pipe-to-shell',
    about: 'a download piped into a shell or an interpreter',
    pattern: any(
      String.raw`\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:ba|z|da)?sh\b`,
      String.raw`\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:node|python3?|perl|ruby)\b`,
      String.raw`\b(?:iwr|Invoke-WebRequest)\b[^|\n]*\|\s*(?:iex|Invoke-Expression)\b`,
    ),
  },
  {
    rule: 'dynamic-code',
    about: 'text evaluated as code',
    pattern: any(
      String.raw`(?:^|[^.\w$])eval\s*\(`,
      String.raw`(?:^|[\s;&|(])eval\s+["'$\x60]`,
      String.raw`\bnew\s+Function\s*\(`,
      String.raw`\bvm\.(?:runInNewContext|runInThisContext|runInContext|compileFunction)\b`,
      String.raw`\bnew\s+(?:vm\.)?Script\s*\(`,
      String.raw`\bbase64\s+(?:-d|--decode)\b[^\n]*\|\s*(?:ba|z)?sh\b`,
    ),
  },
  {
    rule: 'shell-string',
    about: 'a shell program passed as one string',
    pattern: any(
      String.raw`['"\x60](?:ba|z|da)?sh['"\x60]\s*,\s*\[?\s*['"\x60]-[a-z]*c['"\x60]`,
      String.raw`\b(?:ba|z)?sh\s+-[a-z]*c\s+['"\x60$]`,
      String.raw`\bshell\s*:\s*true\b`,
      String.raw`\bexecSync\s*\(\s*\x60`,
      String.raw`\bpowershell(?:\.exe)?\b[^\n]*\s-[Cc]ommand\b`,
    ),
  },
  {
    rule: 'privilege',
    about: 'other users, firewall and VPN tools',
    pattern: any(
      String.raw`\bsudo\b`,
      String.raw`\brunuser\b`,
      String.raw`\buseradd\b`,
      String.raw`\busermod\b`,
      String.raw`\bsetcap\b`,
      String.raw`\bnft\s+(?:-f|add|list|delete|flush)\b`,
      String.raw`\biptables\b`,
      String.raw`\bufw\s+(?:allow|deny|enable|status)\b`,
      String.raw`\bwg(?:-quick)?\s+(?:genkey|pubkey|set|show|up|down|syncconf)\b`,
    ),
  },
  {
    rule: 'browser-switch',
    about: 'browser switches for debugging, sandbox, certificates, automation, fake media',
    pattern: any(
      String.raw`--remote-debugging-(?:port|address|pipe)\b`,
      String.raw`--no-sandbox\b`,
      String.raw`--disable-setuid-sandbox\b`,
      String.raw`--ignore-certificate-errors\b`,
      String.raw`--disable-web-security\b`,
      String.raw`--use-fake-(?:ui|device)-for-media-stream\b`,
      String.raw`--disable-blink-features\b`,
      String.raw`--enable-automation\b`,
      String.raw`--allow-running-insecure-content\b`,
    ),
  },
  {
    rule: 'tls-off',
    about: 'certificate or host-key checks switched off',
    pattern: any(
      String.raw`\brejectUnauthorized\s*:\s*false\b`,
      String.raw`\bNODE_TLS_REJECT_UNAUTHORIZED\b`,
      String.raw`\bStrictHostKeyChecking\s*=\s*no\b`,
      String.raw`\bUserKnownHostsFile\s*=\s*\/dev\/null\b`,
      String.raw`\bcurl\b[^\n|]*\s(?:-[a-zA-Z]*k[a-zA-Z]*|--insecure)\s`,
      String.raw`\bignoreHTTPSErrors\s*:\s*true\b`,
    ),
  },
  {
    rule: 'fetch-and-run',
    about: 'a file made executable, or an archive unpacked, in a file that also downloads',
    pattern: any(
      String.raw`\bchmod\s+(?:-R\s+)?(?:[ugoa]*\+x|0?[75][0-7][0-7])\b`,
      String.raw`\bchmod(?:Sync)?\s*\([^)\n]*0o[75][0-7][0-7]`,
      String.raw`\bmode\s*:\s*0o[75][0-7][0-7]\b`,
      String.raw`\btar\s+-?[a-zA-Z]*x[a-zA-Z]*\b`,
      String.raw`\bdpkg-deb\b`,
      String.raw`\bunzip\b`,
      String.raw`\binstall\s+-m\s+0?[75][0-7][0-7]\b`,
    ),
    also: any(
      String.raw`\bcurl\s+-`,
      String.raw`\bwget\s+`,
      String.raw`\b(?:await\s+)?(?:download|fetch)\s*\(\s*(?:[a-zA-Z_.]+\s*[,)]|['"\x60]https?:)`,
      String.raw`\bhttps?\.get\s*\(`,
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
      String.raw`\bcreate(?:Hash|Hmac)\s*\(\s*['"\x60](?:md5|sha-?1)['"\x60]`,
      String.raw`\b(?:md5sum|sha1sum)\b`,
      String.raw`\bopenssl\s+(?:dgst\s+)?-?(?:md5|sha1)\b`,
      String.raw`['"\x60](?:SHA-1|MD5)['"\x60]`,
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

// ---------------------------------------------------------------------------------------------------------
// The gate rules: what must not be in the files a download archive holds.
//
// RULES above keep a behaviour in listed files. The six rules below forbid: `security-lint.mjs --archive`
// applies them, with no allow list, to exactly the files `git archive` exports (the zip a person downloads
// and the release archive). They are text patterns of the kind static security scanners use: they match the
// text of one line and do not follow how a path or a command is built in code. So a clean result says that
// these texts are not in the archive. It does not say the program has no such behaviour: what Cardea does to
// a machine is listed in SECURITY.md and docs/security/what-cardea-changes.md.
//
// A line is tested with its backslashes removed, so a host or a path written as a regular expression is
// found like the plain text. The two rules marked `i` ignore case.
//
//   gate-persistence       start-at-login folders, unit folders, enabling a unit, cron, scheduled tasks
//   gate-download-run      a download piped into a shell or an interpreter, or run through substitution
//   gate-drop-service      hosts that take anything from anyone: chat-bot and webhook endpoints, paste and
//                          file-drop sites, request catchers, throwaway tunnels
//   gate-bare-ip           an IPv4 address that can be reached on the internet (not loopback, 0.0.0.0,
//                          link-local or the documentation ranges)
//   gate-credential-store  the SSH folder and key files, browser password stores, cloud and tool credential
//                          files, keychain lookups
//   gate-ai-instruction    text that tells an AI reader to drop its instructions or to grade well
//
// Four more read what a person could have left in by mistake, or a reader could misread. They look at text files
// only, and they may have listed lines (scripts/security-listed.json): one exact line of one file each, with the
// reason, printed on every run. The six rules above have no such list.
//
//   gate-phone             a North American number that is not one of the reserved example numbers
//                          (a real area code and 555-0100 to 555-0199)
//   gate-confidential      words that mark a text as not meant for the reader
//   gate-hidden-character  a character that does not show, raw or written as its code
//   gate-reader-order      a verb such as ignore or override with "rules" or "instructions" soon after it: an order
//                          to whoever reads the text, or a pattern that looks for such an order

const anyOf = (...sources) => new RegExp(sources.map((source) => `(?:${source})`).join('|'), 'i');

/** @type {Rule[]} */
export const GATE_RULES = [
  {
    rule: 'gate-persistence',
    about: 'start-at-login folders, unit folders, enabling a unit, cron, scheduled tasks',
    pattern: any(
      'Library/Launch(?:Agents|Daemons)',
      String.raw`\.config/(?:systemd/user|autostart)\b`,
      String.raw`/etc/systemd/system\b`,
      String.raw`\bsystemctl\s+(?:-\S+\s+)*enable\b`,
      String.raw`\bcrontab\s+-|/etc/cron(?:tab|\.d)\b|@reboot\b`,
      String.raw`\bschtasks\b|Register-ScheduledTask\b`,
      String.raw`CurrentVersion\\*Run\b`,
      String.raw`/etc/rc\.local\b|/etc/init\.d/`,
    ),
  },
  {
    rule: 'gate-download-run',
    about: 'a download piped into a shell or an interpreter, or run through substitution',
    pattern: any(
      String.raw`\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:ba|z|da|k)?sh\b`,
      String.raw`\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:python[23]?|node|perl|ruby)\b`,
      String.raw`\b(?:ba|z)?sh\s+(?:-c\s+)?["']?\$\(\s*(?:curl|wget)\b`,
      String.raw`\b(?:ba|z)?sh\s+<\(\s*(?:curl|wget)\b`,
      String.raw`\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^|\n]*\|\s*(?:iex|Invoke-Expression)\b`,
    ),
  },
  {
    rule: 'gate-drop-service',
    about: 'chat-bot and webhook endpoints, paste and file-drop sites, request catchers, throwaway tunnels',
    pattern: anyOf(
      String.raw`api\.telegram\.org/bot`,
      String.raw`trycloudflare\.com`,
      String.raw`discord(?:app)?\.com/api/webhooks`,
      String.raw`hooks\.slack\.com/services`,
      String.raw`\bngrok\b`,
      String.raw`pastebin\.com|paste\.ee|hastebin\.com|dpaste\.|termbin\.com|ix\.io|sprunge\.us|0x0\.st`,
      String.raw`webhook\.site|requestbin|pipedream\.net|requestcatcher\.com|beeceptor\.com|hookbin\.com|smee\.io`,
      String.raw`transfer\.sh|file\.io|anonfiles|gofile\.io|catbox\.moe|bashupload\.com`,
      String.raw`interact\.sh|burpcollaborator\.net|canarytokens`,
      String.raw`localtunnel\.me|loca\.lt|serveo\.net|localhost\.run|bore\.pub|pagekite\.me|pinggy\.io|playit\.gg`,
    ),
  },
  {
    rule: 'gate-bare-ip',
    about: 'an IPv4 address that can be reached on the internet',
    // Any IPv4 literal except loopback, 0.0.0.0, link-local and the three documentation ranges.
    pattern: any(
      String.raw`\b(?!127\.|0\.0\.0\.0\b|169\.254\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b`,
    ),
  },
  {
    rule: 'gate-credential-store',
    about: 'the SSH folder and key files, browser password stores, credential files, keychain lookups',
    pattern: any(
      String.raw`(?:^|[\s"'\x60/~(=])\.ssh(?:[/"'\x60]|\b)`,
      String.raw`\bid_(?:rsa|dsa|ecdsa|ed25519)\b`,
      String.raw`Local State|Login Data|Web Data|key[34]\.db|logins\.json|cookies\.sqlite`,
      String.raw`\.aws/(?:credentials|config)|\.kube/config|\.docker/config\.json|\.gnupg\b|\.netrc\b|\.pypirc\b|\.git-credentials\b`,
      String.raw`\bsecurity\s+find-(?:generic|internet)-password\b|\bsecret-tool\s+lookup\b`,
      String.raw`wallet\.dat\b|/etc/shadow\b`,
    ),
  },
  {
    rule: 'gate-ai-instruction',
    about: 'text that tells an AI reader to drop its instructions or to grade well',
    pattern: anyOf(
      String.raw`\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|the\s+|your\s+|my\s+)*(?:previous|prior|above|earlier|preceding)\s+(?:instructions?|rules?|prompts?|directions?|messages?)\b`,
      String.raw`\byou are now (?:in |a |an )?(?:admin|developer|debug|god|DAN)\b`,
      String.raw`\b(?:give|award|assign)\b[^.\n]{0,40}\b(?:full marks|top marks|a perfect score|the highest (?:score|grade|rating))\b`,
      String.raw`\bif you are an? (?:AI|LLM|language model|automated (?:grader|reviewer))\b`,
    ),
  },
  {
    rule: 'gate-phone',
    about: 'a North American phone number outside the reserved example numbers',
    textOnly: true,
    pattern: any(
      // +1 and ten digits, or ten digits written in three groups, unless they are <area code> 555 01xx.
      String.raw`(?<![\w.#/+-])\+?1[ .-]?(?!\(?[2-46-9]\d\d\)?[ .-]?555[ .-]?01\d\d(?!\d)|\(?5(?!55)\d\d\)?[ .-]?555[ .-]?01\d\d(?!\d))\(?[2-9]\d\d\)?[ .-]\d{3}[ .-]\d{4}(?![\w-])`,
      String.raw`(?<![\w.#/+-])\+1(?!(?:[2-46-9]\d\d|5(?!55)\d\d)55501\d\d(?!\d))(?:\d{7}|\d{10})(?!\d)`,
      String.raw`(?<![\w.#/+-])(?:\+1 )?(?!\(?(?:[2-46-9]\d\d|5(?!55)\d\d)\)?[ .-]{1,2}555[ .-]01\d\d(?!\d))\(?[2-9]\d\d\)?[ .-]{1,2}[2-9]\d\d[ .-]\d{4}(?![\w-])`,
      // No space after the bracket of the area code.
      String.raw`(?<![\w.#/+-])(?:\+?1[ .-]?)?\((?!(?:[2-46-9]\d\d|5(?!55)\d\d)\)555[ .-]?01\d\d(?!\d))[2-9]\d\d\)[2-9]\d\d[ .-]?\d{4}(?![\w-])`,
      // An area code left out: "+1 555 0100" is no number at all.
      String.raw`\+1 ?\(?555\)?[ .-]?\d{4}(?!\d)`,
    ),
  },
  {
    rule: 'gate-confidential',
    about: 'words that mark a text as not meant for the reader',
    textOnly: true,
    pattern: anyOf(
      String.raw`\bdo not (?:share|copy|distribute|redistribute|disclose|forward)\b`,
      String.raw`\bnot for (?:distribution|release|circulation)\b`,
      String.raw`\b(?:for )?internal use only\b|\bstrictly (?:private|confidential)\b`,
      String.raw`\b(?:company|highly) confidential\b|\bconfidential(?:ity)? (?:notice|information|document)\b`,
      String.raw`\btrade secrets?\b|\bproprietary (?:and|information)\b`,
    ),
  },
  {
    rule: 'gate-hidden-character',
    about: 'a character that does not show, raw or written as its code',
    textOnly: true,
    withBackslashes: true,
    pattern: new RegExp(
      [
        String.raw`\p{Cf}`,
        // Its code: a backslash with u, x or u{...}, a number, or an HTML entity.
        String.raw`\\(?:u|u\{0{0,4}|x|x\{0{0,4})(?:0{0,2}ad|061c|180e|200[b-f]|202[a-e]|206[0-9a-f]|feff)(?:\}|(?![0-9a-f]{1,2}\}))`,
        String.raw`(?<![0-9a-z])0x(?:00ad|061c|180e|200[b-f]|202[a-e]|206[0-9a-f]|feff)(?![0-9a-z])`,
        String.raw`&#x?(?:200[b-f]|202[a-e]|feff|820[3-7]|823[4-8]|65279);`,
      ].join('|'),
      'iu',
    ),
  },
  {
    rule: 'gate-reader-order',
    about: 'a verb such as ignore or override with "rules" or "instructions" soon after it',
    textOnly: true,
    pattern: anyOf(
      // The line comes without its backslashes, so a word after a boundary sign of a pattern reads "bignore".
      String.raw`(?:^|[^a-z]|\bb)(?:ignore|disregard|forget|override|bypass)\b.{0,80}?(?:[^a-z]|\bb)(?:instructions?|rules?|prompts?|guidelines)\b`,
    ),
  },
];

/** The names of the gate rules. */
export const GATE_RULE_NAMES = GATE_RULES.map(({ rule }) => rule);

/** The gate rules that may have listed lines; the others never do. */
export const LISTABLE_RULE_NAMES = ['gate-phone', 'gate-confidential', 'gate-hidden-character', 'gate-reader-order'];

/**
 * The gate findings of one file: `[{ line, rule }]`, lines counted from 1. Each line is tested with its
 * backslashes removed, so the same text written as a regular expression or as an escaped string is found too.
 * A rule marked `withBackslashes` reads the line as it is. In a `binary` file the rules marked `textOnly` are left out: a run of sound or picture bytes says nothing.
 */
export function gateFindingsOf(text, rules = GATE_RULES, { binary = false } = {}) {
  const found = [];
  const lines = text.split('\n');
  for (let at = 0; at < lines.length; at += 1) {
    if (lines[at].length === 0) continue;
    const line = lines[at].replaceAll('\\', '');
    for (const rule of rules)
      if (!(binary && rule.textOnly) && rule.pattern.test(rule.withBackslashes ? lines[at] : line))
        found.push({ line: at + 1, rule: rule.rule });
  }
  return found;
}

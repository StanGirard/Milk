// A whole, optionally quoted key keeps JSX values like "new-password" out
// of the match. A bare identifier after a JS property name can be code.
const credential = /(["']?)(?:\w+_)?(?:password|passwd|(?:client[-_]?)?secret|(?:access[-_]?|refresh[-_]?|auth[-_]?)?token|api[_-]?key|database_url|authorization|access[_-]?key(?:id)?|secret[_-]?access[_-]?key|private[_-]?key)\1/.source;
const assignment = credential + /\s*(?::|=(?![=>]))\s*/.source;
const bareValue = /[^\s"'`,;{}()]+[ \t]*;?[ \t]*$/.source;
const secretPatterns = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-|AKIA|ASIA)[\w-]{12,}/,
  /\bre_[A-Za-z0-9_-]{24,}/,
  /\b[rs]k_(?:test|live)_[A-Za-z0-9_-]{12,}/,
  /\bmilk_(?:cli_)?[\w-]{24,}/i,
  /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/i,
  /Bearer\s+[\w.~+/=-]{8,}|:\/\/[^/\s:]+:[^/\s]+@/i,
  /(?:_authToken|_password)\s*=\s*\S+/i,
  new RegExp(/^[ \t]*export[ \t]+/.source + credential + "=" + bareValue, "im"),
  new RegExp(/[?&#]/.source + credential + /=(?![=>]|\$\{)[^\s"',;{}&]+/.source, "i"),
];
const configLine = new RegExp(/^[ \t]*(?:export[ \t]+)?/.source + assignment + bareValue, "im");
const dataAssignment = new RegExp(/(?<![\w-])/.source + assignment + /["'`]?[^\s"'`,;{}]{4,}/.source, "i");

// A colon after a member access can be a ternary (ok ? user.token : "missing").
const literal = /\s*(?:"(?=[^"])|'(?=[^'])|`(?=[^`])|\d+\b)/.source;
const literalAssignments = [
  new RegExp(/(?<![\w-])/.source + credential + /(?:\s*\])?\s*=/.source + literal, "gi"),
  new RegExp(/(?:^[ \t]*|[,{]\s*)/.source + credential + /\s*:/.source + literal, "gim"),
];

// Inspect only the assigned template. An escaped dollar or an interpolation
// containing just a quoted value or number still represents a constant.
function dynamicTemplate(text: string, start: number) {
  // Match at the current offset without copying the remaining input. Consume
  // escapes in pairs so an escaped quote cannot end the string.
  const constant = /\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\d+)\s*\}/sy;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "`") return false;
    else if (text.startsWith("${", i)) {
      constant.lastIndex = i + 2;
      if (!constant.test(text)) return true;
      i = constant.lastIndex - 1;
    }
  }
  return false;
}

// A compact key=value file is still data even with a script extension.
// Within code, a bare identifier can be a reference regardless of length.
const compactRecord = new RegExp(/^[ \t]*/.source + credential + /=[\w+/-]+=*[ \t]*$/.source, "im");
function recordFile(text: string) {
  for (const [line] of text.matchAll(/[^\r\n]+/g)) {
    const entry = line.trim();
    if (!entry || entry.startsWith("#")) continue;
    if (!/^(?:export[ \t]+)?[\w.-]+=(?:"[^"]*"|'[^']*'|[^\s;(){}`]+)$/.test(entry)) return false;
  }
  return true;
}

// Both callers pass the full byte sequence decoded as Latin-1, including binary files.
export function hasArchiveCredential(path: string, text: string): boolean {
  if (secretPatterns.some(pattern => pattern.test(text))) return true;
  const script = /\.[cm]?[jt]sx?$/i.test(path);
  for (const pattern of literalAssignments) {
    for (const match of text.matchAll(pattern)) {
      if (!script || !match[0].endsWith("`") || !dynamicTemplate(text, match.index + match[0].length)) return true;
    }
  }
  if (!script) return configLine.test(text) || dataAssignment.test(text);
  return compactRecord.test(text) && recordFile(text);
}

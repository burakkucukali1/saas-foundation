// A small SQL scanner for checking migration files, not a parser: it blanks out comments, string
// literals, quoted identifiers and dollar-quoted bodies (function bodies, DO blocks), then splits the
// rest on semicolons. What remains is the top-level statements, which is enough to spot statements
// that change the session or the transaction.

const DOLLAR_TAG = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/;

/** Returns the end index (exclusive) of the quoted or commented section starting at `start`. */
function skipSection(sql: string, start: number): number {
  const rest = sql.slice(start);
  if (rest.startsWith('--')) {
    const newline = sql.indexOf('\n', start);
    return newline === -1 ? sql.length : newline;
  }
  if (rest.startsWith('/*')) {
    // Block comments nest in PostgreSQL.
    let depth = 0;
    let index = start;
    while (index < sql.length) {
      if (sql.startsWith('/*', index)) {
        depth += 1;
        index += 2;
      } else if (sql.startsWith('*/', index)) {
        depth -= 1;
        index += 2;
        if (depth === 0) return index;
      } else {
        index += 1;
      }
    }
    return sql.length;
  }
  // `$` inside an identifier (my$table) does not start a dollar quote.
  const tag = /[A-Za-z0-9_$]/.test(sql[start - 1] ?? '') ? undefined : DOLLAR_TAG.exec(rest)?.[0];
  if (tag !== undefined) {
    const end = sql.indexOf(tag, start + tag.length);
    return end === -1 ? sql.length : end + tag.length;
  }
  const quote = sql[start];
  if (quote === "'" || quote === '"') {
    const escapes = quote === "'" && /[eE]/.test(sql[start - 1] ?? '');
    let index = start + 1;
    while (index < sql.length) {
      const char = sql[index];
      if (escapes && char === '\\') {
        index += 2;
      } else if (char === quote && sql[index + 1] === quote) {
        index += 2;
      } else if (char === quote) {
        return index + 1;
      } else {
        index += 1;
      }
    }
    return sql.length;
  }
  return start;
}

/** Top-level statements of `sql` with comments, literals and bodies blanked out, trimmed, non-empty. */
export function topLevelStatements(sql: string): string[] {
  let text = '';
  let index = 0;
  while (index < sql.length) {
    const end = skipSection(sql, index);
    if (end > index) {
      text += ' ';
      index = end;
    } else {
      text += sql.charAt(index);
      index += 1;
    }
  }
  return text
    .split(';')
    .map((statement) => statement.replace(/\s+/g, ' ').trim())
    .filter((statement) => statement.length > 0);
}

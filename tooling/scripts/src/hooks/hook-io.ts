// Shared helpers for Claude Code hook scripts. Node built-ins only: hooks must work before `pnpm install`.

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function getString(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === 'string' ? field : undefined;
}

export function getBoolean(value: unknown, key: string): boolean {
  return isRecord(value) && value[key] === true;
}

export async function readStdinJson(): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text === '' ? {} : (JSON.parse(text) as unknown);
}

/** Directory the Claude Code session started in (documented hook env var), else the cwd. */
export function projectDir(): string {
  return process.env['CLAUDE_PROJECT_DIR'] ?? process.cwd();
}

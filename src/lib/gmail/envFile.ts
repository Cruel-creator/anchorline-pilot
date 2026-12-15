// Silent .env.local line upsert (D-07): used by the user-run OAuth helper so the refresh token is
// written to disk and never printed.

/**
 * Replaces the `NAME=` line or appends one, keeping every other line and the file's line ending
 * style and final newline. Throws on a name or value that could inject another line.
 */
export function upsertEnvLine(text: string, name: string, value: string): string {
  if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error("upsertEnvLine: invalid variable name");
  if (/[\r\n]/.test(value)) throw new Error("upsertEnvLine: value must be a single line");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const newLine = `${name}=${value}`;
  if (text === "") return `${newLine}${eol}`;
  const hadFinalNewline = text.endsWith("\n");
  const lines = text.split(/\r?\n/);
  if (hadFinalNewline) lines.pop();
  const prefix = `${name}=`;
  const index = lines.findIndex((l) => l.startsWith(prefix));
  if (index >= 0) lines[index] = newLine;
  else lines.push(newLine);
  return lines.join(eol) + (hadFinalNewline ? eol : "");
}

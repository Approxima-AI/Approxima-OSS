const MAX_OUTPUT_LINES = 200;
const MAX_OUTPUT_BYTES = 50_000;

export function truncate(output: string): string {
  const lines = output.split("\n");
  if (lines.length > MAX_OUTPUT_LINES) {
    const half = Math.floor(MAX_OUTPUT_LINES / 2);
    return (
      lines.slice(0, half).join("\n") +
      `\n\n... (${lines.length - MAX_OUTPUT_LINES} lines truncated) ...\n\n` +
      lines.slice(-half).join("\n")
    );
  }
  if (output.length > MAX_OUTPUT_BYTES) {
    return output.substring(0, MAX_OUTPUT_BYTES) + `\n... (truncated at ${MAX_OUTPUT_BYTES} bytes)`;
  }
  return output;
}

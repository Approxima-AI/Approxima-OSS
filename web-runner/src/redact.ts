/**
 * Build a function that replaces known secret values with "•••".
 * Returns the identity function when there are no secrets to scrub.
 *
 * Secrets reach the runner inside resolved step text (the agent has to type the
 * real value), so they can surface in captions and console logs. This scrubs
 * those transient surfaces; values shorter than 2 chars are skipped to avoid
 * mangling unrelated text.
 */
export function makeRedactor(secretValues?: string[]): (s: string) => string {
  const values = (secretValues ?? [])
    .filter((v) => typeof v === "string" && v.length >= 2)
    .sort((a, b) => b.length - a.length); // longest first, so overlaps redact fully
  if (values.length === 0) return (s) => s;
  return (s: string) => {
    let out = s;
    for (const v of values) out = out.replaceAll(v, "•••");
    return out;
  };
}

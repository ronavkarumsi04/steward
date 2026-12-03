/** Longest title a run list shows before it shortens the instruction. */
export const RUN_TITLE_MAX = 80;

/**
 * A run's instruction as a list-sized title: its first non-empty line, cut at a sentence or a word when it is long.
 * The full instruction stays on the run's own page.
 */
export function runTitle(intent: string | null | undefined, max = RUN_TITLE_MAX): string {
  const line = (intent ?? "").split(/\r?\n/).find((l) => l.trim())?.trim().replace(/^#{1,6}\s+/, "") ?? "";
  if (line.length <= max) return line;
  const head = line.slice(0, max + 1);
  const floor = Math.floor(max * 0.3);
  const sentence = [...head.matchAll(/(?<!\b\d{1,3})[.!?:;](?=\s)/g)].map((m) => m.index).find((i) => i >= floor && i < max);
  if (sentence !== undefined) return line.slice(0, /[.!?]/.test(line.charAt(sentence)) ? sentence + 1 : sentence).trimEnd();
  const space = head.lastIndexOf(" ", max - 1);
  return `${line.slice(0, space >= floor ? space : max - 1).trimEnd().replace(/[,;:\-–—]+$/, "")}…`;
}

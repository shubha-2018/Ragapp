/**
 * The model is allowed to cite only the excerpts it was given. Anything else is
 * removed before the text is stored or shown, so a citation chip can never
 * point at a source that does not exist.
 */
export function sanitizeCitations(
  text: string,
  sourceCount: number,
): { text: string; cited: number[] } {
  const cited = new Set<number>();

  const cleaned = text.replace(/\[(\d{1,2}(?:\s*,\s*\d{1,2})*)\]/g, (_match, group: string) => {
    const numbers = group
      .split(",")
      .map((value) => Number.parseInt(value.trim(), 10))
      .filter((value) => Number.isInteger(value) && value >= 1 && value <= sourceCount);

    for (const number of numbers) cited.add(number);
    return numbers.length > 0 ? `[${numbers.join(", ")}]` : "";
  });

  return {
    text: cleaned
      .replace(/[ \t]{2,}/g, " ")
      .replace(/ +([.,;:!?])/g, "$1")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    cited: [...cited].sort((a, b) => a - b),
  };
}

/** Map citation numbers back to the retrieved sources, preserving prompt order. */
export function citedSources<T>(sources: T[], cited: number[]): T[] {
  return cited
    .map((number) => sources[number - 1])
    .filter((source): source is T => source !== undefined);
}

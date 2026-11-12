/**
 * Forgiving keyword matching for flow triggers ("contains" mode).
 *
 * A plain substring test fails in both directions: the keyword "hi"
 * fires on "this" and "shipping", while "bootcamp" misses a customer
 * who typed "boot camp" or "bootcmap". This matcher works on whole
 * words instead, and tolerates the ways people actually mistype:
 *
 *   - spacing     "boot camp" ⇄ "bootcamp"   (either side may have the space)
 *   - small typos "bootcmap", "botcamp"      (longer keywords only)
 *   - endings     "bootcamps", "helpful"     (keyword is the start of a word)
 *   - stretching  "hii", "heyyy"             (last letter repeated)
 *
 * Callers lowercase both sides first unless the trigger is
 * case-sensitive; this module compares the strings as given.
 */

/** Anything that is not a letter, combining mark or digit separates words. */
const WORD_SEPARATORS = /[^\p{L}\p{M}\p{N}]+/u;

/** Shortest keyword that may match as the start of a longer word. */
const MIN_PREFIX_LENGTH = 4;

function words(text: string): string[] {
  return text.split(WORD_SEPARATORS).filter(Boolean);
}

/**
 * How many typos a keyword of this length forgives. Short keywords get
 * none — one edit away from "hi" or "buy" is a different word.
 */
export function typoBudget(length: number): number {
  if (length < 5) return 0;
  if (length < 9) return 1;
  return 2;
}

/**
 * True when `a` can be turned into `b` with at most `max` edits, where
 * an edit is one inserted, deleted, replaced or swapped-with-neighbour
 * character (so "bootcmap" → "bootcamp" is a single edit).
 */
export function withinEdits(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prevPrev: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (
        i > 1 &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1]
      ) {
        value = Math.min(value, prevPrev[j - 2] + 1);
      }
      row.push(value);
      if (value < rowMin) rowMin = value;
    }
    // Every later row can only grow from this one's minimum.
    if (rowMin > max) return false;
    prevPrev = prev;
    prev = row;
  }
  return prev[b.length] <= max;
}

/** "hii" / "heyyy": the keyword followed only by repeats of its last letter. */
function isStretched(candidate: string, keyword: string): boolean {
  if (candidate.length <= keyword.length || !candidate.startsWith(keyword)) {
    return false;
  }
  const last = keyword[keyword.length - 1];
  for (let i = keyword.length; i < candidate.length; i++) {
    if (candidate[i] !== last) return false;
  }
  return true;
}

/**
 * Does `text` contain `keyword`, allowing for spacing, small typos,
 * word endings and stretched letters?
 */
export function containsKeyword(text: string, keyword: string): boolean {
  const keywordWords = words(keyword);
  // A keyword with no letters or digits (an emoji, "?") has no words to
  // compare — fall back to the literal substring test.
  if (keywordWords.length === 0) return text.includes(keyword);

  const textWords = words(text);
  // Spaces are ignored on both sides, so compare the keyword with its
  // spaces removed against runs of neighbouring words joined together.
  const target = keywordWords.join("");
  const budget = typoBudget(target.length);

  for (let start = 0; start < textWords.length; start++) {
    const first = textWords[start];
    if (target.length >= MIN_PREFIX_LENGTH && first.startsWith(target)) {
      return true;
    }
    if (isStretched(first, target)) return true;

    let joined = "";
    for (let end = start; end < textWords.length; end++) {
      joined += textWords[end];
      if (joined.length > target.length + budget) break;
      if (joined === target) return true;
      // Typos almost never land on the first letter; requiring it to
      // match keeps "show much" from matching the keyword "how much".
      if (
        budget > 0 &&
        joined[0] === target[0] &&
        withinEdits(joined, target, budget)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Smart, resilient project matcher for DorianOS and OmniFocus 4.
 * Handles renumbering (1 -> 2, 3 -> 1), renaming ("Find" -> "Land", "Health" -> "Wealth"),
 * variable whitespace, emoji decorations, and semantic synonyms.
 *
 * Matching works on whole words, so "land" in "Landing page" or "300" in
 * "Read 300 pages" no longer links an unrelated project.
 */

// Cleaned names shorter than this only match exactly, so a tiny name like
// "Fin" can't swallow every project that happens to contain it.
const MIN_SUBSTRING_LENGTH = 4;

// Known life pillars & core ventures. Two names match when both contain at
// least one word from the same cluster. Words are compared after cleaning.
const SEMANTIC_CLUSTERS = [
  // Forward: "Find Next Role" <-> "Land Next Role"
  [/^roles?$/],
  // Freedom: "Sell 300 Planners" <-> "300 Planners"
  [/^planners?$/],
  // Finance: "Financial Health" <-> "Improve Financial Wealth" <-> "Runway"
  [/^financ/, /^wealth$/, /^runway$/],
];

export function cleanProjectString(s = "") {
  return s
    .replace(/[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F600}-\u{1F64F}\u{1F680}-\u{1F6FF}]/gu, "")
    .replace(/[^\w\s]/gi, " ")
    .replace(/\d+/g, " ") // Strip numbers (1, 2, 3) so renumbering doesn't break matching
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function containsWords(haystack, needle) {
  return ` ${haystack} `.includes(` ${needle} `);
}

function inCluster(words, cluster) {
  return words.some((w) => cluster.some((re) => re.test(w)));
}

export function matchProjectNames(target, candidate) {
  if (!target || !candidate) return false;
  const t = target.toLowerCase().trim();
  const c = candidate.toLowerCase().trim();
  if (!t || !c) return false;

  // 1. Exact match
  if (t === c) return true;

  // 2. Cleaned without emojis and numbers: equal, or one is a run of whole words in the other
  const cleanT = cleanProjectString(t);
  const cleanC = cleanProjectString(c);
  if (!cleanT || !cleanC) return false;
  if (cleanT === cleanC) return true;

  const shorter = cleanT.length <= cleanC.length ? cleanT : cleanC;
  const longer = shorter === cleanT ? cleanC : cleanT;
  if (shorter.length >= MIN_SUBSTRING_LENGTH && containsWords(longer, shorter)) return true;

  // 3. Semantic keyword clustering on whole words
  const wordsT = cleanT.split(" ");
  const wordsC = cleanC.split(" ");
  return SEMANTIC_CLUSTERS.some((cluster) => inCluster(wordsT, cluster) && inCluster(wordsC, cluster));
}

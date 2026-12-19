/**
 * Fuzzy matching for the command palette.
 *
 * Built for two kinds of query at once. Command names are short and typed as
 * abbreviations — "fv" for Fit graph to view, "undo" for Undo — so a query
 * matches when its letters appear in order, with word starts and runs scoring
 * highest. Track titles are typed as fragments of a remembered name — "arou"
 * for Around the World — so a contiguous run beats a scatter of the same
 * letters by a wide margin. Each word of the query has to match on its own,
 * in the title or in the command's other words, so "daft world" finds a track
 * by its artist and its title together.
 *
 * Pure and synchronous: it runs on every keystroke over every registered
 * command, so it allocates per match, not per character.
 */

import { COMMAND_GROUPS, type Command, type CommandGroup } from "./commands.js";

/** One matched command, with the title characters to highlight. */
export interface CommandMatch {
  readonly command: Command;
  readonly score: number;
  /** Indices into `command.title`, ascending. Empty when the match was elsewhere. */
  readonly highlights: readonly number[];
}

export interface CommandSection {
  readonly group: CommandGroup;
  readonly matches: readonly CommandMatch[];
}

interface FieldMatch {
  readonly score: number;
  readonly indices: readonly number[];
}

/**
 * Folds one character for comparison: lower case, accents dropped.
 *
 * Per character rather than over the whole string, so an index into the folded
 * text is an index into the original and highlights land on the right letters.
 * "Beyoncé" folds to "beyonce" and is found by the DJ who did not type the
 * accent.
 */
function fold(text: string): string {
  let out = "";
  for (const char of text) {
    const base = char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    // A character that folds to nothing, or to two, keeps one slot so the
    // indices stay aligned. Its first letter is the one a DJ would type.
    out += base.length === 0 ? char : base.charAt(0);
    // Astral characters are two UTF-16 units; keep the string the same length.
    if (char.length === 2) out += "\u0000";
  }
  return out;
}

const WORD = /[\p{L}\p{N}]/u;

function isWordStart(text: string, index: number): boolean {
  if (index === 0) return true;
  const previous = text.charAt(index - 1);
  const current = text.charAt(index);
  if (!WORD.test(previous)) return true;
  // A camelCase hump starts a word too: the M of "DnB MixTape".
  return /\p{Ll}/u.test(previous) && /\p{Lu}/u.test(current);
}

/** Scores a contiguous occurrence of `token` at `at`. */
function substringScore(original: string, at: number, length: number): number {
  let score = 100 + length * 12;
  if (at === 0) score += 40;
  else if (isWordStart(original, at)) score += 25;
  // Later occurrences are slightly worse: the title's opening words are the
  // ones a DJ remembers.
  return score - Math.min(at, 30) * 0.5;
}

/**
 * Walks `token` through `text` as a subsequence.
 *
 * `preferWordStarts` jumps ahead to the next word start that carries the
 * wanted letter before settling for the next occurrence anywhere, so "fv"
 * matches the F of Fit and the V of View rather than a V buried mid-word.
 */
function subsequence(
  folded: string,
  original: string,
  token: string,
  preferWordStarts: boolean,
): FieldMatch | null {
  const indices: number[] = [];
  let from = 0;
  for (const char of token) {
    let found = -1;
    if (preferWordStarts) {
      for (let i = from; i < folded.length; i++) {
        if (folded.charAt(i) === char && isWordStart(original, i)) {
          found = i;
          break;
        }
      }
    }
    if (found === -1) found = folded.indexOf(char, from);
    if (found === -1) return null;
    indices.push(found);
    from = found + 1;
  }

  let score = 0;
  for (let i = 0; i < indices.length; i++) {
    const index = indices[i]!;
    score += 10;
    if (isWordStart(original, index)) score += 18;
    if (i > 0) {
      const gap = index - indices[i - 1]! - 1;
      if (gap === 0) score += 12;
      else score -= Math.min(gap, 8);
    }
  }
  return { score, indices };
}

/** The best way `token` (already folded) matches `text`, or null. */
export function matchField(text: string, token: string): FieldMatch | null {
  if (token.length === 0) return { score: 0, indices: [] };
  const folded = fold(text);

  // A contiguous run is always the better reading of a fragment. Prefer one
  // that starts a word: "world" in "Around the World" should light up World,
  // not the "world" inside a hypothetical "Underworld".
  let best: FieldMatch | null = null;
  for (let at = folded.indexOf(token); at !== -1; at = folded.indexOf(token, at + 1)) {
    const score = substringScore(text, at, token.length);
    if (best === null || score > best.score) {
      best = {
        score,
        indices: Array.from({ length: token.length }, (_, i) => at + i),
      };
    }
  }
  if (best !== null) return best;

  const byWords = subsequence(folded, text, token, true);
  const leftmost = subsequence(folded, text, token, false);
  if (byWords === null) return leftmost;
  if (leftmost === null) return byWords;
  return byWords.score >= leftmost.score ? byWords : leftmost;
}

/** How much a match in each field counts. The title is what the DJ reads. */
const DETAIL_WEIGHT = 0.8;
const KEYWORD_WEIGHT = 0.7;

/** Splits a query into folded words. */
function tokenize(query: string): string[] {
  return fold(query)
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

/** Scores one command against the query's words, or null when any word misses. */
export function matchCommand(command: Command, query: string): CommandMatch | null {
  const tokens = tokenize(query);
  if (tokens.length === 0) return { command, score: 0, highlights: [] };

  let total = 0;
  const highlights = new Set<number>();
  for (const token of tokens) {
    const title = matchField(command.title, token);
    let best: { score: number; inTitle: FieldMatch | null } | null =
      title === null ? null : { score: title.score, inTitle: title };
    const others: Array<readonly [string, number]> = [
      ...(command.detail === undefined ? [] : [[command.detail, DETAIL_WEIGHT] as const]),
      ...(command.keywords ?? []).map((keyword) => [keyword, KEYWORD_WEIGHT] as const),
    ];
    for (const [text, weight] of others) {
      const match = matchField(text, token);
      if (match === null) continue;
      const score = match.score * weight;
      if (best === null || score > best.score) best = { score, inTitle: null };
    }
    if (best === null) return null;
    total += best.score;
    if (best.inTitle !== null) for (const index of best.inTitle.indices) highlights.add(index);
  }

  return {
    command,
    score: total,
    highlights: [...highlights].sort((a, b) => a - b),
  };
}

/**
 * Matches the query against every command and groups what matched.
 *
 * With no query, every command outside the query-only groups is listed by its
 * `order`, then in registration order. With one, each
 * group is ranked by score — ties keep registration order — and the groups
 * themselves are ordered by their best match, so the section holding the
 * likeliest answer is the one the highlight starts in. Disabled commands are
 * kept: they rank as they would if enabled, and say why they are blocked.
 */
export function matchCommands(
  query: string,
  commands: readonly Command[],
  groups: readonly CommandGroup[] = COMMAND_GROUPS,
): CommandSection[] {
  const hasQuery = tokenize(query).length > 0;
  const byGroup = new Map<string, CommandMatch[]>();

  for (const command of commands) {
    const match = matchCommand(command, query);
    if (match === null) continue;
    const list = byGroup.get(command.group);
    if (list) list.push(match);
    else byGroup.set(command.group, [match]);
  }

  const sections: CommandSection[] = [];
  for (const group of groups) {
    if (group.queryOnly && !hasQuery) continue;
    const matches = byGroup.get(group.id);
    if (!matches || matches.length === 0) continue;
    // Array.prototype.sort is stable, so equal scores keep registration order.
    const ranked = hasQuery
      ? [...matches].sort((a, b) => b.score - a.score)
      : [...matches].sort((a, b) => (a.command.order ?? 0) - (b.command.order ?? 0));
    sections.push({
      group,
      matches: group.limit === undefined ? ranked : ranked.slice(0, group.limit),
    });
  }

  if (hasQuery) {
    const best = (section: CommandSection) => section.matches[0]?.score ?? 0;
    // Stable again: equal bests keep the groups' own order.
    sections.sort((a, b) => best(b) - best(a));
  }
  return sections;
}

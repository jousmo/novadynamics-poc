import { isLuhnValid } from './luhn.ts';

/**
 * PII sanitizer (pure, deterministic, linear time).
 *
 * Pipeline (FR-007..FR-011): canonicalize → emails → credit cards → SSNs.
 * ReDoS safety (Constitution III, research.md R6–R9): every quantifier is bounded, there are no
 * nested quantifiers, card detection uses no backtracking regex at all, and the lint rules
 * `regexp/no-super-linear-backtracking` / `regexp/no-super-linear-move` guard every pattern.
 */

export type PiiType = 'EMAIL' | 'CREDIT_CARD' | 'SSN';
export type RedactionCounts = Readonly<Record<PiiType, number>>;

export interface SanitizationResult {
  readonly redacted: string;
  readonly counts: RedactionCounts;
}

export const redactionPlaceholder = (type: PiiType): string => `<REDACTED: ${type}>`;

/** Unicode format characters: zero-width spaces/joiners, BOM, soft hyphen, bidi controls. */
const INVISIBLE_FORMAT_CHARS = /\p{Cf}/gu;

/** RFC 5321 limits: local part ≤ 64, domain ≤ 253, label/TLD ≤ 63. */
const EMAIL_PATTERN = /[\w%+.-]{1,64}@[\d.a-z-]{1,253}\.[a-z]{2,63}/gi;

/** Maximal runs of ASCII digits. Linear: the class cannot backtrack into itself. */
const DIGIT_GROUP = /\d+/g;

/** XXX-XX-XXXX, XXX XX XXXX or exactly 9 digits, never touching other digits. */
const SSN_PATTERN = /(?<!\d)(?:\d{3}[ -]\d{2}[ -]\d{4}|\d{9})(?!\d)/g;

const CARD_MIN_DIGITS = 13;
const CARD_MAX_DIGITS = 19;

interface DigitGroup {
  readonly start: number;
  readonly end: number;
  readonly digits: string;
}

interface Span {
  readonly start: number;
  readonly end: number;
}

interface CardCandidate {
  readonly first: number;
  readonly last: number;
  readonly length: number;
}

/** NFKC folds look-alike characters (full-width digits, ＠, no-break spaces) to ASCII. */
export function canonicalize(text: string): string {
  return text.replace(INVISIBLE_FORMAT_CHARS, '').normalize('NFKC');
}

function replaceAndCount(
  text: string,
  pattern: RegExp,
  type: PiiType,
): { readonly text: string; readonly count: number } {
  let count = 0;
  const replaced = text.replace(pattern, () => {
    count += 1;
    return redactionPlaceholder(type);
  });
  return { text: replaced, count };
}

/** Digit groups joined by exactly one space or dash form a chain (e.g. "4111 1111-1111 1111"). */
function collectDigitChains(text: string): DigitGroup[][] {
  const chains: DigitGroup[][] = [];
  let current: DigitGroup[] = [];

  for (const match of text.matchAll(DIGIT_GROUP)) {
    const group: DigitGroup = {
      start: match.index,
      end: match.index + match[0].length,
      digits: match[0],
    };
    const previous = current.at(-1);
    const separator = previous === undefined ? undefined : text[previous.end];
    const joined =
      previous !== undefined && group.start - previous.end === 1 && (separator === ' ' || separator === '-');

    if (joined) {
      current.push(group);
    } else {
      if (current.length > 0) chains.push(current);
      current = [group];
    }
  }
  if (current.length > 0) chains.push(current);
  return chains;
}

/**
 * Card numbers are group-aligned spans of 13–19 digits that pass Luhn. Spans are chosen longest
 * first (leftmost on ties) without overlap, so a preceding number cannot steal part of a real card
 * and a longer unseparated digit run (> 19 digits) never yields a card.
 */
function findCardSpans(chain: readonly DigitGroup[]): Span[] {
  const candidates: CardCandidate[] = [];
  for (let first = 0; first < chain.length; first += 1) {
    let digits = '';
    for (let last = first; last < chain.length; last += 1) {
      digits += chain[last]?.digits ?? '';
      if (digits.length > CARD_MAX_DIGITS) break;
      if (digits.length >= CARD_MIN_DIGITS && isLuhnValid(digits)) {
        candidates.push({ first, last, length: digits.length });
      }
    }
  }

  candidates.sort((a, b) => b.length - a.length || a.first - b.first);

  const taken = new Array<boolean>(chain.length).fill(false);
  const spans: Span[] = [];
  for (const candidate of candidates) {
    const groups = taken.slice(candidate.first, candidate.last + 1);
    if (groups.some(Boolean)) continue;
    taken.fill(true, candidate.first, candidate.last + 1);

    const firstGroup = chain[candidate.first];
    const lastGroup = chain[candidate.last];
    if (firstGroup && lastGroup) spans.push({ start: firstGroup.start, end: lastGroup.end });
  }
  return spans;
}

function redactCreditCards(text: string): { readonly text: string; readonly count: number } {
  const spans = collectDigitChains(text)
    .flatMap(findCardSpans)
    .sort((a, b) => a.start - b.start);
  if (spans.length === 0) return { text, count: 0 };

  let output = '';
  let cursor = 0;
  for (const span of spans) {
    output += text.slice(cursor, span.start) + redactionPlaceholder('CREDIT_CARD');
    cursor = span.end;
  }
  output += text.slice(cursor);
  return { text: output, count: spans.length };
}

/** Redacts emails, then credit cards, then SSNs from a canonicalized copy of `message`. */
export function sanitize(message: string): SanitizationResult {
  const canonical = canonicalize(message);
  const emails = replaceAndCount(canonical, EMAIL_PATTERN, 'EMAIL');
  const cards = redactCreditCards(emails.text);
  const ssns = replaceAndCount(cards.text, SSN_PATTERN, 'SSN');

  return {
    redacted: ssns.text,
    counts: { EMAIL: emails.count, CREDIT_CARD: cards.count, SSN: ssns.count },
  };
}

/** True when `text` contains anything the sanitizer would redact. */
export function containsPii(text: string): boolean {
  const { counts } = sanitize(text);
  return counts.EMAIL + counts.CREDIT_CARD + counts.SSN > 0;
}

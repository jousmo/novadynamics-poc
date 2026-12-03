import { describe, expect, it } from 'vitest';
import { sanitize } from '../../src/security/sanitizer.ts';

/**
 * SC-006 / Constitution III: sanitizing any input up to the 10 kb body limit, including inputs
 * crafted to trigger regex backtracking, must finish in under 50 ms.
 */
const SIZE = 10_000;
const BUDGET_MS = 50;

const adversarialInputs: Array<[label: string, input: string]> = [
  ['letters without @', 'a'.repeat(SIZE)],
  ['repeated "a@"', 'a@'.repeat(SIZE / 2)],
  ['64-char local part + dotted domain without TLD', `${'a'.repeat(64)}@${'a.1'.repeat(3300)}`],
  ['repeated ".@"', '.@'.repeat(SIZE / 2)],
  ['only @', '@'.repeat(SIZE)],
  ['only dots', '.'.repeat(SIZE)],
  ['email-like chain', 'a.b+c@d.e'.repeat(Math.floor(SIZE / 9))],
  ['digits', '1'.repeat(SIZE)],
  ['digit-space chain', '1 '.repeat(SIZE / 2)],
  ['digit-dash chain', '1-'.repeat(SIZE / 2)],
  ['4-digit groups', '4111 '.repeat(SIZE / 5)],
  ['SSN-like chain', '123-45-'.repeat(Math.floor(SIZE / 7))],
  ['zero-width noise between digits', '1​'.repeat(SIZE / 2)],
  ['NFKC-expanding characters', 'ﷺ'.repeat(3300)],
];

describe('sanitize: ReDoS resistance (SC-006)', () => {
  it.each(adversarialInputs)(`%s completes in < ${BUDGET_MS} ms`, (_label, input) => {
    sanitize(input); // warm-up: JIT and regex compilation are not what we measure
    const started = performance.now();
    sanitize(input);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(BUDGET_MS);
  });
});

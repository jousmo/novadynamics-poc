import { describe, expect, it } from 'vitest';
import { isLuhnValid } from '../../src/security/luhn.ts';

describe('isLuhnValid', () => {
  it.each([
    ['4111111111111111', 'Visa (16)'],
    ['4012888888881881', 'Visa (16)'],
    ['4222222222222', 'Visa (13)'],
    ['4111111111111111110', 'Visa (19)'],
    ['5555555555554444', 'Mastercard'],
    ['5105105105105100', 'Mastercard'],
    ['378282246310005', 'American Express (15)'],
    ['371449635398431', 'American Express (15)'],
    ['6011111111111117', 'Discover'],
    ['3530111333300000', 'JCB'],
    ['30569309025904', 'Diners Club (14)'],
  ])('accepts %s (%s)', (digits) => {
    expect(isLuhnValid(digits)).toBe(true);
  });

  it.each(['4111111111111112', '1234567812345678', '378282246310006', '4111111111111111123'])(
    'rejects %s (bad checksum)',
    (digits) => {
      expect(isLuhnValid(digits)).toBe(false);
    },
  );

  it.each(['', 'abcd', '4111-1111-1111-1111', ' 4111111111111111', '４１１１１１１１１１１１１１１１'])(
    'rejects non-digit input %j',
    (input) => {
      expect(isLuhnValid(input)).toBe(false);
    },
  );
});

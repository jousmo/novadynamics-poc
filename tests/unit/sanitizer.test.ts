import { describe, expect, it } from 'vitest';
import { containsPii, sanitize } from '../../src/security/sanitizer.ts';

const EMAIL = '<REDACTED: EMAIL>';
const CARD = '<REDACTED: CREDIT_CARD>';
const SSN = '<REDACTED: SSN>';

const redact = (text: string): string => sanitize(text).redacted;

describe('sanitize: emails (FR-008)', () => {
  it.each([
    ['contact me at jane.doe@example.com please', `contact me at ${EMAIL} please`],
    ['a+tag@sub.example.co.uk', EMAIL],
    ['Email: JOHN_SMITH@Example.ORG.', `Email: ${EMAIL}.`],
    ['(first-last@my-company.io)', `(${EMAIL})`],
    ['two: a@b.io, c@d.io', `two: ${EMAIL}, ${EMAIL}`],
  ])('redacts %j', (input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it.each(['user@localhost', '@example.com', 'not an email', 'price@ 10.00'])(
    'leaves %j untouched',
    (input) => {
      expect(redact(input)).toBe(input);
    },
  );
});

describe('sanitize: credit cards (FR-009)', () => {
  it.each([
    ['4111 1111 1111 1111', CARD],
    ['4111-1111-1111-1111', CARD],
    ['4111111111111111', CARD],
    ['4111 1111-1111 1111', CARD],
    ['Amex 3782 822463 10005 ok', `Amex ${CARD} ok`],
    ['visa-thirteen 4222222222222', `visa-thirteen ${CARD}`],
    ['visa-nineteen 4111111111111111110', `visa-nineteen ${CARD}`],
    ['4111 1111 1111 1111 110', CARD],
    ['card:5555555555554444.', `card:${CARD}.`],
  ])('redacts %j', (input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it('redacts the card portion when followed by a CVV in the same chain', () => {
    expect(redact('pay with 4111 1111 1111 1111 123 thanks')).toBe(`pay with ${CARD} 123 thanks`);
  });

  it('redacts the card portion when followed by an expiry date', () => {
    expect(redact('4111111111111111 12-28')).toBe(`${CARD} 12-28`);
  });

  it('prefers the longest valid card over a shorter span that swallows a preceding number', () => {
    // "14 4111 1111 1111" (14 digits) is Luhn-valid too; picking it would leak the last group.
    expect(redact('Order 14 4111 1111 1111 1111')).toBe(`Order 14 ${CARD}`);
  });

  it('does not label a number with an invalid Luhn checksum as a card', () => {
    const result = sanitize('try 4111 1111 1111 1112');
    expect(result.redacted).toBe('try 4111 1111 1111 1112');
    expect(result.counts.CREDIT_CARD).toBe(0);
  });

  it('never matches inside a longer unseparated digit run (> 19 digits)', () => {
    const input = 'ref 41111111111111111111111';
    expect(redact(input)).toBe(input);
  });

  it('requires single separators between digit groups', () => {
    const input = '4111  1111  1111  1111';
    expect(sanitize(input).counts.CREDIT_CARD).toBe(0);
  });
});

describe('sanitize: SSNs (FR-010)', () => {
  it.each([
    ['SSN 123-45-6789.', `SSN ${SSN}.`],
    ['ssn: 123 45 6789', `ssn: ${SSN}`],
    ['id 123456789 end', `id ${SSN} end`],
    ['two 111-22-3333 and 444556666', `two ${SSN} and ${SSN}`],
  ])('redacts %j', (input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it.each([
    ['10 digits', '1234567890'],
    ['8 digits', '12345678'],
    ['followed by a digit', '123-45-67890'],
    ['preceded by a digit', '0123-45-6789'],
    ['phone number', '555-123-4567'],
    ['ZIP+4', '12345-6789'],
  ])('leaves %s untouched (%j)', (_label, input) => {
    expect(redact(input)).toBe(input);
  });
});

describe('sanitize: order and combinations (FR-011)', () => {
  it('redacts an email that contains card digits as an EMAIL (emails first)', () => {
    const result = sanitize('4111111111111111@mail.com');
    expect(result.redacted).toBe(EMAIL);
    expect(result.counts).toEqual({ EMAIL: 1, CREDIT_CARD: 0, SSN: 0 });
  });

  it('redacts an email that contains SSN digits as an EMAIL', () => {
    expect(sanitize('123456789@ssn.org').counts).toEqual({ EMAIL: 1, CREDIT_CARD: 0, SSN: 0 });
  });

  it('redacts every PII type in one message and counts them', () => {
    const result = sanitize(
      'Mail jane@x.io or j2@y.dev, card 4111 1111 1111 1111, ssn 123-45-6789, alt 987654321',
    );
    expect(result.redacted).toBe(`Mail ${EMAIL} or ${EMAIL}, card ${CARD}, ssn ${SSN}, alt ${SSN}`);
    expect(result.counts).toEqual({ EMAIL: 2, CREDIT_CARD: 1, SSN: 2 });
  });

  it('returns text without PII unchanged with zero counts', () => {
    const input = 'Hello, how are you? Order #12345 costs $10 on 2026-12-03.';
    expect(sanitize(input)).toEqual({
      redacted: input,
      counts: { EMAIL: 0, CREDIT_CARD: 0, SSN: 0 },
    });
  });

  it('is deterministic', () => {
    const input = 'jane@x.io 4111111111111111 123-45-6789';
    expect(sanitize(input)).toEqual(sanitize(input));
  });
});

describe('sanitize: canonicalization (FR-007)', () => {
  it('redacts a card written with full-width digits', () => {
    expect(redact('４１１１ １１１１ １１１１ １１１１')).toBe(CARD);
  });

  it('redacts a card split by zero-width spaces', () => {
    expect(redact('4111​1111​1111​1111')).toBe(CARD);
  });

  it('redacts a card separated by no-break spaces', () => {
    expect(redact('4111 1111 1111 1111')).toBe(CARD);
  });

  it('redacts an email using a full-width at sign and a soft hyphen', () => {
    expect(redact('jane­.doe＠example.com')).toBe(EMAIL);
  });

  it('redacts an SSN written with mathematical bold digits', () => {
    expect(redact('𝟏𝟐𝟑-𝟒𝟓-𝟔𝟕𝟖𝟗')).toBe(SSN);
  });
});

describe('containsPii', () => {
  it.each(['123456789', 'jane@x.io', '4111-1111-1111-1111', '123-45-6789'])('is true for %j', (value) => {
    expect(containsPii(value)).toBe(true);
  });

  it.each(['user-42', 'u.123', 'abc_def', '12345678'])('is false for %j', (value) => {
    expect(containsPii(value)).toBe(false);
  });
});

const DIGITS_ONLY = /^\d+$/;

/**
 * Luhn (mod 10) checksum used by payment card numbers.
 * Accepts only ASCII digits; anything else is rejected rather than coerced.
 */
export function isLuhnValid(digits: string): boolean {
  if (!DIGITS_ONLY.test(digits)) return false;

  let sum = 0;
  let shouldDouble = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = digits.charCodeAt(index) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

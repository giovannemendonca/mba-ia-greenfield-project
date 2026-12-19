import { randomBytes } from 'crypto';

export const PUBLIC_ID_LENGTH = 11;

const ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
// 248 = 4 * 62: bytes >= 248 are discarded so every character is uniformly distributed.
const MAX_UNBIASED_BYTE = 248;

/** Generates a non-enumerable, URL-safe public id using a CSPRNG. */
export function generatePublicId(): string {
  let result = '';
  while (result.length < PUBLIC_ID_LENGTH) {
    for (const byte of randomBytes(PUBLIC_ID_LENGTH * 2)) {
      if (byte < MAX_UNBIASED_BYTE && result.length < PUBLIC_ID_LENGTH) {
        result += ALPHABET[byte % ALPHABET.length];
      }
    }
  }
  return result;
}

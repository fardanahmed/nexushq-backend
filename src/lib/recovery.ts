import { createHash, randomInt } from 'node:crypto';

// Nothing that can be read as something else on paper: no 0 O, 1 I L, 2 Z, 5 S, 8 B or U V together.
const LETTERS = '23456789ACDEFGHJKMNPQRTVWXY';

// 16 of 27 letters are 76 random bits. Nobody can try them all, so a fast hash is enough here, unlike for a password.
export const newCode = (): string => Array.from({ length: 16 }, () => LETTERS[randomInt(LETTERS.length)]).join('').replace(/.{4}(?=.)/g, '$&-');

export const codeHash = (code: string): string => createHash('sha256').update(code.toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');

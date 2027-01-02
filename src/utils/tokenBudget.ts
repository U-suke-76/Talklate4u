/**
 * Token budget estimation accounting for emoji byte-fallback overhead in llama.cpp / PLaMo.
 */

const CJK_CHARACTER =
  /[\u2e80-\u2eff\u3000-\u303f\u3040-\u30ff\u3100-\u312f\u31a0-\u31bf\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/u;

const WHITESPACE = /\s/u;
const EXTENDED_PICTOGRAPHIC = /\p{Extended_Pictographic}/u;

const BYTE_FALLBACK_TOKENS = 8;
const BMP_SYMBOL_TOKENS = 1;

function isEmojiLike(point: number | undefined): boolean {
  if (point === undefined) return false;
  if (point > 0xffff) return true;
  if (point === 0xfe0e || point === 0xfe0f) return true;
  return EXTENDED_PICTOGRAPHIC.test(String.fromCodePoint(point));
}

/**
 * Standard approximate token estimate (0.5 tokens per CJK char, 0.25 otherwise).
 */
export function estimateTokens(text: string): number {
  let cjk = 0;
  let other = 0;

  for (const ch of text) {
    if (CJK_CHARACTER.test(ch)) {
      cjk++;
    } else if (!WHITESPACE.test(ch)) {
      other++;
    }
  }

  return Math.max(1, Math.ceil(cjk / 2 + other / 4));
}

/**
 * Conservative token estimate accounting for emoji / non-BMP / VS16 / ZWJ byte-fallback.
 */
export function budgetTokens(text: string): number {
  const chars = [...text];
  const points = chars.map((ch) => ch.codePointAt(0) ?? 0);
  let tokens = 0;

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (WHITESPACE.test(ch)) continue;
    const point = points[i]!;
    const prev = i > 0 ? points[i - 1] : undefined;
    const next = i + 1 < points.length ? points[i + 1] : undefined;

    if (point > 0xffff) {
      tokens += BYTE_FALLBACK_TOKENS;
    } else if (point === 0x200d && (isEmojiLike(prev) || isEmojiLike(next))) {
      tokens += BYTE_FALLBACK_TOKENS;
    } else if (point === 0xfe0f && isEmojiLike(prev)) {
      tokens += BYTE_FALLBACK_TOKENS;
    } else if (next === 0xfe0f && isEmojiLike(point)) {
      tokens += BYTE_FALLBACK_TOKENS;
    } else if (CJK_CHARACTER.test(ch)) {
      tokens += 0.5;
    } else if (EXTENDED_PICTOGRAPHIC.test(ch)) {
      tokens += BMP_SYMBOL_TOKENS;
    } else {
      tokens += 0.25;
    }
  }

  return Math.max(1, Math.ceil(tokens));
}

/**
 * Computes an appropriate max_tokens cap for the given input text.
 */
export function completionTokenBudget(text: string, minTokens = 256, maxCap = 1024): number {
  const needed = budgetTokens(text) * 2 + 32;
  return Math.min(maxCap, Math.max(minTokens, needed));
}

/**
 * Detects degenerate repetition loops caused by WebGPU kernel corruption,
 * while ignoring naturally repetitive source inputs (e.g. "ㅋㅋㅋㅋ", "AAAA!").
 */

/** Number of degenerate hits in a session before falling back from WebGPU to CPU. */
export const DEGENERATE_SESSION_BLOCKS = 3;

interface RepeatPattern {
  minLength: number;
  minCopies: number;
  coverage: number;
}

const OUTPUT_REPEAT: RepeatPattern = { minLength: 16, minCopies: 8, coverage: 0.8 };
const SOURCE_REPEAT: RepeatPattern = { minLength: 4, minCopies: 3, coverage: 0.5 };

function compact(value: string): string {
  return value.replace(/\s+/gu, '');
}

function matchesRepeatPattern(value: string, pattern: RepeatPattern): boolean {
  const text = compact(value);
  if (text.length < pattern.minLength) return false;

  const need = Math.ceil(text.length * pattern.coverage);
  for (let size = 1; size <= 8; size++) {
    for (let offset = 0; offset < size; offset++) {
      let run = 0;
      let previous = '';
      for (let i = offset; i + size <= text.length; i += size) {
        const unit = text.slice(i, i + size);
        if (unit === previous) {
          run += size;
        } else {
          previous = unit;
          run = size;
        }
        if (run >= need && run / size >= pattern.minCopies) return true;
      }
    }
  }
  return false;
}

/**
 * Returns true if the output matches a degenerate repetition pattern (1-8 char unit >= 8x, >= 80%).
 */
export function isDegenerateOutput(value: string): boolean {
  return matchesRepeatPattern(value, OUTPUT_REPEAT);
}

/**
 * Returns true if the source text itself is naturally repetitive.
 */
export function isRepetitiveSource(value: string): boolean {
  return matchesRepeatPattern(value.toLocaleLowerCase(), SOURCE_REPEAT);
}

/**
 * Returns true when model output appears broken by GPU kernel corruption / repetition collapse.
 */
export function isBrokenTranslation(source: string, output: string, hitMaxTokens = false): boolean {
  if (!isDegenerateOutput(output)) return false;
  if (isRepetitiveSource(source) || isDegenerateOutput(source)) return false;
  if (hitMaxTokens) return true;

  const srcLen = compact(source).length;
  const outLen = compact(output).length;
  return outLen >= Math.max(srcLen * 8, 48);
}

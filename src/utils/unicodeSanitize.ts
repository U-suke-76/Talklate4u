/**
 * Precision sanitization for invisible Unicode control characters and runaway output detection.
 *
 * Prevents PLaMo 3 Translate (llama.cpp) from looping on invisible characters such as U+2060
 * while preserving emoji ZWJ sequences, joining-script ZWNJ/ZWJ, RTL bidi, variation selectors,
 * and regional flag tag sequences.
 */

export type SanitizeMode = 'careful' | 'aggressive';

const JOINING_LETTER =
  /\p{Script=Arabic}|\p{Script=Syriac}|\p{Script=Thaana}|\p{Script=Nko}|\p{Script=Mongolian}|\p{Script=Phags_Pa}|\p{Script=Manichaean}|\p{Script=Psalter_Pahlavi}|\p{Script=Adlam}|\p{Script=Hanifi_Rohingya}|\p{Script=Hebrew}|\p{Script=Mandaic}|\p{Script=Samaritan}|\p{Script=Yezidi}|\p{Script=Devanagari}|\p{Script=Bengali}|\p{Script=Gurmukhi}|\p{Script=Gujarati}|\p{Script=Oriya}|\p{Script=Tamil}|\p{Script=Telugu}|\p{Script=Kannada}|\p{Script=Malayalam}|\p{Script=Sinhala}|\p{Script=Myanmar}|\p{Script=Khmer}|\p{Script=Tibetan}|\p{Script=Limbu}|\p{Script=Tai_Le}|\p{Script=New_Tai_Lue}|\p{Script=Tai_Tham}|\p{Script=Tai_Viet}|\p{Script=Balinese}|\p{Script=Javanese}|\p{Script=Sundanese}|\p{Script=Cham}|\p{Script=Lepcha}|\p{Script=Buginese}|\p{Script=Tagalog}|\p{Script=Hanunoo}|\p{Script=Buhid}|\p{Script=Tagbanwa}|\p{Script=Rejang}|\p{Script=Batak}|\p{Script=Brahmi}|\p{Script=Kaithi}|\p{Script=Sharada}|\p{Script=Takri}|\p{Script=Khojki}|\p{Script=Khudawadi}|\p{Script=Mahajani}|\p{Script=Modi}|\p{Script=Grantha}|\p{Script=Newa}|\p{Script=Dogra}|\p{Script=Nandinagari}|\p{Script=Gunjala_Gondi}|\p{Script=Masaram_Gondi}|\p{Script=Wancho}|\p{Script=Dives_Akuru}|\p{Script=Nyiakeng_Puachue_Hmong}/u;

const RTL_LETTER =
  /\p{Script=Arabic}|\p{Script=Hebrew}|\p{Script=Syriac}|\p{Script=Thaana}|\p{Script=Nko}|\p{Script=Adlam}|\p{Script=Hanifi_Rohingya}|\p{Script=Mandaic}|\p{Script=Samaritan}|\p{Script=Yezidi}|\p{Script=Psalter_Pahlavi}|\p{Script=Manichaean}/u;

const VISIBLE_CONTENT = /\p{L}|\p{N}|\p{P}|\p{S}|\p{M}/u;

const ALWAYS_DROP = new Set<number>([
  0x00ad, // soft hyphen
  0x034f, // combining grapheme joiner
  0x115f,
  0x1160,
  0x180b,
  0x180c,
  0x180d,
  0x180e,
  0x180f,
  0x200b, // ZWSP
  0x2060, // word joiner
  0x2061,
  0x2062,
  0x2063,
  0x2064,
  0x2065,
  0x206a,
  0x206b,
  0x206c,
  0x206d,
  0x206e,
  0x206f,
  0x3164,
  0xfeff, // BOM / ZWNBSP
  0xffa0,
  0xfff9,
  0xfffa,
  0xfffb,
  0xfffd, // Unicode Replacement Character
]);

const BIDI = new Set<number>([
  0x061c, // Arabic letter mark
  0x200e, // LRM
  0x200f, // RLM
  0x202a,
  0x202b,
  0x202c,
  0x202d,
  0x202e,
  0x2066,
  0x2067,
  0x2068,
  0x2069,
]);

const ZWJ = 0x200d;
const ZWNJ = 0x200c;
const KHMER_INHERENT_AQ = 0x17b4;
const KHMER_INHERENT_AA = 0x17b5;
const MAX_INVISIBLE_RUN = 4;

/** Removes lone UTF-16 surrogates to prevent NFC errors or model corruption. */
export function stripLoneSurrogates(text: string): string {
  let output = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        output += text.slice(i, i + 2);
        i++;
        continue;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    output += text[i];
  }
  return output;
}

function toPoints(text: string): number[] {
  const points: number[] = [];
  for (const ch of text) {
    const point = ch.codePointAt(0);
    if (point !== undefined) points.push(point);
  }
  return points;
}

function fromPoint(point: number): string {
  return String.fromCodePoint(point);
}

function isDefaultIgnorable(point: number): boolean {
  return ALWAYS_DROP.has(point) || /\p{Default_Ignorable_Code_Point}/u.test(fromPoint(point));
}

function isC0OrC1(point: number): boolean {
  return point < 0x20 || (point >= 0x7f && point <= 0x9f);
}

function isPrivateUse(point: number): boolean {
  return (
    (point >= 0xe000 && point <= 0xf8ff) ||
    (point >= 0xf0000 && point <= 0xffffd) ||
    (point >= 0x100000 && point <= 0x10fffd)
  );
}

function isVariationSelector(point: number): boolean {
  return (point >= 0xfe00 && point <= 0xfe0f) || (point >= 0xe0100 && point <= 0xe01ef);
}

function isTagCharacter(point: number): boolean {
  return point === 0xe0001 || (point >= 0xe0020 && point <= 0xe007f);
}

function isEmojiPresentationSelector(point: number): boolean {
  return point === 0xfe0e || point === 0xfe0f;
}

function isExtendedPictographic(point: number): boolean {
  return /\p{Extended_Pictographic}/u.test(fromPoint(point));
}

function isRegionalIndicator(point: number): boolean {
  return /\p{Regional_Indicator}/u.test(fromPoint(point));
}

function isSkinTone(point: number): boolean {
  return point >= 0x1f3fb && point <= 0x1f3ff;
}

function isEmojiZWJNeighbor(point: number): boolean {
  return (
    isEmojiPresentationSelector(point) ||
    isSkinTone(point) ||
    point === 0x20e3 ||
    isExtendedPictographic(point) ||
    isRegionalIndicator(point)
  );
}

function isJoiningLetter(point: number): boolean {
  return JOINING_LETTER.test(fromPoint(point));
}

function isJoiningMark(point: number): boolean {
  return /\p{Mn}|\p{Mc}/u.test(fromPoint(point));
}

function isRtlLetter(point: number): boolean {
  return RTL_LETTER.test(fromPoint(point));
}

function isKhmer(point: number): boolean {
  return /\p{Script=Khmer}/u.test(fromPoint(point));
}

function isKhmerInherentVowel(point: number): boolean {
  return point === KHMER_INHERENT_AQ || point === KHMER_INHERENT_AA;
}

function isIdeograph(point: number): boolean {
  return /\p{Unified_Ideograph}/u.test(fromPoint(point));
}

function isInvisibleRunChar(point: number): boolean {
  return point === ZWJ || point === ZWNJ || BIDI.has(point) || isTagCharacter(point);
}

function mapSpace(point: number): string | null {
  if (point === 0x2028 || point === 0x2029) return '\n';
  if (point === 0x0009 || point === 0x000a) return fromPoint(point);
  if (point === 0x0020) return ' ';
  if (/\p{Zs}/u.test(fromPoint(point))) return ' ';
  return null;
}

function needsJoinerTables(text: string): boolean {
  return /[\u200c\u200d]/u.test(text);
}

interface NeighborTables {
  prevImmediate: Array<number | undefined>;
  prevNonMark: Array<number | undefined>;
  nextNonMark: Array<number | undefined>;
}

function buildNeighborTables(points: readonly number[]): NeighborTables {
  const prevImmediate = new Array<number | undefined>(points.length);
  const prevNonMark = new Array<number | undefined>(points.length);
  const nextNonMark = new Array<number | undefined>(points.length);

  let lastImmediate: number | undefined;
  let lastNonMark: number | undefined;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    prevImmediate[i] = lastImmediate;
    prevNonMark[i] = lastNonMark;
    if (p !== ZWJ && p !== ZWNJ) {
      lastImmediate = p;
      if (!isJoiningMark(p)) lastNonMark = p;
    }
  }

  let upcomingNonMark: number | undefined;
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i]!;
    nextNonMark[i] = upcomingNonMark;
    if (p !== ZWJ && p !== ZWNJ && !isJoiningMark(p)) {
      upcomingNonMark = p;
    }
  }

  return { prevImmediate, prevNonMark, nextNonMark };
}

function keepJoiner(
  point: number,
  index: number,
  neighbors: NeighborTables,
  mode: SanitizeMode,
): boolean {
  const prev = neighbors.prevNonMark[index];
  const next = neighbors.nextNonMark[index];
  const prevImmediate = neighbors.prevImmediate[index];

  if (point === ZWJ && prev !== undefined && next !== undefined) {
    if (isEmojiZWJNeighbor(prev) && isEmojiZWJNeighbor(next)) return true;
  }

  if (point === ZWJ && prevImmediate !== undefined && isJoiningMark(prevImmediate)) {
    return true;
  }

  if (mode === 'aggressive') return false;

  if (prev !== undefined && next !== undefined && isJoiningLetter(prev) && isJoiningLetter(next)) {
    return true;
  }
  return false;
}

function keepVariationSelector(
  point: number,
  previous: number | undefined,
  mode: SanitizeMode,
): boolean {
  if (previous === undefined) return false;
  if (isEmojiPresentationSelector(point)) {
    return (
      isExtendedPictographic(previous) ||
      isRegionalIndicator(previous) ||
      /\p{S}/u.test(fromPoint(previous)) ||
      previous === 0x20e3 ||
      (previous >= 0x30 && previous <= 0x39) ||
      previous === 0x23 ||
      previous === 0x2a
    );
  }
  if (mode === 'aggressive') return false;
  if (point >= 0xe0100 && point <= 0xe01ef) return isIdeograph(previous);
  return isExtendedPictographic(previous) || /\p{S}/u.test(fromPoint(previous));
}

function inEmojiTagSequence(points: readonly number[], index: number): boolean {
  if (!isTagCharacter(points[index]!)) return false;
  let cursor = index;
  while (cursor >= 0 && isTagCharacter(points[cursor]!)) {
    cursor--;
  }
  return cursor >= 0 && points[cursor] === 0x1f3f4;
}

/**
 * Strips unnecessary invisible control characters and lone surrogates, normalizing to NFC.
 */
export function sanitizeTranslationInput(text: string, mode: SanitizeMode = 'careful'): string {
  const normalized = stripLoneSurrogates(text.replace(/\r\n?/gu, '\n')).normalize('NFC');
  const points = toPoints(normalized);
  const neighbors = needsJoinerTables(normalized) ? buildNeighborTables(points) : undefined;
  const hasRtl = points.some((p) => isRtlLetter(p));

  let output = '';
  for (let i = 0; i < points.length; i++) {
    const point = points[i]!;
    const space = mapSpace(point);
    if (space !== null) {
      output += space;
      continue;
    }

    if (isC0OrC1(point) || isPrivateUse(point)) continue;

    const previous = neighbors?.prevImmediate[i] ?? (i > 0 ? points[i - 1] : undefined);

    if (point === ZWJ || point === ZWNJ) {
      if (neighbors && keepJoiner(point, i, neighbors, mode)) output += fromPoint(point);
      continue;
    }

    if (BIDI.has(point)) {
      if (mode === 'careful' && hasRtl) output += fromPoint(point);
      continue;
    }

    if (isKhmerInherentVowel(point)) {
      if (previous !== undefined && isKhmer(previous)) output += fromPoint(point);
      continue;
    }

    if (isVariationSelector(point)) {
      if (keepVariationSelector(point, previous, mode)) output += fromPoint(point);
      continue;
    }

    if (isTagCharacter(point)) {
      if (inEmojiTagSequence(points, i)) output += fromPoint(point);
      continue;
    }

    if (ALWAYS_DROP.has(point) || isDefaultIgnorable(point)) continue;

    output += fromPoint(point);
  }

  return output;
}

/**
 * Removes runaway invisible character runs and unwanted control characters from model output.
 */
export function sanitizeModelOutput(text: string): string {
  const normalized = stripLoneSurrogates(text.replace(/\r\n?/gu, '\n')).normalize('NFC');
  const points = toPoints(normalized);
  const neighbors = needsJoinerTables(normalized) ? buildNeighborTables(points) : undefined;
  const hasRtl = points.some((p) => isRtlLetter(p));

  const keep = points.map((point, i) => {
    if (point === 0x09 || point === 0x0a) return true;
    if (isC0OrC1(point) || isPrivateUse(point) || ALWAYS_DROP.has(point)) return false;
    const previous = neighbors?.prevImmediate[i] ?? (i > 0 ? points[i - 1] : undefined);
    if (isKhmerInherentVowel(point)) return previous !== undefined && isKhmer(previous);
    if (point === ZWJ || point === ZWNJ) {
      return neighbors !== undefined && keepJoiner(point, i, neighbors, 'careful');
    }
    if (BIDI.has(point)) return hasRtl;
    if (isVariationSelector(point)) return keepVariationSelector(point, previous, 'careful');
    if (isTagCharacter(point)) return inEmojiTagSequence(points, i);
    if (isDefaultIgnorable(point)) return false;
    if (point === 0x1f3f4) {
      const next = points[i + 1];
      if (next !== undefined && isTagCharacter(next)) {
        return inEmojiTagSequence(points, i + 1);
      }
    }
    return true;
  });

  let cursor = 0;
  while (cursor < points.length) {
    if (!isInvisibleRunChar(points[cursor]!)) {
      cursor++;
      continue;
    }
    const start = cursor;
    let protectedRun = false;
    while (cursor < points.length && isInvisibleRunChar(points[cursor]!)) {
      if (keep[cursor]) protectedRun = true;
      cursor++;
    }
    if (!protectedRun && cursor - start > MAX_INVISIBLE_RUN) {
      for (let drop = start; drop < cursor; drop++) keep[drop] = false;
    }
  }

  const kept: number[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) kept.push(points[i]!);
  }
  while (kept.length > 0) {
    const last = kept[kept.length - 1]!;
    if (last !== ZWJ && last !== ZWNJ) break;
    const previous = kept[kept.length - 2];
    if (last === ZWJ && previous !== undefined && isJoiningMark(previous)) break;
    kept.pop();
  }
  return kept.map(fromPoint).join('');
}

/** Returns true if the text contains at least one visible translatable character. */
export function hasTranslatableText(text: string): boolean {
  const stripped = stripLoneSurrogates(text);
  for (const ch of stripped) {
    const point = ch.codePointAt(0);
    if (point === undefined) continue;
    if (point === 0x09 || point === 0x0a || point === 0x0d) continue;
    if (isC0OrC1(point) || isPrivateUse(point) || ALWAYS_DROP.has(point)) continue;
    if (point === ZWJ || point === ZWNJ || BIDI.has(point)) continue;
    if (isVariationSelector(point) || isTagCharacter(point)) continue;
    if (isDefaultIgnorable(point)) continue;
    if (mapSpace(point) !== null) continue;
    if (VISIBLE_CONTENT.test(ch)) return true;
  }
  return false;
}

function visibleContent(text: string): string {
  let output = '';
  for (const ch of sanitizeTranslationInput(text)) {
    if (VISIBLE_CONTENT.test(ch)) output += ch;
  }
  return output;
}

function validTagChars(output: string): number {
  let count = 0;
  for (const ch of sanitizeModelOutput(output)) {
    const point = ch.codePointAt(0);
    if (point !== undefined && isTagCharacter(point)) count++;
  }
  return count;
}

/**
 * Returns true if the model output is stuck in an invisible-character runaway loop.
 */
export function isInvisibleRunawayOutput(
  source: string,
  output: string,
  hitMaxTokens = false,
): boolean {
  if (!hasTranslatableText(source)) return false;
  const visible = visibleContent(output);
  const compact = [...output.replace(/\s+/gu, '')];
  const visibleCount = [...visible].length;
  if (visibleCount === 0) return compact.length > 0;

  const hidden = Math.max(0, compact.length - visibleCount);
  const significant = Math.max(0, hidden - validTagChars(output));
  if (significant >= Math.max(16, visibleCount * 8)) return true;
  return hitMaxTokens && significant >= 16 && significant > visibleCount * 4;
}

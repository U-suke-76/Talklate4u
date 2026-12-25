const NOISE_PATTERNS = [
  // System / Hallucination tags
  /^\[.*\]$/, // [BLANK_AUDIO], [MUSIC], etc.
  /^\(.*\)$/, // (音楽), (視聴中), etc.
  /^（.*）$/, // Full-width parenthesis

  // Symbols only
  /^[\s.?!,;:。、．！？・]+$/, // ... or ? or ! only
  /^[\p{P}\s]+$/u, // Unicode punctuation only

  // Laughs / Short noise
  /^[wWｗＷ]+$/,
  /^[a-zA-Z]$/,

  // Sound effects
  /^\*.*\*$/,
];

export function isNoiseOrHallucination(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;

  return NOISE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

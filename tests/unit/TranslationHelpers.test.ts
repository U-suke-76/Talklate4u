import { describe, it, expect } from 'vitest';
import { ConversationHistory } from '../../src/services/translation/ConversationHistory';
import { isNoiseOrHallucination } from '../../src/services/translation/NoiseFilter';
import {
  getModelSize,
  filterAndSortGroqModels,
} from '../../src/services/translation/GroqModelCatalog';

describe('ConversationHistory', () => {
  it('keeps at most maxTurns recent items and drops expired turns by TTL', () => {
    const history = new ConversationHistory(3, 1000);
    history.push('u1', 't1', 0);
    history.push('u2', 't2', 200);
    history.push('u3', 't3', 400);
    history.push('u4', 't4', 600);

    expect(history.getActive(700).map((t) => t.original)).toEqual(['u2', 'u3', 'u4']);
    expect(history.getActive(1500).map((t) => t.original)).toEqual(['u4']);

    history.clear();
    expect(history.getActive(1500)).toEqual([]);
  });
});

describe('isNoiseOrHallucination', () => {
  it('filters blank, bracketed, punctuation-only, laugh, and single-letter utterances', () => {
    expect(isNoiseOrHallucination('')).toBe(true);
    expect(isNoiseOrHallucination('[BLANK_AUDIO]')).toBe(true);
    expect(isNoiseOrHallucination('(音楽)')).toBe(true);
    expect(isNoiseOrHallucination('（視聴中）')).toBe(true);
    expect(isNoiseOrHallucination('...?!')).toBe(true);
    expect(isNoiseOrHallucination('www')).toBe(true);
    expect(isNoiseOrHallucination('a')).toBe(true);
    expect(isNoiseOrHallucination('*sigh*')).toBe(true);
  });

  it('keeps meaningful utterances', () => {
    expect(isNoiseOrHallucination('こんにちは')).toBe(false);
    expect(isNoiseOrHallucination('Nice shot!')).toBe(false);
  });
});

describe('GroqModelCatalog', () => {
  it('parses standard and MoE parameter sizes', () => {
    expect(getModelSize('mixtral-8x7b-32768')).toBe(56);
    expect(getModelSize('llama-3.3-70b-versatile')).toBe(70);
    expect(getModelSize('qwen/qwen3-32b')).toBe(32);
    expect(getModelSize('unknown-model')).toBe(0);
  });

  it('filters unsupported/safety models and sorts by size descending with name tie-breaker', () => {
    const models = [
      'whisper-large-v3',
      'llama-3.1-8b-instant',
      'meta-llama/llama-prompt-guard-2-86m',
      'openai/gpt-oss-safeguard-20b',
      'openai/gpt-oss-120b',
      'llama-3.3-70b-versatile',
      'qwen/qwen3-32b',
      'gemma2-9b-it',
    ];

    expect(filterAndSortGroqModels(models)).toEqual([
      'openai/gpt-oss-120b',
      'llama-3.3-70b-versatile',
      'qwen/qwen3-32b',
      'gemma2-9b-it',
      'llama-3.1-8b-instant',
    ]);
  });
});

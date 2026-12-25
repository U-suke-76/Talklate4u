import { describe, it, expect, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp',
  },
}));

import {
  buildWhisperPromptText,
  resolveOpenAiWhisperEndpoints,
} from '../../src/server/WhisperManager';
import type { GlossaryEntry } from '../../src/types/config';

describe('resolveOpenAiWhisperEndpoints', () => {
  it('returns default OpenAI endpoints when baseUrl is empty', () => {
    expect(resolveOpenAiWhisperEndpoints()).toEqual({
      modelsUrl: 'https://api.openai.com/v1/models',
      transcriptionsUrl: 'https://api.openai.com/v1/audio/transcriptions',
    });
  });

  it('normalizes host URL, /v1 URL, and full /audio/transcriptions URL', () => {
    expect(resolveOpenAiWhisperEndpoints('http://localhost:8000/')).toEqual({
      modelsUrl: 'http://localhost:8000/v1/models',
      transcriptionsUrl: 'http://localhost:8000/v1/audio/transcriptions',
    });
    expect(resolveOpenAiWhisperEndpoints('http://localhost:8000/v1')).toEqual({
      modelsUrl: 'http://localhost:8000/v1/models',
      transcriptionsUrl: 'http://localhost:8000/v1/audio/transcriptions',
    });
    expect(resolveOpenAiWhisperEndpoints('http://localhost:8000/v1/audio/transcriptions')).toEqual({
      modelsUrl: 'http://localhost:8000/v1/models',
      transcriptionsUrl: 'http://localhost:8000/v1/audio/transcriptions',
    });
  });
});

describe('buildWhisperPromptText', () => {
  const sampleGlossary: GlossaryEntry[] = [
    {
      id: '1',
      sourceText: 'ウルト',
      sourceLang: 'ja',
      targetText: 'Ultimate',
      targetLang: 'en',
      bidirectional: true,
    },
    {
      id: '2',
      sourceText: 'Apex Legends',
      sourceLang: 'en',
      targetText: 'エーペックス',
      targetLang: 'ja',
      bidirectional: true,
    },
    {
      id: '3',
      sourceText: 'ウルト',
      sourceLang: 'ja',
      targetText: 'Ult',
      targetLang: 'en',
      bidirectional: false,
    },
  ];

  it('skips glossary injection when language is auto', () => {
    expect(
      buildWhisperPromptText({
        systemPrompt: 'Gaming stream',
        language: 'auto',
        glossary: sampleGlossary,
      }),
    ).toBe('Gaming stream');
  });

  it('injects matching directional/bidirectional glossary terms and deduplicates them', () => {
    expect(
      buildWhisperPromptText({
        language: 'ja',
        glossary: sampleGlossary,
      }),
    ).toBe('ウルト、エーペックス');

    expect(
      buildWhisperPromptText({
        language: 'en',
        glossary: sampleGlossary,
      }),
    ).toBe('Ultimate, Apex Legends');
  });

  it('clips CJK glossary prompts safely within 100 chars', () => {
    const longGlossary: GlossaryEntry[] = Array.from({ length: 30 }, (_, i) => ({
      id: String(i),
      sourceText: `専門用語テスト${i}`,
      sourceLang: 'ja',
      targetText: `Term${i}`,
      targetLang: 'en',
    }));

    const result = buildWhisperPromptText({
      language: 'ja',
      glossary: longGlossary,
    });
    expect(result.length).toBeGreaterThan(0);
    expect(result.length).toBeLessThanOrEqual(100);
  });

  it('clips non-CJK glossary prompts safely within 400 chars', () => {
    const longGlossary: GlossaryEntry[] = Array.from({ length: 40 }, (_, i) => ({
      id: String(i),
      sourceText: `SpecialGamingTermNumber${i}`,
      sourceLang: 'en',
      targetText: `用語${i}`,
      targetLang: 'ja',
    }));

    const result = buildWhisperPromptText({
      language: 'en',
      glossary: longGlossary,
    });
    expect(result.length).toBeGreaterThan(0);
    expect(result.length).toBeLessThanOrEqual(400);
  });
});

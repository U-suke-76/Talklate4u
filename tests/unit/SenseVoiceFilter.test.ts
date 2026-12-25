import { describe, it, expect, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp',
  },
}));

import {
  normalizeSenseVoiceText,
  filterSenseVoiceOutput,
} from '../../src/server/SenseVoiceManager';

describe('SenseVoice text normalization & filtering', () => {
  it('removes intra-sentence spaces between CJK characters and between CJK and ASCII', () => {
    expect(normalizeSenseVoiceText('こん にち は 世界')).toBe('こんにちは世界');
    expect(normalizeSenseVoiceText('今日は FPS を プレイします !')).toBe(
      '今日はFPSをプレイします!',
    );
    expect(normalizeSenseVoiceText('Hello world from Apex')).toBe('Hello world from Apex');
  });

  it('ignores explicit non-speech and noise events', () => {
    expect(
      filterSenseVoiceOutput({
        text: 'hello',
        lang: 'nospeech',
        emotion: 'NEUTRAL',
        event: 'Speech',
        configuredLang: 'auto',
      }),
    ).toEqual({ ignored: true, reason: 'non_speech' });

    expect(
      filterSenseVoiceOutput({
        text: 'cough',
        lang: 'ja',
        emotion: 'NEUTRAL',
        event: 'Cough',
        configuredLang: 'ja',
      }),
    ).toEqual({ ignored: true, reason: 'non_speech' });

    expect(
      filterSenseVoiceOutput({
        text: 'music',
        lang: 'en',
        emotion: 'NEUTRAL',
        event: 'BGM',
        configuredLang: 'auto',
      }),
    ).toEqual({ ignored: true, reason: 'non_speech' });
  });

  it('ignores empty strings and short filler/punctuation noise', () => {
    expect(
      filterSenseVoiceOutput({
        text: '',
        lang: 'ja',
        emotion: 'NEUTRAL',
        event: 'Speech',
        configuredLang: 'ja',
      }),
    ).toEqual({ ignored: true, reason: 'short_noise' });

    expect(
      filterSenseVoiceOutput({
        text: 'あー',
        lang: 'ja',
        emotion: 'NEUTRAL',
        event: 'Speech',
        configuredLang: 'ja',
      }),
    ).toEqual({ ignored: true, reason: 'short_noise' });

    expect(
      filterSenseVoiceOutput({
        text: '...',
        lang: 'en',
        emotion: 'NEUTRAL',
        event: 'Speech',
        configuredLang: 'en',
      }),
    ).toEqual({ ignored: true, reason: 'short_noise' });
  });

  it('ignores Chinese/Cantonese noise hallucinations in auto mode when no Kana/Hangul exists', () => {
    expect(
      filterSenseVoiceOutput({
        text: '你好',
        lang: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        configuredLang: 'auto',
      }),
    ).toEqual({ ignored: true, reason: 'cjk_noise' });

    expect(
      filterSenseVoiceOutput({
        text: '你好',
        lang: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        configuredLang: 'zh',
      }),
    ).toEqual({ ignored: false });
  });

  it('keeps valid utterances', () => {
    expect(
      filterSenseVoiceOutput({
        text: 'お疲れ様でした',
        lang: 'ja',
        emotion: 'HAPPY',
        event: 'Speech',
        configuredLang: 'auto',
      }),
    ).toEqual({ ignored: false });
  });
});

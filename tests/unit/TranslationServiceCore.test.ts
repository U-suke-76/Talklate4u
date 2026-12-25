import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TranslationService } from '../../src/services/TranslationService';
import { ConfigManager } from '../../src/managers/ConfigManager';
import type { OverlayServer } from '../../src/server/OverlayServer';
import type { AppConfig } from '../../src/types/config';

const mockCreate = vi.fn();

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd(),
  },
}));

vi.mock('openai', () => ({
  default: class MockOpenAI {
    chat = {
      completions: {
        create: mockCreate,
      },
    };
  },
}));

function makeConfig(overrides?: {
  provider?: 'groq' | 'openai' | 'plamo-local';
  model?: string;
  streamingDisplay?: boolean;
}): AppConfig {
  return {
    whisper: {
      model: 'ggml-base.bin',
      serverPort: 8081,
      language: 'ko',
      provider: 'local',
      fallbackToSenseVoice: false,
    },
    llm: {
      provider: overrides?.provider ?? 'groq',
      apiKey: 'gsk_test',
      model: overrides?.model ?? 'qwen/qwen3-32b',
      groqModels: ['qwen/qwen3-32b'],
      fallbackToPlamoLocal: false,
    },
    translation: {
      targetLang: 'ja',
      streamingDisplay: overrides?.streamingDisplay ?? false,
    },
    vad: {
      silenceDurationMs: 500,
      positiveSpeechThreshold: 0.5,
      negativeSpeechThreshold: 0.35,
      minSpeechMs: 250,
    },
    overlay: {
      port: 9000,
      styles: {
        align: 'left',
        fontSize: 16,
        originalColor: '#ffffff',
        originalStrokeColor: '#000000',
        translatedColor: '#38bdf8',
        translatedStrokeColor: '#0c4a6e',
        backgroundColor: 'transparent',
        displayFormat: '%1(%2)',
        maxLines: 0,
        fadeTimeout: 0,
        useCustomCSS: false,
        customCSS: '',
      },
    },
    app: { defaultMicName: '' },
    glossary: [],
    glossaryPacks: [],
  };
}

describe('TranslationService core flows', () => {
  const broadcast = vi.fn();
  const onLog = vi.fn();
  const onPartial = vi.fn();
  const mockOverlay = { broadcast } as unknown as OverlayServer;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('broadcasts 2-stage pending -> final subtitles and ignores noise without broadcasting', async () => {
    vi.spyOn(ConfigManager, 'getInstance').mockReturnValue({
      getConfig: () => makeConfig({ model: 'llama-3.3-70b-versatile' }),
      save: vi.fn(),
    } as unknown as ConfigManager);

    const service = new TranslationService(mockOverlay, onLog);

    expect(await service.translate('[BLANK_AUDIO]', 'en')).toEqual({ text: null });
    expect(broadcast).not.toHaveBeenCalled();

    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: 'こんにちは' } }],
    });

    const res = await service.translate('안녕하세요', 'ko', 7);
    expect(res).toEqual({ text: 'こんにちは' });
    expect(broadcast).toHaveBeenNthCalledWith(
      1,
      'translation',
      expect.objectContaining({ original: '안녕하세요', translation: '...', pending: true }),
    );
    expect(broadcast).toHaveBeenNthCalledWith(
      2,
      'translation',
      expect.objectContaining({
        original: '안녕하세요',
        translation: 'こんにちは',
        pending: false,
      }),
    );
  });

  it('streams partial translations with <think> stripping and 50ms throttling', async () => {
    vi.spyOn(ConfigManager, 'getInstance').mockReturnValue({
      getConfig: () => makeConfig({ model: 'qwen/qwen3-32b', streamingDisplay: true }),
      save: vi.fn(),
    } as unknown as ConfigManager);

    async function* fakeStream() {
      yield { choices: [{ delta: { content: '<think>reasoning</think>' } }] };
      vi.advanceTimersByTime(60);
      yield { choices: [{ delta: { content: 'こん' } }] };
      vi.advanceTimersByTime(10); // Throttled
      yield { choices: [{ delta: { content: 'にち' } }] };
      vi.advanceTimersByTime(60);
      yield { choices: [{ delta: { content: 'は' } }] };
    }
    mockCreate.mockResolvedValueOnce(fakeStream());

    const service = new TranslationService(mockOverlay, onLog);
    service.setOnPartialTranslation(onPartial);

    const res = await service.translate('안녕하세요', 'ko', 42);
    expect(res).toEqual({ text: 'こんにちは' });
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ stream: true }));
    expect(onPartial).toHaveBeenCalledWith({ logId: 42, text: 'こん' });
    expect(onPartial).toHaveBeenCalledWith({ logId: 42, text: 'こんにちは' });
    expect(onPartial).toHaveBeenCalledTimes(2);
  });

  it('retries with incremented temperature when tag removal yields empty text', async () => {
    vi.spyOn(ConfigManager, 'getInstance').mockReturnValue({
      getConfig: () => makeConfig({ model: 'qwen/qwen3-32b' }),
      save: vi.fn(),
    } as unknown as ConfigManager);

    mockCreate
      .mockResolvedValueOnce({ choices: [{ message: { content: '<think>only thought</think>' } }] })
      .mockResolvedValueOnce({ choices: [{ message: { content: 'こんにちは' } }] });

    const service = new TranslationService(mockOverlay, onLog);
    const res = await service.translate('안녕하세요', 'ko');

    expect(res).toEqual({ text: 'こんにちは' });
    expect(mockCreate).toHaveBeenCalledTimes(2);
    expect(mockCreate.mock.calls[0][0].temperature).toBe(0.2);
    expect(mockCreate.mock.calls[1][0].temperature).toBe(0.3);
  });

  it('broadcasts translation_remove and returns error after 3 empty filtered responses', async () => {
    vi.spyOn(ConfigManager, 'getInstance').mockReturnValue({
      getConfig: () => makeConfig({ model: 'qwen/qwen3-32b' }),
      save: vi.fn(),
    } as unknown as ConfigManager);

    mockCreate.mockResolvedValue({
      choices: [{ message: { content: '<think>still empty</think>' } }],
    });

    const service = new TranslationService(mockOverlay, onLog);
    const res = await service.translate('안녕하세요', 'ko');

    expect(res.text).toBeNull();
    expect(res.error).toContain('Could not obtain a valid result');
    expect(mockCreate).toHaveBeenCalledTimes(3);
    expect(broadcast).toHaveBeenLastCalledWith('translation_remove', expect.any(Object));
  });

  it('exits immediately without retry when local PLaMo discards disproportionate 1-2 char output', async () => {
    vi.spyOn(ConfigManager, 'getInstance').mockReturnValue({
      getConfig: () => makeConfig({ provider: 'plamo-local', model: 'plamo-3-translate-0.8b' }),
      save: vi.fn(),
    } as unknown as ConfigManager);

    const mockLocal = vi
      .fn()
      .mockResolvedValueOnce('これは異常に長すぎるハルシネーション出力です。');

    const service = new TranslationService(mockOverlay, onLog);
    service.setLocalTranslator(mockLocal);

    const res = await service.translate('あ', 'ja');
    expect(res).toEqual({ text: '' });
    expect(mockLocal).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenLastCalledWith('translation_remove', expect.any(Object));
  });
});

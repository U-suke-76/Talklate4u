import OpenAI, { ClientOptions } from 'openai';

import * as path from 'path';
import * as fs from 'fs';

import { ConfigManager } from '../managers/ConfigManager';
import { OverlayServer } from '../server/OverlayServer';
import Handlebars from 'handlebars';

import { PathUtils } from '../utils/PathUtils';
import {
  extractRetryAfterMs,
  ModelCooldownTracker,
  RateLimitFallbackController,
} from '../utils/RateLimitFallback';
import { PromptFactory } from './PromptFactory';
import { resolveModelAdapter } from './adapters/ModelAdapter';
import { GlossaryResolver } from './glossary/GlossaryResolver';
import { ConversationHistory } from './translation/ConversationHistory';
import { isNoiseOrHallucination } from './translation/NoiseFilter';
import { fetchGroqModels } from './translation/GroqModelCatalog';
import { sanitizeTranslationInput } from '../utils/unicodeSanitize';
import { completionTokenBudget } from '../utils/tokenBudget';

export class TranslationService {
  private openaiClient: OpenAI | null = null;
  private overlayServer: OverlayServer;
  private promptTemplate: HandlebarsTemplateDelegate | null = null;
  private currentModelIndex = 0;
  private subtitleIdCounter = 1;
  private readonly history = new ConversationHistory(6, 2 * 60 * 1000);
  private readonly glossaryResolver = new GlossaryResolver();
  private readonly groqFallback = new RateLimitFallbackController();
  private readonly modelCooldowns = new ModelCooldownTracker();
  private readonly STREAM_THROTTLE_MS = 50;
  private readonly FALLBACK_PLAMO_MODEL = 'plamo-3-translate-0.8b';

  private onLog: (msg: string) => void;
  private onPartialTranslation: ((payload: { logId: number; text: string }) => void) | null = null;
  private localTranslator:
    | ((params: {
        model: string;
        messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
        stop?: string[];
        chat_template_kwargs?: Record<string, unknown>;
        fallbackPrompt?: string;
        temperature?: number;
        maxTokens?: number;
        inputText?: string;
        onChunk?: (delta: string) => void;
      }) => Promise<string>)
    | null = null;

  constructor(overlayServer: OverlayServer, onLog: (msg: string) => void) {
    this.overlayServer = overlayServer;
    this.onLog = onLog;

    // Pre-compile template if possible or load on demand
    this.loadSystemPromptTemplate();
  }

  public setLocalTranslator(
    fn: (params: {
      model: string;
      messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
      stop?: string[];
      chat_template_kwargs?: Record<string, unknown>;
      fallbackPrompt?: string;
      temperature?: number;
      maxTokens?: number;
      inputText?: string;
      onChunk?: (delta: string) => void;
    }) => Promise<string>,
  ) {
    this.localTranslator = fn;
  }

  public setOnPartialTranslation(fn: (payload: { logId: number; text: string }) => void) {
    this.onPartialTranslation = fn;
  }

  private createStreamChunkHandler(
    subtitleId: string,
    originalText: string,
    cleanPartial: (raw: string) => string,
    logId?: number,
  ): (delta: string) => void {
    let accumulated = '';
    let lastBroadcastAt = 0;
    let lastBroadcastText = '';
    return (delta: string) => {
      if (!delta) return;
      accumulated += delta;
      const now = Date.now();
      if (now - lastBroadcastAt >= this.STREAM_THROTTLE_MS) {
        const partial = cleanPartial(accumulated);
        if (partial && partial !== lastBroadcastText) {
          this.overlayServer.broadcast('translation', {
            id: subtitleId,
            original: originalText,
            translation: partial,
            pending: true,
          });
          if (logId !== undefined) {
            this.onPartialTranslation?.({ logId, text: partial });
          }
          lastBroadcastText = partial;
          lastBroadcastAt = now;
        }
      }
    };
  }

  private getLLMClient(): OpenAI | null {
    const config = ConfigManager.getInstance().getConfig();
    const { provider, apiKey, baseUrl } = config.llm;

    if (!this.openaiClient) {
      const clientConfig: ClientOptions = {
        apiKey: apiKey || 'dummy',
        dangerouslyAllowBrowser: false,
      };

      if (provider === 'groq') {
        clientConfig.baseURL = 'https://api.groq.com/openai/v1';
        clientConfig.maxRetries = 0;
      } else if (provider === 'openai') {
        if (baseUrl && baseUrl.trim().length > 0) {
          let normalized = baseUrl.trim().replace(/\/+$/, '');
          if (normalized.endsWith('/chat/completions')) {
            normalized = normalized.slice(0, -'/chat/completions'.length);
          }
          if (!normalized.endsWith('/v1') && !normalized.includes('/v1/')) {
            normalized = `${normalized}/v1`;
          }
          clientConfig.baseURL = normalized;
        }
      }

      this.openaiClient = new OpenAI(clientConfig);
      console.log(
        `[TranslationService] LLM Client initialized (Provider: ${provider}, BaseURL: ${clientConfig.baseURL || 'Default OpenAI'})`,
      );
    }
    return this.openaiClient;
  }

  public resetClient() {
    this.openaiClient = null;
    this.history.clear();
    this.currentModelIndex = 0;
    this.groqFallback.reset();
    this.modelCooldowns.reset();
  }

  private loadSystemPromptTemplate() {
    const PROMPT_PATH = path.join(PathUtils.getResourcesPath(), 'system_prompt.txt');
    if (fs.existsSync(PROMPT_PATH)) {
      try {
        const source = fs.readFileSync(PROMPT_PATH, 'utf-8');
        this.promptTemplate = Handlebars.compile(source);
      } catch (e) {
        console.error('[TranslationService] Failed to read system_prompt.txt:', e);
      }
    }
  }

  private getSystemPrompt(detectedLanguage?: string, text?: string): string {
    if (!this.promptTemplate) {
      this.loadSystemPromptTemplate();
      if (!this.promptTemplate) return 'You are a professional translator.'; // Fallback
    }

    const config = ConfigManager.getInstance().getConfig();
    const configuredTarget = config.translation?.targetLang || 'auto';

    const { instruction, targetLang, targetLangCode } = PromptFactory.getPrompt(
      configuredTarget,
      detectedLanguage,
    );
    const sourceLang = detectedLanguage || 'Unknown';
    const glossaryBlock = this.glossaryResolver.formatGlossaryBlock(
      config.glossary,
      config.glossaryPacks,
      sourceLang,
      targetLangCode,
      text,
    );

    return this.promptTemplate({
      INSTRUCTION: instruction,
      SOURCE_LANG: sourceLang,
      TARGET_LANG: targetLang,
      GLOSSARY: glossaryBlock,
    });
  }

  private getPlamoGlossary(
    text: string,
    detectedLanguage?: string,
  ): Array<{ source: string; target: string }> {
    const config = ConfigManager.getInstance().getConfig();
    const configuredTarget = config.translation?.targetLang || 'auto';
    const { targetLangCode } = PromptFactory.getPrompt(configuredTarget, detectedLanguage);
    const sourceLang = detectedLanguage || 'Unknown';

    return this.glossaryResolver.resolveCombined(
      config.glossary,
      config.glossaryPacks,
      sourceLang,
      targetLangCode,
      text,
      true,
    );
  }

  private async translateWithLocalPlamo(
    text: string,
    detectedLanguage: string | undefined,
    subtitleId: string,
    modelId: string,
    isFallback = false,
    logId?: number,
  ): Promise<{ text?: string | null; error?: string }> {
    if (!this.localTranslator) {
      this.overlayServer.broadcast('translation_remove', { id: subtitleId });
      return { text: null, error: 'PLaMo Local Translator not initialized' };
    }

    try {
      const config = ConfigManager.getInstance().getConfig();
      const start = Date.now();
      const configuredTarget = config.translation?.targetLang || 'auto';
      const { targetLang } = PromptFactory.getPrompt(configuredTarget, detectedLanguage);
      const systemPrompt = this.getSystemPrompt(detectedLanguage, text);
      const recentHistory = this.history.getActive();
      const matchedGlossary = this.getPlamoGlossary(text, detectedLanguage);
      const adapter = resolveModelAdapter(modelId, 'plamo-local');
      const adapterRequest = adapter.buildRequest({
        text,
        sourceLang: detectedLanguage,
        targetLangName: targetLang,
        systemPrompt,
        history: recentHistory,
        glossary: matchedGlossary,
        formStyle: config.translation?.formStyle,
      });
      const maxTokens = completionTokenBudget(text);

      console.log(
        `[TranslationService] Provider="${isFallback ? 'plamo-local(fallback)' : 'plamo-local'}" Adapter="${adapter.family}" Model="${modelId}" (lang="${detectedLanguage}" -> "${targetLang}", ctx:${recentHistory.length}, gls:${matchedGlossary.length}, maxTokens:${maxTokens})`,
      );

      const maxGenRetries = 3;
      let cleanText = '';
      let duration = 0;

      for (let genAttempt = 1; genAttempt <= maxGenRetries; genAttempt++) {
        const currentTemperature = Number(((genAttempt - 1) * 0.1).toFixed(1));
        const onChunk = config.translation?.streamingDisplay
          ? this.createStreamChunkHandler(
              subtitleId,
              text,
              (raw) => adapter.cleanPartialOutput(raw),
              logId,
            )
          : undefined;
        const result = await this.localTranslator({
          model: modelId,
          messages: adapterRequest.messages,
          stop: adapterRequest.stop,
          chat_template_kwargs: adapterRequest.chat_template_kwargs,
          fallbackPrompt: adapterRequest.fallbackPrompt,
          temperature: currentTemperature,
          maxTokens,
          inputText: text,
          onChunk,
        });
        duration = Date.now() - start;

        console.debug(`[TranslationService] LLM response (raw):`, result);

        cleanText = adapter.cleanOutput(result, text);

        const strippedInput = text.replace(/[\s.?!,;:。、．！？・ー～〜…]+/gu, '');
        if (!cleanText && adapter.family === 'plamo' && strippedInput.length <= 2) {
          break;
        }

        if (cleanText) {
          break;
        } else {
          console.warn(
            `[TranslationService] Attempt ${genAttempt} failed: Text became empty after filtering. Retrying...`,
          );
          if (genAttempt === maxGenRetries) {
            throw new Error('Could not obtain a valid result after tag removal.');
          }
        }
      }

      console.log(
        `[TRANS][${isFallback ? 'plamo-local(fallback)' : 'plamo-local'}/${adapter.family}] [${duration}ms] ${text} -> ${cleanText}`,
      );

      if (cleanText) {
        this.history.push(text, cleanText);
        this.overlayServer.broadcast('translation', {
          id: subtitleId,
          original: text,
          translation: cleanText,
          pending: false,
        });
      } else {
        this.overlayServer.broadcast('translation_remove', { id: subtitleId });
      }

      return { text: cleanText };
    } catch (err: unknown) {
      console.error(`[LLM Error] (Model: ${modelId})`, err);
      const errorObj = err as { message?: string };
      this.overlayServer.broadcast('translation_remove', { id: subtitleId });
      return { text: null, error: errorObj.message || String(err) };
    }
  }

  public async translate(
    text: string,
    detectedLanguage?: string,
    logId?: number,
  ): Promise<{ text?: string | null; error?: string }> {
    const sanitizedText = sanitizeTranslationInput(text, 'careful');
    if (!sanitizedText.trim()) return { text: '' };
    text = sanitizedText;

    if (isNoiseOrHallucination(text)) {
      console.log(`[TranslationService] Filtered/Hallucination ignored: "${text}"`);
      return { text: null };
    }

    // Stage 1 Overlay Broadcast: Immediately show recognized original text with pending indicator
    const subtitleId = `sub-${Date.now()}-${this.subtitleIdCounter++}`;
    this.overlayServer.broadcast('translation', {
      id: subtitleId,
      original: text,
      translation: '...',
      pending: true,
    });

    const config = ConfigManager.getInstance().getConfig();
    const currentModel = config.llm?.model || 'auto';
    const isLocalPlamo = config.llm.provider === 'plamo-local';
    const isGroq = config.llm.provider === 'groq';
    const isAuto = currentModel === 'auto' && isGroq;
    const canFallbackToPlamo =
      isGroq && Boolean(config.llm.fallbackToPlamoLocal) && Boolean(this.localTranslator);

    if (isLocalPlamo) {
      const localModel =
        currentModel === 'plamo-3-translate-2b' ? 'plamo-3-translate-2b' : 'plamo-3-translate-0.8b';
      return this.translateWithLocalPlamo(
        text,
        detectedLanguage,
        subtitleId,
        localModel,
        false,
        logId,
      );
    }

    if (canFallbackToPlamo && this.groqFallback.isInCooldown()) {
      return this.translateWithLocalPlamo(
        text,
        detectedLanguage,
        subtitleId,
        this.FALLBACK_PLAMO_MODEL,
        true,
        logId,
      );
    }

    let availableModels: string[] = [];
    if (isAuto) {
      if (config.llm.groqModels && config.llm.groqModels.length > 0) {
        availableModels = config.llm.groqModels;
      } else if (config.llm.apiKey) {
        try {
          const fetched = await this.getGroqModels(config.llm.apiKey);
          if (fetched && fetched.length > 0) {
            availableModels = fetched;
            ConfigManager.getInstance().save({
              ...config,
              llm: { ...config.llm, groqModels: fetched },
            });
          }
        } catch (e) {
          console.warn('[TranslationService] Failed to auto-fetch Groq models:', e);
        }
      }
    }

    if (isAuto && availableModels.length === 0) {
      this.overlayServer.broadcast('translation_remove', { id: subtitleId });
      return {
        text: null,
        error:
          'No Groq models available. Please configure your API Key and fetch models in Settings.',
      };
    }

    // retry loop
    const maxRetries = isAuto ? availableModels.length : 1;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      // Determine model to use
      let modelToUse = currentModel;
      if (isAuto) {
        const picked = this.modelCooldowns.pickAvailableModel(
          availableModels,
          this.currentModelIndex,
        );
        if (!picked) {
          if (canFallbackToPlamo) {
            return this.translateWithLocalPlamo(
              text,
              detectedLanguage,
              subtitleId,
              this.FALLBACK_PLAMO_MODEL,
              true,
              logId,
            );
          }
          this.overlayServer.broadcast('translation_remove', { id: subtitleId });
          return { text: null, error: 'Rate Limit Exceeded. Please wait.' };
        }
        modelToUse = picked.model;
        this.currentModelIndex = picked.index;
      }

      try {
        const start = Date.now();

        const configuredTarget = config.translation?.targetLang || 'auto';
        const { targetLang } = PromptFactory.getPrompt(configuredTarget, detectedLanguage);
        const systemPrompt = this.getSystemPrompt(detectedLanguage, text);
        const recentHistory = this.history.getActive();
        const matchedGlossary = this.getPlamoGlossary(text, detectedLanguage);
        const adapter = resolveModelAdapter(modelToUse, config.llm.provider);
        const adapterRequest = adapter.buildRequest({
          text,
          sourceLang: detectedLanguage,
          targetLangName: targetLang,
          systemPrompt,
          history: recentHistory,
          glossary: matchedGlossary,
          formStyle: config.translation?.formStyle,
        });
        const maxTokens = adapter.family === 'plamo' ? completionTokenBudget(text) : undefined;

        console.log(
          `[TranslationService] Provider="${config.llm.provider}" Adapter="${adapter.family}" Model="${modelToUse}" (lang="${detectedLanguage}" -> "${targetLang}", ctx:${recentHistory.length}, gls:${matchedGlossary.length})`,
        );

        console.debug(`[TranslationService] LLM request messages:`, adapterRequest.messages);

        console.log(`[TranslationService] Sending request: "${text}" (Model: ${modelToUse})`);

        const maxGenRetries = 3;
        let cleanText = '';
        let duration = 0;

        for (let genAttempt = 1; genAttempt <= maxGenRetries; genAttempt++) {
          const currentTemperature = Number((0.2 + (genAttempt - 1) * 0.1).toFixed(1));
          let result = '';

          const client = this.getLLMClient();
          if (!client) {
            this.overlayServer.broadcast('translation_remove', { id: subtitleId });
            return { text: null, error: 'Client Init Failed' };
          }

          const baseRequestBody: Record<string, unknown> = {
            messages: adapterRequest.messages,
            model: modelToUse,
            temperature: currentTemperature,
            ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
            ...(adapterRequest.extraBody || {}),
          };

          if (adapterRequest.stop && adapterRequest.stop.length > 0) {
            baseRequestBody.stop = adapterRequest.stop;
          }
          if (adapterRequest.chat_template_kwargs) {
            baseRequestBody.chat_template_kwargs = adapterRequest.chat_template_kwargs;
          }

          const runCompletionsFallback = async (): Promise<string> => {
            if (!adapterRequest.fallbackPrompt) {
              throw new Error('No fallback prompt available for /v1/completions');
            }
            const compMaxTokens = maxTokens ?? completionTokenBudget(text);
            if (config.translation?.streamingDisplay) {
              const stream = await client.completions.create({
                model: modelToUse,
                prompt: adapterRequest.fallbackPrompt,
                temperature: 0,
                max_tokens: compMaxTokens,
                stop: adapterRequest.stop,
                stream: true,
              });
              const handleChunk = this.createStreamChunkHandler(
                subtitleId,
                text,
                (raw) => adapter.cleanPartialOutput(raw),
                logId,
              );
              let textAcc = '';
              for await (const chunk of stream) {
                const delta = chunk.choices[0]?.text;
                if (!delta) continue;
                textAcc += delta;
                handleChunk(delta);
              }
              return textAcc;
            }
            const completion = await client.completions.create({
              model: modelToUse,
              prompt: adapterRequest.fallbackPrompt,
              temperature: 0,
              max_tokens: compMaxTokens,
              stop: adapterRequest.stop,
              stream: false,
            });
            return completion.choices[0]?.text || '';
          };

          try {
            if (config.translation?.streamingDisplay) {
              const stream = await client.chat.completions.create({
                ...(baseRequestBody as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming),
                stream: true,
              });

              const handleChunk = this.createStreamChunkHandler(
                subtitleId,
                text,
                (raw) => adapter.cleanPartialOutput(raw),
                logId,
              );
              for await (const chunk of stream) {
                const delta = chunk.choices[0]?.delta?.content;
                if (!delta) continue;
                result += delta;
                handleChunk(delta);
              }
              duration = Date.now() - start;
            } else {
              const completion = await client.chat.completions.create(
                baseRequestBody as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
              );
              duration = Date.now() - start;

              const choiceMsg = completion.choices[0]?.message as
                | {
                    content?: string | null;
                    reasoning?: string | null;
                    reasoning_content?: string | null;
                  }
                | undefined;
              result = choiceMsg?.content || '';

              console.debug(
                `[TranslationService] LLM response (JSON):`,
                JSON.stringify(completion, null, 2),
              );
            }
          } catch (chatErr: unknown) {
            const status = (chatErr as { status?: number })?.status;
            const canFallbackCompletions =
              Boolean(adapterRequest.fallbackPrompt) &&
              (status === 400 || status === 404 || status === 405 || status === 501);
            if (!canFallbackCompletions) {
              throw chatErr;
            }
            console.warn(
              `[TranslationService] chat.completions failed (HTTP ${status}); falling back to /v1/completions with PFML3 prompt...`,
            );
            result = await runCompletionsFallback();
            duration = Date.now() - start;
          }

          console.debug(`[TranslationService] LLM response (raw):`, result);

          cleanText = adapter.cleanOutput(result, text);

          // If PlamoAdapter intentionally discarded disproportionate output on 1-2 char noise, exit cleanly without retrying
          const strippedInput = text.replace(/[\s.?!,;:。、．！？・ー～〜…]+/gu, '');
          if (!cleanText && adapter.family === 'plamo' && strippedInput.length <= 2) {
            break;
          }

          if (cleanText) {
            break; // 正常に内容が抽出できたのでループを抜ける
          } else {
            console.warn(
              `[TranslationService] Attempt ${genAttempt} failed: Text became empty after filtering. Retrying...`,
            );
            if (genAttempt === maxGenRetries) {
              throw new Error('Could not obtain a valid result after tag removal.');
            }
          }
        }

        console.log(
          `[TRANS][${config.llm.provider}/${adapter.family}] [${duration}ms] ${text} -> ${cleanText}`,
        );

        if (isAuto) {
          this.modelCooldowns.clear(modelToUse);
        }

        if (isGroq && this.groqFallback.hasActiveFailures()) {
          this.groqFallback.reset();
          const recoverMsg = '[Fallback] Groq recovered. Resuming Groq translation.';
          console.log(`[TranslationService] ${recoverMsg}`);
          this.onLog(recoverMsg);
        }

        // Stage 2 Overlay Broadcast & History Update
        if (cleanText) {
          this.history.push(text, cleanText);
          this.overlayServer.broadcast('translation', {
            id: subtitleId,
            original: text,
            translation: cleanText,
            pending: false,
          });
        } else {
          this.overlayServer.broadcast('translation_remove', { id: subtitleId });
        }

        return { text: cleanText };
      } catch (err: unknown) {
        console.error(`[LLM Error] (Model: ${modelToUse})`, err);

        const errorObj = err as { status?: number; message?: string };

        if (errorObj.status === 429) {
          const retryAfterMs = extractRetryAfterMs(err);

          if (isAuto) {
            const modelCooldownMs = this.modelCooldowns.markRateLimited(modelToUse, retryAfterMs);
            const next = this.modelCooldowns.pickAvailableModel(
              availableModels,
              (this.currentModelIndex + 1) % availableModels.length,
            );
            if (next && attempt < maxRetries - 1) {
              const cooldownSec = Math.round(modelCooldownMs / 1000);
              const msg = `[Auto-Switch] Rate Limit (429) on ${modelToUse} (cooldown ${cooldownSec}s). Switching to: ${next.model}`;
              console.warn(`[TranslationService] ${msg}`);
              this.onLog(msg);

              this.currentModelIndex = next.index;
              continue; // Retry loop
            }
          }
          if (canFallbackToPlamo) {
            const effectiveRetryAfterMs = isAuto
              ? this.modelCooldowns.getShortestRemainingMs(availableModels)
              : retryAfterMs;
            const record = this.groqFallback.recordRateLimit(Date.now(), effectiveRetryAfterMs);
            if (record.stickySession) {
              const reason =
                record.consecutiveCount >= record.maxRetries
                  ? `reached ${record.maxRetries} times`
                  : 'extended retry-after window';
              const msg = `[Fallback] Groq Rate Limit (429) ${reason}. Staying on PLaMo 3 Translate 0.8B (Local) for this session.`;
              console.warn(`[TranslationService] ${msg}`);
              this.onLog(msg);
            } else {
              const cooldownSec = Math.round(record.cooldownMs / 1000);
              const msg = `[Fallback] Groq Rate Limit (429). Continuing with PLaMo 3 Translate 0.8B (Local) for ${cooldownSec}s (attempt ${record.consecutiveCount}/${record.maxRetries}).`;
              console.warn(`[TranslationService] ${msg}`);
              this.onLog(msg);
            }
            return this.translateWithLocalPlamo(
              text,
              detectedLanguage,
              subtitleId,
              this.FALLBACK_PLAMO_MODEL,
              true,
              logId,
            );
          }
          this.overlayServer.broadcast('translation_remove', { id: subtitleId });
          return { text: null, error: 'Rate Limit Exceeded. Please wait.' };
        }
        this.overlayServer.broadcast('translation_remove', { id: subtitleId });
        return { text: null, error: errorObj.message || String(err) };
      }
    }
    this.overlayServer.broadcast('translation_remove', { id: subtitleId });
    return { text: null, error: 'Max retries exceeded' };
  }

  public async getGroqModels(apiKey: string): Promise<string[]> {
    return fetchGroqModels(apiKey);
  }
}

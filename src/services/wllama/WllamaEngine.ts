import { Wllama, AssetsPathConfig, WllamaConfig, WllamaChatMessage } from '@wllama/wllama';
import { DEGENERATE_SESSION_BLOCKS, isBrokenTranslation } from '../../utils/degenerateDetector';
import { createStallWatchdog, DEFAULT_STALL_TIMEOUT_MS } from '../../utils/downloadStall';

export interface WllamaEngineOptions {
  wasmUrl?: string;
  hfModelId?: string;
  hfFile?: string;
  modelUrl?: string;
  nCtx?: number;
  n_gpu_layers?: number;
  nThreads?: number;
  temperature?: number;
  maxTokens?: number;
  kv_unified?: boolean;
  useCache?: boolean;
  stallTimeoutMs?: number;
  onProgress?: (progress: { loaded: number; total: number; percent: number }) => void;
}

const PLAMO_PINNED_MODEL_URLS: Record<string, string> = {
  'plamo-3-translate-0.8b':
    'https://huggingface.co/pfnet/plamo-3-translate-0.8b-GGUF/resolve/dbeb0856cb0b004b484f190bb71dd65876297013/plamo-3-translate-0.8b-Q4_K_M.gguf',
  'plamo-3-translate-2b':
    'https://huggingface.co/pfnet/plamo-3-translate-2b-GGUF/resolve/232fbd7916519edecddfdae0beae7e76fe70453f/plamo-3-translate-2b-Q4_K_M.gguf',
};

export class WllamaEngine {
  private wllama: Wllama | null = null;
  private options: WllamaEngineOptions;
  private isLoaded = false;
  private isInitializing = false;
  private cpuFallbackPromise: Promise<boolean> | null = null;

  constructor(options: WllamaEngineOptions) {
    this.options = {
      nCtx: 4096,
      n_gpu_layers: 99,
      nThreads: 1,
      temperature: 0,
      maxTokens: 256,
      kv_unified: false,
      useCache: true,
      ...options,
    };
  }

  public async init(): Promise<void> {
    if (this.isLoaded || this.isInitializing) {
      return;
    }

    this.isInitializing = true;

    try {
      const defaultWasmUrl =
        typeof window !== 'undefined'
          ? new URL('./wllama.wasm', window.location.href).href
          : '/wllama.wasm';

      const pathConfig: AssetsPathConfig = {
        default: this.options.wasmUrl || defaultWasmUrl,
        'single-thread/wllama.wasm': this.options.wasmUrl || defaultWasmUrl,
        'multi-thread/wllama.wasm': this.options.wasmUrl || defaultWasmUrl,
      };

      const wllamaConfig: WllamaConfig = {
        suppressNativeLog: false,
        allowOffline: true,
        parallelDownloads: 3,
      };

      console.log('[WllamaEngine] Initializing Wllama WebGPU context with config:', pathConfig);
      this.wllama = new Wllama(pathConfig, wllamaConfig);

      const abortController = new AbortController();
      const stallWatchdog = createStallWatchdog(
        this.options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS,
        () => abortController.abort(),
      );

      const downloadParams = {
        n_ctx: this.options.nCtx ?? 4096,
        n_gpu_layers: this.options.n_gpu_layers ?? 99,
        n_threads: this.options.nThreads ?? 1,
        kv_unified: this.options.kv_unified ?? false,
        useCache: this.options.useCache ?? true,
        signal: abortController.signal,
        progressCallback: ({ loaded, total }: { loaded: number; total: number }) => {
          const percent = total > 0 ? Math.round((loaded / total) * 100) : 0;
          if (total > 0 && loaded >= total) {
            stallWatchdog.stop();
          } else {
            stallWatchdog.touch();
          }
          this.options.onProgress?.({ loaded, total, percent });
        },
      };

      console.log(
        `[WllamaEngine] Starting model loading (WebGPU layers: ${this.options.n_gpu_layers}, threads: ${this.options.nThreads ?? 1})...`,
      );

      const loadModel = async (useCache: boolean) => {
        const params = { ...downloadParams, useCache };
        if (this.options.modelUrl) {
          console.log(
            `[WllamaEngine] Loading from URL: ${this.options.modelUrl} (useCache=${useCache})`,
          );
          await Promise.race([
            this.wllama!.loadModelFromUrl(this.options.modelUrl, params),
            stallWatchdog.promise,
          ]);
        } else if (this.options.hfModelId) {
          console.log(
            `[WllamaEngine] Loading from HF: ${this.options.hfModelId} / ${this.options.hfFile} (useCache=${useCache})`,
          );
          await Promise.race([
            this.wllama!.loadModelFromHF(
              {
                repo: this.options.hfModelId,
                file: this.options.hfFile,
                quant: this.options.hfFile ? undefined : 'Q4_K_M',
              },
              params,
            ),
            stallWatchdog.promise,
          ]);
        } else {
          throw new Error('hfModelId/hfFile or modelUrl is required');
        }
      };

      try {
        try {
          await loadModel(this.options.useCache ?? true);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const isOpfsLockError =
            msg.includes('removeEntry') ||
            msg.includes('FileSystemDirectoryHandle') ||
            msg.includes('NoModificationAllowedError');
          if (isOpfsLockError && (this.options.useCache ?? true)) {
            console.warn(
              '[WllamaEngine] OPFS cache lock detected; retrying model load with useCache=false...',
            );
            await loadModel(false);
          } else {
            throw err;
          }
        }
      } finally {
        stallWatchdog.stop();
      }
      console.log('[WllamaEngine] Model loaded successfully into WebGPU context!');

      this.isLoaded = true;
    } finally {
      this.isInitializing = false;
    }
  }

  public async chat(
    messages: WllamaChatMessage[],
    options?: {
      maxTokens?: number;
      temperature?: number;
      chat_template_kwargs?: Record<string, unknown>;
      onChunk?: (delta: string) => void;
    },
  ): Promise<string> {
    if (!this.wllama || !this.isLoaded) {
      throw new Error('WllamaEngine is not loaded. Call init() first.');
    }

    const maxTokens = options?.maxTokens ?? this.options.maxTokens ?? 256;
    const temperature = options?.temperature ?? this.options.temperature ?? 0.2;

    if (options?.onChunk) {
      let accumulated = '';
      await this.wllama.createChatCompletion({
        messages,
        chat_template_kwargs: options.chat_template_kwargs as Record<string, string>,
        max_tokens: maxTokens,
        temperature,
        stream: true,
        onData: (chunk) => {
          const delta = chunk.choices?.[0]?.delta?.content;
          if (delta) {
            accumulated += delta;
            options.onChunk?.(delta);
          }
        },
      });
      return accumulated;
    }

    const response = await this.wllama.createChatCompletion({
      messages,
      chat_template_kwargs: options?.chat_template_kwargs as Record<string, string>,
      max_tokens: maxTokens,
      temperature,
    });

    return response.choices?.[0]?.message?.content ?? '';
  }

  public async generate(
    prompt: string,
    options?: {
      maxTokens?: number;
      temperature?: number;
      stop?: string[];
      onChunk?: (delta: string) => void;
    },
  ): Promise<string> {
    if (!this.wllama || !this.isLoaded) {
      throw new Error('WllamaEngine is not loaded. Call init() first.');
    }

    const maxTokens = options?.maxTokens ?? this.options.maxTokens ?? 256;
    const temperature = options?.temperature ?? this.options.temperature ?? 0.2;

    if (options?.onChunk) {
      let accumulated = '';
      await this.wllama.createCompletion({
        prompt,
        max_tokens: maxTokens,
        temperature,
        stop: options.stop,
        stream: true,
        onData: (chunk) => {
          const delta = chunk.choices?.[0]?.text;
          if (delta) {
            accumulated += delta;
            options.onChunk?.(delta);
          }
        },
      });
      return accumulated;
    }

    const response = await this.wllama.createCompletion({
      prompt,
      max_tokens: maxTokens,
      temperature,
      stop: options?.stop,
    });

    return response.choices?.[0]?.text ?? '';
  }

  public isGpuEnabled(): boolean {
    return (this.options.n_gpu_layers ?? 0) > 0;
  }

  public async fallbackToCpu(): Promise<boolean> {
    if (!this.isGpuEnabled()) {
      return false;
    }
    if (this.cpuFallbackPromise) {
      return this.cpuFallbackPromise;
    }

    this.cpuFallbackPromise = (async () => {
      try {
        console.warn('[WllamaEngine] Falling back from WebGPU to CPU (n_gpu_layers: 0)...');
        this.options.n_gpu_layers = 0;
        await this.dispose();
        await this.init();
        return true;
      } catch (err) {
        console.error('[WllamaEngine] CPU fallback initialization failed:', err);
        return false;
      } finally {
        this.cpuFallbackPromise = null;
      }
    })();

    return this.cpuFallbackPromise;
  }

  public async dispose(): Promise<void> {
    if (this.wllama) {
      try {
        await this.wllama.exit();
      } catch (err) {
        console.warn('[WllamaEngine] Error during exit:', err);
      }
      this.wllama = null;
    }
    this.isLoaded = false;
  }

  public isReady(): boolean {
    return this.isLoaded && this.wllama !== null;
  }
}

/**
 * Pure Local WebGPU Transport Layer.
 * Receives already-adapted request payloads (`messages`, `stop`, `chat_template_kwargs`, `fallbackPrompt`)
 * from `TranslationService` via `ModelAdapter` and returns raw completion strings.
 */
export class PlamoLocalService {
  private static instance: PlamoLocalService;
  private engine: WllamaEngine | null = null;
  private currentModelId = '';
  private loadingModelId = '';
  private initPromise: Promise<void> | null = null;
  private executionQueue: Promise<unknown> = Promise.resolve();
  private progressText = '';
  private degenerateHits = 0;

  public static getInstance(): PlamoLocalService {
    if (!PlamoLocalService.instance) {
      PlamoLocalService.instance = new PlamoLocalService();
    }
    return PlamoLocalService.instance;
  }

  public getStatus(): { ready: boolean; loading: boolean; progress: string; model: string } {
    return {
      ready: this.engine?.isReady() ?? false,
      loading: this.initPromise !== null,
      progress: this.progressText,
      model: this.currentModelId,
    };
  }

  public async ensureLoaded(
    modelId = 'plamo-3-translate-0.8b',
    onProgress?: (msg: string) => void,
  ): Promise<void> {
    const normalizedModel =
      modelId === 'plamo-3-translate-2b' ? 'plamo-3-translate-2b' : 'plamo-3-translate-0.8b';

    while (this.initPromise) {
      if (this.loadingModelId === normalizedModel) {
        return this.initPromise;
      }
      await this.initPromise.catch(() => undefined);
    }

    if (this.engine?.isReady() && this.currentModelId === normalizedModel) {
      return;
    }

    this.loadingModelId = normalizedModel;
    this.initPromise = (async () => {
      try {
        if (this.engine) {
          await this.engine.dispose();
          this.engine = null;
        }

        const is2B = normalizedModel === 'plamo-3-translate-2b';
        const hfModelId = is2B
          ? 'pfnet/plamo-3-translate-2b-GGUF'
          : 'pfnet/plamo-3-translate-0.8b-GGUF';
        const hfFile = is2B
          ? 'plamo-3-translate-2b-Q4_K_M.gguf'
          : 'plamo-3-translate-0.8b-Q4_K_M.gguf';
        const label = is2B ? 'PLaMo 3 Translate 2B' : 'PLaMo 3 Translate 0.8B';

        this.progressText = `Initializing ${label}...`;
        onProgress?.(this.progressText);

        const engine = new WllamaEngine({
          modelUrl: PLAMO_PINNED_MODEL_URLS[normalizedModel],
          hfModelId,
          hfFile,
          onProgress: ({ loaded, total, percent }) => {
            const mbLoaded = (loaded / (1024 * 1024)).toFixed(1);
            const mbTotal = (total / (1024 * 1024)).toFixed(1);
            const msg =
              percent >= 100
                ? `Loading ${label} into WebGPU VRAM...`
                : `Downloading ${label}: ${mbLoaded}MB / ${mbTotal}MB (${percent}%)`;
            this.progressText = msg;
            onProgress?.(msg);
          },
        });

        await engine.init();
        this.engine = engine;
        this.currentModelId = normalizedModel;
        this.degenerateHits = 0;
        this.progressText = '';
      } finally {
        this.initPromise = null;
        this.loadingModelId = '';
      }
    })();

    return this.initPromise;
  }

  public execute(options: {
    modelId?: string;
    messages: WllamaChatMessage[];
    stop?: string[];
    chat_template_kwargs?: Record<string, unknown>;
    fallbackPrompt?: string;
    temperature?: number;
    maxTokens?: number;
    inputText?: string;
    onProgress?: (msg: string) => void;
    onChunk?: (delta: string) => void;
  }): Promise<string> {
    const task = this.executionQueue.then(async () => {
      await this.ensureLoaded(options.modelId, options.onProgress);

      if (!this.engine) {
        throw new Error('PLaMo Local Engine failed to initialize');
      }

      const runOnce = async () => {
        let rawOutput = await this.engine!.chat(options.messages, {
          temperature: options.temperature,
          maxTokens: options.maxTokens,
          chat_template_kwargs: options.chat_template_kwargs,
          onChunk: options.onChunk,
        });

        if (!rawOutput && options.fallbackPrompt) {
          rawOutput = await this.engine!.generate(options.fallbackPrompt, {
            temperature: options.temperature,
            maxTokens: options.maxTokens,
            stop: options.stop,
            onChunk: options.onChunk,
          });
        }
        return rawOutput;
      };

      let rawOutput = await runOnce();

      if (options.inputText && isBrokenTranslation(options.inputText, rawOutput)) {
        this.degenerateHits += 1;
        console.warn(
          `[PlamoLocalService] Degenerate output detected (${this.degenerateHits}/${DEGENERATE_SESSION_BLOCKS}).`,
        );
        if (this.degenerateHits >= DEGENERATE_SESSION_BLOCKS && this.engine.isGpuEnabled()) {
          const switched = await this.engine.fallbackToCpu();
          if (switched) {
            this.degenerateHits = 0;
            rawOutput = await runOnce();
          }
        }
      }

      return rawOutput;
    });

    this.executionQueue = task.catch(() => undefined);
    return task;
  }
}

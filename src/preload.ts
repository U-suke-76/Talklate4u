import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  // Whisper / Audio
  transcribeAudio: (audioBuffer: ArrayBuffer, language: string) =>
    ipcRenderer.invoke('transcribe-audio', audioBuffer, language),
  restartWhisper: () => ipcRenderer.invoke('restart-whisper'),
  checkWhisperStatus: () => ipcRenderer.invoke('check-whisper-status'),
  checkOverlayStatus: () => ipcRenderer.invoke('check-overlay-status'),
  clearOverlay: () => ipcRenderer.invoke('clear-overlay'),
  getObsStatus: () => ipcRenderer.invoke('get-obs-status'),
  testObsConnection: (url: string, password: string) =>
    ipcRenderer.invoke('test-obs-connection', url, password),
  refreshObsInputs: () => ipcRenderer.invoke('refresh-obs-inputs'),
  onObsStateChanged: (callback: (state: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: unknown) => callback(state);
    ipcRenderer.on('obs-state-changed', listener);
    return () => {
      ipcRenderer.removeListener('obs-state-changed', listener);
    };
  },
  onToggleManualMute: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('toggle-manual-mute', listener);
    return () => {
      ipcRenderer.removeListener('toggle-manual-mute', listener);
    };
  },
  getWhisperModels: () => ipcRenderer.invoke('get-whisper-models'),

  // Translation
  translateText: (text: string, detectedLanguage?: string, logId?: number) =>
    ipcRenderer.invoke('translate-text', text, detectedLanguage, logId),
  onTranslationPartial: (callback: (payload: { logId: number; text: string }) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { logId: number; text: string },
    ) => callback(payload);
    ipcRenderer.on('translation-partial', listener);
    return () => {
      ipcRenderer.removeListener('translation-partial', listener);
    };
  },
  getGroqModels: (apiKey: string) => ipcRenderer.invoke('get-groq-models', apiKey),

  // Config
  saveConfig: (config: unknown) => ipcRenderer.invoke('save-config', config),
  loadConfig: () => ipcRenderer.invoke('load-config'), // I should add this handler to main

  // Events
  onDownloadProgress: (callback: (message: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, message: string) => callback(message);
    ipcRenderer.on('download-progress', listener);
    return () => {
      ipcRenderer.removeListener('download-progress', listener);
    };
  },
  onSystemLog: (callback: (message: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, message: string) => callback(message);
    ipcRenderer.on('system-log', listener);
    return () => {
      ipcRenderer.removeListener('system-log', listener);
    };
  },
  onOpenSettings: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('open-settings', listener);
    return () => {
      ipcRenderer.removeListener('open-settings', listener);
    };
  },
  onPlamoTranslateRequest: (
    callback: (payload: {
      requestId: string;
      model: string;
      messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
      stop?: string[];
      chat_template_kwargs?: Record<string, unknown>;
      fallbackPrompt?: string;
      temperature?: number;
      maxTokens?: number;
      inputText?: string;
      stream?: boolean;
    }) => void,
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: {
        requestId: string;
        model: string;
        messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
        stop?: string[];
        chat_template_kwargs?: Record<string, unknown>;
        fallbackPrompt?: string;
        temperature?: number;
        maxTokens?: number;
        inputText?: string;
        stream?: boolean;
      },
    ) => callback(payload);
    ipcRenderer.on('plamo-translate-request', listener);
    return () => {
      ipcRenderer.removeListener('plamo-translate-request', listener);
    };
  },
  sendPlamoTranslateChunk: (payload: { requestId: string; delta: string }) =>
    ipcRenderer.send('plamo-translate-chunk', payload),
  sendPlamoTranslateResult: (payload: { requestId: string; text?: string; error?: string }) =>
    ipcRenderer.send('plamo-translate-result', payload),
  sendDownloadProgress: (progress: string) =>
    ipcRenderer.send('download-progress-from-renderer', progress),

  // Debugging
  log: (message: string) => ipcRenderer.send('renderer-log', message),
});

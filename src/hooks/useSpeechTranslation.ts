import { useState, useRef, useCallback, useEffect } from 'react';
import { createWavBuffer } from '../utils/audioUtils';

export interface LogItem {
  id: number;
  time: string;
  transTime?: string;
  original: string;
  translated?: string;
  type?: 'system' | 'chat';
}

interface TranscribeResponse {
  text?: string;
  language?: string;
  error?: string;
}

interface TranslateResponse {
  text?: string | null;
  error?: string;
}

const MAX_LOGS = 300;

function appendLog(prev: LogItem[], item: LogItem): LogItem[] {
  const next = [...prev, item];
  return next.length > MAX_LOGS ? next.slice(next.length - MAX_LOGS) : next;
}

export function useSpeechTranslation(
  setStatusText: (text: string) => void,
  scrollToBottom: () => void,
) {
  const [logs, setLogs] = useState<LogItem[]>([]);
  const logIdCounter = useRef(1);
  const speechQueueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    const unsubscribe = window.electronAPI?.onTranslationPartial?.(({ logId, text }) => {
      setLogs((prev) => prev.map((log) => (log.id === logId ? { ...log, translated: text } : log)));
      scrollToBottom();
    });

    return () => {
      unsubscribe?.();
    };
  }, [scrollToBottom]);

  const addSystemLog = useCallback(
    (message: string) => {
      const newLog: LogItem = {
        id: logIdCounter.current++,
        time: new Date().toLocaleTimeString(),
        original: message,
        type: 'system',
      };
      setLogs((prev) => appendLog(prev, newLog));
      scrollToBottom();
    },
    [scrollToBottom],
  );

  const processSpeechEnd = useCallback(
    async (audio: Float32Array, currentId: number, recogTime: string) => {
      setStatusText('Transcribing...');

      // Convert Float32 to Int16
      const pcm = new Int16Array(audio.length);
      for (let i = 0; i < audio.length; i++) {
        pcm[i] = Math.max(-1, Math.min(1, audio[i])) * 0x7fff;
      }

      const wavBuffer = createWavBuffer(pcm);

      try {
        const res = (await window.electronAPI.transcribeAudio(
          wavBuffer,
          'auto', // Prefer auto or config
        )) as TranscribeResponse;
        if (res.error) {
          console.error(res.error);
          setStatusText('Transcription Error');
          return;
        }

        const originalText = res.text?.trim();
        const detectedLang = res.language;

        if (!originalText || originalText === '[BLANK_AUDIO]') {
          setStatusText('Listening...');
          return;
        }

        const newLog: LogItem = {
          id: currentId,
          time: recogTime,
          original: originalText,
          translated: '...',
          type: 'chat',
        };

        setLogs((prev) => appendLog(prev, newLog));
        scrollToBottom();

        setStatusText('Translating...');
        const transRes = (await window.electronAPI.translateText(
          originalText,
          detectedLang,
          currentId,
        )) as TranslateResponse;
        const transTime = new Date().toLocaleTimeString();

        setLogs((prev) => {
          // 1. If Error exists, display it (do not remove log)
          if (transRes.error) {
            return prev.map((log) => {
              if (log.id !== currentId) return log;
              return {
                ...log,
                translated: `⚠️ ${transRes.error}`, // Show error in UI
                transTime: transTime,
                // isError property removed to match interface
              };
            });
          }

          // 2. If text is null (and no error), it means it was Filtered/Hallucination -> Remove log
          if (transRes.text === null) {
            console.log(`[Frontend] Filtered hallucination: "${originalText}"`);
            return prev.filter((log) => log.id !== currentId);
          }

          // 3. Success case
          return prev.map((log) => {
            if (log.id !== currentId) return log;
            return {
              ...log,
              translated: transRes.text ?? undefined, // Handle null -> undefined
              transTime: transTime,
            };
          });
        });

        setStatusText('Listening...');
        scrollToBottom();
      } catch (e) {
        console.error(e);
        setStatusText('Error processing audio');
      }
    },
    [scrollToBottom, setStatusText],
  );

  const handleSpeechEnd = useCallback(
    (audio: Float32Array) => {
      const currentId = logIdCounter.current++;
      const recogTime = new Date().toLocaleTimeString();
      const task = speechQueueRef.current.then(() => processSpeechEnd(audio, currentId, recogTime));
      speechQueueRef.current = task.catch(() => undefined);
      return task;
    },
    [processSpeechEnd],
  );

  return {
    logs,
    addSystemLog,
    handleSpeechEnd,
  };
}

import { useState, useRef, useEffect, useCallback } from 'react';
import { PlamoLocalService } from '../services/wllama/WllamaEngine';

export interface ServerStatusResult {
  success: boolean;
  isDownloading?: boolean;
  progress?: string;
  configIssues?: string[];
  fallbackSenseVoiceStatus?: 'idle' | 'loading' | 'ready' | 'error';
}

export interface OverlayStatusResult {
  success: boolean;
  port: number;
}

export function useServerStatus(
  isListeningRef: React.MutableRefObject<boolean>,
  addSystemLog: (msg: string) => void,
  setStatusText: (text: string) => void,
  statusText: string, // We might need the current value for checking "Downloading" state if logic depends on it, but here it depends on `res.isDownloading`.
) {
  const [serverStatus, setServerStatus] = useState(false);
  const [fallbackSenseVoiceStatus, setFallbackSenseVoiceStatus] = useState<
    'idle' | 'loading' | 'ready' | 'error'
  >('idle');
  const [overlayStatus, setOverlayStatus] = useState<OverlayStatusResult | null>(null);
  const lastServerStatus = useRef<boolean | null>(null);
  const statusTextRef = useRef(statusText);

  useEffect(() => {
    statusTextRef.current = statusText;
  }, [statusText]);

  const checkServer = useCallback(async () => {
    const res = await window.electronAPI.checkWhisperStatus();
    setServerStatus(res.success);
    setFallbackSenseVoiceStatus(res.fallbackSenseVoiceStatus ?? 'idle');

    // Check overlay status
    const overlayRes = await window.electronAPI.checkOverlayStatus();
    setOverlayStatus(overlayRes);

    // If downloading, update statusText to show progress
    // If NOT downloading, show Ready/Offline status
    const plamoStatus = PlamoLocalService.getInstance().getStatus();
    if (res.isDownloading && res.progress) {
      setStatusText(res.progress);
    } else if (plamoStatus.loading && plamoStatus.progress) {
      setStatusText(plamoStatus.progress);
    } else {
      // Check if we are currently showing a "Downloading" status but the server says it's done.
      // We also check !isListeningRef.current to perform normal updates.
      const currentStatusText = statusTextRef.current;
      const isStuckDownloading =
        currentStatusText.startsWith('Downloading') ||
        currentStatusText.includes('Starting download');

      if (!isListeningRef.current || isStuckDownloading) {
        const msg = res.success ? 'Ready' : 'Server Offline (Check Settings)';
        setStatusText(msg);
      }
    }

    if (res.success && !lastServerStatus.current) {
      addSystemLog('ASR Server is Ready');
      // Validate additional config on successful connection
      const cfg = await window.electronAPI.loadConfig();
      if (cfg?.llm?.provider !== 'plamo-local' && !cfg?.llm?.apiKey) {
        addSystemLog('WARNING: Groq API Key is missing. Translation will not work.');
      }
      if (cfg?.whisper?.provider !== 'sensevoice' && !cfg?.whisper?.model) {
        addSystemLog('WARNING: No Whisper model selected.');
      }
    } else if (!res.success && !res.isDownloading && lastServerStatus.current !== false) {
      // Just showing hint if it remains offline
      addSystemLog('ASR Server is Offline.');

      // Use configIssues from main process
      if (res.configIssues && res.configIssues.length > 0) {
        res.configIssues.forEach((issue: string) => {
          addSystemLog(`Tip: Missing ${issue}. Please check Settings.`);
        });
      } else {
        addSystemLog('Tip: Ensure ASR Server is running (Settings -> Save & Restart).');
      }
    }
    lastServerStatus.current = res.success;
  }, [addSystemLog, isListeningRef, setStatusText]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    checkServer();
    const intervalId = setInterval(() => {
      checkServer();
    }, 5000);

    const unsubProgress = window.electronAPI.onDownloadProgress((msg: string) => {
      setStatusText(msg);
    });

    return () => {
      clearInterval(intervalId);
      unsubProgress?.();
    };
  }, [checkServer, setStatusText]);

  return {
    serverStatus,
    fallbackSenseVoiceStatus,
    overlayStatus,
    statusText,
    setStatusText,
    checkServer,
  };
}

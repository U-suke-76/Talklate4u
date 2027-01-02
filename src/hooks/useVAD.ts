import { useState, useRef, useCallback, useEffect } from 'react';
import { MicVAD } from '@ricky0123/vad-web';

export function useVAD() {
  const [isListening, setIsListening] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [volume, setVolume] = useState(0);
  const myvad = useRef<MicVAD | null>(null);

  const startVAD = useCallback(
    async (
      deviceId: string | undefined,
      options: {
        silenceDurationMs: number;
        positiveSpeechThreshold: number;
        negativeSpeechThreshold: number;
        minSpeechMs: number;
        volumeThreshold?: number;
        isMutedRef?: { current: boolean };
      } & Record<string, unknown>,
      onSpeechEnd: (audio: Float32Array) => void,
    ) => {
      // [Hack] MicVAD (v0.0.30) ignores the `stream` option and calls getUserMedia with default constraints.
      // We temporarily monkey-patch getUserMedia to inject our target deviceId.
      const originalGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);

      const log = window.electronAPI?.log || console.log;
      const volumeThreshold = options.volumeThreshold || 0;

      // Define the patch
      const patchedGetUserMedia = async (constraints: MediaStreamConstraints | undefined) => {
        log(
          `[VAD Init] getUserMedia called by library. Constraints: ${JSON.stringify(constraints)}`,
        );

        let newConstraints = constraints;
        if (deviceId && constraints && typeof constraints === 'object' && 'audio' in constraints) {
          log(`[VAD Init] Injecting deviceId: ${deviceId}`);
          newConstraints = {
            ...constraints,
            audio: {
              ...(constraints.audio as object),
              deviceId: { exact: deviceId },
            },
          };
        }
        return originalGetUserMedia(newConstraints);
      };

      try {
        // Apply patch
        navigator.mediaDevices.getUserMedia = patchedGetUserMedia;

        myvad.current = await MicVAD.new({
          positiveSpeechThreshold: options.positiveSpeechThreshold,
          negativeSpeechThreshold: options.negativeSpeechThreshold,
          minSpeechMs: options.minSpeechMs,
          redemptionMs: options.silenceDurationMs,
          onSpeechStart: () => {
            setIsProcessing(true);
          },
          onSpeechEnd: (audio: Float32Array) => {
            setIsProcessing(false);

            if (options.isMutedRef?.current) {
              log('[VAD] Audio ignored: muted (OBS sync or manual mute)');
              return;
            }

            // Calculate average RMS of the audio
            if (volumeThreshold > 0 && audio.length > 0) {
              const rms = Math.sqrt(audio.reduce((s, x) => s + x * x, 0) / audio.length);
              // Convert RMS to percentage (0-100 scale, assuming max RMS around 0.2)
              const volumePercent = Math.min(100, rms * 500);

              if (volumePercent < volumeThreshold) {
                log(
                  `[VAD] Audio ignored: volume ${volumePercent.toFixed(1)}% < threshold ${volumeThreshold}%`,
                );
                return;
              }
              log(
                `[VAD] Audio accepted: volume ${volumePercent.toFixed(1)}% >= threshold ${volumeThreshold}%`,
              );
            }

            onSpeechEnd(audio);
          },
          onFrameProcessed: (probs: { isSpeech: number }, frame: Float32Array) => {
            if (frame) {
              const rms = Math.sqrt(frame.reduce((s, x) => s + x * x, 0) / frame.length);
              setVolume(rms);
            } else {
              setVolume(probs.isSpeech ? 0.1 : 0);
            }
          },
        });

        myvad.current.start();
        setIsListening(true);
      } catch (e) {
        console.error('VAD Start Error:', e);
        throw e;
      } finally {
        // Restore original immediately
        navigator.mediaDevices.getUserMedia = originalGetUserMedia;
      }
    },
    [],
  );

  const stopVAD = useCallback(async () => {
    const vad = myvad.current;
    myvad.current = null;
    if (vad) {
      try {
        await vad.destroy();
      } catch (e) {
        console.warn('VAD Destroy Error:', e);
        try {
          await vad.pause();
        } catch {
          /* ignore */
        }
      }
    }
    setIsListening(false);
    setIsProcessing(false);
    setVolume(0);
  }, []);

  useEffect(() => {
    return () => {
      void stopVAD();
    };
  }, [stopVAD]);

  return {
    isListening,
    isProcessing,
    volume,
    startVAD,
    stopVAD,
  };
}

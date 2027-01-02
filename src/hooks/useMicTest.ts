import { useCallback, useEffect, useRef, useState } from 'react';
import type { MicrophoneEntry } from '../types/config';

/**
 * Lightweight microphone VU meter hook for Settings tabs.
 * Measures real-time RMS level (0-100%) and always cleans up MediaStream / AudioContext on stop or unmount.
 */
export function useMicTest() {
  const [isTesting, setIsTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

  const stopTest = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    setIsTesting(false);
    setLevel(0);
  }, []);

  const startTest = useCallback(
    async (micLabel: string | undefined, allMics: MicrophoneEntry[]) => {
      stopTest();
      setError(null);

      try {
        const matched = micLabel ? allMics.find((m) => m.label === micLabel) : undefined;
        const audioConstraint: MediaTrackConstraints | boolean = matched
          ? { deviceId: { exact: matched.deviceId } }
          : true;

        const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
        const audioCtx = new AudioContext();
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);

        const data = new Float32Array(analyser.fftSize);
        streamRef.current = stream;
        audioCtxRef.current = audioCtx;
        setIsTesting(true);

        const tick = () => {
          analyser.getFloatTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) {
            sum += data[i] * data[i];
          }
          const rms = Math.sqrt(sum / data.length);
          const pct = Math.min(100, rms * 500);
          setLevel(pct);
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch (err) {
        stopTest();
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [stopTest],
  );

  useEffect(() => {
    return () => {
      stopTest();
    };
  }, [stopTest]);

  return { isTesting, level, error, startTest, stopTest };
}

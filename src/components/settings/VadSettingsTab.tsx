import React from 'react';
import { useMicTest } from '../../hooks/useMicTest';
import { AppConfig, MicrophoneEntry } from '../../types/config';

interface VadSettingsTabProps {
  config: AppConfig;
  allMics: MicrophoneEntry[];
  onChange: (nextConfig: AppConfig) => void;
}

export const VadSettingsTab: React.FC<VadSettingsTabProps> = ({ config, allMics, onChange }) => {
  const { isTesting, level, error, startTest, stopTest } = useMicTest();
  const threshold = config.vad?.volumeThreshold || 0;

  return (
    <div className="py-4 grid grid-cols-[140px_1fr] gap-4 items-center">
      <div className="col-span-2 text-lg font-bold text-gray-300 mb-2">VAD Settings</div>

      <label className="font-bold text-gray-300" htmlFor="vad-silence">
        Silence (ms)
      </label>
      <input
        id="vad-silence"
        type="number"
        className="input input-bordered w-full"
        value={config.vad?.silenceDurationMs || 500}
        onChange={(e) =>
          onChange({
            ...config,
            vad: {
              ...config.vad,
              silenceDurationMs: parseInt(e.target.value),
            },
          })
        }
      />

      <label className="font-bold text-gray-300" htmlFor="vad-min-speech">
        Min Speech (ms)
      </label>
      <input
        id="vad-min-speech"
        type="number"
        className="input input-bordered w-full"
        value={config.vad?.minSpeechMs || 250}
        onChange={(e) =>
          onChange({
            ...config,
            vad: {
              ...config.vad,
              minSpeechMs: parseInt(e.target.value),
            },
          })
        }
      />

      <label className="font-bold text-gray-300" htmlFor="vad-pos-threshold">
        Pos Threshold
      </label>
      <input
        id="vad-pos-threshold"
        type="number"
        step="0.05"
        className="input input-bordered w-full"
        value={config.vad?.positiveSpeechThreshold || 0.5}
        onChange={(e) =>
          onChange({
            ...config,
            vad: {
              ...config.vad,
              positiveSpeechThreshold: parseFloat(e.target.value),
            },
          })
        }
      />

      <label className="font-bold text-gray-300" htmlFor="vad-neg-threshold">
        Neg Threshold
      </label>
      <input
        id="vad-neg-threshold"
        type="number"
        step="0.05"
        className="input input-bordered w-full"
        value={config.vad?.negativeSpeechThreshold || 0.35}
        onChange={(e) =>
          onChange({
            ...config,
            vad: {
              ...config.vad,
              negativeSpeechThreshold: parseFloat(e.target.value),
            },
          })
        }
      />

      <label className="font-bold text-gray-300" htmlFor="vad-volume-threshold">
        Volume Threshold (%)
      </label>
      <div className="flex items-center gap-4">
        <input
          id="vad-volume-threshold"
          type="range"
          min="0"
          max="50"
          className="range range-primary flex-1"
          value={threshold}
          onChange={(e) =>
            onChange({
              ...config,
              vad: {
                ...config.vad,
                volumeThreshold: parseInt(e.target.value),
              },
            })
          }
        />
        <span className="w-12 text-center font-mono">{threshold}%</span>
      </div>

      <label className="font-bold text-gray-300">Mic Level Check</label>
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <button
            type="button"
            className={`btn btn-sm ${isTesting ? 'btn-error' : 'btn-secondary'}`}
            onClick={() => {
              if (isTesting) stopTest();
              else void startTest(config.app?.defaultMicName, allMics);
            }}
          >
            {isTesting ? 'Stop Meter' : 'Start Meter'}
          </button>
          <div className="relative flex-1 h-3 bg-gray-700 rounded overflow-hidden">
            <div
              className={`h-full transition-all duration-75 ${level >= threshold ? 'bg-green-500' : 'bg-yellow-500'}`}
              style={{ width: `${Math.round(level)}%` }}
            />
            {threshold > 0 && (
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-red-400"
                style={{ left: `${Math.min(100, threshold)}%` }}
                title={`Threshold: ${threshold}%`}
              />
            )}
          </div>
          <span className="w-10 text-right text-xs font-mono">{Math.round(level)}%</span>
        </div>
        {error && <span className="text-xs text-error">Mic test failed: {error}</span>}
      </div>

      <div className="col-span-2 text-xs text-gray-500">
        Ignores low volume levels. 0% to disable. Set the red threshold line above
        keyboard/controller noise and below your speaking volume.
      </div>
    </div>
  );
};

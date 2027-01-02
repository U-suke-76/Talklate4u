import React from 'react';
import { useMicTest } from '../../hooks/useMicTest';
import { AppConfig, MicrophoneEntry } from '../../types/config';

interface GeneralSettingsTabProps {
  config: AppConfig;
  allMics: MicrophoneEntry[];
  onChange: (nextConfig: AppConfig) => void;
}

export const GeneralSettingsTab: React.FC<GeneralSettingsTabProps> = ({
  config,
  allMics,
  onChange,
}) => {
  const { isTesting, level, error, startTest, stopTest } = useMicTest();
  const threshold = config.vad?.volumeThreshold || 0;

  return (
    <div className="py-4 grid grid-cols-[140px_1fr] gap-4 items-center">
      <div className="col-span-2 text-lg font-bold text-gray-300 mb-2">General Settings</div>

      {/* Microphone */}
      <label className="font-bold text-gray-300" htmlFor="app-mic">
        Microphone
      </label>
      <div className="flex flex-col gap-2 w-full">
        <div className="flex gap-2">
          <select
            id="app-mic"
            className="select select-bordered flex-1"
            title="Microphone"
            value={config.app?.defaultMicName || ''}
            onChange={(e) => {
              const nextLabel = e.target.value;
              onChange({
                ...config,
                app: { ...config.app, defaultMicName: nextLabel },
              });
              if (isTesting) {
                void startTest(nextLabel, allMics);
              }
            }}
          >
            <option value="" disabled>
              Select Microphone
            </option>
            {allMics.map((mic) => (
              <option key={mic.deviceId} value={mic.label}>
                {mic.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={`btn btn-sm ${isTesting ? 'btn-error' : 'btn-secondary'} self-center`}
            onClick={() => {
              if (isTesting) stopTest();
              else void startTest(config.app?.defaultMicName, allMics);
            }}
          >
            {isTesting ? 'Stop Test' : 'Test Mic'}
          </button>
        </div>
        {(isTesting || error) && (
          <div className="flex flex-col gap-1">
            {isTesting && (
              <div className="flex items-center gap-2">
                <div className="relative flex-1 h-2 bg-gray-700 rounded overflow-hidden">
                  <div
                    className={`h-full transition-all duration-75 ${level >= threshold ? 'bg-green-500' : 'bg-yellow-500'}`}
                    style={{ width: `${Math.round(level)}%` }}
                  />
                  {threshold > 0 && (
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-red-400"
                      style={{ left: `${Math.min(100, threshold)}%` }}
                      title={`VAD Threshold: ${threshold}%`}
                    />
                  )}
                </div>
                <span className="text-xs font-mono w-10 text-right">{Math.round(level)}%</span>
              </div>
            )}
            {error && <span className="text-xs text-error">Mic test failed: {error}</span>}
          </div>
        )}
      </div>

      {/* Source Language */}
      <label className="font-bold text-gray-300" htmlFor="whisper-language">
        Speech Language
      </label>
      <select
        id="whisper-language"
        className="select select-bordered w-full"
        value={config.whisper.language || 'ja'}
        onChange={(e) =>
          onChange({
            ...config,
            whisper: { ...config.whisper, language: e.target.value },
          })
        }
      >
        <option value="ja">Japanese</option>
        <option value="ko">Korean</option>
        <option value="en">English</option>
        <option value="auto">Auto</option>
      </select>

      {/* Target Language */}
      <label className="font-bold text-gray-300" htmlFor="target-language">
        Target Language
      </label>
      <select
        id="target-language"
        className="select select-bordered w-full"
        value={config.translation?.targetLang || 'ja-ko'}
        onChange={(e) =>
          onChange({
            ...config,
            translation: { ...config.translation, targetLang: e.target.value },
          })
        }
      >
        <option value="ja-ko">Japanese ⇔ Korean (Bi-directional)</option>
        <option value="ja-en">Japanese ⇔ English (Bi-directional)</option>
        <option value="ko-en">Korean ⇔ English (Bi-directional)</option>
        <option value="ja">Japanese (Force Output)</option>
        <option value="ko">Korean (Force Output)</option>
        <option value="en">English (Force Output)</option>
      </select>
    </div>
  );
};

import React, { useEffect, useState } from 'react';
import {
  AppConfig,
  DEFAULT_OBS_CONFIG,
  DEFAULT_SHORTCUTS_CONFIG,
  ObsInputState,
  ObsSyncState,
} from '../../types/config';

interface ObsSettingsTabProps {
  config: AppConfig;
  onChange: (nextConfig: AppConfig) => void;
}

export const ObsSettingsTab: React.FC<ObsSettingsTabProps> = ({ config, onChange }) => {
  const obs = config.obs ?? DEFAULT_OBS_CONFIG;
  const shortcuts = config.shortcuts ?? DEFAULT_SHORTCUTS_CONFIG;

  const [obsState, setObsState] = useState<ObsSyncState>({
    enabled: obs.enabled,
    connected: false,
    muted: false,
    inputs: [],
  });
  const [testing, setTesting] = useState(false);
  const [testMessage, setTestMessage] = useState<string | null>(null);
  const [testInputs, setTestInputs] = useState<ObsInputState[] | null>(null);

  useEffect(() => {
    let mounted = true;
    window.electronAPI
      .getObsStatus()
      .then((status) => {
        if (mounted) setObsState(status);
      })
      .catch(() => undefined);

    const unsubscribe = window.electronAPI.onObsStateChanged((next) => {
      setObsState(next);
    });

    return () => {
      mounted = false;
      unsubscribe?.();
    };
  }, []);

  const displayedInputs: ObsInputState[] =
    obsState.connected && obsState.inputs.length > 0 ? obsState.inputs : (testInputs ?? []);

  const updateObs = (patch: Partial<typeof obs>) => {
    onChange({
      ...config,
      obs: { ...obs, ...patch },
    });
  };

  const updateShortcuts = (patch: Partial<typeof shortcuts>) => {
    onChange({
      ...config,
      shortcuts: { ...shortcuts, ...patch },
    });
  };

  const handleTestAndFetch = async () => {
    setTesting(true);
    setTestMessage(null);
    try {
      const res = await window.electronAPI.testObsConnection(obs.url, obs.password);
      if (res.ok) {
        setTestInputs(res.inputs ?? []);
        setTestMessage(`Connected! Found ${(res.inputs ?? []).length} audio input(s).`);
      } else {
        setTestMessage(`Failed: ${res.error || 'Unknown error'}`);
      }
    } catch (err) {
      setTestMessage(`Failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setTesting(false);
    }
  };

  const toggleWatchedInput = (inputName: string) => {
    const current = new Set(obs.watchedInputs);
    if (current.has(inputName)) {
      current.delete(inputName);
    } else {
      current.add(inputName);
    }
    updateObs({ watchedInputs: Array.from(current) });
  };

  return (
    <div className="py-4 flex flex-col gap-5">
      <div className="grid grid-cols-[140px_1fr] gap-3 items-center">
        <div className="col-span-2 text-lg font-bold text-gray-300">OBS WebSocket v5 Mute Sync</div>

        <label className="font-bold text-gray-300" htmlFor="obs-enabled">
          Enable Sync
        </label>
        <label className="flex items-center gap-3 cursor-pointer">
          <input
            id="obs-enabled"
            type="checkbox"
            className="toggle toggle-primary toggle-sm"
            checked={obs.enabled}
            onChange={(e) => updateObs({ enabled: e.target.checked })}
          />
          <span className="text-sm text-gray-300">
            Pause translation automatically when OBS mic source(s) are muted
          </span>
        </label>

        <label className="font-bold text-gray-300" htmlFor="obs-url">
          WebSocket URL
        </label>
        <input
          id="obs-url"
          type="text"
          className="input input-bordered w-full font-mono text-sm"
          value={obs.url}
          placeholder="ws://127.0.0.1:4455"
          onChange={(e) => updateObs({ url: e.target.value })}
        />

        <label className="font-bold text-gray-300" htmlFor="obs-password">
          Password
        </label>
        <input
          id="obs-password"
          type="password"
          className="input input-bordered w-full font-mono text-sm"
          value={obs.password}
          placeholder="Optional (stored encrypted)"
          onChange={(e) => updateObs({ password: e.target.value })}
        />

        <label className="font-bold text-gray-300" htmlFor="obs-mute-rule">
          Mute Rule
        </label>
        <select
          id="obs-mute-rule"
          className="select select-bordered w-full"
          value={obs.muteRule}
          onChange={(e) => updateObs({ muteRule: e.target.value as 'all-muted' | 'any-muted' })}
        >
          <option value="all-muted">All selected muted (Recommended for multi-mic)</option>
          <option value="any-muted">Any selected muted</option>
        </select>

        <div className="col-span-2 flex items-center gap-3 pt-1">
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={handleTestAndFetch}
            disabled={testing}
          >
            {testing ? 'Connecting...' : 'Test & Fetch Sources'}
          </button>
          {obsState.enabled && (
            <span
              className={`badge badge-outline ${obsState.connected ? 'badge-success' : 'badge-error'}`}
            >
              {obsState.connected ? 'OBS Connected' : 'OBS Offline'}
            </span>
          )}
          {testMessage && <span className="text-xs text-gray-300">{testMessage}</span>}
        </div>
      </div>

      <div className="bg-gray-900/70 border border-gray-700 rounded-lg p-3">
        <div className="flex justify-between items-center mb-2">
          <span className="text-sm font-bold text-gray-200">
            Watched Audio Inputs (Check the mic sources to sync)
          </span>
          <span className="text-xs text-gray-400">Toggle mute in OBS to see 🔊/🔇 update live</span>
        </div>

        {displayedInputs.length === 0 ? (
          <p className="text-xs text-gray-400">
            Click &quot;Test &amp; Fetch Sources&quot; (with OBS WebSocket enabled) to list your
            audio input sources.
          </p>
        ) : (
          <div className="flex flex-col gap-1 max-h-40 overflow-y-auto">
            {displayedInputs.map((input) => {
              const checked = obs.watchedInputs.includes(input.name);
              return (
                <label
                  key={input.name}
                  className="flex items-center justify-between gap-2 px-2 py-1.5 rounded hover:bg-gray-800 cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      className="checkbox checkbox-sm checkbox-primary"
                      checked={checked}
                      onChange={() => toggleWatchedInput(input.name)}
                    />
                    <span className="text-sm text-gray-200 truncate">{input.name}</span>
                    <span className="text-xs text-gray-500 truncate">({input.kind})</span>
                  </div>
                  <span
                    className={`badge badge-sm ${input.muted ? 'badge-error' : 'badge-success'}`}
                  >
                    {input.muted ? '🔇 Muted' : '🔊 Live'}
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-[140px_1fr] gap-3 items-center pt-2 border-t border-gray-700">
        <div className="col-span-2 text-lg font-bold text-gray-300">Global Shortcuts</div>

        <label className="font-bold text-gray-300" htmlFor="shortcut-toggle-mute">
          Toggle Mute
        </label>
        <input
          id="shortcut-toggle-mute"
          type="text"
          className="input input-bordered w-full font-mono text-sm"
          value={shortcuts.toggleMute}
          placeholder="e.g. CommandOrControl+Shift+M (empty to disable)"
          onChange={(e) => updateShortcuts({ toggleMute: e.target.value })}
        />

        <label className="font-bold text-gray-300" htmlFor="shortcut-clear-overlay">
          Clear Subtitles
        </label>
        <input
          id="shortcut-clear-overlay"
          type="text"
          className="input input-bordered w-full font-mono text-sm"
          value={shortcuts.clearOverlay}
          placeholder="e.g. CommandOrControl+Shift+C (empty to disable)"
          onChange={(e) => updateShortcuts({ clearOverlay: e.target.value })}
        />
        <div className="col-span-2 text-xs text-gray-400">
          Works even while a game is in fullscreen or another window is focused. Uses Electron
          accelerator format (e.g. <code>Ctrl+F8</code>, <code>CommandOrControl+Shift+M</code>).
        </div>
      </div>
    </div>
  );
};

/**
 * Manages Electron globalShortcut registration for hands-free mute toggle and overlay clear.
 */

export interface ShortcutRegistryLike {
  register(accelerator: string, callback: () => void): boolean;
  unregisterAll(): void;
}

export interface ShortcutHandlers {
  onToggleMute: () => void;
  onClearOverlay: () => void;
}

export interface ShortcutApplyResult {
  registered: string[];
  failed: Array<{ action: string; accelerator: string; reason: string }>;
}

export class ShortcutManager {
  constructor(private readonly registry: ShortcutRegistryLike) {}

  public apply(
    config: { toggleMute?: string; clearOverlay?: string } | undefined,
    handlers: ShortcutHandlers,
  ): ShortcutApplyResult {
    this.registry.unregisterAll();

    const registered: string[] = [];
    const failed: Array<{ action: string; accelerator: string; reason: string }> = [];

    const bindings: Array<{ action: string; accelerator: string; handler: () => void }> = [
      {
        action: 'toggleMute',
        accelerator: (config?.toggleMute ?? '').trim(),
        handler: handlers.onToggleMute,
      },
      {
        action: 'clearOverlay',
        accelerator: (config?.clearOverlay ?? '').trim(),
        handler: handlers.onClearOverlay,
      },
    ];

    for (const binding of bindings) {
      if (!binding.accelerator) continue;
      try {
        const ok = this.registry.register(binding.accelerator, binding.handler);
        if (ok) {
          registered.push(`${binding.action}:${binding.accelerator}`);
        } else {
          failed.push({
            action: binding.action,
            accelerator: binding.accelerator,
            reason: 'Accelerator already in use or rejected by OS',
          });
        }
      } catch (err) {
        failed.push({
          action: binding.action,
          accelerator: binding.accelerator,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { registered, failed };
  }

  public dispose(): void {
    this.registry.unregisterAll();
  }
}

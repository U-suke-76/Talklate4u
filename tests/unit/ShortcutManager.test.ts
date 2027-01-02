import { describe, expect, it, vi } from 'vitest';
import { ShortcutManager, type ShortcutRegistryLike } from '../../src/managers/ShortcutManager';

function createFakeRegistry(shouldFail: string[] = []): ShortcutRegistryLike & {
  bindings: Map<string, () => void>;
  unregisterAllCalls: number;
} {
  const bindings = new Map<string, () => void>();
  const registry = {
    bindings,
    unregisterAllCalls: 0,
    register(accelerator: string, callback: () => void): boolean {
      if (shouldFail.includes(accelerator)) return false;
      bindings.set(accelerator, callback);
      return true;
    },
    unregisterAll(): void {
      registry.unregisterAllCalls += 1;
      bindings.clear();
    },
  };
  return registry;
}

describe('ShortcutManager', () => {
  it('registers valid shortcuts, triggers handlers, and clears on dispose', () => {
    const registry = createFakeRegistry();
    const manager = new ShortcutManager(registry);
    const onToggleMute = vi.fn();
    const onClearOverlay = vi.fn();

    const res = manager.apply(
      { toggleMute: 'Ctrl+F8', clearOverlay: 'Ctrl+Shift+C' },
      { onToggleMute, onClearOverlay },
    );

    expect(res.registered).toEqual(['toggleMute:Ctrl+F8', 'clearOverlay:Ctrl+Shift+C']);
    expect(res.failed).toEqual([]);

    registry.bindings.get('Ctrl+F8')?.();
    registry.bindings.get('Ctrl+Shift+C')?.();
    expect(onToggleMute).toHaveBeenCalledTimes(1);
    expect(onClearOverlay).toHaveBeenCalledTimes(1);

    manager.dispose();
    expect(registry.bindings.size).toBe(0);
    expect(registry.unregisterAllCalls).toBe(2);
  });

  it('reports failed registrations without throwing', () => {
    const registry = createFakeRegistry(['BadKey']);
    const manager = new ShortcutManager(registry);

    const res = manager.apply(
      { toggleMute: 'BadKey', clearOverlay: '' },
      { onToggleMute: vi.fn(), onClearOverlay: vi.fn() },
    );

    expect(res.registered).toEqual([]);
    expect(res.failed).toHaveLength(1);
    expect(res.failed[0].action).toBe('toggleMute');
  });
});

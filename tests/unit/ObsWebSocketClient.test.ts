import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  buildObsAuthString,
  computeObsMuted,
  ObsWebSocketClient,
  type WebSocketLike,
} from '../../src/services/ObsWebSocketClient';
import type { ObsInputState, ObsSyncState } from '../../src/types/config';

class MockWebSocket implements WebSocketLike {
  public readyState = 1;
  public sent: Array<Record<string, unknown>> = [];
  private listeners = new Map<string, Array<(event: unknown) => void>>();

  public send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  public close(): void {
    this.readyState = 3;
    this.emit('close', {});
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  public emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  public emitMessage(payload: Record<string, unknown>): void {
    this.emit('message', { data: JSON.stringify(payload) });
  }
}

describe('buildObsAuthString', () => {
  it('computes the obs-websocket v5 SHA-256 auth string', () => {
    const expectedSecret = createHash('sha256').update('secret+salt').digest('base64');
    const expectedAuth = createHash('sha256').update(`${expectedSecret}challenge`).digest('base64');
    expect(buildObsAuthString('secret', '+salt', 'challenge')).toBe(expectedAuth);
  });
});

describe('computeObsMuted', () => {
  const inputs: ObsInputState[] = [
    { name: 'Condenser', kind: 'wasapi_input_capture', muted: true },
    { name: 'NVIDIA Broadcast', kind: 'wasapi_input_capture', muted: false },
  ];

  it('returns false when no watched inputs are configured or present', () => {
    expect(computeObsMuted(inputs, [], 'all-muted')).toBe(false);
    expect(computeObsMuted(inputs, ['Missing Mic'], 'any-muted')).toBe(false);
  });

  it('evaluates all-muted and any-muted across multiple mics', () => {
    expect(computeObsMuted(inputs, ['Condenser', 'NVIDIA Broadcast'], 'all-muted')).toBe(false);
    expect(computeObsMuted(inputs, ['Condenser', 'NVIDIA Broadcast'], 'any-muted')).toBe(true);
    expect(
      computeObsMuted(
        inputs.map((i) => ({ ...i, muted: true })),
        ['Condenser', 'NVIDIA Broadcast'],
        'all-muted',
      ),
    ).toBe(true);
  });
});

describe('ObsWebSocketClient', () => {
  it('authenticates, loads audio inputs, and updates mute state in real time', async () => {
    let activeSocket!: MockWebSocket;
    const states: ObsSyncState[] = [];

    const client = new ObsWebSocketClient({
      webSocketFactory: () => {
        activeSocket = new MockWebSocket();
        return activeSocket;
      },
      onStateChange: (s) => states.push(s),
    });

    client.configure({
      enabled: true,
      url: 'ws://127.0.0.1:4455',
      password: 'pw',
      watchedInputs: ['Condenser', 'Headset'],
      muteRule: 'all-muted',
    });

    // Op 0: Hello with authentication
    activeSocket.emitMessage({
      op: 0,
      d: { authentication: { salt: 's', challenge: 'c' } },
    });

    const identifyMsg = activeSocket.sent.at(-1);
    expect(identifyMsg?.op).toBe(1);
    expect((identifyMsg?.d as { authentication?: string }).authentication).toBe(
      buildObsAuthString('pw', 's', 'c'),
    );

    // Op 2: Identified -> GetInputList
    activeSocket.emitMessage({ op: 2, d: { negotiatedRpcVersion: 1 } });
    const listReq = activeSocket.sent.at(-1);
    const listReqId = (listReq?.d as { requestId: string }).requestId;
    expect((listReq?.d as { requestType: string }).requestType).toBe('GetInputList');

    activeSocket.emitMessage({
      op: 7,
      d: {
        requestId: listReqId,
        requestStatus: { result: true },
        responseData: {
          inputs: [
            { inputName: 'Condenser', inputKind: 'wasapi_input_capture' },
            { inputName: 'Headset', inputKind: 'wasapi_input_capture' },
            { inputName: 'Overlay', inputKind: 'browser_source' },
          ],
        },
      },
    });

    await vi.waitFor(() => {
      const muteReqs = activeSocket.sent.filter(
        (m) => m.op === 6 && (m.d as { requestType: string }).requestType === 'GetInputMute',
      );
      expect(muteReqs).toHaveLength(2);
    });

    for (const req of activeSocket.sent.filter(
      (m) => m.op === 6 && (m.d as { requestType: string }).requestType === 'GetInputMute',
    )) {
      const d = req.d as { requestId: string; requestData: { inputName: string } };
      activeSocket.emitMessage({
        op: 7,
        d: {
          requestId: d.requestId,
          requestStatus: { result: true },
          responseData: { inputMuted: d.requestData.inputName === 'Condenser' },
        },
      });
    }

    await vi.waitFor(() => {
      expect(client.getState().inputs).toHaveLength(2);
    });
    expect(client.getState().muted).toBe(false);

    // Real-time event: mute Headset -> both watched inputs now muted
    activeSocket.emitMessage({
      op: 5,
      d: {
        eventType: 'InputMuteStateChanged',
        eventData: { inputName: 'Headset', inputMuted: true },
      },
    });

    expect(client.getState().muted).toBe(true);
    client.stop();
  });
});

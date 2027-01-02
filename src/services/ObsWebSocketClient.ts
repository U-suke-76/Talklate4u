/**
 * Zero-dependency obs-websocket v5 client using Node.js global WebSocket and `node:crypto`.
 * Tracks audio input sources and their real-time mute states so multi-mic setups
 * (condenser mic, headset, NVIDIA Broadcast, etc.) stay synchronized with OBS.
 */

import { createHash } from 'node:crypto';
import type { ObsConfig, ObsInputState, ObsSyncState } from '../types/config';
import { DEFAULT_OBS_CONFIG } from '../types/config';

const OP_HELLO = 0;
const OP_IDENTIFY = 1;
const OP_IDENTIFIED = 2;
const OP_EVENT = 5;
const OP_REQUEST = 6;
const OP_REQUEST_RESPONSE = 7;

// EventSubscription::Inputs (1 << 3)
const EVENT_SUB_INPUTS = 8;

const RECONNECT_BASE_MS = 2_000;
const RECONNECT_MAX_MS = 30_000;

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
}

export interface ObsWebSocketClientOptions {
  webSocketFactory?: (url: string) => WebSocketLike;
  onStateChange?: (state: ObsSyncState) => void;
  onLog?: (message: string) => void;
}

interface ObsMessage {
  op: number;
  d?: Record<string, unknown>;
}

interface PendingRequest {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Computes the obs-websocket v5 authentication string:
 * base64(sha256(base64(sha256(password + salt)) + challenge))
 */
export function buildObsAuthString(password: string, salt: string, challenge: string): string {
  const secret = createHash('sha256')
    .update(password + salt)
    .digest('base64');
  return createHash('sha256')
    .update(secret + challenge)
    .digest('base64');
}

/**
 * Computes the effective muted state for watched OBS audio inputs.
 * Returns `false` when no watched inputs exist or none are currently present in OBS.
 */
export function computeObsMuted(
  inputs: ObsInputState[],
  watchedInputs: string[],
  rule: 'all-muted' | 'any-muted',
): boolean {
  if (!watchedInputs || watchedInputs.length === 0) {
    return false;
  }
  const watchedSet = new Set(watchedInputs);
  const targets = inputs.filter((item) => watchedSet.has(item.name));
  if (targets.length === 0) {
    return false;
  }
  if (rule === 'any-muted') {
    return targets.some((item) => item.muted);
  }
  return targets.every((item) => item.muted);
}

function isAudioInputKind(kind: string): boolean {
  const lower = kind.toLowerCase();
  return lower.includes('input_capture') || lower.includes('audio');
}

function extractMessageText(event: unknown): string {
  if (!event || typeof event !== 'object') return '';
  const data = (event as { data?: unknown }).data;
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf-8');
  return String(data ?? '');
}

function defaultWebSocketFactory(url: string): WebSocketLike {
  return new WebSocket(url) as unknown as WebSocketLike;
}

export class ObsWebSocketClient {
  private readonly wsFactory: (url: string) => WebSocketLike;
  private readonly onStateChange?: (state: ObsSyncState) => void;
  private readonly onLog?: (message: string) => void;

  private config: ObsConfig = { ...DEFAULT_OBS_CONFIG };
  private ws: WebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private isStopped = true;
  private reqSeq = 1;
  private pendingRequests = new Map<string, PendingRequest>();

  private state: ObsSyncState = {
    enabled: false,
    connected: false,
    muted: false,
    inputs: [],
  };

  constructor(options: ObsWebSocketClientOptions = {}) {
    this.wsFactory = options.webSocketFactory ?? defaultWebSocketFactory;
    this.onStateChange = options.onStateChange;
    this.onLog = options.onLog;
  }

  public getState(): ObsSyncState {
    return {
      ...this.state,
      inputs: this.state.inputs.map((item) => ({ ...item })),
    };
  }

  public configure(nextConfig?: Partial<ObsConfig>): void {
    const merged: ObsConfig = {
      ...DEFAULT_OBS_CONFIG,
      ...(nextConfig || {}),
      watchedInputs: [...(nextConfig?.watchedInputs ?? [])],
    };
    this.config = merged;
    this.state.enabled = merged.enabled;

    if (!merged.enabled) {
      this.stop();
      this.state = {
        enabled: false,
        connected: false,
        muted: false,
        inputs: [],
      };
      this.emitState();
      return;
    }

    this.state.muted = computeObsMuted(this.state.inputs, merged.watchedInputs, merged.muteRule);
    this.isStopped = false;
    this.reconnectAttempts = 0;
    this.cleanupSocket();
    this.connect();
    this.emitState();
  }

  public stop(): void {
    this.isStopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupSocket();
    this.state = {
      ...this.state,
      connected: false,
      muted: false,
    };
  }

  public async refreshInputs(): Promise<ObsInputState[]> {
    if (!this.ws || !this.state.connected) {
      return this.state.inputs.map((item) => ({ ...item }));
    }
    await this.loadInputsAndMutes();
    return this.state.inputs.map((item) => ({ ...item }));
  }

  public async testConnection(
    url: string,
    password: string,
  ): Promise<{ ok: boolean; inputs?: ObsInputState[]; error?: string }> {
    const targetUrl = (url || DEFAULT_OBS_CONFIG.url).trim();
    if (!targetUrl) {
      return { ok: false, error: 'OBS WebSocket URL is required' };
    }

    return new Promise((resolve) => {
      let settled = false;
      let tempWs: WebSocketLike | null = null;
      const tempPending = new Map<string, PendingRequest>();
      let tempSeq = 1;

      const finish = (result: { ok: boolean; inputs?: ObsInputState[]; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(overallTimer);
        for (const req of tempPending.values()) {
          clearTimeout(req.timer);
        }
        tempPending.clear();
        try {
          tempWs?.close();
        } catch {
          /* ignore */
        }
        resolve(result);
      };

      const overallTimer = setTimeout(() => {
        finish({ ok: false, error: 'Connection timed out' });
      }, 8_000);

      const sendTempRequest = (requestType: string, requestData?: Record<string, unknown>) =>
        new Promise<Record<string, unknown>>((reqResolve, reqReject) => {
          const requestId = `test-${tempSeq++}`;
          const timer = setTimeout(() => {
            tempPending.delete(requestId);
            reqReject(new Error(`Request timed out: ${requestType}`));
          }, 5_000);
          tempPending.set(requestId, { resolve: reqResolve, reject: reqReject, timer });
          tempWs?.send(
            JSON.stringify({
              op: OP_REQUEST,
              d: { requestType, requestId, ...(requestData ? { requestData } : {}) },
            }),
          );
        });

      try {
        tempWs = this.wsFactory(targetUrl);
      } catch (err) {
        finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
        return;
      }

      tempWs.addEventListener('message', (event) => {
        let msg: ObsMessage;
        try {
          msg = JSON.parse(extractMessageText(event)) as ObsMessage;
        } catch {
          return;
        }
        const d = msg.d ?? {};

        if (msg.op === OP_HELLO) {
          const auth = d.authentication as { salt?: string; challenge?: string } | undefined;
          const identifyData: Record<string, unknown> = {
            rpcVersion: 1,
            eventSubscriptions: 0,
          };
          if (auth?.salt && auth?.challenge) {
            if (!password) {
              finish({ ok: false, error: 'OBS WebSocket requires a password' });
              return;
            }
            identifyData.authentication = buildObsAuthString(password, auth.salt, auth.challenge);
          }
          tempWs?.send(JSON.stringify({ op: OP_IDENTIFY, d: identifyData }));
          return;
        }

        if (msg.op === OP_IDENTIFIED) {
          void (async () => {
            try {
              const inputs = await this.fetchAudioInputs(sendTempRequest);
              finish({ ok: true, inputs });
            } catch (err) {
              finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
            }
          })();
          return;
        }

        if (msg.op === OP_REQUEST_RESPONSE) {
          const requestId = typeof d.requestId === 'string' ? d.requestId : '';
          const pending = tempPending.get(requestId);
          if (!pending) return;
          tempPending.delete(requestId);
          clearTimeout(pending.timer);
          const status = d.requestStatus as { result?: boolean; comment?: string } | undefined;
          if (status?.result === false) {
            pending.reject(new Error(status.comment || 'OBS request failed'));
          } else {
            pending.resolve((d.responseData as Record<string, unknown>) ?? {});
          }
        }
      });

      tempWs.addEventListener('error', () => {
        finish({ ok: false, error: `Failed to connect to ${targetUrl}` });
      });

      tempWs.addEventListener('close', (event) => {
        const reason =
          event && typeof event === 'object' && 'reason' in event
            ? String((event as { reason?: unknown }).reason || '')
            : '';
        finish({ ok: false, error: reason || 'Connection closed by OBS' });
      });
    });
  }

  private emitState(): void {
    this.onStateChange?.(this.getState());
  }

  private cleanupSocket(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const req of this.pendingRequests.values()) {
      clearTimeout(req.timer);
      req.reject(new Error('OBS WebSocket closed'));
    }
    this.pendingRequests.clear();

    if (this.ws) {
      const oldWs = this.ws;
      this.ws = null;
      try {
        oldWs.close();
      } catch {
        /* ignore */
      }
    }
  }

  private connect(): void {
    if (this.isStopped || !this.config.enabled) return;

    const url = (this.config.url || DEFAULT_OBS_CONFIG.url).trim();
    let socket: WebSocketLike;
    try {
      socket = this.wsFactory(url);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state = { ...this.state, connected: false, error: msg };
      this.emitState();
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.addEventListener('message', (event) => {
      if (this.ws !== socket) return;
      this.handleMessage(extractMessageText(event));
    });

    socket.addEventListener('error', () => {
      if (this.ws !== socket) return;
      this.state = {
        ...this.state,
        connected: false,
        error: `Failed to connect to ${url}`,
      };
      this.emitState();
    });

    socket.addEventListener('close', () => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.state = {
        ...this.state,
        connected: false,
        muted: false,
      };
      this.emitState();
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.isStopped || !this.config.enabled || this.reconnectTimer) return;
    const delay = Math.min(
      RECONNECT_MAX_MS,
      RECONNECT_BASE_MS * Math.pow(2, this.reconnectAttempts),
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private sendRequest(
    requestType: string,
    requestData?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (!this.ws) {
        reject(new Error('OBS WebSocket is not connected'));
        return;
      }
      const requestId = `obs-${this.reqSeq++}`;
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error(`OBS request timed out: ${requestType}`));
      }, 5_000);
      this.pendingRequests.set(requestId, { resolve, reject, timer });
      this.ws.send(
        JSON.stringify({
          op: OP_REQUEST,
          d: { requestType, requestId, ...(requestData ? { requestData } : {}) },
        }),
      );
    });
  }

  private handleMessage(rawText: string): void {
    let msg: ObsMessage;
    try {
      msg = JSON.parse(rawText) as ObsMessage;
    } catch {
      return;
    }

    const d = msg.d ?? {};

    if (msg.op === OP_HELLO) {
      const auth = d.authentication as { salt?: string; challenge?: string } | undefined;
      const identifyData: Record<string, unknown> = {
        rpcVersion: 1,
        eventSubscriptions: EVENT_SUB_INPUTS,
      };
      if (auth?.salt && auth?.challenge) {
        if (!this.config.password) {
          this.state = {
            ...this.state,
            connected: false,
            error: 'OBS WebSocket requires a password',
          };
          this.emitState();
          return;
        }
        identifyData.authentication = buildObsAuthString(
          this.config.password,
          auth.salt,
          auth.challenge,
        );
      }
      this.ws?.send(JSON.stringify({ op: OP_IDENTIFY, d: identifyData }));
      return;
    }

    if (msg.op === OP_IDENTIFIED) {
      this.reconnectAttempts = 0;
      this.state = {
        ...this.state,
        connected: true,
        error: undefined,
      };
      this.onLog?.('[OBS] Connected to obs-websocket v5');
      void this.loadInputsAndMutes();
      return;
    }

    if (msg.op === OP_REQUEST_RESPONSE) {
      const requestId = typeof d.requestId === 'string' ? d.requestId : '';
      const pending = this.pendingRequests.get(requestId);
      if (!pending) return;
      this.pendingRequests.delete(requestId);
      clearTimeout(pending.timer);
      const status = d.requestStatus as { result?: boolean; comment?: string } | undefined;
      if (status?.result === false) {
        pending.reject(new Error(status.comment || 'OBS request failed'));
      } else {
        pending.resolve((d.responseData as Record<string, unknown>) ?? {});
      }
      return;
    }

    if (msg.op === OP_EVENT) {
      this.handleEvent(d);
    }
  }

  private handleEvent(d: Record<string, unknown>): void {
    const eventType = typeof d.eventType === 'string' ? d.eventType : '';
    const eventData = (d.eventData as Record<string, unknown>) ?? {};

    if (eventType === 'InputMuteStateChanged') {
      const inputName = typeof eventData.inputName === 'string' ? eventData.inputName : '';
      const inputMuted = Boolean(eventData.inputMuted);
      if (!inputName) return;

      const updated = this.state.inputs.map((item) =>
        item.name === inputName ? { ...item, muted: inputMuted } : item,
      );
      this.state = {
        ...this.state,
        inputs: updated,
        muted: computeObsMuted(updated, this.config.watchedInputs, this.config.muteRule),
      };
      this.emitState();
      return;
    }

    if (
      eventType === 'InputCreated' ||
      eventType === 'InputRemoved' ||
      eventType === 'InputNameChanged'
    ) {
      void this.loadInputsAndMutes();
    }
  }

  private async fetchAudioInputs(
    requester: (
      requestType: string,
      requestData?: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>,
  ): Promise<ObsInputState[]> {
    const listRes = await requester('GetInputList');
    const rawInputs = Array.isArray(listRes.inputs)
      ? (listRes.inputs as Array<{ inputName?: string; inputKind?: string }>)
      : [];

    const audioCandidates = rawInputs.filter(
      (item) => item.inputName && isAudioInputKind(item.inputKind || ''),
    );
    const selected = audioCandidates.length > 0 ? audioCandidates : rawInputs;

    const results = await Promise.all(
      selected
        .filter((item): item is { inputName: string; inputKind?: string } =>
          Boolean(item.inputName),
        )
        .map(async (item) => {
          try {
            const muteRes = await requester('GetInputMute', { inputName: item.inputName });
            return {
              name: item.inputName,
              kind: item.inputKind || 'unknown',
              muted: Boolean(muteRes.inputMuted),
            };
          } catch {
            return null;
          }
        }),
    );

    return results
      .filter((item): item is ObsInputState => item !== null)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private async loadInputsAndMutes(): Promise<void> {
    try {
      const inputs = await this.fetchAudioInputs((type, data) => this.sendRequest(type, data));
      this.state = {
        ...this.state,
        connected: true,
        inputs,
        muted: computeObsMuted(inputs, this.config.watchedInputs, this.config.muteRule),
        error: undefined,
      };
      this.emitState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state = { ...this.state, error: msg };
      this.emitState();
    }
  }
}

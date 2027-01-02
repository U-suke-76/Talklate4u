import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { OverlayServer } from '../../src/server/OverlayServer';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to acquire free port')));
        return;
      }
      const port = addr.port;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on('error', reject);
  });
}

function httpGet(port: number, urlPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get({ hostname: '127.0.0.1', port, path: urlPath }, (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      })
      .on('error', reject);
  });
}

describe('OverlayServer', () => {
  let tmpDir: string;
  let overlay: OverlayServer | null = null;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'talklate4u-overlay-'));
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<h1>Overlay OK</h1>');
  });

  afterEach(() => {
    overlay?.stop();
    overlay = null;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('starts, serves static assets, restarts on a new port, and stops cleanly', async () => {
    const port1 = await getFreePort();
    const port2 = await getFreePort();

    overlay = new OverlayServer(port1);
    await overlay.start(tmpDir, { fontSize: 20 });

    expect(overlay.isRunning()).toBe(true);
    expect(overlay.getPort()).toBe(port1);

    const res1 = await httpGet(port1, '/index.html');
    expect(res1.status).toBe(200);
    expect(res1.body).toContain('Overlay OK');

    await overlay.restart(port2);
    expect(overlay.isRunning()).toBe(true);
    expect(overlay.getPort()).toBe(port2);

    const res2 = await httpGet(port2, '/index.html');
    expect(res2.status).toBe(200);
    expect(res2.body).toContain('Overlay OK');

    overlay.stop();
    expect(overlay.isRunning()).toBe(false);
  });

  it('reports port conflicts via onError callback without crashing', async () => {
    const port = await getFreePort();
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(port, () => resolve()));

    try {
      const onError = vi.fn();
      overlay = new OverlayServer(port);
      await overlay.start(tmpDir, {}, onError);

      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0][0].message).toContain('EADDRINUSE');
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it('broadcasts translation_clear when clear() is called', () => {
    overlay = new OverlayServer(0);
    const spy = vi.spyOn(overlay, 'broadcast');
    overlay.clear();
    expect(spy).toHaveBeenCalledWith('translation_clear', {});
  });
});

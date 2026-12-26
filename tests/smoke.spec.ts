import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const MOCK_TRANSLATION = 'スモーク翻訳結果';
const MOCK_API_KEY = 'sk-smoke-test-key';

interface RecordedChatRequest {
  stream?: boolean;
  model?: string;
  messages?: Array<{ role: string; content: string }>;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to acquire free TCP port')));
        return;
      }
      const port = addr.port;
      server.close(() => resolve(port));
    });
  });
}

function startMockOpenAiServer(recordedRequests: RecordedChatRequest[]): Promise<{
  server: http.Server;
  port: number;
}> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url?.endsWith('/chat/completions')) {
        let rawBody = '';
        req.setEncoding('utf8');
        req.on('data', (chunk) => {
          rawBody += chunk;
        });
        req.on('end', () => {
          let parsed: RecordedChatRequest = {};
          try {
            parsed = JSON.parse(rawBody) as RecordedChatRequest;
          } catch {
            // Keep empty record on invalid JSON
          }
          recordedRequests.push(parsed);

          if (parsed.stream) {
            res.writeHead(200, {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache',
              Connection: 'keep-alive',
            });
            const chunk = {
              id: 'chatcmpl-smoke',
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model: parsed.model || 'smoke-mock-model',
              choices: [
                {
                  index: 0,
                  delta: { content: MOCK_TRANSLATION },
                  finish_reason: null,
                },
              ],
            };
            res.write(`data: ${JSON.stringify(chunk)}\n\n`);
            const doneChunk = {
              id: 'chatcmpl-smoke',
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model: parsed.model || 'smoke-mock-model',
              choices: [
                {
                  index: 0,
                  delta: {},
                  finish_reason: 'stop',
                },
              ],
            };
            res.write(`data: ${JSON.stringify(doneChunk)}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }

          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-smoke',
              object: 'chat.completion',
              created: Math.floor(Date.now() / 1000),
              model: parsed.model || 'smoke-mock-model',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: MOCK_TRANSLATION },
                  finish_reason: 'stop',
                },
              ],
            }),
          );
        });
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Not found' } }));
    });

    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to start mock OpenAI server')));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}

test.describe.serial('Talklate4u major feature smoke test', () => {
  let tmpDir: string;
  let overlayPort: number;
  let mockServer: http.Server;
  let app: ElectronApplication;
  let mainWindow: Page;
  let overlayPage: Page | null = null;
  const recordedRequests: RecordedChatRequest[] = [];
  const mainPageErrors: Error[] = [];

  test.beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'talklate4u-smoke-'));
    overlayPort = await getFreePort();
    const mock = await startMockOpenAiServer(recordedRequests);
    mockServer = mock.server;

    const configPath = path.join(tmpDir, 'config.smoke.json');
    const smokeConfig = {
      whisper: {
        provider: 'openai',
        apiKey: '',
        model: 'ggml-base.bin',
        language: 'auto',
        serverPort: 18081,
        fallbackToSenseVoice: false,
      },
      llm: {
        provider: 'openai',
        apiKey: MOCK_API_KEY,
        model: 'smoke-mock-model',
        baseUrl: `http://127.0.0.1:${mock.port}/v1`,
        groqModels: [],
        fallbackToPlamoLocal: false,
      },
      translation: {
        targetLang: 'ja',
      },
      app: {
        defaultMicName: '',
      },
      vad: {
        silenceDurationMs: 250,
        positiveSpeechThreshold: 0.5,
        negativeSpeechThreshold: 0.35,
        minSpeechMs: 500,
      },
      glossary: [],
      glossaryPacks: [],
      obs: {
        host: '127.0.0.1',
        port: 4455,
        password: '',
        sourceName: 'Subtitle',
        autoConnect: false,
        historySize: 20,
      },
      overlay: {
        port: overlayPort,
      },
    };
    fs.writeFileSync(configPath, JSON.stringify(smokeConfig, null, 2), 'utf-8');

    const isPackaged = process.env.E2E_PACKAGED === '1';
    if (isPackaged) {
      const packagedRoot = path.join(projectRoot, 'out', 'Talklate4u-win32-x64');
      const packagedExe = path.join(packagedRoot, 'Talklate4u.exe');
      const packagedAppDir = path.join(packagedRoot, 'resources', 'app');
      if (!fs.existsSync(packagedExe) || !fs.existsSync(packagedAppDir)) {
        throw new Error(`Packaged app not found at ${packagedRoot}. Run "npm run package" first.`);
      }
      // Note: Talklate4u.exe enables Fuse EnableNodeCliInspectArguments=false, so Playwright
      // cannot attach --inspect=0 directly to the fused binary. We launch the packaged
      // resources/app directory with Electron to verify production bundles and prod node_modules.
      const packagedResourcesDir = path.join(packagedRoot, 'resources');
      app = await electron.launch({
        args: [packagedAppDir, `--config=${configPath}`],
        cwd: packagedResourcesDir,
        env: { ...process.env, NODE_ENV: 'production' },
      });
    } else {
      app = await electron.launch({
        args: [projectRoot, `--config=${configPath}`],
        cwd: projectRoot,
        env: { ...process.env, NODE_ENV: 'development' },
      });
    }

    app.process().stdout?.on('data', (data) => console.log(`[Main STDOUT]: ${data}`));
    app.process().stderr?.on('data', (data) => console.log(`[Main STDERR]: ${data}`));

    mainWindow = await app.firstWindow();
    mainWindow.on('pageerror', (err) => {
      mainPageErrors.push(err);
    });
    await mainWindow.waitForLoadState('domcontentloaded');
  });

  test.afterAll(async () => {
    if (overlayPage && !overlayPage.isClosed()) {
      await overlayPage.close().catch(() => undefined);
    }
    if (app) {
      await app.close().catch(() => undefined);
    }
    if (mockServer) {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('launches main window and starts overlay server without page errors', async () => {
    await expect(mainWindow.getByRole('heading', { name: 'Talklate4u' })).toBeVisible({
      timeout: 15000,
    });
    await expect(mainWindow.getByText('Overlay Ready')).toBeVisible({ timeout: 15000 });
    await expect(mainWindow.getByRole('button', { name: /Settings/ })).toBeVisible();

    const status = await mainWindow.evaluate(() => window.electronAPI.checkOverlayStatus());
    expect(status).toEqual({ success: true, port: overlayPort });
    expect(mainPageErrors).toEqual([]);
  });

  test('imports ZIP glossary pack via Settings modal and persists config', async () => {
    await mainWindow.getByRole('button', { name: /Settings/ }).click();
    await expect(mainWindow.getByRole('heading', { name: 'Settings' })).toBeVisible();

    await mainWindow.getByRole('tab', { name: 'Glossary' }).click();

    const tsvContent = 'pos\tja\ten\nNoun\tスモーク語\tSmokeTerm\n';
    const zipBytes = zipSync({
      'smoke_pack.tsv': strToU8(tsvContent),
    });

    const fileInput = mainWindow.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: 'smoke_pack.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(zipBytes),
    });

    await expect(mainWindow.getByText('smoke_pack')).toBeVisible({ timeout: 10000 });

    await mainWindow.getByRole('button', { name: 'Save & Restart' }).click();
    await expect(mainWindow.getByRole('heading', { name: 'Settings' })).toBeHidden({
      timeout: 10000,
    });

    const loaded = await mainWindow.evaluate(() => window.electronAPI.loadConfig());
    expect(loaded.llm.apiKey).toBe(MOCK_API_KEY);
    const pack = loaded.glossaryPacks?.find((p) => p.name === 'smoke_pack');
    expect(pack).toBeDefined();
    expect(pack?.rowCount).toBeGreaterThanOrEqual(1);
    expect(mainPageErrors).toEqual([]);
  });

  test('runs translation pipeline with glossary and broadcasts to OBS overlay', async ({
    browser,
  }) => {
    overlayPage = await browser.newPage();
    const overlayErrors: Error[] = [];
    overlayPage.on('pageerror', (err) => {
      overlayErrors.push(err);
    });

    const connectedPromise = overlayPage.waitForEvent('console', {
      predicate: (msg) => msg.text().includes('Connected to Overlay Server'),
      timeout: 15000,
    });

    await overlayPage.goto(`http://127.0.0.1:${overlayPort}/`);
    await expect(overlayPage).toHaveTitle('Translation Overlay');
    await expect(overlayPage.locator('#container')).toBeAttached();
    await connectedPromise;

    const sourceText = 'Hello SmokeTerm world';
    const translated = await mainWindow.evaluate(
      (text) => window.electronAPI.translateText(text, 'en', 1),
      sourceText,
    );
    expect(translated.error).toBeUndefined();
    expect(translated.text).toContain(MOCK_TRANSLATION);

    expect(recordedRequests.length).toBeGreaterThanOrEqual(1);
    const lastRequest = recordedRequests[recordedRequests.length - 1];
    const combinedMessages = (lastRequest.messages || []).map((m) => m.content).join('\n');
    expect(combinedMessages).toContain('SmokeTerm');
    expect(combinedMessages).toContain('スモーク語');

    const container = overlayPage.locator('#container');
    await expect(container).toContainText(sourceText, { timeout: 10000 });
    await expect(container).toContainText(MOCK_TRANSLATION, { timeout: 10000 });

    expect(overlayErrors).toEqual([]);
    expect(mainPageErrors).toEqual([]);
  });
});

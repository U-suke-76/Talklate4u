import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';

const mockGet = vi.fn();

vi.mock('axios', () => ({
  default: {
    get: (...args: unknown[]) => mockGet(...args),
  },
}));

import { downloadFileWithProgress } from '../../src/utils/FileDownloader';

describe('downloadFileWithProgress', () => {
  let tmpDir: string;

  beforeEach(() => {
    vi.clearAllMocks();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'talklate4u-dl-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('downloads via .part file, reports progress, and renames atomically to destPath', async () => {
    const stream = new PassThrough();
    mockGet.mockResolvedValueOnce({
      data: stream,
      headers: { 'content-length': '10' },
    });

    const destPath = path.join(tmpDir, 'model.bin');
    const progress: Array<{ msg: string; pct: number }> = [];

    const dlPromise = downloadFileWithProgress({
      url: 'https://example.com/model.bin',
      destPath,
      label: 'TestModel',
      onProgress: (msg, pct) => progress.push({ msg, pct }),
    });

    stream.write(Buffer.from('hello'));
    stream.write(Buffer.from('world'));
    stream.end();

    await dlPromise;

    expect(fs.existsSync(destPath)).toBe(true);
    expect(fs.existsSync(`${destPath}.part`)).toBe(false);
    expect(fs.readFileSync(destPath, 'utf-8')).toBe('helloworld');
    expect(progress).toEqual([
      { msg: 'Downloading TestModel: 50%', pct: 50 },
      { msg: 'Downloading TestModel: 100%', pct: 100 },
    ]);
  });

  it('overwrites an existing destination file', async () => {
    const destPath = path.join(tmpDir, 'existing.bin');
    fs.writeFileSync(destPath, 'old-data');

    const stream = new PassThrough();
    mockGet.mockResolvedValueOnce({
      data: stream,
      headers: { 'content-length': '8' },
    });

    const dlPromise = downloadFileWithProgress({
      url: 'https://example.com/existing.bin',
      destPath,
      label: 'Existing',
    });

    stream.end(Buffer.from('new-data'));
    await dlPromise;

    expect(fs.readFileSync(destPath, 'utf-8')).toBe('new-data');
    expect(fs.existsSync(`${destPath}.part`)).toBe(false);
  });

  it('rejects and removes .part file when the download stream emits an error', async () => {
    const stream = new PassThrough();
    mockGet.mockResolvedValueOnce({
      data: stream,
      headers: { 'content-length': '100' },
    });

    const destPath = path.join(tmpDir, 'broken.bin');
    const dlPromise = downloadFileWithProgress({
      url: 'https://example.com/broken.bin',
      destPath,
      label: 'Broken',
    });

    stream.write(Buffer.from('partial'));
    setImmediate(() => {
      stream.destroy(new Error('Network connection reset'));
    });

    await expect(dlPromise).rejects.toThrow('Network connection reset');
    expect(fs.existsSync(destPath)).toBe(false);
    expect(fs.existsSync(`${destPath}.part`)).toBe(false);
  });
});

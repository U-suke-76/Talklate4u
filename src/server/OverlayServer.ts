import express from 'express';
import { Server as HttpServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import type { OverlayStyles } from '../types/config';

export class OverlayServer {
  private app: express.Express;
  private httpServer: HttpServer | null = null;
  private io: SocketIOServer | null = null;
  private port: number;
  private currentStyles: Partial<OverlayStyles> = {};
  private staticPath: string | null = null;
  private onError?: (err: Error) => void;

  constructor(port = 3000) {
    this.app = express();
    this.port = port;
  }

  start(
    staticPath: string,
    initialStyles: Partial<OverlayStyles> = {},
    onError?: (err: Error) => void,
  ): Promise<void> {
    this.staticPath = staticPath;
    this.currentStyles = initialStyles;
    this.onError = onError;

    // Recreate Express app to avoid accumulating duplicate static middleware on restart
    this.app = express();
    this.app.use(express.static(staticPath));

    this.httpServer = new HttpServer(this.app);
    this.io = new SocketIOServer(this.httpServer, {
      cors: {
        origin: '*',
        methods: ['GET', 'POST'],
      },
    });

    this.io.on('connection', (socket) => {
      console.log('[Overlay] Client connected:', socket.id);
      // Send current styles immediately upon connection
      socket.emit('initial_style', this.currentStyles);

      socket.on('disconnect', () => {
        console.log('[Overlay] Client disconnected:', socket.id);
      });
    });

    const server = this.httpServer;
    return new Promise<void>((resolve) => {
      let settled = false;
      const settle = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      server.on('error', (err) => {
        console.error('[Overlay] Server error:', err);
        this.onError?.(err);
        settle();
      });

      server.listen(this.port, () => {
        console.log(`[Overlay] Server running at http://localhost:${this.port}`);
        settle();
      });
    });
  }

  async restart(newPort: number): Promise<void> {
    if (!this.staticPath) {
      this.port = newPort;
      return;
    }

    const oldIo = this.io;
    const oldHttp = this.httpServer;
    this.io = null;
    this.httpServer = null;

    if (oldIo) {
      await new Promise<void>((resolve) => {
        oldIo.close(() => resolve());
      });
    }
    if (oldHttp && oldHttp.listening) {
      oldHttp.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        oldHttp.close(() => resolve());
      });
    }

    this.port = newPort;
    await this.start(this.staticPath, this.currentStyles, this.onError);
  }

  updateStyles(styles: Partial<OverlayStyles>) {
    this.currentStyles = styles;
    this.broadcast('style_update', styles);
  }

  clear() {
    this.broadcast('translation_clear', {});
  }

  stop() {
    if (this.io) {
      this.io.close();
      this.io = null;
    }
    if (this.httpServer) {
      this.httpServer.closeAllConnections?.();
      this.httpServer.close();
      this.httpServer = null;
    }
    console.log('[Overlay] Server stopped');
  }

  broadcast<T>(event: string, data: T) {
    if (this.io) {
      this.io.emit(event, data);
    }
  }

  isRunning(): boolean {
    return this.httpServer !== null && this.httpServer.listening;
  }

  getPort(): number {
    return this.port;
  }
}

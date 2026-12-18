import { spawn, type ChildProcess } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DbContext } from '../db/index.js';
import { getSettings } from '../services/settings.js';

const testSchema = z.object({
  url: z.string().max(1024).optional(),
});

const BOUNDARY = 'partdeskframe';
const MAX_CONCURRENT_STREAMS = 3;
const ALLOWED_ZOOMS = new Set([1, 1.5, 2, 3, 4]);

function validateRtspUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s || s.length > 1024) return null;
  if (/[\r\n\0]/.test(s)) return null;
  if (!/^rtsps?:\/\/.+/i.test(s)) return null;
  return s;
}

function parseZoom(raw: unknown): number {
  const n = Number(raw);
  return ALLOWED_ZOOMS.has(n) ? n : 1;
}

function buildVideoFilter(zoom: number, fps?: number, hq = false): string {
  const parts: string[] = [];
  if (zoom > 1) {
    parts.push(`crop=iw/${zoom}:ih/${zoom}:(iw-iw/${zoom})/2:(ih-ih/${zoom})/2`);
    if (!hq) {
      parts.push(`scale='min(1280,iw)':-2:flags=lanczos`);
    }
    parts.push('unsharp=5:5:0.8:3:3:0.4');
  } else if (!hq) {
    parts.push(`scale='min(1920,iw)':-2:flags=fast_bilinear`);
  }
  if (fps) {
    parts.push(`fps=${fps}`);
  }
  return parts.join(',');
}

function formatFfmpegError(stderr: string, timedOut: boolean, enoent: boolean): string {
  if (enoent) return '服务端未安装 ffmpeg，请检查 Docker 镜像或本机环境';
  if (timedOut) return 'RTSP 连接超时，请检查摄像机 IP、端口与网络连通性';
  const low = stderr.toLowerCase();
  if (low.includes('401') || low.includes('unauthorized')) return 'RTSP 账号或密码错误 (401)';
  if (low.includes('404') || low.includes('not found')) return 'RTSP 流路径不存在 (404)，请核对通道地址';
  if (low.includes('connection refused')) return '连接被拒绝，请确认摄像机已开启 RTSP 服务及端口正确';
  if (low.includes('no route to host') || low.includes('network is unreachable')) {
    return '无法路由到该摄像机 IP，请确认与 NAS 在同一局域网';
  }
  const lastLine = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .pop();
  return lastLine ? `拉流失败：${lastLine.slice(0, 140)}` : 'RTSP 拉流失败，请检查地址是否正确';
}

function captureSnapshot(
  url: string,
  zoom = 1,
  timeoutMs = 10000,
  hq = false
): Promise<{ buf: Buffer; latencyMs: number }> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const vf = buildVideoFilter(zoom, undefined, hq);
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-rtsp_transport',
      'tcp',
      '-fflags',
      '+nobuffer+discardcorrupt',
      '-flags',
      'low_delay',
      '-avioflags',
      'direct',
      '-max_delay',
      '10000',
      '-reorder_queue_size',
      '0',
      '-analyzeduration',
      '10000',
      '-probesize',
      '32768',
      '-threads',
      '1',
      '-i',
      url,
      '-an',
      '-frames:v',
      '1',
      ...(vf ? ['-vf', vf] : []),
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      '-q:v',
      '2',
      'pipe:1',
    ];

    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, timeoutMs);

    proc.stdout.on('data', (d: Buffer) => chunks.push(d));
    proc.stderr.on('data', (d: Buffer) => {
      if (stderr.length < 2000) stderr += d.toString('utf8');
    });

    proc.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(formatFfmpegError(err.message, false, err.code === 'ENOENT')));
    });

    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      if (code === 0 && buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8) {
        resolve({ buf, latencyMs: Date.now() - start });
      } else {
        reject(new Error(formatFfmpegError(stderr, timedOut, false)));
      }
    });
  });
}

export function registerRtspRoutes(app: FastifyInstance, ctx: DbContext) {
  const activeProcs = new Set<ChildProcess>();

  const killProc = (proc: ChildProcess) => {
    activeProcs.delete(proc);
    if (!proc.killed) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  };

  app.addHook('onClose', () => {
    for (const p of Array.from(activeProcs)) {
      killProc(p);
    }
  });

  // Test RTSP connectivity & return a single preview frame
  app.post('/api/v1/rtsp/test', async (req, reply) => {
    const parsed = testSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '参数无效' } });
    }
    const rawUrl = parsed.data.url?.trim() || getSettings(ctx).rtspUrl;
    const url = validateRtspUrl(rawUrl);
    if (!url) {
      return reply.code(400).send({
        error: { code: 'INVALID_RTSP_URL', message: '请输入有效的 rtsp:// 或 rtsps:// 地址' },
      });
    }

    try {
      const { buf, latencyMs } = await captureSnapshot(url, 1, 10000);
      return {
        ok: true,
        latencyMs,
        snapshotDataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
      };
    } catch (e) {
      return reply.code(400).send({
        error: { code: 'RTSP_CONNECT_FAILED', message: (e as Error).message },
      });
    }
  });

  // Single JPEG snapshot (uses saved rtspUrl)
  app.get('/api/v1/rtsp/snapshot.jpg', async (req, reply) => {
    const settings = getSettings(ctx);
    const url = validateRtspUrl(settings.rtspUrl);
    if (!url) {
      return reply.code(400).send({
        error: { code: 'RTSP_NOT_CONFIGURED', message: '未配置有效的 RTSP 地址' },
      });
    }
    const q = (req.query || {}) as { zoom?: string; hq?: string };
    const zoom = parseZoom(q.zoom);
    const hq = q.hq === '1' || q.hq === 'true';

    try {
      const { buf } = await captureSnapshot(url, zoom, 8000, hq);
      return reply
        .header('Content-Type', 'image/jpeg')
        .header('Cache-Control', 'no-cache, no-store, must-revalidate')
        .send(buf);
    } catch (e) {
      return reply.code(502).send({
        error: { code: 'RTSP_SNAPSHOT_FAILED', message: (e as Error).message },
      });
    }
  });

  // Real-time MJPEG stream over HTTP/HTTPS (spawns ffmpeg on demand, kills immediately on disconnect)
  app.get('/api/v1/rtsp/stream', async (req, reply) => {
    const settings = getSettings(ctx);
    if (!settings.rtspEnabled) {
      return reply.code(400).send({
        error: { code: 'RTSP_DISABLED', message: '请先在设置中启用 RTSP 摄像机扫码' },
      });
    }
    const url = validateRtspUrl(settings.rtspUrl);
    if (!url) {
      return reply.code(400).send({
        error: { code: 'RTSP_NOT_CONFIGURED', message: '未配置有效的 RTSP 地址' },
      });
    }

    const q = (req.query || {}) as { zoom?: string };
    const zoom = parseZoom(q.zoom);

    // Prevent runaway ffmpeg accumulation across stale connections
    while (activeProcs.size >= MAX_CONCURRENT_STREAMS) {
      const oldest = activeProcs.values().next().value;
      if (oldest) killProc(oldest);
      else break;
    }

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      Connection: 'close',
      'X-Accel-Buffering': 'no',
    });

    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-rtsp_transport',
      'tcp',
      '-fflags',
      '+nobuffer+discardcorrupt',
      '-flags',
      'low_delay',
      '-avioflags',
      'direct',
      '-max_delay',
      '10000',
      '-reorder_queue_size',
      '0',
      '-analyzeduration',
      '10000',
      '-probesize',
      '32768',
      '-threads',
      '1',
      '-i',
      url,
      '-an',
      '-vf',
      buildVideoFilter(zoom, 10),
      '-f',
      'mjpeg',
      '-q:v',
      '2',
      '-flush_packets',
      '1',
      'pipe:1',
    ];

    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    activeProcs.add(proc);

    let carry: Buffer = Buffer.alloc(0);
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      killProc(proc);
      if (!res.writableEnded) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    };

    req.raw.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    proc.stdout.on('data', (chunk: Buffer) => {
      if (closed) return;
      carry = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;

      // Guard buffer size against malformed input
      if (carry.length > 4 * 1024 * 1024) {
        carry = Buffer.alloc(0);
        return;
      }

      while (true) {
        const soi = carry.indexOf(Buffer.from([0xff, 0xd8]));
        if (soi === -1) {
          carry = Buffer.alloc(0);
          break;
        }
        if (soi > 0) {
          carry = carry.subarray(soi);
        }
        const eoi = carry.indexOf(Buffer.from([0xff, 0xd9]), 2);
        if (eoi === -1) break;

        const frame = carry.subarray(0, eoi + 2);
        carry = carry.subarray(eoi + 2);

        // Drop frame immediately if client socket has queued bytes to keep latency minimal
        if (res.writableLength < 64 * 1024 && !res.writableEnded) {
          try {
            res.write(
              `--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`
            );
            res.write(frame);
            res.write('\r\n');
          } catch {
            cleanup();
            break;
          }
        }
      }
    });

    proc.on('error', cleanup);
    proc.on('close', cleanup);
  });
}

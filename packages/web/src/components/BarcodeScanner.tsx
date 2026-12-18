import { useEffect, useId, useRef, useState } from 'react';
import { Html5Qrcode, type CameraDevice } from 'html5-qrcode';
import jsQR from 'jsqr';
import { Camera, CameraOff, ImageUp, RefreshCw, Search, Video, VideoOff } from 'lucide-react';

interface BarcodeScannerProps {
  onDecoded: (text: string) => void;
  onSearchSubmit: (text: string) => void;
  loading?: boolean;
  rtspEnabled?: boolean;
}

type NativeBarcodeDetector = {
  detect: (source: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
};

function formatCameraError(err: unknown): string {
  const raw =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? `${err.name ? `${err.name}: ` : ''}${err.message}`
        : String(err ?? '');
  const low = raw.toLowerCase();
  if (low.includes('notallowed') || low.includes('permission denied')) {
    return '浏览器未授予摄像头权限，请点击地址栏左侧检查相机权限（并确认系统隐私允许浏览器访问相机）';
  }
  if (low.includes('notfound') || low.includes('requested device not found') || low.includes('no camera')) {
    return '未检测到可用摄像头，如刚开启 OBS 虚拟摄像机请刷新或重启浏览器后重试';
  }
  if (low.includes('notreadable') || low.includes('track start') || low.includes('in use')) {
    return '摄像头正被其他程序占用，或虚拟摄像机尚未输出画面';
  }
  if (low.includes('overconstrained')) {
    return '当前镜头不支持请求的分辨率参数，请切换其他镜头重试';
  }
  return raw ? `镜头启动失败：${raw}` : '镜头启动失败，请检查摄像头权限或切换镜头';
}

export function BarcodeScanner({
  onDecoded,
  onSearchSubmit,
  loading,
  rtspEnabled = false,
}: BarcodeScannerProps) {
  const domId = useId().replace(/:/g, '');
  const readerId = `qr-reader-${domId}`;
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const rtspImgRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastScanRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const onDecodedRef = useRef(onDecoded);
  onDecodedRef.current = onDecoded;

  const [cameraActive, setCameraActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [cameras, setCameras] = useState<CameraDevice[]>([]);
  const [selectedCamId, setSelectedCamId] = useState('');
  const [cameraErr, setCameraErr] = useState('');
  const [codeInput, setCodeInput] = useState('');

  // RTSP live camera state
  const [rtspActive, setRtspActive] = useState(false);
  const [rtspZoom, setRtspZoom] = useState<1 | 1.5 | 2 | 3 | 4>(1);
  const [rtspNonce, setRtspNonce] = useState(0);
  const [rtspReady, setRtspReady] = useState(false);
  const [rtspResolution, setRtspResolution] = useState('');
  const [rtspSnapBusy, setRtspSnapBusy] = useState(false);
  const [rtspErr, setRtspErr] = useState('');
  const [rtspHit, setRtspHit] = useState('');

  const emitDecoded = (decodedText: string) => {
    const clean = decodedText.trim();
    if (!clean) return;
    const now = Date.now();
    if (clean === lastScanRef.current.text && now - lastScanRef.current.at < 2500) {
      return;
    }
    lastScanRef.current = { text: clean, at: now };
    setCodeInput(clean);
    onDecodedRef.current(clean);
  };

  const stopRtsp = () => {
    // Explicitly blank src so browser aborts MJPEG HTTP connection and server kills ffmpeg immediately
    if (rtspImgRef.current) {
      rtspImgRef.current.src = '';
    }
    setRtspActive(false);
    setRtspReady(false);
    setRtspResolution('');
    setRtspErr('');
    setRtspHit('');
  };

  const stopCamera = async () => {
    const inst = scannerRef.current;
    scannerRef.current = null;
    if (inst) {
      try {
        if (inst.isScanning) await inst.stop();
        inst.clear();
      } catch {
        // ignore cleanup error
      }
    }
    setCameraActive(false);
    setStarting(false);
  };

  useEffect(() => {
    return () => {
      void stopCamera();
      if (rtspImgRef.current) {
        rtspImgRef.current.src = '';
      }
    };
  }, []);

  // RTSP frame decoding loop (native BarcodeDetector + jsQR fallback)
  useEffect(() => {
    if (!rtspActive) return;

    let cancelled = false;
    let busy = false;
    let tick = 0;

    let detector: NativeBarcodeDetector | null = null;
    const win = window as unknown as {
      BarcodeDetector?: new (opts?: { formats?: string[] }) => NativeBarcodeDetector;
    };
    if (typeof win.BarcodeDetector === 'function') {
      try {
        detector = new win.BarcodeDetector({
          formats: ['qr_code', 'code_128', 'ean_13', 'data_matrix'],
        });
      } catch {
        detector = null;
      }
    }

    const decodeFrame = async () => {
      if (cancelled || busy) return;
      const img = rtspImgRef.current;
      // IMPORTANT: Do NOT check img.complete for multipart/x-mixed-replace MJPEG streams,
      // because browsers keep img.complete === false while the endless stream is open!
      if (!img || img.naturalWidth === 0 || img.naturalHeight === 0) return;

      busy = true;
      tick += 1;
      try {
        const w = Math.min(img.naturalWidth, 1600);
        const h = Math.round((img.naturalHeight / img.naturalWidth) * w);
        const resLabel = `${img.naturalWidth}×${img.naturalHeight}`;
        setRtspResolution((prev) => (prev === resLabel ? prev : resLabel));
        setRtspReady(true);

        let canvas = canvasRef.current;
        if (!canvas) {
          canvas = document.createElement('canvas');
          canvasRef.current = canvas;
        }
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;

        ctx.drawImage(img, 0, 0, w, h);

        // 1. Try native hardware-accelerated BarcodeDetector first
        if (detector) {
          try {
            const results = await detector.detect(canvas);
            const raw = results.find((r) => r.rawValue)?.rawValue;
            if (raw && !cancelled) {
              setRtspHit(raw);
              emitDecoded(raw);
              return;
            }
          } catch {
            // fallback to jsQR
          }
        }

        // 2. Try jsQR on center target ROI first (fast & boosts small LCSC QR codes),
        //    and full frame on alternating ticks
        const cw = Math.floor(w * 0.65);
        const ch = Math.floor(h * 0.65);
        const cx = Math.floor((w - cw) / 2);
        const cy = Math.floor((h - ch) / 2);
        const cropData = ctx.getImageData(cx, cy, cw, ch);
        let qr = jsQR(cropData.data, cw, ch, { inversionAttempts: 'attemptBoth' });

        if (!qr && tick % 2 === 0) {
          const fullData = ctx.getImageData(0, 0, w, h);
          qr = jsQR(fullData.data, w, h, { inversionAttempts: 'dontInvert' });
        }

        if (qr?.data && !cancelled) {
          setRtspHit(qr.data);
          emitDecoded(qr.data);
        }
      } catch {
        // ignore transient frame read error
      } finally {
        busy = false;
      }
    };

    const timer = window.setInterval(() => {
      void decodeFrame();
    }, 220);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [rtspActive, rtspZoom, rtspNonce]);

  const waitForNextFrame = () =>
    new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );

  const startWithCamera = async (camIdOrConfig: string | MediaTrackConstraints) => {
    stopRtsp();
    await stopCamera();
    setCameraErr('');
    setStarting(true);
    // Make container visible BEFORE Html5Qrcode.start() measures clientWidth
    setCameraActive(true);
    await waitForNextFrame();

    const scanConfig = {
      fps: 10,
      qrbox: (w: number, h: number) => {
        const side = Math.max(120, Math.floor(Math.min(w, h) * 0.72));
        return { width: side, height: Math.max(100, Math.floor(side * 0.78)) };
      },
    };

    try {
      const inst = new Html5Qrcode(readerId);
      scannerRef.current = inst;
      await inst.start(
        camIdOrConfig,
        scanConfig,
        (decodedText) => emitDecoded(decodedText),
        () => {
          // ignore per-frame decode miss
        }
      );
      setStarting(false);
    } catch (e) {
      // If facingMode constraint failed on desktop/virtual cam, retry once with plain video:true
      if (typeof camIdOrConfig !== 'string' && 'facingMode' in camIdOrConfig) {
        try {
          await stopCamera();
          setCameraActive(true);
          await waitForNextFrame();
          const inst2 = new Html5Qrcode(readerId);
          scannerRef.current = inst2;
          await inst2.start(
            { facingMode: 'user' },
            scanConfig,
            (decodedText) => emitDecoded(decodedText),
            () => {}
          );
          setStarting(false);
          return;
        } catch {
          // fall through to show original error
        }
      }
      setCameraErr(formatCameraError(e));
      await stopCamera();
    }
  };

  const refreshCameraList = async (): Promise<CameraDevice[]> => {
    const list = await Html5Qrcode.getCameras();
    setCameras(list);
    return list;
  };

  const startCamera = async () => {
    setCameraErr('');
    stopRtsp();

    if (
      !window.isSecureContext &&
      location.hostname !== 'localhost' &&
      location.hostname !== '127.0.0.1'
    ) {
      setCameraErr('非 HTTPS 局域网无法开启浏览器镜头，请改用「RTSP 镜头」或「拍照 / 选图扫码」');
      return;
    }

    try {
      const list = await refreshCameraList();
      if (list.length > 0) {
        const preferred =
          list.find((c) => /back|rear|environment|后置/i.test(c.label)) || list[0];
        const targetId =
          selectedCamId && list.some((c) => c.id === selectedCamId) ? selectedCamId : preferred.id;
        setSelectedCamId(targetId);
        await startWithCamera(targetId);
        return;
      }
    } catch (e) {
      // Show explicit permission error immediately instead of masking it
      const msg = formatCameraError(e);
      if (msg.includes('权限')) {
        setCameraErr(msg);
        return;
      }
    }

    await startWithCamera({ facingMode: 'environment' });
  };

  const startRtsp = async () => {
    await stopCamera();
    setCameraErr('');
    setRtspErr('');
    setRtspHit('');
    setRtspReady(false);
    setRtspNonce((n) => n + 1);
    setRtspActive(true);
  };

  const handleSwitchCamera = async (nextId: string) => {
    setSelectedCamId(nextId);
    await startWithCamera(nextId);
  };

  const handleRtspSnapshotScan = async () => {
    setRtspSnapBusy(true);
    setRtspErr('');
    try {
      const resp = await fetch(`/api/v1/rtsp/snapshot.jpg?zoom=${rtspZoom}&hq=1&t=${Date.now()}`);
      if (!resp.ok) throw new Error('抓拍失败');
      const blob = await resp.blob();
      const file = new File([blob], 'rtsp-snap.jpg', { type: 'image/jpeg' });
      const tempId = `${readerId}-rtsp-snap`;
      let el = document.getElementById(tempId);
      if (!el) {
        el = document.createElement('div');
        el.id = tempId;
        el.style.display = 'none';
        document.body.appendChild(el);
      }
      const inst = new Html5Qrcode(tempId);
      const decoded = await inst.scanFile(file, false);
      inst.clear();
      setRtspHit(decoded);
      emitDecoded(decoded);
    } catch {
      setRtspErr('高清抓拍未识别到二维码，请调整料袋距离（2.8mm 广角建议 40~60cm）或调高中心放大倍率');
    } finally {
      setRtspSnapBusy(false);
    }
  };

  const handleImageFile = async (file: File) => {
    setCameraErr('');
    stopRtsp();
    try {
      await stopCamera();
      const tempId = `${readerId}-file`;
      let el = document.getElementById(tempId);
      if (!el) {
        el = document.createElement('div');
        el.id = tempId;
        el.style.display = 'none';
        document.body.appendChild(el);
      }
      const inst = new Html5Qrcode(tempId);
      const decoded = await inst.scanFile(file, false);
      inst.clear();
      setCodeInput(decoded);
      onDecoded(decoded);
    } catch {
      setCameraErr('未识别到二维码或条码，请对焦清晰后重试');
    }
  };

  const handleSubmit = () => {
    const v = codeInput.trim();
    if (!v) return;
    onSearchSubmit(v);
  };

  const rtspStreamUrl = rtspActive
    ? `/api/v1/rtsp/stream?zoom=${rtspZoom}&t=${rtspNonce}`
    : '';

  return (
    <div className="space-y-2.5">
      {/* Input for barcode scanner gun / LCSC C-code / keyword */}
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)] pointer-events-none" />
          <input
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder="扫码枪直扫 / 输入 C25804 或型号搜立创…"
            className="w-full pl-8 pr-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] focus:outline-none focus:border-[var(--primary)] text-xs font-mono"
          />
        </div>
        <button
          disabled={loading || !codeInput.trim()}
          onClick={handleSubmit}
          className="px-3 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium cursor-pointer disabled:opacity-50 shrink-0"
        >
          {loading ? '查询中' : '查询'}
        </button>
      </div>

      {/* Camera, RTSP & Photo Scan Buttons */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={starting}
          onClick={() => (cameraActive ? void stopCamera() : void startCamera())}
          className={`flex-1 min-w-[100px] py-1.5 px-2.5 rounded border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition ${
            cameraActive
              ? 'tint-error border-[var(--error)]'
              : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)]'
          }`}
        >
          {cameraActive ? <CameraOff className="w-3.5 h-3.5" /> : <Camera className="w-3.5 h-3.5" />}
          <span>{starting ? '启动中…' : cameraActive ? '关闭摄像头' : '摄像头扫码'}</span>
        </button>

        {rtspEnabled && (
          <button
            type="button"
            onClick={() => (rtspActive ? stopRtsp() : void startRtsp())}
            className={`flex-1 min-w-[100px] py-1.5 px-2.5 rounded border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition ${
              rtspActive
                ? 'tint-error border-[var(--error)]'
                : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)]'
            }`}
          >
            {rtspActive ? <VideoOff className="w-3.5 h-3.5" /> : <Video className="w-3.5 h-3.5" />}
            <span>{rtspActive ? '关闭 RTSP' : 'RTSP 镜头'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="flex-1 min-w-[100px] py-1.5 px-2.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition"
        >
          <ImageUp className="w-3.5 h-3.5" />
          <span>拍照 / 选图扫码</span>
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleImageFile(f);
            e.target.value = '';
          }}
        />
      </div>

      {/* Camera Switcher (always visible once cameras are enumerated, even on error) */}
      {cameras.length > 0 && !rtspActive && (cameraActive || Boolean(cameraErr)) && (
        <div className="flex items-center gap-2 text-xs">
          <span className="text-[var(--muted)] shrink-0">镜头</span>
          <select
            value={selectedCamId}
            onChange={(e) => void handleSwitchCamera(e.target.value)}
            className="flex-1 px-2 py-1 rounded bg-[var(--bg)] border border-[var(--border)] text-xs"
          >
            {cameras.map((c, idx) => (
              <option key={c.id} value={c.id}>
                {c.label || `摄像头 ${idx + 1}`}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void refreshCameraList().catch(() => {})}
            className="p-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover-surface text-[var(--muted)] cursor-pointer shrink-0"
            title="刷新设备列表"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {cameraErr && <div className="px-2.5 py-1.5 rounded tint-warning text-xs">{cameraErr}</div>}

      {/* Browser Camera Viewfinder */}
      <div
        id={readerId}
        className={`w-full overflow-hidden rounded border border-[var(--border)] bg-black [&_video]:w-full [&_video]:h-auto [&_video]:block ${
          cameraActive ? 'block min-h-[220px]' : 'hidden'
        }`}
      />

      {/* RTSP Live Viewfinder & Zoom Bar */}
      {rtspActive && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="text-[var(--muted)]">放大</span>
              <div className="inline-flex rounded border border-[var(--border)] bg-[var(--bg)] p-0.5">
                {([1, 1.5, 2, 3, 4] as const).map((z) => (
                  <button
                    key={z}
                    type="button"
                    onClick={() => {
                      setRtspZoom(z);
                      setRtspReady(false);
                      setRtspErr('');
                      setRtspNonce((n) => n + 1);
                    }}
                    className={`px-2 py-0.5 rounded-sm font-mono cursor-pointer ${
                      rtspZoom === z
                        ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                        : 'text-[var(--muted)] hover-surface'
                    }`}
                  >
                    {z}×
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={rtspSnapBusy}
                onClick={() => void handleRtspSnapshotScan()}
                className="px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] cursor-pointer disabled:opacity-40"
              >
                {rtspSnapBusy ? '识别中…' : '高清抓拍'}
              </button>
            </div>
            <span className="font-mono text-[var(--muted)] truncate max-w-[200px]">
              {rtspHit
                ? `已识别: ${rtspHit}`
                : rtspReady
                  ? `识别中 ${rtspResolution}`
                  : '正在连接 RTSP…'}
            </span>
          </div>

          {rtspErr && <div className="px-2.5 py-1.5 rounded tint-error text-xs">{rtspErr}</div>}

          <div className="relative w-full overflow-hidden rounded border border-[var(--border)] bg-black min-h-[200px] flex items-center justify-center">
            <img
              ref={rtspImgRef}
              src={rtspStreamUrl}
              alt="RTSP"
              onLoad={() => {
                setRtspReady(true);
                setRtspErr('');
              }}
              onError={() => {
                setRtspReady(false);
                setRtspErr('RTSP 画面断开或连接失败，请检查设置中的摄像机地址与网络');
              }}
              className="w-full h-auto block max-h-[300px] object-contain"
            />
            {rtspReady && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-40 h-40 border border-white/60 rounded-sm shadow-[0_0_0_9999px_rgba(0,0,0,0.2)]" />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

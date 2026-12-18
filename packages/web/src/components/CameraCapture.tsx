import { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, RefreshCw, Sparkles, Video, VideoOff } from 'lucide-react';

interface CameraCaptureProps {
  rtspEnabled?: boolean;
  disabled?: boolean;
  onCapture: (file: File, autoAnalyze: boolean) => void;
}

interface VideoDevice {
  deviceId: string;
  label: string;
}

function formatCaptureError(err: unknown): string {
  const raw =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? `${err.name ? `${err.name}: ` : ''}${err.message}`
        : String(err ?? '');
  const low = raw.toLowerCase();
  if (low.includes('notallowed') || low.includes('permission denied')) {
    return '浏览器未授予摄像头权限，请检查地址栏相机图标与系统隐私设置';
  }
  if (low.includes('notfound') || low.includes('requested device not found')) {
    return '未检测到可用摄像头，如刚开启虚拟摄像机请刷新或重启浏览器后重试';
  }
  if (low.includes('notreadable') || low.includes('in use')) {
    return '摄像头正被其他程序占用，或虚拟摄像机尚未输出画面';
  }
  return raw ? `镜头启动失败：${raw}` : '镜头启动失败';
}

export function CameraCapture({
  rtspEnabled = false,
  disabled = false,
  onCapture,
}: CameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rtspImgRef = useRef<HTMLImageElement>(null);

  const [camActive, setCamActive] = useState(false);
  const [camStarting, setCamStarting] = useState(false);
  const [devices, setDevices] = useState<VideoDevice[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [camErr, setCamErr] = useState('');

  const [rtspActive, setRtspActive] = useState(false);
  const [rtspZoom, setRtspZoom] = useState<1 | 1.5 | 2 | 3 | 4>(1);
  const [rtspNonce, setRtspNonce] = useState(0);
  const [rtspReady, setRtspReady] = useState(false);
  const [rtspBusy, setRtspBusy] = useState(false);
  const [rtspErr, setRtspErr] = useState('');

  const stopLocalCamera = () => {
    const s = streamRef.current;
    streamRef.current = null;
    if (s) {
      s.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCamActive(false);
    setCamStarting(false);
  };

  const stopRtsp = () => {
    if (rtspImgRef.current) {
      rtspImgRef.current.src = '';
    }
    setRtspActive(false);
    setRtspReady(false);
    setRtspBusy(false);
    setRtspErr('');
  };

  useEffect(() => {
    return () => {
      const s = streamRef.current;
      streamRef.current = null;
      if (s) s.getTracks().forEach((t) => t.stop());
      if (rtspImgRef.current) rtspImgRef.current.src = '';
    };
  }, []);

  const refreshDevices = async (): Promise<VideoDevice[]> => {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const list = await navigator.mediaDevices.enumerateDevices();
    const cams = list
      .filter((d) => d.kind === 'videoinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `摄像头 ${idx + 1}`,
      }));
    setDevices(cams);
    return cams;
  };

  const openStreamWithId = async (deviceId?: string) => {
    stopRtsp();
    stopLocalCamera();
    setCamErr('');
    setCamStarting(true);

    if (
      !window.isSecureContext &&
      location.hostname !== 'localhost' &&
      location.hostname !== '127.0.0.1'
    ) {
      setCamStarting(false);
      setCamErr('非 HTTPS 局域网无法开启浏览器摄像头，请改用「RTSP 截图」或选图上传');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamStarting(false);
      setCamErr('当前浏览器不支持摄像头访问');
      return;
    }

    try {
      const constraints: MediaStreamConstraints = deviceId
        ? { video: { deviceId: { exact: deviceId } }, audio: false }
        : { video: { facingMode: { ideal: 'environment' } }, audio: false };

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch {
        // Fallback to plain video: true for virtual cameras / desktop webcams
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }

      streamRef.current = stream;
      setCamActive(true);
      setCamStarting(false);

      const list = await refreshDevices();
      const activeTrackId = stream.getVideoTracks()[0]?.getSettings?.().deviceId;
      if (activeTrackId) {
        setSelectedId(activeTrackId);
      } else if (deviceId) {
        setSelectedId(deviceId);
      } else if (list[0]) {
        setSelectedId(list[0].deviceId);
      }

      requestAnimationFrame(() => {
        if (videoRef.current && streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          void videoRef.current.play().catch(() => {});
        }
      });
    } catch (e) {
      setCamErr(formatCaptureError(e));
      await refreshDevices().catch(() => {});
      stopLocalCamera();
    }
  };

  const handleStartLocalCamera = async () => {
    await openStreamWithId(selectedId || undefined);
  };

  const handleCaptureLocal = (autoAnalyze: boolean) => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      setCamErr('画面尚未就绪，请稍后再拍');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], `camera-${Date.now()}.jpg`, { type: 'image/jpeg' });
        // Keep local camera open for continuous capture
        onCapture(file, autoAnalyze);
      },
      'image/jpeg',
      0.92
    );
  };

  const handleStartRtsp = () => {
    stopLocalCamera();
    setCamErr('');
    setRtspErr('');
    setRtspReady(false);
    setRtspNonce((n) => n + 1);
    setRtspActive(true);
  };

  const handleCaptureRtsp = async (autoAnalyze: boolean) => {
    setRtspBusy(true);
    setRtspErr('');
    try {
      const img = rtspImgRef.current;
      // Prefer instant zero-latency grab from the already-open live RTSP stream (keeps stream alive & avoids 2nd RTSP connection)
      if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const blob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, 'image/jpeg', 0.92)
          );
          if (blob) {
            const file = new File([blob], `rtsp-${Date.now()}.jpg`, { type: 'image/jpeg' });
            onCapture(file, autoAnalyze);
            setRtspBusy(false);
            return;
          }
        }
      }

      // Fallback to server snapshot endpoint if live frame isn't ready yet
      const resp = await fetch(
        `/api/v1/rtsp/snapshot.jpg?zoom=${rtspZoom}&hq=1&t=${Date.now()}`
      );
      if (!resp.ok) {
        throw new Error('截取 RTSP 画面失败');
      }
      const blob = await resp.blob();
      const file = new File([blob], `rtsp-${Date.now()}.jpg`, { type: 'image/jpeg' });
      onCapture(file, autoAnalyze);
    } catch (e) {
      setRtspErr((e as Error).message || '截取 RTSP 画面失败');
    } finally {
      setRtspBusy(false);
    }
  };

  const rtspStreamUrl = rtspActive
    ? `/api/v1/rtsp/stream?zoom=${rtspZoom}&t=${rtspNonce}`
    : '';

  return (
    <div className="space-y-2 text-xs">
      {/* Action Buttons */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={camStarting}
          onClick={() => (camActive ? stopLocalCamera() : void handleStartLocalCamera())}
          className={`flex-1 min-w-[110px] py-1.5 px-2.5 rounded border font-medium flex items-center justify-center gap-1.5 cursor-pointer transition disabled:opacity-40 ${
            camActive
              ? 'tint-error border-[var(--error)]'
              : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)]'
          }`}
        >
          {camActive ? <CameraOff className="w-3.5 h-3.5" /> : <Camera className="w-3.5 h-3.5" />}
          <span>{camStarting ? '启动中…' : camActive ? '关闭摄像头' : '摄像头拍照'}</span>
        </button>

        {rtspEnabled && (
          <button
            type="button"
            onClick={() => (rtspActive ? stopRtsp() : handleStartRtsp())}
            className={`flex-1 min-w-[110px] py-1.5 px-2.5 rounded border font-medium flex items-center justify-center gap-1.5 cursor-pointer transition disabled:opacity-40 ${
              rtspActive
                ? 'tint-error border-[var(--error)]'
                : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)]'
            }`}
          >
            {rtspActive ? <VideoOff className="w-3.5 h-3.5" /> : <Video className="w-3.5 h-3.5" />}
            <span>{rtspActive ? '关闭 RTSP' : 'RTSP 截图'}</span>
          </button>
        )}
      </div>

      {/* Camera switcher */}
      {devices.length > 0 && !rtspActive && (camActive || Boolean(camErr)) && (
        <div className="flex items-center gap-2">
          <span className="text-[var(--muted)] shrink-0">镜头</span>
          <select
            value={selectedId}
            onChange={(e) => {
              setSelectedId(e.target.value);
              void openStreamWithId(e.target.value);
            }}
            className="flex-1 px-2 py-1 rounded bg-[var(--bg)] border border-[var(--border)] text-xs"
          >
            {devices.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void refreshDevices().catch(() => {})}
            className="p-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover-surface text-[var(--muted)] cursor-pointer shrink-0"
            title="刷新设备列表"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {camErr && <div className="px-2.5 py-1.5 rounded tint-warning">{camErr}</div>}

      {/* Local Camera Preview */}
      {camActive && (
        <div className="space-y-2">
          <div className="w-full overflow-hidden rounded border border-[var(--border)] bg-black">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="w-full max-h-[260px] object-contain block"
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => handleCaptureLocal(false)}
              className="px-3 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] cursor-pointer"
            >
              仅拍照
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => handleCaptureLocal(true)}
              className="px-3.5 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium flex items-center gap-1.5 cursor-pointer hover:opacity-90 disabled:opacity-40"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{disabled ? '识别中…' : '拍照并识别'}</span>
            </button>
          </div>
        </div>
      )}

      {/* RTSP Live Preview */}
      {rtspActive && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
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
            </div>
            <span className="font-mono text-[var(--muted)]">
              {rtspReady ? '画面已连接' : '正在连接 RTSP…'}
            </span>
          </div>

          {rtspErr && <div className="px-2.5 py-1.5 rounded tint-error">{rtspErr}</div>}

          <div className="w-full overflow-hidden rounded border border-[var(--border)] bg-black min-h-[180px] flex items-center justify-center">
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
              className="w-full h-auto block max-h-[260px] object-contain"
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={rtspBusy}
              onClick={() => void handleCaptureRtsp(false)}
              className="px-3 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] cursor-pointer disabled:opacity-40"
            >
              {rtspBusy ? '截取中…' : '仅截图'}
            </button>
            <button
              type="button"
              disabled={disabled || rtspBusy}
              onClick={() => void handleCaptureRtsp(true)}
              className="px-3.5 py-1.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium flex items-center gap-1.5 cursor-pointer hover:opacity-90 disabled:opacity-40"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{disabled ? '识别中…' : rtspBusy ? '截取中…' : '截图并识别'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

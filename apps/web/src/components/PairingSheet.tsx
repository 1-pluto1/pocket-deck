import { Camera, Eye, EyeOff, Link2, Loader2, QrCode, ShieldCheck, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useAndroidBack } from '../lib/android-bridge';
import { PocketDeckApi, parsePairingUri, probeHealth } from '../lib/api';
import { isMachineIpLike, normalizeBaseUrl, pickFallbackNodeName } from '../lib/storage';

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

interface PairingSheetProps {
  isModal?: boolean;
  sameOriginUrl?: string | null;
  initialUrl?: string;
  initialName?: string;
  initialToken?: string;
  initialId?: string;
  onCancel?: () => void;
  onSuccess: (profile: {
    id?: string;
    name: string;
    baseUrl: string;
    token: string;
    tailscaleIp?: string;
  }) => void;
}

export function PairingSheet({
  isModal = false,
  sameOriginUrl,
  initialUrl = '',
  initialName = '',
  initialToken = '',
  initialId,
  onCancel,
  onSuccess,
}: PairingSheetProps) {
  const isQuickPasswordModeDefault = Boolean(sameOriginUrl && !initialUrl && !isModal);
  const [advancedMode, setAdvancedMode] = useState(!isQuickPasswordModeDefault);
  const [pairUri, setPairUri] = useState('');
  const [name, setName] = useState(initialName && !isMachineIpLike(initialName) ? initialName : '');
  const [baseUrl, setBaseUrl] = useState(initialUrl || sameOriginUrl || '');
  const [token, setToken] = useState(initialToken);
  const [showToken, setShowToken] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  useEffect(() => {
    if (sameOriginUrl && !initialUrl) {
      setBaseUrl((prev) => (prev.trim() ? prev : sameOriginUrl));
      if (!isModal) {
        setAdvancedMode(false);
      }
    }
  }, [sameOriginUrl, initialUrl, isModal]);

  useEffect(() => {
    if (initialUrl) setBaseUrl(initialUrl);
    if (initialToken) setToken(initialToken);
    if (initialName && !isMachineIpLike(initialName)) {
      setName(initialName);
    }
  }, [initialUrl, initialToken, initialName]);

  // Auto-fetch daemon alias when opening on same-origin without a preset name
  useEffect(() => {
    const targetUrl = initialUrl || sameOriginUrl;
    if (!targetUrl || initialName) return;
    let cancelled = false;
    void probeHealth(targetUrl, 2000).then((h) => {
      if (cancelled || !h?.alias || isMachineIpLike(h.alias)) return;
      setName((prev) => (prev.trim() ? prev : h.alias!));
    });
    return () => {
      cancelled = true;
    };
  }, [initialUrl, sameOriginUrl, initialName]);

  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const scanSessionRef = useRef(0);

  const stopCamera = () => {
    scanSessionRef.current += 1;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (mountedRef.current) {
      setScanning(false);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scanSessionRef.current += 1;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) track.stop();
        streamRef.current = null;
      }
    };
  }, []);

  const applyPairingText = (raw: string) => {
    setPairUri(raw);
    const parsed = parsePairingUri(raw);
    if (parsed) {
      setBaseUrl(parsed.baseUrl);
      setToken(parsed.token);
      if (parsed.name && !isMachineIpLike(parsed.name)) {
        setName(parsed.name);
      }
      setError(null);
      setStatusNote(
        parsed.name && !isMachineIpLike(parsed.name)
          ? `已解析节点「${parsed.name}」`
          : '已解析配对链接，请设置节点别名',
      );
      return true;
    }
    return false;
  };

  const startQrScan = async () => {
    stopCamera();
    const sessionId = ++scanSessionRef.current;
    setScanError(null);
    const DetectorCtor = (
      window as unknown as { BarcodeDetector?: new (opts?: { formats?: string[] }) => BarcodeDetectorLike }
    ).BarcodeDetector;

    if (!navigator.mediaDevices?.getUserMedia) {
      setScanError(
        '当前环境无法调用摄像头（需 HTTPS 环境与相机权限），可直接粘贴 pocketdeck://pair?... 链接。',
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      if (!mountedRef.current || scanSessionRef.current !== sessionId) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      streamRef.current = stream;
      setScanning(true);

      requestAnimationFrame(() => {
        if (!mountedRef.current || scanSessionRef.current !== sessionId) return;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      });

      const detector = DetectorCtor ? new DetectorCtor({ formats: ['qr_code'] }) : null;
      const jsQRDecoder = detector ? null : (await import('jsqr')).default;
      if (!mountedRef.current || scanSessionRef.current !== sessionId) {
        for (const track of stream.getTracks()) track.stop();
        /* v8 ignore next 3 */
        if (streamRef.current === stream) {
          streamRef.current = null;
        }
        return;
      }
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      let lastScanTs = 0;

      const tick = async () => {
        if (
          !mountedRef.current ||
          scanSessionRef.current !== sessionId ||
          !videoRef.current ||
          !streamRef.current
        ) {
          return;
        }
        const video = videoRef.current;
        const now = performance.now();
        if (video.readyState >= 2 && video.videoWidth > 0 && now - lastScanTs > 120) {
          lastScanTs = now;
          try {
            if (detector) {
              const barcodes = await detector.detect(video);
              if (!mountedRef.current || scanSessionRef.current !== sessionId) return;
              for (const code of barcodes) {
                if (code.rawValue && applyPairingText(code.rawValue)) {
                  stopCamera();
                  return;
                }
              }
            } else if (ctx && jsQRDecoder) {
              const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
              const w = Math.max(1, Math.floor(video.videoWidth * scale));
              const h = Math.max(1, Math.floor(video.videoHeight * scale));
              if (canvas.width !== w || canvas.height !== h) {
                canvas.width = w;
                canvas.height = h;
              }
              ctx.drawImage(video, 0, 0, w, h);
              const imgData = ctx.getImageData(0, 0, w, h);
              const decoded = jsQRDecoder(imgData.data, w, h, { inversionAttempts: 'dontInvert' });
              if (decoded?.data && applyPairingText(decoded.data)) {
                stopCamera();
                return;
              }
            }
          } catch {
            // continue scanning
          }
        }
        if (!mountedRef.current || scanSessionRef.current !== sessionId || !streamRef.current) {
          return;
        }
        rafRef.current = requestAnimationFrame(() => {
          void tick();
        });
      };
      rafRef.current = requestAnimationFrame(() => {
        void tick();
      });
    } catch (err) {
      if (!mountedRef.current || scanSessionRef.current !== sessionId) return;
      stopCamera();
      setScanError(
        err instanceof Error ? `相机开启失败: ${err.message}` : '无法访问摄像头，请检查权限或粘贴配对链接',
      );
    }
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusNote(null);

    const cleanUrl = normalizeBaseUrl(baseUrl || sameOriginUrl || '');
    const cleanToken = token.trim();
    if (!cleanUrl) {
      setError('请输入服务地址，例如 http://100.x.x.x:8787');
      return;
    }
    if (!cleanToken) {
      setError('请输入访问密码或 Bearer Token');
      return;
    }

    setTesting(true);
    try {
      const health = await probeHealth(cleanUrl, 4500);
      if (!health) {
        setError(`无法连通 ${cleanUrl}/api/health，请确认 Daemon 已启动且 Tailscale 已连接`);
        return;
      }

      const api = new PocketDeckApi(cleanUrl, cleanToken);
      const info = await api.getInfo();

      const typedName = name.trim();
      if (typedName) {
        await api.updateNodeAlias(typedName).catch(() => {});
      }

      const resolvedName = pickFallbackNodeName({
        typed: typedName,
        serverAlias: info.alias || health.alias,
        hostname: info.hostname || health.hostname,
        baseUrl: cleanUrl,
      });
      const tailscaleIp = info.tailscale?.selfIp;

      onSuccess({
        id: initialId,
        name: resolvedName,
        baseUrl: cleanUrl,
        token: cleanToken,
        tailscaleIp,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '连接验证失败');
    } finally {
      setTesting(false);
    }
  };

  useAndroidBack(Boolean(isModal && onCancel), () => {
    stopCamera();
    onCancel?.();
  });

  const content = (
    <div className="pd-surface max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-2xl p-5 shadow-sm">
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-head text-lg font-bold text-[var(--primary)]">
            {initialId ? '编辑节点' : !advancedMode ? '登录 PocketDeck' : '连接节点'}
          </h2>
          <p className="mt-0.5 truncate text-xs text-[var(--secondary)]">
            {initialId ? '修改别名或连接信息' : '为每台机器设置独立别名，多机不混淆'}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {sameOriginUrl && !initialUrl && !isModal && (
            <button
              type="button"
              onClick={() => setAdvancedMode((v) => !v)}
              className="rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)]"
            >
              {advancedMode ? '简洁登录' : '扫码/多节点'}
            </button>
          )}
          {isModal && onCancel && (
            <button
              type="button"
              onClick={() => {
                stopCamera();
                onCancel();
              }}
              className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--code-bg)]"
              aria-label="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {advancedMode && (
        <div className="mb-4 space-y-2 rounded-xl border border-[var(--border)] bg-[var(--theme)] p-3">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-xs font-medium text-[var(--content)]">
              <Link2 className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>配对 URI / 扫码</span>
            </label>
            <button
              type="button"
              onClick={scanning ? stopCamera : () => void startQrScan()}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 text-xs font-medium text-[var(--accent)]"
            >
              {scanning ? <X className="h-3.5 w-3.5" /> : <Camera className="h-3.5 w-3.5" />}
              <span>{scanning ? '停止' : '扫码'}</span>
            </button>
          </div>
          <input
            type="text"
            value={pairUri}
            onChange={(e) => {
              const val = e.target.value;
              if (!applyPairingText(val)) {
                setPairUri(val);
              }
            }}
            placeholder="粘贴 pocketdeck://pair?url=...&token=..."
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--entry)] px-3 py-2 font-mono text-xs text-[var(--primary)] placeholder:text-[var(--secondary)] focus:border-[var(--accent)] focus:outline-none"
          />
          {scanning && (
            <div className="relative overflow-hidden rounded-xl border border-[var(--border)] bg-black">
              <video ref={videoRef} className="h-48 w-full object-cover" playsInline muted />
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="h-32 w-32 rounded-2xl border-2 border-[var(--accent)] shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
              </div>
              <div className="bg-[var(--entry)] px-3 py-1.5 text-center text-[11px] text-[var(--accent)]">
                <QrCode className="mr-1 inline h-3.5 w-3.5" />
                对准电脑终端二维码
              </div>
            </div>
          )}
          {scanError && <div className="text-[11px] text-[var(--warn)]">{scanError}</div>}
          {statusNote && <div className="text-[11px] text-[var(--ok)]">{statusNote}</div>}
        </div>
      )}

      <form onSubmit={(e) => void handleConnect(e)} className="space-y-3">
        {advancedMode && (
          <div>
            <label className="mb-1 block text-xs text-[var(--secondary)]">节点地址</label>
            <input
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://deck.example.com"
              className="min-h-[42px] w-full rounded-xl border border-[var(--border)] bg-[var(--theme)] px-3 font-mono text-sm text-[var(--primary)] placeholder:text-[var(--secondary)] focus:border-[var(--accent)] focus:outline-none"
              required
            />
          </div>
        )}

        <div>
          <label className="mb-1 block text-xs text-[var(--secondary)]">
            {advancedMode ? '访问密码 / Token' : '访问密码'}
          </label>
          <div className="relative flex items-center">
            <input
              type={showToken ? 'text' : 'password'}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="输入访问密码"
              autoFocus={!advancedMode}
              className="min-h-[42px] w-full rounded-xl border border-[var(--border)] bg-[var(--theme)] pl-3 pr-10 font-mono text-sm text-[var(--primary)] placeholder:text-[var(--secondary)] focus:border-[var(--accent)] focus:outline-none"
              required
            />
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              className="absolute right-1 flex h-9 w-9 items-center justify-center rounded-lg text-[var(--secondary)]"
              aria-label="显示/隐藏密码"
            >
              {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs text-[var(--secondary)]">节点别名</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={48}
            placeholder="例如：主力开发机、GPU 服务器、MacBook"
            className="min-h-[42px] w-full rounded-xl border border-[var(--border)] bg-[var(--theme)] px-3 text-sm text-[var(--primary)] placeholder:text-[var(--secondary)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        {error && (
          <div
            className="rounded-xl px-3 py-2 text-xs"
            style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
          >
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={testing}
          className="touch-target flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-4 py-2.5 text-sm font-medium text-[var(--entry)] transition active:opacity-85 disabled:opacity-60"
        >
          {testing ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>连接中…</span>
            </>
          ) : (
            <>
              <ShieldCheck className="h-4 w-4" />
              <span>{advancedMode ? '连接并保存' : '进入'}</span>
            </>
          )}
        </button>
      </form>
    </div>
  );

  if (isModal) {
    return (
      <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-4 backdrop-blur-xs sm:items-center">
        {content}
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-y-auto overscroll-contain bg-transparent">
      <div className="pt-safe pb-safe flex min-h-full flex-col items-center justify-center p-5">
        <div className="mb-6 text-center">
          <div className="font-head text-3xl font-bold tracking-tight text-[var(--primary)]">
            Pocket<span className="text-[var(--accent)]">Deck</span>
          </div>
          <p className="mt-1 text-xs text-[var(--secondary)]">移动端 AI Agent 控制台</p>
        </div>
        {content}
      </div>
    </div>
  );
}

/// <reference types="vite/client" />

import { ChevronLeft, ChevronRight, ExternalLink, Loader2, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { useEffect, useRef, useState } from 'react';
import { formatBytes } from './diff-utils';

export interface PdfPreviewViewProps {
  rawUrl: string;
  fileName: string;
  sizeBytes: number;
}

const MIN_ZOOM = 0.75;
const MAX_ZOOM = 4.0;
const ZOOM_STEP = 0.25;
const DEFAULT_ZOOM = 1.0;
const HORIZONTAL_PADDING_PX = 8;
const MAX_DPR = 2.5;
const MAX_CANVAS_AREA_PX = 16_777_216;
const DOUBLE_TAP_MS = 280;
const TAP_MOVE_MAX_PX = 14;
const DOUBLE_TAP_DIST_PX = 40;

function getTouchDistance(t1: Touch, t2: Touch): number {
  const dx = t1.clientX - t2.clientX;
  const dy = t1.clientY - t2.clientY;
  return Math.hypot(dx, dy);
}

function clampZoom(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, rounded));
}

function isCancelledRenderError(err: unknown): boolean {
  return err instanceof Error && err.name === 'RenderingCancelledException';
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return 'PDF 加载失败';
}

export function isPdfPreviewFile(mimeType: string, rel: string): boolean {
  return mimeType.toLowerCase() === 'application/pdf' || /\.pdf$/i.test(rel);
}

export function PdfPreviewView({ rawUrl, fileName, sizeBytes }: PdfPreviewViewProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const canvasFrameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activeRenderTaskRef = useRef<RenderTask | null>(null);
  const lastRenderedPageRef = useRef<number>(1);
  const zoomRef = useRef<number>(DEFAULT_ZOOM);
  const pinchStateRef = useRef<{ startDist: number; baseZoom: number; lastRatio: number } | null>(null);
  const singleTouchStartRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const lastTapRef = useRef<{ ts: number; x: number; y: number }>({ ts: 0, x: 0, y: 0 });

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageNumber, setPageNumber] = useState(1);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [containerWidth, setContainerWidth] = useState(0);
  const [loading, setLoading] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);
  zoomRef.current = zoom;

  // Native two-finger pinch-to-zoom (60fps GPU scale preview during gesture, crisp canvas re-render on release)
  // plus double-tap 1x <-> 2x zoom for one-handed mobile reading.
  useEffect(() => {
    const el = scrollContainerRef.current;
    /* v8 ignore next */
    if (!el) return;

    const clearPreviewTransform = () => {
      const frame = canvasFrameRef.current;
      if (frame) {
        frame.style.transform = '';
        frame.style.transformOrigin = '';
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        singleTouchStartRef.current = null;
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        /* v8 ignore next */
        if (!t1 || !t2) return;
        const dist = getTouchDistance(t1, t2);
        if (dist > 10) {
          pinchStateRef.current = {
            startDist: dist,
            baseZoom: zoomRef.current,
            lastRatio: 1,
          };
          lastTapRef.current = { ts: 0, x: 0, y: 0 };
        }
        return;
      }

      if (e.touches.length === 1) {
        const t = e.touches[0];
        /* v8 ignore next */
        if (!t) return;
        singleTouchStartRef.current = { x: t.clientX, y: t.clientY, moved: false };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      const single = singleTouchStartRef.current;
      if (single && e.touches.length === 1) {
        const t = e.touches[0];
        if (t && Math.hypot(t.clientX - single.x, t.clientY - single.y) > TAP_MOVE_MAX_PX) {
          single.moved = true;
        }
        return;
      }

      const pinch = pinchStateRef.current;
      if (!pinch || e.touches.length !== 2) return;
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      /* v8 ignore next */
      if (!t1 || !t2) return;
      e.preventDefault();
      const dist = getTouchDistance(t1, t2);
      const rawZoom = clampZoom(pinch.baseZoom * (dist / pinch.startDist));
      const visualRatio = rawZoom / pinch.baseZoom;
      pinch.lastRatio = visualRatio;
      const frame = canvasFrameRef.current;
      if (frame) {
        frame.style.transformOrigin = 'top center';
        frame.style.transform = `scale(${visualRatio})`;
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const pinch = pinchStateRef.current;
      if (pinch && e.touches.length < 2) {
        pinchStateRef.current = null;
        clearPreviewTransform();
        const nextZoom = clampZoom(pinch.baseZoom * pinch.lastRatio);
        if (Math.abs(nextZoom - zoomRef.current) > 0.01) {
          setZoom(nextZoom);
        }
        return;
      }

      if (e.touches.length === 0 && e.changedTouches.length === 1) {
        const start = singleTouchStartRef.current;
        singleTouchStartRef.current = null;
        const endTouch = e.changedTouches[0];
        /* v8 ignore next */
        if (!endTouch) return;
        if (
          start &&
          (start.moved ||
            Math.hypot(endTouch.clientX - start.x, endTouch.clientY - start.y) > TAP_MOVE_MAX_PX)
        ) {
          lastTapRef.current = { ts: 0, x: 0, y: 0 };
          return;
        }
        const now = Date.now();
        const prevTap = lastTapRef.current;
        if (
          now - prevTap.ts < DOUBLE_TAP_MS &&
          Math.hypot(endTouch.clientX - prevTap.x, endTouch.clientY - prevTap.y) <= DOUBLE_TAP_DIST_PX
        ) {
          lastTapRef.current = { ts: 0, x: 0, y: 0 };
          setZoom((z) => (Math.abs(z - DEFAULT_ZOOM) < 0.15 ? 2.0 : DEFAULT_ZOOM));
        } else {
          lastTapRef.current = { ts: now, x: endTouch.clientX, y: endTouch.clientY };
        }
      }
    };

    const onTouchCancel = () => {
      pinchStateRef.current = null;
      singleTouchStartRef.current = null;
      lastTapRef.current = { ts: 0, x: 0, y: 0 };
      clearPreviewTransform();
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchCancel, { passive: true });
    return () => {
      clearPreviewTransform();
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
    };
  }, []);

  // Measure available container width for fit-to-width rendering.
  useEffect(() => {
    const el = scrollContainerRef.current;
    /* v8 ignore next */
    if (!el) return;

    const updateWidth = (nextWidth: number) => {
      const rounded = Math.round(nextWidth);
      if (rounded > 0) {
        setContainerWidth((prev) => (prev === rounded ? prev : rounded));
      }
    };

    updateWidth(el.clientWidth);

    if (typeof ResizeObserver === 'undefined') {
      const onResize = () => updateWidth(el.clientWidth);
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Dynamically load pdfjs-dist + bundled local worker, fetch raw bytes, and open document.
  useEffect(() => {
    void reloadSeq;
    let cancelled = false;
    const controller = new AbortController();
    let loadingTask: PDFDocumentLoadingTask | null = null;

    setLoading(true);
    setError(null);
    setRenderError(null);
    setPdfDoc(null);
    setNumPages(0);
    setPageNumber(1);
    setZoom(DEFAULT_ZOOM);
    lastRenderedPageRef.current = 1;

    const loadDocument = async () => {
      try {
        const [pdfjs, workerMod, res] = await Promise.all([
          import('pdfjs-dist'),
          import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
          fetch(rawUrl, { signal: controller.signal }),
        ]);

        if (!res.ok) {
          throw new Error(`无法获取 PDF（HTTP ${res.status}）`);
        }

        const buffer = await res.arrayBuffer();
        if (cancelled) return;

        pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
        const data = new Uint8Array(buffer);
        loadingTask = pdfjs.getDocument({ data });
        const doc = await loadingTask.promise;

        if (cancelled) {
          void loadingTask.destroy().catch(() => {});
          return;
        }

        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setPageNumber(1);
        setLoading(false);
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        setError(toErrorMessage(err));
        setLoading(false);
      }
    };

    void loadDocument();

    return () => {
      cancelled = true;
      controller.abort();
      activeRenderTaskRef.current?.cancel();
      activeRenderTaskRef.current = null;
      if (loadingTask) {
        void loadingTask.destroy().catch(() => {});
        loadingTask = null;
      }
    };
  }, [rawUrl, reloadSeq]);

  // Render the active page onto a crisp HiDPI canvas.
  useEffect(() => {
    if (!pdfDoc) return;
    const canvas = canvasRef.current;
    /* v8 ignore next */
    if (!canvas) return;

    const measuredWidth = containerWidth || scrollContainerRef.current?.clientWidth || window.innerWidth;
    let cancelled = false;
    let currentTask: RenderTask | null = null;

    setRendering(true);
    setRenderError(null);

    const renderPage = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const availWidth = Math.max(measuredWidth - HORIZONTAL_PADDING_PX, 160);
        const fitScale = baseViewport.width > 0 ? availWidth / baseViewport.width : 1;
        const effectiveScale = fitScale * zoom;
        const viewport = page.getViewport({ scale: effectiveScale });

        const baseDpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
        const cssWidth = Math.max(1, viewport.width);
        const cssHeight = Math.max(1, viewport.height);
        const areaAtDpr = cssWidth * baseDpr * cssHeight * baseDpr;
        const outputScale =
          areaAtDpr > MAX_CANVAS_AREA_PX
            ? Math.max(1, Math.sqrt(MAX_CANVAS_AREA_PX / (cssWidth * cssHeight)))
            : baseDpr;

        canvas.width = Math.max(1, Math.floor(viewport.width * outputScale));
        canvas.height = Math.max(1, Math.floor(viewport.height * outputScale));
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const transform = outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined;
        currentTask = page.render({
          canvas,
          viewport,
          transform,
        });
        activeRenderTaskRef.current = currentTask;

        await currentTask.promise;
        if (cancelled) return;

        if (activeRenderTaskRef.current === currentTask) {
          activeRenderTaskRef.current = null;
        }
        if (lastRenderedPageRef.current !== pageNumber) {
          lastRenderedPageRef.current = pageNumber;
          scrollContainerRef.current?.scrollTo({ top: 0 });
        }
        setRendering(false);
      } catch (err) {
        if (cancelled || isCancelledRenderError(err)) return;
        setRenderError(toErrorMessage(err));
        setRendering(false);
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      if (currentTask) {
        currentTask.cancel();
        if (activeRenderTaskRef.current === currentTask) {
          activeRenderTaskRef.current = null;
        }
      }
    };
  }, [pdfDoc, pageNumber, zoom, containerWidth]);

  const canPrev = Boolean(pdfDoc) && pageNumber > 1;
  const canNext = Boolean(pdfDoc) && pageNumber < numPages;
  const canZoomOut = Boolean(pdfDoc) && zoom > MIN_ZOOM;
  const canZoomIn = Boolean(pdfDoc) && zoom < MAX_ZOOM;
  const isFitZoom = Math.abs(zoom - DEFAULT_ZOOM) < 0.001;

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-transparent">
      {/* Compact Single-Line Mobile Toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--theme)] px-2 text-[11px] text-[var(--primary)]">
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={!canPrev}
            onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--entry)] text-[var(--primary)] transition active:bg-[var(--accent-soft)] disabled:opacity-40"
            aria-label="上一页"
            title="上一页"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <span className="min-w-[3.2rem] text-center font-mono text-[11px] tabular-nums text-[var(--secondary)]">
            {numPages > 0 ? `${pageNumber}/${numPages}` : '-/-'}
          </span>
          <button
            type="button"
            disabled={!canNext}
            onClick={() => setPageNumber((p) => Math.min(numPages, p + 1))}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--entry)] text-[var(--primary)] transition active:bg-[var(--accent-soft)] disabled:opacity-40"
            aria-label="下一页"
            title="下一页"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={!canZoomOut}
            onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--entry)] text-[var(--primary)] transition active:bg-[var(--accent-soft)] disabled:opacity-40"
            aria-label="缩小"
            title="缩小 (-)"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="min-w-[2.5rem] text-center font-mono text-[11px] tabular-nums text-[var(--secondary)]">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            disabled={!canZoomIn}
            onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--entry)] text-[var(--primary)] transition active:bg-[var(--accent-soft)] disabled:opacity-40"
            aria-label="放大"
            title="放大 (+)"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!pdfDoc || isFitZoom}
            onClick={() => setZoom(DEFAULT_ZOOM)}
            className="h-7 rounded-md border border-[var(--border)] bg-[var(--entry)] px-2 text-[11px] font-medium text-[var(--primary)] transition active:bg-[var(--accent-soft)] disabled:opacity-40"
            title="重置为适配容器宽度"
          >
            适配
          </button>
        </div>
      </div>

      {/* Scrollable Full-Bleed PDF Canvas Viewport */}
      <div
        ref={scrollContainerRef}
        className="scrollbar-thin relative min-h-0 flex-1 overflow-auto bg-[var(--code-view-bg)]"
        style={{ WebkitOverflowScrolling: 'touch', touchAction: 'pan-x pan-y' }}
      >
        {loading && (
          <div className="flex h-full min-h-[12rem] flex-col items-center justify-center gap-2 p-6 text-xs text-[var(--secondary)]">
            <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />
            <span>加载 PDF 中…</span>
            {sizeBytes > 0 && (
              <span className="font-mono text-[10.5px] opacity-80">{formatBytes(sizeBytes)}</span>
            )}
          </div>
        )}

        {!loading && error && (
          <div className="flex h-full min-h-[12rem] flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="max-w-sm text-xs text-[var(--primary)]">
              <div className="font-medium">无法预览 {fileName}</div>
              <div className="mt-1 break-words font-mono text-[11px] text-[var(--secondary)]">{error}</div>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setReloadSeq((n) => n + 1)}
                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--entry)] px-3.5 text-xs font-medium text-[var(--primary)] active:bg-[var(--accent-soft)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>重新加载</span>
              </button>
              <a
                href={rawUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-3.5 text-xs font-medium text-[var(--accent)] active:opacity-80"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>新窗口打开 / 下载</span>
              </a>
            </div>
          </div>
        )}

        {!loading && !error && (
          <div className="flex min-h-full w-fit min-w-full items-start justify-center px-1 py-1.5 pb-6">
            <div ref={canvasFrameRef} className="relative will-change-transform">
              <canvas
                ref={canvasRef}
                aria-label={`${fileName} 第 ${pageNumber} 页`}
                className={`block bg-white shadow-sm transition-opacity ${
                  rendering ? 'opacity-70' : 'opacity-100'
                }`}
              />
              {rendering && (
                <div className="pointer-events-none absolute top-2 right-2 flex items-center gap-1 rounded-full bg-[var(--theme)]/90 px-2 py-1 text-[10px] text-[var(--secondary)] shadow-sm">
                  <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                  <span>渲染中…</span>
                </div>
              )}
              {renderError && (
                <div className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--entry)] px-3 py-2 text-center text-[11px] text-[var(--secondary)]">
                  页面渲染失败：{renderError}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

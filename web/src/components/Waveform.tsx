import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useElementSize } from '../hooks/hooks';

interface WaveformProps {
  samples: Float32Array | null;
  duration: number;
  /** Playhead position in seconds. */
  position?: number;
  /** Click to move the playhead. */
  onSeek?: (seconds: number) => void;
  /** Highlighted range in seconds (the looped phrase). */
  region?: { start: number; end: number } | null;
  /** Drag across the waveform to select a range. */
  onRegion?: (start: number, end: number) => void;
  /** Phrases in seconds: their gaps are marked, and double-clicking one selects it. */
  phrases?: { start: number; end: number }[];
  height?: number;
  /** Optional pitch contour (Hz, 0 = unvoiced) drawn over the waveform. */
  contour?: { hopSeconds: number; f0: number[] } | null;
  pitchScale?: number;
}

function peaks(samples: Float32Array, buckets: number): Float32Array {
  const out = new Float32Array(buckets * 2);
  const per = samples.length / buckets;
  for (let b = 0; b < buckets; b++) {
    const start = Math.floor(b * per);
    const end = Math.min(samples.length, Math.floor((b + 1) * per));
    let min = 0;
    let max = 0;
    for (let i = start; i < end; i++) {
      const v = samples[i];
      if (v < min) min = v;
      else if (v > max) max = v;
    }
    out[b * 2] = min;
    out[b * 2 + 1] = max;
  }
  return out;
}

const css = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
const DRAG_THRESHOLD = 5;

/** Waveform with a playhead. Click to seek; drag to select a range; double-click to select a phrase. */
export function Waveform({ samples, duration, position = 0, onSeek, region, onRegion, phrases, height = 96, contour, pitchScale = 1 }: WaveformProps) {
  const [wrapRef, size] = useElementSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const press = useRef<{ x: number; selecting: boolean } | null>(null);
  const [draft, setDraft] = useState<{ start: number; end: number } | null>(null);
  const width = Math.max(100, Math.floor(size.width));
  const bars = Math.floor(width / 3);
  const data = useMemo(() => (samples && bars > 0 ? peaks(samples, bars) : null), [samples, bars]);
  const shown = draft ?? (region && region.end > region.start ? region : null);

  // Normalise so quiet recordings still read well.
  const gain = useMemo(() => {
    if (!data) return 1;
    let m = 0;
    for (let i = 0; i < data.length; i++) m = Math.max(m, Math.abs(data[i]));
    return m > 0 ? 0.95 / m : 1;
  }, [data]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || size.width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);

    const mid = height / 2;
    const played = duration > 0 ? position / duration : 0;
    const accent = css('--accent', '#8b6cff');
    const accent2 = css('--accent-2', '#22d3ee');

    if (shown && duration > 0) {
      const x0 = (shown.start / duration) * width;
      const x1 = (shown.end / duration) * width;
      g.fillStyle = 'rgba(34, 211, 238, 0.12)';
      g.fillRect(x0, 0, x1 - x0, height);
      g.fillStyle = accent2;
      g.fillRect(Math.round(x0), 0, 1.5, height);
      g.fillRect(Math.round(x1) - 1.5, 0, 1.5, height);
    }

    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.fillRect(0, mid, width, 1);

    // Pauses between phrases: a faint band along the bottom edge.
    if (phrases && phrases.length > 1 && duration > 0) {
      g.fillStyle = 'rgba(255,255,255,0.16)';
      for (let i = 1; i < phrases.length; i++) {
        const x0 = (phrases[i - 1].end / duration) * width;
        const x1 = (phrases[i].start / duration) * width;
        g.fillRect(x0, height - 3, Math.max(1, x1 - x0), 3);
      }
    }

    if (data) {
      for (let b = 0; b < bars; b++) {
        const x = b * 3;
        const top = mid - data[b * 2 + 1] * gain * (mid - 2);
        const bottom = mid - data[b * 2] * gain * (mid - 2);
        g.fillStyle = b / bars <= played ? accent : 'rgba(200,205,220,0.35)';
        g.fillRect(x, top, 2, Math.max(1, bottom - top));
      }
    }

    if (contour && contour.f0.length > 0 && duration > 0) {
      const voiced = contour.f0.filter((f) => f > 0).map((f) => f * pitchScale);
      if (voiced.length > 0) {
        const lo = Math.min(...voiced) * 0.9;
        const hi = Math.max(...voiced) * 1.1;
        g.strokeStyle = accent2;
        g.lineWidth = 1.5;
        g.beginPath();
        let pen = false;
        contour.f0.forEach((f, i) => {
          const x = ((i * contour.hopSeconds) / duration) * width;
          if (f <= 0) {
            pen = false;
            return;
          }
          const y = height - 4 - ((Math.log(f * pitchScale) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * (height - 8);
          if (pen) g.lineTo(x, y);
          else g.moveTo(x, y);
          pen = true;
        });
        g.stroke();
      }
    }

    if (duration > 0) {
      const x = Math.round(played * width) + 0.5;
      g.fillStyle = '#fff';
      g.fillRect(x - 0.5, 0, 1.5, height);
    }
  }, [data, gain, bars, width, height, size.width, position, duration, contour, pitchScale, shown, phrases]);

  const interactive = (!!onSeek || !!onRegion) && duration > 0;
  const timeAt = (e: PointerEvent<HTMLCanvasElement>, x = e.clientX) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (x - rect.left) / rect.width)) * duration;
  };

  return (
    <div ref={wrapRef} className={`waveform${interactive ? ' is-seekable' : ''}`}>
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height }}
        onPointerDown={(e) => {
          if (!interactive || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          press.current = { x: e.clientX, selecting: false };
        }}
        onPointerMove={(e) => {
          const p = press.current;
          if (!p) return;
          if (!p.selecting && onRegion && Math.abs(e.clientX - p.x) > DRAG_THRESHOLD) p.selecting = true;
          if (p.selecting) {
            const a = timeAt(e, p.x);
            const b = timeAt(e);
            setDraft({ start: Math.min(a, b), end: Math.max(a, b) });
          }
        }}
        onPointerUp={(e) => {
          const p = press.current;
          press.current = null;
          if (!p) return;
          if (p.selecting && onRegion) {
            const a = timeAt(e, p.x);
            const b = timeAt(e);
            onRegion(Math.min(a, b), Math.max(a, b));
          } else {
            onSeek?.(timeAt(e));
          }
          setDraft(null);
        }}
        onPointerCancel={() => {
          press.current = null;
          setDraft(null);
        }}
        onDoubleClick={(e) => {
          if (!onRegion || !phrases) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const t = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * duration;
          const phrase = phrases.find((p) => t >= p.start && t <= p.end) ?? phrases.find((p) => p.start > t);
          if (phrase) onRegion(phrase.start, phrase.end);
        }}
        aria-label="Waveform"
        role="img"
      />
    </div>
  );
}

import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import { EQ_FREQUENCIES, EQ_RANGE, HIGH_CUT_OFF, LOW_CUT_OFF, eqResponseDb } from '../audio/settings';
import { useElementSize, useWheelSteps } from '../hooks/hooks';

interface EqCurveProps {
  gains: number[];
  onChange: (gains: number[]) => void;
  /** Low and high cut frequencies, drawn into the curve. */
  lowCut?: number;
  highCut?: number;
  /** Makes the cut handles at the bottom of the plot draggable. */
  onCutsChange?: (lowCut: number, highCut: number) => void;
  /** The voice's long-term spectrum (dB relative to its peak), drawn behind the curve. */
  spectrum?: { frequenciesHz: number[]; levelsDb: number[] };
  analyser?: AnalyserNode | null;
  live?: boolean;
  sampleRate?: number;
  height?: number;
}

const F_MIN = 20;
const F_MAX = 20000;
const VIEW_DB = 15;
const PAD = { left: 34, right: 10, top: 10, bottom: 22 };
const CURVE_POINTS = 240;
const LOG_MIN = Math.log10(F_MIN);
const LOG_SPAN = Math.log10(F_MAX) - LOG_MIN;
const curveFreqs = Float32Array.from({ length: CURVE_POINTS }, (_, i) => Math.pow(10, LOG_MIN + (i / (CURVE_POINTS - 1)) * LOG_SPAN));

const css = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
const fmtHz = (f: number) => (f >= 1000 ? `${f / 1000}k` : `${f}`);

type Cut = 'low' | 'high';
const CUT_GRIP_HEIGHT = 24;
const LOW_CUT_MAX = 1000;
const HIGH_CUT_MIN = 1000;

/**
 * Frequency-response view of the tone section. Drag across it to draw a curve (each band follows the
 * pointer as it passes), scroll over a band to nudge it, double-click a band to flatten it. The two
 * grips on the bottom edge are the low and high cut: drag them sideways (or scroll over them).
 */
export function EqCurve({ gains, onChange, lowCut = LOW_CUT_OFF, highCut = HIGH_CUT_OFF, onCutsChange, spectrum, analyser, live, sampleRate = 48000, height = 220 }: EqCurveProps) {
  const [wrapRef, size] = useElementSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [hoverCut, setHoverCut] = useState<Cut | null>(null);
  const cutsEditable = !!onCutsChange;
  const drawState = useRef({ gains, spectrum, analyser, hover, hoverCut, sampleRate, lowCut, highCut, cutsEditable });
  drawState.current = { gains, spectrum, analyser, hover, hoverCut, sampleRate, lowCut, highCut, cutsEditable };
  const drag = useRef<{ lastX: number; lastY: number; cut: Cut | null } | null>(null);
  const latestCuts = useRef({ lowCut, highCut });
  latestCuts.current = { lowCut, highCut };
  const latestGains = useRef(gains);
  latestGains.current = gains;
  const fftBuffer = useRef<Float32Array | null>(null);

  const width = Math.max(200, size.width);
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const fx = useCallback((f: number) => PAD.left + ((Math.log10(f) - LOG_MIN) / LOG_SPAN) * plotW, [plotW]);
  const fy = useCallback((db: number) => PAD.top + (1 - (db + VIEW_DB) / (2 * VIEW_DB)) * plotH, [plotH]);
  const xToF = (x: number) => Math.pow(10, LOG_MIN + ((x - PAD.left) / plotW) * LOG_SPAN);
  const yToDb = (y: number) => (1 - (y - PAD.top) / plotH) * 2 * VIEW_DB - VIEW_DB;
  const nearestBand = (x: number) => {
    const f = Math.log10(Math.max(F_MIN, xToF(x)));
    let best = 0;
    EQ_FREQUENCIES.forEach((bf, i) => {
      if (Math.abs(Math.log10(bf) - f) < Math.abs(Math.log10(EQ_FREQUENCIES[best]) - f)) best = i;
    });
    return best;
  };

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || size.width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    const { gains: gs, spectrum: sp, analyser: an, hover: hv, hoverCut: hvCut, sampleRate: sr, lowCut: lc, highCut: hc, cutsEditable: editable } = drawState.current;
    const cuts = { lowCut: lc, highCut: hc };
    const accent = css('--accent', '#8b6cff');
    const accent2 = css('--accent-2', '#22d3ee');
    const grid = css('--grid', 'rgba(255,255,255,0.06)');
    const muted = css('--text-faint', '#6b7385');

    // Grid
    g.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    g.fillStyle = muted;
    g.strokeStyle = grid;
    g.lineWidth = 1;
    for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
      const x = Math.round(fx(f)) + 0.5;
      g.beginPath();
      g.moveTo(x, PAD.top);
      g.lineTo(x, PAD.top + plotH);
      g.stroke();
      g.textAlign = f === 20 ? 'left' : f === 20000 ? 'right' : 'center';
      g.fillText(fmtHz(f), x, height - 6);
    }
    g.textAlign = 'right';
    for (const db of [-12, -6, 0, 6, 12]) {
      const y = Math.round(fy(db)) + 0.5;
      g.strokeStyle = db === 0 ? 'rgba(255,255,255,0.16)' : grid;
      g.beginPath();
      g.moveTo(PAD.left, y);
      g.lineTo(PAD.left + plotW, y);
      g.stroke();
      g.fillText(`${db > 0 ? '+' : ''}${db}`, PAD.left - 6, y + 3);
    }

    const response = eqResponseDb(gs, curveFreqs, sr, cuts);
    const levelY = (db: number) => PAD.top + plotH * (1 - Math.min(1, Math.max(0, (db + 60) / 60)) * 0.82);

    // Voice spectrum: original (faint) and as shaped by the EQ.
    if (sp && sp.frequenciesHz.length > 1) {
      const shaped = eqResponseDb(gs, sp.frequenciesHz, sr, cuts);
      const path = (withEq: boolean) => {
        g.beginPath();
        g.moveTo(fx(sp.frequenciesHz[0]), PAD.top + plotH);
        sp.frequenciesHz.forEach((f, i) => g.lineTo(fx(f), levelY(sp.levelsDb[i] + (withEq ? shaped[i] : 0))));
        g.lineTo(fx(sp.frequenciesHz[sp.frequenciesHz.length - 1]), PAD.top + plotH);
        g.closePath();
      };
      path(false);
      g.fillStyle = 'rgba(255,255,255,0.045)';
      g.fill();
      path(true);
      const fill = g.createLinearGradient(0, PAD.top, 0, PAD.top + plotH);
      fill.addColorStop(0, hexToRgba(accent2, 0.28));
      fill.addColorStop(1, hexToRgba(accent2, 0.02));
      g.fillStyle = fill;
      g.fill();
    }

    // Live analyser
    if (an) {
      if (!fftBuffer.current || fftBuffer.current.length !== an.frequencyBinCount) fftBuffer.current = new Float32Array(an.frequencyBinCount);
      const data = fftBuffer.current;
      an.getFloatFrequencyData(data);
      const binHz = an.context.sampleRate / an.fftSize;
      g.beginPath();
      let started = false;
      for (let px = PAD.left; px <= PAD.left + plotW; px += 2) {
        const f = xToF(px);
        const bin = Math.min(data.length - 1, Math.round(f / binHz));
        const v = Number.isFinite(data[bin]) ? data[bin] : -140;
        const y = levelY(v + 30);
        if (!started) {
          g.moveTo(px, y);
          started = true;
        } else g.lineTo(px, y);
      }
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.lineWidth = 1;
      g.stroke();
    }

    // Response curve
    const zeroY = fy(0);
    g.beginPath();
    g.moveTo(fx(curveFreqs[0]), zeroY);
    curveFreqs.forEach((f, i) => g.lineTo(fx(f), fy(Math.max(-VIEW_DB, Math.min(VIEW_DB, response[i])))));
    g.lineTo(fx(curveFreqs[CURVE_POINTS - 1]), zeroY);
    g.closePath();
    g.fillStyle = hexToRgba(accent, 0.14);
    g.fill();
    g.beginPath();
    curveFreqs.forEach((f, i) => {
      const y = fy(Math.max(-VIEW_DB, Math.min(VIEW_DB, response[i])));
      if (i === 0) g.moveTo(fx(f), y);
      else g.lineTo(fx(f), y);
    });
    g.strokeStyle = accent;
    g.lineWidth = 2;
    g.shadowColor = hexToRgba(accent, 0.6);
    g.shadowBlur = 8;
    g.stroke();
    g.shadowBlur = 0;

    // Cut grips on the bottom edge, with a guide line up to the curve while a cut is in use.
    if (editable) {
      const bottom = PAD.top + plotH;
      for (const cut of ['low', 'high'] as const) {
        const f = cut === 'low' ? lc : hc;
        const inUse = cut === 'low' ? lc > LOW_CUT_OFF : hc < HIGH_CUT_OFF;
        const x = fx(Math.min(F_MAX, Math.max(F_MIN, f)));
        const active = hvCut === cut;
        if (inUse) {
          g.strokeStyle = hexToRgba(accent2, 0.45);
          g.setLineDash([3, 4]);
          g.beginPath();
          g.moveTo(x, PAD.top);
          g.lineTo(x, bottom - CUT_GRIP_HEIGHT);
          g.stroke();
          g.setLineDash([]);
        }
        g.fillStyle = active || inUse ? accent2 : 'rgba(34,211,238,0.35)';
        g.beginPath();
        g.roundRect(cut === 'low' ? x : x - 8, bottom - CUT_GRIP_HEIGHT, 8, CUT_GRIP_HEIGHT, 3);
        g.fill();
        if (active) {
          const label = `${cut === 'low' ? 'Low' : 'High'} cut ${inUse ? `${f >= 1000 ? `${Number((f / 1000).toFixed(2))} kHz` : `${Math.round(f)} Hz`}` : 'off'}`;
          g.font = '11px ui-sans-serif, system-ui, sans-serif';
          const w = g.measureText(label).width + 12;
          const lx = Math.min(Math.max(x - w / 2, PAD.left), PAD.left + plotW - w);
          g.fillStyle = 'rgba(10,12,18,0.92)';
          g.beginPath();
          g.roundRect(lx, bottom - CUT_GRIP_HEIGHT - 26, w, 20, 5);
          g.fill();
          g.fillStyle = '#fff';
          g.textAlign = 'left';
          g.fillText(label, lx + 6, bottom - CUT_GRIP_HEIGHT - 12);
        }
      }
    }

    // Band handles
    EQ_FREQUENCIES.forEach((f, i) => {
      const x = fx(f);
      const y = fy(gs[i] ?? 0);
      const active = hv === i && hvCut === null;
      g.beginPath();
      g.arc(x, y, active ? 7 : 5, 0, Math.PI * 2);
      g.fillStyle = active ? accent : '#11131a';
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = accent;
      g.stroke();
      if (active) {
        const label = `${fmtHz(f)}Hz ${(gs[i] ?? 0) > 0 ? '+' : ''}${(gs[i] ?? 0).toFixed(1)} dB`;
        g.font = '11px ui-sans-serif, system-ui, sans-serif';
        const w = g.measureText(label).width + 12;
        const lx = Math.min(Math.max(x - w / 2, PAD.left), PAD.left + plotW - w);
        const ly = y < PAD.top + 30 ? y + 12 : y - 30;
        g.fillStyle = 'rgba(10,12,18,0.92)';
        g.beginPath();
        g.roundRect(lx, ly, w, 20, 5);
        g.fill();
        g.fillStyle = '#fff';
        g.textAlign = 'left';
        g.fillText(label, lx + 6, ly + 14);
      }
    });
  }, [fx, fy, height, plotH, plotW, size.width, width]);

  useEffect(() => {
    draw();
  }, [draw, gains, spectrum, hover, hoverCut, lowCut, highCut, cutsEditable]);

  useEffect(() => {
    if (!live || !analyser) {
      draw();
      return;
    }
    let frame = 0;
    const loop = () => {
      draw();
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [live, analyser, draw]);

  const setBands = (updates: Map<number, number>) => {
    const next = [...latestGains.current];
    let changed = false;
    updates.forEach((db, i) => {
      const v = Math.round(Math.max(-EQ_RANGE, Math.min(EQ_RANGE, db)) * 2) / 2;
      if (next[i] !== v) {
        next[i] = v;
        changed = true;
      }
    });
    if (changed) onChange(next);
  };

  const local = (e: { clientX: number; clientY: number }) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  /** Which cut grip, if any, is under this point. */
  const cutAt = (x: number, y: number): Cut | null => {
    if (!onCutsChange || y < PAD.top + plotH - CUT_GRIP_HEIGHT - 4 || y > PAD.top + plotH + 6) return null;
    const { lowCut: lc, highCut: hc } = latestCuts.current;
    const dLow = Math.abs(x - (fx(lc) + 4));
    const dHigh = Math.abs(x - (fx(hc) - 4));
    if (Math.min(dLow, dHigh) > 12) return null;
    return dLow <= dHigh ? 'low' : 'high';
  };

  const setCut = (cut: Cut, frequency: number) => {
    if (!onCutsChange) return;
    const { lowCut: lc, highCut: hc } = latestCuts.current;
    if (cut === 'low') {
      // Snap to "off" near the left edge.
      const f = frequency < LOW_CUT_OFF * 1.12 ? LOW_CUT_OFF : Math.round(Math.min(LOW_CUT_MAX, frequency));
      if (f !== lc) onCutsChange(f, hc);
    } else {
      const f = frequency > HIGH_CUT_OFF * 0.94 ? HIGH_CUT_OFF : Math.round(Math.max(HIGH_CUT_MIN, frequency) / 10) * 10;
      if (f !== hc) onCutsChange(lc, f);
    }
  };

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const { x, y } = local(e);
    const cut = cutAt(x, y);
    drag.current = { lastX: x, lastY: y, cut };
    if (cut) {
      setHoverCut(cut);
      return;
    }
    const band = nearestBand(x);
    setHover(band);
    setBands(new Map([[band, yToDb(y)]]));
  };

  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = local(e);
    const band = nearestBand(x);
    if (!drag.current) {
      setHover(band);
      setHoverCut(cutAt(x, y));
      return;
    }
    if (drag.current.cut) {
      setCut(drag.current.cut, xToF(Math.min(PAD.left + plotW, Math.max(PAD.left, x))));
      return;
    }
    // Every band crossed since the last event gets the interpolated height, so fast sweeps draw a smooth curve.
    const { lastX, lastY } = drag.current;
    const updates = new Map<number, number>([[band, yToDb(y)]]);
    const [x0, x1] = lastX < x ? [lastX, x] : [x, lastX];
    EQ_FREQUENCIES.forEach((f, i) => {
      const bx = fx(f);
      if (bx > x0 && bx < x1 && x1 - x0 > 0) {
        const t = (bx - lastX) / (x - lastX);
        updates.set(i, yToDb(lastY + (y - lastY) * t));
      }
    });
    drag.current = { lastX: x, lastY: y, cut: null };
    setHover(band);
    setBands(updates);
  };

  const endDrag = () => {
    drag.current = null;
  };

  useWheelSteps(canvasRef, (steps, e) => {
    const { x, y } = local(e);
    const cut = cutAt(x, y);
    if (cut) {
      // One notch is a twelfth of an octave (a semitone), Shift a quarter of that.
      const f = cut === 'low' ? latestCuts.current.lowCut : latestCuts.current.highCut;
      setCut(cut, f * Math.pow(2, (steps * (e.shiftKey ? 0.25 : 1)) / 12));
      return;
    }
    const band = nearestBand(x);
    setHover(band);
    setBands(new Map([[band, (latestGains.current[band] ?? 0) + steps * (e.shiftKey ? 0.5 : 1)]]));
  });

  return (
    <div ref={wrapRef} className="eq-curve">
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={() => {
          if (drag.current) return;
          setHover(null);
          setHoverCut(null);
        }}
        onDoubleClick={(e) => {
          const { x, y } = local(e);
          const cut = cutAt(x, y);
          if (cut) setCut(cut, cut === 'low' ? LOW_CUT_OFF : HIGH_CUT_OFF);
          else setBands(new Map([[nearestBand(x), 0]]));
        }}
        style={{ width: '100%', height, cursor: hoverCut ? 'ew-resize' : undefined }}
        role="img"
        aria-label="Equaliser curve. Drag to draw, scroll to adjust a band. The grips on the bottom edge are the low and high cut."
      />
    </div>
  );
}

function hexToRgba(color: string, alpha: number): string {
  const hex = color.replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(hex)) return color;
  const n = parseInt(hex, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

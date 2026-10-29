import { useCallback, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { useWheelSteps } from '../hooks/hooks';

export interface ValueControlProps {
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  onChange: (value: number) => void;
  /** Snap to the default when within this distance. */
  snap?: number;
  /** Change per wheel notch (Shift for one `step`). Defaults to 1/48 of the range. */
  wheelStep?: number;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function quantize(v: number, step: number, min: number): number {
  const q = Math.round((v - min) / step) * step + min;
  return Number(q.toFixed(6));
}

/**
 * Shared interaction model for faders and knobs:
 * drag (Shift = fine), scroll wheel (Shift = fine), arrow/page/home/end keys, double-click to reset.
 */
function useValueControl<T extends HTMLElement | SVGElement>(
  ref: RefObject<T>,
  props: ValueControlProps,
  options: { pixelsForRange: () => number; valueAtPointer?: (e: PointerEvent<T>) => number | null },
) {
  const { min, max, step, defaultValue, onChange, snap } = props;
  const latest = useRef(props);
  latest.current = props;
  const drag = useRef<{ raw: number; lastY: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const emit = useCallback(
    (raw: number) => {
      let v = clamp(raw, min, max);
      if (snap && Math.abs(v - defaultValue) < snap) v = defaultValue;
      v = clamp(quantize(v, step, min), min, max);
      if (v !== latest.current.value) onChange(v);
    },
    [min, max, step, defaultValue, snap, onChange],
  );

  const wheelStep = props.wheelStep ?? Math.max(step, Math.round((max - min) / 48 / step) * step);
  useWheelSteps(ref, (steps, e) => emit(latest.current.value + steps * (e.shiftKey ? step : wheelStep)));

  const handlers = {
    onPointerDown: (e: PointerEvent<T>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      (ref.current as HTMLElement | null)?.focus?.();
      let start = latest.current.value;
      const jump = options.valueAtPointer?.(e);
      if (jump !== null && jump !== undefined) {
        start = jump;
        emit(jump);
      }
      drag.current = { raw: start, lastY: e.clientY };
      setDragging(true);
    },
    onPointerMove: (e: PointerEvent<T>) => {
      const d = drag.current;
      if (!d) return;
      const dy = e.clientY - d.lastY;
      d.lastY = e.clientY;
      const scale = (max - min) / Math.max(40, options.pixelsForRange());
      d.raw = clamp(d.raw - dy * scale * (e.shiftKey ? 0.15 : 1), min, max);
      emit(d.raw);
    },
    onPointerUp: () => {
      drag.current = null;
      setDragging(false);
    },
    onPointerCancel: () => {
      drag.current = null;
      setDragging(false);
    },
    onDoubleClick: () => emit(defaultValue),
    onKeyDown: (e: KeyboardEvent<T>) => {
      const v = latest.current.value;
      const big = Math.max(step * 10, wheelStep * 4);
      const next: Record<string, number> = {
        ArrowUp: v + step,
        ArrowRight: v + step,
        ArrowDown: v - step,
        ArrowLeft: v - step,
        PageUp: v + big,
        PageDown: v - big,
        Home: min,
        End: max,
        Delete: defaultValue,
        Backspace: defaultValue,
      };
      if (e.key in next) {
        e.preventDefault();
        emit(next[e.key]);
      }
    },
  };

  return { handlers, dragging };
}

export interface FaderProps extends ValueControlProps {
  label: string;
  format: (v: number) => string;
  hint?: string;
  bipolar?: boolean;
  /** Small caption under the label (e.g. a frequency). */
  caption?: string;
  height?: number;
  accent?: string;
}

/** Vertical mixer-style fader. Click anywhere on the track to jump, drag the cap, or scroll. */
export function Fader(props: FaderProps) {
  const { label, value, min, max, defaultValue, format, hint, bipolar, caption, height = 168, accent } = props;
  const trackRef = useRef<HTMLDivElement>(null);
  const { handlers, dragging } = useValueControl(trackRef, props, {
    pixelsForRange: () => trackRef.current?.clientHeight ?? height,
    valueAtPointer: (e) => {
      if ((e.target as HTMLElement).classList.contains('fader-cap')) return null;
      const rect = trackRef.current!.getBoundingClientRect();
      const pad = 10;
      const t = 1 - (e.clientY - rect.top - pad) / Math.max(1, rect.height - 2 * pad);
      return min + clamp(t, 0, 1) * (max - min);
    },
  });

  const pct = ((value - min) / (max - min)) * 100;
  const origin = bipolar ? ((defaultValue - min) / (max - min)) * 100 : 0;
  const fillBottom = Math.min(pct, origin);
  const fillHeight = Math.abs(pct - origin);
  const changed = Math.abs(value - defaultValue) > 1e-9;

  return (
    <div className={`fader${dragging ? ' is-dragging' : ''}${changed ? ' is-changed' : ''}`} title={hint} style={accent ? ({ '--accent-color': accent } as CSSProperties) : undefined}>
      <output className="fader-value">{format(value)}</output>
      <div
        ref={trackRef}
        className="fader-track"
        style={{ height }}
        role="slider"
        tabIndex={0}
        aria-label={caption ? `${label} ${caption}` : label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={format(value)}
        {...handlers}
      >
        <div className="fader-rail">
          {bipolar && <div className="fader-origin" style={{ bottom: `${origin}%` }} />}
          <div className="fader-fill" style={{ bottom: `${fillBottom}%`, height: `${fillHeight}%` }} />
        </div>
        <div className="fader-cap" style={{ bottom: `calc((100% - 20px) * ${pct / 100})` }} />
      </div>
      <div className="fader-label">{label}</div>
      {caption && <div className="fader-caption">{caption}</div>}
    </div>
  );
}

export interface KnobProps extends ValueControlProps {
  label: string;
  format: (v: number) => string;
  hint?: string;
  size?: number;
  bipolar?: boolean;
}

const KNOB_SWEEP = 270;

/** Rotary knob: drag up/down or scroll to turn. */
export function Knob(props: KnobProps) {
  const { label, value, min, max, defaultValue, format, hint, size = 64, bipolar } = props;
  const ref = useRef<HTMLDivElement>(null);
  const { handlers, dragging } = useValueControl(ref, props, { pixelsForRange: () => 220 });

  const t = (value - min) / (max - min);
  const startAngle = -KNOB_SWEEP / 2;
  const angle = startAngle + t * KNOB_SWEEP;
  const originAngle = bipolar ? startAngle + ((defaultValue - min) / (max - min)) * KNOB_SWEEP : startAngle;
  const r = size / 2 - 5;
  const c = size / 2;
  const arc = (from: number, to: number) => {
    const [a0, a1] = from <= to ? [from, to] : [to, from];
    const p = (deg: number) => {
      const rad = ((deg - 90) * Math.PI) / 180;
      return `${c + r * Math.cos(rad)} ${c + r * Math.sin(rad)}`;
    };
    return `M ${p(a0)} A ${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${p(a1)}`;
  };

  return (
    <div className={`knob${dragging ? ' is-dragging' : ''}${Math.abs(value - defaultValue) > 1e-9 ? ' is-changed' : ''}`} title={hint}>
      <div
        ref={ref}
        className="knob-dial"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={format(value)}
        style={{ width: size, height: size }}
        {...handlers}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
          <path className="knob-track" d={arc(startAngle, startAngle + KNOB_SWEEP)} />
          {Math.abs(angle - originAngle) > 0.5 && <path className="knob-arc" d={arc(originAngle, angle)} />}
          <g transform={`rotate(${angle} ${c} ${c})`}>
            <circle className="knob-body" cx={c} cy={c} r={r - 7} />
            <line className="knob-pointer" x1={c} y1={c - (r - 9)} x2={c} y2={c - (r - 20)} />
          </g>
        </svg>
      </div>
      <output className="knob-value">{format(value)}</output>
      <div className="knob-label">{label}</div>
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: string }) {
  return (
    <label className="toggle" title={hint}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
      <span className="toggle-label">{label}</span>
    </label>
  );
}

import { useCallback, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { useWheelSteps } from '../hooks/hooks';
import { hintProps } from './hints';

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
  /** 'log' spreads the range evenly per octave (for frequencies and times). `min` must be > 0. */
  scale?: 'linear' | 'log';
  /** Factor between the stored value and the number a person types (100 for values shown as percent). */
  editScale?: number;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function quantize(v: number, step: number, min: number): number {
  const q = Math.round((v - min) / step) * step + min;
  return Number(q.toFixed(6));
}

/** Position of `value` along the control's travel, 0..1, honouring the log scale. */
function toTravel(value: number, min: number, max: number, scale: ValueControlProps['scale']): number {
  if (scale === 'log') return clamp(Math.log(Math.max(value, min) / min) / Math.log(max / min), 0, 1);
  return clamp((value - min) / (max - min), 0, 1);
}

function fromTravel(t: number, min: number, max: number, scale: ValueControlProps['scale']): number {
  t = clamp(t, 0, 1);
  return scale === 'log' ? min * Math.pow(max / min, t) : min + t * (max - min);
}

/**
 * Shared interaction model for faders and knobs:
 * drag (Shift = fine), scroll wheel (Shift = fine), arrow/page/home/end keys, double-click to reset.
 * All gestures work on the control's travel (0..1), so linear and log controls feel the same.
 */
function useValueControl<T extends HTMLElement | SVGElement>(
  ref: RefObject<T>,
  props: ValueControlProps,
  options: { pixelsForRange: () => number; travelAtPointer?: (e: PointerEvent<T>) => number | null },
) {
  const { min, max, step, defaultValue, onChange, snap, scale } = props;
  const latest = useRef(props);
  latest.current = props;
  const drag = useRef<{ travel: number; lastY: number } | null>(null);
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

  const travel = () => toTravel(latest.current.value, min, max, scale);
  const emitTravel = (t: number) => emit(fromTravel(t, min, max, scale));
  /** Moves by a value amount on linear controls, or by the same share of the travel on log controls. */
  const nudge = (amount: number) => {
    const current = latest.current.value;
    if (scale !== 'log') {
      emit(current + amount);
      return;
    }
    // Low on a log control a share of the travel is less than one step and would round back to
    // where it was: move one step at least.
    const next = fromTravel(travel() + amount / (max - min), min, max, scale);
    emit(Math.abs(next - current) >= step ? next : current + Math.sign(amount) * step);
  };

  const wheelStep = props.wheelStep ?? Math.max(step, Math.round((max - min) / 48 / step) * step);
  const fineStep = scale === 'log' ? wheelStep / 5 : step;
  useWheelSteps(ref, (steps, e) => nudge(steps * (e.shiftKey ? fineStep : wheelStep)));

  const handlers = {
    onPointerDown: (e: PointerEvent<T>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      (ref.current as HTMLElement | null)?.focus?.();
      let start = travel();
      const jump = options.travelAtPointer?.(e);
      if (jump !== null && jump !== undefined) {
        start = jump;
        emitTravel(jump);
      }
      drag.current = { travel: start, lastY: e.clientY };
      setDragging(true);
    },
    onPointerMove: (e: PointerEvent<T>) => {
      const d = drag.current;
      if (!d) return;
      const dy = e.clientY - d.lastY;
      d.lastY = e.clientY;
      d.travel = clamp(d.travel - (dy / Math.max(40, options.pixelsForRange())) * (e.shiftKey ? 0.15 : 1), 0, 1);
      emitTravel(d.travel);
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
      const big = Math.max(step * 10, wheelStep * 4);
      const moves: Record<string, () => void> = {
        ArrowUp: () => nudge(fineStep),
        ArrowRight: () => nudge(fineStep),
        ArrowDown: () => nudge(-fineStep),
        ArrowLeft: () => nudge(-fineStep),
        PageUp: () => nudge(big),
        PageDown: () => nudge(-big),
        Home: () => emit(min),
        End: () => emit(max),
        Delete: () => emit(defaultValue),
        Backspace: () => emit(defaultValue),
      };
      if (e.key in moves) {
        e.preventDefault();
        moves[e.key]();
      }
    },
  };

  return { handlers, dragging, travel: toTravel(props.value, min, max, scale), emit };
}

/**
 * The value readout of a control. Click it (or press Enter on it) to type an exact number;
 * Enter or leaving the field applies it, Escape cancels.
 */
function ValueReadout({ className, props, format, emit }: { className: string; props: ValueControlProps; format: (v: number) => string; emit: (v: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const editScale = props.editScale ?? 1;

  if (text === null) {
    return (
      <output
        className={`${className} is-editable`}
        tabIndex={0}
        title="Click to type a value"
        onClick={() => setText(String(Number((props.value * editScale).toFixed(3))))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') setText(String(Number((props.value * editScale).toFixed(3))));
        }}
      >
        {format(props.value)}
      </output>
    );
  }

  const commit = () => {
    const parsed = Number.parseFloat(text.replace(',', '.'));
    if (Number.isFinite(parsed)) emit(parsed / editScale);
    setText(null);
  };
  return (
    <input
      className={`${className} value-input`}
      value={text}
      autoFocus
      inputMode="decimal"
      aria-label="Exact value"
      onFocus={(e) => e.target.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') commit();
        else if (e.key === 'Escape') setText(null);
      }}
    />
  );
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
  /** Dimmed: the control has no effect right now (the amount it belongs to is at zero). */
  idle?: boolean;
}

/** Vertical mixer-style fader. Click anywhere on the track to jump, drag the cap, or scroll. */
export function Fader(props: FaderProps) {
  const { label, value, min, max, defaultValue, format, hint, bipolar, caption, height = 168, accent } = props;
  const trackRef = useRef<HTMLDivElement>(null);
  const { handlers, dragging, travel, emit } = useValueControl(trackRef, props, {
    pixelsForRange: () => trackRef.current?.clientHeight ?? height,
    travelAtPointer: (e) => {
      if ((e.target as HTMLElement).classList.contains('fader-cap')) return null;
      const rect = trackRef.current!.getBoundingClientRect();
      const pad = 10;
      return clamp(1 - (e.clientY - rect.top - pad) / Math.max(1, rect.height - 2 * pad), 0, 1);
    },
  });

  const pct = travel * 100;
  const origin = bipolar ? toTravel(defaultValue, min, max, props.scale) * 100 : 0;
  const fillBottom = Math.min(pct, origin);
  const fillHeight = Math.abs(pct - origin);
  const changed = Math.abs(value - defaultValue) > 1e-9;

  return (
    <div
      className={`fader${dragging ? ' is-dragging' : ''}${changed ? ' is-changed' : ''}${props.idle ? ' is-idle' : ''}`}
      style={accent ? ({ '--accent-color': accent } as CSSProperties) : undefined}
      {...hintProps(caption ? `${label} ${caption}` : label, hint)}
    >
      <ValueReadout className="fader-value" props={props} format={format} emit={emit} />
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
  /** Dimmed: the control has no effect right now (the amount it belongs to is at zero). */
  idle?: boolean;
}

const KNOB_SWEEP = 270;

/** Rotary knob: drag up/down or scroll to turn. */
export function Knob(props: KnobProps) {
  const { label, value, min, max, defaultValue, format, hint, size = 64, bipolar } = props;
  const ref = useRef<HTMLDivElement>(null);
  const { handlers, dragging, travel, emit } = useValueControl(ref, props, { pixelsForRange: () => 220 });

  const startAngle = -KNOB_SWEEP / 2;
  const angle = startAngle + travel * KNOB_SWEEP;
  const originAngle = bipolar ? startAngle + toTravel(defaultValue, min, max, props.scale) * KNOB_SWEEP : startAngle;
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
    <div
      className={`knob${dragging ? ' is-dragging' : ''}${Math.abs(value - defaultValue) > 1e-9 ? ' is-changed' : ''}${props.idle ? ' is-idle' : ''}`}
      style={{ width: size + 22 }}
      {...hintProps(label, hint)}
    >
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
      <ValueReadout className="knob-value" props={props} format={format} emit={emit} />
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

export interface StepperOption {
  value: number;
  label: string;
}

/** A discrete choice (musical key, scale, interval). Scroll, use the arrows or arrow keys to step through. */
export function Stepper({ label, value, options, onChange, hint, width = 120, idle }: { label: string; value: number; options: StepperOption[]; onChange: (v: number) => void; hint?: string; width?: number; idle?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  const latest = useRef({ index, onChange, options });
  latest.current = { index, onChange, options };
  const step = (delta: number) => {
    const { index: i, options: opts, onChange: change } = latest.current;
    const next = clamp(i + delta, 0, opts.length - 1);
    if (next !== i) change(opts[next].value);
  };
  useWheelSteps(ref, (steps) => step(steps > 0 ? 1 : -1));

  return (
    <div className={`stepper${idle ? ' is-idle' : ''}`} style={{ width }} {...hintProps(label, hint)}>
      <div
        ref={ref}
        className="stepper-box"
        role="spinbutton"
        tabIndex={0}
        aria-label={label}
        aria-valuenow={index}
        aria-valuemin={0}
        aria-valuemax={options.length - 1}
        aria-valuetext={options[index]?.label}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
            e.preventDefault();
            step(1);
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
            e.preventDefault();
            step(-1);
          }
        }}
      >
        <button type="button" tabIndex={-1} aria-label={`Previous ${label}`} onClick={() => step(-1)} disabled={index <= 0}>
          ‹
        </button>
        <span className="stepper-value">{options[index]?.label ?? '–'}</span>
        <button type="button" tabIndex={-1} aria-label={`Next ${label}`} onClick={() => step(1)} disabled={index >= options.length - 1}>
          ›
        </button>
      </div>
      <div className="stepper-label">{label}</div>
    </div>
  );
}

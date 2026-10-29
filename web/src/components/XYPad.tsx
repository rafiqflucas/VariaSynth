import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useWheelSteps } from '../hooks/hooks';

interface Axis {
  min: number;
  max: number;
  step: number;
  wheelStep: number;
  label: string;
  low: string;
  high: string;
  format: (v: number) => string;
}

interface XYPadProps {
  x: number;
  y: number;
  xAxis: Axis;
  yAxis: Axis;
  onChange: (x: number, y: number) => void;
  size?: number;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const quantize = (v: number, step: number) => Number((Math.round(v / step) * step).toFixed(4));

/**
 * Two-dimensional "voice shape" control: drag the puck anywhere. Scroll changes the vertical axis,
 * Shift+scroll (or horizontal trackpad scroll) the horizontal one. Double-click to centre.
 */
export function XYPad({ x, y, xAxis, yAxis, onChange, size = 220 }: XYPadProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const latest = useRef({ x, y });
  latest.current = { x, y };

  const emit = (nx: number, ny: number) => {
    const qx = clamp(quantize(nx, xAxis.step), xAxis.min, xAxis.max);
    const qy = clamp(quantize(ny, yAxis.step), yAxis.min, yAxis.max);
    if (qx !== latest.current.x || qy !== latest.current.y) onChange(qx, qy);
  };

  const fromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const rect = ref.current!.getBoundingClientRect();
    const tx = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    const ty = clamp(1 - (e.clientY - rect.top) / rect.height, 0, 1);
    emit(xAxis.min + tx * (xAxis.max - xAxis.min), yAxis.min + ty * (yAxis.max - yAxis.min));
  };

  useWheelSteps(ref, (steps, e) => {
    const horizontal = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (horizontal) emit(latest.current.x + steps * xAxis.wheelStep, latest.current.y);
    else emit(latest.current.x, latest.current.y + steps * yAxis.wheelStep);
  });

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const { x: cx, y: cy } = latest.current;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [cx - xAxis.wheelStep, cy],
      ArrowRight: [cx + xAxis.wheelStep, cy],
      ArrowUp: [cx, cy + yAxis.wheelStep],
      ArrowDown: [cx, cy - yAxis.wheelStep],
      Home: [0, 0],
    };
    if (e.key in moves) {
      e.preventDefault();
      emit(...moves[e.key]);
    }
  };

  const px = ((x - xAxis.min) / (xAxis.max - xAxis.min)) * 100;
  const py = (1 - (y - yAxis.min) / (yAxis.max - yAxis.min)) * 100;

  return (
    <div className="xypad-wrap">
      <div className="xypad-y-label" aria-hidden="true">
        <span>{yAxis.high}</span>
        <strong>{yAxis.label}</strong>
        <span>{yAxis.low}</span>
      </div>
      <div>
        <div
          ref={ref}
          className={`xypad${dragging ? ' is-dragging' : ''}`}
          style={{ width: size, height: size }}
          role="slider"
          tabIndex={0}
          aria-label={`${yAxis.label} and ${xAxis.label}`}
          aria-valuetext={`${yAxis.label} ${yAxis.format(y)}, ${xAxis.label} ${xAxis.format(x)}`}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            e.currentTarget.focus();
            setDragging(true);
            fromPointer(e);
          }}
          onPointerMove={(e) => dragging && fromPointer(e)}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
          onDoubleClick={() => emit(0, 0)}
          onKeyDown={onKeyDown}
        >
          <div className="xypad-grid" aria-hidden="true" />
          <div className="xypad-cross-x" style={{ top: `${py}%` }} aria-hidden="true" />
          <div className="xypad-cross-y" style={{ left: `${px}%` }} aria-hidden="true" />
          <div className="xypad-puck" style={{ left: `${px}%`, top: `${py}%` }}>
            <span className="xypad-readout">
              {yAxis.format(y)} · {xAxis.format(x)}
            </span>
          </div>
        </div>
        <div className="xypad-x-label" aria-hidden="true">
          <span>{xAxis.low}</span>
          <strong>{xAxis.label}</strong>
          <span>{xAxis.high}</span>
        </div>
      </div>
    </div>
  );
}

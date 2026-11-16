import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { audioEngine } from '../audio/engine';
import { annotateMarks } from '../audio/marks';
import { formatTime } from '../audio/settings';
import { toShifterSource, type VoiceSource } from '../audio/source';
import { useEngine, useShortcuts, useStickyInset } from '../hooks/hooks';
import { LoopIcon, PauseIcon, PlayIcon, Spinner, StopIcon, XIcon } from './Icons';
import { Waveform } from './Waveform';

interface TransportProps {
  source: VoiceSource | null;
  loading?: boolean;
  /** Extra controls on the right (e.g. export). */
  actions?: ReactNode;
  /** A compact control shown beside the level meter (e.g. the output knob). */
  extra?: ReactNode;
  /** Small readouts shown under the buttons (e.g. the resulting pitch). */
  info?: ReactNode;
  pitchScale?: number;
  showContour?: boolean;
  shortcuts?: boolean;
  /** Keeps the transport visible while the page scrolls. */
  sticky?: boolean;
  /** Length of the tuned result in seconds, when it differs from the source (speed, pauses…): the clock shows result time. */
  resultSeconds?: number;
}

/** Play/pause, loop (whole clip or a selected phrase), loudness-matched A/B compare, level meter and a seekable waveform. */
export function Transport({ source, loading, actions, extra, info, pitchScale = 1, showContour = false, shortcuts = true, sticky = false, resultSeconds }: TransportProps) {
  const engine = useEngine();
  const root = useRef<HTMLDivElement>(null);
  useStickyInset(root, '--sticky-top');
  const active = !!source && engine.sourceKey === source.key;
  const position = active ? engine.position : 0;
  const duration = source?.duration ?? 0;
  const hasRegion = active && engine.loopEnd > engine.loopStart;
  // While the original plays, the clock is in source time; otherwise in the time of the tuned result.
  const clockScale = !engine.bypass && resultSeconds && duration > 0 ? resultSeconds / duration : 1;
  const phrases = useMemo(
    () => (source ? annotateMarks(toShifterSource(source)).phrases.map((p) => ({ start: p.start / source.sampleRate, end: p.end / source.sampleRate })) : undefined),
    [source],
  );

  useShortcuts((e) => {
    if (!active || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Space') {
      e.preventDefault();
      audioEngine.toggle();
    } else if (e.key === 'b' || e.key === 'B') {
      audioEngine.setBypass(!engine.bypass);
    } else if (e.key === 'l' || e.key === 'L') {
      audioEngine.setLoop(!engine.loop);
    } else if (e.key === 'Escape' && hasRegion) {
      audioEngine.setLoopRegion(0, 0);
    }
  }, shortcuts);

  return (
    <div className={`transport panel${sticky ? ' is-sticky' : ''}`} ref={root}>
      <div className="transport-bar">
        <button
          className="btn-round btn-play"
          onClick={() => audioEngine.toggle()}
          disabled={!active}
          aria-label={engine.playing && active ? 'Pause' : 'Play'}
          title="Play / pause (Space)"
        >
          {loading ? <Spinner size={18} /> : engine.playing && active ? <PauseIcon size={20} /> : <PlayIcon size={20} />}
        </button>
        <button className="icon-btn" onClick={() => audioEngine.stop()} disabled={!active} aria-label="Stop" title="Stop">
          <StopIcon />
        </button>
        <button
          className={`icon-btn${engine.loop ? ' is-on' : ''}`}
          onClick={() => audioEngine.setLoop(!engine.loop)}
          aria-pressed={engine.loop}
          aria-label="Loop"
          title="Loop (L). Double-click a phrase in the waveform, or drag across it, to loop just that part."
        >
          <LoopIcon />
        </button>
        {hasRegion && (
          <span className="loop-region" title="Only this part plays">
            {formatTime(engine.loopStart)}–{formatTime(engine.loopEnd)}
            <button aria-label="Clear the selection" title="Clear the selection (Esc)" onClick={() => audioEngine.setLoopRegion(0, 0)}>
              <XIcon size={12} />
            </button>
          </span>
        )}
        <div className="segmented ab-switch" role="group" aria-label="Compare" title="Compare with the original (B)">
          <button className={engine.bypass ? 'is-on' : ''} onClick={() => audioEngine.setBypass(true)} aria-pressed={engine.bypass}>
            Original
          </button>
          <button className={!engine.bypass ? 'is-on' : ''} onClick={() => audioEngine.setBypass(false)} aria-pressed={!engine.bypass}>
            Tuned
          </button>
        </div>
        <label className="check-chip" title="Plays the original as loud as the tuned version, so you judge the character rather than the volume.">
          <input type="checkbox" checked={engine.matchLoudness} onChange={(e) => audioEngine.setMatchLoudness(e.target.checked)} />
          Equal loudness
        </label>
        <div className="transport-time" aria-live="off">
          <span>{formatTime(position * clockScale)}</span>
          <span className="faint"> / {formatTime(duration * clockScale)}</span>
        </div>
        <OutputMeter running={active && engine.playing} />
        {extra}
        <div className="transport-actions">{actions}</div>
      </div>
      {info && <div className="transport-info">{info}</div>}
      <Waveform
        samples={source?.samples ?? null}
        duration={duration}
        position={position}
        onSeek={active ? (t) => audioEngine.seek(t) : undefined}
        region={hasRegion ? { start: engine.loopStart, end: engine.loopEnd } : null}
        onRegion={active ? (a, b) => audioEngine.setLoopRegion(a, b) : undefined}
        phrases={phrases}
        contour={showContour ? source?.analysis.contour : null}
        pitchScale={pitchScale}
      />
    </div>
  );
}

const METER_FLOOR = -48;

/** Peak meter for the playing audio with a peak-hold tick. Turns amber while the safety limiter is holding peaks down. */
function OutputMeter({ running }: { running: boolean }) {
  const bar = useRef<HTMLDivElement>(null);
  const hold = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let frame = 0;
    let level = METER_FLOOR;
    let held = METER_FLOOR;
    let heldAt = 0;
    const pct = (db: number) => `${Math.max(0, Math.min(1, (db - METER_FLOOR) / -METER_FLOOR)) * 100}%`;
    const tick = (now: number) => {
      const peak = running ? Math.max(METER_FLOOR, audioEngine.outputPeakDb()) : METER_FLOOR;
      level = peak > level ? peak : Math.max(peak, level - 1.2);
      if (level >= held || now - heldAt > 1200) {
        held = level;
        heldAt = now;
      }
      if (bar.current) {
        bar.current.style.width = pct(level);
        bar.current.classList.toggle('is-hot', running && audioEngine.limiterReductionDb() < -1);
      }
      if (hold.current) hold.current.style.left = pct(held);
      if (running || level > METER_FLOOR) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [running]);

  return (
    <div className="out-meter" role="img" aria-label="Output level" title="Output level. Amber means the limiter is catching peaks: lower Output or the boosts.">
      <div ref={bar} className="out-meter-bar" />
      <div ref={hold} className="out-meter-hold" />
    </div>
  );
}

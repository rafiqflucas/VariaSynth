import type { ReactNode } from 'react';
import { audioEngine } from '../audio/engine';
import { formatTime } from '../audio/settings';
import type { VoiceSource } from '../audio/source';
import { useEngine, useShortcuts } from '../hooks/hooks';
import { LoopIcon, PauseIcon, PlayIcon, Spinner, StopIcon } from './Icons';
import { Waveform } from './Waveform';

interface TransportProps {
  source: VoiceSource | null;
  loading?: boolean;
  /** Extra controls on the right (e.g. export). */
  actions?: ReactNode;
  pitchScale?: number;
  showContour?: boolean;
  shortcuts?: boolean;
}

/** Play/pause, loop, A/B compare and a seekable waveform for the shared audio engine. */
export function Transport({ source, loading, actions, pitchScale = 1, showContour = false, shortcuts = true }: TransportProps) {
  const engine = useEngine();
  const active = !!source && engine.sourceKey === source.key;
  const position = active ? engine.position : 0;
  const duration = source?.duration ?? 0;

  useShortcuts((e) => {
    if (!active || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Space') {
      e.preventDefault();
      audioEngine.toggle();
    } else if (e.key === 'b' || e.key === 'B') {
      audioEngine.setBypass(!engine.bypass);
    } else if (e.key === 'l' || e.key === 'L') {
      audioEngine.setLoop(!engine.loop);
    }
  }, shortcuts);

  return (
    <div className="transport panel">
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
          title="Loop (L)"
        >
          <LoopIcon />
        </button>
        <div className="segmented ab-switch" role="group" aria-label="Compare" title="Compare with the original (B)">
          <button className={engine.bypass ? 'is-on' : ''} onClick={() => audioEngine.setBypass(true)} aria-pressed={engine.bypass}>
            Original
          </button>
          <button className={!engine.bypass ? 'is-on' : ''} onClick={() => audioEngine.setBypass(false)} aria-pressed={!engine.bypass}>
            Tuned
          </button>
        </div>
        <div className="transport-time" aria-live="off">
          <span>{formatTime(position)}</span>
          <span className="faint"> / {formatTime(duration)}</span>
        </div>
        <div className="transport-actions">{actions}</div>
      </div>
      <Waveform
        samples={source?.samples ?? null}
        duration={duration}
        position={position}
        onSeek={active ? (t) => audioEngine.seek(t) : undefined}
        contour={showContour ? source?.analysis.contour : null}
        pitchScale={pitchScale}
      />
    </div>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import type { SpeechClip, SpeechEngineInfo, TuningSettings, VoiceProfile } from '../api/types';
import { audioEngine } from '../audio/engine';
import { exportTunedWav } from '../audio/render';
import { withMatch } from '../audio/settings';
import { loadClip, type VoiceSource } from '../audio/source';
import { safeFileName } from '../audio/wav';
import { EmptyState, Panel } from '../components/common';
import { Knob, Toggle } from '../components/controls';
import { CheckIcon, DownloadIcon, PlayIcon, Spinner, SpeakIcon, TrashIcon } from '../components/Icons';
import { toast } from '../components/Toaster';
import { Transport } from '../components/Transport';
import { useAsync } from '../hooks/hooks';

const SAMPLES = [
  'Hello! This is my custom voice, built and tuned with VariaSynth.',
  'Welcome back. Your package will arrive on Thursday between nine and eleven in the morning.',
  'Once upon a time, in a kingdom by the sea, there lived a curious little dragon who was afraid of the dark.',
  'Breaking news: scientists have discovered that cats really do understand every word we say. They just don’t care.',
];

export function Speak({ voice, settings }: { voice: VoiceProfile; settings: TuningSettings }) {
  const engines = useAsync(() => api.engines(), []);
  const clips = useAsync(() => api.clips(voice.id), [voice.id]);
  const [engineId, setEngineId] = useState<string | null>(null);
  const [options, setOptions] = useState<Record<string, Record<string, number>>>({});
  const [text, setText] = useState(SAMPLES[0]);
  const [matchVoice, setMatchVoice] = useState(true);
  const [applyTuning, setApplyTuning] = useState(true);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState<SpeechClip | null>(null);
  const [source, setSource] = useState<VoiceSource | null>(null);
  const [loadingClip, setLoadingClip] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);

  // Default to the best available engine: a cloning engine if one is configured.
  useEffect(() => {
    if (engineId || !engines.data) return;
    const best = [...engines.data].filter((e) => e.available).sort((a, b) => Number(b.clonesVoice) - Number(a.clonesVoice))[0];
    if (best) setEngineId(best.id);
  }, [engines.data, engineId]);

  const engine = engines.data?.find((e) => e.id === engineId) ?? null;
  const engineOptions = useMemo(() => {
    if (!engine) return {};
    return Object.fromEntries(engine.options.map((o) => [o.key, options[engine.id]?.[o.key] ?? o.defaultValue]));
  }, [engine, options]);

  const effectiveFor = (clip: SpeechClip | null) => withMatch(settings, matchVoice ? clip?.match : null, applyTuning);
  const effective = useMemo(() => withMatch(settings, matchVoice ? active?.match : null, applyTuning), [settings, matchVoice, active, applyTuning]);

  useEffect(() => {
    if (source && audioEngine.isLoaded(source.key)) audioEngine.setSettings(effective);
  }, [effective, source]);

  useEffect(
    () => () => {
      audioEngine.pause();
    },
    [],
  );

  const select = async (clip: SpeechClip, autoplay: boolean) => {
    setActive(clip);
    setLoadingClip(true);
    try {
      const src = await loadClip(await audioEngine.context(), voice.id, clip.id);
      audioEngine.setSettings(effectiveFor(clip));
      await audioEngine.load(src);
      setSource(src);
      if (autoplay) await audioEngine.play();
    } catch (e) {
      toast.error(e);
    } finally {
      setLoadingClip(false);
    }
  };

  const generate = async () => {
    if (!engine || !text.trim()) return;
    setBusy(true);
    try {
      // The match is always requested; the toggle decides whether playback applies it.
      const clip = await api.speak(voice.id, { text: text.trim(), engine: engine.id, options: engineOptions, matchVoice: true });
      clips.setData([clip, ...(clips.data ?? [])]);
      await select(clip, true);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (clip: SpeechClip) => {
    try {
      await api.deleteClip(voice.id, clip.id);
      clips.setData((clips.data ?? []).filter((c) => c.id !== clip.id));
      if (active?.id === clip.id) {
        audioEngine.unload();
        setActive(null);
        setSource(null);
      }
    } catch (e) {
      toast.error(e);
    }
  };

  const download = async (clip: SpeechClip) => {
    setExporting(clip.id);
    try {
      const src = await loadClip(await audioEngine.context(), voice.id, clip.id);
      await exportTunedWav(src, effectiveFor(clip), `${safeFileName(voice.name)}-${safeFileName(clip.text.slice(0, 32))}.wav`);
    } catch (e) {
      toast.error(e);
    } finally {
      setExporting(null);
    }
  };

  if (engines.error) return <EmptyState title="Could not load speech engines">{engines.error}</EmptyState>;

  const anyAvailable = engines.data?.some((e) => e.available);

  return (
    <div className="speak">
      <div className="speak-grid">
        <Panel title="Speech engine" subtitle="How the words are generated before your tuning is applied." className="panel-engines">
          {!engines.data ? (
            <Spinner />
          ) : (
            <div className="engine-list" role="radiogroup" aria-label="Speech engine">
              {engines.data.map((e) => (
                <EngineCard key={e.id} engine={e} selected={e.id === engineId} onSelect={() => setEngineId(e.id)} />
              ))}
            </div>
          )}
          {engine && engine.options.length > 0 && (
            <div className="engine-options">
              {engine.options.map((o) =>
                o.type === 'toggle' ? (
                  <Toggle
                    key={o.key}
                    label={o.label}
                    hint={o.description ?? undefined}
                    checked={engineOptions[o.key] >= 0.5}
                    onChange={(v) => setOptions({ ...options, [engine.id]: { ...options[engine.id], [o.key]: v ? 1 : 0 } })}
                  />
                ) : (
                  <Knob
                    key={o.key}
                    label={o.label}
                    hint={o.description ?? undefined}
                    size={52}
                    value={engineOptions[o.key]}
                    min={o.min}
                    max={o.max}
                    step={o.step}
                    defaultValue={o.defaultValue}
                    format={(v) => `${Number(v.toFixed(2))}${o.unit && o.unit !== '×10ms' ? ` ${o.unit}` : ''}`}
                    onChange={(v) => setOptions({ ...options, [engine.id]: { ...options[engine.id], [o.key]: v } })}
                  />
                ),
              )}
            </div>
          )}
          <div className="speak-toggles">
            <Toggle checked={applyTuning} onChange={setApplyTuning} label="Apply my studio tuning" hint="Play generated speech through the settings from the Tune tab." />
            {engine && !engine.clonesVoice && (
              <Toggle
                checked={matchVoice}
                onChange={setMatchVoice}
                label="Match my recorded voice"
                hint="Shift the engine's pitch and tone toward your recording before applying your tuning."
              />
            )}
          </div>
        </Panel>

        <Panel title="What should it say?" className="panel-text">
          <textarea
            className="speak-text"
            value={text}
            maxLength={2000}
            onChange={(e) => setText(e.target.value)}
            placeholder="Type anything…"
            rows={6}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void generate();
            }}
          />
          <div className="sample-row">
            {SAMPLES.map((s, i) => (
              <button key={i} className="chip-button" onClick={() => setText(s)} title={s}>
                Sample {i + 1}
              </button>
            ))}
            <span className="faint char-count">{text.length} / 2000</span>
          </div>
          <div className="actions-row">
            {!anyAvailable && engines.data && <span className="error-text">No speech engine is available. See the engine notes on the left.</span>}
            <button className="btn btn-primary btn-lg" onClick={generate} disabled={busy || !engine?.available || !text.trim()} title="Ctrl+Enter">
              {busy ? <Spinner /> : <SpeakIcon size={18} />} {busy ? 'Generating…' : 'Speak'}
            </button>
          </div>
        </Panel>
      </div>

      {active && (
        <Transport
          source={source}
          loading={loadingClip}
          actions={
            <button className="btn" onClick={() => void download(active)} disabled={exporting !== null}>
              {exporting === active.id ? <Spinner /> : <DownloadIcon size={16} />} Export WAV
            </button>
          }
        />
      )}

      <Panel title="Generated clips" subtitle="Clips are kept on the server so you can come back to them.">
        {!clips.data ? (
          <Spinner />
        ) : clips.data.length === 0 ? (
          <p className="faint">Nothing yet. Type something above and press Speak.</p>
        ) : (
          <ul className="clip-list">
            {clips.data.map((clip) => (
              <li key={clip.id} className={`clip${active?.id === clip.id ? ' is-active' : ''}`}>
                <button className="icon-btn" onClick={() => void select(clip, true)} aria-label="Play clip">
                  <PlayIcon />
                </button>
                <div className="clip-text">
                  <span>{clip.text}</span>
                  <span className="faint">
                    {engines.data?.find((e) => e.id === clip.engineId)?.name ?? clip.engineId} · {clip.durationSeconds.toFixed(1)} s ·{' '}
                    {new Date(clip.createdAt).toLocaleString()}
                    {clip.match && matchVoice ? ` · matched ${clip.match.pitchSemitones > 0 ? '+' : ''}${clip.match.pitchSemitones.toFixed(1)} st` : ''}
                  </span>
                </div>
                <button className="icon-btn" onClick={() => void download(clip)} disabled={exporting !== null} aria-label="Export clip">
                  {exporting === clip.id ? <Spinner /> : <DownloadIcon />}
                </button>
                <button className="icon-btn danger" onClick={() => void remove(clip)} aria-label="Delete clip">
                  <TrashIcon />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

function EngineCard({ engine, selected, onSelect }: { engine: SpeechEngineInfo; selected: boolean; onSelect: () => void }) {
  return (
    <button
      role="radio"
      aria-checked={selected}
      className={`engine-card${selected ? ' is-selected' : ''}${engine.available ? '' : ' is-unavailable'}`}
      onClick={onSelect}
      disabled={!engine.available}
    >
      <span className="engine-card-head">
        <strong>{engine.name}</strong>
        {engine.clonesVoice ? <span className="badge badge-good">Clones your voice</span> : <span className="badge">Voice-matched</span>}
        {selected && <CheckIcon size={16} className="status-good" />}
      </span>
      <span className="engine-card-desc">{engine.description}</span>
      <span className={`engine-status ${engine.available ? 'status-good' : 'status-warning'}`}>{engine.available ? 'Ready' : engine.statusMessage}</span>
    </button>
  );
}

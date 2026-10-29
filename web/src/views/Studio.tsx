import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import type { TuningPreset, TuningSettings, VoiceProfile } from '../api/types';
import { audioEngine } from '../audio/engine';
import { exportTunedWav } from '../audio/render';
import { DEFAULT_SETTINGS, EQ_FREQUENCIES, EQ_RANGE, PARAMS, randomSettings, sanitizeSettings, semitonesToRatio, settingsEqual, type ScalarKey } from '../audio/settings';
import { loadRecording, type VoiceSource } from '../audio/source';
import { safeFileName } from '../audio/wav';
import { EmptyState, Panel } from '../components/common';
import { Fader, Knob } from '../components/controls';
import { EqCurve } from '../components/EqCurve';
import { DiceIcon, DownloadIcon, RedoIcon, ResetIcon, SaveIcon, Spinner, UndoIcon, XIcon } from '../components/Icons';
import { toast } from '../components/Toaster';
import { Transport } from '../components/Transport';
import { XYPad } from '../components/XYPad';
import { useAsync, useEngineValue, useShortcuts, type Undoable } from '../hooks/hooks';

const CHARACTER: ScalarKey[] = ['pitch', 'formant', 'speed', 'intonation', 'vibrato', 'breath'];
const EFFECTS: ScalarKey[] = ['drive', 'compress', 'reverb', 'room', 'output'];
const fmtHz = (f: number) => (f >= 1000 ? `${f / 1000}k` : `${f}`);

/** Loads a voice's reference recording into the shared engine and keeps it there while mounted. */
export function useRecordingSource(voiceId: string): { source: VoiceSource | null; loading: boolean; error: string | null } {
  const [source, setSource] = useState<VoiceSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setSource(null);
    setError(null);
    (async () => {
      try {
        const src = await loadRecording(await audioEngine.context(), voiceId);
        if (cancelled) return;
        await audioEngine.load(src);
        if (!cancelled) setSource(src);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
      audioEngine.pause();
    };
  }, [voiceId]);
  return { source, loading: !source && !error, error };
}

export function Studio({ voice, history }: { voice: VoiceProfile; history: Undoable<TuningSettings> }) {
  const { source, loading, error } = useRecordingSource(voice.id);
  const playing = useEngineValue((s) => s.playing);
  const settings = history.value;
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    audioEngine.setSettings(settings);
  }, [settings, source]);

  const set = (patch: Partial<TuningSettings>) => history.set({ ...settings, ...patch });

  useShortcuts((e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) history.redo();
      else history.undo();
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      history.redo();
    }
  });

  const exportWav = async () => {
    if (!source) return;
    setExporting(true);
    try {
      await exportTunedWav(source, settings, `${safeFileName(voice.name)}-tuned.wav`);
      toast.success('Exported the tuned recording.');
    } catch (e) {
      toast.error(e);
    } finally {
      setExporting(false);
    }
  };

  if (error) return <EmptyState title="Could not load the recording">{error}</EmptyState>;

  return (
    <div className="studio">
      <Transport
        source={source}
        loading={loading}
        showContour
        pitchScale={semitonesToRatio(settings.pitch)}
        actions={
          <button className="btn" onClick={exportWav} disabled={!source || exporting} title="Render the tuned recording to a WAV file">
            {exporting ? <Spinner /> : <DownloadIcon size={16} />} Export WAV
          </button>
        }
      />

      <PresetBar settings={settings} history={history} />

      <div className="studio-grid">
        <Panel title="Voice shape" subtitle="Drag the dot: up/down for pitch, left/right for timbre." className="panel-shape">
          <XYPad
            x={settings.formant}
            y={settings.pitch}
            onChange={(formant, pitch) => set({ formant, pitch })}
            xAxis={{ ...PARAMS.formant, wheelStep: 0.25, label: 'Timbre', low: 'Larger', high: 'Smaller' }}
            yAxis={{ ...PARAMS.pitch, wheelStep: 0.5, label: 'Pitch', low: 'Lower', high: 'Higher' }}
          />
        </Panel>

        <Panel title="Character" subtitle="Drag, scroll or use arrow keys. Double-click to reset." className="panel-character">
          <div className="fader-bank">
            {CHARACTER.map((key) => {
              const p = PARAMS[key];
              return (
                <Fader
                  key={key}
                  label={p.label}
                  hint={p.hint}
                  value={settings[key]}
                  min={p.min}
                  max={p.max}
                  step={p.step}
                  snap={p.snap}
                  bipolar={p.bipolar}
                  defaultValue={DEFAULT_SETTINGS[key]}
                  format={p.format}
                  onChange={(v) => set({ [key]: v })}
                />
              );
            })}
          </div>
        </Panel>

        <Panel
          title="Equalizer"
          subtitle="Draw on the curve or move the faders. Shaded: your voice's spectrum."
          className="panel-eq"
          actions={
            <button className="btn btn-sm" onClick={() => set({ eq: EQ_FREQUENCIES.map(() => 0) })} disabled={settings.eq.every((g) => g === 0)}>
              Flat
            </button>
          }
        >
          <EqCurve
            gains={settings.eq}
            onChange={(eq) => set({ eq })}
            spectrum={source?.analysis.spectrum}
            analyser={audioEngine.analyser}
            live={playing}
            sampleRate={audioEngine.sampleRate}
          />
          <div className="fader-bank eq-bank">
            {EQ_FREQUENCIES.map((f, i) => (
              <Fader
                key={f}
                label={fmtHz(f)}
                caption="Hz"
                value={settings.eq[i]}
                min={-EQ_RANGE}
                max={EQ_RANGE}
                step={0.5}
                snap={0.5}
                wheelStep={0.5}
                bipolar
                height={120}
                defaultValue={0}
                format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`}
                onChange={(v) => set({ eq: settings.eq.map((g, j) => (j === i ? v : g)) })}
              />
            ))}
          </div>
        </Panel>

        <Panel title="Effects" subtitle="Colour, dynamics and space." className="panel-effects">
          <div className="knob-bank">
            {EFFECTS.map((key) => {
              const p = PARAMS[key];
              return (
                <Knob
                  key={key}
                  label={p.label}
                  hint={p.hint}
                  value={settings[key]}
                  min={p.min}
                  max={p.max}
                  step={p.step}
                  snap={p.snap}
                  bipolar={p.bipolar}
                  defaultValue={DEFAULT_SETTINGS[key]}
                  format={p.format}
                  onChange={(v) => set({ [key]: v })}
                />
              );
            })}
          </div>
        </Panel>
      </div>
      <p className="shortcuts faint">
        Shortcuts: <kbd>Space</kbd> play/pause · <kbd>B</kbd> original/tuned · <kbd>L</kbd> loop · <kbd>Ctrl</kbd>+<kbd>Z</kbd> undo · hold <kbd>Shift</kbd> for fine control
      </p>
    </div>
  );
}

function PresetBar({ settings, history }: { settings: TuningSettings; history: Undoable<TuningSettings> }) {
  const presets = useAsync(() => api.presets(), []);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');

  const grouped = useMemo(() => {
    const groups = new Map<string, TuningPreset[]>();
    for (const p of presets.data ?? []) groups.set(p.category, [...(groups.get(p.category) ?? []), p]);
    return [...groups.entries()];
  }, [presets.data]);

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      const preset = await api.createPreset(trimmed, settings);
      presets.setData([...(presets.data ?? []), preset]);
      toast.success(`Saved preset "${preset.name}".`);
      setSaving(false);
      setName('');
    } catch (e) {
      toast.error(e);
    }
  };

  const remove = async (preset: TuningPreset) => {
    try {
      await api.deletePreset(preset.id);
      presets.setData((presets.data ?? []).filter((p) => p.id !== preset.id));
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <div className="preset-bar panel">
      <div className="preset-scroll" role="list" aria-label="Presets">
        {grouped.map(([category, items]) => (
          <div key={category} className="preset-group" role="listitem">
            <span className="preset-category">{category}</span>
            {items.map((p) => {
              const active = settingsEqual(sanitizeSettings(p.settings), settings);
              return (
                <span key={p.id} className={`chip${active ? ' is-active' : ''}`}>
                  <button title={p.description} onClick={() => history.set(sanitizeSettings(p.settings))} aria-pressed={active}>
                    {p.name}
                  </button>
                  {!p.isFactory && (
                    <button className="chip-remove" aria-label={`Delete preset ${p.name}`} onClick={() => void remove(p)}>
                      <XIcon size={12} />
                    </button>
                  )}
                </span>
              );
            })}
          </div>
        ))}
      </div>
      <div className="preset-actions">
        <button className="icon-btn" onClick={history.undo} disabled={!history.canUndo} aria-label="Undo" title="Undo (Ctrl+Z)">
          <UndoIcon />
        </button>
        <button className="icon-btn" onClick={history.redo} disabled={!history.canRedo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)">
          <RedoIcon />
        </button>
        <button className="icon-btn" onClick={() => history.set(sanitizeSettings(DEFAULT_SETTINGS))} aria-label="Reset all" title="Reset everything to your natural voice">
          <ResetIcon />
        </button>
        <button className="icon-btn" onClick={() => history.set(randomSettings())} aria-label="Surprise me" title="Surprise me: a random voice">
          <DiceIcon />
        </button>
        {saving ? (
          <form
            className="preset-save"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Preset name" maxLength={40} autoFocus aria-label="Preset name" />
            <button className="btn btn-sm btn-primary" type="submit" disabled={!name.trim()}>
              Save
            </button>
            <button className="btn btn-sm" type="button" onClick={() => setSaving(false)}>
              Cancel
            </button>
          </form>
        ) : (
          <button className="btn btn-sm" onClick={() => setSaving(true)}>
            <SaveIcon size={14} /> Save preset
          </button>
        )}
      </div>
    </div>
  );
}

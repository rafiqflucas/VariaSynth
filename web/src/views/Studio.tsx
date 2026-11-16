import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import type { TuningPreset, TuningSettings, VoiceMatchSuggestion, VoiceProfile } from '../api/types';
import { audioEngine, toShifterParams } from '../audio/engine';
import { estimateOutputSamples } from '../audio/psola';
import { exportTunedWav } from '../audio/render';
import {
  DEFAULT_SETTINGS,
  EQ_FREQUENCIES,
  EQ_RANGE,
  MODULES,
  PARAMS,
  applyPreset,
  changedParams,
  formatTime,
  mixSettings,
  noteName,
  presetActive,
  randomSettings,
  resetModule,
  sanitizeSettings,
  scaleSettings,
  semitonesToRatio,
  settingsEqual,
  type ModuleId,
  type ScalarKey,
} from '../audio/settings';
import { loadRecording, toShifterSource, type VoiceSource } from '../audio/source';
import { safeFileName } from '../audio/wav';
import { Avatar, EmptyState, voiceTagline } from '../components/common';
import { Fader } from '../components/controls';
import { EqCurve } from '../components/EqCurve';
import { useHint } from '../components/hints';
import { ChevronIcon, DiceIcon, DownloadIcon, MorphIcon, RedoIcon, ResetIcon, SaveIcon, Spinner, UndoIcon, UsersIcon, XIcon } from '../components/Icons';
import { ControlGroup, ModulePanel, ParamFader, ParamKnob, ParamStepper, type ParamBinding } from '../components/modules';
import { toast } from '../components/Toaster';
import { Transport } from '../components/Transport';
import { XYPad } from '../components/XYPad';
import { useAsync, useEngineValue, useShortcuts, useStickyInset, useWheelSteps, type Undoable } from '../hooks/hooks';

const fmtHz = (f: number) => (f >= 1000 ? `${f / 1000}k` : `${f}`);
const MODULE = Object.fromEntries(MODULES.map((m) => [m.id, m])) as Record<ModuleId, (typeof MODULES)[number]>;

const FOLDED_KEY = 'variasynth:folded-sections';
const EXPANDED_KEY = 'variasynth:expanded-sections';

/** A set of section ids remembered in localStorage (a layout preference shared by all voices). */
function useStoredSet(key: string, initial: () => ModuleId[]): [ReadonlySet<ModuleId>, (id: ModuleId, on?: boolean) => void] {
  const [value, setValue] = useState<ReadonlySet<ModuleId>>(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw) return new Set((JSON.parse(raw) as ModuleId[]).filter((id) => id in MODULE));
    } catch {
      // Fall through to the default.
    }
    return new Set(initial());
  });
  const toggle = (id: ModuleId, on?: boolean) => {
    const next = new Set(value);
    if (on ?? !next.has(id)) next.add(id);
    else next.delete(id);
    setValue(next);
    try {
      localStorage.setItem(key, JSON.stringify([...next]));
    } catch {
      // Not remembered, but still works for this visit.
    }
  };
  return [value, toggle];
}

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

interface StudioProps {
  voice: VoiceProfile;
  history: Undoable<TuningSettings>;
  /** Sections currently switched off for auditioning. */
  off: ReadonlySet<ModuleId>;
  onOffChange: (off: ReadonlySet<ModuleId>) => void;
  /** The settings as heard: `history.value` with the switched-off sections neutralised. */
  heard: TuningSettings;
}

export function Studio({ voice, history, off, onOffChange, heard }: StudioProps) {
  const { source, loading, error } = useRecordingSource(voice.id);
  const playing = useEngineValue((s) => s.playing);
  const regionStart = useEngineValue((s) => s.loopStart);
  const regionEnd = useEngineValue((s) => s.loopEnd);
  const hasRegion = regionEnd > regionStart;
  const settings = history.value;
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    audioEngine.setSettings(heard);
  }, [heard, source]);

  const set = (patch: Partial<TuningSettings>) => history.set({ ...settings, ...patch });
  const bind: ParamBinding = { settings, set };
  /**
   * Replaces the whole tuning (preset, version, borrow…) as one undo step of its own, however quickly
   * it follows the last change. Everything is switched back on so the result is audible.
   */
  const replace = (next: TuningSettings) => {
    if (!settingsEqual(next, settings)) history.step(next);
    if (off.size > 0) onOffChange(new Set());
  };
  /** The same for a slider that sweeps through whole tunings (morph, amount): its drag is one step. */
  const blend = (next: TuningSettings) => {
    history.set(next);
    if (off.size > 0) onOffChange(new Set());
  };

  // Small screens start with everything but the first section folded.
  const [folded, toggleFolded] = useStoredSet(FOLDED_KEY, () =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 860px)').matches ? MODULES.map((m) => m.id).filter((id) => id !== 'shape') : [],
  );
  const [expanded, toggleExpanded] = useStoredSet(EXPANDED_KEY, () => []);

  const moduleProps = (id: ModuleId) => ({
    module: MODULE[id],
    settings,
    enabled: !off.has(id),
    onToggle: (solo: boolean) => {
      if (solo) {
        // Alt-click: hear only this section; Alt-click again brings everything back.
        // Output has no panel (it is the knob by the meter), so it is never switched off: there
        // would be no button to switch it back on.
        const others = MODULES.map((m) => m.id).filter((m) => m !== id && m !== 'output');
        const alreadySolo = !off.has(id) && others.every((m) => off.has(m));
        onOffChange(new Set(alreadySolo ? [] : others));
        return;
      }
      const next = new Set(off);
      if (!next.delete(id)) next.add(id);
      onOffChange(next);
    },
    onReset: () => history.step(resetModule(settings, MODULE[id])),
    collapsed: folded.has(id),
    onCollapse: () => toggleFolded(id),
    expanded: expanded.has(id),
    onExpand: () => toggleExpanded(id),
  });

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
      const range = hasRegion ? { start: regionStart, end: regionEnd } : undefined;
      await exportTunedWav(source, heard, `${safeFileName(voice.name)}-tuned${range ? '-selection' : ''}.wav`, range);
      toast.success(range ? 'Exported the selected part.' : 'Exported the tuned recording.');
    } catch (e) {
      toast.error(e);
    } finally {
      setExporting(false);
    }
  };

  const result = useMemo(() => {
    const median = voice.summary.pitch.medianHz;
    const seconds = source
      ? estimateOutputSamples(toShifterSource(source), toShifterParams(heard)) / source.sampleRate
      : voice.summary.durationSeconds / heard.speed;
    return { hz: median > 0 ? median * semitonesToRatio(heard.pitch) : 0, was: median, seconds };
  }, [voice.summary, source, heard]);

  if (error) return <EmptyState title="Could not load the recording">{error}</EmptyState>;

  return (
    <div className="studio">
      <Transport
        source={source}
        loading={loading}
        sticky
        showContour
        pitchScale={semitonesToRatio(heard.pitch)}
        resultSeconds={result.seconds}
        extra={<ParamKnob k="output" bind={bind} size={38} />}
        info={
          <>
            {heard.whisper >= 0.95 ? (
              <span>Pitch: whispered</span>
            ) : (
              result.hz > 0 && (
                <span title="Median speaking pitch after the Pitch control. Melody, endings and auto-tune move it around this.">
                  Pitch about <strong>{Math.round(result.hz)} Hz</strong> ({noteName(result.hz)})
                  {Math.abs(result.hz - result.was) >= 1 && <span className="faint"> · recorded at {Math.round(result.was)} Hz</span>}
                </span>
              )
            )}
            <span title="Length of the tuned recording">
              Length <strong>{formatTime(result.seconds)}</strong>
              {Math.abs(result.seconds - voice.summary.durationSeconds) >= 1 && <span className="faint"> · recorded {formatTime(voice.summary.durationSeconds)}</span>}
            </span>
            {off.size > 0 && (
              <button className="link-btn" onClick={() => onOffChange(new Set())} title="Switch every section back on">
                {off.size} section{off.size > 1 ? 's' : ''} switched off: export and Speak use what you hear
              </button>
            )}
            <span className="faint transport-hint">Double-click a phrase, or drag across the waveform, to loop it</span>
          </>
        }
        actions={
          <button className="btn" onClick={exportWav} disabled={!source || exporting} title={hasRegion ? 'Render just the selected part to a WAV file' : 'Render the tuned recording to a WAV file'}>
            {exporting ? <Spinner /> : <DownloadIcon size={16} />} {hasRegion ? 'Export selection' : 'Export WAV'}
          </button>
        }
      />

      <PresetBar voice={voice} settings={settings} history={history} onReplace={replace} />
      <VersionBar voiceId={voice.id} settings={settings} onReplace={replace} onBlend={blend} />
      <ChangesStrip
        settings={settings}
        onReset={(key) => history.step({ ...settings, ...(key === 'eq' ? { eq: [...DEFAULT_SETTINGS.eq] } : { [key]: DEFAULT_SETTINGS[key] }) })}
        onJump={(id, key) => {
          if (folded.has(id)) toggleFolded(id, false);
          // Dependent controls and the band faders live behind "More": open it if that is where the change is.
          if (key === 'eq' || PARAMS[key].needs) toggleExpanded(id, true);
        }}
      />

      <div className="module-grid">
        <ModulePanel {...moduleProps('shape')}>
          <div className="shape-layout">
            <XYPad
              x={settings.formant}
              y={settings.pitch}
              onChange={(formant, pitch) => set({ formant, pitch })}
              xAxis={{ ...PARAMS.formant, wheelStep: 0.25, label: 'Timbre', low: 'Larger', high: 'Smaller' }}
              yAxis={{ ...PARAMS.pitch, wheelStep: 0.5, label: 'Pitch', low: 'Lower', high: 'Higher' }}
              size={200}
            />
            <div className="fader-bank">
              <ParamFader k="pitch" bind={bind} />
              <ParamFader k="formant" bind={bind} />
            </div>
          </div>
        </ModulePanel>

        <ModulePanel
          {...moduleProps('melody')}
          moreLabel="Vibrato rate and auto-tune notes"
          more={
            <>
              <ControlGroup label="Vibrato">
                <ParamKnob k="vibratoRate" bind={bind} size={52} />
              </ControlGroup>
              <ControlGroup label="Auto-tune">
                <ParamKnob k="tuneGlide" bind={bind} size={52} />
                <ParamStepper k="tuneScale" bind={bind} width={132} />
                <ParamStepper k="tuneKey" bind={bind} width={84} />
              </ControlGroup>
            </>
          }
        >
          <div className="fader-bank">
            <ParamFader k="intonation" bind={bind} />
            <ParamFader k="ending" bind={bind} />
            <ParamFader k="vibrato" bind={bind} />
            <ParamFader k="tremor" bind={bind} />
            <ParamFader k="tune" bind={bind} />
          </div>
        </ModulePanel>

        <ModulePanel {...moduleProps('delivery')}>
          <div className="fader-bank">
            <ParamFader k="speed" bind={bind} />
            <ParamFader k="pauses" bind={bind} />
            <ParamFader k="vowels" bind={bind} />
            <ParamFader k="emphasis" bind={bind} />
            <ParamFader k="articulation" bind={bind} />
          </div>
        </ModulePanel>

        <ModulePanel {...moduleProps('texture')}>
          <div className="fader-bank">
            <ParamFader k="breath" bind={bind} />
            <ParamFader k="whisper" bind={bind} />
            <ParamFader k="rasp" bind={bind} />
            <ParamFader k="growl" bind={bind} />
            <ParamFader k="effort" bind={bind} />
          </div>
        </ModulePanel>

        <ModulePanel
          {...moduleProps('layers')}
          moreLabel="Detune and width"
          more={
            <ControlGroup label="Doubling">
              <ParamKnob k="doubleDetune" bind={bind} size={52} />
              <ParamKnob k="width" bind={bind} size={52} />
            </ControlGroup>
          }
        >
          <ControlGroup>
            <ParamKnob k="double" bind={bind} />
            <ParamKnob k="harmony" bind={bind} />
            <ParamStepper k="harmonyInterval" bind={bind} width={150} />
          </ControlGroup>
        </ModulePanel>

        <ModulePanel
          {...moduleProps('tone')}
          moreLabel="Band faders"
          more={
            <div className="fader-bank eq-bank">
              {EQ_FREQUENCIES.map((f, i) => (
                <Fader
                  key={f}
                  label={fmtHz(f)}
                  caption="Hz"
                  hint={`Boosts or cuts the band around ${fmtHz(f)}Hz. The same band is the dot on the curve above.`}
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
          }
        >
          <div className="tone-layout">
            <EqCurve
              gains={settings.eq}
              onChange={(eq) => set({ eq })}
              lowCut={settings.lowCut}
              highCut={settings.highCut}
              onCutsChange={(lowCut, highCut) => set({ lowCut, highCut })}
              spectrum={source?.analysis.spectrum}
              analyser={audioEngine.analyser}
              live={playing}
              sampleRate={audioEngine.sampleRate}
            />
            <ControlGroup label="Filters" className="tone-filters">
              <ParamKnob k="lowCut" bind={bind} size={52} />
              <ParamKnob k="highCut" bind={bind} size={52} />
              <ParamKnob k="deEss" bind={bind} size={52} />
            </ControlGroup>
          </div>
        </ModulePanel>

        <ModulePanel
          {...moduleProps('colour')}
          moreLabel="Robot tone"
          more={
            <ControlGroup>
              <ParamKnob k="robotFreq" bind={bind} size={52} />
            </ControlGroup>
          }
        >
          <ControlGroup label="Clean-up & punch">
            <ParamKnob k="clean" bind={bind} />
            <ParamKnob k="compress" bind={bind} />
          </ControlGroup>
          <ControlGroup label="Character">
            <ParamKnob k="drive" bind={bind} />
            <ParamKnob k="crush" bind={bind} />
            <ParamKnob k="robot" bind={bind} />
          </ControlGroup>
        </ModulePanel>

        <ModulePanel
          {...moduleProps('space')}
          moreLabel="Room size and echo timing"
          more={
            <>
              <ControlGroup label="Room">
                <ParamKnob k="room" bind={bind} size={52} />
              </ControlGroup>
              <ControlGroup label="Echo">
                <ParamKnob k="echoTime" bind={bind} size={52} />
                <ParamKnob k="echoFeedback" bind={bind} size={52} />
              </ControlGroup>
            </>
          }
        >
          <ControlGroup>
            <ParamKnob k="reverb" bind={bind} />
            <ParamKnob k="echo" bind={bind} />
          </ControlGroup>
        </ModulePanel>
      </div>

      <HintBar />
    </div>
  );
}

const CATEGORY_ORDER = ['Natural', 'Broadcast', 'Character', 'Texture', 'Effects', 'Space', 'Custom'];

function PresetBar({ voice, settings, history, onReplace }: { voice: VoiceProfile; settings: TuningSettings; history: Undoable<TuningSettings>; onReplace: (s: TuningSettings) => void }) {
  const presets = useAsync(() => api.presets(), []);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem('variasynth:presets-open') !== '0';
    } catch {
      return true;
    }
  });
  const toggleOpen = () => {
    setOpen(!open);
    try {
      localStorage.setItem('variasynth:presets-open', open ? '0' : '1');
    } catch {
      // Preference not remembered.
    }
  };

  const grouped = useMemo(() => {
    const groups = new Map<string, TuningPreset[]>();
    for (const p of presets.data ?? []) groups.set(p.category, [...(groups.get(p.category) ?? []), p]);
    const rank = (c: string) => (CATEGORY_ORDER.includes(c) ? CATEGORY_ORDER.indexOf(c) : CATEGORY_ORDER.length);
    return [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0]));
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
    <div className={`preset-bar panel${open ? '' : ' is-closed'}`}>
      <div className="preset-top">
        <button className="preset-toggle" onClick={toggleOpen} aria-expanded={open}>
          <ChevronIcon size={14} className="module-chevron" /> Presets
        </button>
        <span className="faint small preset-note">A preset replaces the whole voice; one marked + replaces only its own sections.</span>
        <div className="preset-actions">
          <button className="icon-btn" onClick={history.undo} disabled={!history.canUndo} aria-label="Undo" title="Undo (Ctrl+Z)">
            <UndoIcon />
          </button>
          <button className="icon-btn" onClick={history.redo} disabled={!history.canRedo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)">
            <RedoIcon />
          </button>
          <button className="icon-btn" onClick={() => onReplace(sanitizeSettings(DEFAULT_SETTINGS))} aria-label="Reset all" title="Reset everything to your natural voice">
            <ResetIcon />
          </button>
          <button className="icon-btn" onClick={() => onReplace(randomSettings())} aria-label="Surprise me" title="Surprise me: a random voice">
            <DiceIcon />
          </button>
          <BorrowVoice voice={voice} settings={settings} onReplace={onReplace} />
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
      {open && (
        <div className="preset-groups" role="list" aria-label="Presets">
          {!presets.data && !presets.error && <Spinner />}
          {presets.error && <span className="error-text">{presets.error}</span>}
          {grouped.map(([category, items]) => (
            <div key={category} className="preset-group" role="listitem">
              <span className="preset-category">{category}</span>
              {items.map((p) => {
                const active = presetActive(settings, p);
                const partial = !!p.scope && p.scope.length > 0;
                const sections = partial ? p.scope!.map((id) => MODULE[id as ModuleId]?.title ?? id).join(', ') : '';
                return (
                  <span key={p.id} className={`chip${active ? ' is-active' : ''}${partial ? ' chip-partial' : ''}`}>
                    <button
                      title={partial ? `${p.description} Replaces only: ${sections}. The rest of the voice stays.` : `${p.description} Replaces the whole voice.`}
                      onClick={() => onReplace(applyPreset(settings, p))}
                      aria-pressed={active}
                    >
                      {partial && <span aria-hidden="true">+ </span>}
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
      )}
    </div>
  );
}

/**
 * Borrows the measurable basics of another voice in the library: how high it sits, how fast it reads
 * and its overall tone balance. It does not turn one speaker into the other; it shows the proposed
 * values first and changes nothing until Apply.
 */
function BorrowVoice({ voice, settings, onReplace }: { voice: VoiceProfile; settings: TuningSettings; onReplace: (s: TuningSettings) => void }) {
  const [open, setOpen] = useState(false);
  const [others, setOthers] = useState<VoiceProfile[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [proposal, setProposal] = useState<VoiceMatchSuggestion | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setProposal(null);
    api
      .voices()
      .then((all) => !cancelled && setOthers(all.filter((v) => v.id !== voice.id)))
      .catch((e) => toast.error(e));
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      cancelled = true;
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open, voice.id]);

  const propose = async (target: VoiceProfile) => {
    setBusy(target.id);
    try {
      setProposal(await api.matchVoice(voice.id, target.id));
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };

  const apply = () => {
    if (!proposal) return;
    onReplace(sanitizeSettings({ ...settings, pitch: proposal.pitch, speed: proposal.speed, eq: proposal.eq }));
    toast.success(`Borrowed pitch, pace and tone from "${proposal.targetName}".`);
    setOpen(false);
  };

  return (
    <div className="popover-anchor" ref={ref}>
      <button className={`icon-btn${open ? ' is-on' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Borrow from another voice" title="Borrow pitch, pace and tone from another voice in your library">
        <UsersIcon />
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label="Borrow from another voice">
          <h4>Borrow from another voice</h4>
          {proposal ? (
            <>
              <p className="faint small">Moving toward “{proposal.targetName}” would set:</p>
              <dl className="proposal">
                <dt>Pitch</dt>
                <dd>{PARAMS.pitch.format(proposal.pitch)}</dd>
                <dt>Speed</dt>
                <dd>{PARAMS.speed.format(proposal.speed)}</dd>
                <dt>EQ</dt>
                <dd>
                  {proposal.eq.filter((g) => g !== 0).length} bands, up to {Math.max(0, ...proposal.eq.map(Math.abs)).toFixed(1)} dB
                </dd>
              </dl>
              <p className="faint small">Timbre and everything else stay as they are. This matches measurements, not identity.</p>
              <div className="actions-row">
                <button className="btn btn-sm" onClick={() => setProposal(null)}>
                  Back
                </button>
                <button className="btn btn-sm btn-primary" onClick={apply}>
                  Apply
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="faint small">Suggests pitch, speed and EQ that move this voice toward the one you pick. Nothing changes until you apply it.</p>
              {!others ? (
                <Spinner />
              ) : others.length === 0 ? (
                <p className="faint">Create a second voice to borrow from.</p>
              ) : (
                <ul className="popover-list">
                  {others.map((v) => (
                    <li key={v.id}>
                      <button onClick={() => void propose(v)} disabled={busy !== null}>
                        <Avatar name={v.name} color={v.color} size={28} />
                        <span>
                          <strong>{v.name}</strong>
                          <span className="faint small">{voiceTagline(v)}</span>
                        </span>
                        {busy === v.id && <Spinner size={14} />}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

interface Versions {
  one: TuningSettings | null;
  two: TuningSettings | null;
}

const versionsKey = (voiceId: string) => `variasynth:versions:${voiceId}`;

function loadVersions(voiceId: string): Versions {
  try {
    const raw = JSON.parse(localStorage.getItem(versionsKey(voiceId)) ?? 'null') as Partial<Versions> | null;
    return { one: raw?.one ? sanitizeSettings(raw.one) : null, two: raw?.two ? sanitizeSettings(raw.two) : null };
  } catch {
    return { one: null, two: null };
  }
}

/**
 * Two stored versions of the whole desk with a slider that blends every control between them, and an
 * Amount slider that turns the current tuning down toward the natural voice or exaggerates it.
 * Versions are kept in this browser, per voice.
 */
function VersionBar({
  voiceId,
  settings,
  onReplace,
  onBlend,
}: {
  voiceId: string;
  settings: TuningSettings;
  onReplace: (s: TuningSettings) => void;
  onBlend: (s: TuningSettings) => void;
}) {
  const [versions, setVersions] = useState<Versions>(() => loadVersions(voiceId));
  const [t, setT] = useState(0);
  const morphRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const ready = versions.one !== null && versions.two !== null;
  const onPath = ready && settingsEqual(settings, mixSettings(versions.one!, versions.two!, t));

  // Amount scales the whole tuning. `base` is the tuning at 100%; any other edit re-bases it.
  const [amount, setAmount] = useState({ base: settings, value: 1 });
  const amountLive = settingsEqual(settings, scaleSettings(amount.base, amount.value));
  const amountValue = amountLive ? amount.value : 1;
  const applyAmount = (value: number) => {
    const base = amountLive ? amount.base : settings;
    const clamped = Math.max(0, Math.min(1.5, value));
    setAmount({ base, value: clamped });
    onBlend(scaleSettings(base, clamped));
  };

  const store = (slot: keyof Versions) => {
    const next = { ...versions, [slot]: settings };
    setVersions(next);
    setT(slot === 'one' ? 0 : 1);
    try {
      localStorage.setItem(versionsKey(voiceId), JSON.stringify(next));
    } catch {
      // Storage full or blocked: versions still work for this visit.
    }
  };

  const morph = (value: number) => {
    if (!ready) return;
    const clamped = Math.max(0, Math.min(1, value));
    setT(clamped);
    onBlend(mixSettings(versions.one!, versions.two!, clamped));
  };

  const latest = useRef({ t, morph, amountValue, applyAmount });
  latest.current = { t, morph, amountValue, applyAmount };
  useWheelSteps(morphRef, (steps, e) => latest.current.morph(latest.current.t + steps * (e.shiftKey ? 0.01 : 0.05)));
  useWheelSteps(amountRef, (steps, e) => latest.current.applyAmount(latest.current.amountValue + steps * (e.shiftKey ? 0.01 : 0.05)));

  const slot = (id: keyof Versions, label: string) => {
    const stored = versions[id];
    const active = stored !== null && settingsEqual(stored, settings);
    return (
      <span className={`snapshot${active ? ' is-active' : ''}`}>
        <button
          className="snapshot-recall"
          disabled={!stored}
          onClick={() => {
            onReplace(stored!);
            setT(id === 'one' ? 0 : 1);
          }}
          title={stored ? `Recall version ${label}` : `Version ${label} is empty`}
          aria-pressed={active}
        >
          Version {label}
        </button>
        <button className="snapshot-store" onClick={() => store(id)} title={`Keep the current settings as version ${label}`}>
          {stored ? 'Update' : 'Keep'}
        </button>
      </span>
    );
  };

  return (
    <div className="snapshot-bar panel">
      <span className="snapshot-title">
        <MorphIcon size={16} /> Versions
      </span>
      {slot('one', '1')}
      <input
        ref={morphRef}
        className={`morph-slider${onPath ? '' : ' is-detached'}`}
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={t}
        disabled={!ready}
        onChange={(e) => morph(Number(e.target.value))}
        aria-label="Blend between version 1 and version 2"
        title={ready ? 'Drag or scroll to blend every control between the two versions' : 'Keep two versions to blend between them'}
      />
      {slot('two', '2')}
      <span className="faint small snapshot-hint">{ready ? `${Math.round((1 - t) * 100)}% of 1 · ${Math.round(t * 100)}% of 2` : 'Keep two versions, then blend between them.'}</span>
      <label className="amount" title="Turns the whole tuning down toward your natural voice, or exaggerates it. Double-click for 100%.">
        <span className="snapshot-title">Amount</span>
        <input
          ref={amountRef}
          className="morph-slider amount-slider"
          type="range"
          min={0}
          max={1.5}
          step={0.01}
          value={amountValue}
          onChange={(e) => applyAmount(Number(e.target.value))}
          onDoubleClick={() => applyAmount(1)}
          aria-label="Amount of the whole tuning"
        />
        <output>{Math.round(amountValue * 100)}%</output>
      </label>
    </div>
  );
}

/** Everything that currently differs from the natural voice, one chip each. Click to jump, × to undo just that. */
function ChangesStrip({ settings, onReset, onJump }: { settings: TuningSettings; onReset: (key: ScalarKey | 'eq') => void; onJump: (module: ModuleId, key: ScalarKey | 'eq') => void }) {
  const changes = useMemo(() => changedParams(settings), [settings]);
  const jump = (module: ModuleId, key: ScalarKey | 'eq') => {
    onJump(module, key);
    // Wait for a folded section to open before scrolling to it.
    requestAnimationFrame(() => {
      const el = document.getElementById(`module-${module}`);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.remove('is-flash');
      void el.offsetWidth; // restart the animation
      el.classList.add('is-flash');
    });
  };

  return (
    <div className="changes-strip" aria-label="Changes from your natural voice">
      <span className="preset-category">Changed</span>
      {changes.length === 0 ? (
        <span className="faint small">Nothing yet: this is your natural voice. Pick a preset or move a control.</span>
      ) : (
        changes.map((c) => (
          <span key={c.key} className={`chip chip-change chip-${c.module}`}>
            <button onClick={() => jump(c.module, c.key)} title={c.module === 'output' ? 'Output is the small knob beside the level meter' : `Show ${c.label} in ${MODULE[c.module].title}`}>
              {c.label} <strong>{c.text}</strong>
            </button>
            <button className="chip-remove" aria-label={`Reset ${c.label}`} title={`Reset ${c.label}`} onClick={() => onReset(c.key)}>
              <XIcon size={12} />
            </button>
          </span>
        ))
      )}
    </div>
  );
}

/** Explains the control under the pointer; otherwise lists the shortcuts. Stays in view at the bottom of the window. */
function HintBar() {
  const hint = useHint();
  const ref = useRef<HTMLDivElement>(null);
  useStickyInset(ref, '--sticky-bottom');
  return (
    <div className="hint-bar" aria-live="off" ref={ref}>
      {hint ? (
        <>
          <strong>{hint.label}</strong>
          <span>{hint.text}</span>
        </>
      ) : (
        <span className="faint">
          <kbd>Space</kbd> play/pause · <kbd>B</kbd> original/tuned · <kbd>L</kbd> loop · <kbd>Ctrl</kbd>+<kbd>Z</kbd> undo · <kbd>Shift</kbd> fine control · double-click resets a control · click a value to type it
        </span>
      )}
    </div>
  );
}

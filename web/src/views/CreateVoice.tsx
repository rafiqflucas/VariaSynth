import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { api } from '../api/client';
import type { VoiceProfile, VoiceScript } from '../api/types';
import { MicRecorder } from '../audio/recorder';
import { formatTime, noteName } from '../audio/settings';
import { decodeAudioFile, encodeWav } from '../audio/wav';
import { EmptyState, LevelMeter, QualityBadge, QualityList } from '../components/common';
import { ArrowLeftIcon, CheckIcon, MicIcon, SlidersIcon, Spinner, StopIcon, UploadIcon } from '../components/Icons';
import { toast } from '../components/Toaster';
import { navigate, useAsync } from '../hooks/hooks';

interface Take {
  blob: Blob;
  url: string;
  duration: number;
  origin: 'recording' | 'upload';
  fileName?: string;
}

type Step = 'script' | 'capture' | 'review' | 'done';
const STEPS: { id: Step; label: string }[] = [
  { id: 'script', label: 'Choose a script' },
  { id: 'capture', label: 'Read it aloud' },
  { id: 'review', label: 'Name & save' },
  { id: 'done', label: 'Results' },
];

function makeTake(samples: Float32Array, sampleRate: number, origin: Take['origin'], fileName?: string): Take {
  const blob = encodeWav([samples], sampleRate);
  return { blob, url: URL.createObjectURL(blob), duration: samples.length / sampleRate, origin, fileName };
}

export function CreateVoice({ onCreated }: { onCreated: (voice: VoiceProfile) => void }) {
  const scripts = useAsync(() => api.scripts(), []);
  const [step, setStep] = useState<Step>('script');
  const [scriptId, setScriptId] = useState<string>('valley-village');
  const [take, setTake] = useState<Take | null>(null);
  const [created, setCreated] = useState<VoiceProfile | null>(null);
  const script = scripts.data?.find((s) => s.id === scriptId);

  useEffect(
    () => () => {
      if (take) URL.revokeObjectURL(take.url);
    },
    [take],
  );

  return (
    <div className="create">
      <header className="page-header">
        <div>
          <h1>New voice</h1>
          <p className="faint">Read a preset script so VariaSynth can learn how you sound.</p>
        </div>
      </header>

      <ol className="stepper" aria-label="Progress">
        {STEPS.map((s, i) => {
          const index = STEPS.findIndex((x) => x.id === step);
          return (
            <li key={s.id} className={i === index ? 'is-current' : i < index ? 'is-done' : ''} aria-current={i === index ? 'step' : undefined}>
              <span className="stepper-dot">{i < index ? <CheckIcon size={12} /> : i + 1}</span>
              {s.label}
            </li>
          );
        })}
      </ol>

      {scripts.error && <EmptyState title="Could not load scripts">{scripts.error}</EmptyState>}
      {!scripts.data && !scripts.error && <Spinner />}

      {scripts.data && step === 'script' && (
        <ScriptPicker scripts={scripts.data} selected={scriptId} onSelect={setScriptId} onNext={() => setStep('capture')} />
      )}

      {script && step === 'capture' && (
        <Capture
          script={script}
          take={take}
          onTake={setTake}
          onBack={() => setStep('script')}
          onNext={() => setStep('review')}
        />
      )}

      {script && take && step === 'review' && (
        <Review
          script={script}
          take={take}
          onBack={() => setStep('capture')}
          onCreated={(voice) => {
            setCreated(voice);
            setStep('done');
            onCreated(voice);
          }}
        />
      )}

      {created && step === 'done' && <Results voice={created} onAnother={() => { setTake(null); setCreated(null); setStep('script'); }} />}
    </div>
  );
}

function ScriptPicker({ scripts, selected, onSelect, onNext }: { scripts: VoiceScript[]; selected: string; onSelect: (id: string) => void; onNext: () => void }) {
  return (
    <section className="panel">
      <div className="script-grid" role="radiogroup" aria-label="Scripts">
        {scripts.map((s) => (
          <button
            key={s.id}
            role="radio"
            aria-checked={s.id === selected}
            className={`script-card${s.id === selected ? ' is-selected' : ''}`}
            onClick={() => onSelect(s.id)}
            onDoubleClick={() => {
              onSelect(s.id);
              onNext();
            }}
          >
            <span className="script-card-top">
              <span className={`badge badge-length-${s.length.toLowerCase()}`}>{s.length}</span>
              <span className="faint">
                ~{formatTime(s.estimatedSeconds)} · {s.wordCount} words
              </span>
            </span>
            <strong>{s.title}</strong>
            <span className="script-card-desc">{s.description}</span>
            {s.id === 'valley-village' && <span className="recommended">Recommended</span>}
          </button>
        ))}
      </div>
      <div className="actions-row">
        <span className="faint">Tip: longer scripts capture more of your voice.</span>
        <button className="btn btn-primary" onClick={onNext}>
          Continue
        </button>
      </div>
    </section>
  );
}

function Capture({ script, take, onTake, onBack, onNext }: { script: VoiceScript; take: Take | null; onTake: (t: Take | null) => void; onBack: () => void; onNext: () => void }) {
  const [mode, setMode] = useState<'record' | 'upload'>('record');
  return (
    <section className="capture">
      <div className="capture-main panel">
        <div className="segmented" role="tablist">
          <button role="tab" aria-selected={mode === 'record'} className={mode === 'record' ? 'is-on' : ''} onClick={() => setMode('record')}>
            <MicIcon size={15} /> Record now
          </button>
          <button role="tab" aria-selected={mode === 'upload'} className={mode === 'upload' ? 'is-on' : ''} onClick={() => setMode('upload')}>
            <UploadIcon size={15} /> Upload a file
          </button>
        </div>
        {mode === 'record' ? <RecordPanel script={script} onTake={onTake} /> : <UploadPanel script={script} onTake={onTake} />}

        {take && (
          <div className="take">
            <div className="take-info">
              <CheckIcon size={16} className="status-good" />
              <span>
                {take.origin === 'upload' ? take.fileName : 'New recording'} · {formatTime(take.duration)}
              </span>
              {take.duration < 20 && <span className="badge badge-fair">Short: aim for 30 s+</span>}
            </div>
            <audio controls src={take.url} />
          </div>
        )}

        <div className="actions-row">
          <button className="btn" onClick={onBack}>
            <ArrowLeftIcon size={16} /> Scripts
          </button>
          <button className="btn btn-primary" onClick={onNext} disabled={!take}>
            Use this take
          </button>
        </div>
      </div>
      <aside className="capture-tips panel">
        <h3>Recording tips</h3>
        <ul>
          {script.tips.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </aside>
    </section>
  );
}

function RecordPanel({ script, onTake }: { script: VoiceScript; onTake: (t: Take) => void }) {
  const recorder = useRef<MicRecorder | null>(null);
  const [state, setState] = useState<'idle' | 'opening' | 'ready' | 'countdown' | 'recording' | 'saving'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState({ peak: 0, rms: 0 });
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [wordOffset, setWordOffset] = useState(0);
  const started = useRef(0);

  useEffect(() => () => recorder.current?.close(), []);

  useEffect(() => {
    if (state !== 'recording') return;
    const id = window.setInterval(() => setElapsed((performance.now() - started.current) / 1000), 200);
    return () => window.clearInterval(id);
  }, [state]);

  const open = async (id = deviceId) => {
    setError(null);
    setState('opening');
    try {
      recorder.current?.close();
      const r = new MicRecorder();
      r.onLevel = (peak, rms) => setLevel({ peak, rms });
      await r.open(id || undefined);
      recorder.current = r;
      setDevices(await MicRecorder.inputDevices());
      setState('ready');
    } catch (e) {
      setState('idle');
      setError(e instanceof DOMException && e.name === 'NotAllowedError' ? 'Microphone access was blocked. Allow it in your browser’s site settings and try again.' : e instanceof Error ? e.message : String(e));
    }
  };

  const start = () => {
    setState('countdown');
    let n = 3;
    setCountdown(n);
    const tick = window.setInterval(() => {
      n -= 1;
      if (n > 0) {
        setCountdown(n);
        return;
      }
      window.clearInterval(tick);
      recorder.current?.start();
      started.current = performance.now();
      setElapsed(0);
      setWordOffset(0);
      setState('recording');
    }, 800);
  };

  const stop = async () => {
    setState('saving');
    const result = await recorder.current!.stop();
    setState('ready');
    if (result.samples.length < result.sampleRate * 3) {
      setError('That take was under 3 seconds. Read the whole script, then press stop.');
      return;
    }
    onTake(makeTake(result.samples, result.sampleRate, 'recording'));
  };

  const wordsRead = state === 'recording' ? (elapsed * 150) / 60 + wordOffset : null;

  return (
    <div className="record">
      <div className="record-controls">
        {state === 'idle' || state === 'opening' ? (
          <button className="btn btn-primary btn-lg" onClick={() => open()} disabled={state === 'opening'}>
            {state === 'opening' ? <Spinner /> : <MicIcon size={18} />} Enable microphone
          </button>
        ) : state === 'recording' || state === 'saving' ? (
          <button className="btn btn-danger btn-lg" onClick={stop} disabled={state === 'saving'}>
            <StopIcon size={16} /> Stop · {formatTime(elapsed)}
          </button>
        ) : (
          <button className="btn btn-record btn-lg" onClick={start} disabled={state === 'countdown'}>
            <span className="rec-dot" /> {state === 'countdown' ? `Starting in ${countdown}…` : 'Start recording'}
          </button>
        )}
        {state !== 'idle' && state !== 'opening' && (
          <div className="record-meter">
            <LevelMeter peak={level.peak} rms={level.rms} />
            {devices.length > 1 && (
              <select
                value={deviceId}
                onChange={(e) => {
                  setDeviceId(e.target.value);
                  void open(e.target.value);
                }}
                disabled={state === 'recording' || state === 'countdown'}
                aria-label="Microphone"
              >
                <option value="">Default microphone</option>
                {devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || 'Microphone'}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
        {state === 'recording' && <span className="rec-indicator">REC</span>}
      </div>
      {error && <p className="error-text">{error}</p>}
      <Teleprompter script={script} wordsRead={wordsRead} onSync={(words) => setWordOffset(words - (elapsed * 150) / 60)} />
    </div>
  );
}

function Teleprompter({ script, wordsRead, onSync }: { script: VoiceScript; wordsRead: number | null; onSync: (wordsAtStart: number) => void }) {
  const starts = useMemo(() => {
    let total = 0;
    return script.paragraphs.map((p) => {
      const start = total;
      total += p.text.split(/\s+/).filter(Boolean).length;
      return start;
    });
  }, [script]);
  const active = wordsRead === null ? -1 : starts.reduce((acc, start, i) => (wordsRead >= start ? i : acc), 0);
  const refs = useRef<(HTMLParagraphElement | null)[]>([]);

  useEffect(() => {
    if (active >= 0) refs.current[active]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [active]);

  return (
    <div className={`teleprompter${wordsRead !== null ? ' is-live' : ''}`} aria-label={`Script: ${script.title}`}>
      <h3>{script.title}</h3>
      {script.paragraphs.map((p, i) => (
        <p
          key={i}
          ref={(el) => {
            refs.current[i] = el;
          }}
          className={i === active ? 'is-active' : i < active ? 'is-read' : ''}
          onClick={() => wordsRead !== null && onSync(starts[i])}
          title={wordsRead !== null ? 'Click to mark this as the paragraph you are reading' : undefined}
        >
          {p.cue && <span className="cue">{p.cue}</span>}
          {p.text}
        </p>
      ))}
    </div>
  );
}

function UploadPanel({ script, onTake }: { script: VoiceScript; onTake: (t: Take) => void }) {
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const handle = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (file.size > 200 * 1024 * 1024) {
      setError('That file is larger than 200 MB.');
      return;
    }
    setBusy(true);
    try {
      const { samples, sampleRate } = await decodeAudioFile(await file.arrayBuffer());
      onTake(makeTake(samples, sampleRate, 'upload', file.name));
    } catch {
      setError(`Could not read "${file.name}". Try WAV, MP3, M4A, OGG, WebM or FLAC.`);
    } finally {
      setBusy(false);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void handle(e.dataTransfer.files[0]);
  };

  return (
    <div className="upload">
      <div
        className={`dropzone${over ? ' is-over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        onClick={() => input.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
      >
        {busy ? <Spinner size={24} /> : <UploadIcon size={28} />}
        <strong>{busy ? 'Decoding…' : 'Drop a recording here, or click to browse'}</strong>
        <span className="faint">WAV, MP3, M4A, OGG, WebM or FLAC of you reading “{script.title}”.</span>
        <input ref={input} type="file" accept="audio/*,.wav,.mp3,.m4a,.ogg,.oga,.webm,.flac,.aac" hidden onChange={(e) => void handle(e.target.files?.[0])} />
      </div>
      {error && <p className="error-text">{error}</p>}
      <details className="script-reference">
        <summary>Show the script</summary>
        {script.paragraphs.map((p, i) => (
          <p key={i}>
            {p.cue && <span className="cue">{p.cue}</span>}
            {p.text}
          </p>
        ))}
      </details>
    </div>
  );
}

function Review({ script, take, onBack, onCreated }: { script: VoiceScript; take: Take; onBack: () => void; onCreated: (v: VoiceProfile) => void }) {
  const [name, setName] = useState(take.fileName ? take.fileName.replace(/\.[^.]+$/, '').slice(0, 60) : 'My voice');
  const [consent, setConsent] = useState(false);
  const [saving, setSaving] = useState(false);
  const valid = name.trim().length > 0 && consent;

  const submit = async () => {
    setSaving(true);
    try {
      const voice = await api.createVoice({ name: name.trim(), scriptId: script.id, consent, audio: take.blob });
      toast.success(`"${voice.name}" is ready.`);
      onCreated(voice);
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="panel review">
      <div className="form-grid">
        <label className="field">
          <span>Voice name</span>
          <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoFocus placeholder="e.g. Warm narrator" />
        </label>
        <div className="field">
          <span>Recording</span>
          <audio controls src={take.url} />
          <span className="faint">
            {script.title} · {formatTime(take.duration)}
          </span>
        </div>
      </div>
      <label className="consent">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span>I am the person speaking in this recording, or I have their permission to create a voice from it.</span>
      </label>
      <div className="actions-row">
        <button className="btn" onClick={onBack} disabled={saving}>
          <ArrowLeftIcon size={16} /> Back
        </button>
        <button className="btn btn-primary" onClick={submit} disabled={!valid || saving}>
          {saving ? (
            <>
              <Spinner /> Analysing your voice…
            </>
          ) : (
            'Create voice'
          )}
        </button>
      </div>
    </section>
  );
}

function Results({ voice, onAnother }: { voice: VoiceProfile; onAnother: () => void }) {
  const s = voice.summary;
  return (
    <section className="panel results">
      <div className="results-head">
        <div>
          <h2>{voice.name}</h2>
          <QualityBadge quality={s.overallQuality} />
        </div>
        <div className="stat-row">
          <div className="stat">
            <span className="stat-value">{Math.round(s.pitch.medianHz)} Hz</span>
            <span className="stat-label">Median pitch ({noteName(s.pitch.medianHz)})</span>
          </div>
          <div className="stat">
            <span className="stat-value">{s.pitch.register}</span>
            <span className="stat-label">Register</span>
          </div>
          <div className="stat">
            <span className="stat-value">{s.wordsPerMinute ?? '–'}</span>
            <span className="stat-label">Words / minute</span>
          </div>
        </div>
      </div>
      <QualityList checks={s.checks} />
      {s.overallQuality === 'poor' && (
        <p className="faint">This recording may give poor results. You can still tune it, or delete it from the Details tab and record again.</p>
      )}
      <div className="actions-row">
        <button className="btn" onClick={onAnother}>
          Create another
        </button>
        <button className="btn btn-primary" onClick={() => navigate(`/voice/${voice.id}`)}>
          <SlidersIcon size={16} /> Open the studio
        </button>
      </div>
    </section>
  );
}

import { useState } from 'react';
import { api } from '../api/client';
import type { TuningSettings, VoiceProfile } from '../api/types';
import { audioEngine } from '../audio/engine';
import { formatTime, noteName } from '../audio/settings';
import { forgetSource } from '../audio/source';
import { downloadBlob, safeFileName } from '../audio/wav';
import { Panel, QualityBadge, QualityList } from '../components/common';
import { DownloadIcon, Spinner, TrashIcon } from '../components/Icons';
import { toast } from '../components/Toaster';
import { Waveform } from '../components/Waveform';
import { navigate, useAsync, useElementSize } from '../hooks/hooks';
import { useRecordingSource } from './Studio';

export function Details({ voice, settings, onRename, onDeleted }: { voice: VoiceProfile; settings: TuningSettings; onRename: (name: string) => void; onDeleted: () => void }) {
  const { source } = useRecordingSource(voice.id);
  const scripts = useAsync(() => api.scripts(), []);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [name, setName] = useState(voice.name);
  const s = voice.summary;
  const script = scripts.data?.find((x) => x.id === voice.scriptId);

  const stats: [string, string][] = [
    ['Median pitch', s.pitch.medianHz > 0 ? `${s.pitch.medianHz.toFixed(0)} Hz (${noteName(s.pitch.medianHz)})` : '–'],
    ['Pitch range', s.pitch.medianHz > 0 ? `${s.pitch.lowHz.toFixed(0)}–${s.pitch.highHz.toFixed(0)} Hz (${s.pitch.rangeSemitones.toFixed(1)} st)` : '–'],
    ['Register', s.pitch.register],
    ['Voiced speech', `${s.pitch.voicedPercent.toFixed(0)}%`],
    ['Reading pace', s.wordsPerMinute ? `${s.wordsPerMinute} words/min` : '–'],
    ['Brightness', `${s.spectralCentroidHz.toFixed(0)} Hz centroid`],
    ['Speech level', `${s.levels.speechLevelDb.toFixed(1)} dBFS`],
    ['Noise floor', `${s.levels.noiseFloorDb.toFixed(1)} dBFS`],
    ['Signal / noise', `${s.levels.snrDb.toFixed(0)} dB`],
    ['Clipping', `${s.levels.clippingPercent.toFixed(2)}%`],
    ['Length', `${formatTime(s.durationSeconds)} (trimmed ${s.trimmedSeconds.toFixed(1)} s)`],
    ['Sample rate', `${(s.sampleRate / 1000).toFixed(1)} kHz, normalised ${s.normalizationGainDb > 0 ? '+' : ''}${s.normalizationGainDb.toFixed(1)} dB`],
  ];

  const remove = async () => {
    setDeleting(true);
    try {
      audioEngine.unload();
      await api.deleteVoice(voice.id);
      forgetSource(`voice:${voice.id}`);
      toast.success(`Deleted "${voice.name}".`);
      onDeleted();
      navigate('/');
    } catch (e) {
      toast.error(e);
      setDeleting(false);
    }
  };

  const exportProfile = () => {
    const data = { name: voice.name, createdAt: voice.createdAt, scriptId: voice.scriptId, settings, summary: voice.summary };
    downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `${safeFileName(voice.name)}-profile.json`);
  };

  return (
    <div className="details">
      <div className="details-grid">
        <Panel title="Recording quality" actions={<QualityBadge quality={s.overallQuality} />}>
          <QualityList checks={s.checks} />
        </Panel>

        <Panel title="Voice measurements">
          <dl className="stat-grid">
            {stats.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </Panel>

        <Panel title="Pitch over time" subtitle="The cyan line is your detected pitch on top of the waveform." className="span-2">
          {source ? <Waveform samples={source.samples} duration={source.duration} contour={source.analysis.contour} height={120} /> : <Spinner />}
        </Panel>

        <Panel title="Long-term spectrum" subtitle="Average energy across frequencies. Peaks show where your voice is strongest." className="span-2">
          {source ? <SpectrumChart spectrum={source.analysis.spectrum} /> : <Spinner />}
        </Panel>

        <Panel title="Files">
          <div className="file-actions">
            <a className="btn" href={api.audioUrl(voice.id)} download={`${safeFileName(voice.name)}-reference.wav`}>
              <DownloadIcon size={16} /> Cleaned recording
            </a>
            <a className="btn" href={api.audioUrl(voice.id, 'original')} download={`${safeFileName(voice.name)}-original.wav`}>
              <DownloadIcon size={16} /> Original upload
            </a>
            <button className="btn" onClick={exportProfile}>
              <DownloadIcon size={16} /> Voice profile (JSON)
            </button>
          </div>
          <p className="faint small">
            Script: {script?.title ?? voice.scriptId} · Created {new Date(voice.createdAt).toLocaleString()}
            {voice.consentAt ? ` · Consent confirmed ${new Date(voice.consentAt).toLocaleDateString()}` : ''}
          </p>
        </Panel>

        <Panel title="Manage">
          <form
            className="rename"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim() && name.trim() !== voice.name) onRename(name.trim());
            }}
          >
            <label className="field">
              <span>Name</span>
              <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </label>
            <button className="btn" type="submit" disabled={!name.trim() || name.trim() === voice.name}>
              Rename
            </button>
          </form>
          <div className="danger-zone">
            {confirming ? (
              <>
                <span>Delete “{voice.name}”, its recording and all generated clips? This cannot be undone.</span>
                <div className="actions-row">
                  <button className="btn" onClick={() => setConfirming(false)} disabled={deleting}>
                    Cancel
                  </button>
                  <button className="btn btn-danger" onClick={remove} disabled={deleting}>
                    {deleting ? <Spinner /> : <TrashIcon size={16} />} Delete voice
                  </button>
                </div>
              </>
            ) : (
              <button className="btn btn-danger-outline" onClick={() => setConfirming(true)}>
                <TrashIcon size={16} /> Delete voice
              </button>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}

function SpectrumChart({ spectrum }: { spectrum: { frequenciesHz: number[]; levelsDb: number[] } }) {
  const [ref, size] = useElementSize<HTMLDivElement>();
  const width = Math.max(200, size.width);
  const height = 160;
  const pad = { l: 36, r: 8, t: 8, b: 20 };
  const lo = Math.log10(30);
  const hi = Math.log10(20000);
  const x = (f: number) => pad.l + ((Math.log10(f) - lo) / (hi - lo)) * (width - pad.l - pad.r);
  const y = (db: number) => pad.t + (-Math.min(0, Math.max(-70, db)) / 70) * (height - pad.t - pad.b);
  const points = spectrum.frequenciesHz.map((f, i) => `${x(f).toFixed(1)},${y(spectrum.levelsDb[i]).toFixed(1)}`);
  const area = points.length ? `M${x(spectrum.frequenciesHz[0])},${height - pad.b} L${points.join(' L')} L${x(spectrum.frequenciesHz[spectrum.frequenciesHz.length - 1])},${height - pad.b} Z` : '';

  return (
    <div ref={ref} className="spectrum-chart">
      <svg width={width} height={height} role="img" aria-label="Long-term average spectrum">
        <defs>
          <linearGradient id="spectrum-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="var(--accent-2)" stopOpacity="0.45" />
            <stop offset="1" stopColor="var(--accent-2)" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {[100, 1000, 10000].map((f) => (
          <g key={f}>
            <line x1={x(f)} x2={x(f)} y1={pad.t} y2={height - pad.b} className="chart-grid" />
            <text x={x(f)} y={height - 5} className="chart-label" textAnchor="middle">
              {f >= 1000 ? `${f / 1000}k` : f}
            </text>
          </g>
        ))}
        {[0, -20, -40, -60].map((db) => (
          <g key={db}>
            <line x1={pad.l} x2={width - pad.r} y1={y(db)} y2={y(db)} className="chart-grid" />
            <text x={pad.l - 6} y={y(db) + 3} className="chart-label" textAnchor="end">
              {db}
            </text>
          </g>
        ))}
        <path d={area} fill="url(#spectrum-fill)" />
        <polyline points={points.join(' ')} fill="none" stroke="var(--accent-2)" strokeWidth={1.5} />
      </svg>
    </div>
  );
}

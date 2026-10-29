import type { ReactNode } from 'react';
import type { CheckStatus, QualityCheck, VoiceProfile } from '../api/types';
import { formatTime } from '../audio/settings';
import { AlertIcon, CheckIcon, XIcon } from './Icons';

export function Avatar({ name, color, size = 36 }: { name: string; color: string; size?: number }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
  return (
    <span className="avatar" style={{ width: size, height: size, background: color, fontSize: size * 0.38 }} aria-hidden="true">
      {initials || '?'}
    </span>
  );
}

export function voiceTagline(voice: VoiceProfile): string {
  const s = voice.summary;
  const pitch = s.pitch.medianHz > 0 ? `${Math.round(s.pitch.medianHz)} Hz` : 'no pitch';
  return `${pitch} · ${formatTime(s.durationSeconds)}`;
}

export function StatusIcon({ status }: { status: CheckStatus }) {
  if (status === 'good') return <CheckIcon size={16} className="status-good" />;
  if (status === 'warning') return <AlertIcon size={16} className="status-warning" />;
  return <XIcon size={16} className="status-problem" />;
}

export function QualityList({ checks }: { checks: QualityCheck[] }) {
  return (
    <ul className="checks">
      {checks.map((c) => (
        <li key={c.id} className={`check check-${c.status}`}>
          <StatusIcon status={c.status} />
          <div>
            <strong>{c.label}</strong>
            <span>{c.message}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function QualityBadge({ quality }: { quality: 'good' | 'fair' | 'poor' }) {
  const label = { good: 'Great recording', fair: 'Usable recording', poor: 'Needs a retake' }[quality];
  return <span className={`badge badge-${quality}`}>{label}</span>;
}

export function Panel({ title, subtitle, actions, children, className = '' }: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${className}`}>
      <header className="panel-header">
        <div>
          <h3>{title}</h3>
          {subtitle && <p className="panel-subtitle">{subtitle}</p>}
        </div>
        {actions && <div className="panel-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function LevelMeter({ peak, rms }: { peak: number; rms: number }) {
  const toPct = (v: number) => {
    const db = 20 * Math.log10(Math.max(v, 1e-5));
    return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  };
  const peakDb = 20 * Math.log10(Math.max(peak, 1e-5));
  const zone = peakDb > -1 ? 'hot' : peakDb > -12 ? 'good' : peakDb > -30 ? 'ok' : 'low';
  return (
    <div className={`meter meter-${zone}`} role="meter" aria-label="Input level" aria-valuemin={-60} aria-valuemax={0} aria-valuenow={Math.round(peakDb)}>
      <div className="meter-rms" style={{ width: `${toPct(rms)}%` }} />
      <div className="meter-peak" style={{ left: `${toPct(peak)}%` }} />
      <div className="meter-target" title="Aim for peaks in this zone" />
    </div>
  );
}

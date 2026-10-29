import type { VoiceProfile } from '../api/types';
import { Avatar, voiceTagline } from '../components/common';
import { PlusIcon, Spinner } from '../components/Icons';

interface SidebarProps {
  voices: VoiceProfile[] | undefined;
  loading: boolean;
  activeId: string | undefined;
  creating: boolean;
}

export function Sidebar({ voices, loading, activeId, creating }: SidebarProps) {
  return (
    <aside className="sidebar">
      <a className={`btn btn-primary btn-block${creating ? ' is-active' : ''}`} href="#/new">
        <PlusIcon size={16} /> New voice
      </a>
      <div className="sidebar-heading">
        <span>Your voices</span>
        {loading && <Spinner size={12} />}
      </div>
      {voices && voices.length === 0 && <p className="sidebar-empty">No voices yet. Create one by reading a short script.</p>}
      <nav className="voice-list" aria-label="Voices">
        {voices?.map((v) => (
          <a key={v.id} href={`#/voice/${v.id}`} className={`voice-item${v.id === activeId ? ' is-active' : ''}`} aria-current={v.id === activeId ? 'page' : undefined}>
            <Avatar name={v.name} color={v.color} size={34} />
            <span className="voice-item-text">
              <span className="voice-item-name">{v.name}</span>
              <span className="voice-item-meta">{voiceTagline(v)}</span>
            </span>
            <span className={`quality-dot quality-${v.summary.overallQuality}`} title={`Recording quality: ${v.summary.overallQuality}`} />
          </a>
        ))}
      </nav>
    </aside>
  );
}

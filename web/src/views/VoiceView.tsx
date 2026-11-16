import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import type { TuningSettings } from '../api/types';
import { audioEngine } from '../audio/engine';
import { DEFAULT_SETTINGS, formatTime, maskSettings, noteName, sanitizeSettings, settingsEqual, type ModuleId } from '../audio/settings';
import { Avatar, EmptyState } from '../components/common';
import { CheckIcon, InfoIcon, SlidersIcon, SpeakIcon, Spinner } from '../components/Icons';
import { toast } from '../components/Toaster';
import { useAsync, useUndoable } from '../hooks/hooks';
import { Details } from './Details';
import { Speak } from './Speak';
import { Studio } from './Studio';

type Tab = 'tune' | 'speak' | 'details';

interface VoiceViewProps {
  voiceId: string;
  tab: string | undefined;
  onChanged: () => void;
}

export function VoiceView({ voiceId, tab, onChanged }: VoiceViewProps) {
  const voice = useAsync(() => api.voice(voiceId), [voiceId]);
  const { data: voiceData, setData: setVoiceData } = voice;
  const history = useUndoable<TuningSettings>(DEFAULT_SETTINGS);
  const [ready, setReady] = useState(false);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const pending = useRef<TuningSettings | null>(null);
  const active: Tab = tab === 'speak' || tab === 'details' ? tab : 'tune';
  // Sections switched off for auditioning. Not saved: it is a listening aid, not part of the voice.
  const [off, setOff] = useState<ReadonlySet<ModuleId>>(() => new Set());
  const heard = useMemo(() => maskSettings(history.value, off), [history.value, off]);

  // Load the saved tuning once per voice.
  const { reset } = history;
  useEffect(() => {
    if (voiceData && voiceData.id === voiceId && !ready) {
      reset(sanitizeSettings(voiceData.settings));
      setReady(true);
    }
  }, [voiceData, voiceId, ready, reset]);

  // Autosave tuning changes shortly after the user stops adjusting.
  useEffect(() => {
    if (!ready || !voiceData) return;
    if (settingsEqual(history.value, sanitizeSettings(voiceData.settings))) {
      pending.current = null;
      setSaveState('saved');
      return;
    }
    pending.current = history.value;
    setSaveState('saving');
    const timer = window.setTimeout(async () => {
      const settings = pending.current;
      if (!settings) return;
      try {
        const updated = await api.updateVoice(voiceId, { settings });
        if (pending.current === settings) pending.current = null;
        setVoiceData(updated);
      } catch (e) {
        setSaveState('error');
        toast.error(e);
      }
    }, 700);
    return () => window.clearTimeout(timer);
  }, [history.value, ready, voiceData, setVoiceData, voiceId]);

  // Flush unsaved changes and stop playback when leaving the voice.
  useEffect(
    () => () => {
      if (pending.current) void api.updateVoice(voiceId, { settings: pending.current }).catch(() => undefined);
      audioEngine.pause();
    },
    [voiceId],
  );

  if (voice.error) {
    return <EmptyState title="Voice not found">{voice.error}</EmptyState>;
  }
  if (!voice.data || !ready) {
    return (
      <div className="loading-page">
        <Spinner size={24} />
      </div>
    );
  }

  const profile = voice.data;
  const tabs: { id: Tab; label: string; icon: JSX.Element }[] = [
    { id: 'tune', label: 'Tune', icon: <SlidersIcon size={16} /> },
    { id: 'speak', label: 'Speak', icon: <SpeakIcon size={16} /> },
    { id: 'details', label: 'Details', icon: <InfoIcon size={16} /> },
  ];

  const rename = async (name: string) => {
    try {
      setVoiceData(await api.updateVoice(voiceId, { name }));
      onChanged();
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <div className="voice-view">
      <header className="voice-header">
        <Avatar name={profile.name} color={profile.color} size={48} />
        <div className="voice-header-text">
          <EditableName name={profile.name} onSave={rename} />
          <p className="faint">
            {profile.summary.pitch.register} register · {Math.round(profile.summary.pitch.medianHz)} Hz ({noteName(profile.summary.pitch.medianHz)}) ·{' '}
            {formatTime(profile.summary.durationSeconds)} recorded
            {profile.summary.wordsPerMinute ? ` · ${profile.summary.wordsPerMinute} wpm` : ''}
          </p>
        </div>
        <span className={`save-state save-${saveState}`} aria-live="polite">
          {saveState === 'saving' ? (
            <>
              <Spinner size={12} /> Saving
            </>
          ) : saveState === 'error' ? (
            'Not saved'
          ) : (
            <>
              <CheckIcon size={14} /> Saved
            </>
          )}
        </span>
      </header>

      <nav className="tabs" role="tablist">
        {tabs.map((t) => (
          <a key={t.id} role="tab" aria-selected={active === t.id} className={active === t.id ? 'is-active' : ''} href={`#/voice/${voiceId}${t.id === 'tune' ? '' : `/${t.id}`}`}>
            {t.icon}
            {t.label}
          </a>
        ))}
      </nav>

      {active === 'tune' && <Studio voice={profile} history={history} off={off} onOffChange={setOff} heard={heard} />}
      {active === 'speak' && <Speak voice={profile} settings={heard} />}
      {active === 'details' && <Details voice={profile} settings={history.value} onRename={rename} onDeleted={onChanged} />}
    </div>
  );
}

function EditableName({ name, onSave }: { name: string; onSave: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  useEffect(() => setValue(name), [name]);

  if (!editing) {
    return (
      <h1 className="voice-name" title="Click to rename" onClick={() => setEditing(true)}>
        {name}
      </h1>
    );
  }
  const commit = () => {
    setEditing(false);
    const trimmed = value.trim();
    if (trimmed && trimmed !== name) onSave(trimmed);
    else setValue(name);
  };
  return (
    <input
      className="voice-name-input"
      value={value}
      maxLength={60}
      autoFocus
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') {
          setValue(name);
          setEditing(false);
        }
      }}
      aria-label="Voice name"
    />
  );
}

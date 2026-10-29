import { api } from './api/client';
import { WaveIcon } from './components/Icons';
import { Toaster } from './components/Toaster';
import { useAsync, useHashRoute } from './hooks/hooks';
import { CreateVoice } from './views/CreateVoice';
import { Sidebar } from './views/Sidebar';
import { VoiceView } from './views/VoiceView';
import { Welcome } from './views/Welcome';

export function App() {
  const [route] = useHashRoute();
  const voices = useAsync(() => api.voices(), []);
  const [page, id, tab] = route;

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="#/">
          <span className="brand-mark">
            <WaveIcon size={18} />
          </span>
          VariaSynth
        </a>
        <span className="topbar-tagline">Custom voice studio</span>
        {voices.error && <span className="topbar-error">{voices.error}</span>}
      </header>
      <div className="layout">
        <Sidebar voices={voices.data} loading={voices.loading} activeId={page === 'voice' ? id : undefined} creating={page === 'new'} />
        <main className="main">
          {page === 'new' ? (
            <CreateVoice onCreated={voices.reload} />
          ) : page === 'voice' && id ? (
            <VoiceView key={id} voiceId={id} tab={tab} onChanged={voices.reload} />
          ) : (
            <Welcome voices={voices.data} />
          )}
        </main>
      </div>
      <Toaster />
    </div>
  );
}

import type { VoiceProfile } from '../api/types';
import { Avatar, voiceTagline } from '../components/common';
import { MicIcon, SlidersIcon, SpeakIcon } from '../components/Icons';

export function Welcome({ voices }: { voices: VoiceProfile[] | undefined }) {
  const steps = [
    { icon: <MicIcon size={22} />, title: 'Read a script', text: 'Pick one of the preset scripts and record yourself reading it, or upload a recording you already have.' },
    { icon: <SlidersIcon size={22} />, title: 'Tune it by hand', text: 'Drag faders, turn knobs and draw an EQ curve to reshape pitch, timbre, pace and tone in real time.' },
    { icon: <SpeakIcon size={22} />, title: 'Make it speak', text: 'Type anything and hear it in your custom voice, then export WAV files of the result.' },
  ];

  return (
    <div className="welcome">
      <section className="hero">
        <h1>Build your own voice.</h1>
        <p>VariaSynth captures your voice from a short reading and gives you a mixing desk to shape it into exactly the voice you want.</p>
        <a className="btn btn-primary btn-lg" href="#/new">
          <MicIcon size={18} /> Create a voice
        </a>
      </section>

      <ol className="steps">
        {steps.map((s, i) => (
          <li key={s.title} className="step-card">
            <span className="step-icon">{s.icon}</span>
            <span className="step-number">Step {i + 1}</span>
            <h3>{s.title}</h3>
            <p>{s.text}</p>
          </li>
        ))}
      </ol>

      {voices && voices.length > 0 && (
        <section>
          <h2 className="section-title">Recent voices</h2>
          <div className="voice-cards">
            {voices.slice(0, 6).map((v) => (
              <a key={v.id} className="voice-card" href={`#/voice/${v.id}`}>
                <Avatar name={v.name} color={v.color} size={44} />
                <span className="voice-card-text">
                  <strong>{v.name}</strong>
                  <span className="faint">
                    {v.summary.pitch.register} register · {voiceTagline(v)}
                  </span>
                </span>
              </a>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

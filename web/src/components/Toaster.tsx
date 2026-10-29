import { useEffect, useState } from 'react';
import { AlertIcon, CheckIcon, InfoIcon, XIcon } from './Icons';

type Kind = 'info' | 'success' | 'error';
interface Toast {
  id: number;
  kind: Kind;
  message: string;
}

let nextId = 1;
const listeners = new Set<(t: Toast) => void>();

/** Shows a transient notification from anywhere in the app. */
export const toast = {
  show(message: string, kind: Kind = 'info') {
    const t = { id: nextId++, kind, message };
    listeners.forEach((l) => l(t));
  },
  success: (message: string) => toast.show(message, 'success'),
  error: (error: unknown) => toast.show(error instanceof Error ? error.message : String(error), 'error'),
};

export function Toaster() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  useEffect(() => {
    const add = (t: Toast) => {
      setToasts((list) => [...list.slice(-3), t]);
      window.setTimeout(() => setToasts((list) => list.filter((x) => x.id !== t.id)), t.kind === 'error' ? 7000 : 3500);
    };
    listeners.add(add);
    return () => {
      listeners.delete(add);
    };
  }, []);

  return (
    <div className="toaster" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          {t.kind === 'error' ? <AlertIcon size={16} /> : t.kind === 'success' ? <CheckIcon size={16} /> : <InfoIcon size={16} />}
          <span>{t.message}</span>
          <button className="icon-btn" aria-label="Dismiss" onClick={() => setToasts((list) => list.filter((x) => x.id !== t.id))}>
            <XIcon size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

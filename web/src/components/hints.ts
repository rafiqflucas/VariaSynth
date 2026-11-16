import { useSyncExternalStore } from 'react';

/** The explanation of whichever control the pointer or keyboard focus is on, shown in the studio's hint bar. */
export interface Hint {
  label: string;
  text: string;
}

let current: Hint | null = null;
const listeners = new Set<() => void>();

function set(next: Hint | null): void {
  if (next?.label === current?.label && next?.text === current?.text) return;
  current = next;
  listeners.forEach((l) => l());
}

/** Props to spread on a control's root element so hovering or focusing it explains it. */
export function hintProps(label: string, text: string | undefined) {
  if (!text) return {};
  const show = () => set({ label, text });
  const hide = () => set(null);
  return { onPointerEnter: show, onPointerLeave: hide, onFocus: show, onBlur: hide };
}

export function useHint(): Hint | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}

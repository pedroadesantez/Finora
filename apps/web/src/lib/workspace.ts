import { useSyncExternalStore } from 'react';

const KEY = 'finora.workspace';
const listeners = new Set<() => void>();
// Remembered for the next visit, but each tab keeps its own, so two can be open side by side.
const saved = () => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};
let current = saved();

export function openWorkspace(id: string) {
  current = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Private windows can refuse storage. The choice then lasts until the page closes.
  }
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useOpenWorkspaceId = () => useSyncExternalStore(subscribe, () => current);

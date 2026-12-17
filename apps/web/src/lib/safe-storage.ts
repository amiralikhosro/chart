import type { StateStorage } from 'zustand/middleware';
import { useToasts } from './toasts';

/** Values kept for this page only, when the browser refuses to store them. */
const memory = new Map<string, string>();
let told = false;

function tell(title: string) {
  if (told) return;
  told = true;
  useToasts.getState().push({
    tone: 'error',
    title,
    body: "New changes on this device won't survive a reload. Sign in to keep them in your account.",
  });
}

/**
 * localStorage that never throws: it may be blocked (cookies off) or full. The workspace then
 * works for this page and the user is told once. Throws on the server, where `persist` must
 * stay off (a shared map would mix visitors).
 */
export function safeStorage(): StateStorage {
  if (typeof localStorage === 'undefined' && typeof window === 'undefined')
    throw new Error('no storage on the server');
  return {
    getItem: (key) => {
      try {
        return memory.get(key) ?? localStorage.getItem(key);
      } catch {
        return memory.get(key) ?? null;
      }
    },
    setItem: (key, value) => {
      try {
        localStorage.setItem(key, value);
        memory.delete(key);
      } catch {
        memory.set(key, value);
        tell("This browser can't save your workspace");
      }
    },
    removeItem: (key) => {
      memory.delete(key);
      try {
        localStorage.removeItem(key);
      } catch {
        // Blocked: nothing was stored.
      }
    },
  };
}

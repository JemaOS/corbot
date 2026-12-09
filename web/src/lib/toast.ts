import { create } from 'zustand';

export interface Toast { id: number; text: string; action?: { label: string; run: () => void } }
interface ToastState { toasts: Toast[]; push: (t: Omit<Toast, 'id'>, ms?: number) => void; dismiss: (id: number) => void }

let seq = 0;

/** Short messages at the bottom of the window, with at most one action (usually Undo). */
export const useToasts = create<ToastState>((set) => ({
  toasts: [],
  push: (t, ms = 6000) => {
    const id = ++seq;
    set((s) => ({ toasts: [...s.toasts, { ...t, id }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })), ms);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
}));

export const toast = (text: string, action?: Toast['action'], ms?: number) => useToasts.getState().push({ text, action }, ms);

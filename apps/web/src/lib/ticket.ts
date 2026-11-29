import { create } from 'zustand';

/** A price picked elsewhere (order book, chart) for the order ticket to use as a limit. */
export const useTicketPrefill = create<{
  price: number | null;
  seq: number;
  pick: (price: number) => void;
}>()((set) => ({
  price: null,
  seq: 0,
  pick: (price) => set((s) => ({ price, seq: s.seq + 1 })),
}));

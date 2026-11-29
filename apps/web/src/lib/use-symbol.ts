'use client';

import { useQuery } from '@tanstack/react-query';
import { searchSymbols } from './api';
import { symbolOf } from './format';

export function useSymbol(ticker: string) {
  return useQuery({
    queryKey: ['symbol', ticker],
    queryFn: async ({ signal }) =>
      (await searchSymbols(symbolOf(ticker), signal)).find((s) => s.ticker === ticker) ?? null,
    staleTime: Infinity,
  });
}

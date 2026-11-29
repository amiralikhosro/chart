import type { MetadataRoute } from 'next';
import { fetchScreenerServer, symbolPath } from '@/lib/markets-api';

const SITE = process.env.SITE_URL ?? 'http://localhost:3000';

// Regenerated hourly; the tracked universe changes only when ingest re-ranks it.
export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages: MetadataRoute.Sitemap = [
    { url: `${SITE}/`, changeFrequency: 'always', priority: 1 },
    { url: `${SITE}/screener`, changeFrequency: 'always', priority: 0.8 },
    { url: `${SITE}/heatmap`, changeFrequency: 'always', priority: 0.8 },
  ];
  const rows = await fetchScreenerServer({ limit: 500 }).catch(() => []);
  return [
    ...pages,
    ...rows.map((r) => ({
      url: `${SITE}${symbolPath(r.ticker)}`,
      changeFrequency: 'hourly' as const,
      priority: 0.6,
    })),
  ];
}

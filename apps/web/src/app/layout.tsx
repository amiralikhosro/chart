import type { Metadata } from 'next';
import { IBM_Plex_Mono, IBM_Plex_Sans } from 'next/font/google';
import Script from 'next/script';
import type { ReactNode } from 'react';
import { Providers } from './providers';
import './globals.css';

const plexSans = IBM_Plex_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-plex-sans',
  display: 'swap',
});

const plexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-plex-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  // The chart page's tab follows the selected symbol and live price (useDocumentTitle).
  title: 'Charting Platform',
  description: 'Real-time charts, indicators and market analysis.',
};

/**
 * Applies the saved theme before first paint (the store only hydrates after React mounts,
 * which flashed the dark default for light-theme users). Reads `workspace:v1` only.
 */
const THEME_BOOT = `try{var t=JSON.parse(localStorage.getItem('workspace:v1')||'{}').state;if(t&&(t.theme==='light'||t.theme==='dark'))document.documentElement.dataset.theme=t.theme}catch(e){}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      data-theme="dark"
      suppressHydrationWarning
      className={`${plexSans.variable} ${plexMono.variable}`}
    >
      <body>
        <Script id="theme-boot" strategy="beforeInteractive">
          {THEME_BOOT}
        </Script>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}

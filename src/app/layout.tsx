import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { AppShell } from "@/components/app/app-shell";
import "./globals.css";
import { APP_NAME, PAGE_DESCRIPTION, PAGE_THEME_COLOR } from "@/constants/app";
import { isTeamPage } from '@/lib/team/page-authority';
import { spacePage } from '@/lib/spaces/page';
import { headers } from 'next/headers';
import { APPEARANCE_SCRIPT } from '@/lib/client/appearance-script';
import { documentContext } from '@/lib/home/document-context';

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  title: APP_NAME,
  description: PAGE_DESCRIPTION,
  appleWebApp: { capable: true, title: APP_NAME, statusBarStyle: 'default' },
};

// `cover` is what makes iOS report the home indicator and the camera cutout:
// without it an installed app still draws to the bottom of the screen, but every
// env(safe-area-inset-*) is 0. Anything that meets a screen edge pads itself with
// them (docs/safe-areas.md).
export const viewport: Viewport = { themeColor: PAGE_THEME_COLOR, viewportFit: 'cover' };

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const team = await isTeamPage();
  const space = team ? null : await spacePage();
  const { initialHomeContext, attributes } = await documentContext(await headers(), { team, space });
  return (
    <html
      lang="en"
      className={`${inter.variable} dark`}
      // The default is dark. APPEARANCE_SCRIPT
      // applies this browser's light theme before first paint, so the server's class
      // can differ from the document's by the time React hydrates.
      suppressHydrationWarning
      {...attributes}
    >
      <head>
        {/* Inline and first in the head, so it runs while the document parses, before
            first paint. next/script's beforeInteractive queues it for Next's runtime,
            which runs after the first frame and so let the default flash. */}
        <script id="ri-appearance" dangerouslySetInnerHTML={{ __html: APPEARANCE_SCRIPT }} />
      </head>
      <body className="antialiased">
        <AppShell team={team} space={space} initialHomeContext={initialHomeContext}>{children}</AppShell>
      </body>
    </html>
  );
}

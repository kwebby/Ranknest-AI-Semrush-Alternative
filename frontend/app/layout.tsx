import type { Metadata } from "next";
import "./fonts/fonts.css";
import "./globals.css";
import { ThemeProvider } from "@/components/providers/ThemeProvider";
import { ProfileProvider } from "@/components/providers/ProfileProvider";
import { PropertyProvider } from "@/components/providers/PropertyProvider";
import { SampleLinks } from "@/components/v2/SampleLinks";

/**
 * Root layout. Two font variables feed the Tailwind theme in globals.css:
 * Inter for all text, JetBrains Mono for code and keys. Both are in app/fonts, so nothing is asked of Google.
 */

export const metadata: Metadata = {
  title: "RanknestAI — SEO/GEO Suite",
  description: "RanknestAI — a complete SEO & GEO (Generative Engine Optimization) suite.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full">
        <ThemeProvider>
          <ProfileProvider>
            <PropertyProvider>{children}</PropertyProvider>
          </ProfileProvider>
          <SampleLinks />
        </ThemeProvider>
      </body>
    </html>
  );
}

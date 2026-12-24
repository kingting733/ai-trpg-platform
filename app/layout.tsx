import type { Metadata } from "next";
import "./globals.css";
import { Navbar } from "@/components/Navbar";
import { ActiveGamePopup } from "@/components/ActiveGamePopup";

export const metadata: Metadata = {
  title: "TRPG Adventure Platform",
  description: "AI-powered multiplayer TRPG text adventure",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        {/* Linked here, not @imported from globals.css: an import is only found
            after the stylesheet has arrived, which adds a whole extra wait. */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Noto+Serif+TC:wght@600;700;900&family=Cormorant:wght@500;600;700&display=swap" />
      </head>
      <body className="min-h-screen bg-[#0c0a07] text-zinc-200">
        <Navbar />
        <main className="container mx-auto px-4 py-8 max-w-6xl">
          {children}
        </main>
        <ActiveGamePopup />
      </body>
    </html>
  );
}

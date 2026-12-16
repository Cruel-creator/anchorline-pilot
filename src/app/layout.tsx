import type { Metadata } from "next";
import { Inter, Source_Serif_4 } from "next/font/google";
import { TopBar } from "@/components/dash/TopBar";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const serif = Source_Serif_4({ subsets: ["latin"], variable: "--font-serif-title", display: "swap" });

export const metadata: Metadata = {
  title: "Anchorline Pilot",
  description: "Anchorline News-Driven Trading Pilot: read-only views of a paper-trading pilot.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`h-full antialiased ${inter.variable} ${serif.variable}`}>
      <body className="min-h-full flex flex-col">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-1">
          Skip to content
        </a>
        <TopBar />
        <div id="main" className="flex flex-1 flex-col">
          {children}
        </div>
      </body>
    </html>
  );
}

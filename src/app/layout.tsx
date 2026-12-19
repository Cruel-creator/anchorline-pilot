import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { TopBar } from "@/components/dash/TopBar";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: "Anchorline Pilot",
  description: "Anchorline News-Driven Trading Pilot: read-only views of a paper-trading pilot.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html suppressHydrationWarning lang="en" className={`h-full antialiased ${inter.variable}`}>
      <head><script dangerouslySetInnerHTML={{__html:`(function(){function restore(){try{['data-night','data-mask'].forEach(function(k){document.documentElement.setAttribute(k,localStorage.getItem(k)==='on'?'on':'off')})}catch{}}restore();window.addEventListener('storage',restore)})()`}}/></head>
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

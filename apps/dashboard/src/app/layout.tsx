import "./globals.css";
import type { Metadata } from "next";
export const metadata: Metadata = { title: "SmartManager License Hub", description: "Central licensing for the SmartManager ecosystem", robots: { index: false, follow: false } };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (<html lang="en"><body>{children}</body></html>);
}

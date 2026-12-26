import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Minch AI — Backend API",
  description:
    "Inference router, pgvector knowledge base and Telegram webhook for Minch AI (ምንጭ AI).",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

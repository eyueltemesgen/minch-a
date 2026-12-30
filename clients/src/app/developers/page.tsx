import type { Metadata } from "next";
import { DeveloperPortal } from "@/components/developer-portal";

export const metadata: Metadata = {
  title: "Minch AI Developers — API keys, docs and playground",
  description:
    "Build Ethiopian-language apps with the Minch AI API: minch_live_ keys, OpenAI-compatible chat completions, free tier in ETB.",
};

export default function DevelopersPage() {
  return <DeveloperPortal />;
}

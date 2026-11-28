import { smiAdapter } from "./smi";
import { wssAdapter } from "./wss";
import { funnelAdapter } from "./funnel";
import { paaAdapter } from "./paa";
import type { LegacyAdapter, LegacyFormat } from "./types";
export * from "./types";

export const ADAPTERS: Record<LegacyFormat, LegacyAdapter> = {
  "SMI-LIC": smiAdapter, WSS1: wssAdapter, "SMLIC-RS256": funnelAdapter, "PAA-EC": paaAdapter,
};
export const isLegacyFormat = (f: string): f is LegacyFormat => f in ADAPTERS;

import type { UsageMachineFeed } from '@pocket-deck/shared';

export interface MachineUsageSummary {
  machine: UsageMachineFeed;
  label: string;
  periodTokens: number;
  periodCostUsd: number;
  periodTurns: number;
  allTokens: number;
  allCostUsd: number;
}

export interface HarnessSpeedSummary {
  p50Tps: number;
  samples: number;
}

export interface LiveFleetStatus {
  activeAgents: number;
  workingAgents: number;
  blockedAgents: number;
  runningSessions: number;
}

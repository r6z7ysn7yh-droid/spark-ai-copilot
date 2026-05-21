export type ScenarioId = 'JOIN_SKEW' | 'AGGREGATE_SKEW' | 'OOM' | 'SMALL_FILES';

export type RiskLevel = 'CRITICAL' | 'WARNING' | 'INFO';

export interface SparkStageMetrics {
  stageId: number;
  taskCount: number;
  maxTaskTimeMs: number;
  avgTaskTimeMs: number;
  shuffleReadBytes: number;
  shuffleWriteBytes: number;
  spillToDiskBytes: number;
}

export interface DiagnosisReport {
  appId: string;
  riskLevel: RiskLevel;
  matchedScenario: ScenarioId;
  summary: string;
  detailLogs: string;
  stageMetrics: SparkStageMetrics[];
}

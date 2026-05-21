import { parseUserLogOrSql, type ParsedScenario } from './log-parser';
import { getSparkKnowledgeForScenario } from './knowledge';
import { getMockSparkMetrics } from './mock-metrics';
import { resolveEffectiveAppId } from './app-id';
import type { DiagnosisReport, ScenarioId, SparkStageMetrics } from './types';

const SCENARIO_PRIORITY: Record<ParsedScenario, number> = {
  OOM: 4,
  JOIN_SKEW: 3,
  AGGREGATE_SKEW: 3,
  SMALL_FILES: 1,
};

const SCENARIO_SOP_HINT: Record<ScenarioId, string> = {
  JOIN_SKEW: '优先对照 SOP [SCENARIO_1]/[SCENARIO_2]：加盐打散、Broadcast 小表、AQE skewJoin。',
  AGGREGATE_SKEW: '优先对照 SOP [SCENARIO_4]：两阶段聚合（局部加盐 -> 全局去盐）。',
  OOM: '优先排查 Executor Memory / memoryOverhead / Off-Heap，结合 Stage Spill 与 Shuffle 峰值。',
  SMALL_FILES: '优先对照 SOP [SCENARIO_7]：coalescePartitions、maxPartitionBytes、写入前 repartition。',
};

export interface SkewRatioEntry {
  stageId: number;
  taskCount: number;
  maxTaskTimeMs: number;
  avgTaskTimeMs: number;
  timeSkewRatio: number;
  shuffleReadGb: number;
  spillToDiskGb: number;
}

export interface SparkContextPayload {
  report: DiagnosisReport;
  finalScenario: ScenarioId;
  mockScenario: ScenarioId;
  parserScenario?: ParsedScenario;
  parserOverride: boolean;
  isSql: boolean;
  skewRatios: SkewRatioEntry[];
  worstTimeSkewRatio: number;
  knowledge: {
    caseCount: number;
    presetCount: number;
    antiPatternCount: number;
  };
}

function mergeScenario(mockScenario: ScenarioId, parserScenario?: ParsedScenario): {
  final: ScenarioId;
  overridden: boolean;
} {
  if (!parserScenario) {
    return { final: mockScenario, overridden: false };
  }
  if (parserScenario === mockScenario) {
    return { final: mockScenario, overridden: false };
  }

  const parserRank = SCENARIO_PRIORITY[parserScenario];
  const mockRank = SCENARIO_PRIORITY[mockScenario as ParsedScenario] ?? 0;

  if (parserRank >= mockRank) {
    return { final: parserScenario, overridden: true };
  }
  return { final: mockScenario, overridden: false };
}

function computeSkewRatios(stages: SparkStageMetrics[]): SkewRatioEntry[] {
  return stages.map((s) => ({
    stageId: s.stageId,
    taskCount: s.taskCount,
    maxTaskTimeMs: s.maxTaskTimeMs,
    avgTaskTimeMs: s.avgTaskTimeMs,
    timeSkewRatio:
      s.avgTaskTimeMs > 0 ? Math.round((s.maxTaskTimeMs / s.avgTaskTimeMs) * 100) / 100 : 0,
    shuffleReadGb: Math.round((s.shuffleReadBytes / 1024 ** 3) * 100) / 100,
    spillToDiskGb: Math.round((s.spillToDiskBytes / 1024 ** 3) * 100) / 100,
  }));
}

function findWorstSkewRatio(ratios: SkewRatioEntry[]): number {
  return ratios.reduce((max, r) => Math.max(max, r.timeSkewRatio), 0);
}

function formatBytesHuman(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${bytes} B`;
}

function buildEnhancedPrompt(
  payload: SparkContextPayload,
  userInput: string,
  baseReport: DiagnosisReport,
  knowledge: ReturnType<typeof getSparkKnowledgeForScenario>
): string {
  const hotStage = payload.skewRatios.reduce(
    (best, cur) => (cur.timeSkewRatio > best.timeSkewRatio ? cur : best),
    payload.skewRatios[0]
  );

  const hotStageLine = hotStage
    ? `热点 Stage ${hotStage.stageId}: maxTaskTime=${hotStage.maxTaskTimeMs}ms, avgTaskTime=${hotStage.avgTaskTimeMs}ms, 倾斜比 max/avg=${hotStage.timeSkewRatio}x, Spill=${hotStage.spillToDiskGb}GB`
    : '无 Stage 指标';

  const overrideNote = payload.parserOverride
    ? `⚠️ 静态网关覆写：Mock 场景=${payload.mockScenario} → 用户粘贴物证=${payload.parserScenario}`
    : `场景一致：${payload.finalScenario}`;

  return `[Spark 静态诊断网关 · 结构化上下文]

## Application
- appId: ${payload.report.appId}
- riskLevel: ${payload.report.riskLevel}
- finalScenario: ${payload.finalScenario}
- ${overrideNote}
- inputType: ${payload.isSql ? 'SQL' : 'LOG/TEXT'}
- sopHint: ${SCENARIO_SOP_HINT[payload.finalScenario]}

## 执行摘要
${payload.report.summary}

## 倾斜量化 (max/avg)
- worstTimeSkewRatio: ${payload.worstTimeSkewRatio}x
- ${hotStageLine}
- stageSkewTable: ${JSON.stringify(payload.skewRatios, null, 2)}

## Stage Metrics (Shuffle / Spill)
${baseReport.stageMetrics
  .map(
    (s) =>
      `Stage ${s.stageId} | tasks=${s.taskCount} | shuffleRead=${formatBytesHuman(s.shuffleReadBytes)} | shuffleWrite=${formatBytesHuman(s.shuffleWriteBytes)} | spill=${formatBytesHuman(s.spillToDiskBytes)}`
  )
  .join('\n')}

## Driver / Executor 日志摘录
${baseReport.detailLogs}

## 相似生产案例（spark_case_library.json · 已按场景裁剪）
${knowledge.casesText}

## 推荐参数预设（spark_param_presets.json）
${knowledge.presetsText}

## 命中反模式（spark_anti_patterns.md）
${knowledge.antiPatternsText}

## 用户原始输入
${userInput}`;
}

export function buildSparkContext(
  appId: string,
  userInput: string
): { enhancedPrompt: string; report: SparkContextPayload } {
  const effectiveAppId = resolveEffectiveAppId(appId, userInput);
  const baseReport = getMockSparkMetrics(effectiveAppId);
  const { detectedScenario: parserScenario, isSql } = parseUserLogOrSql(userInput);
  const { final: finalScenario, overridden: parserOverride } = mergeScenario(
    baseReport.matchedScenario,
    parserScenario
  );

  const skewRatios = computeSkewRatios(baseReport.stageMetrics);
  const worstTimeSkewRatio = findWorstSkewRatio(skewRatios);
  const knowledgeBundle = getSparkKnowledgeForScenario(finalScenario, userInput);

  const report: SparkContextPayload = {
    report: {
      ...baseReport,
      appId: effectiveAppId,
      matchedScenario: finalScenario,
    },
    finalScenario,
    mockScenario: baseReport.matchedScenario,
    parserScenario,
    parserOverride,
    isSql,
    skewRatios,
    worstTimeSkewRatio,
    knowledge: {
      caseCount: knowledgeBundle.caseCount,
      presetCount: knowledgeBundle.presetCount,
      antiPatternCount: knowledgeBundle.antiPatternCount,
    },
  };

  const enhancedPrompt = buildEnhancedPrompt(report, userInput, baseReport, knowledgeBundle);

  return { enhancedPrompt, report };
}

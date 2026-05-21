import { parseUserLogOrSql, type ParsedScenario } from './log-parser';
import { getMockSparkMetrics } from './mock-metrics';
import { resolveEffectiveAppId } from './app-id';
import type { DiagnosisReport, ScenarioId } from './types';

const SCENARIO_PRIORITY: Record<ParsedScenario, number> = {
  OOM: 4,
  JOIN_SKEW: 3,
  AGGREGATE_SKEW: 3,
  SMALL_FILES: 1,
};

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

/**
 * 客户端可用的 Spark 诊断单生成（仅 mock 指标 + 日志/SQL 解析，不读 public/knowledge 文件）
 */
export function buildSparkDiagnosisReport(appId: string, userInput: string): DiagnosisReport {
  const effectiveAppId = resolveEffectiveAppId(appId, userInput);
  const baseReport = getMockSparkMetrics(effectiveAppId);
  const { detectedScenario: parserScenario } = parseUserLogOrSql(userInput);
  const { final: finalScenario } = mergeScenario(baseReport.matchedScenario, parserScenario);

  return {
    ...baseReport,
    appId: effectiveAppId,
    matchedScenario: finalScenario,
  };
}

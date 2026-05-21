'use client';

import { AlertTriangle } from 'lucide-react';
import type { DiagnosisReport, RiskLevel, SparkStageMetrics } from '@/lib/spark/types';

interface SparkDiagnosisPanelProps {
  report: DiagnosisReport;
}

function calcSkewRatio(maxMs: number, avgMs: number): number | null {
  if (avgMs <= 0 || maxMs <= 0) return null;
  return maxMs / avgMs;
}

function formatDurationMs(ms: number): string {
  if (ms >= 3_600_000) return `${(ms / 3_600_000).toFixed(1)}h`;
  if (ms >= 60_000) return `${(ms / 60_000).toFixed(1)}min`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${ms}ms`;
}

function formatBytesGb(bytes: number): string {
  if (bytes <= 0) return '0.00';
  return (bytes / 1024 / 1024 / 1024).toFixed(2);
}

function RiskBadge({ level }: { level: RiskLevel }) {
  if (level === 'CRITICAL') {
    return (
      <span className="inline-flex items-center gap-2 rounded-md border border-red-500/40 bg-red-950/60 px-2.5 py-1 text-xs font-semibold text-red-300">
        <span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" aria-hidden />
        [ 严重事故 ]
      </span>
    );
  }
  if (level === 'WARNING') {
    return (
      <span className="rounded-md border border-amber-500/40 bg-amber-950/50 px-2.5 py-1 text-xs font-semibold text-amber-300">
        [ 风险预警 ]
      </span>
    );
  }
  return (
    <span className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-semibold text-zinc-400">
      [ 信息 ]
    </span>
  );
}

function StageMetricBlock({ stage }: { stage: SparkStageMetrics }) {
  const skewRatio = calcSkewRatio(stage.maxTaskTimeMs, stage.avgTaskTimeMs);
  const skewLabel =
    skewRatio !== null ? `${skewRatio.toFixed(1)}` : 'N/A';
  const isSevereSkew = skewRatio !== null && skewRatio > 5;
  const hasSpill = stage.spillToDiskBytes > 0;

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/80 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold text-zinc-200">
          Stage {stage.stageId}
        </span>
        <span className="text-xs text-zinc-500">{stage.taskCount.toLocaleString()} tasks</span>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs text-zinc-400">
        <div>
          <span className="text-zinc-500">maxTaskTime</span>
          <p className="mt-0.5 font-mono text-zinc-200">
            {formatDurationMs(stage.maxTaskTimeMs)}
          </p>
        </div>
        <div>
          <span className="text-zinc-500">avgTaskTime</span>
          <p className="mt-0.5 font-mono text-zinc-200">
            {formatDurationMs(stage.avgTaskTimeMs)}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-zinc-500">【倾斜倍数】</span>
        <span
          className={`font-mono text-sm font-bold ${
            isSevereSkew ? 'text-red-400' : 'text-zinc-200'
          }`}
        >
          {skewLabel}
          {skewRatio !== null ? 'x' : ''}
        </span>
        {isSevereSkew && (
          <span className="rounded border border-red-500/50 bg-red-950/70 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-red-300">
            [ 严重长尾现象 ]
          </span>
        )}
      </div>

      {hasSpill && (
        <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-950/20 px-3 py-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" strokeWidth={2} />
          <p className="text-xs leading-relaxed text-amber-200/90">
            🚨 Shuffle 溢写磁盘：{formatBytesGb(stage.spillToDiskBytes)} GB
            (内存不足，产生严重物理 I/O 阻塞)
          </p>
        </div>
      )}
    </div>
  );
}

export function SparkDiagnosisPanel({ report }: SparkDiagnosisPanelProps) {
  if (!report?.appId) return null;

  const stages = report.stageMetrics ?? [];

  return (
    <div className="bg-zinc-950 border border-red-900/30 rounded-xl p-5 my-4 space-y-4 shadow-lg shadow-red-950/10">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3">
        <h3 className="text-sm font-semibold text-zinc-200">
          🔍 异常诊断单：{report.appId}
        </h3>
        <RiskBadge level={report.riskLevel} />
      </div>

      <div className="space-y-2">
        <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">
          死因诊断摘要
        </p>
        <p className="text-base font-semibold leading-relaxed text-zinc-100">
          {report.summary}
        </p>
      </div>

      <p className="text-sm text-zinc-300">
        <span className="font-bold text-zinc-100">🎯 触发内部调优 SOP：</span>
        {report.matchedScenario}
      </p>

      {stages.length > 0 && (
        <div className="space-y-3">
          <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">
            异常 Stage 指标剖析
          </p>
          {stages.map((stage) => (
            <StageMetricBlock key={stage.stageId} stage={stage} />
          ))}
        </div>
      )}
    </div>
  );
}

export default SparkDiagnosisPanel;

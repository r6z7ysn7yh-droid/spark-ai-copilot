import type { DiagnosisReport, ScenarioId } from './types';

type MockProfile = 'JOIN_SKEW' | 'OOM' | 'SMALL_FILES';

function resolveProfile(appId: string): MockProfile {
  const id = appId.toLowerCase();
  if (id.endsWith('_oom') || id.includes('oom') || id.includes('memory')) return 'OOM';
  if (id.endsWith('_small') || id.includes('small_file') || id.includes('smallfiles')) {
    return 'SMALL_FILES';
  }
  if (
    id.endsWith('_join') ||
    id.endsWith('_skew') ||
    id.includes('join_skew') ||
    id.includes('shuffle')
  ) {
    return 'JOIN_SKEW';
  }
  const hash = appId.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0);
  const profiles: MockProfile[] = ['JOIN_SKEW', 'OOM', 'SMALL_FILES'];
  return profiles[hash % 3];
}

const JOIN_SKEW_REPORT: Omit<DiagnosisReport, 'appId'> = {
  riskLevel: 'CRITICAL',
  matchedScenario: 'JOIN_SKEW',
  summary:
    'Stage 10 Shuffle Join 出现极端长尾：单 Task 耗时 3600s，集群均值 120s，倾斜比 30:1；Shuffle Read 热点分区 Spill 至磁盘 48GB，已触发 Fetch Failure 级联。',
  detailLogs: `26/05/21 14:32:08 WARN scheduler.TaskSetManager: Lost task 45.0 in stage 10.0 (TID 12847) (executor-7.prod-cluster.com executor driver): java.io.IOException: Connection reset by peer
26/05/21 14:32:08 ERROR scheduler.TaskSetManager: Task 45 in stage 10.0 failed 4 times; aborting job
26/05/21 14:32:09 ERROR executor.Executor: Exception in task 45.0 in stage 10.0 (TID 12847)
org.apache.spark.shuffle.FetchFailedException: Failed to connect to executor-12.prod-cluster.com:7337
  at org.apache.spark.storage.ShuffleBlockFetcherIterator.throwFetchFailedException(ShuffleBlockFetcherIterator.scala:1234)
  at org.apache.spark.sql.execution.exchange.ShuffleExchangeExec.$anonfun$doExecute$3(ShuffleExchangeExec.scala:198)

26/05/21 14:32:10 INFO dagscheduler.DAGScheduler: ResultStage 10 (shuffle at $anonfun$withNewExecutionId$1 at SQLExecution.scala:92) failed due to job failure
26/05/21 14:32:10 ERROR yarn.ApplicationMaster: User class threw exception: org.apache.spark.SparkException: Job aborted due to stage failure: Stage 10 failed 4 times

Executor: Task 45 in stage 10.0 failed due to fetch failure
  Remote fetch failed for shuffle block shuffle_10_45_0 from BlockManagerId(executor-12, executor-12.prod-cluster.com, 7337, None)
  Most recent failure reason: org.apache.spark.network.client.TransportResponseHandler: Still have 1 requests outstanding when connection from executor-12 is closed

26/05/21 14:32:11 WARN memory.MemoryStore: Not enough space to cache rdd_23_45 in memory! 2.1 GB requested, 512 MB free
26/05/21 14:32:12 INFO spark.executor.Executor: Spilling map output for shuffle block shuffle_10_45_0 to disk (48.2 GB written so far)
26/05/21 14:32:15 INFO sql.adaptive.AdaptiveSparkPlan: Skew join optimization skipped: skewedPartitionThresholdInBytes=256MB, maxPartitionBytes=1.8GB exceeds factor 5x`,
  stageMetrics: [
    {
      stageId: 8,
      taskCount: 4000,
      maxTaskTimeMs: 185000,
      avgTaskTimeMs: 142000,
      shuffleReadBytes: 128_849_018_880,
      shuffleWriteBytes: 131_072_000_000,
      spillToDiskBytes: 2_147_483_648,
    },
    {
      stageId: 10,
      taskCount: 4000,
      maxTaskTimeMs: 3_600_000,
      avgTaskTimeMs: 120_000,
      shuffleReadBytes: 412_316_860_416,
      shuffleWriteBytes: 398_458_880_000,
      spillToDiskBytes: 51_539_607_552,
    },
    {
      stageId: 11,
      taskCount: 200,
      maxTaskTimeMs: 890000,
      avgTaskTimeMs: 310000,
      shuffleReadBytes: 52_428_800_000,
      shuffleWriteBytes: 0,
      spillToDiskBytes: 8_589_934_592,
    },
  ],
};

const OOM_REPORT: Omit<DiagnosisReport, 'appId'> = {
  riskLevel: 'CRITICAL',
  matchedScenario: 'OOM',
  summary:
    'Executor 物理内存击穿 YARN cgroup 上限（16.5GB / 16GB），Shuffle + Off-Heap 聚合导致 JVM Heap 与 Overhead 同时触顶；Stage 6 SortAggregate 单 Task RSS 异常。',
  detailLogs: `26/05/21 09:18:42 INFO yarn.ApplicationMaster: Final app status: FAILED, exitCode: 13, (reason: User class threw exception: org.apache.spark.SparkException: Job aborted due to stage failure)

26/05/21 09:18:40 ERROR yarn.YarnAllocator: Container from a bad node: container_1703123456789_0042_01_000045 on host: executor-23.prod-cluster.com. Exit status: 143. Diagnostics: Container killed by YARN for exceeding memory limits. 16.5 GB of 16 GB physical memory used. Consider boosting spark.executor.memoryOverhead or disabling off-heap memory.
  Container killed on request. Exit code is 143
  [2026-05-21 09:18:38,912] Container exited with a non-zero exit code 143.

26/05/21 09:18:39 ERROR executor.Executor: Exception in task 128.0 in stage 6.0 (TID 8821)
java.lang.OutOfMemoryError: Java heap space
  at org.apache.spark.unsafe.Platform.allocateDirectBuffer(Platform.java:58)
  at org.apache.spark.sql.catalyst.expressions.UnsafeRow.copy(UnsafeRow.java:456)
  at org.apache.spark.sql.execution.aggregate.SortAggregateExec.$anonfun$doExecute$1(SortAggregateExec.scala:112)

26/05/21 09:18:39 WARN memory.MemoryStore: Failed to allocate a page (16777216 bytes), try again.
26/05/21 09:18:39 ERROR spark.SparkContext: Error initializing SparkContext.
org.apache.spark.memory.SparkOutOfMemoryError: Unable to acquire 16777216 bytes of memory, got 0

26/05/21 09:18:40 INFO spark.executor.Executor: Executor is trying to kill task 128.0 in stage 6.0 (TID 8821), reason: Container killed by YARN for exceeding memory limits. 16.5 GB of 16 GB physical memory used.

26/05/21 09:18:41 INFO cluster.YarnClusterScheduler: Lost executor 23 on executor-23.prod-cluster.com: Container killed by YARN for exceeding memory limits. 16.5 GB of 16 GB physical memory used.`,
  stageMetrics: [
    {
      stageId: 4,
      taskCount: 8000,
      maxTaskTimeMs: 420000,
      avgTaskTimeMs: 380000,
      shuffleReadBytes: 89_478_485_760,
      shuffleWriteBytes: 92_274_041_600,
      spillToDiskBytes: 12_884_901_888,
    },
    {
      stageId: 6,
      taskCount: 8000,
      maxTaskTimeMs: 1_240_000,
      avgTaskTimeMs: 890000,
      shuffleReadBytes: 156_237_824_000,
      shuffleWriteBytes: 0,
      spillToDiskBytes: 34_359_738_368,
    },
    {
      stageId: 7,
      taskCount: 1,
      maxTaskTimeMs: 0,
      avgTaskTimeMs: 0,
      shuffleReadBytes: 0,
      shuffleWriteBytes: 0,
      spillToDiskBytes: 0,
    },
  ],
};

const SMALL_FILES_REPORT: Omit<DiagnosisReport, 'appId'> = {
  riskLevel: 'WARNING',
  matchedScenario: 'SMALL_FILES',
  summary:
    '上游 Map 阶段产出 20,000+ 碎片化 Shuffle Partition，单 Task Shuffle Read 均值 < 64KB，Driver MapOutputTracker 协调开销主导端到端延迟；建议 Coalesce / AQE coalescePartitions 合并小文件。',
  detailLogs: `26/05/21 16:05:12 INFO scheduler.DAGScheduler: Submitting 20000 missing tasks from ResultStage 14 (MapPartitionsRDD[89] at insertInto at DataSink.scala:204)
26/05/21 16:05:14 INFO spark.MapOutputTrackerMaster: Updating epoch to 14
26/05/21 16:05:15 INFO spark.MapOutputTrackerMaster: Asked to send map output locations for shuffle 14 to 200 executors

26/05/21 16:05:18 WARN spark.MapOutputTrackerMaster: Fetching outputs for stage 14 timed out (300s)
26/05/21 16:05:19 INFO spark.MapOutputTrackerMaster: Fetching outputs for stage 14.0, attempt 2
26/05/21 16:05:22 WARN spark.MapOutputTrackerMaster: Heartbeat timeout from executor-41, removing it
26/05/21 16:05:25 INFO spark.MapOutputTrackerMaster: Fetching outputs for stage 14.0, attempt 3

26/05/21 16:05:31 INFO scheduler.TaskSchedulerImpl: Adding task set 14.0 with 20000 tasks
26/05/21 16:05:45 WARN sql.execution.datasources.FileFormatWriter: Writing job aborted
26/05/21 16:05:46 INFO hdfs.DFSClient: Slow write to path=/warehouse/dwd/part-00001.parquet detected (avg block size 28KB, target 256MB)

26/05/21 16:05:48 INFO spark.MapOutputTrackerMaster: Fetching outputs for stage 14.0, attempt 4 — 1847 map statuses pending
26/05/21 16:05:52 WARN cluster.YarnSchedulerBackend$YarnDriverEndpoint: Requesting driver to remove executor 41 for reason Executor heartbeat timed out after 120000 ms

26/05/21 16:06:01 INFO sql.adaptive.AdaptiveSparkPlan: Coalescing 20000 shuffle partitions to 200 (advisoryPartitionSizeInBytes=256MB, actual median partition=31KB)`,
  stageMetrics: [
    {
      stageId: 12,
      taskCount: 20000,
      maxTaskTimeMs: 45000,
      avgTaskTimeMs: 8200,
      shuffleReadBytes: 1_048_576,
      shuffleWriteBytes: 32_768,
      spillToDiskBytes: 0,
    },
    {
      stageId: 14,
      taskCount: 20000,
      maxTaskTimeMs: 128000,
      avgTaskTimeMs: 35000,
      shuffleReadBytes: 65536,
      shuffleWriteBytes: 49_152,
      spillToDiskBytes: 0,
    },
    {
      stageId: 15,
      taskCount: 20000,
      maxTaskTimeMs: 210000,
      avgTaskTimeMs: 88000,
      shuffleReadBytes: 32768,
      shuffleWriteBytes: 0,
      spillToDiskBytes: 0,
    },
  ],
};

const MOCK_REGISTRY: Record<MockProfile, Omit<DiagnosisReport, 'appId'>> = {
  JOIN_SKEW: JOIN_SKEW_REPORT,
  OOM: OOM_REPORT,
  SMALL_FILES: SMALL_FILES_REPORT,
};

export function getMockSparkMetrics(appId: string): DiagnosisReport {
  const profile = resolveProfile(appId);
  const template = MOCK_REGISTRY[profile];
  return { appId, ...template };
}

export function listMockProfiles(): ScenarioId[] {
  return ['JOIN_SKEW', 'OOM', 'SMALL_FILES'];
}

export type SqlRiskLevel = 'CRITICAL' | 'WARNING' | 'INFO';

export interface SqlInspectionResult {
  isViolated: boolean;
  riskLevel: SqlRiskLevel;
  report: string;
  contextSuggestion?: string;
}

const RISK_PRIORITY: Record<SqlRiskLevel, number> = {
  CRITICAL: 3,
  WARNING: 2,
  INFO: 1,
};

const SELECT_STAR_PATTERN = /SELECT\s+\*/i;
const CORE_WIDE_TABLE_PATTERN = /dwd_trade_order_detail|dwd_user_click_log_di/i;
const DT_PARTITION_PATTERN = /dt\s*=\s*|dt\s+in\s+/i;
const CROSS_DOMAIN_JOIN_PATTERN =
  /dwd_trade_order_detail[\s\S]*dwd_user_click_log_di|dwd_user_click_log_di[\s\S]*dwd_trade_order_detail/i;

const SALT_SCATTER_JOIN_SKELETON = `-- 两阶段加盐打散 JOIN 重构骨架（交易大表 × 行为日志大表）
-- Phase 1: 双侧加盐扩列，打散热点 Key
WITH order_salted AS (
  SELECT
    o.*,
    CAST(pmod(hash(o.user_id), 128) AS INT) AS salt_key
  FROM dwd_trade_order_detail o
  WHERE o.dt = '\${biz_date}'
),
click_salted AS (
  SELECT
    c.*,
    CAST(pmod(hash(c.user_id), 128) AS INT) AS salt_key
  FROM dwd_user_click_log_di c
  WHERE c.dt = '\${biz_date}'
),
-- Phase 2: salt_key 对齐 JOIN，聚合去盐还原业务粒度
joined AS (
  SELECT
    o.order_id,
    o.user_id,
    o.pay_amount,
    c.event_type,
    c.page_id
  FROM order_salted o
  INNER JOIN click_salted c
    ON o.user_id = c.user_id
   AND o.salt_key = c.salt_key
)
SELECT
  user_id,
  COUNT(DISTINCT order_id) AS order_cnt,
  COUNT(1) AS click_cnt
FROM joined
GROUP BY user_id;`;

function maxRiskLevel(current: SqlRiskLevel, incoming: SqlRiskLevel): SqlRiskLevel {
  return RISK_PRIORITY[incoming] > RISK_PRIORITY[current] ? incoming : current;
}

function ruleSelectStar(sql: string): Pick<SqlInspectionResult, 'riskLevel' | 'report'> | null {
  if (!SELECT_STAR_PATTERN.test(sql)) return null;
  return {
    riskLevel: 'CRITICAL',
    report:
      '【高危拦截】检测到非规范的 SELECT * 全表扫描操作！该数仓核心宽表拥有 40+ 维度与指标，全表扫描将引发严重的 YARN 集群 IO 暴增与内存倾斜。请显式指定业务所需的特定列。',
  };
}

function ruleDtPartition(sql: string): Pick<SqlInspectionResult, 'riskLevel' | 'report'> | null {
  if (!CORE_WIDE_TABLE_PATTERN.test(sql)) return null;
  if (DT_PARTITION_PATTERN.test(sql)) return null;
  return {
    riskLevel: 'CRITICAL',
    report:
      "【高危拦截】对核心增量事实大表进行查询时，必须在 WHERE 条件中指定 dt 分区（格式如 dt = '20260521'）！严禁不带分区进行全历史表扫描！",
  };
}

function ruleCrossDomainJoin(
  sql: string
): Pick<SqlInspectionResult, 'riskLevel' | 'report' | 'contextSuggestion'> | null {
  if (!/JOIN/i.test(sql)) return null;
  if (!CROSS_DOMAIN_JOIN_PATTERN.test(sql)) return null;
  return {
    riskLevel: 'WARNING',
    report:
      '【架构预警】检测到跨域‘交易大表’与‘行为日志大表’的超级 JOIN 操作。此操作在生产环境中极易引发热点 Key 倾斜导致 Task OOM。系统已自动在后端注入‘两阶段加盐打散’重构上下文。',
    contextSuggestion: SALT_SCATTER_JOIN_SKELETON,
  };
}

export function inspectAndRewriteSQL(sql: string): SqlInspectionResult {
  const normalizedSql = sql.trim();
  if (!normalizedSql) {
    return {
      isViolated: false,
      riskLevel: 'INFO',
      report: '',
    };
  }

  let riskLevel: SqlRiskLevel = 'INFO';
  const reports: string[] = [];
  let contextSuggestion: string | undefined;

  const starHit = ruleSelectStar(normalizedSql);
  if (starHit) {
    riskLevel = maxRiskLevel(riskLevel, starHit.riskLevel);
    reports.push(starHit.report);
  }

  const partitionHit = ruleDtPartition(normalizedSql);
  if (partitionHit) {
    riskLevel = maxRiskLevel(riskLevel, partitionHit.riskLevel);
    reports.push(partitionHit.report);
  }

  const joinHit = ruleCrossDomainJoin(normalizedSql);
  if (joinHit) {
    riskLevel = maxRiskLevel(riskLevel, joinHit.riskLevel);
    reports.push(joinHit.report);
    contextSuggestion = joinHit.contextSuggestion;
  }

  const isViolated = riskLevel !== 'INFO';

  return {
    isViolated,
    riskLevel,
    report: reports.join('\n\n'),
    ...(contextSuggestion ? { contextSuggestion } : {}),
  };
}

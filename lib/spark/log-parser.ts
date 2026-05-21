export type ParsedScenario = 'JOIN_SKEW' | 'AGGREGATE_SKEW' | 'OOM' | 'SMALL_FILES';

export interface ParseResult {
  detectedScenario?: ParsedScenario;
  isSql: boolean;
}

const SQL_KEYWORD_RE =
  /\b(SELECT|INSERT|UPDATE|DELETE|FROM|JOIN|WHERE|GROUP\s+BY|WITH|CREATE|MERGE)\b/i;

const JOIN_WITH_ON_RE =
  /\bJOIN\b[\s\S]{0,2048}?\bON\b/i;

const COUNT_DISTINCT_RE = /\bCOUNT\s*\(\s*DISTINCT\b/i;

const OOM_YARN_RE = /killed\s+by\s+YARN|exceeding\s+memory\s+limits/i;
const OOM_HEAP_RE = /java\.lang\.OutOfMemoryError|SparkOutOfMemoryError/i;

const JOIN_SKEW_LOG_RE =
  /fetch\s+failure|FetchFailedException|stage\s+\d+.*failed|shuffle.*skew|Spilling\s+map\s+output/i;

const SMALL_FILES_LOG_RE =
  /MapOutputTracker.*Fetching\s+outputs|Submitting\s+\d{4,}\s+missing\s+tasks|avg\s+block\s+size\s+\d+KB|Coalescing\s+\d{4,}\s+shuffle\s+partitions/i;

function normalizeText(text: string): string {
  return text.replace(/\r\n/g, '\n').trim();
}

const GROUP_BY_RE = /\bGROUP\s+BY\b/i;

function detectSqlScenario(text: string): ParsedScenario | undefined {
  if (COUNT_DISTINCT_RE.test(text) || (GROUP_BY_RE.test(text) && !JOIN_WITH_ON_RE.test(text))) {
    return 'AGGREGATE_SKEW';
  }
  if (JOIN_WITH_ON_RE.test(text)) {
    return 'JOIN_SKEW';
  }
  return undefined;
}

function detectLogScenario(text: string): ParsedScenario | undefined {
  if (OOM_YARN_RE.test(text) || OOM_HEAP_RE.test(text)) {
    return 'OOM';
  }
  if (JOIN_SKEW_LOG_RE.test(text)) {
    return 'JOIN_SKEW';
  }
  if (SMALL_FILES_LOG_RE.test(text)) {
    return 'SMALL_FILES';
  }
  return undefined;
}

export function parseUserLogOrSql(text: string): ParseResult {
  const normalized = normalizeText(text);
  if (!normalized) {
    return { isSql: false };
  }

  const isSql = SQL_KEYWORD_RE.test(normalized);
  const sqlScenario = isSql ? detectSqlScenario(normalized) : undefined;
  const logScenario = detectLogScenario(normalized);

  const detectedScenario = logScenario ?? sqlScenario;

  return { detectedScenario, isSql };
}

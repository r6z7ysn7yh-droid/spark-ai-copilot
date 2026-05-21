import fs from 'fs';
import path from 'path';

export function getStaticSOP(): string {
  try {
    const sopPath = path.join(process.cwd(), 'public/knowledge/spark_tuning_sop.md');
    const content = fs.readFileSync(sopPath, 'utf-8');
    return content;
  } catch (error) {
    console.error('Failed to read Spark SOP:', error);
    return '';
  }
}

const FALLBACK_CORE_TABLES = ['dwd_trade_order_detail', 'dwd_user_click_log_di'] as const;

interface WarehouseTableMeta {
  alias?: string[];
  description?: string;
  columns?: string[];
  upstream?: string[];
  downstream?: string[];
}

type WarehouseDictionary = Record<string, WarehouseTableMeta>;

function isWarehouseTableEntry(key: string, value: unknown): value is WarehouseTableMeta {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (key.startsWith('====')) return false;
  const meta = value as WarehouseTableMeta;
  return Boolean(meta.alias?.length || meta.description);
}

function loadWarehouseDictionary(): WarehouseDictionary | null {
  try {
    const dictPath = path.join(process.cwd(), 'public/knowledge/data_warehouse_dict.json');
    const raw = fs.readFileSync(dictPath, 'utf-8');
    return JSON.parse(raw) as WarehouseDictionary;
  } catch (error) {
    console.error('Failed to read warehouse dictionary:', error);
    return null;
  }
}

export interface WarehouseGraphRefineMeta {
  prunedBytes: number;
  fullBytes: number;
  tableCount: number;
  activeTables: string[];
  savedPercent: number;
  usedFallback: boolean;
}

function listWarehouseTableNames(dict: WarehouseDictionary): string[] {
  return Object.keys(dict).filter((key) => isWarehouseTableEntry(key, dict[key]));
}

function pruneDictionaryByQuery(
  dict: WarehouseDictionary,
  userQuery: string
): { prunedDict: WarehouseDictionary; activeTables: Set<string>; usedFallback: boolean } {
  const queryLower = userQuery.toLowerCase();
  const activeTables = new Set<string>();

  for (const [tableName, meta] of Object.entries(dict)) {
    if (!isWarehouseTableEntry(tableName, meta)) continue;

    const tableHit = queryLower.includes(tableName.toLowerCase());
    const aliasHit = (meta.alias ?? []).some((alias) =>
      queryLower.includes(alias.toLowerCase())
    );

    if (tableHit || aliasHit) {
      activeTables.add(tableName);
    }
  }

  const round1Activated = [...activeTables];
  for (const tableName of round1Activated) {
    const meta = dict[tableName];
    if (!meta) continue;
    for (const upstream of meta.upstream ?? []) {
      activeTables.add(upstream);
    }
    for (const downstream of meta.downstream ?? []) {
      activeTables.add(downstream);
    }
  }

  let usedFallback = false;
  if (activeTables.size === 0) {
    usedFallback = true;
    for (const coreTable of FALLBACK_CORE_TABLES) {
      activeTables.add(coreTable);
    }
  }

  const prunedDict: WarehouseDictionary = { ...dict };
  for (const tableName of Object.keys(prunedDict)) {
    if (!activeTables.has(tableName)) {
      delete prunedDict[tableName];
    }
  }

  return { prunedDict, activeTables, usedFallback };
}

export function getWarehouseDictionaryWithMeta(
  userQuery?: string
): { content: string; meta: WarehouseGraphRefineMeta | null } {
  const dict = loadWarehouseDictionary();
  if (!dict) return { content: '', meta: null };

  let fullBytes = 0;
  let fullContent = '';
  try {
    const dictPath = path.join(process.cwd(), 'public/knowledge/data_warehouse_dict.json');
    fullContent = fs.readFileSync(dictPath, 'utf-8');
    fullBytes = fullContent.length;
  } catch {
    fullContent = JSON.stringify(dict, null, 2);
    fullBytes = fullContent.length;
  }

  const allTables = listWarehouseTableNames(dict);

  if (!userQuery?.trim()) {
    return {
      content: fullContent,
      meta: {
        prunedBytes: fullBytes,
        fullBytes,
        tableCount: allTables.length,
        activeTables: allTables,
        savedPercent: 0,
        usedFallback: false,
      },
    };
  }

  const { prunedDict, activeTables, usedFallback } = pruneDictionaryByQuery(dict, userQuery);
  const content = JSON.stringify(prunedDict, null, 2);
  const prunedBytes = content.length;
  const activeTableList = listWarehouseTableNames(prunedDict).filter((name) =>
    activeTables.has(name)
  );
  const savedPercent =
    fullBytes > 0 ? Math.round(((fullBytes - prunedBytes) / fullBytes) * 100) : 0;

  return {
    content,
    meta: {
      prunedBytes,
      fullBytes,
      tableCount: activeTableList.length,
      activeTables: activeTableList,
      savedPercent: Math.max(0, savedPercent),
      usedFallback,
    },
  };
}

export function getWarehouseDictionary(userQuery?: string): string {
  return getWarehouseDictionaryWithMeta(userQuery).content;
}

export interface SparkMetrics {
  status: string;
  skewedStageId: number;
  hotTable: string;
  maxTaskBytes: string;
  avgTaskBytes: string;
  failureReason: string;
}

export function mockSparkMetricsTool(_appId: string): SparkMetrics {
  return {
    status: 'FAILED',
    skewedStageId: 3,
    hotTable: 'dwd_user_order_detail',
    maxTaskBytes: '1.8GB',
    avgTaskBytes: '22MB',
    failureReason: 'Container killed by YARN for exceeding memory limits'
  };
}

export { extractApplicationId } from './spark/app-id';

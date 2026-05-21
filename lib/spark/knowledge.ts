import fs from 'fs';
import path from 'path';
import type { ScenarioId } from './types';

const KNOWLEDGE_DIR = path.join(process.cwd(), 'public/knowledge');

export interface SparkCaseItem {
  id: string;
  title: string;
  scenario: ScenarioId | string;
  riskLevel: string;
  tags?: string[];
  symptoms: string[];
  rootCause: string;
  fixSummary: string;
  sqlBefore?: string;
  sqlAfter?: string;
  sparkConf?: Record<string, string>;
  sopRefs?: string[];
}

export interface SparkPresetItem {
  id: string;
  name: string;
  scenario: ScenarioId | 'GENERAL' | string;
  priority: number;
  description: string;
  whenToUse?: string[];
  params: Record<string, string>;
  warnings?: string[];
}

export interface SparkKnowledgeBundle {
  casesText: string;
  presetsText: string;
  antiPatternsText: string;
  caseCount: number;
  presetCount: number;
  antiPatternCount: number;
}

function readFileSafe(filename: string): string {
  try {
    return fs.readFileSync(path.join(KNOWLEDGE_DIR, filename), 'utf-8');
  } catch (error) {
    console.error(`Failed to read ${filename}:`, error);
    return '';
  }
}

function loadCases(): SparkCaseItem[] {
  const raw = readFileSafe('spark_case_library.json');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { cases?: SparkCaseItem[] };
    return parsed.cases ?? [];
  } catch {
    return [];
  }
}

function loadPresets(): SparkPresetItem[] {
  const raw = readFileSafe('spark_param_presets.json');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { presets?: SparkPresetItem[] };
    return parsed.presets ?? [];
  } catch {
    return [];
  }
}

function parseAntiPatternSections(md: string): Array<{ id: string; body: string; scenarios: string[] }> {
  if (!md.trim()) return [];
  const chunks = md.split(/^## \[ANTI_/m).slice(1);
  return chunks.map((chunk) => {
    const idMatch = chunk.match(/^([^\]]+)\]/);
    const id = idMatch ? `ANTI_${idMatch[1]}` : 'ANTI_UNKNOWN';
    const scenarioLine = chunk.match(/\*\*场景\*\*:\s*([^\n]+)/);
    const scenarios =
      scenarioLine?.[1]
        .split('|')
        .map((s) => s.trim().replace(/\s+/g, '_').toUpperCase())
        .filter(Boolean) ?? [];
    return { id, body: `## [${id}]\n${chunk.trim()}`, scenarios };
  });
}

function scenarioMatchesFilter(sectionScenarios: string[], scenario: ScenarioId): boolean {
  if (!sectionScenarios.length) return true;
  const normalized = scenario.toUpperCase();
  return sectionScenarios.some(
    (s) => s.includes(normalized) || normalized.includes(s.replace(/\s/g, '_'))
  );
}

function scoreCaseByInput(item: SparkCaseItem, userInput: string): number {
  const lower = userInput.toLowerCase();
  let score = 0;
  for (const tag of item.tags ?? []) {
    if (lower.includes(tag.toLowerCase())) score += 2;
  }
  for (const sym of item.symptoms) {
    const token = sym.slice(0, 12).toLowerCase();
    if (token.length > 4 && lower.includes(token)) score += 1;
  }
  if (item.sparkConf) {
    for (const key of Object.keys(item.sparkConf)) {
      if (lower.includes(key.split('.').pop() ?? '')) score += 1;
    }
  }
  return score;
}

function formatCaseCompact(item: SparkCaseItem, index: number): string {
  const conf =
    item.sparkConf && Object.keys(item.sparkConf).length
      ? `\n  conf: ${JSON.stringify(item.sparkConf)}`
      : '';
  return `[案例${index + 1}] ${item.id} | ${item.title}
  场景: ${item.scenario} | 风险: ${item.riskLevel}
  现象: ${item.symptoms.slice(0, 3).join('；')}
  根因: ${item.rootCause}
  改法: ${item.fixSummary}${conf}
  SOP: ${(item.sopRefs ?? []).join(', ')}`;
}

function formatPresetCompact(item: SparkPresetItem): string {
  const params = Object.entries(item.params)
    .map(([k, v]) => `  ${k} = ${v}`)
    .join('\n');
  const warns = (item.warnings ?? []).map((w) => `  ⚠ ${w}`).join('\n');
  return `[${item.id}] ${item.name} (priority ${item.priority})
${item.description}
${params}${warns ? `\n${warns}` : ''}`;
}

export function getSparkKnowledgeForScenario(
  scenario: ScenarioId,
  userInput = '',
  options?: { maxCases?: number; maxPresets?: number; maxAnti?: number }
): SparkKnowledgeBundle {
  const maxCases = options?.maxCases ?? 2;
  const maxPresets = options?.maxPresets ?? 2;
  const maxAnti = options?.maxAnti ?? 3;

  const allCases = loadCases().filter((c) => c.scenario === scenario);
  const rankedCases = [...allCases].sort(
    (a, b) => scoreCaseByInput(b, userInput) - scoreCaseByInput(a, userInput)
  );
  const pickedCases = rankedCases.slice(0, maxCases);
  const casesText = pickedCases.length
    ? pickedCases.map(formatCaseCompact).join('\n\n')
    : '（无匹配案例，请参考 SOP 通用场景）';

  const allPresets = loadPresets().filter(
    (p) => p.scenario === scenario || p.scenario === 'GENERAL'
  );
  const pickedPresets = [...allPresets]
    .sort((a, b) => a.priority - b.priority)
    .slice(0, maxPresets);
  const presetsText = pickedPresets.length
    ? pickedPresets.map(formatPresetCompact).join('\n\n')
    : '（无匹配参数预设）';

  const antiMd = readFileSafe('spark_anti_patterns.md');
  const antiSections = parseAntiPatternSections(antiMd);
  const matchedAnti = antiSections.filter((s) => scenarioMatchesFilter(s.scenarios, scenario));
  const inputLower = userInput.toLowerCase();
  const antiByInput = antiSections.filter((s) => {
    const bodyLower = s.body.toLowerCase();
    if (inputLower.includes('select *') && bodyLower.includes('select *')) return true;
    if (inputLower.includes('cross join') && bodyLower.includes('cross join')) return true;
    if (inputLower.includes('count(distinct') && bodyLower.includes('count(distinct')) return true;
    if (
      /killed\s+by\s+yarn|outofmemoryerror/i.test(userInput) &&
      s.scenarios.some((sc) => sc.includes('OOM'))
    ) {
      return true;
    }
    return false;
  });

  const antiMerged = [...new Map([...matchedAnti, ...antiByInput].map((a) => [a.id, a])).values()].slice(
    0,
    maxAnti
  );
  const antiPatternsText = antiMerged.length
    ? antiMerged.map((a) => a.body).join('\n\n')
    : '（未命中反模式条目）';

  return {
    casesText,
    presetsText,
    antiPatternsText,
    caseCount: pickedCases.length,
    presetCount: pickedPresets.length,
    antiPatternCount: antiMerged.length,
  };
}

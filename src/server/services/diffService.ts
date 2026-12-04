import crypto from 'node:crypto';
import {diffLines} from 'diff';

export interface DiffLine {
  type: 'added' | 'removed' | 'unchanged';
  oldLineNumber: number | null;
  newLineNumber: number | null;
  content: string;
}

export interface SideBySideRow {
  leftLineNumber: number | null;
  leftText: string;
  leftType: 'removed' | 'unchanged' | 'empty';
  rightLineNumber: number | null;
  rightText: string;
  rightType: 'added' | 'unchanged' | 'empty';
}

export interface ConfigDiffResult {
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
  hasChanges: boolean;
  lines: DiffLine[];
  sideBySide: SideBySideRow[];
}

export const BUILTIN_NOISE_PATTERNS: RegExp[] = [
  /^\s*!?\s*building configuration\.\.\./i,
  /^\s*!?\s*current configuration\s*:\s*\d+\s*bytes/i,
  /^\s*!?\s*(last configuration change|nvram config last updated)\s+at\s+/i,
  /^\s*##\s*last commit:/i,
  /^\s*!?\s*netvault automated running config snapshot/i,
  /(?:\buptime\s+is\b|\bsystem\s+uptime\b\s*:?|\bup\s*time\s*:)/i,
  /^\s*!?\s*(?:generated|captured|timestamp)\s*[:=]\s*\d{4}-\d{2}-\d{2}/i,
  /^\s*!?\s*time:\s*\d{2}:\d{2}:\d{2}/i,
];

export function validateIgnoreRegexes(patterns: string[]): {valid: boolean; invalidPattern?: string} {
  for (const raw of patterns) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      new RegExp(trimmed, 'i');
    } catch {
      return {valid: false, invalidPattern: raw};
    }
  }
  return {valid: true};
}

export function normalizeConfigForDrift(
  configText: string,
  customPatterns: string[] = [],
): {normalizedText: string; ignoredCount: number} {
  const compiledCustom: RegExp[] = [];
  for (const raw of customPatterns) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      compiledCustom.push(new RegExp(trimmed, 'i'));
    } catch {
      // Invalid regexes are rejected at configuration time; safely skip here
    }
  }

  const allMatchers = [...BUILTIN_NOISE_PATTERNS, ...compiledCustom];
  const rawLines = configText.replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  let ignoredCount = 0;

  for (const line of rawLines) {
    const isNoise = allMatchers.some((re) => re.test(line));
    if (isNoise) {
      ignoredCount += 1;
    } else {
      kept.push(line);
    }
  }

  return {
    normalizedText: kept.join('\n'),
    ignoredCount,
  };
}

export function computeConfigHash(configText: string): string {
  return crypto.createHash('sha256').update(configText, 'utf8').digest('hex');
}

export function buildSideBySideRows(lines: DiffLine[]): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const cur = lines[idx];
    if (cur.type === 'unchanged') {
      rows.push({
        leftLineNumber: cur.oldLineNumber,
        leftText: cur.content,
        leftType: 'unchanged',
        rightLineNumber: cur.newLineNumber,
        rightText: cur.content,
        rightType: 'unchanged',
      });
      idx += 1;
      continue;
    }

    const removedBatch: DiffLine[] = [];
    const addedBatch: DiffLine[] = [];

    while (idx < lines.length && lines[idx].type === 'removed') {
      removedBatch.push(lines[idx]);
      idx += 1;
    }
    while (idx < lines.length && lines[idx].type === 'added') {
      addedBatch.push(lines[idx]);
      idx += 1;
    }

    const maxLen = Math.max(removedBatch.length, addedBatch.length);
    for (let j = 0; j < maxLen; j++) {
      const rem = removedBatch[j];
      const add = addedBatch[j];
      rows.push({
        leftLineNumber: rem ? rem.oldLineNumber : null,
        leftText: rem ? rem.content : '',
        leftType: rem ? 'removed' : 'empty',
        rightLineNumber: add ? add.newLineNumber : null,
        rightText: add ? add.content : '',
        rightType: add ? 'added' : 'empty',
      });
    }
  }

  return rows;
}

export function diffConfigs(oldConfig: string, newConfig: string): ConfigDiffResult {
  const parts = diffLines(oldConfig, newConfig);
  const lines: DiffLine[] = [];
  let oldLine = 1;
  let newLine = 1;
  let addedCount = 0;
  let removedCount = 0;
  let unchangedCount = 0;

  for (const part of parts) {
    const rawLines = part.value.split('\n');
    if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
      rawLines.pop();
    }

    for (const content of rawLines) {
      if (part.added) {
        lines.push({
          type: 'added',
          oldLineNumber: null,
          newLineNumber: newLine++,
          content,
        });
        addedCount += 1;
      } else if (part.removed) {
        lines.push({
          type: 'removed',
          oldLineNumber: oldLine++,
          newLineNumber: null,
          content,
        });
        removedCount += 1;
      } else {
        lines.push({
          type: 'unchanged',
          oldLineNumber: oldLine++,
          newLineNumber: newLine++,
          content,
        });
        unchangedCount += 1;
      }
    }
  }

  return {
    addedCount,
    removedCount,
    unchangedCount,
    hasChanges: addedCount > 0 || removedCount > 0,
    lines,
    sideBySide: buildSideBySideRows(lines),
  };
}

export interface DriftEvaluationResult {
  status: 'IN SYNC' | 'DRIFTED';
  ignoredLinesCount: number;
  diff: ConfigDiffResult;
}

export function evaluateConfigDrift(
  goldenConfigText: string,
  runningConfigText: string,
  customIgnorePatterns: string[] = [],
): DriftEvaluationResult {
  const normGolden = normalizeConfigForDrift(goldenConfigText, customIgnorePatterns);
  const normRunning = normalizeConfigForDrift(runningConfigText, customIgnorePatterns);
  const diff = diffConfigs(normGolden.normalizedText, normRunning.normalizedText);

  return {
    status: diff.hasChanges ? 'DRIFTED' : 'IN SYNC',
    ignoredLinesCount: normGolden.ignoredCount + normRunning.ignoredCount,
    diff,
  };
}

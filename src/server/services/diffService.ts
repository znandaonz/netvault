import crypto from 'node:crypto';
import {diffLines} from 'diff';

export interface DiffLine {
  type: 'added' | 'removed' | 'unchanged';
  oldLineNumber: number | null;
  newLineNumber: number | null;
  content: string;
}

export interface ConfigDiffResult {
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
  hasChanges: boolean;
  lines: DiffLine[];
}

export function computeConfigHash(configText: string): string {
  return crypto.createHash('sha256').update(configText, 'utf8').digest('hex');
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
  };
}

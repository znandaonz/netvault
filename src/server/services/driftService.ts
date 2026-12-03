import type Database from 'better-sqlite3';
import type {DriftStatus} from '../db/database.ts';
import {evaluateConfigDrift, type DriftEvaluationResult} from './diffService.ts';

export function getGlobalIgnoreRegexes(db: Database.Database): string[] {
  const row = db
    .prepare("SELECT value FROM system_settings WHERE key = 'drift_ignore_regexes'")
    .get() as {value: string} | undefined;
  if (!row) return [];
  try {
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export interface RecordedDriftOutcome {
  status: DriftStatus;
  alertCreated: boolean;
  evaluation: DriftEvaluationResult | null;
}

export function evaluateAndRecordDrift(
  db: Database.Database,
  deviceId: number,
  backupId: number | null,
  runningConfig: string,
  checkedAtIso: string = new Date().toISOString(),
): RecordedDriftOutcome {
  const deviceRow = db
    .prepare('SELECT id, hostname, golden_config_id, drift_status FROM devices WHERE id = ?')
    .get(deviceId) as
    | {id: number; hostname: string; golden_config_id: number | null; drift_status: DriftStatus}
    | undefined;

  if (!deviceRow) {
    throw new Error(`Device ${deviceId} not found`);
  }

  if (!deviceRow.golden_config_id) {
    db.prepare("UPDATE devices SET drift_status = 'NO GOLDEN SET' WHERE id = ?").run(deviceId);
    return {status: 'NO GOLDEN SET', alertCreated: false, evaluation: null};
  }

  const golden = db
    .prepare('SELECT id, name, config_text, ignore_patterns_json FROM golden_configs WHERE id = ?')
    .get(deviceRow.golden_config_id) as
    | {id: number; name: string; config_text: string; ignore_patterns_json: string}
    | undefined;

  if (!golden) {
    db.prepare("UPDATE devices SET golden_config_id = NULL, drift_status = 'NO GOLDEN SET' WHERE id = ?").run(
      deviceId,
    );
    return {status: 'NO GOLDEN SET', alertCreated: false, evaluation: null};
  }

  let goldenPatterns: string[] = [];
  try {
    const parsed = JSON.parse(golden.ignore_patterns_json);
    if (Array.isArray(parsed)) {
      goldenPatterns = parsed.filter((x): x is string => typeof x === 'string');
    }
  } catch {
    goldenPatterns = [];
  }

  const mergedPatterns = [...getGlobalIgnoreRegexes(db), ...goldenPatterns];
  const evaluation = evaluateConfigDrift(golden.config_text, runningConfig, mergedPatterns);

  db.prepare(
    `INSERT INTO drift_results (
      device_id, golden_config_id, backup_id, status,
      added_count, removed_count, ignored_lines_count, diff_json, checked_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    deviceId,
    golden.id,
    backupId,
    evaluation.status,
    evaluation.diff.addedCount,
    evaluation.diff.removedCount,
    evaluation.ignoredLinesCount,
    JSON.stringify(evaluation.diff.sideBySide),
    checkedAtIso,
  );

  db.prepare('UPDATE devices SET drift_status = ? WHERE id = ?').run(evaluation.status, deviceId);

  let alertCreated = false;
  if (deviceRow.drift_status !== 'DRIFTED' && evaluation.status === 'DRIFTED') {
    const existingOpen = db
      .prepare(
        "SELECT id FROM alerts WHERE device_id = ? AND metric_type = 'config_drift' AND status = 'open' LIMIT 1",
      )
      .get(deviceId) as {id: number} | undefined;

    const msg = `Running config drifted from golden baseline '${golden.name}' (+${evaluation.diff.addedCount} / -${evaluation.diff.removedCount} lines)`;

    if (!existingOpen) {
      db.prepare(
        `INSERT INTO alerts (device_id, metric_type, severity, message, metric_value, threshold_value, status, created_at)
         VALUES (?, 'config_drift', 'warning', ?, ?, 0, 'open', ?)`,
      ).run(
        deviceId,
        msg,
        evaluation.diff.addedCount + evaluation.diff.removedCount,
        checkedAtIso,
      );
      alertCreated = true;
    } else {
      db.prepare('UPDATE alerts SET message = ?, metric_value = ? WHERE id = ?').run(
        msg,
        evaluation.diff.addedCount + evaluation.diff.removedCount,
        existingOpen.id,
      );
    }
  } else if (evaluation.status === 'IN SYNC') {
    db.prepare(
      "UPDATE alerts SET status = 'acknowledged', acknowledged_by = 'drift-engine', acknowledged_at = ? WHERE device_id = ? AND metric_type = 'config_drift' AND status = 'open'",
    ).run(checkedAtIso, deviceId);
  }

  return {
    status: evaluation.status,
    alertCreated,
    evaluation,
  };
}

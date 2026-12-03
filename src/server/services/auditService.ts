import type Database from 'better-sqlite3';
import type {UserRole} from '../db/database.ts';

export interface AuditEntryInput {
  actorId: number | null;
  actorUsername: string;
  actorRole: UserRole | 'system';
  action: string;
  entityType: string;
  entityId: number | null;
  isEmergency?: boolean;
  details?: Record<string, unknown>;
}

export function recordAuditLog(db: Database.Database, entry: AuditEntryInput): void {
  db.prepare(
    `INSERT INTO audit_log (
      actor_id, actor_username, actor_role, action, entity_type, entity_id, is_emergency, details_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    entry.actorId,
    entry.actorUsername,
    entry.actorRole,
    entry.action,
    entry.entityType,
    entry.entityId,
    entry.isEmergency ? 1 : 0,
    JSON.stringify(entry.details ?? {}),
  );
}

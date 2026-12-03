from dataclasses import asdict
from datetime import datetime, timezone
import logging
from typing import Callable
from sqlalchemy import desc
from sqlalchemy.orm import Session
from app.collectors.network_collector import CollectedSnapshot, collect_device_telemetry
from app.config import settings
from app.models.entities import Alert, ConfigBackup, Device, TelemetrySample
from app.services.crypto_vault import decrypt_secret
from app.services.diff_service import compute_sha256

logger = logging.getLogger(__name__)


def _upsert_open_alert(
    db: Session,
    device_id: int,
    metric_type: str,
    severity: str,
    message: str,
    metric_value: float | None,
    threshold_value: float | None,
) -> bool:
    existing = (
        db.query(Alert)
        .filter(Alert.device_id == device_id, Alert.metric_type == metric_type, Alert.status == "open")
        .first()
    )
    if existing:
        existing.severity = severity
        existing.message = message
        existing.metric_value = metric_value
        existing.threshold_value = threshold_value
        return False

    db.add(
        Alert(
            device_id=device_id,
            metric_type=metric_type,
            severity=severity,
            message=message,
            metric_value=metric_value,
            threshold_value=threshold_value,
            status="open",
        )
    )
    return True


def poll_device(
    db: Session,
    device_id: int,
    trigger_type: str = "scheduled",
    capture_backup: bool = False,
    collector_fn: Callable[..., CollectedSnapshot] = collect_device_telemetry,
) -> dict:
    device = db.query(Device).filter(Device.id == device_id).first()
    if not device:
        raise ValueError(f"Device {device_id} not found")

    try:
        username = decrypt_secret(device.username_enc)
        password = decrypt_secret(device.password_enc)
        enable_secret = decrypt_secret(device.enable_secret_enc)
        snapshot = collector_fn(
            hostname=device.hostname,
            ip_address=str(device.ip_address),
            vendor=device.vendor,
            ssh_port=device.ssh_port,
            username=username,
            password=password,
            enable_secret=enable_secret,
        )
    except Exception as exc:
        logger.exception("Failed during credential decrypt or collection for %s", device.hostname)
        snapshot = CollectedSnapshot(
            reachability="error",
            poll_duration_ms=0,
            error_message=str(exc),
        )

    now = datetime.now(timezone.utc)
    db.add(
        TelemetrySample(
            device_id=device.id,
            cpu_pct=snapshot.cpu_pct,
            memory_pct=snapshot.memory_pct,
            uptime_seconds=snapshot.uptime_seconds,
            interfaces_json=[asdict(i) for i in snapshot.interfaces],
            poll_duration_ms=snapshot.poll_duration_ms,
            reachability=snapshot.reachability,
            error_message=snapshot.error_message,
            polled_at=now,
        )
    )

    alerts_created = 0
    status = "online"

    if snapshot.reachability != "ok":
        status = "unreachable"
        if _upsert_open_alert(
            db,
            device.id,
            "poll_timeout",
            "critical",
            snapshot.error_message or f"Device {device.hostname} unreachable",
            None,
            None,
        ):
            alerts_created += 1
    else:
        if snapshot.cpu_pct > settings.cpu_alert_threshold:
            status = "critical"
            if _upsert_open_alert(
                db,
                device.id,
                "cpu",
                "critical",
                f"CPU utilization {snapshot.cpu_pct}% exceeds {settings.cpu_alert_threshold}%",
                snapshot.cpu_pct,
                settings.cpu_alert_threshold,
            ):
                alerts_created += 1

        if snapshot.memory_pct > settings.memory_alert_threshold:
            status = "critical"
            if _upsert_open_alert(
                db,
                device.id,
                "memory",
                "critical",
                f"Memory utilization {snapshot.memory_pct}% exceeds {settings.memory_alert_threshold}%",
                snapshot.memory_pct,
                settings.memory_alert_threshold,
            ):
                alerts_created += 1

        down_ifaces = [
            i.name for i in snapshot.interfaces if i.admin_status == "up" and i.oper_status == "down"
        ]
        if down_ifaces:
            if status == "online":
                status = "warning"
            if _upsert_open_alert(
                db,
                device.id,
                "interface_down",
                "warning",
                f"Interfaces down: {', '.join(down_ifaces)}",
                float(len(down_ifaces)),
                0.0,
            ):
                alerts_created += 1

    backup_created = False
    if snapshot.reachability == "ok" and snapshot.running_config:
        digest = compute_sha256(snapshot.running_config)
        latest = (
            db.query(ConfigBackup)
            .filter(ConfigBackup.device_id == device.id)
            .order_by(desc(ConfigBackup.version_number))
            .first()
        )
        changed = latest is None or latest.sha256_hash != digest
        if changed or capture_backup:
            next_version = (latest.version_number + 1) if latest else 1
            db.add(
                ConfigBackup(
                    device_id=device.id,
                    version_number=next_version,
                    config_text=snapshot.running_config,
                    sha256_hash=digest,
                    byte_size=len(snapshot.running_config.encode("utf-8")),
                    trigger_type=trigger_type,
                    changed_from_prev=changed,
                    captured_at=now,
                )
            )
            backup_created = True

    device.status = status
    device.last_polled_at = now
    db.commit()

    return {
        "device_id": device.id,
        "hostname": device.hostname,
        "status": status,
        "reachability": snapshot.reachability,
        "backup_created": backup_created,
        "alerts_created": alerts_created,
    }

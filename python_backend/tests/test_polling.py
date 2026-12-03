import os
from cryptography.fernet import Fernet
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

os.environ.setdefault("CREDENTIAL_ENCRYPTION_KEY", Fernet.generate_key().decode())
os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret-key-at-least-32-chars")

from app.collectors.network_collector import CollectedSnapshot, InterfaceMetric
from app.database import Base
from app.models.entities import Alert, ConfigBackup, Device
from app.services.crypto_vault import encrypt_secret
from app.services.diff_service import generate_unified_diff
from app.services.polling_service import poll_device


@pytest.fixture
def db_session():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine)
    session = Session()
    yield session
    session.close()


def _create_test_device(db_session) -> Device:
    device = Device(
        hostname="core-sw-test.nyc",
        ip_address="10.10.0.99",
        vendor="cisco_ios",
        site="NYC-DC1",
        model="Catalyst 9300",
        username_enc=encrypt_secret("noc-user"),
        password_enc=encrypt_secret("noc-pass"),
    )
    db_session.add(device)
    db_session.commit()
    db_session.refresh(device)
    return device


def test_poll_triggers_cpu_and_memory_threshold_alerts(db_session):
    device = _create_test_device(db_session)

    def high_load_collector(**_kwargs):
        return CollectedSnapshot(
            reachability="ok",
            cpu_pct=94.5,
            memory_pct=91.2,
            uptime_seconds=84000,
            interfaces=[InterfaceMetric(name="Gi1/0/1", oper_status="up", admin_status="up")],
            running_config="hostname core-sw-test.nyc\nend",
            poll_duration_ms=110,
        )

    result = poll_device(db_session, device.id, collector_fn=high_load_collector)
    assert result["status"] == "critical"
    assert result["alerts_created"] == 2
    alerts = db_session.query(Alert).filter(Alert.device_id == device.id).all()
    assert {a.metric_type for a in alerts} == {"cpu", "memory"}


def test_poll_handles_device_timeout_without_crashing(db_session):
    device = _create_test_device(db_session)

    def timeout_collector(**_kwargs):
        return CollectedSnapshot(
            reachability="timeout",
            poll_duration_ms=10000,
            error_message="SSH timeout after 10s",
        )

    result = poll_device(db_session, device.id, collector_fn=timeout_collector)
    assert result["status"] == "unreachable"
    assert result["alerts_created"] == 1
    alert = db_session.query(Alert).filter(Alert.device_id == device.id).first()
    assert alert.metric_type == "poll_timeout"


def test_config_backup_versions_only_on_change_and_diffs(db_session):
    device = _create_test_device(db_session)

    cfg_v1 = "hostname core-sw-test.nyc\nntp server 10.10.0.5\nend"
    cfg_v2 = "hostname core-sw-test.nyc\nntp server 10.10.0.5\nntp server 10.10.0.6\nend"

    poll_device(
        db_session,
        device.id,
        collector_fn=lambda **_k: CollectedSnapshot(
            reachability="ok", cpu_pct=20.0, memory_pct=40.0, running_config=cfg_v1
        ),
    )
    poll_device(
        db_session,
        device.id,
        collector_fn=lambda **_k: CollectedSnapshot(
            reachability="ok", cpu_pct=21.0, memory_pct=41.0, running_config=cfg_v1
        ),
    )
    poll_device(
        db_session,
        device.id,
        collector_fn=lambda **_k: CollectedSnapshot(
            reachability="ok", cpu_pct=22.0, memory_pct=41.0, running_config=cfg_v2
        ),
    )

    backups = db_session.query(ConfigBackup).filter(ConfigBackup.device_id == device.id).all()
    assert len(backups) == 2
    diff = generate_unified_diff(backups[0].config_text, backups[1].config_text, "v1", "v2")
    assert diff["has_changes"] is True
    assert diff["added_count"] == 1

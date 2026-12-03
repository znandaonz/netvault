from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import desc
from sqlalchemy.orm import Session
from app.database import get_db
from app.models.entities import ConfigBackup, Device, TelemetrySample
from app.models.schemas import ConfigBackupSummary, DeviceCreate, DeviceOut, TelemetryOut
from app.services.auth_service import get_current_user, require_admin
from app.services.crypto_vault import encrypt_secret
from app.services.diff_service import generate_unified_diff
from app.services.polling_service import poll_device

router = APIRouter(prefix="/api/devices", tags=["devices"])


@router.get("", response_model=list[DeviceOut])
def list_devices(
    db: Session = Depends(get_db),
    _user: dict = Depends(get_current_user),
):
    devices = db.query(Device).order_by(Device.hostname.asc()).all()
    for d in devices:
        d.ip_address = str(d.ip_address)
    return devices


@router.post("", response_model=DeviceOut, status_code=status.HTTP_201_CREATED)
def create_device(
    payload: DeviceCreate,
    db: Session = Depends(get_db),
    _admin: dict = Depends(require_admin),
):
    if db.query(Device).filter(Device.hostname == payload.hostname).first():
        raise HTTPException(status_code=409, detail="Device hostname already registered")

    device = Device(
        hostname=payload.hostname,
        ip_address=str(payload.ip_address),
        vendor=payload.vendor,
        site=payload.site,
        model=payload.model,
        ssh_port=payload.ssh_port,
        snmp_port=payload.snmp_port,
        username_enc=encrypt_secret(payload.username),
        password_enc=encrypt_secret(payload.password),
        enable_secret_enc=encrypt_secret(payload.enable_secret),
        snmp_community_enc=encrypt_secret(payload.snmp_community),
        polling_enabled=payload.polling_enabled,
    )
    db.add(device)
    db.commit()
    db.refresh(device)
    device.ip_address = str(device.ip_address)
    return device


@router.get("/{device_id}", response_model=DeviceOut)
def get_device(
    device_id: int,
    db: Session = Depends(get_db),
    _user: dict = Depends(get_current_user),
):
    device = db.query(Device).filter(Device.id == device_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    device.ip_address = str(device.ip_address)
    return device


@router.get("/{device_id}/history", response_model=list[TelemetryOut])
def get_device_history(
    device_id: int,
    limit: int = Query(default=30, ge=1, le=200),
    db: Session = Depends(get_db),
    _user: dict = Depends(get_current_user),
):
    return (
        db.query(TelemetrySample)
        .filter(TelemetrySample.device_id == device_id)
        .order_by(desc(TelemetrySample.polled_at))
        .limit(limit)
        .all()
    )


@router.get("/{device_id}/backups", response_model=list[ConfigBackupSummary])
def list_backups(
    device_id: int,
    db: Session = Depends(get_db),
    _user: dict = Depends(get_current_user),
):
    return (
        db.query(ConfigBackup)
        .filter(ConfigBackup.device_id == device_id)
        .order_by(desc(ConfigBackup.version_number))
        .all()
    )


@router.get("/{device_id}/backups/diff")
def diff_backups(
    device_id: int,
    from_id: int = Query(..., alias="from"),
    to_id: int = Query(..., alias="to"),
    db: Session = Depends(get_db),
    _user: dict = Depends(get_current_user),
):
    b_from = (
        db.query(ConfigBackup)
        .filter(ConfigBackup.device_id == device_id, ConfigBackup.id == from_id)
        .first()
    )
    b_to = (
        db.query(ConfigBackup)
        .filter(ConfigBackup.device_id == device_id, ConfigBackup.id == to_id)
        .first()
    )
    if not b_from or not b_to:
        raise HTTPException(status_code=404, detail="Backup version not found")

    return generate_unified_diff(
        b_from.config_text,
        b_to.config_text,
        f"v{b_from.version_number}",
        f"v{b_to.version_number}",
    )


@router.post("/{device_id}/poll")
def trigger_poll(
    device_id: int,
    capture_backup: bool = False,
    db: Session = Depends(get_db),
    _admin: dict = Depends(require_admin),
):
    try:
        return poll_device(db, device_id=device_id, trigger_type="manual", capture_backup=capture_backup)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import desc
from sqlalchemy.orm import Session
from app.database import get_db
from app.models.entities import Alert
from app.models.schemas import AlertOut
from app.services.auth_service import get_current_user, require_admin

router = APIRouter(prefix="/api/alerts", tags=["alerts"])


@router.get("", response_model=list[AlertOut])
def list_alerts(
    status_filter: str = Query(default="all", alias="status"),
    db: Session = Depends(get_db),
    _user: dict = Depends(get_current_user),
):
    query = db.query(Alert)
    if status_filter in {"open", "acknowledged"}:
        query = query.filter(Alert.status == status_filter)
    return query.order_by(desc(Alert.created_at)).all()


@router.post("/{alert_id}/acknowledge", response_model=AlertOut)
def acknowledge_alert(
    alert_id: int,
    db: Session = Depends(get_db),
    admin: dict = Depends(require_admin),
):
    alert = db.query(Alert).filter(Alert.id == alert_id).first()
    if not alert:
        raise HTTPException(status_code=404, detail="Alert not found")
    alert.status = "acknowledged"
    alert.acknowledged_by = admin["username"]
    alert.acknowledged_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(alert)
    return alert

from celery import Celery
from app.config import settings
from app.database import SessionLocal
from app.models.entities import Device
from app.services.polling_service import poll_device

celery_app = Celery("netvault_noc", broker=settings.redis_url, backend=settings.redis_url)

celery_app.conf.update(
    timezone="UTC",
    enable_utc=True,
    task_acks_late=True,
    worker_prefetch_multiplier=1,
    beat_schedule={
        "poll-all-network-devices": {
            "task": "app.tasks.celery_app.poll_all_devices_task",
            "schedule": float(settings.poll_interval_seconds),
        }
    },
)


@celery_app.task(name="app.tasks.celery_app.poll_device_task")
def poll_device_task(device_id: int) -> dict:
    with SessionLocal() as db:
        return poll_device(db, device_id=device_id, trigger_type="scheduled")


@celery_app.task(name="app.tasks.celery_app.poll_all_devices_task")
def poll_all_devices_task() -> dict:
    with SessionLocal() as db:
        device_ids = [
            row.id for row in db.query(Device.id).filter(Device.polling_enabled.is_(True)).all()
        ]
    for dev_id in device_ids:
        poll_device_task.delay(dev_id)
    return {"dispatched": len(device_ids)}

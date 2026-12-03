from fastapi import FastAPI
from app.routes import alerts, auth, devices

app = FastAPI(
    title="NetVault NOC API",
    version="1.0.0",
    description="Device inventory, automated Netmiko/SNMP polling, threshold alerts, and config backups.",
)

app.include_router(auth.router)
app.include_router(devices.router)
app.include_router(alerts.router)


@app.get("/healthz")
def health_check():
    return {"status": "ok", "service": "netvault-noc"}

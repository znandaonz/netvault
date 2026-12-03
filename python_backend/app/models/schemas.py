from datetime import datetime
from ipaddress import IPv4Address, IPv6Address
from typing import Literal
from pydantic import BaseModel, Field

VendorType = Literal["cisco_ios", "cisco_nxos", "arista_eos", "juniper_junos"]
RoleType = Literal["admin", "read-only"]


class LoginRequest(BaseModel):
    identifier: str = Field(min_length=1, max_length=160)
    password: str = Field(min_length=1, max_length=128)


class UserCreate(BaseModel):
    username: str = Field(min_length=3, max_length=64, pattern=r"^[a-zA-Z0-9._-]+$")
    email: str = Field(min_length=5, max_length=160)
    password: str = Field(min_length=8, max_length=128)
    role: RoleType = "read-only"


class UserOut(BaseModel):
    id: int
    username: str
    email: str
    role: RoleType
    created_at: datetime

    model_config = {"from_attributes": True}


class DeviceCreate(BaseModel):
    hostname: str = Field(min_length=2, max_length=128, pattern=r"^[a-zA-Z0-9._-]+$")
    ip_address: IPv4Address | IPv6Address
    vendor: VendorType
    site: str = Field(default="NYC-DC1", max_length=64)
    model: str = Field(default="Managed Switch", max_length=80)
    ssh_port: int = Field(default=22, ge=1, le=65535)
    snmp_port: int = Field(default=161, ge=1, le=65535)
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=200)
    enable_secret: str = Field(default="", max_length=200)
    snmp_community: str = Field(default="", max_length=100)
    polling_enabled: bool = True


class DeviceOut(BaseModel):
    id: int
    hostname: str
    ip_address: str
    vendor: VendorType
    site: str
    model: str
    ssh_port: int
    snmp_port: int
    polling_enabled: bool
    status: str
    last_polled_at: datetime | None
    created_at: datetime

    model_config = {"from_attributes": True}


class TelemetryOut(BaseModel):
    id: int
    cpu_pct: float
    memory_pct: float
    uptime_seconds: int
    interfaces_json: list[dict]
    poll_duration_ms: int
    reachability: str
    error_message: str | None
    polled_at: datetime

    model_config = {"from_attributes": True}


class ConfigBackupSummary(BaseModel):
    id: int
    device_id: int
    version_number: int
    sha256_hash: str
    byte_size: int
    trigger_type: str
    changed_from_prev: bool
    captured_at: datetime

    model_config = {"from_attributes": True}


class AlertOut(BaseModel):
    id: int
    device_id: int
    metric_type: str
    severity: str
    message: str
    metric_value: float | None
    threshold_value: float | None
    status: str
    acknowledged_by: str | None
    created_at: datetime
    acknowledged_at: datetime | None

    model_config = {"from_attributes": True}

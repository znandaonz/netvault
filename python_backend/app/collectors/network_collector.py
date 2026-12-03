from dataclasses import dataclass, field
import logging
import re
import time
from netmiko import ConnectHandler, NetmikoAuthenticationException, NetmikoTimeoutException
from app.config import settings

logger = logging.getLogger(__name__)


@dataclass
class InterfaceMetric:
    name: str
    oper_status: str
    admin_status: str
    speed_mbps: int = 1000
    description: str = ""


@dataclass
class CollectedSnapshot:
    reachability: str  # ok | timeout | auth_error | error
    cpu_pct: float = 0.0
    memory_pct: float = 0.0
    uptime_seconds: int = 0
    interfaces: list[InterfaceMetric] = field(default_factory=list)
    running_config: str | None = None
    poll_duration_ms: int = 0
    error_message: str | None = None


VENDOR_COMMANDS = {
    "cisco_ios": {
        "config": "show running-config",
        "cpu": "show processes cpu | include CPU utilization",
        "memory": "show processes memory sorted | include Processor Pool",
        "interfaces": "show ip interface brief",
    },
    "cisco_nxos": {
        "config": "show running-config",
        "cpu": "show system resources | include CPU",
        "memory": "show system resources | include Memory",
        "interfaces": "show interface brief",
    },
    "arista_eos": {
        "config": "show running-config",
        "cpu": "show processes top once | head -n 5",
        "memory": "show version | include Free memory",
        "interfaces": "show ip interface brief",
    },
    "juniper_junos": {
        "config": "show configuration | display set",
        "cpu": "show chassis routing-engine",
        "memory": "show chassis routing-engine",
        "interfaces": "show interfaces terse",
    },
}


def parse_cpu_percentage(raw_output: str) -> float:
    match = re.search(r"five seconds:\s*(\d+(?:\.\d+)?)%", raw_output, re.IGNORECASE)
    if match:
        return float(match.group(1))
    fallback = re.search(r"(\d+(?:\.\d+)?)%\s*(?:user|busy|cpu)", raw_output, re.IGNORECASE)
    return float(fallback.group(1)) if fallback else 0.0


def parse_memory_percentage(raw_output: str) -> float:
    total_match = re.search(r"Total:\s*(\d+),\s*Used:\s*(\d+)", raw_output, re.IGNORECASE)
    if total_match:
        total = int(total_match.group(1))
        used = int(total_match.group(2))
        return round((used / total) * 100, 2) if total > 0 else 0.0
    pct_match = re.search(r"(\d+(?:\.\d+)?)%\s*(?:used|memory)", raw_output, re.IGNORECASE)
    return float(pct_match.group(1)) if pct_match else 0.0


def parse_interfaces(raw_output: str) -> list[InterfaceMetric]:
    metrics: list[InterfaceMetric] = []
    for line in raw_output.splitlines():
        parts = line.split()
        if len(parts) >= 6 and parts[0][0].isalpha() and parts[0] != "Interface":
            admin = "down" if "administratively" in line.lower() else "up"
            oper = "up" if parts[-2].lower() == "up" and parts[-1].lower() == "up" else "down"
            metrics.append(InterfaceMetric(name=parts[0], oper_status=oper, admin_status=admin))
    return metrics


def collect_device_telemetry(
    hostname: str,
    ip_address: str,
    vendor: str,
    ssh_port: int,
    username: str,
    password: str,
    enable_secret: str = "",
) -> CollectedSnapshot:
    start = time.monotonic()
    cmds = VENDOR_COMMANDS.get(vendor, VENDOR_COMMANDS["cisco_ios"])

    device_params = {
        "device_type": vendor,
        "host": str(ip_address),
        "port": ssh_port,
        "username": username,
        "password": password,
        "secret": enable_secret or password,
        "conn_timeout": settings.device_timeout_seconds,
        "banner_timeout": settings.device_timeout_seconds,
        "auth_timeout": settings.device_timeout_seconds,
    }

    try:
        with ConnectHandler(**device_params) as conn:
            if enable_secret:
                conn.enable()
            cpu_raw = conn.send_command(cmds["cpu"], read_timeout=settings.device_timeout_seconds)
            mem_raw = conn.send_command(cmds["memory"], read_timeout=settings.device_timeout_seconds)
            iface_raw = conn.send_command(cmds["interfaces"], read_timeout=settings.device_timeout_seconds)
            running_config = conn.send_command(cmds["config"], read_timeout=settings.device_timeout_seconds * 2)

        elapsed_ms = int((time.monotonic() - start) * 1000)
        return CollectedSnapshot(
            reachability="ok",
            cpu_pct=parse_cpu_percentage(cpu_raw),
            memory_pct=parse_memory_percentage(mem_raw),
            uptime_seconds=0,
            interfaces=parse_interfaces(iface_raw),
            running_config=running_config,
            poll_duration_ms=elapsed_ms,
        )
    except NetmikoTimeoutException as exc:
        elapsed_ms = int((time.monotonic() - start) * 1000)
        logger.warning("Timeout polling %s (%s): %s", hostname, ip_address, exc)
        return CollectedSnapshot(
            reachability="timeout",
            poll_duration_ms=elapsed_ms,
            error_message=f"SSH timeout after {settings.device_timeout_seconds}s",
        )
    except NetmikoAuthenticationException as exc:
        elapsed_ms = int((time.monotonic() - start) * 1000)
        logger.error("Auth failure polling %s (%s): %s", hostname, ip_address, exc)
        return CollectedSnapshot(
            reachability="auth_error",
            poll_duration_ms=elapsed_ms,
            error_message="SSH authentication failed",
        )
    except Exception as exc:
        elapsed_ms = int((time.monotonic() - start) * 1000)
        logger.exception("Unexpected collector failure for %s: %s", hostname, exc)
        return CollectedSnapshot(
            reachability="error",
            poll_duration_ms=elapsed_ms,
            error_message=str(exc),
        )

"""
Power BI Relational Synchronization Bridge (Python 3.12+ Modernized Architecture)
Hospital Occupancy Manager - High-Performance Ingestion & Dual Parity Engine

Features:
- Single-pass high-throughput DataFrame parsing and typed domain extraction.
- Strongly-typed Dataclass models with slots=True for minimal memory overhead.
- Pre-compiled regex normalizers for bilingual Arabic/English patient names & specialties.
- Dual-target synchronization:
    1. Supabase PostgreSQL Relational Schema via PostgREST RPC (sync_powerbi_admissions).
    2. Supabase RTDB Nodes Key-Value cache (state/* and history/*).
- Resilient network handling with exponential backoff, bounded retries, and connection pooling.
- Africa/Cairo timezone-aware calendar rollover and daily history snapshots.
"""

from __future__ import annotations

import os
import io
import re
import sys
import time
import uuid
import json
import hmac
import gzip
import base64
import html as html_lib
import hashlib
import signal
import logging
import threading
import datetime
import zoneinfo
import platform
import socket
from collections import OrderedDict
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any, Final, Optional
from urllib.parse import urlparse, parse_qs, urljoin

import urllib3
import requests
from requests.adapters import HTTPAdapter
from requests_ntlm import HttpNtlmAuth
from urllib3.util.retry import Retry
import pandas as pd
import schedule

# --- TIMEZONE CONFIGURATION ---
CAIRO_TZ: Final = zoneinfo.ZoneInfo("Africa/Cairo")


def get_cairo_now() -> datetime.datetime:
    """Returns the current datetime in Africa/Cairo timezone."""
    return datetime.datetime.now(CAIRO_TZ)


# --- LOGGING SETUP ---
logger = logging.getLogger("sync_bridge")
logger.setLevel(logging.INFO)

if not logger.handlers:
    _log_handler = logging.StreamHandler(sys.stdout)
    _log_formatter = logging.Formatter(
        "[%(asctime)s] [%(levelname)s] %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S"
    )
    _log_handler.setFormatter(_log_formatter)
    logger.addHandler(_log_handler)


def log(msg: str, level: str = "info") -> None:
    """Convenience logger maintaining existing signature."""
    if level == "error":
        logger.error(msg)
    elif level == "warning":
        logger.warning(msg)
    else:
        logger.info(msg)
    try:
        _record_standalone_log(level, msg)
    except Exception:
        pass


def failure_countdown(seconds: int, task_name: str) -> None:
    """Displays a clean countdown timer in interactive terminals, logs cleanly in non-interactive mode."""
    if sys.stdout.isatty():
        for i in range(seconds, 0, -1):
            ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            sys.stdout.write(f"\r[{ts}] [WARN] {task_name} failed. Retrying in {i}s... ")
            sys.stdout.flush()
            time.sleep(1)
        sys.stdout.write("\r" + " " * 90 + "\r")
        sys.stdout.flush()
    else:
        log(f"{task_name} failed. Waiting {seconds}s before retry...", level="warning")
        time.sleep(seconds)


# --- CONFIGURATION & CREDENTIALS ---
_env_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
if os.path.exists(_env_path):
    with open(_env_path, "r", encoding="utf-8") as _ef:
        for _line in _ef:
            _line = _line.strip()
            if _line and not _line.startswith("#") and "=" in _line:
                _k, _v = _line.split("=", 1)
                os.environ.setdefault(_k.strip(), _v.strip().strip("'\""))

SUPABASE_URL: Final[str] = os.getenv("SUPABASE_URL", "https://uuvomcxbgldgtmuqtymk.supabase.co").rstrip("/")
SUPABASE_KEY: Final[str] = os.getenv("SUPABASE_KEY") or os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")

FORTINET_URL: Final[str] = os.getenv("FORTINET_URL", "https://10.0.17.4:1003").rstrip("/")
FORTINET_USER: Final[str] = os.getenv("FORTINET_USER", "")
FORTINET_PASS: Final[str] = os.getenv("FORTINET_PASS", "")
# FortiGate captive portal commonly uses an internal self-signed cert on :1003; set FORTINET_SSL_VERIFY=1 if trusted CA is installed
FORTINET_SSL_VERIFY: Final[bool] = os.getenv("FORTINET_SSL_VERIFY", "0").lower() not in ("0", "false", "no")

POWERBI_EXPORT_URL: Final[str] = os.getenv(
    "POWERBI_EXPORT_URL",
    "http://10.12.0.11/powerbi/api/explore/reports/9a59efe5-2722-460f-a720-a720d8d1c298/export/xlsx"
)
POWERBI_OR_EXPORT_URL: Final[str] = os.getenv(
    "POWERBI_OR_EXPORT_URL",
    "http://10.12.0.11/powerbi/api/explore/reports/c1b018c2-bc1c-4209-9b7d-9d56e0949110/export/xlsx"
)
POWERBI_OPD_EXPORT_URL: Final[str] = os.getenv(
    "POWERBI_OPD_EXPORT_URL",
    "http://10.12.0.11/powerbi/api/explore/reports/2f80fbba-95b8-4c55-aff1-5be0147ca894/export/xlsx"
)
POWERBI_APPROVALS_EXPORT_URL: Final[str] = os.getenv(
    "POWERBI_APPROVALS_EXPORT_URL",
    "http://10.12.0.11/powerbi/api/explore/reports/91b0dd5b-59f8-414a-bd65-fcd084a65350/export/xlsx"
)
POWERBI_LIVE_OPD_EXPORT_URL: Final[str] = os.getenv(
    "POWERBI_LIVE_OPD_EXPORT_URL",
    "http://10.12.0.11/powerbi/api/explore/reports/4194e59e-364f-426d-b0e9-90014bdfadca/export/xlsx"
)
POWERBI_OPD_QUEUE_EXPORT_URL: Final[str] = os.getenv(
    "POWERBI_OPD_QUEUE_EXPORT_URL",
    "http://10.12.0.11/powerbi/api/explore/reports/8cb1a46c-8603-45ea-9246-ac029a1f6ab7/export/xlsx"
)
POWERBI_CATHLAB_EXPORT_URL: Final[str] = os.getenv(
    "POWERBI_CATHLAB_EXPORT_URL",
    "http://10.12.0.11/powerbi/api/explore/reports/07aaac17-fca9-449d-bd2f-515b1bc78e4a/export/xlsx"
)
POWERBI_ENDO_EXPORT_URL: Final[str] = os.getenv(
    "POWERBI_ENDO_EXPORT_URL",
    "http://10.12.0.11/powerbi/api/explore/reports/422ed23d-d03d-438f-86ba-ade901504e6e/export/xlsx"
)
POWERBI_EARLY_DISCHARGE_EXPORT_URL: Final[str] = os.getenv(
    "POWERBI_EARLY_DISCHARGE_EXPORT_URL",
    "http://10.12.0.11/powerbi/api/explore/reports/1eb6aa37-65b7-4141-927f-071bc994d6e2/export/xlsx"
)
POWERBI_EARLY_DISCHARGE_FALLBACK_MODEL_ID: Final[int] = 1604255185
EARLY_DISCHARGE_SYNC_ENABLED: Final[bool] = os.getenv("EARLY_DISCHARGE_SYNC_ENABLED", "1").lower() not in ("0", "false", "no")
EARLY_DISCHARGE_SYNC_HOUR: Final[int] = int(os.getenv("EARLY_DISCHARGE_SYNC_HOUR", "2"))
EARLY_DISCHARGE_SYNC_MINUTE: Final[int] = int(os.getenv("EARLY_DISCHARGE_SYNC_MINUTE", "0"))
EARLY_DISCHARGE_SYNC_WINDOW_END_MINUTE: Final[int] = int(os.getenv("EARLY_DISCHARGE_SYNC_WINDOW_END_MINUTE", "12"))
POWERBI_USER: Final[str] = os.getenv("POWERBI_USER", "")
POWERBI_PASS: Final[str] = os.getenv("POWERBI_PASS", "")
POWERBI_TIMEOUT: Final[int] = int(os.getenv("POWERBI_TIMEOUT", "90"))

# SSL Verification configuration (defaults to True; set SUPABASE_SSL_VERIFY=0 only if internal proxy intercepts SSL)
SUPABASE_SSL_VERIFY: Final[bool] = os.getenv("SUPABASE_SSL_VERIFY", "1").lower() not in ("0", "false", "no")

if not SUPABASE_SSL_VERIFY or not FORTINET_SSL_VERIFY:
    urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

SUPABASE_REST_URL: Final[str] = f"{SUPABASE_URL}/rest/v1/rtdb_nodes"
SUPABASE_RPC_URL: Final[str] = f"{SUPABASE_URL}/rest/v1/rpc/sync_powerbi_admissions"
SUPABASE_OR_RPC_URL: Final[str] = f"{SUPABASE_URL}/rest/v1/rpc/sync_or_cases"
SUPABASE_OR_FOR_DATE_RPC_URL: Final[str] = f"{SUPABASE_URL}/rest/v1/rpc/sync_or_cases_for_date"

OR_FUTURE_WEEKS: Final[int] = max(0, int(os.getenv("OR_FUTURE_WEEKS", "2")))
OR_FUTURE_SYNC_ENABLED: Final[bool] = os.getenv("OR_FUTURE_SYNC_ENABLED", "1").lower() not in ("0", "false", "no")

# --- ELITE-COMPLY SECONDARY SUPABASE BRIDGE CONFIGURATION (NO-OP WHEN UNCONFIGURED) ---
ELITE_COMPLY_SUPABASE_URL: Final[str] = os.getenv("ELITE_COMPLY_SUPABASE_URL", "").strip().rstrip("/")
ELITE_COMPLY_SUPABASE_KEY: Final[str] = (
    os.getenv("ELITE_COMPLY_SUPABASE_SERVICE_KEY") or os.getenv("ELITE_COMPLY_SUPABASE_KEY", "")
).strip()
ELITE_COMPLY_ENABLED_ENV: Final[bool] = os.getenv("ELITE_COMPLY_ENABLED", "1").strip().lower() not in ("0", "false", "no")
ELITE_COMPLY_BUCKET: Final[str] = os.getenv("ELITE_COMPLY_BUCKET", "occupancy-exports").strip() or "occupancy-exports"
ELITE_COMPLY_SCHEDULE_HOURS_ENV: Final[str] = os.getenv("ELITE_COMPLY_SCHEDULE_HOURS", "1,7,13,19").strip()
ELITE_COMPLY_RETENTION_DAYS_ENV: Final[int] = max(1, min(90, int(os.getenv("ELITE_COMPLY_RETENTION_DAYS", "45"))))
ELITE_COMPLY_POWERBI_EXPORT_URL: Final[str] = (
    os.getenv("ELITE_COMPLY_POWERBI_EXPORT_URL", "").strip() or POWERBI_EXPORT_URL
)
ELITE_COMPLY_EXTRA_COLUMNS: Final[list[str]] = [
    "PatientAdmissionGUID",
    "VTE DATA",
    "Nutration",
    "DiagnosisHistory",
]

SUPABASE_HEADERS: Final[dict[str, str]] = {
    "apikey": SUPABASE_KEY,
    "Authorization": f"Bearer {SUPABASE_KEY}",
    "Content-Type": "application/json",
    "Prefer": "resolution=merge-duplicates,return=minimal"
}

_sb_session: Optional[requests.Session] = None


def get_supabase_session() -> requests.Session:
    """Returns a pooled, resilient HTTP session targeting Supabase."""
    global _sb_session
    if _sb_session is None:
        _sb_session = requests.Session()
        retries = Retry(total=3, backoff_factor=0.5, status_forcelist=[500, 502, 503, 504], raise_on_status=False)
        adapter = HTTPAdapter(pool_connections=10, pool_maxsize=20, max_retries=retries)
        _sb_session.mount("https://", adapter)
        _sb_session.mount("http://", adapter)
        _sb_session.headers.update(SUPABASE_HEADERS)
    return _sb_session


# --- PRECOMPILED REGEX PATTERNS & NORMALIZATION ---
RE_ARABIC_TITLES: Final = re.compile(
    r"^(د/|د\.|دكتور/|دكتور|استاذ/|أستاذ/|السيد/|السيد|السيدة/|السيدة|م/|مهندس/|"
    r"baby\s+of|baby|طفل|طفلة|ابن|ابنة|مولود|مولودة|twin\s*\d*)\s+",
    re.IGNORECASE
)
RE_DIACRITICS: Final = re.compile(r"[\u064B-\u065F\u0670]")
RE_ALEF_VARIATIONS: Final = re.compile(r"[أإآٱ]")
RE_COMPOUND_ABD: Final = re.compile(r"\bعبد\s+")
RE_COMPOUND_ABU: Final = re.compile(r"\bابو\s+")
RE_COMPOUND_OM: Final = re.compile(r"\bام\s+")
RE_ALIF_LAM_PREFIX: Final = re.compile(r"\bال([^\s]{3,})")
RE_NON_ALPHANUM: Final = re.compile(r"[^a-z0-9\u0600-\u06FF\s]")
RE_WHITESPACE: Final = re.compile(r"\s+")
RE_NON_DIGITS: Final = re.compile(r"[^\d]")
RE_INPATIENT_ROOM: Final = re.compile(r"^(room\s*)?(10[1-8]|3[0-3][0-9]|4[0-2][0-9])(\s*[-/]?\s*[ab])?$", re.IGNORECASE)
RE_HD_CHAIR: Final = re.compile(r"\b(hd|hemo|dial)\s*[-#_]?\s*\d*\b", re.IGNORECASE)
RE_DATE_SEP: Final = re.compile(r"^(\d{1,4})[-/](\d{1,2})[-/](\d{1,4})$")
RE_DC_KW: Final = re.compile(r"\b(dc|d\.c\.|d\.c)\b")
# Matches "ER" as a standalone word in a bed name (e.g. "ER V-BED"), not inside words like "intermediate".
RE_ER_ROOM: Final = re.compile(r"\bER\b", re.IGNORECASE)
# Matches all Cybernetics HMIS companion bed labels (e.g. "Bed 405 C", "Bed 405 D", "Bed 421 B", "Bed 408 C I", "Bed 320c", "Bed 402A - C", "Companion", "مرافق").
RE_COMPANION_BED: Final = re.compile(
    r"(?:companion|مرافق)"
    r"|(?:^(?:bed|room|الغرفة|غرفة)?\s*\d{3}\s*[ab]?\s*(?:-\s*[12]\s*|-\s*)?c(?:\s*(?:\d+|i{1,3}))?$)"
    r"|(?:^(?:bed|room|الغرفة|غرفة)?\s*(?:405\s*d|421\s*b)$)",
    re.IGNORECASE,
)


def is_companion_bed(bed_str: Any) -> bool:
    """Returns True when a bed/room label identifies a companion bed (never an inpatient bed)."""
    if not bed_str:
        return False
    s = str(bed_str).strip()
    return bool(s and RE_COMPANION_BED.search(s))


# --- VERCEL VIP SYNC EVENT DISPATCHER (PRIMARY + MIRROR FAILOVER COMPATIBLE) ---
DEFAULT_APP_URL: Final[str] = "https://elite-occu.vercel.app"
DEFAULT_MIRROR_APP_URL: Final[str] = "https://elite-occu-mirror.vercel.app"
_APP_NODE_HEALTH_CACHE: dict[str, tuple[float, bool, str]] = {}
_APP_NODE_HEALTH_TTL_SEC: Final[float] = 60.0
_APP_NODE_DISABLED_UNTIL: dict[str, float] = {}
_APP_NODE_DISABLED_COOLDOWN_SEC: Final[float] = 600.0


def _is_static_gateway_url(url: str) -> bool:
    """Returns True for static Cloudflare Pages gateway URLs that redirect browsers and do not host Express APIs."""
    low = url.strip().lower()
    return ".pages.dev" in low


def get_app_base_urls() -> list[str]:
    """Returns deduplicated ordered list of Primary + Mirror app backend URLs (excluding static gateway URLs)."""
    raw_urls: list[str] = []
    primary = (os.getenv("APP_URL", "") or DEFAULT_APP_URL).strip().rstrip("/")
    if primary:
        raw_urls.append(primary)

    mirror_env = os.getenv("MIRROR_APP_URL")
    if mirror_env is None or mirror_env.strip() == "":
        mirror = DEFAULT_MIRROR_APP_URL
    elif mirror_env.strip().lower() in ("none", "off", "false", "0"):
        mirror = ""
    else:
        mirror = mirror_env.strip().rstrip("/")
    if mirror:
        raw_urls.append(mirror)

    extra = os.getenv("APP_URLS", "").strip()
    if extra:
        for part in extra.split(","):
            cleaned = part.strip().rstrip("/")
            if cleaned:
                raw_urls.append(cleaned)

    seen: set[str] = set()
    ordered: list[str] = []
    for u in raw_urls:
        if _is_static_gateway_url(u):
            continue
        key = u.lower()
        if key not in seen:
            seen.add(key)
            ordered.append(u)
    return ordered or [DEFAULT_APP_URL]


def probe_app_node(base_url: str, get_fn: Optional[Any] = None, force: bool = False) -> tuple[bool, str]:
    """Probes `{base_url}/api/ping` with 60s cache to verify node health & label ('primary' | 'mirror')."""
    base = base_url.strip().rstrip("/")
    now = time.time()
    disabled_until = _APP_NODE_DISABLED_UNTIL.get(base, 0.0)
    if not force and now < disabled_until:
        return False, "disabled"
    cached = _APP_NODE_HEALTH_CACHE.get(base)
    if not force and cached and (now - cached[0]) < _APP_NODE_HEALTH_TTL_SEC:
        return cached[1], cached[2]

    fetcher = get_fn or requests.get
    try:
        res = fetcher(f"{base}/api/ping", timeout=3)
        status = getattr(res, "status_code", 0)
        if status == 200:
            body = res.json() if hasattr(res, "json") else {}
            if isinstance(body, dict) and body.get("ok") is True:
                label = str(body.get("node") or "primary").strip() or "primary"
                _APP_NODE_DISABLED_UNTIL.pop(base, None)
                _APP_NODE_HEALTH_CACHE[base] = (now, True, label)
                return True, label
        elif status == 402 or "DEPLOYMENT_DISABLED" in str(getattr(res, "text", "")):
            _APP_NODE_DISABLED_UNTIL[base] = now + _APP_NODE_DISABLED_COOLDOWN_SEC
            _APP_NODE_HEALTH_CACHE[base] = (now, False, "disabled")
            return False, "disabled"
    except Exception:
        pass

    _APP_NODE_HEALTH_CACHE[base] = (now, False, "unknown")
    return False, "unknown"


def _order_app_base_urls_by_health(bases: list[str]) -> list[str]:
    """Orders app base URLs so healthy/unprobed nodes are tried before recently unhealthy or 402-disabled nodes."""
    now = time.time()
    healthy: list[str] = []
    unknown: list[str] = []
    unhealthy: list[str] = []
    disabled: list[str] = []
    for raw in bases:
        base = raw.strip().rstrip("/")
        if not base:
            continue
        if now < _APP_NODE_DISABLED_UNTIL.get(base, 0.0):
            disabled.append(base)
            continue
        cached = _APP_NODE_HEALTH_CACHE.get(base)
        if cached and (now - cached[0]) < _APP_NODE_HEALTH_TTL_SEC:
            if cached[1]:
                healthy.append(base)
            else:
                unhealthy.append(base)
        else:
            unknown.append(base)
    return healthy + unknown + unhealthy + disabled


def get_vip_sync_events_urls() -> list[str]:
    """Returns ordered Primary + Mirror VIP sync event endpoint URLs for single-node failover."""
    explicit = os.getenv("VIP_SYNC_EVENTS_URL", "").strip()
    if explicit:
        urls = [u.strip() for u in explicit.split(",") if u.strip()]
        if urls:
            return urls
    return [f"{base}/api/whatsapp/vip-sync-events" for base in get_app_base_urls()]


def get_vip_sync_events_url() -> str:
    return get_vip_sync_events_urls()[0]


def sign_vip_sync_events_payload(raw_body: str, timestamp_sec: int, secret: str) -> str:
    return hmac.new(
        secret.encode("utf-8"),
        f"{timestamp_sec}.{raw_body}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def collect_hmis_graduated_vip_candidates(
    discharged_list: list[dict[str, Any]],
    raw_records: list[Any],
) -> list[dict[str, Any]]:
    """Returns hmis_pending_discharge entries that have now dropped out of raw Power BI records."""
    if not raw_records:
        return []
    graduated: list[dict[str, Any]] = []
    for dp in discharged_list:
        if not isinstance(dp, dict) or dp.get("source") != "hmis_pending_discharge":
            continue
        dp_mrn = clean_mrn_str(dp.get("mrn"))
        still_in_powerbi = any(
            (dp_mrn and getattr(r, "clean_mrn", None) and dp_mrn == r.clean_mrn)
            or is_name_match(dp.get("name"), getattr(r, "name", ""))
            for r in raw_records
        )
        if not still_in_powerbi:
            graduated.append(dp)
    return graduated


def collect_hmis_option_a_vip_candidates(
    discharged_list: list[dict[str, Any]],
    pre_hmis_disc: list[dict[str, Any]],
    raw_records: list[Any],
) -> list[dict[str, Any]]:
    """Option A: returns newly added hmis_pending_discharge entries immediately OR any that dropped from raw Power BI."""
    pre_mrns = {
        clean_mrn_str(dp.get("mrn") or "")
        for dp in (pre_hmis_disc or [])
        if isinstance(dp, dict) and clean_mrn_str(dp.get("mrn") or "")
    }
    pre_names = [
        str(dp.get("name") or "").strip()
        for dp in (pre_hmis_disc or [])
        if isinstance(dp, dict) and str(dp.get("name") or "").strip()
    ]
    graduated_ids = {
        id(dp) for dp in collect_hmis_graduated_vip_candidates(discharged_list, raw_records)
    }

    selected: list[dict[str, Any]] = []
    for dp in discharged_list:
        if not isinstance(dp, dict) or dp.get("source") != "hmis_pending_discharge":
            continue
        dp_mrn = clean_mrn_str(dp.get("mrn") or "")
        dp_name = str(dp.get("name") or "").strip()
        existed_before = (
            (dp_mrn and dp_mrn in pre_mrns)
            or (dp_name and any(is_name_match(dp_name, pn) for pn in pre_names))
        )
        if (not existed_before) or (id(dp) in graduated_ids):
            selected.append(dp)
    return selected


def dispatch_vip_sync_events_to_vercel(
    discharges: list[dict[str, Any]],
    admissions: list[dict[str, Any]],
    er_admissions: Optional[list[dict[str, Any]]] = None,
    er_discharges: Optional[list[dict[str, Any]]] = None,
    post_fn: Optional[Any] = None,
    get_fn: Optional[Any] = None,
) -> bool:
    """Sends newly detected Power BI/HMIS discharges & admissions (including ER VIP episodes) to exactly ONE healthy app node."""
    global _last_synced_meta_updated_at
    if not discharges and not admissions and not er_admissions and not er_discharges:
        return True
    secret = (os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY") or SUPABASE_KEY or "").strip()
    if not secret:
        log("[VIP Sync] Missing SUPABASE_KEY/SUPABASE_SERVICE_ROLE_KEY; skipping Vercel VIP event dispatch.", level="warning")
        return False

    candidate_urls = get_vip_sync_events_urls()
    payload: dict[str, Any] = {
        "discharges": [
            {
                "name": str(d.get("name") or ""),
                "room": str(d.get("room") or ""),
                "mrn": str(d.get("mrn") or ""),
                "contractor": str(d.get("contractor") or ""),
                "dischargeType": str(d.get("dischargeType") or "auto"),
                "source": d.get("source"),
            }
            for d in (discharges or [])
            if isinstance(d, dict) and d.get("name")
        ],
        "admissions": [
            {
                "name": str(a.get("name") or ""),
                "room": str(a.get("room") or ""),
                "mrn": str(a.get("mrn") or ""),
                "physician": str(a.get("physician") or ""),
                "contractor": str(a.get("contractor") or ""),
            }
            for a in (admissions or [])
            if isinstance(a, dict) and a.get("name")
        ],
        "erAdmissions": [
            {
                "name": str(a.get("name") or ""),
                "room": "ER",
                "mrn": str(a.get("mrn") or ""),
                "episodeGuid": str(a.get("episodeGuid") or ""),
                "physician": str(a.get("physician") or ""),
                "contractor": str(a.get("contractor") or ""),
                "admissionDate": str(a.get("admissionDate") or a.get("date") or ""),
            }
            for a in (er_admissions or [])
            if isinstance(a, dict) and a.get("name")
        ],
        "erDischarges": [
            {
                "name": str(d.get("name") or ""),
                "room": "ER",
                "mrn": str(d.get("mrn") or ""),
                "episodeGuid": str(d.get("episodeGuid") or ""),
                "contractor": str(d.get("contractor") or ""),
                "admissionDate": str(d.get("admissionDate") or ""),
                "dischargeDate": str(d.get("dischargeDate") or ""),
                "source": d.get("source"),
            }
            for d in (er_discharges or [])
            if isinstance(d, dict) and d.get("name")
        ],
    }
    if (
        not payload["discharges"]
        and not payload["admissions"]
        and not payload["erAdmissions"]
        and not payload["erDischarges"]
    ):
        return True

    raw_body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    ts_sec = int(time.time())
    signature = sign_vip_sync_events_payload(raw_body, ts_sec, secret)
    headers = {
        "Content-Type": "application/json",
        "X-VIP-Alert-Timestamp": str(ts_sec),
        "X-VIP-Alert-Signature": signature,
    }

    # Prefer healthy nodes first when multiple URLs (Primary + Mirror) are configured
    ordered_targets: list[tuple[str, str]] = []
    if len(candidate_urls) > 1:
        healthy_targets: list[tuple[str, str]] = []
        fallback_targets: list[tuple[str, str]] = []
        for endpoint_url in candidate_urls:
            base = endpoint_url.split("/api/")[0] if "/api/" in endpoint_url else endpoint_url
            ok, label = probe_app_node(base, get_fn=get_fn)
            if ok:
                healthy_targets.append((endpoint_url, label))
            else:
                fallback_targets.append((endpoint_url, label))
        ordered_targets = healthy_targets + fallback_targets
    else:
        ordered_targets = [(candidate_urls[0], "primary")]

    sender = post_fn or requests.post
    for idx, (url, node_label) in enumerate(ordered_targets):
        try:
            res = sender(url, data=raw_body.encode("utf-8"), headers=headers, timeout=15)
            status = getattr(res, "status_code", 0)
            if status == 200:
                body = res.json() if hasattr(res, "json") else {}
                if isinstance(body, dict):
                    sent_d = int(body.get("sentDischarges", 0))
                    sent_a = int(body.get("sentAdmissions", 0))
                    sent_er_a = int(body.get("sentErAdmissions", 0))
                    sent_er_d = int(body.get("sentErDischarges", 0))
                    sup_d = int(body.get("suppressedDischarges", 0))
                    sup_a = int(body.get("suppressedAdmissions", 0))
                    paused = bool(body.get("paused", False))
                    meta_ts = str(body.get("metadataUpdatedAt") or "").strip()
                    if meta_ts:
                        _last_synced_meta_updated_at = meta_ts
                    log(
                        f"[VIP Sync -> {node_label}] Dispatched inp={len(payload['admissions'])}/{len(payload['discharges'])}, "
                        f"er={len(payload['erAdmissions'])}/{len(payload['erDischarges'])} to {url} "
                        f"-> sent={sent_a}/{sent_d} (er {sent_er_a}/{sent_er_d}), suppressed={sup_a}/{sup_d}, paused={paused}"
                    )
                return True
            log(
                f"[VIP Sync -> {node_label}] Relay HTTP {status} from {url}: {str(getattr(res, 'text', ''))[:200]}",
                level="warning",
            )
            # Fail over to next node (e.g. mirror) if available
            if idx + 1 < len(ordered_targets):
                base = url.split("/api/")[0] if "/api/" in url else url
                _APP_NODE_HEALTH_CACHE[base] = (time.time(), False, node_label)
                log(f"[VIP Sync] Failing over to next configured node ({ordered_targets[idx + 1][0]})...", level="warning")
        except Exception as exc:
            log(f"[VIP Sync -> {node_label}] Non-fatal error dispatching VIP events to {url}: {exc}", level="warning")
            if idx + 1 < len(ordered_targets):
                base = url.split("/api/")[0] if "/api/" in url else url
                _APP_NODE_HEALTH_CACHE[base] = (time.time(), False, node_label)
                log(f"[VIP Sync] Failing over to next configured node ({ordered_targets[idx + 1][0]})...", level="warning")
    return False


# --- ROLLING DEDUP & OR-TO-ROOM TRANSFER WHATSAPP DISPATCHER ---
ROLLING_DEDUP_TTL_MS: Final[int] = 24 * 60 * 60 * 1000  # 24 hours (OR sightings & inpatient room baselines)
OR_TRANSFER_DEDUP_TTL_MS: Final[int] = 6 * 60 * 60 * 1000  # 6 hours (dedups retries/midnight, allows next-day OR trips)
ROLLING_VIP_DEDUP_TTL_MS: Final[int] = 7 * 24 * 60 * 60 * 1000  # 7 days (stay-scoped VIP admission/discharge dedup)
SAME_ROOM_OR_MIN_DWELL_MS: Final[int] = 10 * 60 * 1000  # 10 minutes (suppresses brief same-room OR bounce-backs)
OR_TRANSFER_WHATSAPP_ENABLED: Final[bool] = (
    os.getenv("OR_TRANSFER_WHATSAPP_ENABLED", "1").strip().lower() not in ("0", "false", "no", "off")
)
OR_TRANSFER_FAST_WATCHER_ENABLED: Final[bool] = (
    os.getenv("OR_TRANSFER_FAST_WATCHER_ENABLED", "1").strip().lower() not in ("0", "false", "no", "off")
)
try:
    OR_TRANSFER_FAST_WATCHER_INTERVAL_MIN: Final[int] = max(
        1, min(30, int(os.getenv("OR_TRANSFER_FAST_WATCHER_INTERVAL_MIN", "3").strip() or "3"))
    )
except Exception:
    OR_TRANSFER_FAST_WATCHER_INTERVAL_MIN = 3

OR_TRANSFER_WATCHER_STATE_FILE: Final[str] = os.getenv(
    "OR_TRANSFER_WATCHER_STATE_FILE",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), ".or_transfer_watcher_state.json"),
)
_in_memory_or_sightings: dict[str, dict[str, Any]] = {}
_in_memory_inpatient_rooms: dict[str, dict[str, Any]] = {}
_in_memory_er_beds: dict[str, dict[str, Any]] = {}
_in_memory_or_watcher_sent_at: dict[str, int] = {}
_in_memory_vip_cases_text: str = ""
_in_memory_vip_cases_updated_at: str = ""
_or_watcher_state_loaded: bool = False
_or_watcher_busy: bool = False


def _refresh_vip_cases_text_if_changed() -> bool:
    """Lightweight 3-min watcher check: fetches settings/vip_cases only when updated_at changed."""
    global _in_memory_vip_cases_text, _in_memory_vip_cases_updated_at
    if not SUPABASE_REST_URL or not SUPABASE_KEY:
        return False
    try:
        headers = {
            "apikey": SUPABASE_KEY,
            "Authorization": f"Bearer {SUPABASE_KEY}",
        }
        ts_res = requests.get(
            f"{SUPABASE_REST_URL}?path=eq.settings/vip_cases&select=updated_at",
            headers=headers,
            timeout=6,
            verify=SUPABASE_SSL_VERIFY,
        )
        if ts_res.status_code != 200:
            return False
        ts_rows = ts_res.json() or []
        remote_ts = str(ts_rows[0].get("updated_at") or "") if ts_rows else ""
        if _in_memory_vip_cases_text.strip() and remote_ts and remote_ts == _in_memory_vip_cases_updated_at:
            return False
        full_res = requests.get(
            f"{SUPABASE_REST_URL}?path=eq.settings/vip_cases&select=data,updated_at",
            headers=headers,
            timeout=8,
            verify=SUPABASE_SSL_VERIFY,
        )
        if full_res.status_code != 200:
            return False
        rows = full_res.json() or []
        if not rows:
            return False
        node_data = rows[0].get("data")
        new_text = str(node_data.get("text") or "") if isinstance(node_data, dict) else ""
        new_ts = str(rows[0].get("updated_at") or remote_ts)
        changed = new_text.strip() != _in_memory_vip_cases_text.strip()
        if new_text.strip():
            _in_memory_vip_cases_text = new_text
        if new_ts:
            _in_memory_vip_cases_updated_at = new_ts
        return changed
    except Exception:
        return False

_ARABIC_VIP_TITLES: Final[set[str]] = {
    "الافندي", "افندي", "الدكتور", "دكتور", "الدكتوره", "دكتوره",
    "الاستاذ", "استاذ", "المهندس", "مهندس", "الشيخ", "شيخ",
    "الحاج", "حاج", "السيد", "سيد",
}


def extract_vip_names_local(text: str) -> list[str]:
    """Mirrors src/logic/vip.ts extractVipNames for local Bridge VIP pre-filtering."""
    if not text:
        return []
    names: list[str] = []
    for raw_line in str(text).splitlines():
        line = re.sub(r"^\s*\*+.*?\*+\s*$", "", raw_line).strip()
        if not line:
            continue
        line = re.sub(r"^.*?\]\s*[^:]*:\s*", "", line)
        line = re.sub(r"^[a-zA-Z\s\d.-]+:\s*", "", line)
        line = re.sub(r"^(وصول|دخول)?\s*(حاله|حالة)\s*[:\\/\-\s]*", "", line)
        line = re.sub(r"^New Patient Admission\s*(-\s*)?", "", line, flags=re.IGNORECASE)
        line = re.sub(r"^\d+[\s\-.)]*", "", line).strip()
        if ".." in line:
            parts = re.split(r"\.{2,}", line)
            if parts and parts[0].strip():
                line = parts[0].strip()
        line = re.sub(r"[\"'»«()]", "", line).strip()
        if len(line) > 2:
            names.append(line)
    return names


def is_local_vip_candidate(patient_name: str, vip_text: str = "") -> bool:
    """Fast local VIP pre-filter mirroring server.ts isPatientVip.

    Used strictly to avoid waking Vercel for ordinary (non-VIP) admissions/discharges;
    Vercel /api/whatsapp/vip-sync-events still runs the authoritative isPatientVip check.
    """
    p_name = str(patient_name or "").strip()
    source_text = vip_text if vip_text else _in_memory_vip_cases_text
    if not p_name or not source_text or not source_text.strip():
        return False

    vip_names = extract_vip_names_local(source_text)
    if not vip_names:
        return False

    def _vip_words(n: str) -> list[str]:
        # Align with src/logic/vip.ts normalizeArabicVipName (ؤ->و, ئ->ي, ٱ->ا, compound joins)
        raw = str(n or "").lower().strip()
        raw = raw.replace("ٱ", "ا").replace("ؤ", "و").replace("ئ", "ي")
        norm = normalize_arabic_name(raw)
        norm = re.sub(r"^(ابن|ابنه|بنت|طفل|طفله|حاله|حالة)\s+", "", norm).strip()
        norm = re.sub(r"(^|\s)ابن\s+(\S+)", r"\1ابن\2", norm)
        norm = re.sub(r"(^|\s)بن\s+(\S+)", r"\1بن\2", norm)
        norm = re.sub(r"(^|\s)(\S+)\s+الدين(?=\s|$)", r"\1\2الدين", norm)
        words = [w for w in norm.split() if len(w) >= 2]
        while len(words) > 1 and words[0] in _ARABIC_VIP_TITLES:
            words.pop(0)
        return [w[2:] if (w.startswith("ال") and len(w) > 3) else w for w in words]

    p_words = _vip_words(p_name)
    if not p_words:
        return False
    p_set = set(p_words)

    for v_name in vip_names:
        if is_name_match(p_name, v_name):
            return True
        v_words = _vip_words(v_name)
        if not v_words:
            continue
        if len(v_words) >= 2 and len(p_words) >= 2:
            if v_words[0] == p_words[0] and len(p_set.intersection(v_words)) >= 2:
                return True
    return False


def _extract_iso_date_part(raw_date: Any) -> str:
    s = str(raw_date or "").strip()
    if not s:
        return ""
    m_iso = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})", s)
    if m_iso:
        return f"{m_iso.group(1)}-{m_iso.group(2).zfill(2)}-{m_iso.group(3).zfill(2)}"
    m_dmy = re.match(r"^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})", s)
    if m_dmy:
        first, second, yr = int(m_dmy.group(1)), int(m_dmy.group(2)), int(m_dmy.group(3))
        full_yr = 2000 + yr if yr < 100 else yr
        is_us_short = len(m_dmy.group(3)) == 2 and first <= 12
        day = second if is_us_short else first
        month = first if is_us_short else second
        return f"{full_yr}-{str(month).zfill(2)}-{str(day).zfill(2)}"
    return ""


def _build_local_vip_dedup_key(kind: str, mrn: str, name: str, date_str: str = "") -> str:
    clean_m = clean_mrn_str(str(mrn or ""))
    if clean_m.startswith("UNKNOWN-"):
        clean_m = ""
    norm_n = normalize_arabic_name(str(name or ""))
    ident = f"mrn:{clean_m}" if clean_m else f"name:{norm_n}"
    if not ident or ident == "name:":
        return ""
    iso_d = _extract_iso_date_part(date_str)
    suffix = f"@{iso_d}" if iso_d else ""
    return f"vip_{kind}:{ident}{suffix}"


def _has_recent_local_vip_discharge(
    sent_map: dict[str, int],
    mrn: str,
    name: str,
    now_ms: int,
    admission_date: str = "",
    cooldown_ms: int = ROLLING_DEDUP_TTL_MS,
) -> bool:
    """Returns True if this VIP patient already has a discharge recorded within `cooldown_ms`
    (default 24h) with no newer admission since that discharge — blocking cross-midnight replays."""
    base_disc = _build_local_vip_dedup_key("disc", mrn, name)
    if not base_disc:
        return False
    ident = base_disc[len("vip_disc:"):]
    recent_key = f"vip_disc_recent:{ident}"
    base_adm = f"vip_adm:{ident}"

    latest_disc_ts: Optional[int] = None
    latest_disc_date = ""
    for k, v in (sent_map or {}).items():
        if k == base_disc or k.startswith(f"{base_disc}@") or k == recent_key:
            try:
                ts = int(float(v))
            except (TypeError, ValueError):
                continue
            if latest_disc_ts is None or ts > latest_disc_ts:
                latest_disc_ts = ts
                if "@" in k:
                    latest_disc_date = _extract_iso_date_part(k.split("@", 1)[1])
                else:
                    latest_disc_date = datetime.datetime.fromtimestamp(
                        ts / 1000.0, tz=datetime.timezone(datetime.timedelta(hours=2))
                    ).strftime("%Y-%m-%d")

    if latest_disc_ts is None:
        return False
    if now_ms - latest_disc_ts >= cooldown_ms:
        return False

    adm_iso = _extract_iso_date_part(admission_date)
    if adm_iso and latest_disc_date and adm_iso > latest_disc_date:
        return False

    for k, v in (sent_map or {}).items():
        if k == base_adm or k.startswith(f"{base_adm}@"):
            try:
                adm_ts = int(float(v))
            except (TypeError, ValueError):
                continue
            if adm_ts > latest_disc_ts:
                return False

    return True


def detect_fast_vip_admissions_and_discharges(
    records: list[Any],
    prev_inpatient_rooms: Any,
    prev_sightings: Any,
    vip_cases_text: str,
    hmis_pending_cases: Optional[list[dict[str, str]]] = None,
    now_ms: Optional[int] = None,
    ttl_ms: int = ROLLING_DEDUP_TTL_MS,
    cairo_date_str: Optional[str] = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Detects VIP Admissions and VIP Discharges locally on 3-min watcher ticks.

    - Admissions: VIP patients newly present in an inpatient bed (not in prev_inpatient_rooms
      and not returning from OR sightings). When admission_date is present, MUST match today
      in Cairo time so old multi-day inpatients never fire false admission alerts.
    - Discharges (Power BI): VIP patients in prev_inpatient_rooms who disappeared from ALL
      current Power BI rows (including OR/Recovery), guarded by a >=60% snapshot sanity floor.
    - Discharges (HMIS Pending): VIP patients with HMIS AdmissionStatus == FinancialDischarge.
    """
    if not vip_cases_text or not vip_cases_text.strip():
        return [], []

    cur_ms = int(now_ms if now_ms is not None else time.time() * 1000)
    cairo_dt = datetime.datetime.fromtimestamp(
        cur_ms / 1000.0, tz=datetime.timezone(datetime.timedelta(hours=2))
    )
    today_cairo = str(cairo_date_str or "").strip()
    if not today_cairo:
        today_cairo = cairo_dt.strftime("%Y-%m-%d")
    in_midnight_grace = (cairo_dt.hour == 0 and cairo_dt.minute <= 30)
    yesterday_cairo = ""
    if in_midnight_grace:
        try:
            yesterday_cairo = (
                datetime.date.fromisoformat(today_cairo) - datetime.timedelta(days=1)
            ).isoformat()
        except ValueError:
            yesterday_cairo = ""

    prev_map = _prune_or_sightings(prev_inpatient_rooms, now_ms=cur_ms, ttl_ms=ttl_ms)
    or_map = _prune_or_sightings(prev_sightings, now_ms=cur_ms, ttl_ms=ttl_ms)

    # Pre-collect non-ER HMIS pending discharges so an inpatient being discharged in this tick
    # is never simultaneously emitted as a "New VIP Patient Admitted".
    hmis_pending_keys: set[str] = set()
    hmis_pending_names: list[str] = []
    for hc in hmis_pending_cases or []:
        if not isinstance(hc, dict):
            continue
        hc_bed = str(hc.get("bed") or hc.get("room") or "").strip()
        hc_struct = str(hc.get("structure") or "").strip()
        if RE_ER_ROOM.search(f"{hc_bed} - {hc_struct}"):
            continue
        hn = str(hc.get("name") or "").strip()
        hm = clean_mrn_str(str(hc.get("mrn") or ""))
        if hm.startswith("UNKNOWN-"):
            hm = ""
        if hm:
            hmis_pending_keys.add(f"mrn:{hm}")
        if hn:
            hmis_pending_names.append(hn)

    all_present_keys: set[str] = set()
    all_present_names: list[str] = []
    curr_inpatients: dict[str, Any] = {}

    for rec in records or []:
        bed = clean_room_str(getattr(rec, "bed", "") or "")
        name = str(getattr(rec, "name", "") or "").strip()
        if not bed or not name:
            continue
        clean_m = clean_mrn_str(getattr(rec, "clean_mrn", "") or getattr(rec, "mrn", "") or "")
        if clean_m.startswith("UNKNOWN-"):
            clean_m = ""
        norm_n = normalize_arabic_name(name)
        p_key = f"mrn:{clean_m}" if clean_m else f"name:{norm_n}"
        if not p_key or p_key == "name:":
            continue

        all_present_keys.add(p_key)
        all_present_names.append(name)

        if (
            is_or_or_recovery_bed(bed)
            or is_companion_bed(bed)
            or is_procedure_or_temporary_room(bed)
            or is_excluded_from_inpatient_census(bed, "", str(getattr(rec, "contractor", "") or ""), "", name)
        ):
            continue
        curr_inpatients[p_key] = rec

    admissions: list[dict[str, Any]] = []
    discharges: list[dict[str, Any]] = []
    seen_disc_keys: set[str] = set()

    # Only run snapshot diffing once baseline prev_map is seeded (prevents startup floods)
    if prev_map:
        prev_names = [str(v.get("name") or "").strip() for v in prev_map.values() if str(v.get("name") or "").strip()]
        or_names = [str(v.get("name") or "").strip() for v in or_map.values() if str(v.get("name") or "").strip()]

        # 1. VIP Admissions
        for p_key, rec in curr_inpatients.items():
            name = str(getattr(rec, "name", "") or "").strip()
            if not is_local_vip_candidate(name, vip_cases_text):
                continue
            # Never emit admission for a patient already flagged as FinancialDischarge in HMIS
            if p_key in hmis_pending_keys or any(is_name_match(name, hn) for hn in hmis_pending_names):
                continue
            # Guard: when admission_date is available, ONLY admit if admitted today (Cairo),
            # or yesterday during the 00:00-00:30 Cairo midnight grace window (e.g. 23:55 -> 00:02).
            adm_date = str(getattr(rec, "admission_date", "") or "").strip()
            if adm_date and not is_date_today_cairo(adm_date, today_cairo):
                if not (yesterday_cairo and is_date_today_cairo(adm_date, yesterday_cairo)):
                    continue
            was_prev = (p_key in prev_map) or any(is_name_match(name, pn) for pn in prev_names)
            was_in_or = (p_key in or_map) or any(is_name_match(name, on) for on in or_names)
            if not was_prev and not was_in_or:
                admissions.append({
                    "name": name,
                    "room": clean_room_str(getattr(rec, "bed", "") or ""),
                    "mrn": str(getattr(rec, "clean_mrn", "") or getattr(rec, "mrn", "") or "").strip(),
                    "physician": str(getattr(rec, "physician", "") or "").strip(),
                    "contractor": str(getattr(rec, "contractor", "") or "").strip(),
                    "date": adm_date,
                })

        # 2. VIP Discharges from Power BI drop (guarded against partial/glitched exports)
        prev_eligible = [
            (pk, pv) for pk, pv in prev_map.items()
            if pv.get("room")
            and not is_or_or_recovery_bed(str(pv.get("room") or ""))
            and not is_companion_bed(str(pv.get("room") or ""))
            and not is_procedure_or_temporary_room(str(pv.get("room") or ""))
            and not is_excluded_from_inpatient_census(
                str(pv.get("room") or ""), "", str(pv.get("contractor") or ""), "", str(pv.get("name") or "")
            )
        ]
        min_healthy_count = max(5, int(len(prev_eligible) * 0.6)) if len(prev_eligible) >= 5 else 0
        snapshot_healthy = len(curr_inpatients) >= min_healthy_count

        if snapshot_healthy:
            for pk, pv in prev_eligible:
                p_name = str(pv.get("name") or "").strip()
                if not p_name or not is_local_vip_candidate(p_name, vip_cases_text):
                    continue
                still_present = (pk in all_present_keys) or any(is_name_match(p_name, cn) for cn in all_present_names)
                if not still_present:
                    dk = _build_local_vip_dedup_key("disc", str(pv.get("mrn") or ""), p_name)
                    if dk and dk not in seen_disc_keys:
                        seen_disc_keys.add(dk)
                        discharges.append({
                            "name": p_name,
                            "room": clean_room_str(str(pv.get("room") or "")),
                            "mrn": str(pv.get("mrn") or "").strip(),
                            "contractor": str(pv.get("contractor") or "").strip(),
                            "dischargeType": "auto",
                            "dischargeDate": today_cairo,
                            "admissionDate": str(pv.get("admissionDate") or "").strip(),
                            "source": "powerbi_fast_watcher",
                        })

    # 3. VIP Discharges from HMIS Pending Financial Discharges (immediate, non-ER only)
    for hc in hmis_pending_cases or []:
        if not isinstance(hc, dict):
            continue
        h_name = str(hc.get("name") or "").strip()
        h_mrn = clean_mrn_str(str(hc.get("mrn") or ""))
        if h_mrn.startswith("UNKNOWN-"):
            h_mrn = ""
        if not h_name or not is_local_vip_candidate(h_name, vip_cases_text):
            continue
        h_raw_bed = str(hc.get("bed") or hc.get("room") or "").strip()
        h_struct = str(hc.get("structure") or "").strip()
        # Strictly exclude ER cases from the inpatient VIP discharge pipeline;
        # ER VIP episodes are dispatched separately via detect_fast_vip_er_admissions_and_discharges().
        if RE_ER_ROOM.search(f"{h_raw_bed} - {h_struct}"):
            continue
        h_room = clean_room_str(h_raw_bed)
        h_contractor = str(hc.get("contractor") or "").strip()
        h_adm_date = str(hc.get("admission_date") or "").strip()

        # Enrich room / contractor / admissionDate from current records or prev_map when available
        h_key = f"mrn:{h_mrn}" if h_mrn else f"name:{normalize_arabic_name(h_name)}"
        matched_rec = curr_inpatients.get(h_key)
        if matched_rec is not None:
            if not h_room:
                h_room = clean_room_str(getattr(matched_rec, "bed", "") or "")
            if not h_contractor:
                h_contractor = str(getattr(matched_rec, "contractor", "") or "").strip()
            if not h_adm_date:
                h_adm_date = str(getattr(matched_rec, "admission_date", "") or "").strip()
        elif h_key in prev_map:
            pv = prev_map[h_key]
            if not h_room:
                h_room = clean_room_str(str(pv.get("room") or ""))
            if not h_contractor:
                h_contractor = str(pv.get("contractor") or "").strip()
            if not h_adm_date:
                h_adm_date = str(pv.get("admissionDate") or "").strip()

        if h_room and (
            is_companion_bed(h_room)
            or is_procedure_or_temporary_room(h_room)
            or is_excluded_from_inpatient_census(h_room, "", h_contractor, "", h_name)
        ):
            continue

        dk = _build_local_vip_dedup_key("disc", h_mrn, h_name)
        if dk and dk not in seen_disc_keys:
            seen_disc_keys.add(dk)
            discharges.append({
                "name": h_name,
                "room": h_room,
                "mrn": h_mrn,
                "contractor": h_contractor,
                "dischargeType": "auto",
                "dischargeDate": today_cairo,
                "admissionDate": h_adm_date,
                "source": "hmis_pending_discharge",
            })

    return admissions, discharges


def _build_local_vip_er_dedup_key(
    kind: str,
    episode_guid: str = "",
    mrn: str = "",
    name: str = "",
    date_str: str = "",
) -> str:
    """Episode-scoped local dedup key for ER VIP alerts (7-day rolling TTL)."""
    ep = str(episode_guid or "").strip().lower()
    if ep and ep not in ("null", "undefined"):
        return f"er_{kind}:ep:{ep}"
    clean_m = clean_mrn_str(str(mrn or ""))
    if clean_m.startswith("UNKNOWN-"):
        clean_m = ""
    norm_n = normalize_arabic_name(str(name or ""))
    ident = f"mrn:{clean_m}" if clean_m else (f"name:{norm_n}" if norm_n else "")
    if not ident:
        return ""
    d_part = str(date_str or "").strip()
    return f"er_{kind}:{ident}@{d_part}" if d_part else f"er_{kind}:{ident}"


def detect_fast_vip_er_admissions_and_discharges(
    er_beds: list[dict[str, Any]],
    prev_er_beds: Any,
    vip_cases_text: str,
    now_ms: Optional[int] = None,
    cairo_date_str: Optional[str] = None,
    hmis_snapshot_healthy: bool = True,
    ttl_ms: int = ROLLING_DEDUP_TTL_MS,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, dict[str, Any]]]:
    """Detects VIP ER admissions and discharges (FinancialDischarge or bed vacated only) from HMIS Nurse Portal."""
    cur_ms = int(now_ms if now_ms is not None else time.time() * 1000)
    cairo_dt = datetime.datetime.fromtimestamp(
        cur_ms / 1000.0, tz=datetime.timezone(datetime.timedelta(hours=2))
    )
    today_cairo = str(cairo_date_str or "").strip()
    if not today_cairo:
        today_cairo = cairo_dt.strftime("%Y-%m-%d")
    in_midnight_grace = (cairo_dt.hour == 0 and cairo_dt.minute <= 30)
    yesterday_cairo = ""
    if in_midnight_grace:
        try:
            yesterday_cairo = (
                datetime.date.fromisoformat(today_cairo) - datetime.timedelta(days=1)
            ).isoformat()
        except ValueError:
            yesterday_cairo = ""

    prev_map = _prune_or_sightings(prev_er_beds, now_ms=cur_ms, ttl_ms=ttl_ms)
    curr_map: dict[str, dict[str, Any]] = {}
    er_admissions: list[dict[str, Any]] = []
    er_discharges: list[dict[str, Any]] = []
    seen_disc_keys: set[str] = set()

    for b in er_beds or []:
        if not isinstance(b, dict):
            continue
        bed_name = str(b.get("bed") or "").strip()
        if is_companion_bed(bed_name):
            continue
        name = str(b.get("name") or b.get("name_en") or "").strip()
        if not name:
            continue
        ep_guid = str(b.get("episodeGuid") or "").strip()
        mrn = clean_mrn_str(str(b.get("mrn") or ""))
        if mrn.startswith("UNKNOWN-"):
            mrn = ""
        status = str(b.get("admissionStatus") or "").strip()
        physician = str(b.get("physician") or "").strip()
        contractor = str(b.get("contractor") or "").strip()
        adm_date = str(b.get("admission_date") or b.get("admissionDate") or "").strip()

        ep_key = f"ep:{ep_guid.lower()}" if ep_guid else (f"mrn:{mrn}" if mrn else f"name:{normalize_arabic_name(name)}")
        if not ep_key or ep_key == "name:":
            continue

        entry = {
            "episodeGuid": ep_guid,
            "mrn": mrn,
            "name": name,
            "room": "ER",
            "bed": bed_name,
            "physician": physician,
            "contractor": contractor,
            "admissionDate": adm_date,
            "admissionStatus": status,
            "seenAt": cur_ms,
        }
        curr_map[ep_key] = entry

        if not vip_cases_text or not vip_cases_text.strip() or not is_local_vip_candidate(name, vip_cases_text):
            continue

        if status == HMIS_PENDING_STATUS:
            dk = _build_local_vip_er_dedup_key("disc", ep_guid, mrn, name, today_cairo)
            if dk and dk not in seen_disc_keys:
                seen_disc_keys.add(dk)
                er_discharges.append({
                    "name": name,
                    "room": "ER",
                    "mrn": mrn,
                    "episodeGuid": ep_guid,
                    "contractor": contractor,
                    "admissionDate": adm_date,
                    "dischargeDate": today_cairo,
                    "source": "hmis_er_financial_discharge",
                })
            curr_map.pop(ep_key, None)
            continue

        if prev_map and ep_key not in prev_map and status != "MedicalDischarge":
            er_admissions.append({
                "name": name,
                "room": "ER",
                "mrn": mrn,
                "episodeGuid": ep_guid,
                "physician": physician,
                "contractor": contractor,
                "admissionDate": adm_date or today_cairo,
            })

    if prev_map and hmis_snapshot_healthy and vip_cases_text and vip_cases_text.strip():
        for pk, pv in prev_map.items():
            p_name = str(pv.get("name") or "").strip()
            if not p_name or not is_local_vip_candidate(p_name, vip_cases_text):
                continue
            p_ep = str(pv.get("episodeGuid") or "").strip()
            p_mrn = clean_mrn_str(str(pv.get("mrn") or ""))
            if p_mrn.startswith("UNKNOWN-"):
                p_mrn = ""
            still_present = pk in curr_map or (
                p_ep and any(str(cv.get("episodeGuid") or "").strip().lower() == p_ep.lower() for cv in curr_map.values())
            )
            if still_present:
                continue
            dk = _build_local_vip_er_dedup_key("disc", p_ep, p_mrn, p_name, today_cairo)
            if dk and dk not in seen_disc_keys:
                seen_disc_keys.add(dk)
                er_discharges.append({
                    "name": p_name,
                    "room": "ER",
                    "mrn": p_mrn,
                    "episodeGuid": p_ep,
                    "contractor": str(pv.get("contractor") or "").strip(),
                    "admissionDate": str(pv.get("admissionDate") or "").strip(),
                    "dischargeDate": today_cairo,
                    "source": "hmis_er_bed_vacated",
                })

    return er_admissions, er_discharges, curr_map


def prune_rolling_dedup_map(
    raw_map: Any,
    legacy_keys: Any = None,
    now_ms: Optional[int] = None,
    ttl_ms: int = ROLLING_DEDUP_TTL_MS,
) -> dict[str, int]:
    """Merges a legacy key list with a timestamp map and prunes entries older than ttl_ms (24h)."""
    cur_ms = int(now_ms if now_ms is not None else time.time() * 1000)
    cutoff = cur_ms - max(0, int(ttl_ms))
    result: dict[str, int] = {}

    if isinstance(raw_map, dict):
        for k, v in raw_map.items():
            key = str(k or "").strip()
            if not key:
                continue
            try:
                ts = int(float(v))
            except (TypeError, ValueError):
                continue
            if ts >= cutoff:
                result[key] = ts

    if isinstance(legacy_keys, list):
        for raw_k in legacy_keys:
            key = str(raw_k or "").strip()
            if key and key not in result:
                result[key] = cur_ms

    return result


def get_or_transfer_events_urls() -> list[str]:
    """Returns ordered Primary + Mirror OR-to-Room transfer event endpoint URLs."""
    explicit = os.getenv("OR_TRANSFER_EVENTS_URL", "").strip()
    if explicit:
        urls = [u.strip() for u in explicit.split(",") if u.strip()]
        if urls:
            return urls
    return [f"{base}/api/whatsapp/or-transfer-events" for base in get_app_base_urls()]


def is_cath_lab_bed(bed_str: str) -> bool:
    """Returns True if a bed belongs to Cath Lab."""
    if not bed_str:
        return False
    b_low = str(bed_str).strip().lower()
    return any(kw in b_low for kw in ("cath lab", "cathlab", "قسطرة", "قسطره"))


def is_endoscopy_bed(bed_str: str) -> bool:
    """Returns True if a bed belongs to Endoscopy."""
    if not bed_str:
        return False
    b_low = str(bed_str).strip().lower()
    return any(kw in b_low for kw in ("endoscopy", "منظار", "مناظير"))


def is_or_or_recovery_bed(bed_str: str) -> bool:
    """Returns True if a bed belongs to Operating Room or Recovery/PACU (excluding Cath Lab & Endoscopy)."""
    if not bed_str:
        return False
    if is_cath_lab_bed(bed_str) or is_endoscopy_bed(bed_str):
        return False
    if is_operating_room_bed(bed_str):
        return True
    b_low = str(bed_str).strip().lower()
    return any(kw in b_low for kw in ("operation room", "recovery", "pacu", "إفاقة", "افاقة", "افاقه", "إفاقه"))


def classify_procedure_unit(bed_str: str) -> str:
    """Classifies a procedure bed as 'CATH_LAB', 'ENDOSCOPY', 'OR', or ''."""
    if not bed_str:
        return ""
    if is_cath_lab_bed(bed_str):
        return "CATH_LAB"
    if is_endoscopy_bed(bed_str):
        return "ENDOSCOPY"
    if is_or_or_recovery_bed(bed_str):
        return "OR"
    return ""


def is_tracked_procedure_unit_bed(bed_str: str) -> bool:
    """Returns True for OR, Recovery/PACU, Cath Lab, or Endoscopy beds."""
    return bool(classify_procedure_unit(bed_str))


def is_sicu_bed(bed_str: str) -> bool:
    """Returns True if a bed belongs to Surgical ICU (SICU)."""
    if not bed_str:
        return False
    return bool(re.search(r"\bsicu\b", str(bed_str).strip().lower()))


def classify_icu_escalation_unit(bed_str: str) -> str:
    """Classifies destination bed for Room/SICU -> ICU escalation alerts.

    Allowed: 'VIP ICU', 'GICU', 'VIP CCU', 'CCU', 'NICU', 'PICU'.
    Returns '' for SICU, companions, procedure units, and ordinary ward rooms.
    """
    raw = str(bed_str or "").strip()
    if not raw or is_companion_bed(raw) or is_tracked_procedure_unit_bed(raw):
        return ""
    if is_sicu_bed(raw):
        return ""
    low = raw.lower()
    has_vip = bool(re.search(r"\bvip\b", low))
    if re.search(r"\bnicu\b", low) or "حضانة" in low or "حضانه" in low:
        return "NICU"
    if re.search(r"\bpicu\b", low):
        return "PICU"
    if re.search(r"\bccu\b", low):
        return "VIP CCU" if has_vip else "CCU"
    if re.search(r"\bgicu\b", low) or re.search(r"\bicu\b", low) or "عناية" in low or "عنايه" in low:
        return "VIP ICU" if has_vip else "GICU"
    return ""


def is_eligible_room_to_icu_source(from_room: str, to_unit: str) -> bool:
    """Validates source bed for Room/SICU -> ICU escalation."""
    raw = str(from_room or "").strip()
    if not raw or not to_unit:
        return False
    if is_companion_bed(raw) or is_tracked_procedure_unit_bed(raw):
        return False
    low = raw.lower()
    if (
        RE_ER_ROOM.search(raw)
        or low.startswith(("er ", "er-"))
        or "emergency" in low
        or "طوارئ" in low
        or "dialysis" in low
        or "diyalsis" in low
        or "323" in low
        or "daycase" in low
        or "day case" in low
        or "homecare" in low
        or "home care" in low
        or "wellbaby" in low
        or "well baby" in low
        or "well-baby" in low
    ):
        return False
    if is_sicu_bed(raw):
        return to_unit in ("VIP ICU", "GICU", "VIP CCU", "CCU")
    if classify_icu_escalation_unit(raw):
        return False
    return True


def detect_room_to_icu_transfers(
    records: list[Any],
    prev_inpatient_rooms: Any,
    prev_sightings: Any,
    now_ms: Optional[int] = None,
    ttl_ms: int = ROLLING_DEDUP_TTL_MS,
) -> list[dict[str, Any]]:
    """Immediate (first 3-min poll) detector for Ordinary Room / SICU -> ICU/CCU/NICU/PICU escalations."""
    cur_ms = int(now_ms if now_ms is not None else time.time() * 1000)
    prev_inp = _prune_or_sightings(prev_inpatient_rooms, now_ms=cur_ms, ttl_ms=ttl_ms)
    if not prev_inp:
        return []
    or_map = _prune_or_sightings(prev_sightings, now_ms=cur_ms, ttl_ms=ttl_ms)
    or_names = [str(v.get("name") or "").strip() for v in or_map.values() if str(v.get("name") or "").strip()]

    curr_beds_by_key: dict[str, set[str]] = {}
    curr_proc_keys: set[str] = set()
    for rec in records or []:
        bed = clean_room_str(getattr(rec, "bed", "") or "")
        name = str(getattr(rec, "name", "") or "").strip()
        if not bed or not name or is_companion_bed(bed):
            continue
        clean_m = clean_mrn_str(getattr(rec, "clean_mrn", "") or getattr(rec, "mrn", "") or "")
        if clean_m.startswith("UNKNOWN-"):
            clean_m = ""
        norm_n = normalize_arabic_name(name)
        p_key = f"mrn:{clean_m}" if clean_m else f"name:{norm_n}"
        if not p_key or p_key == "name:":
            continue
        if is_tracked_procedure_unit_bed(bed):
            curr_proc_keys.add(p_key)
        curr_beds_by_key.setdefault(p_key, set()).add(normalize_room(bed).lower())

    transfers: list[dict[str, Any]] = []
    seen_keys: set[str] = set()
    for rec in records or []:
        bed = clean_room_str(getattr(rec, "bed", "") or "")
        name = str(getattr(rec, "name", "") or "").strip()
        if not bed or not name or is_companion_bed(bed):
            continue
        to_unit = classify_icu_escalation_unit(bed)
        if not to_unit:
            continue
        clean_m = clean_mrn_str(getattr(rec, "clean_mrn", "") or getattr(rec, "mrn", "") or "")
        if clean_m.startswith("UNKNOWN-"):
            clean_m = ""
        norm_n = normalize_arabic_name(name)
        p_key = f"mrn:{clean_m}" if clean_m else f"name:{norm_n}"
        if not p_key or p_key == "name:" or p_key in seen_keys:
            continue

        if p_key in curr_proc_keys or p_key in or_map or any(is_name_match(name, on) for on in or_names):
            continue

        prev_info = prev_inp.get(p_key)
        if prev_info is None and name:
            for pv in prev_inp.values():
                pv_m = clean_mrn_str(str(pv.get("mrn") or ""))
                if pv_m.startswith("UNKNOWN-"):
                    pv_m = ""
                if clean_m and pv_m and clean_m != pv_m:
                    continue
                if is_name_match(name, str(pv.get("name") or "")):
                    prev_info = pv
                    break
        if not isinstance(prev_info, dict):
            continue

        prev_room = clean_room_str(str(prev_info.get("room") or ""))
        if not is_eligible_room_to_icu_source(prev_room, to_unit):
            continue

        norm_prev = normalize_room(prev_room).lower()
        if norm_prev and norm_prev in curr_beds_by_key.get(p_key, set()):
            continue

        seen_keys.add(p_key)
        transfers.append({
            "name": name,
            "mrn": clean_m or str(getattr(rec, "mrn", "") or ""),
            "fromRoom": prev_room,
            "toRoom": bed,
            "roomType": "ICU",
            "direction": "room_to_icu",
            "physician": str(getattr(rec, "physician", "") or prev_info.get("physician") or "").strip(),
            "contractor": str(getattr(rec, "contractor", "") or prev_info.get("contractor") or "").strip(),
        })

    return transfers


def classify_or_destination_room(room_str: str) -> str:
    """Classifies an inpatient room as 'ICU' or 'Ordinary Room'."""
    r = str(room_str or "").strip().lower()
    if any(kw in r for kw in ("icu", "ccu", "nicu", "picu", "sicu", "عناية", "عنايه", "حضانة", "حضانه")):
        return "ICU"
    return "Ordinary Room"


def _prune_or_sightings(
    raw_sightings: Any,
    now_ms: Optional[int] = None,
    ttl_ms: int = ROLLING_DEDUP_TTL_MS,
) -> dict[str, dict[str, Any]]:
    cur_ms = int(now_ms if now_ms is not None else time.time() * 1000)
    cutoff = cur_ms - max(0, int(ttl_ms))
    pruned: dict[str, dict[str, Any]] = {}
    if isinstance(raw_sightings, dict):
        for k, v in raw_sightings.items():
            if not isinstance(v, dict):
                continue
            try:
                seen_at = int(float(v.get("seenAt", 0)))
            except (TypeError, ValueError):
                seen_at = 0
            if seen_at >= cutoff and str(v.get("name") or "").strip():
                pruned[str(k)] = dict(v)
    return pruned


def detect_or_to_room_transfers(
    records: list[Any],
    prev_sightings: Any,
    now_ms: Optional[int] = None,
    ttl_ms: int = ROLLING_DEDUP_TTL_MS,
    prev_inpatient_rooms: Any = None,
    min_missing_polls: int = 1,
    min_same_room_dwell_ms: int = SAME_ROOM_OR_MIN_DWELL_MS,
) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    """Read-only side-channel detector for patients moving from OR/Recovery to an Ordinary Room or ICU.

    Includes consecutive-poll confirmation (`min_missing_polls`) and a same-room bounce-back guard
    (`min_same_room_dwell_ms`) so brief HMIS pre-assignment flickers never fire false return alerts.
    Does not mutate records, census, or cumulative_transfers.
    """
    cur_ms = int(now_ms if now_ms is not None else time.time() * 1000)
    req_missing = max(1, int(min_missing_polls))
    req_same_room_dwell = max(0, int(min_same_room_dwell_ms))
    sightings = _prune_or_sightings(prev_sightings, now_ms=cur_ms, ttl_ms=ttl_ms)
    prev_inp_map = _prune_or_sightings(prev_inpatient_rooms, now_ms=cur_ms, ttl_ms=ttl_ms)

    current_or_keys: set[str] = set()
    current_or_names: list[str] = []
    current_inpatient_by_key: dict[str, Any] = {}

    # First pass: collect current inpatient beds so we know when a procedure sighting is simultaneous
    for rec in records or []:
        bed = clean_room_str(getattr(rec, "bed", "") or "")
        name = str(getattr(rec, "name", "") or "").strip()
        if not bed or not name or is_tracked_procedure_unit_bed(bed) or is_companion_bed(bed):
            continue
        clean_m = clean_mrn_str(getattr(rec, "clean_mrn", "") or getattr(rec, "mrn", "") or "")
        if clean_m.startswith("UNKNOWN-"):
            clean_m = ""
        norm_n = normalize_arabic_name(name)
        p_key = f"mrn:{clean_m}" if clean_m else f"name:{norm_n}"
        if p_key and p_key != "name:":
            current_inpatient_by_key[p_key] = rec

    for rec in records or []:
        bed = clean_room_str(getattr(rec, "bed", "") or "")
        name = str(getattr(rec, "name", "") or "").strip()
        if not bed or not name:
            continue
        clean_m = clean_mrn_str(getattr(rec, "clean_mrn", "") or getattr(rec, "mrn", "") or "")
        if clean_m.startswith("UNKNOWN-"):
            clean_m = ""
        norm_n = normalize_arabic_name(name)
        p_key = f"mrn:{clean_m}" if clean_m else f"name:{norm_n}"
        if not p_key or p_key == "name:":
            continue

        if is_tracked_procedure_unit_bed(bed):
            current_or_keys.add(p_key)
            current_or_names.append(name)
            existing_entry = sightings.get(p_key)
            existing_room = str(existing_entry.get("orRoom") or "").strip() if isinstance(existing_entry, dict) else ""
            existing_unit = (
                str(existing_entry.get("procedureUnit") or "").strip().upper() or classify_procedure_unit(existing_room)
                if isinstance(existing_entry, dict)
                else ""
            )
            curr_unit = classify_procedure_unit(bed) or "OR"
            is_recovery_now = curr_unit == "OR" and not is_operating_room_bed(bed)
            preserve_primary = (
                isinstance(existing_entry, dict)
                and (existing_unit in ("CATH_LAB", "ENDOSCOPY") or is_operating_room_bed(existing_room))
                and (is_recovery_now or curr_unit == existing_unit)
            )
            preserved_or_room = existing_room if preserve_primary else bed
            resolved_unit = existing_unit if (preserve_primary and existing_unit) else curr_unit
            prev_orig_room = ""
            if isinstance(existing_entry, dict) and str(existing_entry.get("fromInpatientRoom") or "").strip():
                prev_orig_room = str(existing_entry.get("fromInpatientRoom") or "").strip()
            elif p_key in prev_inp_map:
                prev_orig_room = clean_room_str(str(prev_inp_map[p_key].get("room") or ""))
            elif p_key in current_inpatient_by_key:
                prev_orig_room = clean_room_str(getattr(current_inpatient_by_key[p_key], "bed", "") or "")

            has_sim_inp = p_key in current_inpatient_by_key
            prev_first_seen = int(float(existing_entry.get("firstSeenAt", cur_ms))) if isinstance(existing_entry, dict) else cur_ms
            prev_confirm = int(float(existing_entry.get("confirmCount", 0))) if isinstance(existing_entry, dict) else 0
            prev_sim = bool(existing_entry.get("simultaneousInpatient", False)) if isinstance(existing_entry, dict) else has_sim_inp

            sightings[p_key] = {
                "name": name,
                "mrn": clean_m or str(getattr(rec, "mrn", "") or ""),
                "orRoom": preserved_or_room or bed,
                "procedureUnit": resolved_unit,
                "seenAt": cur_ms,
                "firstSeenAt": prev_first_seen,
                "confirmCount": prev_confirm + 1,
                "fromInpatientRoom": prev_orig_room,
                "missingPolls": 0,
                "simultaneousInpatient": (prev_sim and has_sim_inp) if isinstance(existing_entry, dict) else has_sim_inp,
                "physician": str(getattr(rec, "physician", "") or "").strip(),
                "contractor": str(getattr(rec, "contractor", "") or "").strip(),
            }
            continue

    transfers: list[dict[str, Any]] = []
    keys_to_remove: list[str] = []

    for s_key, s_info in list(sightings.items()):
        s_name = str(s_info.get("name") or "").strip()
        s_mrn = clean_mrn_str(s_info.get("mrn") or "")
        if s_mrn.startswith("UNKNOWN-"):
            s_mrn = ""

        # Still occupying an OR or Recovery bed — wait until they leave OR/Recovery
        still_in_or = (s_key in current_or_keys) or any(is_name_match(s_name, on) for on in current_or_names)
        if still_in_or:
            continue

        matched_rec = current_inpatient_by_key.get(s_key)
        if matched_rec is None and s_name:
            for rec in current_inpatient_by_key.values():
                rec_m = clean_mrn_str(getattr(rec, "clean_mrn", "") or "")
                if s_mrn and rec_m and s_mrn != rec_m:
                    continue
                if is_name_match(s_name, getattr(rec, "name", "")):
                    matched_rec = rec
                    break

        if matched_rec is not None:
            next_missing = int(float(s_info.get("missingPolls", 0))) + 1
            if next_missing < req_missing:
                updated_entry = dict(s_info)
                updated_entry["missingPolls"] = next_missing
                sightings[s_key] = updated_entry
                continue

            dest_room = clean_room_str(getattr(matched_rec, "bed", "") or "")
            from_inp_room = clean_room_str(str(s_info.get("fromInpatientRoom") or ""))
            first_seen_at = int(float(s_info.get("firstSeenAt", s_info.get("seenAt", cur_ms))))
            confirm_count = int(float(s_info.get("confirmCount", 1)))
            dwell_ms = max(0, cur_ms - first_seen_at)

            # Same-room bounce-back guard: suppress noisy return to exact original room
            # if the OR sighting was brief (< req_same_room_dwell) and only seen once.
            norm_from_inp = normalize_room(from_inp_room).lower() if from_inp_room else ""
            norm_dest = normalize_room(dest_room).lower() if dest_room else ""
            if (
                norm_from_inp
                and norm_dest
                and norm_from_inp == norm_dest
                and req_same_room_dwell > 0
                and dwell_ms < req_same_room_dwell
                and confirm_count < 2
            ):
                keys_to_remove.append(s_key)
                continue

            from_proc_room = str(s_info.get("orRoom") or "").strip()
            proc_unit = str(s_info.get("procedureUnit") or "").strip().upper() or classify_procedure_unit(from_proc_room) or "OR"
            transfer_item: dict[str, Any] = {
                "name": str(getattr(matched_rec, "name", "") or s_name).strip(),
                "mrn": str(getattr(matched_rec, "clean_mrn", "") or getattr(matched_rec, "mrn", "") or s_mrn).strip(),
                "fromRoom": from_proc_room or ("Cath Lab" if proc_unit == "CATH_LAB" else "Endoscopy" if proc_unit == "ENDOSCOPY" else "OR"),
                "toRoom": dest_room,
                "roomType": classify_or_destination_room(dest_room),
                "direction": "or_to_room",
                "physician": str(getattr(matched_rec, "physician", "") or s_info.get("physician") or "").strip(),
                "contractor": str(getattr(matched_rec, "contractor", "") or s_info.get("contractor") or "").strip(),
            }
            if proc_unit in ("CATH_LAB", "ENDOSCOPY"):
                transfer_item["procedureUnit"] = proc_unit
            transfers.append(transfer_item)
            keys_to_remove.append(s_key)

    for k in keys_to_remove:
        sightings.pop(k, None)

    return transfers, sightings


def _build_local_or_transfer_dedup_key(t: dict[str, Any]) -> str:
    """Local 24h dedup key matching server-side direction-scoped keys."""
    direction = str(t.get("direction") or "or_to_room").strip().lower()
    clean_m = clean_mrn_str(str(t.get("mrn") or ""))
    if clean_m.startswith("UNKNOWN-"):
        clean_m = ""
    norm_n = normalize_arabic_name(str(t.get("name") or ""))
    to_room = normalize_room(clean_room_str(str(t.get("toRoom") or ""))).lower()
    if not to_room:
        return ""
    ident = f"mrn:{clean_m}" if clean_m else f"name:{norm_n}"
    if not ident or ident == "name:":
        return ""
    if direction == "room_to_or":
        proc_unit = str(t.get("procedureUnit") or "").strip().upper() or classify_procedure_unit(str(t.get("toRoom") or ""))
        to_prefix = "to_cath_lab:" if proc_unit == "CATH_LAB" else ("to_endoscopy:" if proc_unit == "ENDOSCOPY" else "to_or:")
        return f"{to_prefix}{ident}->or:{to_room}"
    if direction == "room_to_icu":
        return f"room_to_icu:{ident}->icu:{to_room}"
    proc_unit = str(t.get("procedureUnit") or "").strip().upper() or classify_procedure_unit(str(t.get("fromRoom") or ""))
    unit_prefix = "cath_lab:" if proc_unit == "CATH_LAB" else ("endoscopy:" if proc_unit == "ENDOSCOPY" else "")
    return f"{unit_prefix}{ident}->room:{to_room}"


def detect_room_to_or_transfers(
    records: list[Any],
    prev_inpatient_rooms: Any,
    prev_sightings: Any,
    now_ms: Optional[int] = None,
    ttl_ms: int = ROLLING_DEDUP_TTL_MS,
    require_confirm_for_simultaneous: bool = True,
) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    """Read-only side-channel detector for patients moving FROM an inpatient room/ICU INTO OR/Recovery.

    Emits `direction='room_to_or'` candidates (the server sends WhatsApp only for VIP-marked cases).
    When `require_confirm_for_simultaneous=True`, patients holding BOTH an active inpatient bed and
    an OR bed in the same snapshot are deferred 1 poll so temporary HMIS pre-assignments don't alert.
    Does not mutate records, census, or cumulative_transfers.
    """
    cur_ms = int(now_ms if now_ms is not None else time.time() * 1000)
    inpatient_map = _prune_or_sightings(prev_inpatient_rooms, now_ms=cur_ms, ttl_ms=ttl_ms)
    existing_or = _prune_or_sightings(prev_sightings, now_ms=cur_ms, ttl_ms=ttl_ms)
    prev_or_keys = set(existing_or.keys())
    prev_or_names = [str(v.get("name") or "").strip() for v in existing_or.values() if str(v.get("name") or "").strip()]

    # Pre-scan current inpatient beds so we know if a procedure-unit row is simultaneous with an inpatient bed
    current_inpatient_keys: set[str] = set()
    current_inpatient_names: list[str] = []
    for rec in records or []:
        bed = clean_room_str(getattr(rec, "bed", "") or "")
        name = str(getattr(rec, "name", "") or "").strip()
        if not bed or not name or is_tracked_procedure_unit_bed(bed) or is_companion_bed(bed):
            continue
        clean_m = clean_mrn_str(getattr(rec, "clean_mrn", "") or getattr(rec, "mrn", "") or "")
        if clean_m.startswith("UNKNOWN-"):
            clean_m = ""
        norm_n = normalize_arabic_name(name)
        p_key = f"mrn:{clean_m}" if clean_m else f"name:{norm_n}"
        if p_key and p_key != "name:":
            current_inpatient_keys.add(p_key)
        current_inpatient_names.append(name)

    transfers: list[dict[str, Any]] = []
    seen_emitted: set[str] = set()

    for rec in records or []:
        bed = clean_room_str(getattr(rec, "bed", "") or "")
        name = str(getattr(rec, "name", "") or "").strip()
        if not bed or not name:
            continue
        clean_m = clean_mrn_str(getattr(rec, "clean_mrn", "") or getattr(rec, "mrn", "") or "")
        if clean_m.startswith("UNKNOWN-"):
            clean_m = ""
        norm_n = normalize_arabic_name(name)
        p_key = f"mrn:{clean_m}" if clean_m else f"name:{norm_n}"
        if not p_key or p_key == "name:":
            continue

        if is_tracked_procedure_unit_bed(bed):
            if p_key in seen_emitted:
                continue
            existing_sighting = existing_or.get(p_key)
            has_sim_inp = (p_key in current_inpatient_keys) or any(is_name_match(name, cn) for cn in current_inpatient_names)
            was_deferred_sim = bool(
                isinstance(existing_sighting, dict)
                and existing_sighting.get("simultaneousInpatient")
                and int(float(existing_sighting.get("confirmCount", 1))) >= 1
            )

            already_in_or = (p_key in prev_or_keys) or any(is_name_match(name, on) for on in prev_or_names)
            if already_in_or and not was_deferred_sim:
                continue

            if require_confirm_for_simultaneous and has_sim_inp and not was_deferred_sim:
                continue

            prev_info = inpatient_map.get(p_key)
            if prev_info is None and name:
                for pk, pv in inpatient_map.items():
                    pv_m = clean_mrn_str(str(pv.get("mrn") or ""))
                    if clean_m and pv_m and clean_m != pv_m:
                        continue
                    if is_name_match(name, str(pv.get("name") or "")):
                        prev_info = pv
                        break

            from_room = ""
            if prev_info is not None:
                from_room = clean_room_str(str(prev_info.get("room") or ""))
            elif isinstance(existing_sighting, dict):
                from_room = clean_room_str(str(existing_sighting.get("fromInpatientRoom") or ""))

            if from_room and not is_tracked_procedure_unit_bed(from_room) and not is_companion_bed(from_room):
                seen_emitted.add(p_key)
                proc_unit = classify_procedure_unit(bed) or "OR"
                transfers.append({
                    "name": name,
                    "mrn": clean_m or str(getattr(rec, "mrn", "") or (prev_info.get("mrn") if prev_info else "") or "").strip(),
                    "fromRoom": from_room,
                    "toRoom": bed,
                    "roomType": proc_unit,
                    "direction": "room_to_or",
                    "procedureUnit": proc_unit,
                    "physician": str(getattr(rec, "physician", "") or (prev_info.get("physician") if prev_info else "") or "").strip(),
                    "contractor": str(getattr(rec, "contractor", "") or (prev_info.get("contractor") if prev_info else "") or "").strip(),
                })
            continue

        if is_companion_bed(bed):
            continue

        inpatient_map[p_key] = {
            "name": name,
            "mrn": clean_m or str(getattr(rec, "mrn", "") or ""),
            "room": bed,
            "seenAt": cur_ms,
            "physician": str(getattr(rec, "physician", "") or "").strip(),
            "contractor": str(getattr(rec, "contractor", "") or "").strip(),
            "admissionDate": str(getattr(rec, "admission_date", "") or "").strip(),
        }

    return transfers, inpatient_map


def _prune_watcher_sent_map(raw_map: Any, now_ms: int) -> dict[str, int]:
    """Prunes local watcher dedup map using 7-day TTL for VIP stay alerts, 24-hour TTL for
    cross-midnight discharge cooldowns, and 6-hour TTL for OR transfers."""
    result: dict[str, int] = {}
    if not isinstance(raw_map, dict):
        return result
    vip_cutoff = now_ms - ROLLING_VIP_DEDUP_TTL_MS
    recent_disc_cutoff = now_ms - ROLLING_DEDUP_TTL_MS
    or_cutoff = now_ms - OR_TRANSFER_DEDUP_TTL_MS
    for k, v in raw_map.items():
        key = str(k or "").strip()
        if not key:
            continue
        try:
            ts = int(float(v))
        except (TypeError, ValueError):
            continue
        if key.startswith("vip_disc_recent:"):
            cutoff = recent_disc_cutoff
        elif key.startswith(("vip_adm:", "vip_disc:", "er_adm:", "er_disc:")):
            cutoff = vip_cutoff
        else:
            cutoff = or_cutoff
        if ts >= cutoff:
            result[key] = ts
    return result


def load_local_or_watcher_state(state_file: str = OR_TRANSFER_WATCHER_STATE_FILE) -> None:
    """Hydrates local OR/inpatient sightings, cached VIP list, and rolling sent dedup map from disk (0 cloud calls)."""
    global _or_watcher_state_loaded, _in_memory_vip_cases_text
    if _or_watcher_state_loaded:
        return
    _or_watcher_state_loaded = True
    try:
        if not state_file or not os.path.exists(state_file):
            return
        with open(state_file, "r", encoding="utf-8") as fh:
            raw = json.load(fh)
        if not isinstance(raw, dict):
            return
        now_ms = int(time.time() * 1000)
        _in_memory_or_sightings.update(_prune_or_sightings(raw.get("orSightings"), now_ms=now_ms))
        _in_memory_inpatient_rooms.update(_prune_or_sightings(raw.get("inpatientRooms"), now_ms=now_ms))
        _in_memory_er_beds.update(_prune_or_sightings(raw.get("erBeds"), now_ms=now_ms))
        _in_memory_or_watcher_sent_at.update(_prune_watcher_sent_map(raw.get("sentAt"), now_ms=now_ms))
        if isinstance(raw.get("vipCasesText"), str) and raw.get("vipCasesText").strip() and not _in_memory_vip_cases_text:
            _in_memory_vip_cases_text = raw["vipCasesText"]
    except Exception as exc:
        log(f"[OR Transfer Watcher] Non-fatal error loading local state: {exc}", level="warning")


def save_local_or_watcher_state(state_file: str = OR_TRANSFER_WATCHER_STATE_FILE) -> None:
    """Persists compact local OR/inpatient sightings, cached VIP list, and rolling dedup map to disk (atomic write)."""
    try:
        if not state_file:
            return
        now_ms = int(time.time() * 1000)
        payload = {
            "orSightings": _prune_or_sightings(_in_memory_or_sightings, now_ms=now_ms),
            "inpatientRooms": _prune_or_sightings(_in_memory_inpatient_rooms, now_ms=now_ms),
            "erBeds": _prune_or_sightings(_in_memory_er_beds, now_ms=now_ms),
            "sentAt": _prune_watcher_sent_map(_in_memory_or_watcher_sent_at, now_ms=now_ms),
            "vipCasesText": _in_memory_vip_cases_text,
            "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        }
        tmp_path = f"{state_file}.tmp"
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False)
        os.replace(tmp_path, state_file)
    except Exception as exc:
        log(f"[OR Transfer Watcher] Non-fatal error saving local state: {exc}", level="warning")


def parse_lightweight_or_watcher_records(df: Any) -> list[Any]:
    """Extracts minimal patient bed records from a Power BI occupancy DataFrame for fast Room <-> OR diffing."""
    if df is None or getattr(df, "empty", True):
        return []

    header_row_idx = 0
    for r_idx in range(min(10, len(df))):
        row_strs = [
            str(x).lower().strip()
            for x in df.iloc[r_idx].values
            if pd.notna(x)
            and 0 < len(str(x).strip()) <= 35
            and "\n" not in str(x)
            and not re.match(r"^(bed|room|غرفة|سرير)\s*\d+", str(x).strip(), re.IGNORECASE)
        ]
        match_cnt = sum(1 for s in row_strs if any(k in s for k in [
            "bed", "room", "patient", "name", "mrn", "admission", "invoice", "remaining", "handover", "los"
        ]))
        if match_cnt >= 2:
            header_row_idx = r_idx
            break

    header_row: dict[Any, Any] = df.iloc[header_row_idx].to_dict()
    col_map: dict[str, str] = {}
    for col_key, header_val in header_row.items():
        if pd.notna(header_val):
            h_str = str(header_val).strip()
            if not h_str or len(h_str) > 40 or "\n" in h_str:
                continue
            col_map[h_str] = col_key
            col_map[h_str.lower()] = col_key
            clean_h = re.sub(r"[^a-z0-9\u0600-\u06FF]", "", h_str.lower())
            if clean_h:
                col_map[clean_h] = col_key

    def _get(row: dict[str, Any], names: list[str]) -> str:
        for nm in names:
            if nm.lower().startswith("unnamed:"):
                continue
            key = col_map.get(nm) or col_map.get(nm.lower())
            if not key:
                clean_n = re.sub(r"[^a-z0-9\u0600-\u06FF]", "", nm.lower())
                key = col_map.get(clean_n)
            if key is not None:
                val = row.get(key)
                return str(val).strip() if pd.notna(val) else ""
            if nm in row and pd.notna(row.get(nm)):
                return str(row.get(nm)).strip()
        for nm in names:
            if nm in row and pd.notna(row.get(nm)):
                return str(row.get(nm)).strip()
        return ""

    records: list[Any] = []
    for row in df.iloc[header_row_idx + 1:].to_dict(orient="records"):
        bed = clean_room_str(_get(row, ["Bed#", "Bed", "Room", "Room Number", "Bed No", "الغرفة", "Unnamed: 1"]))
        name = _get(row, ["Patient Name", "Patient", "Name", "المريض", "Unnamed: 3", "Unnamed: 2"])
        mrn = _get(row, ["MRN", "Medical Record", "File No", "Patient ID", "Unnamed: 2", "Unnamed: 3"])
        if not bed or not name or name.isdigit():
            continue
        if bed.lower() in ("bed", "bed#", "room", "الغرفة", "غرفة", "unnamed: 1"):
            continue
        if name.lower() in ("patient", "patient name", "المريض", "name", "total", "applied filters:"):
            continue
        clean_m = clean_mrn_str(mrn)
        if clean_m.startswith("UNKNOWN-"):
            clean_m = ""
        physician = _get(row, ["Treating Physician", "TreatingPhysicianName", "Physician", "Doctor", "Unnamed: 22", "Unnamed: 14"])
        contractor = _get(row, ["Contractor", "ContractorName", "Company", "Insurance", "Unnamed: 12", "Unnamed: 6"])
        raw_adm_date = _get(row, ["Admission Date", "Adm Date", "Entry Date", "Date", "No filters applied", "Unnamed: 0"])
        admission_date = clean_date(raw_adm_date) if raw_adm_date else ""
        records.append(SimpleNamespace(
            name=name,
            bed=bed,
            mrn=clean_m or mrn,
            clean_mrn=clean_m,
            physician=physician,
            contractor=contractor,
            admission_date=admission_date or "",
        ))
    return records


def run_fast_or_transfer_watcher(
    fetch_df_fn: Optional[Any] = None,
    dispatch_fn: Optional[Any] = None,
    fetch_hmis_pending_fn: Optional[Any] = None,
    fetch_hmis_er_beds_fn: Optional[Any] = None,
    dispatch_vip_fn: Optional[Any] = None,
    now_ms: Optional[int] = None,
    state_file: str = OR_TRANSFER_WATCHER_STATE_FILE,
) -> list[dict[str, Any]]:
    """Lightweight local Power BI + HMIS watcher (every 3 min) for Room <-> OR movements & VIP Admissions/Discharges.

    Performs ZERO Supabase reads/writes and ZERO Vercel calls when no movement or VIP admission/discharge occurred.
    Only dispatches to Vercel when 1+ new transition or VIP event is detected.
    """
    global _or_watcher_busy
    if _or_watcher_busy or not OR_TRANSFER_WHATSAPP_ENABLED or not OR_TRANSFER_FAST_WATCHER_ENABLED:
        return []
    if _is_paused and fetch_df_fn is None:
        return []

    _or_watcher_busy = True
    try:
        load_local_or_watcher_state(state_file=state_file)
        cur_ms = int(now_ms if now_ms is not None else time.time() * 1000)

        if fetch_df_fn is not None:
            df = fetch_df_fn()
        else:
            auth = HttpNtlmAuth(POWERBI_USER, POWERBI_PASS) if POWERBI_USER else None
            active_model_id, exploration_data = get_powerbi_model_info(auth=auth)
            current_payload = build_powerbi_payload(active_model_id)
            try:
                response = requests.post(
                    POWERBI_EXPORT_URL,
                    json=current_payload,
                    auth=auth,
                    timeout=(10, min(30, POWERBI_TIMEOUT)),
                )
                response.raise_for_status()
            except Exception:
                fallback_payload = build_fallback_visual_payload(active_model_id, exploration_data)
                if not fallback_payload:
                    return []
                response = requests.post(
                    POWERBI_EXPORT_URL,
                    json=fallback_payload,
                    auth=auth,
                    timeout=(10, min(30, POWERBI_TIMEOUT)),
                )
                response.raise_for_status()
            df = pd.read_excel(io.BytesIO(response.content))

        records = parse_lightweight_or_watcher_records(df)
        if not records:
            return []

        # Lightweight 3-min VIP list refresh (40B updated_at check; only downloads if changed)
        if fetch_df_fn is None:
            _refresh_vip_cases_text_if_changed()

        prev_inpatient_snapshot = dict(_in_memory_inpatient_rooms)
        prev_or_snapshot = dict(_in_memory_or_sightings)

        room_to_or, updated_inpatient = detect_room_to_or_transfers(
            records=records,
            prev_inpatient_rooms=prev_inpatient_snapshot,
            prev_sightings=prev_or_snapshot,
            now_ms=cur_ms,
        )
        or_to_room, updated_sightings = detect_or_to_room_transfers(
            records=records,
            prev_sightings=prev_or_snapshot,
            now_ms=cur_ms,
            prev_inpatient_rooms=prev_inpatient_snapshot,
            min_missing_polls=2,
            min_same_room_dwell_ms=SAME_ROOM_OR_MIN_DWELL_MS,
        )

        # Bonus optimization: when local VIP list is cached, only dispatch Room->OR for VIP patients
        if _in_memory_vip_cases_text.strip():
            room_to_or = [t for t in room_to_or if is_local_vip_candidate(str(t.get("name") or ""), _in_memory_vip_cases_text)]

        # Immediate (first 3-min poll) Ordinary Room / SICU -> ICU/CCU/NICU/PICU escalations
        room_to_icu = detect_room_to_icu_transfers(
            records=records,
            prev_inpatient_rooms=prev_inpatient_snapshot,
            prev_sightings=prev_or_snapshot,
            now_ms=cur_ms,
        )

        # VIP Admissions & Discharges (Inpatient Power BI + non-ER HMIS pending, AND separate ER HMIS episodes)
        vip_admissions: list[dict[str, Any]] = []
        vip_discharges: list[dict[str, Any]] = []
        vip_er_admissions: list[dict[str, Any]] = []
        vip_er_discharges: list[dict[str, Any]] = []
        updated_er_beds: dict[str, dict[str, Any]] = dict(_in_memory_er_beds)
        if _in_memory_vip_cases_text.strip():
            hmis_pending: list[dict[str, str]] = []
            hmis_er_beds: list[dict[str, Any]] = []
            hmis_er_healthy = False
            if fetch_hmis_pending_fn is not None or fetch_hmis_er_beds_fn is not None:
                if fetch_hmis_pending_fn is not None:
                    try:
                        hmis_pending = fetch_hmis_pending_fn() or []
                    except Exception as hmis_err:
                        log(f"[OR Transfer Watcher] Non-fatal HMIS pending fetch error: {hmis_err}", level="warning")
                if fetch_hmis_er_beds_fn is not None:
                    try:
                        hmis_er_beds = fetch_hmis_er_beds_fn() or []
                        hmis_er_healthy = True
                    except Exception as er_err:
                        log(f"[OR Transfer Watcher] Non-fatal HMIS ER beds fetch error: {er_err}", level="warning")
            elif HMIS_PENDING_ENABLED and fetch_df_fn is None:
                try:
                    hmis_er_beds, hmis_pending, hmis_er_healthy = fetch_hmis_nurse_beds_and_pending()
                except Exception as hmis_err:
                    log(f"[OR Transfer Watcher] Non-fatal HMIS nurse beds fetch error: {hmis_err}", level="warning")

            vip_admissions, vip_discharges = detect_fast_vip_admissions_and_discharges(
                records=records,
                prev_inpatient_rooms=prev_inpatient_snapshot,
                prev_sightings=prev_or_snapshot,
                vip_cases_text=_in_memory_vip_cases_text,
                hmis_pending_cases=hmis_pending,
                now_ms=cur_ms,
            )

            if hmis_er_healthy:
                vip_er_admissions, vip_er_discharges, updated_er_beds = detect_fast_vip_er_admissions_and_discharges(
                    er_beds=hmis_er_beds,
                    prev_er_beds=_in_memory_er_beds,
                    vip_cases_text=_in_memory_vip_cases_text,
                    now_ms=cur_ms,
                    hmis_snapshot_healthy=hmis_er_healthy,
                )

        # Evict confirmed Power BI drop discharges from updated_inpatient so discharged VIPs
        # do not remain in _in_memory_inpatient_rooms for 24h and re-trigger across midnight.
        for d in vip_discharges:
            if d.get("source") == "powerbi_fast_watcher":
                dm = clean_mrn_str(str(d.get("mrn") or ""))
                if dm.startswith("UNKNOWN-"):
                    dm = ""
                evict_key = f"mrn:{dm}" if dm else f"name:{normalize_arabic_name(str(d.get('name') or ''))}"
                if evict_key and evict_key != "name:":
                    updated_inpatient.pop(evict_key, None)

        _in_memory_or_sightings.clear()
        _in_memory_or_sightings.update(updated_sightings)
        _in_memory_inpatient_rooms.clear()
        _in_memory_inpatient_rooms.update(updated_inpatient)
        _in_memory_er_beds.clear()
        _in_memory_er_beds.update(updated_er_beds)

        pruned_sent = _prune_watcher_sent_map(_in_memory_or_watcher_sent_at, now_ms=cur_ms)
        _in_memory_or_watcher_sent_at.clear()
        _in_memory_or_watcher_sent_at.update(pruned_sent)

        candidates = room_to_or + or_to_room + room_to_icu
        fresh = [
            t for t in candidates
            if _build_local_or_transfer_dedup_key(t)
            and _build_local_or_transfer_dedup_key(t) not in _in_memory_or_watcher_sent_at
        ]

        if fresh:
            log(f"[OR Transfer Watcher] Detected {len(fresh)} Room<->OR movement(s) on 3-min local poll; dispatching to Vercel...")
            sender = dispatch_fn or dispatch_or_transfer_events_to_vercel
            ok = sender(transfers=fresh)
            if ok:
                for t in fresh:
                    dk = _build_local_or_transfer_dedup_key(t)
                    if dk:
                        _in_memory_or_watcher_sent_at[dk] = cur_ms

        today_cairo_watcher = datetime.datetime.fromtimestamp(
            cur_ms / 1000.0, tz=datetime.timezone(datetime.timedelta(hours=2))
        ).strftime("%Y-%m-%d")

        fresh_vip_adm = [
            a for a in vip_admissions
            if _build_local_vip_dedup_key("adm", str(a.get("mrn") or ""), str(a.get("name") or ""), str(a.get("date") or today_cairo_watcher))
            and _build_local_vip_dedup_key("adm", str(a.get("mrn") or ""), str(a.get("name") or ""), str(a.get("date") or today_cairo_watcher)) not in _in_memory_or_watcher_sent_at
        ]
        fresh_vip_disc = [
            d for d in vip_discharges
            if _build_local_vip_dedup_key("disc", str(d.get("mrn") or ""), str(d.get("name") or ""), str(d.get("dischargeDate") or today_cairo_watcher))
            and _build_local_vip_dedup_key("disc", str(d.get("mrn") or ""), str(d.get("name") or ""), str(d.get("dischargeDate") or today_cairo_watcher)) not in _in_memory_or_watcher_sent_at
            and not _has_recent_local_vip_discharge(
                _in_memory_or_watcher_sent_at,
                str(d.get("mrn") or ""),
                str(d.get("name") or ""),
                cur_ms,
                str(d.get("admissionDate") or ""),
            )
        ]

        fresh_vip_er_adm = [
            a for a in vip_er_admissions
            if _build_local_vip_er_dedup_key("adm", str(a.get("episodeGuid") or ""), str(a.get("mrn") or ""), str(a.get("name") or ""), str(a.get("admissionDate") or today_cairo_watcher))
            and _build_local_vip_er_dedup_key("adm", str(a.get("episodeGuid") or ""), str(a.get("mrn") or ""), str(a.get("name") or ""), str(a.get("admissionDate") or today_cairo_watcher)) not in _in_memory_or_watcher_sent_at
        ]
        fresh_vip_er_disc = [
            d for d in vip_er_discharges
            if _build_local_vip_er_dedup_key("disc", str(d.get("episodeGuid") or ""), str(d.get("mrn") or ""), str(d.get("name") or ""), str(d.get("dischargeDate") or today_cairo_watcher))
            and _build_local_vip_er_dedup_key("disc", str(d.get("episodeGuid") or ""), str(d.get("mrn") or ""), str(d.get("name") or ""), str(d.get("dischargeDate") or today_cairo_watcher)) not in _in_memory_or_watcher_sent_at
        ]

        if fresh_vip_adm or fresh_vip_disc or fresh_vip_er_adm or fresh_vip_er_disc:
            log(
                f"[OR Transfer Watcher] Detected inp={len(fresh_vip_adm)}/{len(fresh_vip_disc)}, "
                f"er={len(fresh_vip_er_adm)}/{len(fresh_vip_er_disc)} VIP event(s) "
                "on 3-min local poll; dispatching to Vercel..."
            )
            vip_sender = dispatch_vip_fn or dispatch_vip_sync_events_to_vercel
            if fresh_vip_er_adm or fresh_vip_er_disc:
                vip_ok = vip_sender(
                    discharges=fresh_vip_disc,
                    admissions=fresh_vip_adm,
                    er_admissions=fresh_vip_er_adm,
                    er_discharges=fresh_vip_er_disc,
                )
            else:
                vip_ok = vip_sender(discharges=fresh_vip_disc, admissions=fresh_vip_adm)
            if vip_ok:
                for a in fresh_vip_adm:
                    dk = _build_local_vip_dedup_key("adm", str(a.get("mrn") or ""), str(a.get("name") or ""), str(a.get("date") or today_cairo_watcher))
                    if dk:
                        _in_memory_or_watcher_sent_at[dk] = cur_ms
                for d in fresh_vip_disc:
                    dk = _build_local_vip_dedup_key("disc", str(d.get("mrn") or ""), str(d.get("name") or ""), str(d.get("dischargeDate") or today_cairo_watcher))
                    if dk:
                        _in_memory_or_watcher_sent_at[dk] = cur_ms
                    base_d = _build_local_vip_dedup_key("disc", str(d.get("mrn") or ""), str(d.get("name") or ""))
                    if base_d:
                        _in_memory_or_watcher_sent_at[f"vip_disc_recent:{base_d[len('vip_disc:'):]}"] = cur_ms
                for a in fresh_vip_er_adm:
                    dk = _build_local_vip_er_dedup_key("adm", str(a.get("episodeGuid") or ""), str(a.get("mrn") or ""), str(a.get("name") or ""), str(a.get("admissionDate") or today_cairo_watcher))
                    if dk:
                        _in_memory_or_watcher_sent_at[dk] = cur_ms
                for d in fresh_vip_er_disc:
                    dk = _build_local_vip_er_dedup_key("disc", str(d.get("episodeGuid") or ""), str(d.get("mrn") or ""), str(d.get("name") or ""), str(d.get("dischargeDate") or today_cairo_watcher))
                    if dk:
                        _in_memory_or_watcher_sent_at[dk] = cur_ms

        save_local_or_watcher_state(state_file=state_file)
        return fresh
    except Exception as exc:
        log(f"[OR Transfer Watcher] Non-fatal local poll error: {exc}", level="warning")
        return []
    finally:
        _or_watcher_busy = False


def dispatch_or_transfer_events_to_vercel(
    transfers: list[dict[str, Any]],
    post_fn: Optional[Any] = None,
    get_fn: Optional[Any] = None,
) -> bool:
    """Sends newly detected OR -> Ordinary Room / ICU transfers to exactly ONE healthy app node (non-fatal)."""
    global _last_synced_meta_updated_at
    if not transfers or not OR_TRANSFER_WHATSAPP_ENABLED:
        return True
    secret = (os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY") or SUPABASE_KEY or "").strip()
    if not secret:
        log("[OR Transfer Sync] Missing SUPABASE_KEY/SUPABASE_SERVICE_ROLE_KEY; skipping OR transfer dispatch.", level="warning")
        return False

    payload = {
        "transfers": [
            {
                "name": str(t.get("name") or ""),
                "mrn": str(t.get("mrn") or ""),
                "fromRoom": str(t.get("fromRoom") or "OR"),
                "toRoom": str(t.get("toRoom") or ""),
                "roomType": str(t.get("roomType") or classify_or_destination_room(str(t.get("toRoom") or ""))),
                "direction": str(t.get("direction") or "or_to_room"),
                **(
                    {"procedureUnit": str(t.get("procedureUnit")).strip().upper()}
                    if str(t.get("procedureUnit") or "").strip().upper() in ("CATH_LAB", "ENDOSCOPY")
                    else {}
                ),
                "physician": str(t.get("physician") or ""),
                "contractor": str(t.get("contractor") or ""),
            }
            for t in transfers
            if isinstance(t, dict) and t.get("name") and t.get("toRoom")
        ]
    }
    if not payload["transfers"]:
        return True

    candidate_urls = get_or_transfer_events_urls()
    raw_body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    ts_sec = int(time.time())
    signature = sign_vip_sync_events_payload(raw_body, ts_sec, secret)
    headers = {
        "Content-Type": "application/json",
        "X-VIP-Alert-Timestamp": str(ts_sec),
        "X-VIP-Alert-Signature": signature,
    }

    ordered_targets: list[tuple[str, str]] = []
    if len(candidate_urls) > 1:
        healthy_targets: list[tuple[str, str]] = []
        fallback_targets: list[tuple[str, str]] = []
        for endpoint_url in candidate_urls:
            base = endpoint_url.split("/api/")[0] if "/api/" in endpoint_url else endpoint_url
            ok, label = probe_app_node(base, get_fn=get_fn)
            if ok:
                healthy_targets.append((endpoint_url, label))
            else:
                fallback_targets.append((endpoint_url, label))
        ordered_targets = healthy_targets + fallback_targets
    else:
        ordered_targets = [(candidate_urls[0], "primary")]

    sender = post_fn or requests.post
    for idx, (url, node_label) in enumerate(ordered_targets):
        try:
            res = sender(url, data=raw_body.encode("utf-8"), headers=headers, timeout=15)
            status = getattr(res, "status_code", 0)
            if status == 200:
                body = res.json() if hasattr(res, "json") else {}
                if isinstance(body, dict):
                    sent_t = int(body.get("sentTransfers", 0))
                    sup_t = int(body.get("suppressedTransfers", 0))
                    meta_ts = str(body.get("metadataUpdatedAt") or "").strip()
                    if meta_ts:
                        _last_synced_meta_updated_at = meta_ts
                    log(
                        f"[OR Transfer Sync -> {node_label}] Dispatched {len(payload['transfers'])} transfer(s) to {url} "
                        f"-> sent={sent_t}, suppressed={sup_t}"
                    )
                return True
            log(
                f"[OR Transfer Sync -> {node_label}] Relay HTTP {status} from {url}: {str(getattr(res, 'text', ''))[:200]}",
                level="warning",
            )
            if idx + 1 < len(ordered_targets):
                base = url.split("/api/")[0] if "/api/" in url else url
                _APP_NODE_HEALTH_CACHE[base] = (time.time(), False, node_label)
        except Exception as exc:
            log(f"[OR Transfer Sync -> {node_label}] Non-fatal error dispatching OR transfer events to {url}: {exc}", level="warning")
            if idx + 1 < len(ordered_targets):
                base = url.split("/api/")[0] if "/api/" in url else url
                _APP_NODE_HEALTH_CACHE[base] = (time.time(), False, node_label)
    return False

ARABIC_DIGITS_TRANS: Final = str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")

SPECIALTY_CANONICAL_MAP: Final[dict[str, str]] = {
    "internal medicine": "Internal Medicine",
    "internal medicine clinic": "Internal Medicine",
    "internal medicine (im)": "Internal Medicine",
    "internal": "Internal Medicine",
    "im": "Internal Medicine",
    "pulmonology": "Internal Medicine",
    "hematology": "Internal Medicine",
    "haematology": "Internal Medicine",
    "endocrinology": "Internal Medicine",
    "rheumatology": "Internal Medicine",
    "باطنة": "Internal Medicine",
    "الباطنة": "Internal Medicine",
    "general surgery": "General Surgery",
    "general surgery (gs)": "General Surgery",
    "git surgery": "General Surgery",
    "bariatric surgery": "General Surgery",
    "pediatric surgery": "General Surgery",
    "surgical": "General Surgery",
    "gs": "General Surgery",
    "cardiology": "Cardiology",
    "pediatric cardiology": "Pediatric Cardiology",
    "pediatrics": "Pediatrics",
    "pediatric": "Pediatrics",
    "vascular surgery": "Vascular Surgery",
    "vascular": "Vascular Surgery",
    "cardiothoracic surgery": "Cardiothoracic Surgery",
    "cardiothoracic": "Cardiothoracic Surgery",
    "urology": "Urology",
    "orthopedic surgery": "Orthopedic Surgery",
    "orthopedics": "Orthopedic Surgery",
    "orthopaedics": "Orthopedic Surgery",
    "ortho": "Orthopedic Surgery",
    "neurosurgery": "Neurosurgery",
    "oncology": "Oncology",
    "neurology": "Neurology",
    "ent": "ENT",
    "obstetrics and gynecology": "Obstetrics and gynecology",
    "ob/gyn": "Obstetrics and gynecology",
    "icu": "ICU",
    "icu.": "ICU",
    "critical care": "ICU",
    "anesthesia and pain therapy": "Anesthesia and pain therapy",
    "physiotherapy": "Physiotherapy",
    "physiotherpy": "Physiotherapy",
    "interventional radiology": "Interventional Radiology",
    "intervential radiology": "Interventional Radiology",
    "dental": "Dental",
    "maxillofacial": "Maxillofacial"
}


# --- DATE & TIME HELPERS ---

def is_today_cairo(iso_str: Any, today_cairo_str: str) -> bool:
    """Checks whether an ISO timestamp string belongs to today in Cairo time."""
    if not iso_str:
        return False
    try:
        clean = str(iso_str).replace("Z", "+00:00")
        dt = datetime.datetime.fromisoformat(clean)
        dt_cairo = dt.astimezone(CAIRO_TZ)
        return dt_cairo.strftime("%Y-%m-%d") == today_cairo_str
    except (ValueError, TypeError):
        return False


def _parse_unified_date_components(d_val: Any) -> Optional[tuple[int, int, int, int, int]]:
    """
    Parses any date representation into (year, month, day, hour, minute) using the Unified Date Policy:
    - ISO / YYYY-MM-DD: year=p1, month=p2, day=p3
    - Slash dates (M/D/Y from Excel/PowerBI when both p1, p2 <= 12): month=p1, day=p2
    - Dash/Dot dates (DD-MM-YYYY): day=p1, month=p2
    - Sanitizes 5-digit year typos (e.g. 20265 -> 2026).
    """
    if d_val is None or pd.isna(d_val):
        return None
    if isinstance(d_val, (datetime.datetime, pd.Timestamp)):
        yr = 2026 if (d_val.year > 9999 and str(d_val.year).startswith("2026")) else d_val.year
        return (yr, d_val.month, d_val.day, d_val.hour, d_val.minute)
    if isinstance(d_val, datetime.date):
        yr = 2026 if (d_val.year > 9999 and str(d_val.year).startswith("2026")) else d_val.year
        return (yr, d_val.month, d_val.day, 0, 0)

    s = str(d_val).strip()
    if not s or s.lower() in ("nan", "none", "null", "nat", "undefined", "no filters applied", "admissiondate", "admission date"):
        return None

    # Sanitize 5-digit year typos such as 20265-09-26 -> 2026-09-26
    s = re.sub(r"\b(202\d)\d\b", r"\1", s)
    s = s.translate(ARABIC_DIGITS_TRANS)
    s = re.sub(r"(?:صباحا|صباحاً|ص)", "AM", s)
    s = re.sub(r"(?:مساء|مساءً|م)", "PM", s)
    s = re.sub(r"\s+", " ", s).strip()

    # Check ISO with timezone first
    if "t" in s.lower() and ("z" in s.lower() or "+" in s):
        try:
            clean = s.replace("Z", "+00:00").replace("z", "+00:00")
            dt = datetime.datetime.fromisoformat(clean).astimezone(CAIRO_TZ)
            return (dt.year, dt.month, dt.day, dt.hour, dt.minute)
        except Exception:
            pass

    m = re.match(
        r"^(\d{1,4})([-\/.])(\d{1,2})[-\/.](\d{1,4})(?:[\sT]+(\d{1,2}):(\d{1,2})(?::\d{1,2})?(?:\.\d+)?\s*(AM|PM|am|pm)?)?",
        s
    )
    if m:
        p1, sep, p2, p3 = int(m.group(1)), m.group(2), int(m.group(3)), int(m.group(4))
        hh = int(m.group(5)) if m.group(5) is not None else 0
        mm = int(m.group(6)) if m.group(6) is not None else 0
        ampm = (m.group(7) or "").upper()
        if ampm == "PM" and hh < 12:
            hh += 12
        elif ampm == "AM" and hh == 12:
            hh = 0

        if p1 > 1000:
            year = 2026 if (p1 > 9999 and str(p1).startswith("2026")) else p1
            month, day = p2, p3
            if month > 12 and day <= 12:
                month, day = day, month
        else:
            year = p3
            if year < 100:
                year += 2000 if year < 70 else 1900
            elif year > 9999 and str(year).startswith("2026"):
                year = 2026

            if p1 > 12:
                day, month = p1, p2
            elif p2 > 12:
                month, day = p1, p2
            elif sep == "/":
                # Slash dates with both parts <= 12 are US M/D/Y from Excel/PowerBI
                month, day = p1, p2
            else:
                # Dash or dot dates are DD-MM-YYYY
                day, month = p1, p2

        if 1 <= month <= 12 and 1 <= day <= 31:
            return (year, month, day, hh, mm)

    return None


def is_date_today_cairo(d_val: Any, today_cairo_str: Optional[str] = None) -> bool:
    """Validates whether an arbitrary date representation belongs to today in Cairo using strict date policy."""
    if not d_val:
        return False
    if not today_cairo_str:
        today_cairo_str = get_cairo_now().strftime("%Y-%m-%d")

    try:
        parts = today_cairo_str.split("-")
        c_yr, c_mo, c_dy = int(parts[0]), int(parts[1]), int(parts[2])
    except (ValueError, IndexError):
        return False

    parsed = _parse_unified_date_components(d_val)
    if parsed:
        yr, mo, dy, _, _ = parsed
        return (yr == c_yr and mo == c_mo and dy == c_dy)

    return False


def calculate_los_from_admission(adm_date_val: Any) -> str:
    """Calculates Length of Stay (LOS) in whole days from admission date to current Cairo date."""
    if not adm_date_val:
        return "0"
    try:
        parsed = _parse_unified_date_components(adm_date_val)
        if parsed:
            y, m, d, _, _ = parsed
            adm_dt = datetime.date(y, m, d)
            cairo_today = get_cairo_now().date()
            diff = (cairo_today - adm_dt).days
            return str(max(0, diff))
    except Exception:
        pass
    return "0"


# --- TEXT & IDENTIFIER NORMALIZATION ---

def normalize_arabic_name(name: Any) -> str:
    """Normalizes Arabic characters, honorifics, and whitespace."""
    if not name:
        return ""
    n = str(name).strip().lower()
    n = RE_ARABIC_TITLES.sub("", n)
    n = RE_DIACRITICS.sub("", n)
    n = RE_ALEF_VARIATIONS.sub("ا", n)
    n = n.replace("ة", "ه").replace("ى", "ي")
    n = RE_COMPOUND_ABD.sub("عبد", n)
    n = RE_COMPOUND_ABU.sub("ابو", n)
    n = RE_COMPOUND_OM.sub("ام", n)
    n = RE_ALIF_LAM_PREFIX.sub(r"\1", n)
    n = RE_NON_ALPHANUM.sub(" ", n)
    return RE_WHITESPACE.sub(" ", n).strip()


_BABY_PREFIXES: Final[frozenset[str]] = frozenset(
    {"ابن", "ابنة", "طفل", "طفلة", "مولود", "مولودة", "baby", "twin"}
)


def is_name_match(name1: Any, name2: Any) -> bool:
    """Evaluates whether two Arabic patient names represent the same person.

    Guards strictly against false-positive collisions from repeated common tokens
    (e.g. 'احمد محمد احمد محمد' collapsing to {'احمد', 'محمد'} and matching unrelated patients).
    """
    if not name1 or not name2:
        return False
    n1 = normalize_arabic_name(name1)
    n2 = normalize_arabic_name(name2)
    if not n1 or not n2:
        return False
    if n1 == n2:
        return True

    w1 = [w for w in n1.split() if len(w) > 1]
    w2 = [w for w in n2.split() if len(w) > 1]
    if not w1 or not w2:
        return False

    off1 = 1 if len(w1) > 1 and w1[0] in _BABY_PREFIXES else 0
    off2 = 1 if len(w2) > 1 and w2[0] in _BABY_PREFIXES else 0
    c1 = w1[off1:]
    c2 = w2[off2:]
    if not c1 or not c2:
        return False

    # First given name MUST match (prevents 'محمد علي...' or 'عزيزه احمد...' matching 'احمد محمد...')
    if c1[0] != c2[0]:
        return False

    min_len = min(len(c1), len(c2))
    if min_len == 1:
        return False
    if min_len == 2:
        return c1[1] == c2[1]

    # For 3+ word names, require >= 3 ordered positional matches OR >= 3 distinct shared tokens
    positional_matches = sum(1 for a, b in zip(c1, c2) if a == b)
    if positional_matches >= 3:
        return True

    distinct_common = len(set(c1) & set(c2))
    if c1[1] == c2[1] and distinct_common >= 3 and (distinct_common / min_len) >= 0.75:
        return True
    if distinct_common >= 3 and (distinct_common / min_len) >= 0.85:
        return True
    return False


def clean_mrn_str(mrn: Any) -> str:
    """Normalizes medical record numbers, stripping decimal artifacts, leading zeroes, and dummy OR placeholder 65765."""
    if mrn is None:
        return ""
    s = str(mrn).strip()
    if s.endswith(".0"):
        s = s[:-2]
    s = s.lstrip("0")
    if s in ("65765", "null", "nan", "none", "-"):
        return ""
    return s


def parse_to_pg_time(raw: Any) -> Optional[str]:
    """Parses arbitrary time strings, datetime.time objects, or Excel fractional times to 24-hour HH:MM:SS for Postgres."""
    if raw is None or pd.isna(raw):
        return None
    if isinstance(raw, datetime.time):
        return f"{raw.hour:02d}:{raw.minute:02d}:{raw.second:02d}"
    if isinstance(raw, (datetime.datetime, pd.Timestamp)):
        return f"{raw.hour:02d}:{raw.minute:02d}:{raw.second:02d}"
    s = str(raw).strip()
    if not s or s == "-" or s.lower() in ("nan", "null", "none"):
        return None
    try:
        num = float(s)
        if 0.0 <= num < 1.0 and "." in s:
            total_sec = int(round(num * 86400))
            hh = (total_sec // 3600) % 24
            mm = (total_sec % 3600) // 60
            ss = total_sec % 60
            return f"{hh:02d}:{mm:02d}:{ss:02d}"
    except ValueError:
        pass

    is_pm = bool(re.search(r"م|مساء|pm", s, re.IGNORECASE))
    is_am = bool(re.search(r"ص|صباح|am", s, re.IGNORECASE))
    m = re.search(r"(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?", s)
    if not m:
        return None
    hh = int(m.group(1))
    mm = int(m.group(2))
    ss = int(m.group(3)) if m.group(3) else 0
    if mm < 0 or mm > 59:
        return None
    if is_pm and hh < 12:
        hh += 12
    elif is_am and hh == 12:
        hh = 0
    if hh < 0 or hh > 23:
        return None
    return f"{hh:02d}:{mm:02d}:{ss:02d}"


def format_time_12h(val: Any) -> str:
    """Formats any time value into 12-hour format (e.g. '05:05 AM', '01:20 PM', '11:30 PM')."""
    if val is None or pd.isna(val):
        return ""
    raw = str(val).strip()
    if not raw or raw.lower() in ("nan", "null", "none"):
        return ""
    pg_time = parse_to_pg_time(val)
    if not pg_time:
        return raw
    parts = pg_time.split(":")
    try:
        h24 = int(parts[0])
        mins = parts[1] if len(parts) > 1 else "00"
        period = "PM" if h24 >= 12 else "AM"
        h12 = 12 if (h24 % 12 == 0) else (h24 % 12)
        return f"{h12:02d}:{mins} {period}"
    except Exception:
        return raw


def clean_phone(val: Any) -> str:
    """Normalizes phone numbers, converting Arabic numerals and ensuring valid length."""
    if val is None or pd.isna(val):
        return ""
    s = str(val).strip()
    if s.endswith(".0"):
        s = s[:-2]
    if s.lower() in ("none", "nan", "null", "undefined", ""):
        return ""
    s = s.translate(ARABIC_DIGITS_TRANS)
    has_plus = s.startswith("+")
    s = RE_NON_DIGITS.sub("", s)
    if not s or len(s) < 5:
        return ""
    return f"+{s}" if has_plus else s


def clean_num(val: Any) -> str:
    """Sanitizes monetary / numeric strings to 2 decimal places."""
    if val is None or pd.isna(val):
        return "0.00"
    s = str(val).strip().replace(",", "")
    try:
        f = float(s)
        return f"{f:.2f}"
    except (ValueError, TypeError):
        return "0.00"


def clean_date(val: Any) -> Optional[str]:
    """Sanitizes date expressions into canonical DD-MM-YYYY HH:MM strings."""
    if val is None or pd.isna(val):
        return None
    parsed = _parse_unified_date_components(val)
    if parsed:
        yr, mo, dy, hh, mm = parsed
        return f"{dy:02d}-{mo:02d}-{yr:04d} {hh:02d}:{mm:02d}"
    s = str(val).strip()
    if not s or s.lower() in ("none", "nan", "null", "nat", "no filters applied", "admissiondate", "admission date"):
        return None
    return s


def clean_expected_discharge_date(val: Any) -> str:
    """Sanitizes expected discharge dates (including 5-digit year typos like 20265-09-26) into DD-MM-YYYY HH:MM."""
    if val is None or pd.isna(val):
        return ""
    s = str(val).strip()
    if not s or s.lower() in ("none", "nan", "null", "nat", "-", "0"):
        return ""
    cleaned = clean_date(s)
    return cleaned if cleaned else s


def clean_room_str(room: Any) -> str:
    """Normalizes room labels to match server.ts cleanRoomStr."""
    if not room:
        return ""
    s = str(room).strip()
    low = s.lower()
    if "307" in low and "intermediate" in low:
        return "Room 307"
    s = re.sub(r"\b(401)\s*[ab]\b", r"\1", s, flags=re.IGNORECASE)
    return s


def normalize_room(room: Any) -> str:
    """Canonical lowercase room identifier for transfer comparison (matches server/orTransferNotifier.ts)."""
    if not room:
        return ""
    r = clean_room_str(room).lower()
    r = re.sub(r"[-/_#]+", " ", r)
    r = re.sub(r"([a-z\u0600-\u06FF])(\d)", r"\1 \2", r, flags=re.IGNORECASE)
    r = re.sub(r"(\d)([a-z\u0600-\u06FF])", r"\1 \2", r, flags=re.IGNORECASE)
    r = re.sub(r"(^|\s)(?:room|bed|no\.?|غرفة|غرفه|سرير)(?=\s|$)", r"\1", r, flags=re.IGNORECASE)
    r = re.sub(r"\b0+(\d+)\b", r"\1", r)
    r = re.sub(r"\s+", " ", r).strip()
    return r


def normalize_specialty(raw: Any) -> str:
    """Maps specialty strings to hospital standard canonical naming."""
    if not raw:
        return "Other / غير محدد"
    clean = str(raw).strip()
    if not clean or clean in ("0", "-", "nan", "None", "null", "undefined"):
        return "Other / غير محدد"
    stripped = clean.rstrip(".").strip()
    lower = stripped.lower()
    if lower in ("speciality", "specialty", "external laboratory", "physician", "doctor", "other"):
        return "Other / غير محدد"
    return SPECIALTY_CANONICAL_MAP.get(lower, stripped)


def is_readmission_after_discharge(admission_date: Optional[str], discharge_date: Optional[str]) -> bool:
    """Returns True when an active admission timestamp is strictly newer than a manual discharge timestamp."""
    if not admission_date or not discharge_date:
        return False
    adm_comp = _parse_unified_date_components(admission_date)
    disc_comp = _parse_unified_date_components(discharge_date)
    if not adm_comp or not disc_comp:
        return False
    if (disc_comp[3], disc_comp[4]) != (0, 0):
        return adm_comp > disc_comp
    return adm_comp[:3] > disc_comp[:3]


def is_patient_manually_discharged(
    name: str,
    mrn: str,
    manual_names: list[str],
    manual_mrns: set[str],
    admission_date: Optional[str] = None,
    manual_discharges: Optional[list[dict[str, str]]] = None,
) -> bool:
    """Checks if a patient was manually discharged today and has NOT been re-admitted afterward.

    When both the active patient and a manual discharge record have real MRNs and they differ,
    they are treated as distinct patients and will NEVER collide by name.
    """
    c_mrn = clean_mrn_str(mrn)
    matched_by_mrn = bool(c_mrn and c_mrn in manual_mrns)
    matched_by_name = False

    if not matched_by_mrn and name:
        if manual_discharges:
            # Map every manual discharge name that is already bound to a specific real MRN
            mrn_bound_norms: set[str] = set()
            for d in manual_discharges:
                d_mrn = clean_mrn_str(d.get("mrn") or "")
                d_name = str(d.get("name") or "").strip()
                if d_mrn and d_name:
                    mrn_bound_norms.add(normalize_arabic_name(d_name))
                # If record has NO MRN (or active patient has NO MRN), allow strict name match
                if (not c_mrn or not d_mrn) and d_name and is_name_match(name, d_name):
                    matched_by_name = True
                    break
            # Also check any bare manual_names entries that are NOT bound to a conflicting real MRN
            if not matched_by_name and manual_names:
                for m_name in manual_names:
                    if c_mrn and normalize_arabic_name(m_name) in mrn_bound_norms:
                        continue
                    if is_name_match(name, m_name):
                        matched_by_name = True
                        break
        elif manual_names:
            matched_by_name = any(is_name_match(name, m_name) for m_name in manual_names)

    if not (matched_by_mrn or matched_by_name):
        return False

    if admission_date and manual_discharges:
        matching_discharges = []
        for d in manual_discharges:
            d_mrn = clean_mrn_str(d.get("mrn") or "")
            d_name = str(d.get("name") or "").strip()
            if c_mrn and d_mrn:
                if d_mrn == c_mrn:
                    matching_discharges.append(d)
            elif d_name and name and is_name_match(name, d_name):
                matching_discharges.append(d)
        if matching_discharges:
            latest_disc_comp: Optional[tuple[int, int, int, int, int]] = None
            latest_disc_raw: Optional[str] = None
            for d in matching_discharges:
                dc = _parse_unified_date_components(d.get("discharge_date"))
                if dc and (latest_disc_comp is None or dc > latest_disc_comp):
                    latest_disc_comp = dc
                    latest_disc_raw = d.get("discharge_date")
            if latest_disc_raw and is_readmission_after_discharge(admission_date, latest_disc_raw):
                return False

    return True


# --- DOMAIN MODELS (Python 3.12+ Slots) ---

@dataclass(slots=True)
class NormalizedPatientRecord:
    mrn: str
    clean_mrn: str
    name: str
    bed: str
    floor: str
    physician: str
    admission_date: Optional[str]
    contractor: str
    financial_status: str
    total_invoice: float
    remaining_debt: float
    specialty: str
    diagnosis: str
    mobile: str
    los: str
    alos: str
    expected_discharge: str
    medications: str
    initial_assessment: str
    vte_summary: str
    notes: str
    handover: str
    visit_type: str
    payment_by: str
    raw_row: dict[str, Any] = field(repr=False)


# --- FORTINET AUTHENTICATION ---

_fortinet_keepalive_url: Optional[str] = None


def _is_fortinet_gateway_reachable(url: str, timeout: float = 3.0) -> bool:
    """TCP reachability pre-check against the Fortinet portal host/port before attempting logout."""
    parsed = urlparse(url)
    host = parsed.hostname
    if not host:
        return False
    port = parsed.port or (443 if parsed.scheme.lower() == "https" else 80)
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _parse_fortinet_login_form(html: str, page_url: str) -> tuple[str, Optional[str], Optional[str]]:
    """Extracts the Fortinet form action URL, hidden magic token, and hidden 4Tredir field from HTML."""
    action_match = re.search(r'<form[^>]+action=["\']([^"\']+)["\']', html, re.IGNORECASE)
    action = action_match.group(1) if action_match else "/"
    post_url = urljoin(page_url, action)

    def _extract_input_value(field_name: str) -> Optional[str]:
        escaped = re.escape(field_name)
        m = re.search(
            rf'<input[^>]+name=["\']{escaped}["\'][^>]+value=["\']([^"\']*)["\']',
            html,
            re.IGNORECASE,
        )
        if not m:
            m = re.search(
                rf'<input[^>]+value=["\']([^"\']*)["\'][^>]+name=["\']{escaped}["\']',
                html,
                re.IGNORECASE,
            )
        return m.group(1) if m else None

    magic_token = _extract_input_value("magic")
    if not magic_token:
        magic_token = parse_qs(urlparse(page_url).query).get("magic", [None])[0]
    redir_value = _extract_input_value("4Tredir")
    return post_url, magic_token, redir_value


def _extract_fortinet_keepalive_url(response: requests.Response, base_url: str) -> Optional[str]:
    """Extracts the FortiGate /keepalive?<token> URL from either Location header or JS redirect body."""
    location = response.headers.get("Location", "")
    if "keepalive?" in location.lower():
        return urljoin(base_url, location)
    match = re.search(r'["\']([^"\']*keepalive\?[^"\']+)["\']', response.text, re.IGNORECASE)
    if match:
        return urljoin(base_url, match.group(1))
    return None


def _is_fortinet_keepalive_active(response: requests.Response) -> bool:
    """Validates that a keepalive response represents an active FortiGate authenticated session."""
    if response.status_code != 200:
        return False
    body_lower = response.text.lower()
    if 'name="password"' in body_lower or "authentication failed" in body_lower:
        return False
    return ("keepalive window" in body_lower) or ('id="countdown"' in body_lower) or ("keepalive?" in body_lower)


def _extract_fortinet_failure_reason(html: str) -> str:
    """Extracts a sanitized human-readable error message from a failed FortiGate login page."""
    h1_match = re.search(r"<h1[^>]*>(.*?)</h1>", html, re.IGNORECASE | re.DOTALL)
    p_matches = re.findall(r"<p[^>]*>(.*?)</p>", html, re.IGNORECASE | re.DOTALL)
    parts: list[str] = []
    if h1_match:
        heading = re.sub(r"<[^>]+>", "", h1_match.group(1)).strip()
        if heading:
            parts.append(heading)
    for p_raw in p_matches:
        p_txt = re.sub(r"<[^>]+>", "", p_raw).replace("&apos;", "'").strip()
        if p_txt:
            parts.append(p_txt)
            break
    return " - ".join(parts) if parts else "Login response did not return a keepalive session URL"


def fortinet_reconnect(
    max_retries: int = 5,
    force_relogin: bool = False,
    logout_wait_seconds: float = 2.0,
) -> bool:
    """Authenticates with the Fortinet gateway using keepalive-first refresh and atomic logout/relogin."""
    global _fortinet_keepalive_url

    if not FORTINET_USER or not FORTINET_PASS:
        log("No Fortinet credentials provided in environment; skipping firewall auth.")
        return True

    if not _is_fortinet_gateway_reachable(FORTINET_URL):
        log(f"Fortinet gateway {FORTINET_URL} unreachable (off-site or not intercepting); proceeding.")
        return True

    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}

    # Fast path: reuse active keepalive session instead of tearing down connectivity on every cycle
    if not force_relogin and _fortinet_keepalive_url:
        try:
            with requests.Session() as ka_session:
                ka_session.headers.update(headers)
                ka_resp = ka_session.get(
                    _fortinet_keepalive_url,
                    timeout=6,
                    verify=FORTINET_SSL_VERIFY,
                    allow_redirects=False,
                )
                if _is_fortinet_keepalive_active(ka_resp):
                    log("Fortinet firewall session refreshed via keepalive.")
                    return True
                log("Fortinet keepalive session expired; performing full logout/relogin...", level="warning")
        except Exception as e:
            log(f"Fortinet keepalive refresh failed ({type(e).__name__}); performing full logout/relogin...", level="warning")
        _fortinet_keepalive_url = None

    # Non-empty query (?0) is required: FortiGate drops bare /logout and /login, and requests strips trailing '?'
    logout_url = f"{FORTINET_URL}/logout?0"
    login_url = f"{FORTINET_URL}/login?0"

    for attempt in range(1, max_retries + 1):
        with requests.Session() as session:
            session.headers.update(headers)
            log(f"Fortinet session authentication attempt {attempt}/{max_retries} ({FORTINET_URL})...")
            try:
                # Step 1: Clear any active firewall session so concurrent session limits are not hit
                try:
                    logout_resp = session.get(
                        logout_url,
                        timeout=6,
                        verify=FORTINET_SSL_VERIFY,
                        allow_redirects=False,
                    )
                    if "successfully logged out" in logout_resp.text.lower():
                        log("Fortinet existing session logged out cleanly.")
                except Exception as logout_err:
                    log(f"Fortinet logout step notice: {type(logout_err).__name__}: {logout_err}", level="warning")

                # Wait locally before re-authenticating (no external internet required)
                if logout_wait_seconds > 0:
                    time.sleep(logout_wait_seconds)

                # Step 2: Fetch login page and parse form action, hidden magic token, and 4Tredir
                login_page = session.get(
                    login_url,
                    timeout=8,
                    verify=FORTINET_SSL_VERIFY,
                    allow_redirects=True,
                )
                if login_page.status_code != 200:
                    raise RuntimeError(f"Unexpected HTTP {login_page.status_code} from Fortinet login page")

                post_url, magic_token, redir_value = _parse_fortinet_login_form(login_page.text, login_page.url)
                if not magic_token:
                    raise RuntimeError("Could not extract Fortinet hidden 'magic' token from login page")

                credentials: dict[str, str] = {
                    "username": FORTINET_USER,
                    "password": FORTINET_PASS,
                    "magic": magic_token,
                }
                if redir_value:
                    credentials["4Tredir"] = redir_value

                # Step 3: POST credentials to resolved form action URL (typically '/')
                response = session.post(
                    post_url,
                    data=credentials,
                    timeout=12,
                    verify=FORTINET_SSL_VERIFY,
                    allow_redirects=False,
                )
                keepalive_url = _extract_fortinet_keepalive_url(response, post_url)
                if keepalive_url:
                    _fortinet_keepalive_url = keepalive_url
                    try:
                        ka_confirm = session.get(
                            keepalive_url,
                            timeout=6,
                            verify=FORTINET_SSL_VERIFY,
                            allow_redirects=False,
                        )
                        if _is_fortinet_keepalive_active(ka_confirm):
                            log("Successfully authenticated with Fortinet Firewall (keepalive confirmed).")
                            return True
                    except Exception as ka_err:
                        log(f"Fortinet login returned keepalive URL, confirmation notice: {ka_err}", level="warning")
                    log("Successfully authenticated with Fortinet Firewall.")
                    return True

                reason = _extract_fortinet_failure_reason(response.text)
                log(
                    f"Fortinet auth attempt {attempt} rejected (HTTP {response.status_code}): {reason}",
                    level="warning",
                )
            except Exception as e:
                log(f"Fortinet auth attempt {attempt} encountered error: {type(e).__name__}: {e}", level="warning")

        if attempt < max_retries:
            backoff = min(2 ** attempt, 15)
            failure_countdown(backoff, "Fortinet Authentication")

    log("Exceeded maximum Fortinet authentication attempts; proceeding with sync attempt.", level="warning")
    return False


# --- SUPABASE STATE FETCHING ---

_supabase_state_cache: dict[str, Any] = {
    "cairo_date": "",
    "data": {},
    "updated_at": {},
}
_last_control_updated_at: str = ""


def invalidate_supabase_state_cache(paths: Optional[list[str]] = None) -> None:
    """Clears cached Supabase state nodes (all or specific paths) so next fetch pulls fresh payloads."""
    if not paths:
        _supabase_state_cache["cairo_date"] = ""
        _supabase_state_cache["data"] = {}
        _supabase_state_cache["updated_at"] = {}
        return
    for p in paths:
        _supabase_state_cache["data"].pop(p, None)
        _supabase_state_cache["updated_at"].pop(p, None)


def fetch_existing_supabase_state(
    cairo_date_str: Optional[str] = None,
    session_override: Optional[Any] = None,
    max_retries: int = 3,
    retry_delay_sec: float = 1.5,
    use_cache: bool = True,
) -> dict[str, Any]:
    """Fetches and partitions existing state nodes from Supabase in two mobile-resilient batches,
    with 2-stage updated_at diffing on warm cycles to minimize Supabase egress.

    FAIL-CLOSED: Returns `fetch_ok: False` if any stage/batch fails after retries so callers
    MUST abort the sync cycle rather than overwriting live discharges/dialysis/entries with empty state.
    """
    if not cairo_date_str:
        cairo_date_str = get_cairo_now().strftime("%Y-%m-%d")

    node_batches = (
        "state/metadata,state/or_transfer_monitor,state/discharged,state/dialysis,state/transfers,state/entries,history/occupancy_index,settings/vip_cases",
        "state/occupancy,state/registry",
    )
    all_paths_csv = ",".join(node_batches)
    all_paths_list = [p.strip() for p in all_paths_csv.split(",") if p.strip()]
    state_map: dict[str, Any] = {}
    time_map: dict[str, Any] = {}
    fetch_ok = True
    fetch_error = ""

    session = session_override or get_supabase_session()

    # Warm-cache 2-stage diffing: when cache already exists for today's Cairo date,
    # check only path,updated_at (~300B) first and fetch full data ONLY for changed paths.
    cache_warm = (
        use_cache
        and _supabase_state_cache.get("cairo_date") == cairo_date_str
        and bool(_supabase_state_cache.get("updated_at"))
    )
    batches_to_fetch: list[str] = list(node_batches)

    if cache_warm:
        meta_url = f"{SUPABASE_REST_URL}?path=in.({all_paths_csv})&select=path,updated_at"
        meta_ok = False
        last_meta_err = ""
        remote_ts_map: dict[str, Any] = {}
        for attempt in range(1, max(1, max_retries) + 1):
            try:
                res = session.get(meta_url, timeout=20, verify=SUPABASE_SSL_VERIFY)
                status = getattr(res, "status_code", 0)
                if status == 200:
                    rows = res.json()
                    if isinstance(rows, list):
                        for record in rows:
                            if isinstance(record, dict) and record.get("path"):
                                remote_ts_map[str(record["path"])] = record.get("updated_at")
                        meta_ok = True
                        break
                    last_meta_err = f"Unexpected JSON response type ({type(rows).__name__})"
                else:
                    last_meta_err = f"HTTP {status}: {str(getattr(res, 'text', ''))[:160]}"
            except Exception as e:
                last_meta_err = f"{type(e).__name__}: {e}"

            if attempt < max_retries:
                log(
                    f"[State Fetch] Metadata stage attempt {attempt}/{max_retries} failed ({last_meta_err}); retrying...",
                    level="warning",
                )
                if retry_delay_sec > 0:
                    time.sleep(retry_delay_sec * attempt)

        if not meta_ok:
            fetch_ok = False
            fetch_error = f"metadata stage failed after {max_retries} attempt(s): {last_meta_err}"
            log(f"Notice: Failed to fetch existing state metadata from Supabase ({fetch_error})", level="error")
            batches_to_fetch = []
        else:
            cached_data: dict[str, Any] = _supabase_state_cache["data"]
            cached_ts: dict[str, Any] = _supabase_state_cache["updated_at"]
            changed_paths: list[str] = []
            for p in all_paths_list:
                if p not in remote_ts_map:
                    # Path no longer exists in Supabase; do not reuse stale cache
                    continue
                if p in cached_data and cached_ts.get(p) == remote_ts_map.get(p) and remote_ts_map.get(p):
                    state_map[p] = cached_data[p]
                    time_map[p] = cached_ts[p]
                else:
                    changed_paths.append(p)
            batches_to_fetch = []
            if changed_paths:
                # Partition changed paths preserving the heavy batch separation for mobile resilience
                heavy_set = {"state/occupancy", "state/registry"}
                light_changed = [p for p in changed_paths if p not in heavy_set]
                heavy_changed = [p for p in changed_paths if p in heavy_set]
                if light_changed:
                    batches_to_fetch.append(",".join(light_changed))
                if heavy_changed:
                    batches_to_fetch.append(",".join(heavy_changed))

    total_batches = max(1, len(batches_to_fetch))
    for batch_idx, batch_paths in enumerate(batches_to_fetch, start=1):
        get_url = f"{SUPABASE_REST_URL}?path=in.({batch_paths})&select=path,data,updated_at"
        batch_ok = False
        last_err = ""
        for attempt in range(1, max(1, max_retries) + 1):
            try:
                res = session.get(get_url, timeout=30, verify=SUPABASE_SSL_VERIFY)
                status = getattr(res, "status_code", 0)
                if status == 200:
                    rows = res.json()
                    if isinstance(rows, list):
                        for record in rows:
                            if isinstance(record, dict):
                                p = record.get("path")
                                if p:
                                    state_map[p] = record.get("data")
                                    time_map[p] = record.get("updated_at")
                        batch_ok = True
                        break
                    last_err = f"Unexpected JSON response type ({type(rows).__name__})"
                else:
                    last_err = f"HTTP {status}: {str(getattr(res, 'text', ''))[:160]}"
            except Exception as e:
                last_err = f"{type(e).__name__}: {e}"

            if attempt < max_retries:
                log(
                    f"[State Fetch] Batch {batch_idx}/{total_batches} attempt {attempt}/{max_retries} failed ({last_err}); retrying...",
                    level="warning",
                )
                if retry_delay_sec > 0:
                    time.sleep(retry_delay_sec * attempt)

        if not batch_ok:
            fetch_ok = False
            fetch_error = f"batch {batch_idx}/{total_batches} failed after {max_retries} attempt(s): {last_err}"
            log(f"Notice: Failed to fetch existing state from Supabase ({fetch_error})", level="error")
            break

    if fetch_ok and use_cache:
        _supabase_state_cache["cairo_date"] = cairo_date_str
        _supabase_state_cache["data"] = dict(state_map)
        _supabase_state_cache["updated_at"] = dict(time_map)

    if not fetch_ok:
        return {
            "fetch_ok": False,
            "fetch_error": fetch_error,
            "previous": None,
            "occupancy_current": [],
            "discharged": [],
            "entries": [],
            "transfers": [],
            "orList": [],
            "orListCount": 0,
            "dialysis": [],
            "registry": {},
            "manually_discharged_names": [],
            "manually_discharged_mrns": [],
            "manual_discharges": [],
            "restored_hmis_overrides": [],
            "vip_discharge_notified": [],
            "vip_admission_notified": [],
            "vip_discharge_notified_at": {},
            "vip_admission_notified_at": {},
            "or_transfer_notified_at": {},
            "or_recent_sightings": {},
            "or_transfer_automation_paused": False,
            "or_to_room_transfers": [],
            "vip_discharge_automation_paused": False,
            "occupancy_index": [],
            "existing_metadata": {},
            "existing_or_monitor": {},
            "is_new_day": False,
            "is_system_reset": False,
        }

    meta = state_map.get("state/metadata") or {}
    or_monitor = state_map.get("state/or_transfer_monitor") or {}
    if not isinstance(or_monitor, dict):
        or_monitor = {}
    last_active = str(meta.get("lastActiveDate") or "").strip()
    is_new_day = bool(last_active and last_active < cairo_date_str)

    occ = state_map.get("state/occupancy") or {}
    occ_current = occ.get("current") or []
    is_system_reset = len(occ_current) <= 1

    raw_manual_names = meta.get("manuallyDischargedNames") or []
    if not isinstance(raw_manual_names, list):
        raw_manual_names = []

    disc_node = state_map.get("state/discharged") or {}
    raw_disc_patients = (
        disc_node.get("patients")
        if isinstance(disc_node, dict)
        else (disc_node if isinstance(disc_node, list) else [])
    )

    clean_disc_patients: list[dict[str, Any]] = []
    if not is_new_day and not is_system_reset and isinstance(raw_disc_patients, list):
        for dp in raw_disc_patients:
            if isinstance(dp, dict):
                d_date = dp.get("dischargeDate") or dp.get("date") or dp.get("updatedAt")
                if d_date:
                    if is_date_today_cairo(d_date, cairo_date_str):
                        clean_disc_patients.append(dp)
                else:
                    disc_updated = time_map.get("state/discharged")
                    if is_today_cairo(disc_updated, cairo_date_str):
                        clean_disc_patients.append(dp)

    manual_names_set: set[str] = set()
    manual_mrns_set: set[str] = set()
    manual_discharges: list[dict[str, str]] = []
    if not is_new_day and not is_system_reset:
        for dp in clean_disc_patients:
            if isinstance(dp, dict):
                p_name = dp.get("name") or dp.get("colD")
                p_mrn = clean_mrn_str(dp.get("mrn") or dp.get("colC") or dp.get("PatientBarcode") or "")
                is_manual = (dp.get("dischargeType") == "manual") or (
                    p_name and any(is_name_match(p_name, mn) for mn in raw_manual_names)
                )
                if is_manual:
                    if p_name:
                        manual_names_set.add(str(p_name).strip())
                    if p_mrn:
                        manual_mrns_set.add(p_mrn)
                    manual_discharges.append({
                        "name": str(p_name or "").strip(),
                        "mrn": p_mrn,
                        "discharge_date": str(dp.get("dischargeDate") or dp.get("date") or "").strip(),
                        "room": str(dp.get("room") or "").strip(),
                    })

    dial = state_map.get("state/dialysis") or {}
    raw_dial = dial.get("items", []) if isinstance(dial, dict) else (dial if isinstance(dial, list) else [])
    dial_updated = time_map.get("state/dialysis")
    existing_dial: list[dict[str, Any]] = []
    if raw_dial and not is_system_reset and not is_new_day:
        for p in raw_dial:
            if isinstance(p, dict) and "323" not in str(p.get("room", "")):
                p_date = p.get("date") or p.get("rawDate")
                if p_date:
                    if is_date_today_cairo(p_date, cairo_date_str):
                        existing_dial.append(p)
                elif is_today_cairo(dial_updated, cairo_date_str):
                    existing_dial.append(p)

    trans = state_map.get("state/transfers") or {}
    raw_trans = trans.get("items", []) if isinstance(trans, dict) else (trans if isinstance(trans, list) else [])
    trans_updated = time_map.get("state/transfers")
    existing_trans = (
        raw_trans
        if (raw_trans and is_today_cairo(trans_updated, cairo_date_str) and not is_new_day and not is_system_reset)
        else []
    )

    ent_node = state_map.get("state/entries") or {}
    raw_ent = ent_node.get("items", []) if isinstance(ent_node, dict) else (ent_node if isinstance(ent_node, list) else [])
    existing_entries: list[dict[str, Any]] = []
    if raw_ent and not is_new_day and not is_system_reset:
        for p in raw_ent:
            if isinstance(p, dict):
                e_date = p.get("date") or p.get("rawDate") or p.get("admissionDate")
                if is_date_today_cairo(e_date, cairo_date_str):
                    existing_entries.append(p)

    reg_node = state_map.get("state/registry") or {}
    raw_registry = (
        reg_node.get("patientRoomRegistry")
        if isinstance(reg_node, dict) and "patientRoomRegistry" in reg_node
        else (reg_node if isinstance(reg_node, dict) else {})
    )

    dataset = state_map.get("state/dataset") or {}

    existing_counts = meta.get("counts") if isinstance(meta.get("counts"), dict) else {}
    existing_or_count = (
        int(existing_counts.get("orList") or 0)
        if (not is_new_day and not is_system_reset)
        else 0
    )

    raw_restored_overrides = meta.get("restoredHmisOverrides") or []
    if not isinstance(raw_restored_overrides, list) or is_new_day or is_system_reset:
        raw_restored_overrides = []
    restored_hmis_overrides = [ov for ov in raw_restored_overrides if isinstance(ov, dict)]

    now_ms = int(time.time() * 1000)
    if is_system_reset:
        vip_discharge_notified_at: dict[str, int] = {}
        vip_admission_notified_at: dict[str, int] = {}
        or_transfer_notified_at: dict[str, int] = {}
        or_recent_sightings: dict[str, dict[str, Any]] = {}
    else:
        # Preserve rolling 7-day VIP dedup maps & 24h OR dedup map across daily rollover
        vip_discharge_notified_at = prune_rolling_dedup_map(
            meta.get("vipDischargeNotifiedAt"), meta.get("vipDischargeNotified"), now_ms=now_ms, ttl_ms=ROLLING_VIP_DEDUP_TTL_MS
        )
        vip_admission_notified_at = prune_rolling_dedup_map(
            meta.get("vipAdmissionNotifiedAt"), meta.get("vipAdmissionNotified"), now_ms=now_ms, ttl_ms=ROLLING_VIP_DEDUP_TTL_MS
        )
        or_transfer_notified_at = prune_rolling_dedup_map(
            or_monitor.get("orTransferNotifiedAt"), None, now_ms=now_ms, ttl_ms=OR_TRANSFER_DEDUP_TTL_MS
        )
        for k, v in prune_rolling_dedup_map(
            meta.get("orTransferNotifiedAt"), None, now_ms=now_ms, ttl_ms=OR_TRANSFER_DEDUP_TTL_MS
        ).items():
            or_transfer_notified_at[k] = max(or_transfer_notified_at.get(k, 0), v)
        or_recent_sightings = _prune_or_sightings(meta.get("orRecentSightings"), now_ms=now_ms)
        for k, v in _prune_or_sightings(or_monitor.get("orRecentSightings"), now_ms=now_ms).items():
            prev_v = or_recent_sightings.get(k)
            if not prev_v or int(v.get("lastSeenAt") or 0) >= int(prev_v.get("lastSeenAt") or 0):
                or_recent_sightings[k] = v
    vip_discharge_notified = list(vip_discharge_notified_at.keys())
    vip_admission_notified = list(vip_admission_notified_at.keys())
    vip_discharge_automation_paused = bool(meta.get("vipDischargeAutomationPaused", False))
    if isinstance(or_monitor.get("orTransferAutomationPaused"), bool):
        or_transfer_automation_paused = bool(or_monitor.get("orTransferAutomationPaused"))
    else:
        or_transfer_automation_paused = bool(meta.get("orTransferAutomationPaused", False))
    raw_or_to_room_transfers = (
        or_monitor.get("orToRoomTransfers")
        if isinstance(or_monitor.get("orToRoomTransfers"), list)
        else (meta.get("orToRoomTransfers") or [])
    )
    if not isinstance(raw_or_to_room_transfers, list) or is_new_day or is_system_reset:
        raw_or_to_room_transfers = []
    or_to_room_transfers = [t for t in raw_or_to_room_transfers if isinstance(t, dict)]

    vip_cases_node = state_map.get("settings/vip_cases")
    vip_cases_text = str(vip_cases_node.get("text") or "") if isinstance(vip_cases_node, dict) else ""
    if vip_cases_text.strip():
        global _in_memory_vip_cases_text
        _in_memory_vip_cases_text = vip_cases_text

    return {
        "fetch_ok": True,
        "fetch_error": "",
        "previous": occ.get("previous") or dataset.get("current"),
        "occupancy_current": occ_current,
        "discharged": clean_disc_patients,
        "entries": existing_entries,
        "transfers": existing_trans,
        "orList": (state_map.get("state/or_list") or {}).get("items", []),
        "orListCount": existing_or_count,
        "dialysis": existing_dial,
        "registry": raw_registry if isinstance(raw_registry, dict) else {},
        "manually_discharged_names": list(manual_names_set),
        "manually_discharged_mrns": list(manual_mrns_set),
        "manual_discharges": manual_discharges,
        "restored_hmis_overrides": restored_hmis_overrides,
        "vip_discharge_notified": vip_discharge_notified,
        "vip_admission_notified": vip_admission_notified,
        "vip_discharge_notified_at": vip_discharge_notified_at,
        "vip_admission_notified_at": vip_admission_notified_at,
        "vip_cases_text": vip_cases_text,
        "or_transfer_notified_at": or_transfer_notified_at,
        "or_recent_sightings": or_recent_sightings,
        "or_transfer_automation_paused": or_transfer_automation_paused,
        "or_to_room_transfers": or_to_room_transfers,
        "vip_discharge_automation_paused": vip_discharge_automation_paused,
        "occupancy_index": state_map.get("history/occupancy_index") or [],
        "existing_metadata": meta,
        "existing_or_monitor": or_monitor,
        "is_new_day": is_new_day,
        "is_system_reset": is_system_reset,
    }


# --- HMIS (CYBERNETICS) PENDING DISCHARGE INTEGRATION ---

HMIS_BASE_URL: Final[str] = os.getenv("HMIS_BASE_URL", "http://10.12.0.10").rstrip("/")
HMIS_USER: Final[str] = os.getenv("ELITE_USER", "")
HMIS_PASS: Final[str] = os.getenv("ELITE_PASS", "")
HMIS_MEDICAL_ENTITY: Final[str] = os.getenv("HMIS_MEDICAL_ENTITY", "c1ed304b-5d45-43a8-be05-b0ccafe43391")
# Nurse Portal "Pending Discharge" tile == occupied beds whose AdmissionStatus is FinancialDischarge.
HMIS_PENDING_STATUS: Final[str] = "FinancialDischarge"
# Dry-run by default: only logs what would be discharged. Set HMIS_PENDING_DRY_RUN=0 to write.
HMIS_PENDING_DRY_RUN: Final[bool] = os.getenv("HMIS_PENDING_DRY_RUN", "1").lower() not in ("0", "false", "no")
HMIS_PENDING_ENABLED: Final[bool] = os.getenv("HMIS_PENDING_ENABLED", "1").lower() not in ("0", "false", "no")


def fetch_hmis_nurse_beds_and_pending() -> tuple[list[dict[str, Any]], list[dict[str, str]], bool]:
    """Reads HMIS Nurse Portal beds once (read-only) returning (er_beds, pending_discharges, healthy). Never raises."""
    if not HMIS_USER or not HMIS_PASS:
        log("[HMIS Nurse] ELITE_USER/ELITE_PASS not set; skipping nurse-portal import.")
        return [], [], False
    try:
        tok = requests.post(
            f"{HMIS_BASE_URL}/Elite/api/Token",
            data={"grant_type": "password", "username": HMIS_USER, "password": HMIS_PASS},
            timeout=20,
        )
        tok.raise_for_status()
        tok_json = tok.json()
        res = requests.get(
            f"{HMIS_BASE_URL}/NursingModule/api/Inpatient/GetHospitalStructure_Nurse_Modified",
            params={
                "patientSearch": "",
                "roomSearch": "",
                "empGUID": tok_json.get("UID", ""),
                "MedicalEntity": HMIS_MEDICAL_ENTITY,
            },
            headers={"Authorization": f"Bearer {tok_json['access_token']}"},
            timeout=60,
        )
        res.raise_for_status()
        beds = res.json()
    except Exception as e:
        log(f"[HMIS Nurse] Failed to fetch nurse beds (continuing without): {e}", level="warning")
        return [], [], False

    if not isinstance(beds, list):
        return [], [], False

    phys_map: dict[str, str] = {}
    try:
        phys_list = _hmis_get_json_cached("NursingModule/api/Inpatient/GetPhysicians", timeout=25)
        for p in phys_list if isinstance(phys_list, list) else []:
            if isinstance(p, dict):
                pid = str(p.get("ID") or p.get("PhysicianGUID") or "").strip().lower()
                pname = str(p.get("Name") or p.get("EnglishFullName") or "").strip()
                if pid and pname:
                    phys_map[pid] = pname
    except Exception:
        pass

    er_beds: list[dict[str, Any]] = []
    pending_out: list[dict[str, str]] = []
    for b in beds:
        if not isinstance(b, dict):
            continue
        bed_name = str(b.get("BedName_EN") or "").strip()
        if b.get("IsForCompanion") is True or b.get("CompanionGUID") or is_companion_bed(bed_name):
            continue
        structure = str(b.get("FloorStructureName_EN") or "").strip()
        status = str(b.get("AdmissionStatus") or "").strip()
        p_name_ar = str(b.get("EnglishFullName") or b.get("ArabicFullName") or "").strip()
        p_name_en = str(b.get("ArabicFullName") or "").strip()
        p_mrn = clean_mrn_str(b.get("PatientBarcode") or b.get("PatientID") or "")
        adm_date = str(b.get("AdmissionDate") or "").strip()

        if status == HMIS_PENDING_STATUS:
            pending_out.append({
                "mrn": p_mrn,
                "name": p_name_ar,
                "name_en": p_name_en,
                "bed": bed_name,
                "structure": structure,
                "admission_date": adm_date,
            })

        is_er = bool(RE_ER_ROOM.search(f"{bed_name} - {structure}")) or _hmis_is_er_case(
            structure, bed_name, b.get("VisitTypeGUID") or b.get("EpisodeTypeGUID") or ""
        )
        ep_guid = str(b.get("EpisodeGUID") or b.get("PatientAdmissionGUID") or "").strip()
        if is_er and (p_name_ar or p_name_en):
            adm_phys_id = str(b.get("AdmittingPhysicianGUID") or "").strip().lower()
            adm_phys = phys_map.get(adm_phys_id) or str(b.get("AdmittingPhysicianName") or b.get("PhysicianName") or "").strip()
            er_beds.append({
                "episodeGuid": ep_guid,
                "mrn": p_mrn,
                "name": p_name_ar,
                "name_en": p_name_en,
                "bed": bed_name,
                "structure": structure,
                "admissionStatus": status,
                "physician": adm_phys,
                "contractor": str(b.get("ContractorName") or b.get("CompanyName") or "").strip(),
                "admission_date": adm_date,
            })

    healthy = len(beds) >= 10
    log(f"[HMIS Nurse] {len(pending_out)} pending discharge(s), {len(er_beds)} active ER bed(s) (total={len(beds)}, healthy={healthy}).")
    return er_beds, pending_out, healthy


def fetch_hmis_pending_discharges() -> list[dict[str, str]]:
    """Reads the Nurse Portal 'Pending Discharge' list from the HMIS (read-only). Never raises."""
    _er_beds, pending_out, _healthy = fetch_hmis_nurse_beds_and_pending()
    return pending_out


def build_raw_row_from_record(rec: Optional[NormalizedPatientRecord]) -> Optional[list[Any]]:
    """Builds a 41-column legacy array from a NormalizedPatientRecord so manual restore preserves all clinical/financial fields."""
    if not rec:
        return None
    row: list[Any] = [""] * 41
    row[0] = rec.admission_date or ""
    row[1] = rec.bed or ""
    row[2] = rec.mrn or rec.clean_mrn or ""
    row[3] = rec.name or ""
    row[4] = rec.mobile or ""
    row[5] = rec.financial_status or ""
    row[7] = rec.floor or ""
    row[8] = rec.notes or ""
    row[9] = rec.visit_type or ""
    row[10] = rec.payment_by or ""
    row[12] = rec.contractor or ""
    row[16] = rec.los or ""
    row[20] = rec.diagnosis or ""
    row[22] = rec.physician or ""
    row[23] = rec.specialty or ""
    row[25] = f"{rec.total_invoice:.2f}"
    row[27] = f"{rec.remaining_debt:.2f}"
    row[31] = rec.expected_discharge or ""
    row[33] = rec.handover or ""
    row[36] = rec.alos or ""
    row[38] = rec.medications or ""
    row[39] = rec.initial_assessment or ""
    row[40] = rec.vte_summary or ""
    return row


def compute_sync_content_hash(
    raw_records: list[dict[str, Any]],
    pending_cases: Optional[list[dict[str, Any]]] = None,
) -> str:
    """Hashes Power BI raw rows together with the sorted HMIS pending-discharge signature."""
    def _norm(v: Any) -> str:
        if v is None:
            return "None"
        try:
            if pd.isna(v):
                return "None"
        except Exception:
            pass
        if isinstance(v, (datetime.date, datetime.datetime, pd.Timestamp)):
            return v.isoformat()
        return str(v)

    pbi_sig = [[_norm(v) for v in r.values()] for r in (raw_records or [])]
    hmis_sig = sorted(
        (
            str(pc.get("mrn") or ""),
            str(pc.get("bed") or ""),
            str(pc.get("name") or ""),
        )
        for pc in (pending_cases or [])
        if isinstance(pc, dict)
    )
    payload = json.dumps({"pbi": pbi_sig, "hmis": hmis_sig}, ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _matches_restored_override(
    name: str,
    mrn: str,
    admission_date: Optional[str],
    restored_overrides: list[dict[str, Any]],
) -> bool:
    c_mrn = clean_mrn_str(mrn)
    for ov in restored_overrides or []:
        if not isinstance(ov, dict):
            continue
        ov_mrn = clean_mrn_str(ov.get("mrn") or "")
        ov_name = str(ov.get("name") or "").strip()
        if (c_mrn and ov_mrn and c_mrn == ov_mrn) or (name and ov_name and is_name_match(name, ov_name)):
            ov_adm = ov.get("admissionDate") or ov.get("date")
            if admission_date and ov_adm:
                if is_readmission_after_discharge(admission_date, str(ov_adm)):
                    # Newer admission than the overridden one; do not suppress future discharge checks
                    continue
            return True
    return False


def reconcile_hmis_pending_discharges(
    pending_cases: list[dict[str, str]],
    records: list[NormalizedPatientRecord],
    already_disc: list[dict[str, Any]],
    manual_names: list[str],
    manual_mrns: set[str],
    manual_discharges: list[dict[str, str]],
    restored_overrides: list[dict[str, Any]],
    cairo_time_str: str,
    dry_run: bool = False,
) -> int:
    """
    Reconciles HMIS Nurse Portal 'Pending Discharge' (FinancialDischarge) cases in-place:
    1. Scrubs any companion beds that previously leaked into discharged/manual lists.
    2. Auto-reverses stale `hmis_pending_discharge` entries when HMIS no longer marks them
       FinancialDischarge and the patient is still active in Power BI (never touches staff manual discharges).
    3. Adds active non-companion, non-ER, non-dialysis, non-overridden pending cases with full rawRow.
    Returns count of newly added (or would-add in dry_run) cases.
    """
    # Step A: Scrub any companion bed entries from discharged & manual lists
    scrubbed_names: list[str] = []
    scrubbed_mrns: set[str] = set()
    kept_disc: list[dict[str, Any]] = []
    for dp in already_disc:
        if isinstance(dp, dict) and (dp.get("isCompanion") or is_companion_bed(dp.get("room") or "")):
            nm = str(dp.get("name") or "").strip()
            m = clean_mrn_str(dp.get("mrn") or "")
            if nm:
                scrubbed_names.append(nm)
            if m:
                scrubbed_mrns.add(m)
            log(f"[HMIS Pending] Scrubbed companion bed from discharged list: {nm} ({dp.get('room')})")
            continue
        kept_disc.append(dp)
    already_disc[:] = kept_disc

    # Step B: Auto-reverse hmis_pending_discharge entries when HMIS cleared FinancialDischarge and patient is active in Power BI
    def _is_still_pending(dp_name: str, dp_mrn: str) -> bool:
        for pc in pending_cases:
            pc_m = clean_mrn_str(pc.get("mrn") or "")
            if (dp_mrn and pc_m and dp_mrn == pc_m) or (dp_name and is_name_match(dp_name, pc.get("name") or pc.get("name_en") or "")):
                return True
        return False

    reversed_disc: list[dict[str, Any]] = []
    for dp in already_disc:
        if isinstance(dp, dict) and dp.get("source") == "hmis_pending_discharge":
            dp_name = str(dp.get("name") or "").strip()
            dp_mrn = clean_mrn_str(dp.get("mrn") or "")
            still_in_pbi = any(
                (dp_mrn and r.clean_mrn and dp_mrn == r.clean_mrn) or (dp_name and is_name_match(dp_name, r.name))
                for r in records
            )
            if still_in_pbi and not _is_still_pending(dp_name, dp_mrn):
                if dp_name:
                    scrubbed_names.append(dp_name)
                if dp_mrn:
                    scrubbed_mrns.add(dp_mrn)
                log(f"[HMIS Pending] Auto-reversed cleared FinancialDischarge back to active: {dp_name} (MRN {dp_mrn})")
                continue
        reversed_disc.append(dp)
    already_disc[:] = reversed_disc

    if scrubbed_names or scrubbed_mrns:
        manual_names[:] = [
            mn for mn in manual_names
            if not any(is_name_match(mn, sn) for sn in scrubbed_names)
        ]
        for sm in scrubbed_mrns:
            manual_mrns.discard(sm)
        manual_discharges[:] = [
            md for md in manual_discharges
            if not (
                (md.get("mrn") and clean_mrn_str(md.get("mrn")) in scrubbed_mrns)
                or (md.get("name") and any(is_name_match(md.get("name"), sn) for sn in scrubbed_names))
                or is_companion_bed(md.get("room") or "")
            )
        ]

    # Step C: Process current HMIS FinancialDischarge cases
    new_count = 0
    for pc in pending_cases:
        label = f"{pc['name'] or pc['name_en']} (MRN {pc['mrn']}, {pc['bed']})"
        if is_companion_bed(pc["bed"]):
            log(f"[HMIS Pending] Skipped companion bed: {label}")
            continue
        if is_dialysis_room(pc["bed"]):
            log(f"[HMIS Pending] Skipped dialysis case: {label}")
            continue
        if RE_ER_ROOM.search(f"{pc['bed']} - {pc.get('structure', '')}"):
            log(f"[HMIS Pending] Skipped ER case: {label}")
            continue
        match_rec = next((r for r in records if pc["mrn"] and r.clean_mrn == pc["mrn"]), None)
        if not match_rec and pc.get("name"):
            match_rec = next((r for r in records if is_name_match(r.name, pc["name"])), None)
        p_name = (match_rec.name if match_rec else pc["name"]) or pc["name_en"]
        eff_mrn = (match_rec.clean_mrn if match_rec else pc["mrn"]) or pc["mrn"]
        eff_adm = match_rec.admission_date if match_rec else pc.get("admission_date")

        if _matches_restored_override(p_name, eff_mrn, eff_adm, restored_overrides):
            log(f"[HMIS Pending] Skipped user-restored override: {label}")
            continue

        if is_patient_manually_discharged(
            pc["name"], pc["mrn"], manual_names, manual_mrns,
            admission_date=(match_rec.admission_date if match_rec else None),
            manual_discharges=manual_discharges,
        ):
            log(f"[HMIS Pending] Already discharged, skipping: {label}")
            continue
        if any(
            isinstance(dp, dict) and (
                (pc["mrn"] and clean_mrn_str(dp.get("mrn") or "") == pc["mrn"])
                or is_name_match(dp.get("name"), p_name)
            ) and not (
                match_rec and is_readmission_after_discharge(
                    match_rec.admission_date, dp.get("dischargeDate") or dp.get("date")
                )
            )
            for dp in already_disc
        ):
            log(f"[HMIS Pending] Already in cumulative discharged, skipping: {label}")
            continue
        new_count += 1
        if dry_run:
            log(f"[HMIS Pending][DRY-RUN] Would add to cumulative discharged: {label}")
            continue
        disc_room = clean_room_str(match_rec.bed if match_rec else pc["bed"])
        disc_mrn = eff_mrn
        already_disc.append({
            "room": disc_room,
            "mrn": disc_mrn,
            "name": p_name,
            "physician": match_rec.physician if match_rec else "",
            "contractor": match_rec.contractor if match_rec else "",
            "date": (match_rec.admission_date if match_rec else "") or "",
            "dischargeDate": cairo_time_str,
            "dischargeType": "manual",
            "source": "hmis_pending_discharge",
            "rawRow": build_raw_row_from_record(match_rec),
        })
        manual_names.append(p_name)
        if disc_mrn:
            manual_mrns.add(disc_mrn)
        manual_discharges.append({
            "name": p_name,
            "mrn": disc_mrn,
            "discharge_date": cairo_time_str,
            "room": disc_room,
        })
        log(f"[HMIS Pending] Added to cumulative discharged: {label}")
    if new_count:
        log(f"[HMIS Pending] {new_count} new case(s) {'detected (dry-run, nothing written)' if dry_run else 'added'}.")
    return new_count


# --- CLASSIFICATION HELPERS ---

def is_doctor_case_or_physician_payment(
    fin_status: str,
    contractor: str,
    payment_by: str,
    notes: str = "",
    name: str = "",
    physician: str = "",
    visit_type: str = ""
) -> bool:
    """
    Evaluates whether an admission should be excluded from patient debts.
    Business Rule:
    - When a patient is a DoctorCase AND contractor is Cash AND PaymentBy is Patient (or empty, i.e. not Physician),
      they MUST BE INCLUDED in Cash Debts (returns False).
    - When PaymentBy is Physician (or contractor/financial status is Physician), they are EXCLUDED (returns True).
    """
    f_low = (fin_status or "").lower().strip()
    m_low = (contractor or "").lower().strip()
    l_low = (payment_by or "").lower().strip()
    n_low = (notes or "").lower().strip()
    d_low = (name or "").lower().strip()
    phys_low = (physician or "").lower().strip()
    v_low = (visit_type or "").lower().strip()

    has_patient_payment = l_low in ("patient", "مريض", "cash", "نقدي", "نقدى", "self", "")
    has_cash_kw = any(kw in m_low or kw in f_low for kw in ("cash", "كاش", "نقدي", "نقدى"))
    is_cash_contractor = has_cash_kw or (
        m_low in ("", "elite", "بدون جهة", "بدون جهه", "عميل", "افراد", "أفراد", "self", "private", "personal")
        and not any(kw in f_low for kw in ("insured", "تأمين", "تامين", "تعاقد"))
    )

    physician_payment_kws = ("physician", "طبيب", "فيزيشن", "doctor", "دكتور", "other ex")
    if any(kw in l_low for kw in physician_payment_kws):
        return True

    if (
        m_low in ("طبيب", "physician", "doctor", "دكتور")
        or m_low.startswith(("د/", "د.", "dr.", "dr "))
        or f_low in ("طبيب", "physician", "doctor", "دكتور")
    ):
        return True

    if l_low and not has_patient_payment:
        if phys_low and l_low == phys_low:
            return True
        if l_low != d_low:
            return True

    notes_phys_kws = (
        "حساب الطبيب", "حساب الدكتور", "دفع بواسطة الطبيب",
        "على حساب الطبيب", "payment by physician", "paid by doctor", "physician payment"
    )
    if any(kw in n_low for kw in notes_phys_kws):
        return True

    dc_keywords = (
        "doctor case", "doctor_case", "doctorcase", "doctor-case",
        "حالة طبيب", "حاله طبيب", "حالة دكتور", "حاله دكتور",
        "cash doctor", "كاش طبيب", "كاش دكتور", "doctor case surgery",
        "طرف دكتور", "طرف د.", "تبع دكتور", "تبع د.",
        "توصية دكتور", "توصيه دكتور", "مجاملة دكتور", "مجامله دكتور",
        "خصم دكتور", "خصم طبيب"
    )
    combined = f" {v_low} {l_low} {f_low} {m_low} {n_low} "
    is_doctor_case = any(
        kw in v_low or kw in l_low or kw in f_low or kw in m_low or kw in n_low or kw in d_low
        for kw in dc_keywords
    ) or bool(RE_DC_KW.search(combined))

    if is_doctor_case:
        if is_cash_contractor and has_patient_payment:
            return False
        return True

    return False


GLOBAL_EXCLUSION_KWS: Final[tuple[str, ...]] = (
    "homecare", "home care",
    "wellbaby", "well baby",
    "endoscopy operation theatre", "operation room", "cath lab operation theatre",
    "day case", "daycase",
    "dialysis", "diyalsis room", "diyalsis"
)


def is_operating_room_bed(bed_str: str) -> bool:
    if not bed_str:
        return False
    b_low = bed_str.strip().lower()
    return (
        b_low in ("or", "o.r", "or1", "or2", "or3", "or4", "or5", "or6", "عمليات", "غرفة عمليات")
        or b_low.startswith(("or-", "or ", "or -"))
    )


def is_excluded_from_inpatient_census(
    bed: str,
    floor: str = "",
    contractor: str = "",
    financial_status: str = "",
    name: str = ""
) -> bool:
    """Matches server.ts KEYWORDS_TO_EXCLUDE + isOperatingRoom + isCompanionBed for 100% census & subsheet parity."""
    if is_operating_room_bed(bed) or is_companion_bed(bed):
        return True
    combined = f"{bed} {floor} {contractor} {financial_status} {name}".lower()
    return any(kw in combined for kw in GLOBAL_EXCLUSION_KWS)


def is_clinical_progress_note_str(s: str) -> bool:
    """Detects SBAR / clinical progress notes so they never pollute the Refined Companion Table."""
    if not s:
        return False
    low = s.strip().lower()
    if len(low) > 120:
        return True
    clinical_kws = (
        "sbar", "vital signs", "temp:", "bp:", "hr:", "rr:", "spo2",
        "gcs", "consciousness", "patient admitted", "assessment:"
    )
    return any(kw in low for kw in clinical_kws)


def is_dialysis_room(room_str: str) -> bool:
    """Detects whether a bed string identifies a dialysis station."""
    if not room_str:
        return False
    r = str(room_str).strip().lower()
    room_kws = (
        "dialysis", "diyalsis", "dialys", "hemodialysis", "haemodialysis",
        "hemo dialysis", "haemo dialysis", "غسيل", "استصفاء", "ديلزة"
    )
    if any(kw in r for kw in room_kws):
        return True
    return bool(RE_HD_CHAIR.search(r)) and "icu" not in r and "ccu" not in r


def is_procedure_or_temporary_room(room_str: str) -> bool:
    """Checks whether a room represents a non-inpatient procedural room."""
    if not room_str:
        return True
    r = str(room_str).strip().lower()
    if r in ("or", "o.r", "or1", "or2", "or3", "or4", "or5", "or6", "عمليات", "غرفة عمليات"):
        return True
    if r.startswith(("or-", "or ", "or -")):
        return True
    proc_keywords = ("theatre", "cath lab", "dialysis", "diyalsis", "endoscopy", "recovery", "pacu", "holding")
    return any(kw in r for kw in proc_keywords)


# --- MAIN PIPELINE: FETCH & SYNC ---

ORDERED_POWERBI_COLUMNS: Final[list[str]] = [
    "Admission Date",          # 0  -> 'No filters applied'
    "Bed#",                    # 1  -> 'Unnamed: 1'
    "MRN",                     # 2  -> 'Unnamed: 2'
    "Patient Name",            # 3  -> 'Unnamed: 3'
    "Mobile",                  # 4  -> 'Unnamed: 4'
    "FinancialStatus",         # 5  -> 'Unnamed: 5'
    "Age",                     # 6  -> 'Unnamed: 6'
    "Floor Name",              # 7  -> 'Unnamed: 7'
    "AllNotes",                # 8  -> 'Unnamed: 8'
    "VisitType",               # 9  -> 'Unnamed: 9'
    "Payment By",              # 10 -> 'Unnamed: 10'
    "FloorStructureName_EN",   # 11 -> 'Unnamed: 11'
    "Contractor Name",         # 12 -> 'Unnamed: 12'
    "DRG",                     # 13 -> 'Unnamed: 13'
    "Created By DIG",          # 14 -> 'Unnamed: 14'
    "DRG Diagnosis",           # 15 -> 'Unnamed: 15'
    "LOS",                     # 16 -> 'Unnamed: 16'
    "GLOS",                    # 17 -> 'Unnamed: 17'
    "Date Of Patients",        # 18 -> 'Unnamed: 18'
    "ALOS",                    # 19 -> 'Unnamed: 19'
    "ICD-10",                  # 20 -> 'Unnamed: 20'
    "Payments",                # 21 -> 'Unnamed: 21'
    "TreatingPhysicianName",    # 22 -> 'Unnamed: 22'
    "Specialty",               # 23 -> 'Unnamed: 23'
    "Weight",                  # 24 -> 'Unnamed: 24'
    "Invoice Total",           # 25 -> 'Unnamed: 25'
    "SSO",                     # 26 -> 'Unnamed: 26'
    "Difference",              # 27 -> 'Unnamed: 27'
    "LTC Weight",              # 28 -> 'Unnamed: 28'
    "LTC GLOS",                # 29 -> 'Unnamed: 29'
    "PrograssNotes",           # 30 -> 'Unnamed: 30'
    # NOTE: "Discharge Expected Date" (Legacy slot 31) is intentionally omitted from DirectQuery select
    # because the underlying SQL view column hangs indefinitely (>90s timeout). Slot 31 is preserved in legacy reconstruction.
    "HandOver Creation Date",  # 31 -> Legacy 'Unnamed: 32'
    "HandOver",                # 32 -> Legacy 'Unnamed: 33'
    "OR Notes",                # 33 -> Legacy 'Unnamed: 34'
    "Operations",              # 34 -> Legacy 'Unnamed: 35'
    "Elite ALOS",              # 35 -> Legacy 'Unnamed: 36'
    "Elite Weight",            # 36 -> Legacy 'Unnamed: 37'
    "Medication Names",        # 37 -> Legacy 'Unnamed: 38'
    "Intial Assessment",       # 38 -> Legacy 'Unnamed: 39'
    "VTE Summary"              # 39 -> Legacy 'Unnamed: 40'
]


def get_powerbi_model_info(auth: Optional[Any] = None) -> tuple[str, Optional[dict[str, Any]]]:
    """Dynamically retrieves the active report modelId and exploration metadata from modelsAndExploration."""
    fallback_id = "1874049876"
    try:
        report_base = POWERBI_EXPORT_URL.rsplit("/export/", 1)[0]
        meta_url = f"{report_base}/modelsAndExploration"
        resp = requests.get(meta_url, auth=auth, timeout=10)
        if resp.status_code == 200:
            data = resp.json()
            models = data.get("models", [])
            model_id = str(models[0]["id"]) if (models and "id" in models[0]) else fallback_id
            return model_id, data
    except Exception as e:
        log(f"Notice: Dynamic modelId discovery fallback to {fallback_id}: {e}", level="warning")
    return fallback_id, None


def get_powerbi_model_id(auth: Optional[Any] = None) -> str:
    """Dynamically retrieves the active report modelId from modelsAndExploration, falling back to 1874049876."""
    model_id, _ = get_powerbi_model_info(auth=auth)
    return model_id


def build_powerbi_payload(model_id: str = "1874049876", columns: Optional[list[str]] = None) -> dict[str, Any]:
    """Constructs the executeSemanticQueryRequest payload matching the active Power BI report schema."""
    active_cols = columns if columns is not None else ORDERED_POWERBI_COLUMNS
    select_objs = [
        {
            "Column": {
                "Expression": {"SourceRef": {"Source": "b"}},
                "Property": col
            },
            "Name": f"BedOccupancyMedicalDirector_soussi.{col}"
        }
        for col in active_cols
    ]
    export_cols = [
        {
            "QueryName": f"BedOccupancyMedicalDirector_soussi.{col}",
            "Name": col
        }
        for col in active_cols
    ]
    return {
        "exportDataType": 0,
        "executeSemanticQueryRequest": {
            "version": "1.0.0",
            "queries": [
                {
                    "Query": {
                        "Commands": [
                            {
                                "SemanticQueryDataShapeCommand": {
                                    "Query": {
                                        "Version": 2,
                                        "From": [{"Name": "b", "Entity": "BedOccupancyMedicalDirector_soussi", "Type": 0}],
                                        "Select": select_objs,
                                        "OrderBy": []
                                    },
                                    "Binding": {
                                        "Primary": {"Groupings": [{"Projections": list(range(len(active_cols))), "Subtotal": 0}]},
                                        "DataReduction": {"Primary": {"Top": {"Count": 1000000}}, "Secondary": {"Top": {"Count": 100}}},
                                        "Version": 1
                                    }
                                }
                            },
                            {
                                "ExportDataCommand": {
                                    "Columns": export_cols,
                                    "Ordering": list(range(len(active_cols))),
                                    "FiltersDescription": "No filters applied"
                                }
                            }
                        ]
                    }
                }
            ],
            "cancelQueries": [],
            "modelId": model_id,
            "userPreferredLocale": "en-US"
        }
    }


def build_fallback_visual_payload(model_id: str, exploration_data: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """Extracts the largest tableEx visual prototypeQuery from modelsAndExploration as a resilient fallback."""
    if not exploration_data:
        return None
    try:
        best_selects: list[dict[str, Any]] = []
        best_from: list[dict[str, Any]] = []
        for sec in exploration_data.get("exploration", {}).get("sections", []):
            for vc in sec.get("visualContainers", []):
                cfg = json.loads(vc.get("config", "{}"))
                sv = cfg.get("singleVisual", {})
                if sv.get("visualType") == "tableEx":
                    pq = sv.get("prototypeQuery", {})
                    sels = pq.get("Select", [])
                    if len(sels) > len(best_selects):
                        best_selects = sels
                        best_from = pq.get("From", [{"Name": "b", "Entity": "BedOccupancyMedicalDirector_soussi", "Type": 0}])
        if len(best_selects) < 10:
            return None
        clean_selects = []
        export_cols = []
        has_mrn_col = False
        source_alias = best_from[0].get("Name", "b") if best_from else "b"
        entity_name = best_from[0].get("Entity", "BedOccupancyMedicalDirector_soussi") if best_from else "BedOccupancyMedicalDirector_soussi"
        for s_item in best_selects:
            q_name = s_item.get("Name", "")
            disp_name = s_item.get("NativeReferenceName") or (
                s_item.get("Column", {}).get("Property")
                or s_item.get("Aggregation", {}).get("Expression", {}).get("Column", {}).get("Property")
                or q_name.split(".")[-1]
            )
            if str(disp_name).strip().lower() == "mrn":
                has_mrn_col = True
            s_copy = {k: v for k, v in s_item.items() if k != "NativeReferenceName"}
            clean_selects.append(s_copy)
            export_cols.append({"QueryName": q_name, "Name": disp_name})
        if not has_mrn_col:
            mrn_qname = f"{entity_name}.MRN"
            clean_selects.append({
                "Column": {
                    "Expression": {"SourceRef": {"Source": source_alias}},
                    "Property": "MRN"
                },
                "Name": mrn_qname
            })
            export_cols.append({"QueryName": mrn_qname, "Name": "MRN"})
        return {
            "exportDataType": 0,
            "executeSemanticQueryRequest": {
                "version": "1.0.0",
                "queries": [{
                    "Query": {
                        "Commands": [
                            {
                                "SemanticQueryDataShapeCommand": {
                                    "Query": {
                                        "Version": 2,
                                        "From": best_from,
                                        "Select": clean_selects,
                                        "OrderBy": []
                                    },
                                    "Binding": {
                                        "Primary": {"Groupings": [{"Projections": list(range(len(clean_selects))), "Subtotal": 0}]},
                                        "DataReduction": {"Primary": {"Top": {"Count": 1000000}}, "Secondary": {"Top": {"Count": 100}}},
                                        "Version": 1
                                    }
                                }
                            },
                            {
                                "ExportDataCommand": {
                                    "Columns": export_cols,
                                    "Ordering": list(range(len(clean_selects))),
                                    "FiltersDescription": "No filters applied"
                                }
                            }
                        ]
                    }
                }],
                "cancelQueries": [],
                "modelId": model_id,
                "userPreferredLocale": "en-US"
            }
        }
    except Exception:
        return None


POWERBI_PAYLOAD_DICT: Final[dict[str, Any]] = build_powerbi_payload("1874049876")

# Track last synced dataset hash & timestamp for same-day deduplication (P1 Egress Optimization)
_last_synced_df_hash: str = ""
_last_synced_cairo_date: str = ""
_last_synced_meta_updated_at: str = ""
_last_known_mrns_by_name: dict[str, str] = {}
_in_memory_or_count: int = 0
_last_synced_or_hash: str = ""
_last_synced_or_cairo_date: str = ""
_last_or_sync_ts: float = 0.0


def fetch_powerbi_and_sync(max_attempts: int = 4) -> bool:
    """Executes single-pass live synchronization between Power BI, Relational Postgres, and RTDB."""
    global _last_synced_df_hash, _last_synced_cairo_date, _last_synced_meta_updated_at, _last_known_mrns_by_name
    attempt = 0
    while attempt < max_attempts:
        try:
            # FIX: Initialize current UTC timestamp at the start of every sync run to prevent UnboundLocalError
            now_dt = datetime.datetime.now(datetime.timezone.utc)
            now_iso = now_dt.isoformat()

            cairo_now = get_cairo_now()
            cairo_date_str = cairo_now.strftime("%Y-%m-%d")
            cairo_time_str = cairo_now.strftime("%d-%m-%Y %H:%M")
            is_1159_pm = (cairo_now.hour == 23 and cairo_now.minute >= 58)

            log("Fetching live dataset from Power BI...")
            auth = HttpNtlmAuth(POWERBI_USER, POWERBI_PASS) if POWERBI_USER else None
            active_model_id, exploration_data = get_powerbi_model_info(auth=auth)
            current_payload = build_powerbi_payload(active_model_id)
            try:
                response = requests.post(
                    POWERBI_EXPORT_URL,
                    json=current_payload,
                    auth=auth,
                    timeout=(10, min(35, POWERBI_TIMEOUT))
                )
                response.raise_for_status()
            except Exception as primary_err:
                fallback_payload = build_fallback_visual_payload(active_model_id, exploration_data)
                if fallback_payload:
                    log(f"Primary 40-col export failed ({primary_err}); falling back to live report visual query...", level="warning")
                    response = requests.post(
                        POWERBI_EXPORT_URL,
                        json=fallback_payload,
                        auth=auth,
                        timeout=(10, min(35, POWERBI_TIMEOUT))
                    )
                    response.raise_for_status()
                else:
                    raise

            df = pd.read_excel(io.BytesIO(response.content))
            if df.empty:
                log("Power BI returned empty dataset. Skipping cycle.", level="warning")
                return True

            is_30_col = len(df.columns) < 35

            # Dynamic column mapping: scan first 10 rows for >= 2 recognized occupancy header keywords
            # Ignore long narrative cells (>35 chars), multiline strings, or actual room values (e.g. "Bed 417")
            header_row_idx = 0
            for r_idx in range(min(10, len(df))):
                row_strs = [
                    str(x).lower().strip()
                    for x in df.iloc[r_idx].values
                    if pd.notna(x)
                    and 0 < len(str(x).strip()) <= 35
                    and "\n" not in str(x)
                    and not re.match(r"^(bed|room|غرفة|سرير)\s*\d+", str(x).strip(), re.IGNORECASE)
                ]
                match_cnt = sum(1 for s in row_strs if any(k in s for k in [
                    'bed', 'room', 'patient', 'name', 'mrn', 'admission', 'invoice', 'remaining', 'handover', 'los'
                ]))
                if match_cnt >= 2:
                    header_row_idx = r_idx
                    break

            header_row: dict[Any, Any] = df.iloc[header_row_idx].to_dict()
            col_map: dict[str, str] = {}
            for col_key, header_val in header_row.items():
                if pd.notna(header_val):
                    h_str = str(header_val).strip()
                    if not h_str or len(h_str) > 40 or "\n" in h_str:
                        continue
                    col_map[h_str] = col_key
                    col_map[h_str.lower()] = col_key
                    clean_h = re.sub(r'[^a-z0-9\u0600-\u06FF]', '', h_str.lower())
                    if clean_h:
                        col_map[clean_h] = col_key

            def get_val(row: dict[str, Any], possible_names: list[str]) -> Any:
                # Pass 1: Check if any named header in possible_names exists in col_map.
                # When the sheet has a header row (col_map is non-empty), only match named headers
                # so absent columns cleanly return "" instead of reading shifted "Unnamed: X" indices.
                for name in possible_names:
                    if name.lower().startswith("unnamed:"):
                        continue
                    key = col_map.get(name) or col_map.get(name.lower())
                    if not key:
                        clean_n = re.sub(r'[^a-z0-9\u0600-\u06FF]', '', name.lower())
                        key = col_map.get(clean_n)
                    if key is not None:
                        return row.get(key) if pd.notna(row.get(key)) else ""
                    if name in row:
                        return row.get(name) if pd.notna(row.get(name)) else ""
                if col_map:
                    return ""

                # Pass 2: Fallback to positional "Unnamed: X" keys only when no header row was found
                for name in possible_names:
                    if not name.lower().startswith("unnamed:"):
                        continue
                    if is_30_col and name not in ("Unnamed: 0", "Unnamed: 1"):
                        continue
                    if pd.notna(row.get(name)):
                        return row.get(name)
                return ""

            def clean_val(val: Any) -> Any:
                if pd.isna(val):
                    return None
                if isinstance(val, (datetime.date, datetime.datetime, pd.Timestamp)):
                    return val.isoformat()
                return val

            raw_records = df.iloc[header_row_idx + 1:].to_dict(orient="records")
            pending_cases = fetch_hmis_pending_discharges() if HMIS_PENDING_ENABLED else []

            # Same-day content hash deduplication (P1 Egress Optimization):
            # If Power BI AND HMIS Pending Discharge exported the exact same records on the same Cairo date,
            # and no external dashboard edit occurred in Supabase since our last commit, skip redundant upsert.
            current_df_hash = compute_sync_content_hash(raw_records, pending_cases)
            is_forced_now = os.getenv("FORCE_SYNC_NOW", "").strip() == "1" or "--force" in sys.argv
            if (
                not is_forced_now
                and not is_1159_pm
                and current_df_hash == _last_synced_df_hash
                and cairo_date_str == _last_synced_cairo_date
            ):
                try:
                    session = get_supabase_session()
                    meta_chk = session.get(
                        f"{SUPABASE_REST_URL}?path=eq.state/metadata&select=updated_at",
                        timeout=10,
                        verify=SUPABASE_SSL_VERIFY,
                    )
                    if meta_chk.status_code == 200 and meta_chk.json():
                        db_meta_ts = str(meta_chk.json()[0].get("updated_at") or "")
                        if db_meta_ts and db_meta_ts == _last_synced_meta_updated_at:
                            log("[Sync Dedup] Power BI dataset unchanged since last sync; skipping redundant state download & upsert.")
                            return True
                except Exception:
                    pass

            # 1. Fetch pre-existing state and active manual discharges guard (FAIL-CLOSED: never overwrite on failed read)
            existing = fetch_existing_supabase_state(cairo_date_str)
            if not existing.get("fetch_ok", False):
                log(
                    f"[Sync Safety Abort] Skipping commit because existing Supabase state could not be fetched "
                    f"({existing.get('fetch_error') or 'unknown error'}). Existing discharges, dialysis, entries & transfers preserved.",
                    level="error",
                )
                return False
            manual_names = existing.get("manually_discharged_names", [])
            manual_mrns = set(existing.get("manually_discharged_mrns", []))
            manual_discharges = existing.get("manual_discharges", [])
            if manual_names or manual_mrns:
                log(f"[Sync Guard] Active manual discharges recognized: {len(manual_names)} names, {len(manual_mrns)} MRNs.")

            # Build phonebook lookup from existing registry & occupancy so fallback visual queries retain known MRNs
            known_mrns_by_name: dict[str, str] = {}
            for rk, rv in (existing.get("registry") or {}).items():
                if isinstance(rv, dict):
                    r_name = str(rv.get("name") or rk or "").strip()
                    r_mrn = clean_mrn_str(rv.get("mrn"))
                    if r_name and r_mrn and not r_mrn.startswith("UNKNOWN-") and any(c.isdigit() for c in r_mrn):
                        norm_rn = normalize_arabic_name(r_name)
                        if norm_rn:
                            known_mrns_by_name[norm_rn] = r_mrn
            for occ_r in (existing.get("occupancy_current") or []):
                if isinstance(occ_r, (list, tuple)) and len(occ_r) >= 4:
                    c2 = clean_mrn_str(occ_r[2])
                    c3 = str(occ_r[3] or "").strip()
                    if c2 and c3 and not c2.startswith("UNKNOWN-") and any(c.isdigit() for c in c2) and not any("\u0600" <= ch <= "\u06FF" for ch in c2):
                        norm_rn = normalize_arabic_name(c3)
                        if norm_rn:
                            known_mrns_by_name[norm_rn] = c2

            # 2. Unified Single-Pass Parsing & Domain Classification
            records: list[NormalizedPatientRecord] = []
            for row in raw_records:
                raw_bed = str(get_val(row, ["Bed#", "BedName_EN", "Bed", "Room", "Bed No", "الغرفة", "غرفة", "السرير", "سرير", "Unnamed: 1"])).strip()
                bed_str = clean_room_str(raw_bed)
                # Skip header row, empty beds, or companion beds
                if not bed_str or bed_str.lower() in ("bed#", "bed", "room", "الغرفة", "غرفة", "السرير", "سرير", "unnamed: 1") or "no filters" in bed_str.lower() or is_companion_bed(bed_str):
                    continue

                raw_mrn = str(get_val(row, ["MRN", "PatientBarcode", "Patient ID", "ID", "Patient MRN", "رقم المريض", "الملف", "رقم الملف"])).strip()
                # Guard against MRN matching full names or non-digits when column is absent or shifted
                if raw_mrn and (any("\u0600" <= ch <= "\u06FF" for ch in raw_mrn) or not any(ch.isdigit() for ch in raw_mrn)):
                    raw_mrn = ""
                clean_m = clean_mrn_str(raw_mrn) if raw_mrn else ""
                p_name = str(get_val(row, ["Patient Name", "Patient", "EnglishFullName", "Name", "المريض", "اسم المريض", "الاسم", "اسم الحالة", "Unnamed: 3"]) or "").strip()
                if (not p_name or p_name.isdigit() or is_clinical_progress_note_str(p_name)) and is_30_col and pd.notna(row.get("Unnamed: 2")):
                    p_name = str(row.get("Unnamed: 2")).strip()

                if not p_name or p_name.isdigit() or is_clinical_progress_note_str(p_name) or p_name.lower() in ("patient", "المريض", "name", "unknown", "englishfullname", "patient name"):
                    continue

                if not clean_m:
                    norm_pn = normalize_arabic_name(p_name)
                    if norm_pn and norm_pn in known_mrns_by_name:
                        clean_m = known_mrns_by_name[norm_pn]

                ad_val = clean_date(get_val(row, [
                    "Admission Date", "AdmissionDate", "Date", "تاريخ الدخول", "التاريخ",
                    "BedoCCupancy_Soussi.AdmissionDate", "No filters applied", "Unnamed: 0"
                ]))
                if not ad_val:
                    first_col_key = list(row.keys())[0] if len(row) > 0 else None
                    if first_col_key and pd.notna(row.get(first_col_key)):
                        candidate = clean_date(row.get(first_col_key))
                        if candidate and str(candidate).lower() not in ("admissiondate", "admission date"):
                            ad_val = candidate

                mob_val = clean_phone(get_val(row, ["Mobile", "DefaultMobile", "Phone", "الجوال", "الهاتف", "Unnamed: 4"]))
                if not mob_val and not is_30_col:
                    m4 = clean_phone(row.get("Unnamed: 4"))
                    mob_val = m4 if len(m4) >= 7 else ""
                if len(mob_val) < 7:
                    mob_val = ""

                t_inv = float(clean_num(get_val(row, ["Invoice Total", "Sum of FTotal", "FTotal", "Total Invoice", "Total Amount", "Total", "إجمالي الفاتورة", "الاجمالي", "Unnamed: 25"])))
                r_deb = float(clean_num(get_val(row, ["Difference", "Remaining", "Sum of Difference", "Remaining Amount", "Balance", "المتبقي", "الباقي", "Unnamed: 27"])))

                # Deterministic surrogate MRN hashes normalized patient name ONLY (excluding bed) so transfers never alter ID
                det_seed = normalize_arabic_name(p_name) or normalize_room(bed_str) or "patient"
                det_hash = uuid.uuid5(uuid.NAMESPACE_OID, det_seed).hex[:8].upper()
                raw_los = str(get_val(row, ["LOS", "Sum(LOS)", "Unnamed: 16"])).strip()
                clean_los = re.sub(r"[^0-9.]", "", raw_los)
                if (not clean_los or float(clean_los) <= 0) and ad_val:
                    calc_los = calculate_los_from_admission(ad_val)
                    if float(calc_los) > 0:
                        clean_los = calc_los
                los_val = clean_los or raw_los or "0"

                raw_alos = str(get_val(row, ["Elite ALOS", "EliteALOS", "ALOS", "LOS AL", "Target ALOS", "Unnamed: 36"])).strip()

                raw_companion_notes = str(get_val(row, ["AllNotes", "Notes", "Remarks", "ملاحظات", "Unnamed: 8"])).strip()
                if is_clinical_progress_note_str(raw_companion_notes):
                    raw_companion_notes = ""

                raw_handover = str(get_val(row, ["HandOver", "Handover", "PrograssNotes", "Prograssnotes", "Medical Plan AH", "الخطة الطبية", "Unnamed: 33", "Unnamed: 30"])).strip()
                raw_visit_type = str(get_val(row, ["VisitType", "Visit", "VisitTypeGUID", "Visit Type", "نوع الزيارة", "Unnamed: 10"])).strip()

                rec = NormalizedPatientRecord(
                    mrn=clean_m or raw_mrn or f"UNKNOWN-{det_hash}",
                    clean_mrn=clean_m,
                    name=p_name,
                    bed=bed_str,
                    floor=str(get_val(row, ["Floor Name", "FloorName_EN", "FloorStructureName_EN", "Floor", "الطابق", "الدور", "Unnamed: 7"])).strip(),
                    physician=str(get_val(row, ["TreatingPhysicianName", "ConsultantName_EN", "Physician", "Doctor", "الطبيب", "الطبيب المعالج", "Unnamed: 22"])).strip(),
                    admission_date=str(ad_val) if ad_val else None,
                    contractor=str(get_val(row, ["Contractor Name", "ContractorName", "Contractor", "جهة التعاقد", "اسم الجهة", "الجهة والتعاقد", "الجهة", "الشركة", "جهة الدفع", "Unnamed: 12"])).strip(),
                    financial_status=str(get_val(row, ["FinancialStatus", "Financial Status", "Financial Class", "Class", "Type", "الفئة", "نوع", "Unnamed: 5"])).strip(),
                    total_invoice=t_inv,
                    remaining_debt=r_deb,
                    specialty=normalize_specialty(get_val(row, ["Specialty", "Speciality", "Medical Plan X", "التخصص", "Unnamed: 23"])),
                    diagnosis=str(get_val(row, ["ICD-10", "ICD-10 Diagnosis", "DRG Diagnosis", "Diagnosis", "Name", "التشخيص", "Unnamed: 20", "Unnamed: 15"])).strip(),
                    mobile=mob_val,
                    los=los_val,
                    alos=raw_alos or "0",
                    expected_discharge=clean_expected_discharge_date(get_val(row, ["Discharge Expected Date", "DischargeExpectedDate", "Expected Discharge", "Unnamed: 31"])),
                    medications=str(get_val(row, ["Medication Names", "Medications", "Medication", "الأدوية", "Unnamed: 38"])).strip(),
                    initial_assessment=str(get_val(row, ["Intial Assessment", "IntialAssessment", "Initial Assessment", "التقييم الأولي", "Unnamed: 39"])).strip(),
                    vte_summary=str(get_val(row, ["VTE Summary", "VTE", "جلطات", "Unnamed: 40"])).strip(),
                    notes=raw_companion_notes,
                    handover=raw_handover,
                    visit_type=raw_visit_type,
                    payment_by=str(get_val(row, ["Payment By", "PaymentBy", "طريقة الدفع", "الدفع بواسطة", "الدفع", "Unnamed: 11"])).strip(),
                    raw_row=row
                )
                records.append(rec)
                if rec.clean_mrn and rec.name:
                    norm_rn = normalize_arabic_name(rec.name)
                    if norm_rn:
                        known_mrns_by_name[norm_rn] = rec.clean_mrn

            _last_known_mrns_by_name = dict(known_mrns_by_name)

            # 2b. Reconcile HMIS Nurse Portal "Pending Discharge" cases (with companion scrub, override respect & auto-reversal)
            restored_hmis_overrides = existing.get("restored_hmis_overrides") or []
            pre_hmis_discharged = [dict(dp) for dp in (existing.get("discharged") or []) if isinstance(dp, dict)]
            if HMIS_PENDING_ENABLED:
                reconcile_hmis_pending_discharges(
                    pending_cases=pending_cases,
                    records=records,
                    already_disc=existing.get("discharged", []),
                    manual_names=manual_names,
                    manual_mrns=manual_mrns,
                    manual_discharges=manual_discharges,
                    restored_overrides=restored_hmis_overrides,
                    cairo_time_str=cairo_time_str,
                    dry_run=HMIS_PENDING_DRY_RUN,
                )

            # 2c. Non-fatal Room <-> OR transfer side-channel detection (does not alter census or transfers)
            or_transfer_candidates: list[dict[str, Any]] = []
            updated_or_sightings: dict[str, dict[str, Any]] = {}
            try:
                load_local_or_watcher_state()
                merged_or_sightings = dict(existing.get("or_recent_sightings") or {})
                merged_or_sightings.update(_in_memory_or_sightings)
                room_to_or_candidates, updated_inpatient_rooms = detect_room_to_or_transfers(
                    records=records,
                    prev_inpatient_rooms=_in_memory_inpatient_rooms,
                    prev_sightings=merged_or_sightings,
                )
                or_to_room_candidates, updated_or_sightings = detect_or_to_room_transfers(
                    records=records,
                    prev_sightings=merged_or_sightings,
                )
                or_transfer_candidates = room_to_or_candidates + or_to_room_candidates
                _in_memory_or_sightings.clear()
                _in_memory_or_sightings.update(updated_or_sightings)
                _in_memory_inpatient_rooms.clear()
                _in_memory_inpatient_rooms.update(updated_inpatient_rooms)
                save_local_or_watcher_state()
            except Exception as or_det_err:
                log(f"[OR Transfer Sync] Non-fatal error detecting Room<->OR transfers: {or_det_err}", level="warning")

            # 3. Partition Data Streams (Admissions, Debts, Dialysis, Entries, Medical Plans, Companion, LOS)
            rpc_payload: list[dict[str, Any]] = []
            active_records: list[NormalizedPatientRecord] = []
            deduplicated_patient_map: dict[str, NormalizedPatientRecord] = {}
            cash_debts: list[dict[str, Any]] = []
            insured_debts: list[dict[str, Any]] = []
            dialysis_cases: list[dict[str, Any]] = []
            today_entries: list[dict[str, Any]] = []
            medical_plans_list: list[dict[str, Any]] = []
            companion_status_list: list[dict[str, Any]] = []
            los_data_list: list[dict[str, Any]] = []

            for rec in records:
                # Guard against manually discharged patients (skip only if NOT re-admitted after discharge)
                if is_patient_manually_discharged(
                    rec.name, rec.clean_mrn, manual_names, manual_mrns,
                    admission_date=rec.admission_date, manual_discharges=manual_discharges
                ):
                    continue
                is_same_manual_mrn = bool(rec.clean_mrn and rec.clean_mrn in manual_mrns)
                is_same_manual_unbound_name = (
                    not rec.clean_mrn and any(is_name_match(rec.name, mn) for mn in manual_names)
                )
                if is_same_manual_mrn or is_same_manual_unbound_name:
                    log(f"[Sync Guard] Re-admission detected after manual discharge: {rec.name} (MRN {rec.clean_mrn or rec.mrn}, {rec.bed}, adm {rec.admission_date}) — keeping active.")
                    if is_same_manual_unbound_name:
                        manual_names = [mn for mn in manual_names if not is_name_match(rec.name, mn)]
                    elif rec.clean_mrn:
                        matched_norm_names = {
                            normalize_arabic_name(d.get("name") or "")
                            for d in manual_discharges
                            if clean_mrn_str(d.get("mrn") or "") == rec.clean_mrn and d.get("name")
                        }
                        manual_names = [mn for mn in manual_names if normalize_arabic_name(mn) not in matched_norm_names]
                        manual_mrns.discard(rec.clean_mrn)

                active_records.append(rec)

                # Deduplicate patients preferring inpatient rooms over procedure rooms (matches server.ts extractRawPatientsFromRows)
                p_key = f"mrn:{rec.clean_mrn}" if rec.clean_mrn else f"name:{normalize_arabic_name(rec.name)}"
                if p_key in deduplicated_patient_map:
                    ex_rec = deduplicated_patient_map[p_key]
                    if is_procedure_or_temporary_room(ex_rec.bed) and not is_procedure_or_temporary_room(rec.bed):
                        deduplicated_patient_map[p_key] = rec
                else:
                    deduplicated_patient_map[p_key] = rec

                b_low = rec.bed.lower()
                is_or_room = is_operating_room_bed(rec.bed)
                is_proc_room = is_procedure_or_temporary_room(rec.bed)
                is_excluded_census = is_excluded_from_inpatient_census(rec.bed, rec.floor, rec.contractor, rec.financial_status, rec.name)

                # A. Relational RPC Payload (active inpatient rooms only, matching server.ts syncOccupancyToRelationalSchema)
                if not is_or_room and not is_proc_room and not is_excluded_census:
                    rpc_payload.append({
                        "MRN": rec.mrn,
                        "Patient": rec.name,
                        "Bed#": rec.bed,
                        "Floor Name": rec.floor,
                        "TreatingPhysicianName": rec.physician,
                        "AdmissionDate": rec.admission_date,
                        "ContractorName": rec.contractor,
                        "Financial Status": rec.financial_status,
                        "Total Invoice": f"{rec.total_invoice:.2f}",
                        "Remaining Amount": f"{rec.remaining_debt:.2f}",
                        "Specialty": rec.specialty,
                        "Diagnosis": rec.diagnosis,
                        "Mobile": rec.mobile,
                        "LOS": rec.los,
                        "EliteALOS": rec.alos,
                        "ExpectedDischarge": rec.expected_discharge,
                        "Medication Names": rec.medications,
                        "IntialAssessment": rec.initial_assessment,
                        "VTE Summary": rec.vte_summary,
                        "Source": "powerbi"
                    })

                # B. Debts, Companion, Medical Plans & LOS Classification (Matching server.ts extractSubsheetsFromHospitalData)
                is_nicu = "nicu" in b_low or "حضانه" in b_low or "حضانة" in b_low
                is_er = bool(RE_ER_ROOM.search(rec.bed)) or b_low.startswith("er") or "طوارئ" in b_low

                if not is_or_room and not is_proc_room and not is_excluded_census:
                    f_low = rec.financial_status.lower()
                    m_low = rec.contractor.lower()

                    has_cash = any(kw in txt for txt in (m_low, f_low) for kw in ("cash", "كاش", "نقدي", "نقدى"))
                    if has_cash:
                        is_cash = True
                    elif m_low in ("", "elite", "بدون جهة", "بدون جهه", "عميل", "افراد", "أفراد", "self", "private", "personal"):
                        is_cash = not any(kw in f_low for kw in ("insured", "تأمين", "تامين", "تعاقد"))
                    else:
                        is_cash = False

                    # 1. Debts (Cash & Insured) - Exclude NICU & ER and apply DoctorCase + Cash + PaymentBy=Patient rule
                    if not is_nicu and not is_er:
                        is_doc_excluded = is_doctor_case_or_physician_payment(
                            rec.financial_status,
                            rec.contractor,
                            rec.payment_by,
                            rec.notes,
                            rec.name,
                            rec.physician,
                            rec.visit_type
                        )
                        if not is_doc_excluded:
                            debt_item = {
                                "colA": rec.admission_date or "",
                                "date": rec.admission_date or "",
                                "admissionDate": rec.admission_date or "",
                                "room": rec.bed,
                                "mrn": rec.mrn,
                                "colD": rec.name,
                                "colF": rec.financial_status,
                                "financialStatus": rec.financial_status,
                                "colM": rec.contractor,
                                "contractor": rec.contractor,
                                "colL": rec.payment_by,
                                "paymentBy": rec.payment_by,
                                "visitType": rec.visit_type,
                                "notes": rec.notes,
                                "physician": rec.physician,
                                "colZ": str(rec.total_invoice),
                                "colAB": str(rec.remaining_debt),
                                "valZ": rec.total_invoice,
                                "valAB": rec.remaining_debt,
                                "totalInvoice": rec.total_invoice,
                                "remainingAmount": rec.remaining_debt,
                                "mobile": rec.mobile,
                                "phone": rec.mobile
                            }
                            if is_cash:
                                if rec.remaining_debt != 0 or rec.total_invoice > 0:
                                    cash_debts.append(debt_item)
                            elif rec.remaining_debt > 0 or rec.total_invoice > 0:
                                insured_debts.append(debt_item)

                    # 2. Refined Companion Table (exclude NICU & ER, include all inpatient beds with colA..colW + descriptive keys)
                    if not is_nicu and not is_er:
                        safe_comp_note = "" if (not rec.notes or rec.notes in ("-", "0", "nan", "None") or is_clinical_progress_note_str(rec.notes)) else rec.notes
                        companion_status_list.append({
                            "colA": rec.admission_date or "",
                            "colB": rec.bed,
                            "colD": rec.name,
                            "colI": safe_comp_note,
                            "colM": rec.contractor,
                            "colW": rec.physician,
                            "room": rec.bed,
                            "mrn": rec.mrn,
                            "patientName": rec.name,
                            "financialStatus": rec.financial_status,
                            "contractor": rec.contractor,
                            "companionsCount": "1" if safe_comp_note else "0",
                            "notes": safe_comp_note
                        })

                    # 3. Medical Plans & Expected Discharge (exclude ER, include colA..colX + descriptive keys)
                    if not is_er:
                        raw_progress = str(get_val(rec.raw_row, ["PrograssNotes", "Prograssnotes", "Unnamed: 34", "Unnamed: 21"])).strip()
                        sbar_text = rec.handover or raw_progress or "خطة علاجية تحت المتابعة السريرية"
                        creation_dt = clean_expected_discharge_date(get_val(rec.raw_row, ["HandOver Creation Date", "PrograssNotes Creation Date", "Creation Date", "Unnamed: 32", "Unnamed: 19"]))
                        medical_plans_list.append({
                            "colA": rec.admission_date or "",
                            "colB": rec.bed,
                            "mrn": rec.mrn,
                            "colD": rec.name,
                            "colM": rec.contractor,
                            "colW": rec.physician,
                            "colAG": creation_dt or rec.admission_date or "-",
                            "colAH": sbar_text,
                            "colAI": raw_progress,
                            "planText": sbar_text,
                            "notes": raw_progress,
                            "colX": rec.specialty,
                            "admissionDate": rec.admission_date or "",
                            "room": rec.bed,
                            "patientName": rec.name,
                            "age": str(get_val(rec.raw_row, ["Age", "PatientAgeDBComputed", "Unnamed: 6"])).strip(),
                            "diagnosis": rec.diagnosis,
                            "physician": rec.physician,
                            "specialty": rec.specialty,
                            "creationDate": creation_dt,
                            "handOver": rec.handover,
                            "expectedDischargeDate": rec.expected_discharge,
                            "medications": rec.medications,
                            "initialAssessment": rec.initial_assessment,
                            "vteSummary": rec.vte_summary,
                            "orNotes": str(get_val(rec.raw_row, ["OR Notes", "Unnamed: 35", "Unnamed: 23"])).strip(),
                            "contractor": rec.contractor,
                            "paymentType": "Cash" if is_cash else "Insured"
                        })

                    # 4. Length of Stay (LOS) (exclude ER, include colA..colAL + relational DB keys)
                    if not is_er:
                        try:
                            los_num = float(rec.los) if rec.los else 0.0
                        except ValueError:
                            los_num = 0.0
                        try:
                            alos_num = float(rec.alos) if rec.alos else 0.0
                        except ValueError:
                            alos_num = 0.0
                        if los_num > 0 or alos_num > 0 or rec.admission_date:
                            los_data_list.append({
                                "colA": rec.admission_date or "",
                                "colB": rec.bed,
                                "colC": rec.mrn,
                                "colD": rec.name,
                                "colM": rec.contractor,
                                "colO": rec.diagnosis,
                                "colS": str(los_num),
                                "colU": rec.expected_discharge,
                                "colW": rec.physician,
                                "colX": rec.specialty,
                                "colAL": str(alos_num),
                                "date": rec.admission_date or "",
                                "room": rec.bed,
                                "mrn": rec.mrn,
                                "name": rec.name,
                                "patientName": rec.name,
                                "admissionDate": rec.admission_date or "",
                                "contractor": rec.contractor,
                                "diagnosis": rec.diagnosis,
                                "los": los_num,
                                "alos": alos_num,
                                "physician": rec.physician,
                                "specialty": rec.specialty,
                                "expectedDischarge": rec.expected_discharge,
                                "variance": round(los_num - alos_num, 2) if alos_num > 0 else 0
                            })

                # C. Dialysis Classification
                if not is_or_room and "323" not in b_low:
                    fl_low = rec.floor.lower()
                    spec_low = rec.specialty.lower()
                    fin_low = rec.financial_status.lower()
                    vis_low = rec.visit_type.lower()
                    is_inpatient = bool(RE_INPATIENT_ROOM.search(b_low)) or "suite" in b_low or "سويت" in b_low or "icu" in b_low or "ccu" in b_low

                    is_dial_case = False
                    if is_dialysis_room(rec.bed):
                        is_dial_case = True
                    elif not is_inpatient:
                        if any(kw in fl_low for kw in ("dialysis", "diyalsis", "hemodialysis", "haemodialysis", "غسيل كلوي", "غسيل كلى", "استصفاء", "ديلزة", "وحدة الغسيل", "قسم الغسيل")):
                            is_dial_case = True
                        elif any(kw in spec_low for kw in ("dialysis", "غسيل", "nephrology", "كلى", "أمراض كلى")) and any(kw in b_low or kw in fl_low for kw in ("dc", "daycase", "day case", "chair", "station")):
                            is_dial_case = True
                        elif any(kw in vis_low or kw in fin_low for kw in ("dialysis", "hemodialysis", "غسيل", "جلسة غسيل", "جلسات غسيل", "جلسه غسيل", "dialysis session")) and any(kw in b_low or kw in fl_low for kw in ("dc", "daycase", "chair", "station", "dial")):
                            is_dial_case = True

                    if is_dial_case:
                        # Strictly only grab dialysis cases if the date is today
                        if rec.admission_date and is_date_today_cairo(rec.admission_date, cairo_date_str):
                            dialysis_cases.append({
                                "room": rec.bed if rec.bed else "Dialysis",
                                "name": rec.name,
                                "physician": rec.physician,
                                "contractor": rec.contractor,
                                "date": rec.admission_date,
                                "mrn": rec.mrn,
                                "mobile": rec.mobile,
                                "floor": rec.floor,
                                "diagnosis": rec.diagnosis,
                                "specialty": rec.specialty
                            })

            # D. Deduplicated Inpatient Census & Today Entries (100% Parity with Dashboard filterPatientData & newRows)
            deduplicated_records = list(deduplicated_patient_map.values())
            inpatient_census_records = [
                r for r in deduplicated_records
                if not is_operating_room_bed(r.bed)
                and not is_excluded_from_inpatient_census(r.bed, r.floor, r.contractor, r.financial_status, r.name)
            ]

            # Count unique occupied beds using the exact same room/Zone C (330/331) deduplication as src/logic/occupancy.ts
            seen_census_beds: set[str] = set()
            for r in inpatient_census_records:
                b_up = r.bed.upper().strip()
                m_zc = re.match(r"^(330|331)\s*[-/]?\s*[AB]$", b_up, re.IGNORECASE)
                bed_key = m_zc.group(1) if m_zc else b_up
                seen_census_beds.add(bed_key)
            occupied_beds_count = len(seen_census_beds)

            for rec in inpatient_census_records:
                if rec.admission_date and is_date_today_cairo(rec.admission_date, cairo_date_str):
                    today_entries.append({
                        "room": rec.bed,
                        "name": rec.name,
                        "date": rec.admission_date,
                        "rawDate": rec.admission_date,
                        "mrn": rec.mrn,
                        "mobile": rec.mobile,
                        "physician": rec.physician,
                        "contractor": rec.contractor,
                        "floor": rec.floor,
                        "diagnosis": rec.diagnosis,
                        "financialStatus": rec.financial_status,
                    })

            # Cumulative entries resolution (with self-healing guard against any previously polluted SBAR/numeric names)
            cumulative_entries = [
                p for p in (existing.get("entries") or [])
                if is_date_today_cairo(p.get("date") or p.get("rawDate"), cairo_date_str)
                and str(p.get("name", "")).strip()
                and not str(p.get("name", "")).strip().isdigit()
                and not is_clinical_progress_note_str(str(p.get("name", "")).strip())
            ]
            powerbi_vip_admission_candidates: list[dict[str, Any]] = []
            for p in today_entries:
                p_name = p.get("name", "").strip()
                p_mrn = clean_mrn_str(p.get("mrn", ""))
                if not any(
                    is_name_match(ex.get("name"), p_name)
                    or (p_mrn and not p_mrn.startswith("UNKNOWN-") and clean_mrn_str(ex.get("mrn")) == p_mrn)
                    for ex in cumulative_entries
                ):
                    cumulative_entries.append(p)
                    powerbi_vip_admission_candidates.append(p)

            # 4. Extract Previous Active Patients from occupancy_current for Auto-Discharges & Transfer Detection
            prev_rooms: dict[str, dict[str, Any]] = {}
            for r in (existing.get("occupancy_current") or []):
                b, m, n = "", "", ""
                physician, contractor, adm_date = "", "", ""
                if isinstance(r, dict):
                    adm_date = clean_date(r.get("No filters applied") or r.get("Unnamed: 0")) or ""
                    b = clean_room_str(r.get("Unnamed: 1") or "")
                    cell2 = str(r.get("Unnamed: 2") or "").strip()
                    cell3 = str(r.get("Unnamed: 3") or "").strip()
                    if any("\u0600" <= ch <= "\u06FF" for ch in cell2) or (cell3.isdigit() and not cell2.isdigit()):
                        n, m = cell2, ""
                    else:
                        m, n = clean_mrn_str(cell2), cell3
                    physician = str(r.get("Unnamed: 22") or r.get("Unnamed: 14") or "").strip()
                    contractor = str(r.get("Unnamed: 12") or r.get("Unnamed: 6") or "").strip()
                elif isinstance(r, (list, tuple)) and len(r) >= 4:
                    adm_date = clean_date(r[0]) or ""
                    b = clean_room_str(r[1] or "")
                    cell2 = str(r[2] or "").strip()
                    cell3 = str(r[3] or "").strip()
                    if len(r) < 35 or any("\u0600" <= ch <= "\u06FF" for ch in cell2):
                        n, m = cell2, ""
                        physician = str(r[14] if len(r) > 14 else "") or ""
                        contractor = str(r[6] if len(r) > 6 else "") or ""
                    else:
                        m, n = clean_mrn_str(cell2), cell3
                        physician = str(r[22] if len(r) > 22 else "") or ""
                        contractor = str(r[12] if len(r) > 12 else "") or ""

                if m and (m.startswith("UNKNOWN-") or not any(ch.isdigit() for ch in m)):
                    m = ""
                if (
                    b and n
                    and not n.isdigit()
                    and b.lower() not in ("bed", "bed#", "room", "الغرفة", "غرفة", "unnamed: 1")
                    and n.lower() not in ("patient", "patient name", "المريض", "name")
                ):
                    norm_n = normalize_arabic_name(n)
                    key = f"mrn:{m}" if m else f"name:{norm_n}"
                    is_proc_b = is_procedure_or_temporary_room(b)
                    if key in prev_rooms:
                        if is_procedure_or_temporary_room(prev_rooms[key]["room"]) and not is_proc_b:
                            prev_rooms[key] = {
                                "room": b, "mrn": m, "name": n,
                                "physician": physician, "contractor": contractor, "date": adm_date
                            }
                    else:
                        prev_rooms[key] = {
                            "room": b, "mrn": m, "name": n,
                            "physician": physician, "contractor": contractor, "date": adm_date
                        }

            # 4a. Auto-Discharge Detection & Cleanup (100% Parity with server.ts handleUnifiedUpload)
            discharged_list: list[dict[str, Any]] = [
                dp for dp in (existing.get("discharged") or [])
                if not (isinstance(dp, dict) and (dp.get("isCompanion") or is_companion_bed(dp.get("room") or "")))
            ]
            powerbi_vip_discharge_candidates: list[dict[str, Any]] = []
            if deduplicated_records:
                # Remove auto-discharged patients who are still present in the current sheet (never drop manual discharges)
                discharged_list = [
                    dp for dp in discharged_list
                    if (dp.get("dischargeType") == "manual" or is_patient_manually_discharged(dp.get("name", ""), dp.get("mrn", ""), manual_names, manual_mrns))
                    or not any(
                        (clean_mrn_str(dp.get("mrn")) and r.clean_mrn and clean_mrn_str(dp.get("mrn")) == r.clean_mrn)
                        or is_name_match(dp.get("name"), r.name)
                        for r in deduplicated_records
                    )
                ]
                # Identify newly discharged patients (in prev_rooms inpatient bed, but no longer in deduplicated_records)
                if not existing.get("is_new_day") and not existing.get("is_system_reset"):
                    for pv in prev_rooms.values():
                        prev_r = pv["room"]
                        if is_procedure_or_temporary_room(prev_r) or is_excluded_from_inpatient_census(prev_r, "", pv.get("contractor", ""), "", pv.get("name", "")):
                            continue
                        still_present = any(
                            (pv.get("mrn") and r.clean_mrn and pv["mrn"] == r.clean_mrn)
                            or is_name_match(pv.get("name"), r.name)
                            for r in deduplicated_records
                        )
                        if not still_present:
                            already_in_disc = any(
                                (pv.get("mrn") and clean_mrn_str(dp.get("mrn")) == pv["mrn"])
                                or is_name_match(dp.get("name"), pv.get("name"))
                                for dp in discharged_list
                            )
                            if not already_in_disc:
                                is_man = is_patient_manually_discharged(pv.get("name", ""), pv.get("mrn", ""), manual_names, manual_mrns)
                                disc_entry = {
                                    "room": prev_r,
                                    "mrn": pv.get("mrn") or "",
                                    "name": pv.get("name") or "",
                                    "physician": pv.get("physician") or "",
                                    "contractor": pv.get("contractor") or "",
                                    "date": pv.get("date") or "",
                                    "dischargeDate": cairo_time_str,
                                    "dischargeType": "manual" if is_man else "auto",
                                }
                                discharged_list.append(disc_entry)
                                if not is_man:
                                    powerbi_vip_discharge_candidates.append(disc_entry)

                    # Option A: Alert immediately on new HMIS FinancialDischarge OR once raw Power BI drops them
                    powerbi_vip_discharge_candidates.extend(
                        collect_hmis_option_a_vip_candidates(discharged_list, pre_hmis_discharged, records)
                    )

            # 4b. Dialysis & Transfers with 11:59 PM Cairo Rollover
            updated_registry: dict[str, Any] = dict(existing.get("registry") or {})
            if is_1159_pm or existing.get("is_system_reset"):
                log(f"[Sync Rollover] Fresh daily counters active for {cairo_date_str}. Zeroing daily dialysis & transfers.")
                cumulative_dialysis: list[dict[str, Any]] = []
                cumulative_transfers: list[dict[str, Any]] = []
            else:
                cumulative_dialysis = [
                    p for p in (existing.get("dialysis") or [])
                    if "323" not in str(p.get("room", "")) and is_date_today_cairo(p.get("date") or p.get("rawDate"), cairo_date_str)
                ]
                for p in dialysis_cases:
                    p_name = p.get("name", "").strip()
                    if p_name and not any(is_name_match(ex.get("name"), p_name) for ex in cumulative_dialysis if ex.get("name")):
                        cumulative_dialysis.append(p)

                # Merge prev_rooms into updated_registry if not already tracked
                for pk, pv in prev_rooms.items():
                    if not is_procedure_or_temporary_room(pv["room"]) and not is_excluded_from_inpatient_census(pv["room"]):
                        found_reg_key = None
                        for rk, rv in updated_registry.items():
                            if not isinstance(rv, dict):
                                continue
                            rv_mrn = clean_mrn_str(rv.get("mrn"))
                            if pv.get("mrn") and rv_mrn and not rv_mrn.startswith("UNKNOWN-") and pv["mrn"] == rv_mrn:
                                found_reg_key = rk
                                break
                            if is_name_match(rv.get("name") or rk, pv.get("name")):
                                found_reg_key = rk
                                break
                        if not found_reg_key:
                            reg_k = f"mrn:{pv['mrn']}" if pv.get("mrn") else pv["name"]
                            updated_registry[reg_k] = {
                                "name": pv["name"],
                                "mrn": pv.get("mrn") or "",
                                "lastRoom": pv["room"],
                                "physician": pv.get("physician") or "",
                                "contractor": pv.get("contractor") or "",
                                "date": pv.get("date") or ""
                            }

                cumulative_transfers = list(existing.get("transfers") or [])
                for rec in deduplicated_records:
                    norm_rec_name = normalize_arabic_name(rec.name)
                    key = f"mrn:{rec.clean_mrn}" if rec.clean_mrn else f"name:{norm_rec_name}"
                    matched_prev = prev_rooms.get(key)
                    if not matched_prev and norm_rec_name:
                        for pk, pv in prev_rooms.items():
                            pv_mrn = pv.get("mrn") or ""
                            if rec.clean_mrn and pv_mrn and rec.clean_mrn != pv_mrn:
                                continue
                            if is_name_match(pv.get("name"), rec.name):
                                matched_prev = pv
                                break

                    # Also check updated_registry if not found in prev_rooms
                    matched_reg_key: Optional[str] = None
                    for rk, rv in updated_registry.items():
                        if not isinstance(rv, dict):
                            continue
                        rv_mrn = clean_mrn_str(rv.get("mrn"))
                        if rec.clean_mrn and rv_mrn and not rv_mrn.startswith("UNKNOWN-"):
                            if rec.clean_mrn == rv_mrn:
                                matched_reg_key = rk
                                break
                            continue
                        if is_name_match(rv.get("name") or rk, rec.name):
                            matched_reg_key = rk
                            break

                    if not matched_prev and matched_reg_key:
                        rv = updated_registry[matched_reg_key]
                        matched_prev = {
                            "room": clean_room_str(rv.get("lastRoom") or ""),
                            "mrn": clean_mrn_str(rv.get("mrn") or ""),
                            "name": rv.get("name") or rec.name,
                            "physician": rv.get("physician") or "",
                            "contractor": rv.get("contractor") or "",
                        }

                    curr_r = clean_room_str(rec.bed)
                    norm_curr = normalize_room(curr_r)
                    is_curr_proc = is_procedure_or_temporary_room(curr_r) or is_excluded_from_inpatient_census(curr_r)

                    if matched_prev:
                        prev = matched_prev
                        prev_r = clean_room_str(prev["room"])
                        norm_prev = normalize_room(prev_r)
                        is_prev_proc = is_procedure_or_temporary_room(prev_r) or is_excluded_from_inpatient_census(prev_r)
                        if (
                            norm_prev and norm_curr
                            and norm_prev != norm_curr
                            and not is_prev_proc
                            and not is_curr_proc
                        ):
                            # Locate existing transfer journey record
                            existing_rec: Optional[dict[str, Any]] = None
                            for t in cumulative_transfers:
                                t_mrn = clean_mrn_str(t.get("mrn", ""))
                                if t_mrn.startswith("UNKNOWN-"):
                                    t_mrn = ""
                                t_name = str(t.get("name", "")).strip()
                                if (rec.clean_mrn and t_mrn and rec.clean_mrn == t_mrn) or is_name_match(rec.name, t_name):
                                    existing_rec = t
                                    break

                            if not existing_rec:
                                new_transfer = {
                                    "id": f"transfer-{int(time.time()*1000)}-{uuid.uuid4().hex[:6]}",
                                    "name": rec.name,
                                    "mrn": rec.mrn,
                                    "initialRoom": prev_r,
                                    "currentRoom": curr_r,
                                    "journey": [prev_r, curr_r],
                                    "history": [{
                                        "fromRoom": prev_r,
                                        "toRoom": curr_r,
                                        "date": cairo_time_str,
                                        "physician": rec.physician or prev.get("physician", ""),
                                        "contractor": rec.contractor or prev.get("contractor", "")
                                    }],
                                    "lastTransferDate": cairo_time_str,
                                    "physician": rec.physician or prev.get("physician", ""),
                                    "contractor": rec.contractor or prev.get("contractor", ""),
                                    "notes": f"Transferred from {prev_r} to {curr_r}"
                                }
                                cumulative_transfers.insert(0, new_transfer)
                                log(f"[Patient Transfer] \"{rec.name}\" moved from \"{prev_r}\" to \"{curr_r}\"")
                            else:
                                journey = existing_rec.get("journey") or [existing_rec.get("initialRoom", prev_r)]
                                history = existing_rec.get("history") or []
                                last_room = journey[-1] if journey else ""
                                if normalize_room(last_room) != norm_curr and normalize_room(existing_rec.get("currentRoom", "")) != norm_curr:
                                    journey.append(curr_r)
                                    history.append({
                                        "fromRoom": prev_r,
                                        "toRoom": curr_r,
                                        "date": cairo_time_str,
                                        "physician": rec.physician or prev.get("physician", ""),
                                        "contractor": rec.contractor or prev.get("contractor", "")
                                    })
                                    existing_rec["journey"] = journey
                                    existing_rec["history"] = history
                                    existing_rec["currentRoom"] = curr_r
                                    existing_rec["lastTransferDate"] = cairo_time_str
                                    log(f"[Patient Transfer Journey Extended] \"{rec.name}\" moved to \"{curr_r}\"")

                    # Update patientRoomRegistry with current inpatient room
                    if not is_curr_proc:
                        reg_target_key = matched_reg_key or (f"mrn:{rec.clean_mrn}" if rec.clean_mrn else rec.name)
                        updated_registry[reg_target_key] = {
                            "name": rec.name,
                            "mrn": rec.clean_mrn or rec.mrn,
                            "lastRoom": curr_r,
                            "physician": rec.physician,
                            "contractor": rec.contractor,
                            "date": rec.admission_date or cairo_time_str
                        }

            # 5. Execute Relational Sync via PostgREST RPC
            log(f"Syncing {len(rpc_payload)} active admissions to PostgREST RPC...")
            session = get_supabase_session()
            rpc_res = session.post(
                SUPABASE_RPC_URL,
                headers={"Prefer": "return=minimal"},
                json={"payload": rpc_payload},
                timeout=25,
                verify=SUPABASE_SSL_VERIFY
            )

            if rpc_res.status_code not in (200, 204):
                log(f"RPC Relational Sync returned status {rpc_res.status_code}: {rpc_res.text}", level="warning")
                # Direct fallback upsert to public.patients table
                try:
                    pts_to_upsert: list[dict[str, Any]] = []
                    seen_mrns: set[str] = set()
                    for item in rpc_payload:
                        m = item.get("MRN")
                        if not m or m.startswith("UNKNOWN-") or m in seen_mrns:
                            continue
                        seen_mrns.add(m)
                        p_entry = {"mrn": m, "name": item.get("Patient") or "Unknown Patient", "updated_at": now_iso}
                        if item.get("Mobile"):
                            p_entry["phone"] = item["Mobile"]
                        pts_to_upsert.append(p_entry)

                    if pts_to_upsert:
                        session.post(
                            f"{SUPABASE_URL}/rest/v1/patients?on_conflict=mrn",
                            headers={"Prefer": "resolution=merge-duplicates"},
                            json=pts_to_upsert,
                            timeout=20,
                            verify=SUPABASE_SSL_VERIFY
                        )
                except Exception as pt_err:
                    log(f"Notice: Patient fallback upsert failed: {pt_err}", level="warning")
            else:
                log("Relational database admissions successfully synchronized via RPC!")
                # Reconcile stale manual-upload admissions superseded by this live Power BI batch
                if len(rpc_payload) > 0:
                    try:
                        stale_res = session.get(
                            f"{SUPABASE_URL}/rest/v1/admissions?status=eq.Admitted&source=eq.manual&select=id,admission_date",
                            timeout=15,
                            verify=SUPABASE_SSL_VERIFY,
                        )
                        if stale_res.status_code == 200:
                            stale_rows = stale_res.json() or []
                            if stale_rows:
                                stale_ids = [r["id"] for r in stale_rows if isinstance(r, dict) and r.get("id")]
                                if stale_ids:
                                    id_filter = ",".join(stale_ids)
                                    session.patch(
                                        f"{SUPABASE_URL}/rest/v1/admissions?id=in.({id_filter})",
                                        headers={"Prefer": "return=minimal"},
                                        json={"status": "Discharged", "discharge_date": now_iso, "updated_at": now_iso},
                                        timeout=15,
                                        verify=SUPABASE_SSL_VERIFY,
                                    )
                                    log(f"[Relational Parity] Reconciled {len(stale_ids)} stale manual-upload admission(s) superseded by Power BI.")
                    except Exception as parity_err:
                        log(f"[Relational Parity] Notice: stale manual reconciliation skipped: {parity_err}", level="warning")

            # 6. Reconstruct Rigid Legacy Matrix for Backward Compatibility
            fake_header = {
                "No filters applied": "AdmissionDate",
                "Unnamed: 1": "Bed",
                "Unnamed: 2": "MRN",
                "Unnamed: 3": "Patient",
                "Unnamed: 4": "DefaultMobile",
                "Unnamed: 5": "Financial Status",
                "Unnamed: 6": "Age",
                "Unnamed: 7": "Floor Name",
                "Unnamed: 8": "Notes",
                "Unnamed: 9": "VisitType",
                "Unnamed: 10": "PaymentBy",
                "Unnamed: 11": "FloorStructureName_EN",
                "Unnamed: 12": "ContractorName",
                "Unnamed: 13": "DRG",
                "Unnamed: 14": "Created By DIG",
                "Unnamed: 15": "DRG Diagnosis",
                "Unnamed: 16": "LOS",
                "Unnamed: 17": "GLOS",
                "Unnamed: 18": "Date Of Patients",
                "Unnamed: 19": "ALOS",
                "Unnamed: 20": "ICD-10",
                "Unnamed: 21": "Payments",
                "Unnamed: 22": "TreatingPhysicianName",
                "Unnamed: 23": "Speciality",
                "Unnamed: 24": "Weight",
                "Unnamed: 25": "Total Invoice",
                "Unnamed: 26": "SSO",
                "Unnamed: 27": "Remaining Amount",
                "Unnamed: 28": "LTC Weight",
                "Unnamed: 29": "LTC GLOS",
                "Unnamed: 30": "PrograssNotes",
                "Unnamed: 31": "Discharge Expected Date",
                "Unnamed: 32": "HandOver Creation Date",
                "Unnamed: 33": "HandOver",
                "Unnamed: 34": "OR Notes",
                "Unnamed: 35": "Operations",
                "Unnamed: 36": "Elite ALOS",
                "Unnamed: 37": "Elite Weight",
                "Unnamed: 38": "Medication Names",
                "Unnamed: 39": "Intial Assessment",
                "Unnamed: 40": "VTE Summary"
            }
            legacy_occupancy_rows: list[dict[str, Any]] = [fake_header]

            known_mappings = {
                0: ["Admission Date", "AdmissionDate", "Date", "تاريخ الدخول", "التاريخ", "No filters applied", "Unnamed: 0"],
                1: ["Bed#", "BedName_EN", "Bed", "Room", "Bed No", "الغرفة", "غرفة", "السرير", "سرير", "Unnamed: 1"],
                2: ["MRN", "PatientBarcode", "Patient ID", "ID", "Patient MRN", "رقم المريض", "الملف", "رقم الملف", "Unnamed: 2"],
                3: ["Patient Name", "Patient", "EnglishFullName", "Name", "المريض", "اسم المريض", "الاسم", "اسم الحالة", "Unnamed: 3"],
                4: ["Mobile", "DefaultMobile", "Phone", "الجوال", "الهاتف", "Unnamed: 4"],
                5: ["FinancialStatus", "Financial Status", "Financial Class", "Class", "Type", "الفئة", "نوع", "Unnamed: 5"],
                6: ["Age", "PatientAgeDBComputed", "Unnamed: 6"],
                7: ["Floor Name", "FloorName_EN", "Floor", "الطابق", "الدور", "Unnamed: 7"],
                8: ["AllNotes", "Notes", "Remarks", "ملاحظات", "Unnamed: 8"],
                9: ["VisitType", "Visit", "VisitTypeGUID", "Visit Type", "نوع الزيارة", "Companions #", "Unnamed: 9"],
                10: ["Payment By", "PaymentBy", "طريقة الدفع", "الدفع بواسطة", "الدفع", "Unnamed: 10"],
                11: ["FloorStructureName_EN", "Unnamed: 11"],
                12: ["Contractor Name", "ContractorName", "Contractor", "جهة التعاقد", "اسم الجهة", "الجهة والتعاقد", "الجهة", "الشركة", "جهة الدفع", "Unnamed: 12"],
                13: ["DRG", "Unnamed: 13"],
                14: ["Created By DIG", "Created by DIG", "Unnamed: 14"],
                15: ["DRG Diagnosis", "Unnamed: 15"],
                16: ["LOS", "Sum(LOS)", "Unnamed: 16"],
                17: ["GLOS", "GeometricMeanLOS", "Unnamed: 17"],
                18: ["Date Of Patients", "Unnamed: 18"],
                19: ["ALOS", "Unnamed: 19"],
                20: ["ICD-10", "ICD-10 Diagnosis", "Diagnosis", "Name", "التشخيص", "Unnamed: 20"],
                21: ["Payments", "Sum of Payments", "Unnamed: 21"],
                22: ["TreatingPhysicianName", "ConsultantName_EN", "Physician", "Doctor", "الطبيب", "الطبيب المعالج", "Unnamed: 22"],
                23: ["Specialty", "Speciality", "Medical Plan X", "التخصص", "Unnamed: 23"],
                24: ["Weight", "Transfer History", "Unnamed: 24"],
                25: ["Invoice Total", "Sum of FTotal", "FTotal", "Total Invoice", "Total Amount", "Total", "إجمالي الفاتورة", "الاجمالي", "Unnamed: 25"],
                26: ["SSO", "Unnamed: 26"],
                27: ["Difference", "Remaining", "Sum of Difference", "Remaining Amount", "Balance", "المتبقي", "الباقي", "Unnamed: 27"],
                28: ["LTC Weight", "Unnamed: 28"],
                29: ["LTC GLOS", "Unnamed: 29"],
                30: ["PrograssNotes", "Prograssnotes", "Unnamed: 30"],
                31: ["Discharge Expected Date", "DischargeExpectedDate", "Expected Discharge", "Unnamed: 31"],
                32: ["HandOver Creation Date", "PrograssNotes Creation Date", "Creation Date", "Medical Plan AG", "تاريخ الخطة", "Unnamed: 32"],
                33: ["HandOver", "Handover", "PrograssNotes", "Medical Plan AH", "الخطة الطبية", "Unnamed: 33"],
                34: ["OR Notes", "PrograssNotes", "Prograssnotes", "Hand Over", "Notes", "Medical Plan AI", "Unnamed: 34"],
                35: ["Operations", "Unnamed: 35"],
                36: ["Elite ALOS", "EliteALOS", "ALOS", "Target ALOS", "Unnamed: 36"],
                37: ["Elite Weight", "EliteWeight", "Weight", "Unnamed: 37"],
                38: ["Medication Names", "Unnamed: 38"],
                39: ["Intial Assessment", "IntialAssessment", "Initial Assessment", "التقييم الأولي", "Unnamed: 39"],
                40: ["VTE Summary", "VTE", "جلطات", "Unnamed: 40"]
            }

            total_cols = max(41, len(header_row))
            for rec in active_records:
                legacy_row: dict[str, Any] = {}
                for i in range(total_cols):
                    col_key = "No filters applied" if i == 0 else f"Unnamed: {i}"
                    if i in known_mappings:
                        val = clean_val(get_val(rec.raw_row, known_mappings[i]))
                        if i == 0 and rec.admission_date:
                            val = rec.admission_date
                        elif i == 1 and rec.bed:
                            val = rec.bed
                        elif i == 2:
                            # MRN guard: If extracted val is a patient name (multi-word letters), use rec.clean_mrn or rec.mrn
                            if not val or (len(str(val).split()) >= 2 and not any(ch.isdigit() for ch in str(val))):
                                val = rec.clean_mrn or rec.mrn
                        elif i == 3 and rec.name:
                            val = rec.name
                        elif i == 8:
                            val = rec.notes
                        elif i == 9 and rec.visit_type:
                            val = rec.visit_type
                        elif i == 10 and rec.payment_by:
                            val = rec.payment_by
                        elif i == 12 and rec.contractor:
                            val = rec.contractor
                        elif i == 16:
                            # LOS guard: Ensure non-empty numeric value
                            if (val is None or str(val).strip() in ("", "nan", "None")) and rec.los:
                                val = rec.los
                        elif i == 22 and rec.physician:
                            val = rec.physician
                        elif i == 23 and rec.specialty:
                            val = rec.specialty
                        elif i == 25:
                            val = f"{rec.total_invoice:.2f}"
                        elif i == 27:
                            val = f"{rec.remaining_debt:.2f}"
                        elif i == 31:
                            val = rec.expected_discharge
                        elif i == 33 and rec.handover:
                            val = rec.handover
                        elif i == 36:
                            # Elite ALOS guard: Ensure non-empty numeric value
                            if (val is None or str(val).strip() in ("", "nan", "None")) and rec.alos:
                                val = rec.alos
                        legacy_row[col_key] = val
                    else:
                        legacy_row[col_key] = clean_val(get_val(rec.raw_row, [f"Unnamed: {i}"]))
                legacy_occupancy_rows.append(legacy_row)

            # 7. Assemble Granular RTDB State & Historical Parity Snapshot
            previous_occupancy = (
                existing.get("occupancy_current")
                if (existing.get("occupancy_current") and len(existing.get("occupancy_current") or []) > 1)
                else existing.get("previous")
            )
            auto_discharges_count = len([p for p in discharged_list if isinstance(p, dict) and p.get("dischargeType") != "manual"])
            manual_discharges_count = len([p for p in discharged_list if isinstance(p, dict) and p.get("dischargeType") == "manual"])

            summary_info = {
                "totalOccupancy": occupied_beds_count,
                "entriesCount": len(cumulative_entries),
                "dischargesCount": len(discharged_list),
                "autoDischargesCount": auto_discharges_count,
                "manualDischargesCount": manual_discharges_count,
                "dialysisCount": len(cumulative_dialysis),
                "debtsCount": len(cash_debts),
                "insuredDebtsCount": len(insured_debts),
                "transfersCount": len(cumulative_transfers)
            }

            raw_hist_index = existing.get("occupancy_index") or []
            existing_index_entries = [e for e in raw_hist_index if isinstance(e, dict) and str(e.get("date", "")).strip() != cairo_date_str]
            today_index_entry = {
                "date": cairo_date_str,
                "timestamp": int(time.time() * 1000),
                "cairoTime": cairo_now.strftime("%Y-%m-%d %H:%M:%S"),
                "summary": summary_info
            }
            updated_hist_index = [today_index_entry] + existing_index_entries
            try:
                updated_hist_index.sort(key=lambda x: str(x.get("date", "")), reverse=True)
            except Exception:
                pass

            # Union-merge latest VIP & OR dedup maps from Supabase right before upserting state/metadata
            # and state/or_transfer_monitor so a full sync never clobbers keys written concurrently
            # by the 3-min watcher, Cloudflare Gateway, or Vercel.
            merged_vip_disc_at: dict[str, int] = {}
            merged_vip_adm_at: dict[str, int] = {}
            merged_or_tr_at: dict[str, int] = {}
            fresh_or_monitor: dict[str, Any] = dict(existing.get("existing_or_monitor") or {})
            merged_or_sightings: dict[str, dict[str, Any]] = {} if existing.get("is_system_reset") else dict(updated_or_sightings)
            if not existing.get("is_system_reset"):
                now_ms_meta = int(time.time() * 1000)
                merged_vip_disc_at = prune_rolling_dedup_map(
                    existing.get("vip_discharge_notified_at"), existing.get("vip_discharge_notified"),
                    now_ms=now_ms_meta, ttl_ms=ROLLING_VIP_DEDUP_TTL_MS,
                )
                merged_vip_adm_at = prune_rolling_dedup_map(
                    existing.get("vip_admission_notified_at"), existing.get("vip_admission_notified"),
                    now_ms=now_ms_meta, ttl_ms=ROLLING_VIP_DEDUP_TTL_MS,
                )
                merged_or_tr_at = prune_rolling_dedup_map(
                    existing.get("or_transfer_notified_at"), None,
                    now_ms=now_ms_meta, ttl_ms=OR_TRANSFER_DEDUP_TTL_MS,
                )
                try:
                    fresh_meta_resp = session.get(
                        f"{SUPABASE_REST_URL}?path=in.(state/metadata,state/or_transfer_monitor)&select=path,data",
                        timeout=8,
                        verify=SUPABASE_SSL_VERIFY,
                    )
                    if fresh_meta_resp.status_code == 200 and isinstance(fresh_meta_resp.json(), list):
                        for row in fresh_meta_resp.json():
                            r_path = row.get("path")
                            r_data = row.get("data")
                            if not isinstance(r_data, dict):
                                continue
                            if r_path == "state/metadata":
                                for k, v in prune_rolling_dedup_map(r_data.get("vipDischargeNotifiedAt"), r_data.get("vipDischargeNotified"), now_ms=now_ms_meta, ttl_ms=ROLLING_VIP_DEDUP_TTL_MS).items():
                                    merged_vip_disc_at[k] = max(merged_vip_disc_at.get(k, 0), v)
                                for k, v in prune_rolling_dedup_map(r_data.get("vipAdmissionNotifiedAt"), r_data.get("vipAdmissionNotified"), now_ms=now_ms_meta, ttl_ms=ROLLING_VIP_DEDUP_TTL_MS).items():
                                    merged_vip_adm_at[k] = max(merged_vip_adm_at.get(k, 0), v)
                                for k, v in prune_rolling_dedup_map(r_data.get("orTransferNotifiedAt"), None, now_ms=now_ms_meta, ttl_ms=OR_TRANSFER_DEDUP_TTL_MS).items():
                                    merged_or_tr_at[k] = max(merged_or_tr_at.get(k, 0), v)
                            elif r_path == "state/or_transfer_monitor":
                                fresh_or_monitor = dict(r_data)
                                for k, v in prune_rolling_dedup_map(r_data.get("orTransferNotifiedAt"), None, now_ms=now_ms_meta, ttl_ms=OR_TRANSFER_DEDUP_TTL_MS).items():
                                    merged_or_tr_at[k] = max(merged_or_tr_at.get(k, 0), v)
                                for k, v in _prune_or_sightings(r_data.get("orRecentSightings"), now_ms=now_ms_meta).items():
                                    prev_v = merged_or_sightings.get(k)
                                    if not prev_v or int(v.get("lastSeenAt") or 0) > int(prev_v.get("lastSeenAt") or 0):
                                        merged_or_sightings[k] = v
                except Exception as merge_meta_err:
                    log(f"[Sync] Non-fatal metadata dedup union-merge warning: {merge_meta_err}", level="warning")

            clean_existing_meta = {
                k: v for k, v in (existing.get("existing_metadata") or {}).items()
                if k not in ("orTransferNotifiedAt", "orRecentSightings", "orTransferAutomationPaused", "orToRoomTransfers")
            }
            or_monitor_paused = (
                bool(fresh_or_monitor.get("orTransferAutomationPaused"))
                if isinstance(fresh_or_monitor.get("orTransferAutomationPaused"), bool)
                else bool(existing.get("or_transfer_automation_paused", False))
            )
            or_monitor_transfers = (
                []
                if (is_1159_pm or existing.get("is_new_day") or existing.get("is_system_reset"))
                else (
                    fresh_or_monitor.get("orToRoomTransfers")
                    if isinstance(fresh_or_monitor.get("orToRoomTransfers"), list)
                    else (existing.get("or_to_room_transfers") or [])
                )
            )
            updated_or_monitor_payload = {
                **fresh_or_monitor,
                "dayKey": cairo_date_str,
                "orTransferNotifiedAt": merged_or_tr_at,
                "orRecentSightings": {} if existing.get("is_system_reset") else merged_or_sightings,
                "orTransferAutomationPaused": or_monitor_paused,
                "orToRoomTransfers": or_monitor_transfers,
            }

            granular_nodes = [
                {"path": "state/occupancy", "data": {"current": legacy_occupancy_rows, "previous": previous_occupancy}, "updated_at": now_iso},
                {"path": "state/debts", "data": {"items": cash_debts}, "updated_at": now_iso},
                {"path": "state/insured_debts", "data": {"items": insured_debts}, "updated_at": now_iso},
                {"path": "state/medical_plans", "data": {"items": medical_plans_list}, "updated_at": now_iso},
                {"path": "state/companion_status", "data": {"items": companion_status_list}, "updated_at": now_iso},
                {"path": "state/los_data", "data": {"items": los_data_list}, "updated_at": now_iso},
                {"path": "state/dialysis", "data": {"items": cumulative_dialysis}, "updated_at": now_iso},
                {"path": "state/transfers", "data": {"items": cumulative_transfers}, "updated_at": now_iso},
                {"path": "state/entries", "data": {"items": cumulative_entries}, "updated_at": now_iso},
                {"path": "state/discharged", "data": {"patients": discharged_list}, "updated_at": now_iso},
                {"path": "state/registry", "data": {"patientRoomRegistry": updated_registry}, "updated_at": now_iso},
                {"path": "state/or_transfer_monitor", "data": updated_or_monitor_payload, "updated_at": now_iso},
                {
                    "path": "state/metadata",
                    "data": {
                        **clean_existing_meta,
                        "uploadedAt": now_iso,
                        "lastDatabaseUpdatedAt": now_iso,
                        "lastActiveDate": cairo_date_str,
                        "manuallyDischargedNames": manual_names,
                        "restoredHmisOverrides": [] if (is_1159_pm or existing.get("is_new_day") or existing.get("is_system_reset")) else restored_hmis_overrides,
                        "vipDischargeNotified": list(merged_vip_disc_at.keys()),
                        "vipAdmissionNotified": list(merged_vip_adm_at.keys()),
                        "vipDischargeNotifiedAt": merged_vip_disc_at,
                        "vipAdmissionNotifiedAt": merged_vip_adm_at,
                        "vipDischargeAutomationPaused": bool(existing.get("vip_discharge_automation_paused", False)),
                        "counts": {
                            "occupiedBeds": occupied_beds_count,
                            "debts": len(cash_debts),
                            "insuredDebts": len(insured_debts),
                            "medicalPlans": len(medical_plans_list),
                            "companionStatus": len(companion_status_list),
                            "los": len(los_data_list),
                            "dialysis": len(cumulative_dialysis),
                            "transfers": len(cumulative_transfers),
                            "entries": len(cumulative_entries),
                            "discharged": len(discharged_list),
                            "orList": max(
                                int(existing.get("orListCount") or len(existing.get("orList") or [])),
                                _in_memory_or_count if _last_synced_or_cairo_date == cairo_date_str else 0
                            )
                        }
                    },
                    "updated_at": now_iso
                },
                {"path": f"history/occupancy/{cairo_date_str}/summary", "data": summary_info, "updated_at": now_iso},
                {"path": f"history/occupancy/{cairo_date_str}/hospital_data", "data": legacy_occupancy_rows, "updated_at": now_iso},
                {"path": f"history/occupancy/{cairo_date_str}/discharged", "data": discharged_list, "updated_at": now_iso},
                {"path": f"history/occupancy/{cairo_date_str}/transfers", "data": cumulative_transfers, "updated_at": now_iso},
                {"path": f"history/occupancy/{cairo_date_str}/entries", "data": cumulative_entries, "updated_at": now_iso},
                {"path": f"history/occupancy/{cairo_date_str}/dialysis", "data": cumulative_dialysis, "updated_at": now_iso},
                {"path": f"history/occupancy/{cairo_date_str}/debts", "data": cash_debts, "updated_at": now_iso},
                {"path": f"history/occupancy/{cairo_date_str}/insured_debts", "data": insured_debts, "updated_at": now_iso},
                {"path": "history/occupancy_index", "data": updated_hist_index, "updated_at": now_iso}
            ]

            sb_response = session.post(SUPABASE_REST_URL, json=granular_nodes, timeout=30, verify=SUPABASE_SSL_VERIFY)
            if sb_response.status_code in (200, 201, 204):
                _last_synced_df_hash = current_df_hash
                _last_synced_cairo_date = cairo_date_str
                try:
                    meta_chk = session.get(
                        f"{SUPABASE_REST_URL}?path=eq.state/metadata&select=updated_at",
                        timeout=8,
                        verify=SUPABASE_SSL_VERIFY,
                    )
                    if meta_chk.status_code == 200 and meta_chk.json():
                        _last_synced_meta_updated_at = str(meta_chk.json()[0].get("updated_at") or now_iso)
                except Exception:
                    _last_synced_meta_updated_at = now_iso

                log(
                    f"Supabase state + Today's Snapshot ({cairo_date_str}) successfully committed: "
                    f"{occupied_beds_count} occupied beds, {len(cumulative_entries)} entries, "
                    f"{len(discharged_list)} discharged ({auto_discharges_count} auto / {manual_discharges_count} manual), "
                    f"{len(cash_debts)} cash debts, {len(insured_debts)} insured debts, "
                    f"{len(companion_status_list)} companions, {len(medical_plans_list)} medical plans, "
                    f"{len(cumulative_dialysis)} dialysis, {len(cumulative_transfers)} transfers."
                )
                if (
                    deduplicated_records
                    and (powerbi_vip_discharge_candidates or powerbi_vip_admission_candidates)
                    and not is_1159_pm
                    and not existing.get("is_new_day")
                    and not existing.get("is_system_reset")
                ):
                    now_ms_vip = int(time.time() * 1000)
                    vip_ok = dispatch_vip_sync_events_to_vercel(
                        discharges=powerbi_vip_discharge_candidates,
                        admissions=powerbi_vip_admission_candidates,
                    )
                    if vip_ok:
                        for a in powerbi_vip_admission_candidates:
                            dk = _build_local_vip_dedup_key("adm", str(a.get("mrn") or ""), str(a.get("name") or ""), str(a.get("date") or cairo_date_str))
                            if dk:
                                _in_memory_or_watcher_sent_at[dk] = now_ms_vip
                        for d in powerbi_vip_discharge_candidates:
                            dk = _build_local_vip_dedup_key("disc", str(d.get("mrn") or ""), str(d.get("name") or ""), str(d.get("dischargeDate") or cairo_date_str))
                            if dk:
                                _in_memory_or_watcher_sent_at[dk] = now_ms_vip
                            base_d = _build_local_vip_dedup_key("disc", str(d.get("mrn") or ""), str(d.get("name") or ""))
                            if base_d:
                                _in_memory_or_watcher_sent_at[f"vip_disc_recent:{base_d[len('vip_disc:'):]}"] = now_ms_vip
                        save_local_or_watcher_state()
                if (
                    OR_TRANSFER_WHATSAPP_ENABLED
                    and or_transfer_candidates
                    and not existing.get("is_system_reset")
                ):
                    try:
                        now_ms_sent = int(time.time() * 1000)
                        fresh_candidates = [
                            t for t in or_transfer_candidates
                            if _build_local_or_transfer_dedup_key(t) not in _in_memory_or_watcher_sent_at
                        ]
                        if fresh_candidates and dispatch_or_transfer_events_to_vercel(transfers=fresh_candidates):
                            for t in fresh_candidates:
                                dk = _build_local_or_transfer_dedup_key(t)
                                if dk:
                                    _in_memory_or_watcher_sent_at[dk] = now_ms_sent
                            save_local_or_watcher_state()
                    except Exception as or_disp_err:
                        log(f"[OR Transfer Sync] Non-fatal dispatch error: {or_disp_err}", level="warning")
                return True
            else:
                log(f"Supabase RTDB upsert failed with status {sb_response.status_code}: {sb_response.text}", level="warning")

        except Exception as e:
            log(f"Sync error encountered: {e}", level="error")

        attempt += 1
        if attempt >= max_attempts:
            log(f"Max retry attempts ({max_attempts}) reached for this cycle. Deferring until next scheduled run.", level="error")
            return False
        backoff_sec = min(120, 15 * (2 ** (attempt - 1)))
        failure_countdown(backoff_sec, f"Data Fetch & Sync (Attempt {attempt}/{max_attempts})")
    return False


# --- OPERATING ROOM (OR) SHEET POWER BI AUTO-SYNC (EVERY 2 HOURS) ---

def get_or_powerbi_model_id(auth: Optional[Any] = None) -> str:
    """Dynamically retrieves the active OR report modelId from modelsAndExploration, falling back to 1135690937."""
    fallback_id = "1135690937"
    try:
        report_base = POWERBI_OR_EXPORT_URL.rsplit("/export/", 1)[0]
        meta_url = f"{report_base}/modelsAndExploration"
        resp = requests.get(meta_url, auth=auth, timeout=10)
        if resp.status_code == 200:
            data = resp.json()
            models = data.get("models", [])
            if models and "id" in models[0]:
                return str(models[0]["id"])
    except Exception as e:
        log(f"Notice: OR dynamic modelId discovery fallback to {fallback_id}: {e}", level="warning")
    return fallback_id


def build_or_powerbi_payload(
    model_id: str,
    cairo_now: datetime.datetime,
    start_date: Optional[datetime.date] = None,
    end_date: Optional[datetime.date] = None,
) -> dict[str, Any]:
    """Constructs the executeSemanticQueryRequest payload for the Power BI OR schedule report.
    Always filters StartDateTime using explicit Cairo dates (never Power BI UTC Now(), which
    returns yesterday's list between 00:00 and 01:59 Cairo time).
    When start_date & end_date are provided, also includes StartDateTime in the exported columns."""
    is_range = start_date is not None and end_date is not None
    eff_start = start_date if start_date is not None else cairo_now.date()
    eff_end = end_date if end_date is not None else cairo_now.date()
    start_lit = f"datetime'{eff_start.isoformat()}T00:00:00'"
    end_lit = f"datetime'{eff_end.isoformat()}T23:59:59'"
    date_filter_condition: dict[str, Any] = {
        "Condition": {
            "And": {
                "Left": {
                    "Comparison": {
                        "ComparisonKind": 2,
                        "Left": {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "StartDateTime"}},
                        "Right": {"Literal": {"Value": start_lit}},
                    }
                },
                "Right": {
                    "Comparison": {
                        "ComparisonKind": 3,
                        "Left": {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "StartDateTime"}},
                        "Right": {"Literal": {"Value": end_lit}},
                    }
                },
            }
        }
    }
    date_label = f"{eff_start.month}/{eff_start.day}/{eff_start.year} - {eff_end.month}/{eff_end.day}/{eff_end.year}"

    select_cols: list[dict[str, Any]] = [
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "Surgeon Name"}, "Name": "OperationReservation_soussi.EnglishFullName"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "FLClassName"}, "Name": "OperationReservation_soussi.FLClassName"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "FLOperationName"}, "Name": "OperationReservation_soussi.FLOperationName"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "PreparationInstructions"}, "Name": "OperationReservation_soussi.PreparationInstructions"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "OR Room"}, "Name": "OperationReservation_soussi.Room Name"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "ContractorName"}, "Name": "OperationReservation_soussi.ContractorName"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "PaidBy"}, "Name": "OperationReservation_soussi.PaidBy"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "SLOperationName"}, "Name": "OperationReservation_soussi.SLOperationName"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "VT"}, "Name": "OperationReservation_soussi.Visit Type"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "Start Time"}, "Name": "OperationReservation_soussi.Start Time"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "End Time"}, "Name": "OperationReservation_soussi.End Time"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "Post C"}, "Name": "OperationReservation_soussi.PostRoomCategoryGUID"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "OperativeComment"}, "Name": "OperationReservation_soussi.OperativeComment"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "i/o"}, "Name": "OperationReservation_soussi.InOutReservationType"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "MRN"}, "Name": "OperationReservation_soussi.MRN"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "Patient Name"}, "Name": "OperationReservation_soussi.Patient Name"},
        {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "OverWeight"}, "Name": "oPERAT.OverWeight", "NativeReferenceName": "OverWeight"},
    ]

    export_cols: list[dict[str, Any]] = [
        {"QueryName": "OperationReservation_soussi.EnglishFullName", "Name": "Surgeon Name"},
        {"QueryName": "OperationReservation_soussi.FLClassName", "Name": "FLClassName"},
        {"QueryName": "OperationReservation_soussi.FLOperationName", "Name": "FLOperationName"},
        {"QueryName": "OperationReservation_soussi.PreparationInstructions", "Name": "PreparationInstructions"},
        {"QueryName": "OperationReservation_soussi.Room Name", "Name": "OR Room"},
        {"QueryName": "OperationReservation_soussi.ContractorName", "Name": "ContractorName"},
        {"QueryName": "OperationReservation_soussi.PaidBy", "Name": "PaidBy"},
        {"QueryName": "OperationReservation_soussi.SLOperationName", "Name": "SLOperationName"},
        {"QueryName": "OperationReservation_soussi.Visit Type", "Name": "VT"},
        {"QueryName": "OperationReservation_soussi.Start Time", "Name": "Start Time"},
        {"QueryName": "OperationReservation_soussi.End Time", "Name": "End Time"},
        {"QueryName": "OperationReservation_soussi.PostRoomCategoryGUID", "Name": "Post C"},
        {"QueryName": "OperationReservation_soussi.OperativeComment", "Name": "OperativeComment"},
        {"QueryName": "OperationReservation_soussi.InOutReservationType", "Name": "i/o"},
        {"QueryName": "OperationReservation_soussi.MRN", "Name": "MRN"},
        {"QueryName": "OperationReservation_soussi.Patient Name", "Name": "Patient Name"},
        {"QueryName": "oPERAT.OverWeight", "Name": "OverWeight"},
    ]

    projections = list(range(17))
    ordering = [9, 10, 15, 14, 2, 7, 0, 3, 4, 5, 6, 8, 11, 12, 13, 1, 16]
    order_by: list[dict[str, Any]] = [
        {"Direction": 1, "Expression": {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "Start Time"}}}
    ]

    if is_range:
        select_cols.append(
            {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "StartDateTime"}, "Name": "OperationReservation_soussi.StartDateTime"}
        )
        export_cols.append(
            {"QueryName": "OperationReservation_soussi.StartDateTime", "Name": "StartDateTime"}
        )
        projections.append(17)
        ordering = [17] + ordering
        order_by.insert(
            0,
            {"Direction": 1, "Expression": {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "StartDateTime"}}},
        )

    return {
        "exportDataType": 0,
        "executeSemanticQueryRequest": {
            "version": "1.0.0",
            "queries": [
                {
                    "Query": {
                        "Commands": [
                            {
                                "SemanticQueryDataShapeCommand": {
                                    "Query": {
                                        "Version": 2,
                                        "From": [{"Name": "o", "Entity": "oPERAT", "Type": 0}],
                                        "Select": select_cols,
                                        "Where": [
                                            {
                                                "Condition": {
                                                    "In": {
                                                        "Expressions": [{"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "Status"}}],
                                                        "Values": [[{"Literal": {"Value": "'Completed'"}}], [{"Literal": {"Value": "'Scheduled'"}}], [{"Literal": {"Value": "'InOR'"}}]],
                                                    }
                                                }
                                            },
                                            {
                                                "Condition": {
                                                    "Not": {
                                                        "Expression": {
                                                            "In": {
                                                                "Expressions": [{"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "ORStatus"}}],
                                                                "Values": [[{"Literal": {"Value": "'Cancel'"}}]],
                                                            }
                                                        }
                                                    }
                                                }
                                            },
                                            {
                                                "Condition": {
                                                    "Not": {
                                                        "Expression": {
                                                            "In": {
                                                                "Expressions": [{"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "FLOperationName"}}],
                                                                "Values": [[{"Literal": {"Value": "null"}}]],
                                                            }
                                                        }
                                                    }
                                                }
                                            },
                                            date_filter_condition,
                                            {
                                                "Condition": {
                                                    "Not": {
                                                        "Expression": {
                                                            "In": {
                                                                "Expressions": [{"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "OR Room"}}],
                                                                "Values": [
                                                                    [{"Literal": {"Value": "'Cath Lab Theatre'"}}],
                                                                    [{"Literal": {"Value": "'CathLab Operation Theatre 2'"}}],
                                                                    [{"Literal": {"Value": "'Endoscopy Operation Theatre'"}}],
                                                                ],
                                                            }
                                                        }
                                                    }
                                                }
                                            },
                                        ],
                                        "OrderBy": order_by,
                                    },
                                    "Binding": {
                                        "Primary": {"Groupings": [{"Projections": projections, "Subtotal": 0}]},
                                        "DataReduction": {"Primary": {"Top": {"Count": 1000000}}, "Secondary": {"Top": {"Count": 100}}},
                                        "Version": 1,
                                    },
                                }
                            },
                            {
                                "ExportDataCommand": {
                                    "Columns": export_cols,
                                    "Ordering": ordering,
                                    "FiltersDescription": (
                                        "Applied filters:\nStatus is Completed, Scheduled, or InOR\n"
                                        "ORStatus is not Cancel\nFLOperationName is not (Blank)\n"
                                        f"StartDateTime {date_label}\n"
                                        "OR Room is not Cath Lab Theatre, CathLab Operation Theatre 2, or Endoscopy Operation Theatre"
                                    ),
                                }
                            },
                        ]
                    }
                }
            ],
            "cancelQueries": [],
            "modelId": model_id,
            "userPreferredLocale": "en-US",
        },
    }


def _parse_powerbi_or_excel_internal(
    excel_bytes: bytes,
    cairo_date_str: str,
    known_mrns_by_name: dict[str, str],
    group_by_date: bool = False,
) -> tuple[dict[str, list[dict[str, Any]]], bool]:
    """Internal parser returning (cases_by_date, header_found)."""
    df = pd.read_excel(io.BytesIO(excel_bytes), header=None)
    if df.empty:
        return {}, False

    header_row_idx = -1
    for r_idx in range(min(10, len(df))):
        row_strs = [
            str(x).lower().strip()
            for x in df.iloc[r_idx].values
            if pd.notna(x) and "\n" not in str(x) and "applied filters" not in str(x).lower()
        ]
        if len(row_strs) >= 3 and any("start time" in s or "patient name" in s or "floperationname" in s for s in row_strs):
            header_row_idx = r_idx
            break

    if header_row_idx < 0:
        return {}, False

    headers = [str(x).strip().lower() if pd.notna(x) else "" for x in df.iloc[header_row_idx].values]

    def find_col_idx(possible_names: list[str], fallback: int = -1) -> int:
        for name in possible_names:
            nl = name.lower()
            for idx, h in enumerate(headers):
                if h == nl:
                    return idx
        for name in possible_names:
            nl = name.lower()
            if len(nl) <= 3:
                continue
            for idx, h in enumerate(headers):
                if nl in h:
                    return idx
        return fallback

    idx_start_dt = find_col_idx(["startdatetime", "start date", "scheduled date"], -1)
    idx_serial = find_col_idx(["serial", "column 1", "م", "#"], -1)
    idx_start = find_col_idx(["start time", "starttime", "وقت البدء"], 0)
    idx_end = find_col_idx(["end time", "endtime", "وقت الانتهاء"], 1)
    idx_patient = find_col_idx(["patient name", "patient", "اسم المريض"], 2)
    idx_mrn = find_col_idx(["mrn", "رقم الملف", "ملف"], 3)
    idx_eng_op = find_col_idx(["floperationname", "eng. operation name", "operation name", "العملية"], 4)
    idx_ar_op = find_col_idx(["sloperationname", "ar. operation name", "اسم العملية عربي"], 5)
    idx_surgeon = find_col_idx(["surgeon name", "surgeon", "الجراح"], 6)
    idx_col2 = find_col_idx(["preparationinstructions", "preparation instructions", "column2"], 7)
    idx_or_room = find_col_idx(["or room", "room name", "غرفة العمليات"], 8)
    idx_contractor = find_col_idx(["contractorname", "contractor name", "contractor", "الجهة"], 9)
    idx_paid_by = find_col_idx(["paidby", "paid by", "الدفع"], 10)
    idx_vt = find_col_idx(["vt", "visit type", "نوع الزيارة"], 11)
    idx_post_c = find_col_idx(["post c", "postroomcategoryguid", "post"], 12)
    idx_comment = find_col_idx(["operativecomment", "operative comment", "ملاحظات"], 13)
    idx_col3 = find_col_idx(["i/o", "inoutreservationtype", "column3"], 14)
    idx_class = find_col_idx(["flclassname", "class"], 15)
    idx_fin = find_col_idx(["overweight", "financial status", "الحالة المالية"], 16)

    def cell_str(row_vals: Any, idx: int) -> str:
        if idx < 0 or idx >= len(row_vals):
            return ""
        v = row_vals[idx]
        if v is None or pd.isna(v):
            return ""
        s = re.sub(r"\s+", " ", str(v).replace("\xa0", " ")).strip()
        if s.lower() in ("nan", "null", "none"):
            return ""
        return s

    grouped_cases: dict[str, dict[str, Any]] = {}
    ordered_keys: list[str] = []

    for r_idx in range(header_row_idx + 1, len(df)):
        row_vals = df.iloc[r_idx].values
        patient_name = cell_str(row_vals, idx_patient)
        or_room = cell_str(row_vals, idx_or_room)
        raw_mrn = cell_str(row_vals, idx_mrn)
        surgeon = cell_str(row_vals, idx_surgeon)

        if not patient_name and not or_room and not surgeon:
            continue
        if patient_name.lower() in ("patient name", "total", "applied filters:"):
            continue

        row_date_str = cairo_date_str
        if group_by_date and idx_start_dt >= 0 and idx_start_dt < len(row_vals):
            parsed_comps = _parse_unified_date_components(row_vals[idx_start_dt])
            if parsed_comps:
                yr, mo, dy, _, _ = parsed_comps
                row_date_str = f"{yr:04d}-{mo:02d}-{dy:02d}"
            else:
                continue

        clean_m = clean_mrn_str(raw_mrn)
        if not clean_m and patient_name:
            norm_pn = normalize_arabic_name(patient_name)
            if norm_pn and norm_pn in known_mrns_by_name:
                clean_m = known_mrns_by_name[norm_pn]
            else:
                for k_norm, k_mrn in known_mrns_by_name.items():
                    if is_name_match(k_norm, norm_pn):
                        clean_m = k_mrn
                        break

        raw_start = row_vals[idx_start] if (0 <= idx_start < len(row_vals)) else ""
        raw_end = row_vals[idx_end] if (0 <= idx_end < len(row_vals)) else ""
        start_12h = format_time_12h(raw_start)
        end_12h = format_time_12h(raw_end)

        eng_op = cell_str(row_vals, idx_eng_op)
        ar_op = cell_str(row_vals, idx_ar_op)
        col2_val = cell_str(row_vals, idx_col2)
        col3_val = cell_str(row_vals, idx_col3)
        contractor_val = cell_str(row_vals, idx_contractor)
        paid_by_val = cell_str(row_vals, idx_paid_by)
        post_c_val = cell_str(row_vals, idx_post_c)
        vt_val = cell_str(row_vals, idx_vt)
        comment_val = cell_str(row_vals, idx_comment)
        class_val = cell_str(row_vals, idx_class)
        fin_val = cell_str(row_vals, idx_fin)

        norm_key_name = normalize_arabic_name(patient_name) or patient_name.lower()
        group_key = f"{row_date_str}|{clean_m or norm_key_name}|{start_12h}|{or_room.lower()}"

        if group_key not in grouped_cases:
            ordered_keys.append(group_key)
            grouped_cases[group_key] = {
                "serial": str(len(ordered_keys)),
                "startTime": start_12h,
                "endTime": end_12h,
                "patientName": patient_name,
                "mrn": clean_m,
                "engOperationName": eng_op,
                "arOperationName": ar_op,
                "surgeonName": surgeon,
                "column2": col2_val,
                "orRoom": or_room,
                "column3": col3_val,
                "contractorName": contractor_val,
                "paidBy": paid_by_val,
                "postC": post_c_val,
                "vt": vt_val,
                "operativeComment": comment_val,
                "flClassName": class_val,
                "financialStatus": fin_val,
                "orListDate": row_date_str,
            }
        else:
            existing_case = grouped_cases[group_key]
            for field_name, new_val in (
                ("engOperationName", eng_op),
                ("arOperationName", ar_op),
                ("surgeonName", surgeon),
                ("column2", col2_val),
                ("operativeComment", comment_val),
            ):
                if new_val:
                    curr_parts = [p.strip() for p in existing_case[field_name].split(" / ") if p.strip()]
                    if new_val not in curr_parts:
                        curr_parts.append(new_val)
                        existing_case[field_name] = " / ".join(curr_parts)
            if not existing_case["mrn"] and clean_m:
                existing_case["mrn"] = clean_m
            if not existing_case["contractorName"] and contractor_val:
                existing_case["contractorName"] = contractor_val
            if not existing_case["paidBy"] and paid_by_val:
                existing_case["paidBy"] = paid_by_val
            if not existing_case["postC"] and post_c_val:
                existing_case["postC"] = post_c_val
            if not existing_case["vt"] and vt_val:
                existing_case["vt"] = vt_val
            if not existing_case["flClassName"] and class_val:
                existing_case["flClassName"] = class_val

    cases_by_date: dict[str, list[dict[str, Any]]] = {}
    for k in ordered_keys:
        c = grouped_cases[k]
        d = c["orListDate"]
        bucket = cases_by_date.setdefault(d, [])
        c["serial"] = str(len(bucket) + 1)
        bucket.append(c)
    return cases_by_date, True


def parse_powerbi_or_excel(
    excel_bytes: bytes,
    cairo_date_str: str,
    known_mrns_by_name: dict[str, str],
) -> list[dict[str, Any]]:
    """Parses Power BI OR Schedule Excel bytes into the exact 19-field OR case schema with 12-hour Start/End times
    and merges multi-procedure rows for the same patient/session into a single OR case row."""
    by_date, _ = _parse_powerbi_or_excel_internal(excel_bytes, cairo_date_str, known_mrns_by_name, group_by_date=False)
    return by_date.get(cairo_date_str, [])


def parse_powerbi_or_excel_by_date(
    excel_bytes: bytes,
    default_date_str: str,
    known_mrns_by_name: dict[str, str],
) -> tuple[dict[str, list[dict[str, Any]]], bool]:
    """Parses a multi-day Power BI OR Schedule Excel export into {YYYY-MM-DD: [cases]} plus header_found."""
    return _parse_powerbi_or_excel_internal(excel_bytes, default_date_str, known_mrns_by_name, group_by_date=True)


def week_windows(today: datetime.date, weeks: int) -> list[tuple[datetime.date, datetime.date]]:
    """Returns sequential 7-day future windows starting at today+1: [(D+1, D+7), (D+8, D+14), ...]."""
    windows: list[tuple[datetime.date, datetime.date]] = []
    for w in range(max(0, weeks)):
        w_start = today + datetime.timedelta(days=1 + w * 7)
        w_end = today + datetime.timedelta(days=7 + w * 7)
        windows.append((w_start, w_end))
    return windows


def compute_or_cases_hash(cases: list[dict[str, Any]]) -> str:
    """Computes a deterministic SHA-256 hash for a list of OR case dicts."""
    return hashlib.sha256(
        json.dumps(cases, ensure_ascii=False, sort_keys=True).encode("utf-8")
    ).hexdigest()


def or_case_reconcile_key(case: dict[str, Any]) -> str:
    """Builds the stable identity key for diffing OR cases within a single date."""
    mrn = str(case.get("mrn") or "").strip()
    if mrn:
        return f"mrn:{mrn}"
    norm_name = normalize_arabic_name(case.get("patientName") or "") or str(case.get("patientName") or "").lower().strip()
    start = str(case.get("startTime") or "").strip()
    room = str(case.get("orRoom") or "").lower().strip()
    return f"name:{norm_name}|{start}|{room}"


def reconcile_or_date(
    date_str: str,
    today_str: str,
    new_cases: list[dict[str, Any]],
    stored_cases: Optional[list[dict[str, Any]]],
    stored_hash: Optional[str],
    consecutive_empty_counts: dict[str, int],
) -> dict[str, Any]:
    """Computes per-date reconciliation result (added/removed/changed, hash, skip reason, empty-guard)."""
    if date_str <= today_str:
        return {
            "date": date_str,
            "skip": True,
            "reason": "not_future",
            "hash": "",
            "diff": {"added": 0, "removed": 0, "changed": 0},
        }

    new_hash = compute_or_cases_hash(new_cases)
    if stored_hash is not None and new_hash == stored_hash:
        consecutive_empty_counts[date_str] = 0
        return {
            "date": date_str,
            "skip": True,
            "reason": "hash_match",
            "hash": new_hash,
            "diff": {"added": 0, "removed": 0, "changed": 0},
        }

    had_previous_cases = bool(stored_cases) or (
        stored_hash is not None and stored_hash != compute_or_cases_hash([])
    )
    if len(new_cases) == 0 and had_previous_cases:
        consecutive_empty_counts[date_str] = consecutive_empty_counts.get(date_str, 0) + 1
        if consecutive_empty_counts[date_str] < 2:
            return {
                "date": date_str,
                "skip": True,
                "reason": "empty_guard",
                "hash": new_hash,
                "diff": {"added": 0, "removed": 0, "changed": 0},
            }
    consecutive_empty_counts[date_str] = 0

    old_map = {or_case_reconcile_key(c): c for c in (stored_cases or [])}
    new_map = {or_case_reconcile_key(c): c for c in new_cases}

    added = sum(1 for k in new_map if k not in old_map)
    removed = sum(1 for k in old_map if k not in new_map)
    changed = sum(
        1 for k, nc in new_map.items()
        if k in old_map and {fk: fv for fk, fv in nc.items() if fk != "serial"} != {fk: fv for fk, fv in old_map[k].items() if fk != "serial"}
    )

    return {
        "date": date_str,
        "skip": False,
        "reason": "changed",
        "hash": new_hash,
        "diff": {"added": added, "removed": removed, "changed": changed},
    }


_last_future_or_sync_ts: float = 0.0
_consecutive_empty_or_dates: dict[str, int] = {}


def _load_known_mrns_cache(session: requests.Session) -> None:
    """Populates _last_known_mrns_by_name from state/registry once if empty."""
    global _last_known_mrns_by_name
    if _last_known_mrns_by_name or not SUPABASE_KEY:
        return
    try:
        reg_res = session.get(
            f"{SUPABASE_REST_URL}?path=eq.state/registry&select=data",
            timeout=10,
            verify=SUPABASE_SSL_VERIFY,
        )
        if reg_res.status_code == 200 and reg_res.json():
            reg_data = (reg_res.json()[0].get("data") or {}).get("patientRoomRegistry") or {}
            for rk, rv in reg_data.items():
                if isinstance(rv, dict):
                    r_name = str(rv.get("name") or rk or "").strip()
                    r_mrn = clean_mrn_str(rv.get("mrn"))
                    if r_name and r_mrn and not r_mrn.startswith("UNKNOWN-") and any(c.isdigit() for c in r_mrn):
                        norm_rn = normalize_arabic_name(r_name)
                        if norm_rn:
                            _last_known_mrns_by_name[norm_rn] = r_mrn
    except Exception:
        pass


def _sync_or_cases_relational(
    cases: list[dict[str, Any]],
    target_date_str: str,
    session: requests.Session,
    use_replace_rpc: bool = False,
) -> None:
    """Syncs OR cases for target_date_str to PostgreSQL via sync_or_cases_for_date (or sync_or_cases fallback)."""
    rpc_cases = []
    for c in cases:
        s_pg = parse_to_pg_time(c.get("startTime"))
        e_pg = parse_to_pg_time(c.get("endTime"))
        if s_pg and e_pg and e_pg < s_pg:
            e_pg = None
        rpc_cases.append({
            **c,
            "startTime": s_pg,
            "endTime": e_pg,
            "orListDate": target_date_str,
        })

    if use_replace_rpc:
        try:
            r = session.post(
                SUPABASE_OR_FOR_DATE_RPC_URL,
                json={"p_date": target_date_str, "payload": rpc_cases},
                timeout=20,
                verify=SUPABASE_SSL_VERIFY,
            )
            if r.status_code < 400:
                return
            if r.status_code != 404:
                log(f"[OR Sync] sync_or_cases_for_date({target_date_str}) returned {r.status_code}: {r.text}", level="warning")
                return
        except Exception as rpc_err:
            log(f"[OR Sync] sync_or_cases_for_date notice: {rpc_err}", level="warning")

    if rpc_cases:
        try:
            session.post(
                SUPABASE_OR_RPC_URL,
                json={"payload": rpc_cases},
                timeout=20,
                verify=SUPABASE_SSL_VERIFY,
            )
        except Exception as rpc_err:
            log(f"[OR Sync] Relational RPC notice (non-fatal): {rpc_err}", level="warning")


def count_or_inpatients(
    or_cases: list[dict[str, Any]],
    active_mrns: Optional[set[str]] = None,
) -> int:
    """Counts OR cases that are actually inpatients (matched to active occupancy MRNs or explicitly column3=IN)."""
    count = 0
    mrn_set = active_mrns or set()
    for c in or_cases or []:
        if not isinstance(c, dict):
            continue
        c_mrn = clean_mrn_str(c.get("mrn"))
        col3 = str(c.get("column3") or "").strip().upper()
        if (c_mrn and c_mrn in mrn_set) or col3 in ("IN", "INPATIENT"):
            count += 1
    return count


def fetch_powerbi_or_and_sync(force: bool = False) -> bool:
    """Fetches same-day OR schedule from Power BI, formats times in 12-hour format, and syncs to Supabase."""
    global _last_synced_or_hash, _last_synced_or_cairo_date, _last_or_sync_ts, _in_memory_or_count, _last_known_mrns_by_name
    try:
        now_dt = datetime.datetime.now(datetime.timezone.utc)
        now_iso = now_dt.isoformat()
        cairo_now = get_cairo_now()
        cairo_date_str = cairo_now.strftime("%Y-%m-%d")

        log("[OR Sync] Fetching live same-day OR schedule from Power BI...")
        auth = HttpNtlmAuth(POWERBI_USER, POWERBI_PASS) if POWERBI_USER else None
        or_model_id = get_or_powerbi_model_id(auth=auth)
        or_payload = build_or_powerbi_payload(or_model_id, cairo_now)

        resp = requests.post(
            POWERBI_OR_EXPORT_URL,
            json=or_payload,
            auth=auth,
            timeout=(10, min(35, POWERBI_TIMEOUT))
        )
        resp.raise_for_status()

        session = get_supabase_session()
        _load_known_mrns_cache(session)

        or_cases = parse_powerbi_or_excel(resp.content, cairo_date_str, _last_known_mrns_by_name)
        _last_or_sync_ts = time.time()
        _in_memory_or_count = len(or_cases)

        current_or_hash = compute_or_cases_hash(or_cases)

        if (
            not force
            and current_or_hash == _last_synced_or_hash
            and cairo_date_str == _last_synced_or_cairo_date
        ):
            # Self-heal if state/or_list in Supabase was cleared (e.g., by a rollover) while cases exist
            should_skip = True
            if SUPABASE_KEY and len(or_cases) > 0:
                try:
                    cur_or_res = session.get(
                        f"{SUPABASE_REST_URL}?path=eq.state/or_list&select=data",
                        timeout=8,
                        verify=SUPABASE_SSL_VERIFY,
                    )
                    if cur_or_res.status_code == 200 and cur_or_res.json():
                        cur_items = (cur_or_res.json()[0].get("data") or {}).get("items") or []
                        if len(cur_items) == 0:
                            should_skip = False
                            log("[OR Sync Self-Heal] state/or_list in Supabase is empty; restoring today's OR list.")
                except Exception:
                    pass
            if should_skip:
                log(f"[OR Sync Dedup] OR schedule ({len(or_cases)} cases) unchanged since last sync; skipping redundant upsert.")
                return True

        if not SUPABASE_KEY:
            log(f"[OR Sync] Parsed {len(or_cases)} OR cases (12-hour format). SUPABASE_KEY not set; skipping DB write.", level="warning")
            return True

        # Check persisted hash in history/or/{today}/summary so restarts & peer runners skip unchanged writes
        if not force:
            try:
                sum_res = session.get(
                    f"{SUPABASE_REST_URL}?path=eq.history/or/{cairo_date_str}/summary&select=data",
                    timeout=10,
                    verify=SUPABASE_SSL_VERIFY,
                )
                if sum_res.status_code == 200 and sum_res.json():
                    sum_data = sum_res.json()[0].get("data") or {}
                    if isinstance(sum_data, dict) and sum_data.get("hash") == current_or_hash:
                        _last_synced_or_hash = current_or_hash
                        _last_synced_or_cairo_date = cairo_date_str
                        log(f"[OR Sync Dedup] OR schedule ({len(or_cases)} cases) matches persisted Supabase hash; skipping redundant upsert.")
                        return True
            except Exception:
                pass

        # 1. Fetch lightweight state/metadata and history/or_index for atomic update
        existing_meta: dict[str, Any] = {}
        existing_or_index: list[dict[str, Any]] = []
        try:
            meta_res = session.get(
                f"{SUPABASE_REST_URL}?path=in.(state/metadata,history/or_index)&select=path,data",
                timeout=12,
                verify=SUPABASE_SSL_VERIFY
            )
            if meta_res.status_code == 200:
                for row in meta_res.json():
                    p = row.get("path")
                    d = row.get("data")
                    if p == "state/metadata" and isinstance(d, dict):
                        existing_meta = d
                    elif p == "history/or_index" and isinstance(d, list):
                        existing_or_index = d
        except Exception as e:
            log(f"[OR Sync] Notice reading metadata/or_index: {e}", level="warning")

        existing_counts = dict(existing_meta.get("counts") or {}) if isinstance(existing_meta.get("counts"), dict) else {}
        existing_counts["orList"] = len(or_cases)

        updated_meta = {
            **existing_meta,
            "uploadedAt": now_iso,
            "lastDatabaseUpdatedAt": now_iso,
            "lastActiveDate": cairo_date_str,
            "counts": existing_counts
        }

        matched_inpatients = count_or_inpatients(or_cases)
        outpatients_cnt = max(0, len(or_cases) - matched_inpatients)
        or_summary = {
            "totalCases": len(or_cases),
            "matched": matched_inpatients,
            "outpatients": outpatients_cnt,
            "hash": current_or_hash,
            "timestamp": int(time.time() * 1000),
            "cairoTime": cairo_now.strftime("%Y-%m-%d %H:%M:%S")
        }

        other_or_index = [
            e for e in existing_or_index
            if isinstance(e, dict) and str(e.get("date", "")).strip() != cairo_date_str
        ]
        today_or_index_entry = {
            "date": cairo_date_str,
            "timestamp": or_summary["timestamp"],
            "cairoTime": or_summary["cairoTime"],
            "summary": {
                "totalCases": len(or_cases),
                "matched": matched_inpatients,
                "outpatients": outpatients_cnt
            }
        }
        updated_or_index = [today_or_index_entry] + other_or_index
        try:
            updated_or_index.sort(key=lambda x: str(x.get("date", "")), reverse=True)
        except Exception:
            pass

        or_nodes = [
            {"path": "state/or_list", "data": {"items": or_cases}, "updated_at": now_iso},
            {"path": "state/metadata", "data": updated_meta, "updated_at": now_iso},
            {"path": f"history/or/{cairo_date_str}/summary", "data": or_summary, "updated_at": now_iso},
            {"path": f"history/or/{cairo_date_str}/cases", "data": or_cases, "updated_at": now_iso},
            {"path": "history/or_index", "data": updated_or_index, "updated_at": now_iso}
        ]

        sb_resp = session.post(SUPABASE_REST_URL, json=or_nodes, timeout=20, verify=SUPABASE_SSL_VERIFY)
        if sb_resp.status_code not in (200, 201, 204):
            log(f"[OR Sync] Supabase RTDB upsert returned {sb_resp.status_code}: {sb_resp.text}", level="warning")
            return False

        # 2. Relational sync via sync_or_cases_for_date (with fallback to sync_or_cases)
        _sync_or_cases_relational(or_cases, cairo_date_str, session, use_replace_rpc=True)

        _last_synced_or_hash = current_or_hash
        _last_synced_or_cairo_date = cairo_date_str
        log(
            f"[OR Sync] Successfully committed {len(or_cases)} OR cases for {cairo_date_str} "
            f"({matched_inpatients} with inpatient MRN, {outpatients_cnt} day-case/unregistered, 12-hour times)."
        )
        return True
    except Exception as e:
        log(f"[OR Sync] Error fetching/syncing OR schedule: {e}", level="error")
        return False


def fetch_powerbi_or_future_and_sync(force: bool = False, dry_run: bool = False) -> bool:
    """Fetches future weeks of OR schedules week-by-week from Power BI, reconciles each future date
    against history/or/{d}/* (hash-first), and saves only changed dates into history + relational or_cases.
    Never touches state/or_list or state/metadata."""
    global _last_future_or_sync_ts
    if not OR_FUTURE_SYNC_ENABLED or OR_FUTURE_WEEKS <= 0:
        return True

    try:
        now_dt = datetime.datetime.now(datetime.timezone.utc)
        now_iso = now_dt.isoformat()
        cairo_now = get_cairo_now()
        today_str = cairo_now.strftime("%Y-%m-%d")
        windows = week_windows(cairo_now.date(), OR_FUTURE_WEEKS)
        if not windows:
            return True

        auth = HttpNtlmAuth(POWERBI_USER, POWERBI_PASS) if POWERBI_USER else None
        or_model_id = get_or_powerbi_model_id(auth=auth)
        session = get_supabase_session()
        if SUPABASE_KEY:
            _load_known_mrns_cache(session)

        changed_index_entries: dict[str, dict[str, Any]] = {}
        total_dates_updated = 0

        for w_idx, (w_start, w_end) in enumerate(windows, start=1):
            log(f"[OR Future] Fetching week {w_idx}/{len(windows)} ({w_start.isoformat()} .. {w_end.isoformat()})...")
            payload = build_or_powerbi_payload(or_model_id, cairo_now, start_date=w_start, end_date=w_end)
            resp = requests.post(
                POWERBI_OR_EXPORT_URL,
                json=payload,
                auth=auth,
                timeout=(10, min(45, POWERBI_TIMEOUT)),
            )
            resp.raise_for_status()

            cases_by_date, header_found = parse_powerbi_or_excel_by_date(
                resp.content, w_start.isoformat(), _last_known_mrns_by_name
            )
            if not header_found:
                log(f"[OR Future] Week {w_idx} header missing/unparseable; skipping window without overwriting history.", level="warning")
                continue

            window_dates: list[str] = []
            cur_d = w_start
            while cur_d <= w_end:
                window_dates.append(cur_d.isoformat())
                cur_d += datetime.timedelta(days=1)

            # Hash-first read: fetch only small summary rows for this 7-day window
            stored_summaries: dict[str, dict[str, Any]] = {}
            if SUPABASE_KEY:
                sum_paths = ",".join(f"history/or/{d}/summary" for d in window_dates)
                try:
                    sum_res = session.get(
                        f"{SUPABASE_REST_URL}?path=in.({sum_paths})&select=path,data",
                        timeout=12,
                        verify=SUPABASE_SSL_VERIFY,
                    )
                    if sum_res.status_code == 200:
                        for row in sum_res.json():
                            p = str(row.get("path") or "")
                            parts = p.split("/")
                            if len(parts) >= 3 and isinstance(row.get("data"), dict):
                                stored_summaries[parts[2]] = row["data"]
                except Exception as e:
                    log(f"[OR Future] Notice reading summaries for week {w_idx}: {e}", level="warning")

            # Identify dates whose hash differs from stored summary hash (or force=True)
            dirty_dates: list[str] = []
            for d_str in window_dates:
                new_cases = cases_by_date.get(d_str, [])
                new_hash = compute_or_cases_hash(new_cases)
                stored_hash = stored_summaries.get(d_str, {}).get("hash") if d_str in stored_summaries else None
                if force or stored_hash is None or new_hash != stored_hash:
                    dirty_dates.append(d_str)

            if not dirty_dates:
                log(f"[OR Future] Week {w_idx} ({w_start}..{w_end}): all 7 dates unchanged (hash match).")
                continue

            # Fetch full stored cases ONLY for dirty dates
            stored_cases_map: dict[str, list[dict[str, Any]]] = {}
            if SUPABASE_KEY and dirty_dates:
                case_paths = ",".join(f"history/or/{d}/cases" for d in dirty_dates)
                try:
                    c_res = session.get(
                        f"{SUPABASE_REST_URL}?path=in.({case_paths})&select=path,data",
                        timeout=15,
                        verify=SUPABASE_SSL_VERIFY,
                    )
                    if c_res.status_code == 200:
                        for row in c_res.json():
                            p = str(row.get("path") or "")
                            parts = p.split("/")
                            if len(parts) >= 3 and isinstance(row.get("data"), list):
                                stored_cases_map[parts[2]] = row["data"]
                except Exception as e:
                    log(f"[OR Future] Notice reading stored cases for week {w_idx}: {e}", level="warning")

            window_nodes: list[dict[str, Any]] = []
            dirty_rpc_batches: list[tuple[str, list[dict[str, Any]]]] = []

            for d_str in dirty_dates:
                new_cases = cases_by_date.get(d_str, [])
                stored_hash = stored_summaries.get(d_str, {}).get("hash") if d_str in stored_summaries else None
                rec = reconcile_or_date(
                    date_str=d_str,
                    today_str=today_str,
                    new_cases=new_cases,
                    stored_cases=stored_cases_map.get(d_str),
                    stored_hash=None if force else stored_hash,
                    consecutive_empty_counts=_consecutive_empty_or_dates,
                )
                if rec["skip"]:
                    if rec["reason"] == "empty_guard":
                        log(f"[OR Future] {d_str}: empty result guarded (1/2 consecutive); keeping stored list.", level="warning")
                    continue

                diff = rec["diff"]
                if dry_run:
                    log(
                        f"[OR Future Dry-Run] {d_str}: {len(new_cases)} cases "
                        f"(+{diff['added']} / -{diff['removed']} / ~{diff['changed']})"
                    )
                    continue

                matched_in = count_or_inpatients(new_cases)
                out_cnt = max(0, len(new_cases) - matched_in)
                ts_ms = int(time.time() * 1000)
                cairo_time_str = cairo_now.strftime("%Y-%m-%d %H:%M:%S")
                summary_obj = {
                    "totalCases": len(new_cases),
                    "matched": matched_in,
                    "outpatients": out_cnt,
                    "kind": "scheduled",
                    "hash": rec["hash"],
                    "diff": diff,
                    "lastRefreshedAt": now_iso,
                    "timestamp": ts_ms,
                    "cairoTime": cairo_time_str,
                }
                window_nodes.append({"path": f"history/or/{d_str}/summary", "data": summary_obj, "updated_at": now_iso})
                window_nodes.append({"path": f"history/or/{d_str}/cases", "data": new_cases, "updated_at": now_iso})
                changed_index_entries[d_str] = {
                    "date": d_str,
                    "isFuture": True,
                    "timestamp": ts_ms,
                    "cairoTime": cairo_time_str,
                    "summary": {
                        "totalCases": len(new_cases),
                        "matched": matched_in,
                        "outpatients": out_cnt,
                        "kind": "scheduled",
                        "diff": diff,
                    },
                }
                dirty_rpc_batches.append((d_str, new_cases))
                total_dates_updated += 1
                log(
                    f"[OR Future] {d_str}: {len(new_cases)} cases "
                    f"(+{diff['added']} / -{diff['removed']} / ~{diff['changed']})"
                )

            if not dry_run and SUPABASE_KEY and window_nodes:
                sb_resp = session.post(SUPABASE_REST_URL, json=window_nodes, timeout=20, verify=SUPABASE_SSL_VERIFY)
                if sb_resp.status_code not in (200, 201, 204):
                    log(f"[OR Future] Supabase RTDB upsert returned {sb_resp.status_code}: {sb_resp.text}", level="warning")
                    continue
                for d_str, d_cases in dirty_rpc_batches:
                    _sync_or_cases_relational(d_cases, d_str, session, use_replace_rpc=True)

        # Single batched read-modify-write of history/or_index if any future date changed
        if not dry_run and SUPABASE_KEY and changed_index_entries:
            try:
                idx_res = session.get(
                    f"{SUPABASE_REST_URL}?path=eq.history/or_index&select=data",
                    timeout=12,
                    verify=SUPABASE_SSL_VERIFY,
                )
                existing_idx: list[dict[str, Any]] = []
                if idx_res.status_code == 200 and idx_res.json():
                    raw_idx = idx_res.json()[0].get("data")
                    if isinstance(raw_idx, list):
                        existing_idx = raw_idx

                kept_existing = [
                    e for e in existing_idx
                    if isinstance(e, dict) and str(e.get("date", "")).strip() not in changed_index_entries
                ]
                merged_idx = list(changed_index_entries.values()) + kept_existing
                merged_idx.sort(key=lambda x: str(x.get("date", "")), reverse=True)

                session.post(
                    SUPABASE_REST_URL,
                    json=[{"path": "history/or_index", "data": merged_idx, "updated_at": now_iso}],
                    timeout=15,
                    verify=SUPABASE_SSL_VERIFY,
                )
            except Exception as idx_err:
                log(f"[OR Future] Notice updating history/or_index: {idx_err}", level="warning")

        _last_future_or_sync_ts = time.time()
        log(f"[OR Future] Cycle complete ({total_dates_updated} future date(s) updated).")
        return True
    except Exception as e:
        log(f"[OR Future] Error fetching/syncing future OR schedules: {e}", level="error")
        return False


def run_or_full_cycle(force: bool = False, force_future: Optional[bool] = None) -> bool:
    """Runs today's live OR sync first, then future weekly OR history reconciliation (non-fatal),
    and Cath Lab / Endoscopy schedules into isolated feeds/* nodes (non-fatal)."""
    today_ok = fetch_powerbi_or_and_sync(force=force)
    try:
        ff = force if force_future is None else force_future
        fetch_powerbi_or_future_and_sync(force=ff)
    except Exception as e:
        log(f"[OR Future] Non-fatal cycle error: {e}", level="warning")
    try:
        fetch_powerbi_procedures_and_sync(force=force)
    except Exception as e:
        log(f"[Procedures Sync] Non-fatal cycle error: {e}", level="warning")
    return today_ok


def run_or_sync_job(force: bool = False) -> None:
    """Executes the scheduled 2-hour OR schedule sync job."""
    if _is_paused and not force:
        log("[OR Sync Paused] Skipping scheduled OR sync cycle while paused.")
        return
    fortinet_reconnect()
    run_or_full_cycle(force=force)
    publish_standalone_heartbeat()


# --- OPD DOCTORS SCHEDULE POWER BI SYNC (STARTUP + DAILY 22:00 CAIRO PURGE & NEXT-DAY FETCH) ---

OPD_EXCLUDED_PHYSICIANS: Final[list[str]] = [
    "'Hydrotherapy   Session Room'",
    "'Abokir for Petroleum Checkup'",
    "'Check up   Brimton'",
    "'Female Checkup  Program'",
    "'Female Checkup Program 50+'",
    "'GIG Egypt Check up'",
    "'Male Checkup  Program'",
    "'Male Checkup Program 40+'",
    "'Lab   Reservation'",
    "'Male Checkup Program 50+'",
    "'Online   Consultation'",
    "'GCC   CLINIC'",
    "'Home   Care'",
    "'Mother''s day offer'",
    "'Physiotherapy   Session Room 1'",
    "'فحص   عجيبه'",
    "'Free  Mummy  Club'",
]

_last_opd_sync_ts: float = 0.0
_last_opd_hash: str = ""
_last_opd_target_date: str = ""
_last_opd_2200_done_date: str = ""
_last_opd_2200_attempt_ts: float = 0.0
_opd_2200_retry_needed: bool = False


def get_opd_target_date(now_cairo: Optional[datetime.datetime] = None) -> datetime.date:
    """Returns Cairo today before 22:00, and Cairo tomorrow at/after 22:00."""
    dt = now_cairo or get_cairo_now()
    if dt.hour >= 22:
        return dt.date() + datetime.timedelta(days=1)
    return dt.date()


def get_opd_powerbi_model_id(auth: Optional[Any] = None) -> str:
    """Dynamically retrieves the active OPD report modelId from modelsAndExploration, falling back to 235524464."""
    fallback_id = "235524464"
    try:
        report_base = POWERBI_OPD_EXPORT_URL.rsplit("/export/", 1)[0]
        meta_url = f"{report_base}/modelsAndExploration"
        resp = requests.get(meta_url, auth=auth, timeout=10)
        if resp.status_code == 200:
            data = resp.json()
            models = data.get("models", [])
            if models and "id" in models[0]:
                return str(models[0]["id"])
    except Exception as e:
        log(f"Notice: OPD dynamic modelId discovery fallback to {fallback_id}: {e}", level="warning")
    return fallback_id


def build_opd_powerbi_payload(model_id: str, target_date: datetime.date) -> dict[str, Any]:
    """Constructs the 12-column tableEx SemanticQuery payload for the OPD Doctors Sheet for target_date."""
    return {
        "exportDataType": 0,
        "executeSemanticQueryRequest": {
            "version": "1.0.0",
            "queries": [
                {
                    "Query": {
                        "Commands": [
                            {
                                "SemanticQueryDataShapeCommand": {
                                    "Query": {
                                        "Version": 2,
                                        "From": [
                                            {"Name": "r", "Entity": "ResourceSchedule_Soussi", "Type": 0},
                                            {"Name": "f1", "Entity": "FloorName_Marwan", "Type": 0},
                                        ],
                                        "Select": [
                                            {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "End time"}, "Name": "ResourceSchedule_Soussi.End time"},
                                            {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "Physicians"}, "Name": "ResourceSchedule_Soussi.EnglishFullName"},
                                            {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "Specialty"}, "Name": "ResourceSchedule_Soussi.Specialty"},
                                            {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "Specialities"}, "Name": "ResourceSchedule_Soussi.Specialities"},
                                            {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "Physician NAme"}, "Name": "ResourceSchedule_Soussi.Physician NAme"},
                                            {"Aggregation": {"Expression": {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "MaxOccupancy"}}, "Function": 0}, "Name": "Sum(ResourceSchedule_Soussi.MaxOccupancy)"},
                                            {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "FLSupervisoryLevelName"}, "Name": "ResourceSchedule_Soussi.FLSupervisoryLevelName"},
                                            {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "Start time"}, "Name": "ResourceSchedule_Soussi.Start time"},
                                            {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "WeekName"}, "Name": "ResourceSchedule_Soussi.WeekName"},
                                            {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "day"}, "Name": "Sum(ResourceSchedule_Soussi.day)"},
                                            {"Measure": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "Schedules"}, "Name": "ResourceSchedule_Soussi.Schedules"},
                                            {"Column": {"Expression": {"SourceRef": {"Source": "f1"}}, "Property": "Floor name"}, "Name": "FloorName_Marwan.Floor name"},
                                        ],
                                        "Where": [
                                            {
                                                "Condition": {
                                                    "In": {
                                                        "Expressions": [
                                                            {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "Year"}},
                                                            {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "month"}},
                                                            {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "day"}},
                                                        ],
                                                        "Values": [[
                                                            {"Literal": {"Value": f"{target_date.year}L"}},
                                                            {"Literal": {"Value": f"{target_date.month}L"}},
                                                            {"Literal": {"Value": f"{target_date.day}L"}},
                                                        ]],
                                                    }
                                                }
                                            },
                                            {
                                                "Condition": {
                                                    "Not": {
                                                        "Expression": {
                                                            "In": {
                                                                "Expressions": [{"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "Physicians"}}],
                                                                "Values": [[{"Literal": {"Value": v}}] for v in OPD_EXCLUDED_PHYSICIANS],
                                                            }
                                                        }
                                                    }
                                                }
                                            },
                                        ],
                                        "OrderBy": [
                                            {"Direction": 1, "Expression": {"Column": {"Expression": {"SourceRef": {"Source": "r"}}, "Property": "End time"}}}
                                        ],
                                    },
                                    "Binding": {
                                        "Primary": {"Groupings": [{"Projections": list(range(12)), "Subtotal": 0}]},
                                        "DataReduction": {"Primary": {"Top": {"Count": 1000000}}, "Secondary": {"Top": {"Count": 100}}},
                                        "Version": 1,
                                    },
                                }
                            },
                            {
                                "ExportDataCommand": {
                                    "Columns": [
                                        {"QueryName": "Sum(ResourceSchedule_Soussi.day)", "Name": "day"},
                                        {"QueryName": "ResourceSchedule_Soussi.WeekName", "Name": "WeekName"},
                                        {"QueryName": "ResourceSchedule_Soussi.Start time", "Name": "Start time"},
                                        {"QueryName": "ResourceSchedule_Soussi.Specialty", "Name": "Specialty"},
                                        {"QueryName": "ResourceSchedule_Soussi.EnglishFullName", "Name": "Physicians"},
                                        {"QueryName": "FloorName_Marwan.Floor name", "Name": "Floor name"},
                                        {"QueryName": "ResourceSchedule_Soussi.FLSupervisoryLevelName", "Name": "FLSupervisoryLevelName"},
                                        {"QueryName": "Sum(ResourceSchedule_Soussi.MaxOccupancy)", "Name": "Sum of MaxOccupancy"},
                                        {"QueryName": "ResourceSchedule_Soussi.Physician NAme", "Name": "Physician NAme"},
                                        {"QueryName": "ResourceSchedule_Soussi.Specialities", "Name": "Specialities"},
                                        {"QueryName": "ResourceSchedule_Soussi.End time", "Name": "End time"},
                                        {"QueryName": "ResourceSchedule_Soussi.Schedules", "Name": "Schedules"},
                                    ],
                                    "Ordering": [9, 8, 7, 2, 1, 11, 6, 5, 4, 3, 0, 10],
                                    "FiltersDescription": f"Included (1) {target_date.year} (Year) + {target_date.month} (month) + {target_date.day} (day)",
                                }
                            },
                        ]
                    }
                }
            ],
            "cancelQueries": [],
            "modelId": model_id,
            "userPreferredLocale": "en-US",
        },
    }


def parse_powerbi_opd_excel(excel_bytes: bytes, target_date_str: str) -> list[dict[str, Any]]:
    """Parses the 12-column Power BI OPD Doctors Sheet Excel export into normalized clinic session dicts."""
    df = pd.read_excel(io.BytesIO(excel_bytes), header=None)
    if df.empty:
        return []

    header_row_idx = -1
    for r_idx in range(min(10, len(df))):
        row_strs = [
            str(x).lower().strip()
            for x in df.iloc[r_idx].values
            if pd.notna(x) and "\n" not in str(x) and "applied filters" not in str(x).lower()
        ]
        if len(row_strs) >= 4 and any("physicians" in s or "specialty" in s or "start time" in s for s in row_strs):
            header_row_idx = r_idx
            break

    if header_row_idx < 0:
        return []

    headers = [str(x).strip().lower() if pd.notna(x) else "" for x in df.iloc[header_row_idx].values]

    def find_col(names: list[str], fallback: int = -1) -> int:
        for n in names:
            nl = n.lower()
            for idx, h in enumerate(headers):
                if h == nl:
                    return idx
        for n in names:
            nl = n.lower()
            if len(nl) <= 3:
                continue
            for idx, h in enumerate(headers):
                if nl in h:
                    return idx
        return fallback

    idx_day = find_col(["day"], 0)
    idx_week = find_col(["weekname", "week name"], 1)
    idx_start = find_col(["start time", "starttime"], 2)
    idx_specialty = find_col(["specialty"], 3)
    idx_phys_en = find_col(["physicians", "englishfullname", "physician en"], 4)
    idx_floor = find_col(["floor name", "floor"], 5)
    idx_level = find_col(["flsupervisorylevelname", "supervisory level", "level"], 6)
    idx_max_occ = find_col(["sum of maxoccupancy", "maxoccupancy", "max occupancy"], 7)
    idx_phys_ar = find_col(["physician name", "physician_name"], 8)
    idx_specialities = find_col(["specialities", "parent specialty"], 9)
    idx_end = find_col(["end time", "endtime"], 10)
    idx_schedules = find_col(["schedules"], 11)

    # Disambiguate "Physician NAme" (Arabic) vs "Physicians" (English)
    for idx, h in enumerate(headers):
        if h == "physician name":
            idx_phys_ar = idx
        elif h == "physicians":
            idx_phys_en = idx
        elif h == "specialty":
            idx_specialty = idx
        elif h == "specialities":
            idx_specialities = idx

    def cell_str(row_vals: Any, idx: int) -> str:
        if idx < 0 or idx >= len(row_vals):
            return ""
        v = row_vals[idx]
        if v is None or pd.isna(v):
            return ""
        s = re.sub(r"\s+", " ", str(v).replace("\xa0", " ")).strip()
        if s.lower() in ("nan", "null", "none"):
            return ""
        return s

    def cell_int(row_vals: Any, idx: int, default: int = 0) -> int:
        if idx < 0 or idx >= len(row_vals):
            return default
        v = row_vals[idx]
        if v is None or pd.isna(v):
            return default
        try:
            return int(float(v))
        except (ValueError, TypeError):
            return default

    sessions: list[dict[str, Any]] = []
    for r_idx in range(header_row_idx + 1, len(df)):
        row_vals = df.iloc[r_idx].values
        phys_en = cell_str(row_vals, idx_phys_en)
        phys_ar = cell_str(row_vals, idx_phys_ar)
        specialty = cell_str(row_vals, idx_specialty)
        specialities = cell_str(row_vals, idx_specialities)
        if not phys_en and not phys_ar and not specialty:
            continue
        if phys_en.lower() in ("physicians", "total", "applied filters:"):
            continue

        start_raw = row_vals[idx_start] if 0 <= idx_start < len(row_vals) else ""
        end_raw = row_vals[idx_end] if 0 <= idx_end < len(row_vals) else ""

        sessions.append({
            "serial": str(len(sessions) + 1),
            "day": cell_int(row_vals, idx_day, 0),
            "weekName": cell_str(row_vals, idx_week),
            "startTime": format_time_12h(start_raw) or cell_str(row_vals, idx_start),
            "endTime": format_time_12h(end_raw) or cell_str(row_vals, idx_end),
            "specialty": specialty or specialities,
            "specialities": specialities or specialty,
            "physicianEn": phys_en,
            "physicianAr": phys_ar,
            "floorName": cell_str(row_vals, idx_floor),
            "supervisoryLevel": cell_str(row_vals, idx_level),
            "maxOccupancy": cell_int(row_vals, idx_max_occ, 0),
            "schedules": cell_int(row_vals, idx_schedules, 1),
            "opdDate": target_date_str,
        })
    return sessions


def purge_opd_state(target_date_str: str, error_msg: Optional[str] = None) -> bool:
    """Clears state/opd_list for a new target date (never writes history/opd/*)."""
    global _last_opd_hash, _last_opd_target_date
    if not SUPABASE_KEY:
        return True
    try:
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
        payload: dict[str, Any] = {
            "items": [],
            "opdDate": target_date_str,
            "hash": "",
            "source": "powerbi",
            "updatedAt": now_iso,
        }
        if error_msg:
            payload["error"] = error_msg
        session = get_supabase_session()
        sb_resp = session.post(
            SUPABASE_REST_URL,
            json=[{"path": "state/opd_list", "data": payload, "updated_at": now_iso}],
            timeout=20,
            verify=SUPABASE_SSL_VERIFY,
        )
        if sb_resp.status_code not in (200, 201, 204):
            log(f"[OPD Purge] Supabase clear returned {sb_resp.status_code}: {sb_resp.text}", level="warning")
            return False
        _last_opd_hash = ""
        _last_opd_target_date = target_date_str
        return True
    except Exception as e:
        log(f"[OPD Purge] Error clearing state/opd_list: {e}", level="error")
        return False


def should_skip_redundant_opd_purge(existing_node: Optional[dict[str, Any]], target_date_str: str) -> bool:
    """Returns True if state/opd_list is already purged for target_date_str (e.g. by the app's 9:59 PM auto-purge)
    or already contains a manual upload for target_date_str so we don't wipe it before Power BI succeeds."""
    if not isinstance(existing_node, dict):
        return False
    node_date = str(existing_node.get("opdDate") or existing_node.get("purgedForDate") or "").strip()
    if not node_date or node_date < target_date_str:
        return False
    items = existing_node.get("items")
    source = str(existing_node.get("source") or "").strip().lower()
    if isinstance(items, list) and len(items) == 0:
        return True
    if source == "manual" and isinstance(items, list) and len(items) > 0:
        return True
    return False


def fetch_powerbi_opd_and_sync(
    target_date: Optional[datetime.date] = None,
    force: bool = False,
    dry_run: bool = False,
    purge_before_fetch: bool = False,
) -> bool:
    """Fetches OPD Doctors Sheet for target_date (defaults to Cairo target date) and syncs ONLY to Supabase state/opd_list (no OPD history)."""
    global _last_opd_sync_ts, _last_opd_hash, _last_opd_target_date
    cairo_now = get_cairo_now()
    t_date = target_date or get_opd_target_date(cairo_now)
    target_date_str = t_date.isoformat()
    try:
        now_dt = datetime.datetime.now(datetime.timezone.utc)
        now_iso = now_dt.isoformat()

        if purge_before_fetch and not dry_run:
            existing_opd = None
            try:
                if SUPABASE_KEY:
                    session = get_supabase_session()
                    chk = session.get(
                        f"{SUPABASE_URL}/rest/v1/rtdb_nodes?path=eq.state/opd_list&select=data",
                        timeout=10,
                        verify=SUPABASE_SSL_VERIFY,
                    )
                    if chk.status_code == 200:
                        rows_chk = chk.json()
                        if isinstance(rows_chk, list) and rows_chk and isinstance(rows_chk[0], dict):
                            existing_opd = rows_chk[0].get("data")
            except Exception:
                existing_opd = None

            if should_skip_redundant_opd_purge(existing_opd, target_date_str):
                log(f"[OPD Rollover] state/opd_list is already prepared for {target_date_str} (9:59 PM app purge / manual upload); skipping redundant clear.")
            else:
                log(f"[OPD Rollover] Purging previous OPD list before fetching {target_date_str}...")
                purge_opd_state(target_date_str)

        log(f"[OPD Sync] Fetching OPD Doctors Sheet from Power BI for {target_date_str}...")
        auth = HttpNtlmAuth(POWERBI_USER, POWERBI_PASS) if POWERBI_USER else None
        opd_model_id = get_opd_powerbi_model_id(auth=auth)
        opd_payload = build_opd_powerbi_payload(opd_model_id, t_date)

        resp = requests.post(
            POWERBI_OPD_EXPORT_URL,
            json=opd_payload,
            auth=auth,
            timeout=(10, min(45, POWERBI_TIMEOUT)),
        )
        resp.raise_for_status()

        opd_sessions = parse_powerbi_opd_excel(resp.content, target_date_str)
        _last_opd_sync_ts = time.time()
        current_hash = hashlib.sha256(
            json.dumps(opd_sessions, ensure_ascii=False, sort_keys=True).encode("utf-8")
        ).hexdigest()

        if dry_run:
            log(f"[OPD Dry-Run] Parsed {len(opd_sessions)} clinic sessions for {target_date_str}.")
            return True

        if not force and current_hash == _last_opd_hash and target_date_str == _last_opd_target_date:
            log(f"[OPD Sync Dedup] OPD schedule ({len(opd_sessions)} clinics) unchanged; skipping write.")
            return True

        if not SUPABASE_KEY:
            log(f"[OPD Sync] Parsed {len(opd_sessions)} OPD clinics. SUPABASE_KEY not set; skipping DB write.", level="warning")
            return True

        session = get_supabase_session()
        if not force:
            try:
                cur_res = session.get(
                    f"{SUPABASE_REST_URL}?path=eq.state/opd_list&select=data",
                    timeout=10,
                    verify=SUPABASE_SSL_VERIFY,
                )
                if cur_res.status_code == 200 and cur_res.json():
                    cur_data = cur_res.json()[0].get("data") or {}
                    if isinstance(cur_data, dict) and cur_data.get("hash") == current_hash and cur_data.get("opdDate") == target_date_str:
                        _last_opd_hash = current_hash
                        _last_opd_target_date = target_date_str
                        log(f"[OPD Sync Dedup] OPD schedule ({len(opd_sessions)} clinics) matches persisted hash; skipping write.")
                        return True
            except Exception:
                pass

        opd_payload_node = {
            "items": opd_sessions,
            "opdDate": target_date_str,
            "hash": current_hash,
            "source": "powerbi",
            "updatedAt": now_iso,
        }
        # Only live state/opd_list is persisted (no OPD history)
        opd_nodes = [
            {"path": "state/opd_list", "data": opd_payload_node, "updated_at": now_iso},
        ]
        sb_resp = session.post(SUPABASE_REST_URL, json=opd_nodes, timeout=20, verify=SUPABASE_SSL_VERIFY)
        if sb_resp.status_code not in (200, 201, 204):
            log(f"[OPD Sync] Supabase upsert returned {sb_resp.status_code}: {sb_resp.text}", level="warning")
            return False

        _last_opd_hash = current_hash
        _last_opd_target_date = target_date_str
        log(f"[OPD Sync] Successfully committed {len(opd_sessions)} OPD clinic sessions for {target_date_str}.")
        return True
    except Exception as e:
        log(f"[OPD Sync] Error fetching/syncing OPD Doctors Sheet: {e}", level="error")
        if purge_before_fetch and not dry_run:
            purge_opd_state(target_date_str, error_msg=str(e))
        return False


# --- ISOLATED OPERATIONAL FEEDS (feeds/*): INSURANCE APPROVALS, LIVE OPD, CATH LAB & ENDOSCOPY ---

_last_feed_hashes: dict[str, str] = {}


def compute_feed_hash(payload_body: dict[str, Any]) -> str:
    """Computes a deterministic SHA-256 hash of a feed payload, excluding volatile updatedAt/hash fields."""
    canonical = {k: v for k, v in payload_body.items() if k not in ("updatedAt", "hash")}
    raw = json.dumps(canonical, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def upsert_feed_node_if_changed(
    path: str,
    payload_body: dict[str, Any],
    force: bool = False,
    dry_run: bool = False,
) -> bool:
    """Two-tier hash-deduplicated upsert into rtdb_nodes (feeds/*):
    Tier 1: In-memory hash check (0 bytes, 0 Supabase calls).
    Tier 2: Persisted cloud hash check via select=hash:data->>hash (~150 bytes).
    Writes ONLY when data actually changed (or force=True) and never writes on dry_run.
    Returns True if an upsert was executed, False if skipped."""
    new_hash = compute_feed_hash(payload_body)

    if dry_run:
        log(f"[Feed Dry-Run] {path}: hash={new_hash[:12]} (skipped Supabase write)")
        return False

    # Tier 1: In-memory cache hit
    if not force and _last_feed_hashes.get(path) == new_hash:
        log(f"[Feed Dedup] {path} unchanged (in-memory hash {new_hash[:10]}); skipping write.")
        return False

    sb_sess = get_supabase_session()
    # Tier 2: Lightweight persisted hash check (~150 bytes) to survive runner restarts
    if not force:
        try:
            chk = sb_sess.get(
                f"{SUPABASE_REST_URL}?path=eq.{requests.utils.quote(path, safe='')}&select=hash:data->>hash",
                headers={"apikey": SUPABASE_KEY, "Authorization": f"Bearer {SUPABASE_KEY}"},
                timeout=12,
                verify=SUPABASE_SSL_VERIFY,
            )
            if chk.status_code == 200:
                rows = chk.json()
                if isinstance(rows, list) and rows and rows[0].get("hash") == new_hash:
                    _last_feed_hashes[path] = new_hash
                    log(f"[Feed Dedup] {path} unchanged (cloud hash {new_hash[:10]}); skipping write.")
                    return False
        except Exception as chk_err:
            log(f"[Feed Dedup] Non-fatal cloud hash check notice for {path}: {chk_err}", level="warning")

    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    full_payload = dict(payload_body)
    full_payload["hash"] = new_hash
    full_payload["updatedAt"] = now_iso

    resp = sb_sess.post(
        SUPABASE_REST_URL,
        headers=SUPABASE_HEADERS,
        json=[{"path": path, "data": full_payload, "updated_at": now_iso}],
        timeout=30,
        verify=SUPABASE_SSL_VERIFY,
    )
    if resp.status_code not in (200, 201, 204):
        log(f"[Feed Sync] Supabase upsert for {path} returned {resp.status_code}: {resp.text[:250]}", level="warning")
        return False

    _last_feed_hashes[path] = new_hash
    return True


def _fetch_powerbi_table_export(
    export_url: str,
    fallback_model_id: int,
    section_index: int = 0,
    where_override: Optional[list[dict[str, Any]]] = None,
    extra_select_props: Optional[list[tuple[str, str]]] = None,
    auth: Optional[Any] = None,
    timeout: tuple[int, int] = (10, 45),
) -> bytes:
    """Dynamically fetches modelsAndExploration for a Power BI report, locates its tableEx visual,
    applies optional Where filters and extra Select columns, and returns raw XLSX export bytes."""
    report_base = export_url.rsplit("/export/", 1)[0]
    meta_resp = requests.get(f"{report_base}/modelsAndExploration", auth=auth, timeout=(10, 20))
    meta_resp.raise_for_status()
    meta = meta_resp.json()
    models = meta.get("models") or []
    model_id = models[0].get("id", fallback_model_id) if models else fallback_model_id
    sections = (meta.get("exploration") or {}).get("sections") or []
    if not sections:
        raise ValueError(f"No sections in modelsAndExploration for {report_base}")
    sec = sections[min(section_index, len(sections) - 1)]

    pq: Optional[dict[str, Any]] = None
    for vc in sec.get("visualContainers") or []:
        cfg_raw = vc.get("config", "{}")
        cfg = json.loads(cfg_raw) if isinstance(cfg_raw, str) else (cfg_raw or {})
        sv = cfg.get("singleVisual") or {}
        if sv.get("visualType") == "tableEx" and sv.get("prototypeQuery"):
            pq = json.loads(json.dumps(sv["prototypeQuery"]))
            break
    if not pq or not pq.get("Select"):
        raise ValueError(f"No tableEx prototypeQuery found in section {section_index} of {report_base}")

    if extra_select_props:
        existing_names = {str(s.get("Name", "")).lower() for s in pq["Select"]}
        src_alias = (pq.get("From") or [{}])[0].get("Name", "o")
        ent_name = (pq.get("From") or [{}])[0].get("Entity", "OperationReservation_soussi")
        for prop, label in extra_select_props:
            full_name = f"{ent_name}.{label}"
            if full_name.lower() not in existing_names:
                pq["Select"].append({
                    "Column": {"Expression": {"SourceRef": {"Source": src_alias}}, "Property": prop},
                    "Name": full_name,
                })
                existing_names.add(full_name.lower())

    if where_override is not None:
        pq["Where"] = where_override

    n_cols = len(pq["Select"])
    export_cols = [
        {"QueryName": s["Name"], "Name": str(s["Name"]).split(".")[-1].rstrip(")")}
        for s in pq["Select"]
    ]
    payload = {
        "exportDataType": 0,
        "executeSemanticQueryRequest": {
            "version": "1.0.0",
            "queries": [{
                "Query": {
                    "Commands": [
                        {
                            "SemanticQueryDataShapeCommand": {
                                "Query": pq,
                                "Binding": {
                                    "Primary": {"Groupings": [{"Projections": list(range(n_cols)), "Subtotal": 0}]},
                                    "DataReduction": {"Primary": {"Top": {"Count": 100000}}, "Secondary": {"Top": {"Count": 100}}},
                                    "Version": 1,
                                },
                            }
                        },
                        {
                            "ExportDataCommand": {
                                "Columns": export_cols,
                                "Ordering": list(range(n_cols)),
                                "FiltersDescription": "",
                            }
                        },
                    ]
                }
            }],
            "cancelQueries": [],
            "modelId": model_id,
            "userPreferredLocale": "en-US",
        },
    }
    resp = requests.post(export_url, json=payload, auth=auth, timeout=timeout)
    resp.raise_for_status()
    return resp.content


def _extract_excel_table(excel_bytes: bytes, required_keywords: list[str]) -> pd.DataFrame:
    """Reads a Power BI XLSX export into a DataFrame with detected headers.
    Raises ValueError if the expected header row is missing (no-clobber guard)."""
    df = pd.read_excel(io.BytesIO(excel_bytes), header=None)
    if df.empty:
        raise ValueError("Empty Excel workbook returned from Power BI")

    header_idx = -1
    for r_idx in range(min(10, len(df))):
        row_strs = [
            str(x).lower().strip()
            for x in df.iloc[r_idx].values
            if pd.notna(x) and "\n" not in str(x) and "applied filters" not in str(x).lower()
        ]
        if len(row_strs) >= 3 and any(any(kw in s for s in row_strs) for kw in required_keywords):
            header_idx = r_idx
            break

    if header_idx < 0:
        raise ValueError(f"Could not locate expected header row (keywords={required_keywords})")

    headers = [str(x).strip() if pd.notna(x) else f"col_{i}" for i, x in enumerate(df.iloc[header_idx].values)]
    data = df.iloc[header_idx + 1:].copy()
    data.columns = headers
    return data.dropna(how="all")


def _safe_int(val: Any) -> int:
    try:
        if pd.isna(val):
            return 0
        return int(round(float(str(val).replace(",", "").strip())))
    except Exception:
        return 0


def _safe_str(val: Any) -> str:
    if val is None:
        return ""
    try:
        if pd.isna(val):
            return ""
    except Exception:
        pass
    s = str(val).strip()
    return "" if s.lower() in ("nan", "none", "nat") else s


def _find_df_col(columns: list[str], candidates: list[str]) -> Optional[str]:
    lower_map = {c.lower().strip(): c for c in columns}
    for cand in candidates:
        cl = cand.lower().strip()
        if cl in lower_map:
            return lower_map[cl]
    for cand in candidates:
        cl = cand.lower().strip()
        for k, orig in lower_map.items():
            if cl in k:
                return orig
    return None


def parse_powerbi_approvals_excel(excel_bytes: bytes) -> dict[str, Any]:
    """Parses /BIAPPROVALBedOccupancy into normalized approval bottleneck items and summaries."""
    df = _extract_excel_table(excel_bytes, ["patientbarcode", "contractorname", "rejectedrequests", "totalrequests"])
    cols = list(df.columns)

    c_mrn = _find_df_col(cols, ["PatientBarcode", "MRN"])
    c_name = _find_df_col(cols, ["EnglishFullName", "Patient Name"])
    c_room = _find_df_col(cols, ["FloorStructureName_EN", "Room"])
    c_contractor = _find_df_col(cols, ["ContractorName"])
    c_physician = _find_df_col(cols, ["Physician Name"])
    c_agent = _find_df_col(cols, ["Agent Name"])
    c_adm = _find_df_col(cols, ["AdmissionDate"])
    c_los = _find_df_col(cols, ["LOS"])
    c_status = _find_df_col(cols, ["Status"])
    c_total = _find_df_col(cols, ["TotalRequests"])
    c_pending = _find_df_col(cols, ["PendingRequests"])
    c_inprog = _find_df_col(cols, ["InProgressRequests"])
    c_rejected = _find_df_col(cols, ["RejectedRequests"])
    c_closed = _find_df_col(cols, ["ClosedRequests"])
    c_uploaded = _find_df_col(cols, ["ApprovalCount", "Uploaded Approvals"])
    c_comment = _find_df_col(cols, ["InvoiceComment"])

    items: list[dict[str, Any]] = []
    by_contractor: dict[str, dict[str, Any]] = {}
    by_agent: dict[str, dict[str, Any]] = {}

    total_pending = 0
    total_inprog = 0
    total_rejected = 0
    total_closed = 0
    total_requests = 0
    need_update_count = 0
    bottleneck_patients = 0

    for _, row in df.iterrows():
        mrn = clean_mrn_str(row[c_mrn]) if c_mrn else ""
        patient_name = _safe_str(row[c_name]) if c_name else ""
        if not mrn and not patient_name:
            continue
        room = _safe_str(row[c_room]) if c_room else ""
        contractor = _safe_str(row[c_contractor]) if c_contractor else "Unassigned"
        physician = _safe_str(row[c_physician]) if c_physician else ""
        agent = _safe_str(row[c_agent]) if c_agent else ""
        adm_date = _safe_str(row[c_adm])[:10] if c_adm else ""
        los = _safe_int(row[c_los]) if c_los else 0
        status = _safe_str(row[c_status]) if c_status else ""
        t_req = _safe_int(row[c_total]) if c_total else 0
        p_req = _safe_int(row[c_pending]) if c_pending else 0
        ip_req = _safe_int(row[c_inprog]) if c_inprog else 0
        rej_req = _safe_int(row[c_rejected]) if c_rejected else 0
        cl_req = _safe_int(row[c_closed]) if c_closed else 0
        up_cnt = _safe_int(row[c_uploaded]) if c_uploaded else 0
        comment = _safe_str(row[c_comment]) if c_comment else ""

        is_need_update = "needupdate" in status.lower().replace(" ", "")
        if rej_req > 0 or is_need_update:
            severity = "critical"
        elif p_req > 0 or ip_req > 0:
            severity = "warning"
        else:
            severity = "ok"

        if severity != "ok":
            bottleneck_patients += 1
        if is_need_update:
            need_update_count += 1

        total_pending += p_req
        total_inprog += ip_req
        total_rejected += rej_req
        total_closed += cl_req
        total_requests += t_req

        items.append({
            "mrn": mrn,
            "patientName": patient_name,
            "room": room,
            "contractor": contractor,
            "physician": physician,
            "agentName": agent,
            "admissionDate": adm_date,
            "los": los,
            "status": status,
            "totalRequests": t_req,
            "pendingRequests": p_req,
            "inProgressRequests": ip_req,
            "rejectedRequests": rej_req,
            "closedRequests": cl_req,
            "uploadedApprovals": up_cnt,
            "invoiceComment": comment,
            "severity": severity,
        })

        c_bucket = by_contractor.setdefault(contractor, {
            "contractor": contractor, "patients": 0, "bottlenecks": 0,
            "pending": 0, "inProgress": 0, "rejected": 0, "closed": 0, "total": 0,
        })
        c_bucket["patients"] += 1
        if severity != "ok":
            c_bucket["bottlenecks"] += 1
        c_bucket["pending"] += p_req
        c_bucket["inProgress"] += ip_req
        c_bucket["rejected"] += rej_req
        c_bucket["closed"] += cl_req
        c_bucket["total"] += t_req

        if agent:
            a_bucket = by_agent.setdefault(agent, {
                "agent": agent, "patients": 0, "bottlenecks": 0,
                "pending": 0, "inProgress": 0, "rejected": 0, "closed": 0, "total": 0,
            })
            a_bucket["patients"] += 1
            if severity != "ok":
                a_bucket["bottlenecks"] += 1
            a_bucket["pending"] += p_req
            a_bucket["inProgress"] += ip_req
            a_bucket["rejected"] += rej_req
            a_bucket["closed"] += cl_req
            a_bucket["total"] += t_req

    sev_rank = {"critical": 0, "warning": 1, "ok": 2}
    items.sort(key=lambda x: (sev_rank.get(x["severity"], 9), -x["rejectedRequests"], -(x["pendingRequests"] + x["inProgressRequests"]), x["room"]))

    contractors_sorted = sorted(by_contractor.values(), key=lambda x: (-x["rejected"], -(x["pending"] + x["inProgress"]), -x["patients"]))
    agents_sorted = sorted(by_agent.values(), key=lambda x: (-x["rejected"], -(x["pending"] + x["inProgress"]), -x["patients"]))

    return {
        "source": "powerbi_onprem",
        "summary": {
            "totalPatients": len(items),
            "patientsWithBottlenecks": bottleneck_patients,
            "totalPending": total_pending,
            "totalInProgress": total_inprog,
            "totalRejected": total_rejected,
            "totalClosed": total_closed,
            "totalRequests": total_requests,
            "needUpdateCount": need_update_count,
            "byContractor": contractors_sorted[:20],
            "byAgent": agents_sorted[:20],
        },
        "items": items,
    }


def fetch_powerbi_approvals_and_sync(force: bool = False, dry_run: bool = False) -> bool:
    """Fetches /BIAPPROVALBedOccupancy and upserts into feeds/insurance_approvals if changed."""
    try:
        auth = HttpNtlmAuth(POWERBI_USER, POWERBI_PASS) if POWERBI_USER else None
        xlsx_bytes = _fetch_powerbi_table_export(
            POWERBI_APPROVALS_EXPORT_URL,
            fallback_model_id=941746990,
            section_index=0,
            where_override=None,
            auth=auth,
        )
        parsed = parse_powerbi_approvals_excel(xlsx_bytes)
        wrote = upsert_feed_node_if_changed("feeds/insurance_approvals", parsed, force=force, dry_run=dry_run)
        s = parsed["summary"]
        log(
            f"[Approvals Sync] Parsed {s['totalPatients']} inpatients "
            f"(bottlenecks={s['patientsWithBottlenecks']}, rejected={s['totalRejected']}, "
            f"pending={s['totalPending']}, inProgress={s['totalInProgress']}, wrote={wrote})."
        )
        return True
    except Exception as e:
        log(f"[Approvals Sync] Non-fatal error: {e}", level="warning")
        return False


def parse_powerbi_opd_live_excels(
    live_bytes: bytes,
    queue_bytes: Optional[bytes],
    opd_date_str: str,
) -> dict[str, Any]:
    """Aggregates /BILiveOPD + /ConfirmedPatientsQueue into privacy-safe volume & queue metrics.
    Never persists raw outpatient phone numbers."""
    live_df = _extract_excel_table(live_bytes, ["maxstatusguid", "flspecialtyname", "employeeenglishfullname"])
    l_cols = list(live_df.columns)
    c_spec = _find_df_col(l_cols, ["FLSpecialtyName", "SpecialtyName"])
    c_doc_en = _find_df_col(l_cols, ["EmployeeEnglishFullName", "Physician Name"])
    c_status = _find_df_col(l_cols, ["MaxStatusGUID", "MaxStatus"])

    counts = {"Reserved": 0, "ArrivedConfirmed": 0, "StartVisit": 0, "EndVisit": 0, "Cancel": 0}
    spec_map: dict[str, dict[str, Any]] = {}
    doc_map: dict[str, dict[str, Any]] = {}

    for _, row in live_df.iterrows():
        st = _safe_str(row[c_status]) if c_status else ""
        spec = _safe_str(row[c_spec]) if c_spec else "General"
        doc_en = _safe_str(row[c_doc_en]) if c_doc_en else ""
        if not st and not spec and not doc_en:
            continue

        if st in counts:
            counts[st] += 1

        sb = spec_map.setdefault(spec, {
            "specialty": spec, "total": 0, "reserved": 0, "waiting": 0,
            "inClinic": 0, "completed": 0, "cancelled": 0,
            "confirmedQueueWaiting": 0, "pendingTicketRequests": 0,
        })
        sb["total"] += 1
        if st == "Reserved":
            sb["reserved"] += 1
        elif st == "ArrivedConfirmed":
            sb["waiting"] += 1
        elif st == "StartVisit":
            sb["inClinic"] += 1
        elif st == "EndVisit":
            sb["completed"] += 1
        elif st == "Cancel":
            sb["cancelled"] += 1

        if doc_en:
            dkey = f"{doc_en.lower()}||{spec.lower()}"
            db = doc_map.setdefault(dkey, {
                "physicianEn": doc_en, "physicianAr": "", "specialty": spec,
                "total": 0, "reserved": 0, "waiting": 0, "inClinic": 0,
                "completed": 0, "cancelled": 0,
                "confirmedQueueWaiting": 0, "confirmedQueueInClinic": 0,
                "confirmedQueueCompleted": 0, "pendingTicketRequests": 0,
            })
            db["total"] += 1
            if st == "Reserved":
                db["reserved"] += 1
            elif st == "ArrivedConfirmed":
                db["waiting"] += 1
            elif st == "StartVisit":
                db["inClinic"] += 1
            elif st == "EndVisit":
                db["completed"] += 1
            elif st == "Cancel":
                db["cancelled"] += 1

    q_waiting = 0
    q_in_clinic = 0
    q_completed = 0
    q_ticket_req = 0
    q_doc_map: dict[str, dict[str, Any]] = {}

    if queue_bytes:
        try:
            q_df = _extract_excel_table(queue_bytes, ["maxstatusguid", "flspecialtyname", "employeearabicfullname"])
            q_cols = list(q_df.columns)
            qc_spec = _find_df_col(q_cols, ["FLSpecialtyName"])
            qc_doc_ar = _find_df_col(q_cols, ["EmployeeArabicFullName"])
            qc_st = _find_df_col(q_cols, ["MaxStatusGUID"])
            qc_req = _find_df_col(q_cols, ["RequestNumberStatus"])

            for _, row in q_df.iterrows():
                qst = _safe_str(row[qc_st]) if qc_st else ""
                qspec = _safe_str(row[qc_spec]) if qc_spec else "General"
                qdoc_ar = _safe_str(row[qc_doc_ar]) if qc_doc_ar else ""
                qreq = _safe_str(row[qc_req]) if qc_req else ""

                is_req = qreq.lower() == "requested"
                if is_req:
                    q_ticket_req += 1
                if qst == "ArrivedConfirmed":
                    q_waiting += 1
                elif qst == "StartVisit":
                    q_in_clinic += 1
                elif qst == "EndVisit":
                    q_completed += 1

                if qspec in spec_map:
                    if qst == "ArrivedConfirmed":
                        spec_map[qspec]["confirmedQueueWaiting"] += 1
                    if is_req:
                        spec_map[qspec]["pendingTicketRequests"] += 1

                if qdoc_ar:
                    qk = f"{qdoc_ar.lower()}||{qspec.lower()}"
                    qb = q_doc_map.setdefault(qk, {
                        "physicianAr": qdoc_ar, "specialty": qspec,
                        "waiting": 0, "inClinic": 0, "completed": 0, "pendingTicketRequests": 0,
                    })
                    if qst == "ArrivedConfirmed":
                        qb["waiting"] += 1
                    elif qst == "StartVisit":
                        qb["inClinic"] += 1
                    elif qst == "EndVisit":
                        qb["completed"] += 1
                    if is_req:
                        qb["pendingTicketRequests"] += 1
        except Exception as qe:
            log(f"[OPD Live] Non-fatal queue parse notice: {qe}", level="warning")

    total_bookings = sum(counts.values())
    active_non_cancel = max(0, total_bookings - counts["Cancel"])
    showed_up = counts["ArrivedConfirmed"] + counts["StartVisit"] + counts["EndVisit"]
    show_up_rate = round((showed_up / active_non_cancel) * 100.0, 1) if active_non_cancel > 0 else 0.0

    by_specialty = sorted(spec_map.values(), key=lambda x: (-x["waiting"], -x["total"]))
    by_physician = sorted(doc_map.values(), key=lambda x: (-x["waiting"], -x["total"]))
    queue_by_physician_ar = sorted(q_doc_map.values(), key=lambda x: (-x["waiting"], -x["pendingTicketRequests"]))

    return {
        "opdDate": opd_date_str,
        "source": "powerbi_onprem",
        "summary": {
            "totalBookings": total_bookings,
            "reserved": counts["Reserved"],
            "arrivedWaiting": counts["ArrivedConfirmed"],
            "inClinic": counts["StartVisit"],
            "completed": counts["EndVisit"],
            "cancelled": counts["Cancel"],
            "showUpRatePct": show_up_rate,
            "confirmedQueueWaiting": q_waiting,
            "confirmedQueueInClinic": q_in_clinic,
            "confirmedQueueCompleted": q_completed,
            "pendingTicketRequests": q_ticket_req,
        },
        "bySpecialty": by_specialty,
        "byPhysician": by_physician,
        "queueByPhysicianAr": queue_by_physician_ar,
    }


def fetch_powerbi_opd_live_and_sync(force: bool = False, dry_run: bool = False) -> bool:
    """Fetches /BILiveOPD + /ConfirmedPatientsQueue and upserts into feeds/opd_live if changed.
    Skips overnight closed-clinic hours (23:00-07:29 Cairo) unless force=True or dry_run=True."""
    try:
        cairo_now = get_cairo_now()
        if not force and not dry_run and (cairo_now.hour >= 23 or cairo_now.hour < 7 or (cairo_now.hour == 7 and cairo_now.minute < 30)):
            return True

        auth = HttpNtlmAuth(POWERBI_USER, POWERBI_PASS) if POWERBI_USER else None
        live_where = [
            {"Condition": {"Not": {"Expression": {"In": {"Expressions": [{"Column": {"Expression": {"SourceRef": {"Source": "v"}}, "Property": "ReasonGUID"}}], "Values": [[{"Literal": {"Value": "'WrongData'"}}]]}}}}},
            {"Condition": {"Not": {"Expression": {"In": {"Expressions": [{"Column": {"Expression": {"SourceRef": {"Source": "v"}}, "Property": "SpecialtyName"}}], "Values": [[{"Literal": {"Value": f"'{x}'"}}] for x in ["CT", "MRI", "X Ray", "U/S"]]}}}}},
        ]
        queue_where = [
            {"Condition": {"Not": {"Expression": {"In": {"Expressions": [{"Column": {"Expression": {"SourceRef": {"Source": "v"}}, "Property": "Physician Name"}}], "Values": [[{"Literal": {"Value": f"'{x}'"}}] for x in ["موعد اشعه  CT", "موعد اشعه  MRI", "موعد اشعه  XRay", "موعد اشعه اشعه US", "Lab   Reservation"]]}}}}},
        ]

        live_bytes = _fetch_powerbi_table_export(
            POWERBI_LIVE_OPD_EXPORT_URL,
            fallback_model_id=1752932899,
            section_index=0,
            where_override=live_where,
            auth=auth,
        )
        queue_bytes: Optional[bytes] = None
        try:
            queue_bytes = _fetch_powerbi_table_export(
                POWERBI_OPD_QUEUE_EXPORT_URL,
                fallback_model_id=914096509,
                section_index=0,
                where_override=queue_where,
                auth=auth,
            )
        except Exception as q_err:
            log(f"[OPD Live] ConfirmedPatientsQueue fetch notice (continuing with BILiveOPD): {q_err}", level="warning")

        parsed = parse_powerbi_opd_live_excels(live_bytes, queue_bytes, cairo_now.date().isoformat())
        wrote = upsert_feed_node_if_changed("feeds/opd_live", parsed, force=force, dry_run=dry_run)
        s = parsed["summary"]
        log(
            f"[OPD Live Sync] {s['totalBookings']} bookings "
            f"(waiting={s['arrivedWaiting']}, inClinic={s['inClinic']}, completed={s['completed']}, "
            f"queueWaiting={s['confirmedQueueWaiting']}, wrote={wrote})."
        )
        return True
    except Exception as e:
        log(f"[OPD Live Sync] Non-fatal error: {e}", level="warning")
        return False


def _clean_procedure_op_text(raw: str) -> str:
    """Strips Cybernetics internal severity/nature suffixes like '//s-Major', '//s-Moderate', '//s-SpecialNature//'
    and deduplicates repeated slash-separated procedure names like 'OpA/OpA' -> 'OpA'."""
    if not raw:
        return ""
    cleaned = re.sub(r"\s*//\s*s-[^\s/]+/*\s*", "", raw, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s*//+\s*$", "", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if "/" in cleaned:
        parts = [p.strip() for p in cleaned.split("/") if p.strip()]
        seen: set[str] = set()
        unique_parts: list[str] = []
        for p in parts:
            key = p.lower()
            if key not in seen:
                seen.add(key)
                unique_parts.append(p)
        cleaned = " / ".join(unique_parts)
    return cleaned


def _normalize_procedure_time_12h(raw_val: Any, unit: str) -> tuple[str, str, bool]:
    """Formats a procedure time into 12-hour AM/PM.
    For Endoscopy only, bookings in the pre-dawn window 01:00..07:59 AM are auto-normalized by +12h
    to PM (fixing Cybernetics default-AM entry bug), while preserving raw_12h and setting normalized=True.
    Cath Lab is never shifted (supports 24/7 emergency PCI)."""
    raw_12h = format_time_12h(_safe_str(raw_val))
    if not raw_12h or unit != "endoscopy":
        return raw_12h, raw_12h, False
    mins = _parse_time_12h_minutes(raw_12h)
    if 60 <= mins < 480:  # 01:00 AM .. 07:59 AM
        h24 = (mins // 60) + 12
        mm = mins % 60
        h12 = 12 if (h24 % 12 == 0) else (h24 % 12)
        return f"{h12:02d}:{mm:02d} PM", raw_12h, True
    return raw_12h, raw_12h, False


def _format_actual_dt_to_12h(raw_dt_str: str) -> str:
    """Extracts HH:MM from a datetime string like '2026-11-24 13:01:21.940000' and formats to '01:01 PM'."""
    if not raw_dt_str:
        return ""
    m = re.search(r"(\d{1,2}:\d{2}(?::\d{2})?)", raw_dt_str)
    if not m:
        return ""
    return format_time_12h(m.group(1))


def _parse_time_12h_minutes(time_str: str) -> int:
    """Converts '10:00 AM' / '07:55 PM' / '19:55' into minutes since midnight for chronological sorting."""
    if not time_str:
        return 9999
    s = time_str.strip().lower()
    m = re.search(r"(\d{1,2}):(\d{2})", s)
    if not m:
        return 9999
    h = int(m.group(1))
    mins = int(m.group(2))
    is_pm = "pm" in s or "م" in s
    is_am = "am" in s or "ص" in s
    if is_pm and h < 12:
        h += 12
    elif is_am and h == 12:
        h = 0
    return h * 60 + mins


def parse_powerbi_procedure_excel(
    excel_bytes: bytes,
    unit: str,
    reference_date_str: str,
) -> dict[str, Any]:
    """Parses /BICathlabReservation or /BIEndoReservation Excel export into deduplicated procedure records.
    Deduplicates SQL join fan-out (e.g. Cathlab Dose Cartesian product) by composite slot key
    (procedureDate|mrn_or_name|startTime|room) and merges distinct multi-procedures cleanly."""
    df = _extract_excel_table(excel_bytes, ["room name", "mrn", "englishfullname", "startdatetime"])
    cols = list(df.columns)

    c_surgeon = _find_df_col(cols, ["EnglishFullName", "Surgeon Name"])
    c_class = _find_df_col(cols, ["FLClassName"])
    c_prep = _find_df_col(cols, ["PreparationInstructions"])
    c_room = _find_df_col(cols, ["Room Name", "OR Room"])
    c_contractor = _find_df_col(cols, ["ContractorName"])
    c_paidby = _find_df_col(cols, ["PaidBy"])
    c_start = _find_df_col(cols, ["Start Time"])
    c_end = _find_df_col(cols, ["End Time"])
    c_postc = _find_df_col(cols, ["PostRoomCategoryGUID", "Post C"])
    c_comment = _find_df_col(cols, ["OperativeComment"])
    c_op_en = _find_df_col(cols, ["FLOperationName", "Eng Operation Name", "Expr1"])
    c_op_ar = _find_df_col(cols, ["SLOperationName", "Ar Operation Naem", "Expr2"])
    c_mrn = _find_df_col(cols, ["MRN"])
    c_vt = _find_df_col(cols, ["VT", "Visit Type"])
    c_patient = _find_df_col(cols, ["Actual Patient Name", "Patient Name"])
    c_dose = _find_df_col(cols, ["Cathlab Dose"])
    c_start_dt = _find_df_col(cols, ["StartDateTime"])
    c_status = _find_df_col(cols, ["Status"])
    c_act_start = _find_df_col(cols, ["Actual Start"])
    c_act_end = _find_df_col(cols, ["Actual End"])

    grouped: dict[str, dict[str, Any]] = {}
    ordered_keys: list[str] = []

    def _merge_distinct(existing_val: str, new_val: str, sep: str = " / ") -> str:
        if not new_val:
            return existing_val
        parts = [p.strip() for p in existing_val.split(sep.strip()) if p.strip()] if existing_val else []
        if new_val not in parts:
            parts.append(new_val)
        return sep.join(parts)

    for _, row in df.iterrows():
        patient_name = _safe_str(row[c_patient]) if c_patient else ""
        mrn = clean_mrn_str(row[c_mrn]) if c_mrn else ""
        room = _safe_str(row[c_room]) if c_room else ""
        if not patient_name and not mrn and not room:
            continue

        raw_dt = _safe_str(row[c_start_dt]) if c_start_dt else ""
        proc_date = raw_dt[:10] if len(raw_dt) >= 10 else reference_date_str
        start_12h, raw_start_12h, start_norm = _normalize_procedure_time_12h(row[c_start], unit) if c_start else ("", "", False)
        end_12h, raw_end_12h, end_norm = _normalize_procedure_time_12h(row[c_end], unit) if c_end else ("", "", False)
        time_normalized = bool(start_norm or end_norm)
        act_start = _safe_str(row[c_act_start]) if c_act_start else ""
        act_end = _safe_str(row[c_act_end]) if c_act_end else ""
        act_start_12h = _format_actual_dt_to_12h(act_start)
        act_end_12h = _format_actual_dt_to_12h(act_end)

        raw_status = _safe_str(row[c_status]) if c_status else ""
        if not raw_status:
            if act_end:
                status = "Completed"
            elif act_start:
                status = "InOR"
            else:
                status = "Scheduled"
        else:
            status = raw_status

        op_en = _clean_procedure_op_text(_safe_str(row[c_op_en])) if c_op_en else ""
        op_ar = _clean_procedure_op_text(_safe_str(row[c_op_ar])) if c_op_ar else ""
        surgeon = re.sub(r"\s+", " ", _safe_str(row[c_surgeon])).strip() if c_surgeon else ""
        contractor = _safe_str(row[c_contractor]) if c_contractor else ""
        paid_by = _safe_str(row[c_paidby]) if c_paidby else ""
        fl_class = _safe_str(row[c_class]) if c_class else ""
        vt = _safe_str(row[c_vt]) if c_vt else ""
        post_c = _safe_str(row[c_postc]) if c_postc else ""
        prep = _safe_str(row[c_prep]) if c_prep else ""
        comment = _safe_str(row[c_comment]) if c_comment else ""
        dose = _safe_str(row[c_dose]) if c_dose else ""

        norm_name = normalize_arabic_name(patient_name) or patient_name.lower()
        group_key = f"{proc_date}|{mrn or norm_name}|{start_12h}|{room.lower()}"

        if group_key not in grouped:
            ordered_keys.append(group_key)
            grouped[group_key] = {
                "serial": str(len(ordered_keys)),
                "procedureDate": proc_date,
                "room": room,
                "startTime": start_12h,
                "endTime": end_12h,
                "rawStartTime": raw_start_12h,
                "rawEndTime": raw_end_12h,
                "timeNormalized": time_normalized,
                "actualStart": act_start,
                "actualEnd": act_end,
                "actualStartTime": act_start_12h,
                "actualEndTime": act_end_12h,
                "status": status,
                "mrn": mrn,
                "patientName": patient_name,
                "surgeonName": surgeon,
                "engOperationName": op_en,
                "arOperationName": op_ar,
                "contractorName": contractor,
                "paidBy": paid_by,
                "flClassName": fl_class,
                "vt": vt,
                "postC": post_c,
                "preparationInstructions": prep,
                "operativeComment": comment,
                "cathlabDose": dose,
            }
        else:
            ex = grouped[group_key]
            ex["engOperationName"] = _merge_distinct(ex["engOperationName"], op_en)
            ex["arOperationName"] = _merge_distinct(ex["arOperationName"], op_ar)
            ex["surgeonName"] = _merge_distinct(ex["surgeonName"], surgeon)
            ex["operativeComment"] = _merge_distinct(ex["operativeComment"], comment)
            ex["preparationInstructions"] = _merge_distinct(ex["preparationInstructions"], prep)
            ex["cathlabDose"] = _merge_distinct(ex["cathlabDose"], dose, sep=" | ")
            if not ex["endTime"] and end_12h:
                ex["endTime"] = end_12h
            if not ex["actualStart"] and act_start:
                ex["actualStart"] = act_start
                ex["actualStartTime"] = act_start_12h
            if not ex["actualEnd"] and act_end:
                ex["actualEnd"] = act_end
                ex["actualEndTime"] = act_end_12h
            if ex["status"].lower() != "completed" and status.lower() == "completed":
                ex["status"] = status
            if not ex["contractorName"] and contractor:
                ex["contractorName"] = contractor
            if not ex["paidBy"] and paid_by:
                ex["paidBy"] = paid_by
            if not ex["vt"] and vt:
                ex["vt"] = vt
            if not ex["postC"] and post_c:
                ex["postC"] = post_c

    items = [grouped[k] for k in ordered_keys]
    items.sort(key=lambda x: (x["procedureDate"], _parse_time_12h_minutes(x["startTime"]), x["room"]))

    today_cnt = 0
    upcoming_cnt = 0
    recent_cnt = 0
    in_progress_cnt = 0
    completed_today_cnt = 0
    scheduled_today_cnt = 0

    for i, item in enumerate(items, 1):
        item["serial"] = str(i)
        pd_str = item["procedureDate"]
        st_low = item["status"].lower()
        if pd_str == reference_date_str:
            today_cnt += 1
            if st_low == "inor":
                in_progress_cnt += 1
            elif st_low == "completed":
                completed_today_cnt += 1
            else:
                scheduled_today_cnt += 1
        elif pd_str > reference_date_str:
            upcoming_cnt += 1
        else:
            recent_cnt += 1

    return {
        "unit": unit,
        "referenceDate": reference_date_str,
        "source": "powerbi_onprem",
        "summary": {
            "todayCount": today_cnt,
            "upcomingCount": upcoming_cnt,
            "recentCount": recent_cnt,
            "inProgressCount": in_progress_cnt,
            "completedTodayCount": completed_today_cnt,
            "scheduledTodayCount": scheduled_today_cnt,
        },
        "items": items,
    }


def get_active_procedure_target_date(cairo_now: Optional[datetime.datetime] = None) -> datetime.date:
    """Returns active Cairo reference date for Cath Lab & Endoscopy (advances at 23:59 Cairo to match app rollover)."""
    now = cairo_now or get_cairo_now()
    if now.hour == 23 and now.minute >= 59:
        return now.date() + datetime.timedelta(days=1)
    return now.date()


def fetch_powerbi_procedures_and_sync(force: bool = False, dry_run: bool = False) -> bool:
    """Fetches Cath Lab & Endoscopy rolling 14-day schedules (-7d .. +7d) into feeds/cathlab_list & feeds/endoscopy_list."""
    cairo_today = get_active_procedure_target_date(get_cairo_now())
    win_start = cairo_today - datetime.timedelta(days=7)
    win_end = cairo_today + datetime.timedelta(days=7)
    ref_str = cairo_today.isoformat()
    auth = HttpNtlmAuth(POWERBI_USER, POWERBI_PASS) if POWERBI_USER else None

    def _build_where(rooms: list[str]) -> list[dict[str, Any]]:
        return [
            {"Condition": {"In": {"Expressions": [{"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "OR Room"}}], "Values": [[{"Literal": {"Value": f"'{rm}'"}}] for rm in rooms]}}},
            {"Condition": {"In": {"Expressions": [{"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "Status"}}], "Values": [[{"Literal": {"Value": "'Completed'"}}], [{"Literal": {"Value": "'Scheduled'"}}], [{"Literal": {"Value": "'InOR'"}}]]}}},
            {"Condition": {"Not": {"Expression": {"In": {"Expressions": [{"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "ORStatus"}}], "Values": [[{"Literal": {"Value": "'Cancel'"}}]]}}}}},
            {"Condition": {"Not": {"Expression": {"In": {"Expressions": [{"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "FLOperationName"}}], "Values": [[{"Literal": {"Value": "null"}}]]}}}}},
            {"Condition": {"And": {
                "Left": {"Comparison": {"ComparisonKind": 2, "Left": {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "StartDateTime"}}, "Right": {"Literal": {"Value": f"datetime'{win_start.isoformat()}T00:00:00'"}}}},
                "Right": {"Comparison": {"ComparisonKind": 3, "Left": {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "StartDateTime"}}, "Right": {"Literal": {"Value": f"datetime'{win_end.isoformat()}T23:59:59'"}}}},
            }}},
        ]

    specs = [
        ("cathlab", "feeds/cathlab_list", POWERBI_CATHLAB_EXPORT_URL, 141890993, 1, ["Cath Lab Theatre", "CathLab Operation Theatre 2"], [("Actual Start", "Actual Start"), ("Actual End", "Actual End")]),
        ("endoscopy", "feeds/endoscopy_list", POWERBI_ENDO_EXPORT_URL, 1497662051, 2, ["Endoscopy Operation Theatre"], [("Status", "Status"), ("VT", "VT")]),
    ]
    all_ok = True
    for unit, path, url, fallback_mid, sec_idx, rooms, extra_props in specs:
        try:
            xlsx = _fetch_powerbi_table_export(
                url,
                fallback_model_id=fallback_mid,
                section_index=sec_idx,
                where_override=_build_where(rooms),
                extra_select_props=extra_props,
                auth=auth,
            )
            parsed = parse_powerbi_procedure_excel(xlsx, unit=unit, reference_date_str=ref_str)
            parsed["windowStart"] = win_start.isoformat()
            parsed["windowEnd"] = win_end.isoformat()
            wrote = upsert_feed_node_if_changed(path, parsed, force=force, dry_run=dry_run)
            s = parsed["summary"]
            log(
                f"[Procedures Sync:{unit}] {len(parsed['items'])} cases in 14d window "
                f"(today={s['todayCount']}, upcoming={s['upcomingCount']}, recent={s['recentCount']}, wrote={wrote})."
            )
        except Exception as e:
            all_ok = False
            log(f"[Procedures Sync:{unit}] Non-fatal error: {e}", level="warning")
    return all_ok


# --- SCHEDULING & TIMEZONE ROLLOVER ORCHESTRATION ---

last_cairo_seen_date: str = ""


def check_cairo_day_rollover() -> None:
    """Detects midnight, 22:00 OPD purge+tomorrow-fetch, and 23:59 EOD rollovers in Cairo timezone."""
    global last_cairo_seen_date, _last_opd_2200_done_date, _last_opd_2200_attempt_ts, _opd_2200_retry_needed
    now_cairo = get_cairo_now()
    today_str = now_cairo.strftime("%Y-%m-%d")

    if not last_cairo_seen_date:
        last_cairo_seen_date = today_str
        return

    # Daily 10:00 PM (22:00) Cairo trigger: purge current OPD list and fetch tomorrow's OPD Doctors Sheet
    # Retries every 5 minutes until 22:30 if the initial 22:00 fetch failed.
    if now_cairo.hour == 22:
        tomorrow_date = now_cairo.date() + datetime.timedelta(days=1)
        should_initial = _last_opd_2200_done_date != today_str
        should_retry = (
            _opd_2200_retry_needed
            and now_cairo.minute <= 30
            and (time.time() - _last_opd_2200_attempt_ts) >= 300.0
        )
        if should_initial or should_retry:
            _last_opd_2200_done_date = today_str
            _last_opd_2200_attempt_ts = time.time()
            action_label = "Retry" if should_retry and not should_initial else "Trigger"
            log(
                f"[OPD 22:00 {action_label}] 22:00 Cairo reached ({today_str} {now_cairo.strftime('%H:%M')}). "
                f"Purging current OPD list and fetching tomorrow's OPD Doctors Sheet ({tomorrow_date.isoformat()})..."
            )
            if not _is_paused:
                fortinet_reconnect()
                ok = fetch_powerbi_opd_and_sync(
                    target_date=tomorrow_date,
                    force=True,
                    purge_before_fetch=True,
                )
                _opd_2200_retry_needed = not ok
                publish_standalone_heartbeat()

    clean_last_seen = last_cairo_seen_date.replace("_1159_done", "")
    if today_str != clean_last_seen:
        log(f"[Calendar Rollover] Date transitioned from {clean_last_seen} to {today_str}. Triggering midnight sync & OR refresh...")
        last_cairo_seen_date = today_str
        run_sync_job(force=True, force_future_or=False)
    elif now_cairo.hour == 23 and now_cairo.minute >= 58:
        if last_cairo_seen_date == today_str:
            last_cairo_seen_date = f"{today_str}_1159_done"
            log(f"[EOD Reset] 23:59 Cairo reached ({today_str} {now_cairo.strftime('%H:%M')}). Triggering closing snapshot...")
            run_sync_job(force=True)


def is_recent_sync_fresh(min_interval_sec: int = 180) -> bool:
    """Checks if state/metadata was updated very recently to avoid duplicate sync collisions across runners."""
    if os.getenv("FORCE_SYNC_NOW", "").strip() == "1":
        return False
    try:
        session = get_supabase_session()
        res = session.get(
            f"{SUPABASE_REST_URL}?path=eq.state/metadata&select=updated_at",
            timeout=10,
            verify=SUPABASE_SSL_VERIFY,
        )
        if res.status_code == 200 and res.json():
            updated_at = res.json()[0].get("updated_at")
            if updated_at:
                dt = datetime.datetime.fromisoformat(str(updated_at).replace("Z", "+00:00"))
                age_sec = (datetime.datetime.now(datetime.timezone.utc) - dt).total_seconds()
                if 0 <= age_sec < min_interval_sec:
                    log(f"[Sync Dedup] Another runner synced {int(age_sec)}s ago (<{min_interval_sec}s). Skipping duplicate cycle.")
                    return True
    except Exception:
        pass
    return False


# --- STANDALONE RUNNER TELEMETRY & REMOTE CONTROL (NO NODE.JS REQUIRED) ---

_sys_plat = platform.system().lower()
RUNNER_PLATFORM: Final[str] = "mac" if _sys_plat == "darwin" else ("windows" if _sys_plat.startswith("win") else "linux")
RUNNER_HOSTNAME: Final[str] = socket.gethostname() or "host"
RUNNER_ID: Final[str] = f"{RUNNER_PLATFORM}-{RUNNER_HOSTNAME}"
RUNNER_STARTED_AT: Final[str] = datetime.datetime.now(datetime.timezone.utc).isoformat()

HEARTBEAT_INTERVAL_SEC: Final[float] = 240.0  # 4-min keep-alive (events/changes still publish immediately)
STALE_RUNNER_SEC: Final[float] = 600.0  # 10-min stale timeout (2.5x keep-alive interval)
RUNNERS_REFRESH_INTERVAL_SEC: Final[float] = 600.0  # 10-min peer-runner refresh (2-stage updated_at guarded)

_runner_log_seq: int = 1
_last_published_log_seq: int = 0
_last_runners_fetch_ts: float = 0.0
_last_runners_updated_at: str = ""
_last_heartbeat_pub_ts: float = 0.0
_last_heartbeat_fingerprint: str = ""
_cached_other_runners: list[dict[str, Any]] = []
_cached_other_logs: list[dict[str, Any]] = []
_runner_logs: list[dict[str, Any]] = []
_runner_state: dict[str, Any] = {
    "runnerId": RUNNER_ID,
    "hostname": RUNNER_HOSTNAME,
    "platform": RUNNER_PLATFORM,
    "osLabel": f"{platform.system()} ({platform.release()})",
    "pid": os.getpid(),
    "startedAt": RUNNER_STARTED_AT,
    "lastHeartbeatAt": RUNNER_STARTED_AT,
    "onPremReachable": True,
    "status": "running",
    "childPid": os.getpid(),
    "restartCount": 0,
    "lastCycleStartedAt": None,
    "lastSuccessAt": None,
    "lastError": None,
    "nextRunEta": None,
    "pendingDischarge": {
        "lastCheckedAt": None,
        "totalDetected": 0,
        "addedCount": 0,
        "skippedDialysisCount": 0,
        "skippedErCount": 0,
        "skippedAlreadyDischargedCount": 0,
        "recentCases": [],
    },
}
_last_seen_run_now_id: int = 0
_last_seen_restart_id: int = 0
_last_seen_comply_force_fetch_id: int = 0
_last_seen_early_discharge_force_fetch_id: int = 0
_is_paused: bool = False


def _record_standalone_log(level: str, msg: str) -> None:
    global _runner_log_seq
    clean = str(msg).strip()
    if not clean or "Next sync in:" in clean:
        return
    for sec in (HMIS_PASS, POWERBI_PASS, FORTINET_PASS, SUPABASE_KEY):
        if sec and len(sec) > 3:
            clean = clean.replace(sec, "***")

    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    _runner_logs.append({
        "id": _runner_log_seq,
        "timestamp": now_iso,
        "level": level if level in ("info", "warning", "error") else "info",
        "message": clean,
        "runnerId": RUNNER_ID,
        "platform": RUNNER_PLATFORM,
    })
    _runner_log_seq += 1
    if len(_runner_logs) > 250:
        del _runner_logs[:-250]

    pd_stats = _runner_state["pendingDischarge"]
    if "=== STARTING SYNC JOB CYCLE ===" in clean:
        _runner_state["status"] = "syncing"
        _runner_state["lastCycleStartedAt"] = now_iso
        _runner_state["pendingDischarge"] = {
            "lastCheckedAt": now_iso,
            "totalDetected": 0,
            "addedCount": 0,
            "skippedDialysisCount": 0,
            "skippedErCount": 0,
            "skippedAlreadyDischargedCount": 0,
            "recentCases": [],
        }
    elif "successfully committed:" in clean or "[Sync Dedup]" in clean:
        _runner_state["status"] = "running"
        if "successfully committed:" in clean:
            _runner_state["lastSuccessAt"] = now_iso
            _runner_state["lastError"] = None
        _runner_state["nextRunEta"] = (
            datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=30)
        ).isoformat()
    elif "Sync error encountered:" in clean or "Max retry attempts" in clean:
        _runner_state["lastError"] = clean
        _runner_state["status"] = "error"
    elif "[HMIS Pending]" in clean:
        pd_stats["lastCheckedAt"] = now_iso
        m = re.search(r"\[HMIS Pending\]\s+(\d+)\s+case\(s\)\s+currently", clean)
        if m:
            pd_stats["totalDetected"] = int(m.group(1))
        elif "Skipped dialysis case:" in clean:
            pd_stats["skippedDialysisCount"] += 1
        elif "Skipped ER case:" in clean:
            pd_stats["skippedErCount"] += 1
        elif "Already discharged" in clean or "Already in cumulative discharged" in clean:
            pd_stats["skippedAlreadyDischargedCount"] += 1
        elif "Added to cumulative discharged:" in clean or "Would add to cumulative discharged:" in clean:
            pd_stats["addedCount"] += 1


def _check_on_prem_socket() -> bool:
    for host in ("10.12.0.10", "10.12.0.11"):
        try:
            with socket.create_connection((host, 80), timeout=2.5):
                return True
        except Exception:
            pass
    return False


def _runner_state_fingerprint() -> str:
    pd_stats = _runner_state.get("pendingDischarge") or {}
    return json.dumps(
        [
            _runner_state.get("status"),
            _runner_state.get("onPremReachable"),
            _runner_state.get("restartCount"),
            _runner_state.get("lastCycleStartedAt"),
            _runner_state.get("lastSuccessAt"),
            _runner_state.get("lastError"),
            _runner_state.get("nextRunEta"),
            _runner_state.get("lastUpdateStatus"),
            pd_stats.get("lastCheckedAt"),
            pd_stats.get("addedCount"),
        ],
        sort_keys=False,
        default=str,
    )


def _is_same_iso_ts(ts_a: str, ts_b: str) -> bool:
    if not ts_a or not ts_b:
        return False
    if ts_a == ts_b:
        return True
    try:
        dt_a = datetime.datetime.fromisoformat(ts_a.replace("Z", "+00:00"))
        dt_b = datetime.datetime.fromisoformat(ts_b.replace("Z", "+00:00"))
        return abs(dt_a.timestamp() - dt_b.timestamp()) < 0.05
    except Exception:
        return False


def publish_standalone_heartbeat(force: bool = False) -> None:
    """Publishes runner status & logs directly to Supabase so the cloud Maintenance tab works without Node.js.
    Throttles unchanged keep-alive writes to HEARTBEAT_INTERVAL_SEC (4 min) while publishing immediately
    on state/log changes or force=True, and uses a 2-stage updated_at check before full read-backs.
    """
    global _last_published_log_seq, _last_runners_fetch_ts, _last_runners_updated_at
    global _last_heartbeat_pub_ts, _last_heartbeat_fingerprint
    global _cached_other_runners, _cached_other_logs
    if not SUPABASE_KEY:
        return
    try:
        now_dt = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
        now_iso = now_dt.isoformat()
        now_ts = now_dt.timestamp()
        _runner_state["onPremReachable"] = _check_on_prem_socket()
        if _is_paused:
            _runner_state["status"] = "paused"
        elif not _runner_state["onPremReachable"]:
            _runner_state["status"] = "idle-off-prem"

        has_new_logs = (_runner_log_seq != _last_published_log_seq)
        fingerprint = _runner_state_fingerprint()
        state_changed = (fingerprint != _last_heartbeat_fingerprint)
        keep_alive_due = (_last_heartbeat_pub_ts == 0.0 or (now_ts - _last_heartbeat_pub_ts) >= HEARTBEAT_INTERVAL_SEC)

        if not force and not has_new_logs and not state_changed and not keep_alive_due:
            return

        session = get_supabase_session()
        _runner_state["lastHeartbeatAt"] = now_iso

        # Only check/fetch settings/sync_runners when new logs exist or every 10 minutes,
        # using a ~40B select=updated_at check first so single-runner setups skip 15-25KB read-backs.
        if has_new_logs or (now_ts - _last_runners_fetch_ts > RUNNERS_REFRESH_INTERVAL_SEC):
            should_fetch_full = True
            if _last_runners_updated_at:
                meta_res = session.get(
                    f"{SUPABASE_REST_URL}?path=eq.settings/sync_runners&select=updated_at",
                    timeout=10,
                    verify=SUPABASE_SSL_VERIFY,
                )
                if meta_res.status_code == 200 and meta_res.json():
                    remote_ts = str(meta_res.json()[0].get("updated_at") or "")
                    if _is_same_iso_ts(remote_ts, _last_runners_updated_at):
                        should_fetch_full = False
                        _last_runners_fetch_ts = now_ts

            if should_fetch_full:
                res = session.get(
                    f"{SUPABASE_REST_URL}?path=eq.settings/sync_runners&select=data,updated_at",
                    timeout=10,
                    verify=SUPABASE_SSL_VERIFY,
                )
                _last_runners_fetch_ts = now_ts
                existing_runners: list[dict[str, Any]] = []
                existing_logs: list[dict[str, Any]] = []
                if res.status_code == 200 and res.json():
                    row0 = res.json()[0]
                    if row0.get("updated_at"):
                        _last_runners_updated_at = str(row0.get("updated_at"))
                    d = row0.get("data") or {}
                    if isinstance(d.get("runners"), list):
                        existing_runners = d["runners"]
                    if isinstance(d.get("logs"), list):
                        existing_logs = d["logs"]

                fresh_others = []
                for r in existing_runners:
                    if not isinstance(r, dict) or r.get("runnerId") == RUNNER_ID or r.get("platform") == RUNNER_PLATFORM:
                        continue
                    try:
                        hb = datetime.datetime.fromisoformat(str(r.get("lastHeartbeatAt", "")).replace("Z", "+00:00")).timestamp()
                        if now_ts - hb < STALE_RUNNER_SEC:
                            fresh_others.append(r)
                    except Exception:
                        pass
                _cached_other_runners = fresh_others
                _cached_other_logs = [l for l in existing_logs if isinstance(l, dict) and l.get("runnerId") != RUNNER_ID]
            else:
                fresh_others = []
                for r in _cached_other_runners:
                    try:
                        hb = datetime.datetime.fromisoformat(str(r.get("lastHeartbeatAt", "")).replace("Z", "+00:00")).timestamp()
                        if now_ts - hb < STALE_RUNNER_SEC:
                            fresh_others.append(r)
                    except Exception:
                        pass
                _cached_other_runners = fresh_others
        else:
            fresh_others = []
            for r in _cached_other_runners:
                try:
                    hb = datetime.datetime.fromisoformat(str(r.get("lastHeartbeatAt", "")).replace("Z", "+00:00")).timestamp()
                    if now_ts - hb < STALE_RUNNER_SEC:
                        fresh_others.append(r)
                except Exception:
                    pass
            _cached_other_runners = fresh_others

        merged_runners = [_runner_state] + _cached_other_runners[:1]
        merged_logs = (_cached_other_logs + _runner_logs)[-150:]

        session.post(
            SUPABASE_REST_URL,
            json=[{
                "path": "settings/sync_runners",
                "data": {"runners": merged_runners, "logs": merged_logs, "updatedAt": now_iso},
                "updated_at": now_iso,
            }],
            timeout=10,
            verify=SUPABASE_SSL_VERIFY,
        )
        _last_runners_updated_at = now_iso
        _last_published_log_seq = _runner_log_seq
        _last_heartbeat_pub_ts = now_ts
        _last_heartbeat_fingerprint = fingerprint
    except Exception:
        pass


def _compute_file_sha256(file_path: str) -> str:
    try:
        with open(file_path, "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()
    except Exception:
        return ""


_LOCAL_SCRIPT_PATH: Final[str] = os.path.abspath(__file__)
_LOCAL_SCRIPT_SHA256: str = _compute_file_sha256(_LOCAL_SCRIPT_PATH)
_last_attempted_release_id: int = 0
OTA_RESTART_EXIT_CODE: Final[int] = 42


def apply_remote_bridge_update(
    script_content: str,
    expected_sha256: str,
    target_path: Optional[str] = None,
) -> tuple[bool, str]:
    """Safely verifies SHA-256 + Python syntax, backs up .bak, and atomically replaces the bridge script."""
    dest = os.path.abspath(target_path or _LOCAL_SCRIPT_PATH)
    if not isinstance(script_content, str) or len(script_content) < 1000:
        return False, "script_too_short"

    actual_sha = hashlib.sha256(script_content.encode("utf-8")).hexdigest()
    if expected_sha256 and actual_sha.lower() != str(expected_sha256).strip().lower():
        return False, f"sha256_mismatch (expected={expected_sha256[:12]}, actual={actual_sha[:12]})"

    try:
        compile(script_content, dest, "exec")
    except SyntaxError as syn_err:
        return False, f"syntax_error: {syn_err}"

    bak_path = f"{dest}.bak"
    tmp_path = f"{dest}.new"
    try:
        if os.path.exists(dest):
            with open(dest, "rb") as src_f, open(bak_path, "wb") as bak_f:
                bak_f.write(src_f.read())
        with open(tmp_path, "wb") as tmp_f:
            tmp_f.write(script_content.encode("utf-8"))
        os.replace(tmp_path, dest)
        return True, actual_sha
    except Exception as io_err:
        try:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        except Exception:
            pass
        return False, f"io_error: {io_err}"


# --- REMOTE .ENV PUSH / REVERT (ALLOWLISTED MERGE, ROTATING BACKUPS) ---
ENV_PUSH_ALLOWED_PREFIX: Final[str] = "ELITE_COMPLY_"
ENV_BACKUP_DEPTH: Final[int] = 3
_ENV_KEY_RE: Final = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")
_LOCAL_ENV_PATH: Final[str] = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
_ENV_STATE_PATH: Final[str] = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env_state.json")
_ENV_PENDING_MARKER: Final[str] = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env_pending")


def is_allowed_env_key(key: str) -> bool:
    return key == "TELEGRAM_BOT_TOKEN" or (bool(_ENV_KEY_RE.match(key)) and key.startswith(ENV_PUSH_ALLOWED_PREFIX))


def sanitize_env_updates(values: Any) -> tuple[dict[str, Optional[str]], list[str]]:
    """Splits requested updates into accepted (key -> value|None for removal) and rejected key names."""
    accepted: dict[str, Optional[str]] = {}
    rejected: list[str] = []
    if not isinstance(values, dict):
        return accepted, rejected
    for raw_key, raw_val in values.items():
        key = str(raw_key).strip()
        if not is_allowed_env_key(key):
            rejected.append(key)
            continue
        if raw_val is None or str(raw_val).strip() == "":
            accepted[key] = None
            continue
        val = str(raw_val).strip()
        if any(ch in val for ch in ("\n", "\r", "\x00")) or len(val) > 4096:
            rejected.append(key)
            continue
        accepted[key] = val
    return accepted, rejected


def merge_env_text(text: str, updates: dict[str, Optional[str]]) -> str:
    """Pure merge: updates existing keys in place, appends new ones, removes keys set to None. Other lines untouched."""
    remaining = dict(updates)
    out: list[str] = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            key = stripped.split("=", 1)[0].strip()
            if key in remaining:
                new_val = remaining.pop(key)
                if new_val is not None:
                    out.append(f"{key}={new_val}")
                continue
        out.append(line)
    for key, val in remaining.items():
        if val is not None:
            out.append(f"{key}={val}")
    return "\n".join(out).rstrip("\n") + "\n"


def extract_allowed_env_values(text: str) -> dict[str, str]:
    found: dict[str, str] = {}
    for line in text.splitlines():
        stripped = line.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            k, v = stripped.split("=", 1)
            k = k.strip()
            if is_allowed_env_key(k):
                found[k] = v.strip().strip("'\"")
    return found


def rotate_env_backups(env_path: str, depth: int = ENV_BACKUP_DEPTH) -> None:
    if not os.path.exists(env_path):
        return
    for i in range(depth, 1, -1):
        older = f"{env_path}.bak.{i - 1}"
        if os.path.exists(older):
            os.replace(older, f"{env_path}.bak.{i}")
    with open(env_path, "rb") as src, open(f"{env_path}.bak.1", "wb") as dst:
        dst.write(src.read())


def _write_env_atomic(env_path: str, text: str) -> None:
    tmp = f"{env_path}.new"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    try:
        os.chmod(tmp, 0o600)
    except Exception:
        pass
    os.replace(tmp, env_path)


def apply_env_action(
    env_path: str,
    action: str,
    values: Optional[dict[str, Any]] = None,
) -> tuple[bool, str, list[str]]:
    """Applies push/disable/revert to env_path. Returns (ok, detail, changed_keys). Never logs values."""
    current = ""
    if os.path.exists(env_path):
        with open(env_path, "r", encoding="utf-8") as f:
            current = f.read()

    if action == "disable":
        updates: dict[str, Optional[str]] = {"ELITE_COMPLY_ENABLED": "0"}
        rejected: list[str] = []
    elif action == "push":
        updates, rejected = sanitize_env_updates(values)
        if not updates:
            return False, "no_valid_keys" + (f" (rejected: {','.join(rejected)})" if rejected else ""), []
    elif action == "revert":
        bak = f"{env_path}.bak.1"
        if not os.path.exists(bak):
            return False, "no_backup_available", []
        with open(bak, "r", encoding="utf-8") as f:
            bak_vals = extract_allowed_env_values(f.read())
        cur_vals = extract_allowed_env_values(current)
        updates = {k: bak_vals.get(k) for k in set(bak_vals) | set(cur_vals)}
        rejected = []
    else:
        return False, f"unknown_action:{action}", []

    new_text = merge_env_text(current, updates)
    normalized_current = (current.rstrip("\n") + "\n") if current.strip() else ""
    if new_text == normalized_current or (not normalized_current and not new_text.strip()):
        return True, "no_change", []
    rotate_env_backups(env_path)
    _write_env_atomic(env_path, new_text)
    detail = "applied" + (f" (rejected: {','.join(rejected)})" if rejected else "")
    return True, detail, sorted(updates.keys())


def _load_env_state() -> dict[str, Any]:
    try:
        with open(_ENV_STATE_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def _save_env_state(state: dict[str, Any]) -> None:
    try:
        with open(_ENV_STATE_PATH, "w", encoding="utf-8") as f:
            json.dump(state, f)
    except Exception:
        pass


def check_and_apply_env_request(ctrl: dict[str, Any]) -> None:
    """Applies a one-shot remote .env push/revert/disable signalled by settings/sync_control.envRequestId."""
    request_id = int(ctrl.get("envRequestId") or 0)
    if request_id <= 0:
        return
    state = _load_env_state()
    if request_id <= int(state.get("lastEnvRequestId") or 0):
        return
    try:
        session = get_supabase_session()
        res = session.get(
            f"{SUPABASE_REST_URL}?path=eq.settings/bridge_env_push&select=data",
            timeout=15,
            verify=SUPABASE_SSL_VERIFY,
        )
        node = (res.json()[0].get("data") if (res.status_code == 200 and res.json()) else None) or {}
        if int(node.get("requestId") or 0) != request_id:
            return
        action = str(node.get("action") or "")
        ok, detail, changed = apply_env_action(_LOCAL_ENV_PATH, action, node.get("values"))
        # Record before reporting so a crash can never re-apply the same request
        state["lastEnvRequestId"] = request_id
        _save_env_state(state)
        log(f"[Env Push] #{request_id} action={action} ok={ok} detail={detail} keys={changed}")
        status_node = {
            "requestId": request_id,
            "action": action,
            "status": "applied" if ok else "rejected",
            "detail": detail,
            "keys": changed,
            "appliedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "runnerId": RUNNER_ID,
        }  # values intentionally omitted: secrets are cleared after one use
        session.post(
            f"{SUPABASE_REST_URL}?on_conflict=path",
            json={"path": "settings/bridge_env_push", "data": status_node,
                  "updated_at": datetime.datetime.now(datetime.timezone.utc).isoformat()},
            timeout=15,
            verify=SUPABASE_SSL_VERIFY,
        )
        if ok and changed:
            with open(_ENV_PENDING_MARKER, "w") as f:
                f.write(str(request_id))
            publish_standalone_heartbeat()
            sys.exit(OTA_RESTART_EXIT_CODE)
    except SystemExit:
        raise
    except Exception as exc:
        log(f"[Env Push] Non-fatal error: {type(exc).__name__}", level="warning")


def check_and_apply_bridge_ota(ctrl: dict[str, Any]) -> None:
    """Checks settings/sync_control for a newer bridgeReleaseId and performs verified OTA self-update."""
    global _last_attempted_release_id
    release_id = int(ctrl.get("bridgeReleaseId") or 0)
    target_sha = str(ctrl.get("bridgeReleaseSha256") or "").strip().lower()
    if release_id <= 0 or not target_sha:
        return
    if target_sha == _LOCAL_SCRIPT_SHA256.lower():
        _runner_state["scriptSha256"] = _LOCAL_SCRIPT_SHA256
        _runner_state["lastUpdateStatus"] = "up_to_date"
        return
    if release_id <= _last_attempted_release_id:
        return

    _last_attempted_release_id = release_id
    log(f"[Bridge OTA] New release #{release_id} detected (sha256={target_sha[:12]}). Downloading from Supabase...")
    try:
        session = get_supabase_session()
        res = session.get(
            f"{SUPABASE_REST_URL}?path=eq.settings/bridge_release&select=data",
            timeout=25,
            verify=SUPABASE_SSL_VERIFY,
        )
        if res.status_code != 200 or not res.json():
            log(f"[Bridge OTA] Failed to fetch settings/bridge_release (HTTP {res.status_code}).", level="warning")
            _runner_state["lastUpdateStatus"] = f"fetch_failed_{res.status_code}"
            return
        rel = res.json()[0].get("data") or {}
        script_content = rel.get("scriptContent")
        ok, detail = apply_remote_bridge_update(
            script_content=str(script_content or ""),
            expected_sha256=target_sha,
            target_path=_LOCAL_SCRIPT_PATH,
        )
        if not ok:
            log(f"[Bridge OTA] Rejected update #{release_id}: {detail}", level="error")
            _runner_state["lastUpdateStatus"] = f"rejected:{detail[:40]}"
            publish_standalone_heartbeat()
            return

        log(f"[Bridge OTA] Verified & installed release #{release_id} ({detail[:12]}). Exiting with code {OTA_RESTART_EXIT_CODE} for watchdog restart...")
        _runner_state["scriptSha256"] = detail
        _runner_state["lastUpdateStatus"] = f"restarting_{release_id}"
        publish_standalone_heartbeat()
        sys.exit(OTA_RESTART_EXIT_CODE)
    except SystemExit:
        raise
    except Exception as exc:
        log(f"[Bridge OTA] Non-fatal OTA error: {exc}", level="warning")
        _runner_state["lastUpdateStatus"] = "error"


def poll_standalone_control(init_only: bool = False) -> None:
    """Polls settings/sync_control in Supabase for Pause / Resume / Run Now / Comply Force Fetch / Early Discharge Force Fetch / Restart / OTA Update commands.
    Uses a 2-stage ~40B updated_at check before downloading the JSON data payload.
    """
    global _last_seen_run_now_id, _last_seen_restart_id, _last_seen_comply_force_fetch_id, _last_seen_early_discharge_force_fetch_id, _is_paused, _last_control_updated_at
    if not SUPABASE_KEY:
        return
    try:
        _runner_state["scriptSha256"] = _LOCAL_SCRIPT_SHA256
        session = get_supabase_session()
        if not init_only and _last_control_updated_at:
            meta_res = session.get(
                f"{SUPABASE_REST_URL}?path=eq.settings/sync_control&select=updated_at",
                timeout=10,
                verify=SUPABASE_SSL_VERIFY,
            )
            if meta_res.status_code == 200 and meta_res.json():
                remote_ts = str(meta_res.json()[0].get("updated_at") or "")
                if remote_ts and remote_ts == _last_control_updated_at:
                    return
        res = session.get(
            f"{SUPABASE_REST_URL}?path=eq.settings/sync_control&select=data,updated_at",
            timeout=10,
            verify=SUPABASE_SSL_VERIFY,
        )
        if res.status_code != 200 or not res.json():
            return
        row0 = res.json()[0]
        if row0.get("updated_at"):
            _last_control_updated_at = str(row0.get("updated_at"))
        ctrl = row0.get("data") or {}
        run_now_id = int(ctrl.get("runNowRequestId") or 0)
        restart_id = int(ctrl.get("restartRequestId") or 0)
        comply_force_id = int(ctrl.get("complyForceFetchRequestId") or 0)
        ed_force_id = int(ctrl.get("earlyDischargeForceFetchRequestId") or 0)
        ed_force_target_date = str(ctrl.get("earlyDischargeForceFetchTargetDate") or "").strip() or None
        paused_flag = bool(ctrl.get("paused"))

        if init_only:
            _last_seen_run_now_id = run_now_id
            _last_seen_restart_id = restart_id
            _last_seen_comply_force_fetch_id = comply_force_id
            _last_seen_early_discharge_force_fetch_id = ed_force_id
            _is_paused = paused_flag
            check_and_apply_bridge_ota(ctrl)
            check_and_apply_env_request(ctrl)
            return

        check_and_apply_bridge_ota(ctrl)
        check_and_apply_env_request(ctrl)

        if paused_flag != _is_paused:
            _is_paused = paused_flag
            log(f"[Control] Sync state changed to {'PAUSED' if _is_paused else 'RESUMED'} by admin.")
            publish_standalone_heartbeat()

        if restart_id > _last_seen_restart_id:
            _last_seen_restart_id = restart_id
            _runner_state["restartCount"] = int(_runner_state.get("restartCount") or 0) + 1
            log("[Control] Remote Restart requested from Maintenance tab. Running fresh cycle...")
            if not _is_paused:
                run_sync_job(force=True)

        if run_now_id > _last_seen_run_now_id:
            _last_seen_run_now_id = run_now_id
            log("[Control] Remote Run-Now requested from Maintenance tab. Executing immediate sync...")
            _is_paused = False
            run_sync_job(force=True)

        if comply_force_id > _last_seen_comply_force_fetch_id:
            _last_seen_comply_force_fetch_id = comply_force_id
            if is_elite_comply_configured():
                log("[Elite-Comply] Remote Comply Force Fetch requested from Maintenance tab. Executing immediate Occupancy export...")
                try:
                    run_elite_comply_sync_job(
                        force=True,
                        slot_label=f"manual-{get_cairo_now().strftime('%H-%M')}",
                    )
                except Exception as ec_err:
                    log(f"[Elite-Comply] Comply Force Fetch error: {ec_err}", level="error")
            else:
                log("[Elite-Comply] Comply Force Fetch ignored: Elite-Comply Supabase credentials not configured.", level="warning")
            publish_standalone_heartbeat()

        if ed_force_id > _last_seen_early_discharge_force_fetch_id:
            _last_seen_early_discharge_force_fetch_id = ed_force_id
            resolved_ed_date = ed_force_target_date or get_cairo_now().date().isoformat()
            log(f"[Early Discharge] Remote Force Fetch requested for {resolved_ed_date}. Fetching from Power BI...")
            try:
                fetch_powerbi_early_discharge_and_sync(
                    target_date_str=resolved_ed_date,
                    force=True,
                    dry_run=False,
                )
            except Exception as ed_err:
                log(f"[Early Discharge] Remote Force Fetch error: {ed_err}", level="error")
            publish_standalone_heartbeat()
    except Exception:
        pass


def run_sync_job(force: bool = False, force_future_or: Optional[bool] = None) -> None:
    """Executes a complete sync job sequence."""
    if _is_paused and not force:
        log("[Sync Paused] Skipping scheduled sync cycle while paused.")
        publish_standalone_heartbeat()
        return
    if not force and is_recent_sync_fresh(180):
        publish_standalone_heartbeat()
        return
    log("=== STARTING SYNC JOB CYCLE ===")
    publish_standalone_heartbeat()
    fortinet_reconnect()
    fetch_powerbi_and_sync()
    try:
        fetch_powerbi_approvals_and_sync(force=force)
    except Exception as e:
        log(f"[Approvals Sync] Non-fatal cycle error: {e}", level="warning")
    try:
        fetch_powerbi_opd_live_and_sync(force=force)
    except Exception as e:
        log(f"[OPD Live Sync] Non-fatal cycle error: {e}", level="warning")
    if force or _last_or_sync_ts == 0.0 or (time.time() - _last_or_sync_ts) >= 7200.0:
        run_or_full_cycle(force=force, force_future=force_future_or)
    if _last_opd_sync_ts == 0.0 or force:
        cairo_now = get_cairo_now()
        opd_target = get_opd_target_date(cairo_now)
        fetch_powerbi_opd_and_sync(target_date=opd_target, force=force)
    # A forced run (Maintenance "Run Now"/"Restart", --once --force) also forces Elite-Comply.
    # Isolated: Elite-Comply errors never affect the main cycle; no-op when unconfigured/disabled.
    if force and is_elite_comply_configured() and _ec_enabled:
        try:
            run_elite_comply_sync_job(force=True, slot_label=f"manual-{get_cairo_now().strftime('%H-%M')}")
        except Exception as e:
            log(f"[Elite-Comply] Forced cycle non-fatal error: {e}", level="warning")
    publish_standalone_heartbeat()


# --- ELITE-COMPLY INDEPENDENT 6-HOUR AUTO-FETCH PIPELINE (SECONDARY SUPABASE) ---
_ec_session: Optional[requests.Session] = None
_ec_enabled: bool = True
_ec_schedule_hours: list[int] = [1, 7, 13, 19]
_ec_retention_days: int = ELITE_COMPLY_RETENTION_DAYS_ENV
_ec_last_seen_run_now_id: int = 0
_ec_last_config_updated_at: str = ""
_ec_last_completed_slot_key: str = ""
_ec_last_uploaded_sha256: str = ""
_ec_retry_after_ts: float = 0.0
_ec_last_feed_fetched_at: str = ""
ELITE_COMPLY_CATCHUP_MAX_AGE_HOURS: Final[float] = 6.0


def is_elite_comply_catchup_due(
    last_fetched_iso: str,
    now_utc: Optional[datetime.datetime] = None,
    max_age_hours: float = ELITE_COMPLY_CATCHUP_MAX_AGE_HOURS,
) -> bool:
    """True when there is no Elite-Comply feed yet, or the newest one is older than max_age_hours."""
    if not last_fetched_iso:
        return True
    try:
        last = datetime.datetime.fromisoformat(str(last_fetched_iso).replace("Z", "+00:00"))
        if last.tzinfo is None:
            last = last.replace(tzinfo=datetime.timezone.utc)
    except ValueError:
        return True
    now = now_utc or datetime.datetime.now(datetime.timezone.utc)
    return (now - last).total_seconds() > max_age_hours * 3600.0


def parse_elite_comply_schedule_hours(raw: Any, default: Optional[list[int]] = None) -> list[int]:
    """Parses Cairo wall-clock schedule hours from a CSV string or list of ints into sorted unique 0..23 hours."""
    fallback = list(default) if default else [1, 7, 13, 19]
    values: list[Any] = []
    if isinstance(raw, (list, tuple, set)):
        values = list(raw)
    elif isinstance(raw, str):
        values = [part.strip() for part in raw.split(",") if part.strip()]
    elif isinstance(raw, int):
        values = [raw]

    parsed: set[int] = set()
    for item in values:
        try:
            hour = int(item)
            if 0 <= hour <= 23:
                parsed.add(hour)
        except (TypeError, ValueError):
            continue
    return sorted(parsed) if parsed else fallback


_ec_schedule_hours = parse_elite_comply_schedule_hours(ELITE_COMPLY_SCHEDULE_HOURS_ENV)


def is_elite_comply_configured() -> bool:
    """Returns True only when Elite-Comply is enabled and both secondary Supabase URL and service key are set."""
    return bool(ELITE_COMPLY_ENABLED_ENV and ELITE_COMPLY_SUPABASE_URL and ELITE_COMPLY_SUPABASE_KEY)


def get_elite_comply_supabase_session() -> requests.Session:
    """Returns a pooled requests.Session authenticated against Elite-Comply's secondary Supabase project."""
    global _ec_session
    if _ec_session is None:
        session = requests.Session()
        retry = Retry(
            total=3,
            backoff_factor=1.0,
            status_forcelist=[429, 500, 502, 503, 504],
            allowed_methods=["HEAD", "GET", "POST", "PUT", "PATCH", "DELETE"],
            raise_on_status=False,
        )
        adapter = HTTPAdapter(max_retries=retry, pool_connections=4, pool_maxsize=4)
        session.mount("https://", adapter)
        session.mount("http://", adapter)
        session.headers.update({
            "apikey": ELITE_COMPLY_SUPABASE_KEY,
            "Authorization": f"Bearer {ELITE_COMPLY_SUPABASE_KEY}",
        })
        _ec_session = session
    return _ec_session


def get_elite_comply_due_slot(
    now_cairo: datetime.datetime,
    schedule_hours: list[int],
    last_completed_slot_key: str,
) -> Optional[tuple[str, str]]:
    """Returns (slot_key, slot_label) if the current Cairo hour is a scheduled slot not yet completed."""
    hours = parse_elite_comply_schedule_hours(schedule_hours)
    if now_cairo.hour not in hours:
        return None
    cairo_date = now_cairo.strftime("%Y-%m-%d")
    slot_key = f"{cairo_date}T{now_cairo.hour:02d}"
    if slot_key == last_completed_slot_key:
        return None
    return slot_key, f"{now_cairo.hour:02d}:00"


def _get_elite_comply_model_info(auth: Optional[Any] = None) -> tuple[str, Optional[dict[str, Any]]]:
    """Discovers Power BI modelId for ELITE_COMPLY_POWERBI_EXPORT_URL."""
    fallback_id = "1874049876"
    try:
        report_base = ELITE_COMPLY_POWERBI_EXPORT_URL.rsplit("/export/", 1)[0]
        meta_url = f"{report_base}/modelsAndExploration"
        resp = requests.get(meta_url, auth=auth, timeout=10)
        if resp.status_code == 200:
            data = resp.json()
            models = data.get("models", [])
            model_id = str(models[0]["id"]) if (models and "id" in models[0]) else fallback_id
            return model_id, data
    except Exception as e:
        log(f"[Elite-Comply] Dynamic modelId discovery fallback to {fallback_id}: {e}", level="warning")
    return fallback_id, None


def _count_xlsx_rows(xlsx_bytes: bytes) -> int:
    """Best-effort count of data rows in an exported Occupancy .xlsx workbook."""
    try:
        df = pd.read_excel(io.BytesIO(xlsx_bytes), engine="openpyxl")
        return max(0, int(len(df)))
    except Exception:
        return 0


_ec_preferred_export_mode: str = ""
_ec_preferred_export_mode_ts: float = 0.0
_ec_poll_fail_count: int = 0


def fetch_elite_comply_occupancy_xlsx(
    auth: Optional[Any] = None,
) -> tuple[bytes, str, int]:
    """Fetches a fresh Occupancy .xlsx from Power BI using Elite-Comply's dedicated column set.

    Uses progressive extra-column fallback so one unavailable extra column (e.g. PatientAdmissionGUID
    or DiagnosisHistory) never drops VTE DATA and Nutration. Caches full 'elite_comply' mode for 24h,
    but caps degraded fallback caching to 1h so full columns are retried automatically.
    """
    global _ec_preferred_export_mode, _ec_preferred_export_mode_ts
    active_auth = auth if auth is not None else (HttpNtlmAuth(POWERBI_USER, POWERBI_PASS) if POWERBI_USER else None)
    active_model_id, exploration_data = _get_elite_comply_model_info(auth=active_auth)
    elite_cols = list(ORDERED_POWERBI_COLUMNS) + list(ELITE_COMPLY_EXTRA_COLUMNS)
    vte_nutr_cols = list(ORDERED_POWERBI_COLUMNS) + ["VTE DATA", "Nutration"]
    vte_only_cols = list(ORDERED_POWERBI_COLUMNS) + ["VTE DATA"]
    nutr_only_cols = list(ORDERED_POWERBI_COLUMNS) + ["Nutration"]

    candidates: list[tuple[str, dict[str, Any]]] = [
        ("elite_comply", build_powerbi_payload(active_model_id, columns=elite_cols)),
        ("elite_comply_vte_nutr", build_powerbi_payload(active_model_id, columns=vte_nutr_cols)),
        ("elite_comply_vte_only", build_powerbi_payload(active_model_id, columns=vte_only_cols)),
        ("elite_comply_nutr_only", build_powerbi_payload(active_model_id, columns=nutr_only_cols)),
        ("standard_40", build_powerbi_payload(active_model_id, columns=ORDERED_POWERBI_COLUMNS)),
    ]
    fallback_visual = build_fallback_visual_payload(active_model_id, exploration_data)
    if fallback_visual:
        candidates.append(("fallback_visual", fallback_visual))

    cache_ttl = 86400.0 if _ec_preferred_export_mode == "elite_comply" else 3600.0
    if _ec_preferred_export_mode and (time.time() - _ec_preferred_export_mode_ts) < cache_ttl:
        candidates.sort(key=lambda c: 0 if c[0] == _ec_preferred_export_mode else 1)

    last_err: Optional[Exception] = None
    for mode, payload in candidates:
        try:
            resp = requests.post(
                ELITE_COMPLY_POWERBI_EXPORT_URL,
                json=payload,
                auth=active_auth,
                timeout=(10, min(45, POWERBI_TIMEOUT)),
            )
            resp.raise_for_status()
            if not resp.content or len(resp.content) < 512:
                raise ValueError(f"Empty or truncated .xlsx response ({len(resp.content)} bytes)")
            row_count = _count_xlsx_rows(resp.content)
            _ec_preferred_export_mode = mode
            _ec_preferred_export_mode_ts = time.time()
            if mode != "elite_comply":
                log(
                    f"[Elite-Comply] Export succeeded in fallback mode '{mode}' "
                    f"(will retry full 'elite_comply' after 1h).",
                    level="warning",
                )
            return resp.content, mode, row_count
        except Exception as err:
            last_err = err
            log(f"[Elite-Comply] Power BI export mode '{mode}' failed ({err}); trying next fallback...", level="warning")

    raise RuntimeError(f"All Elite-Comply Power BI export modes failed: {last_err}")


def _update_elite_comply_config_status(
    *,
    last_status: str,
    last_error: Optional[str] = None,
    last_fetch_at: Optional[str] = None,
) -> None:
    """Updates heartbeat/status fields on Elite-Comply's public.bridge_sync_config singleton row."""
    if not is_elite_comply_configured():
        return
    try:
        session = get_elite_comply_supabase_session()
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
        body: dict[str, Any] = {
            "last_heartbeat_at": now_iso,
            "last_status": last_status[:64],
            "last_error": (last_error[:500] if last_error else None),
            "runner_id": RUNNER_ID,
        }
        if last_fetch_at:
            body["last_fetch_at"] = last_fetch_at
        session.patch(
            f"{ELITE_COMPLY_SUPABASE_URL}/rest/v1/bridge_sync_config?id=eq.default",
            json=body,
            headers={"Content-Type": "application/json", "Prefer": "return=minimal"},
            timeout=10,
            verify=SUPABASE_SSL_VERIFY,
        )
    except Exception:
        pass


def prune_elite_comply_old_feeds(
    session: requests.Session,
    retention_days: int,
    cairo_today: datetime.date,
) -> int:
    """Deletes Elite-Comply Storage .xlsx files and metadata rows older than retention_days."""
    cutoff_date = (cairo_today - datetime.timedelta(days=max(1, retention_days))).isoformat()
    res = session.get(
        f"{ELITE_COMPLY_SUPABASE_URL}/rest/v1/bridge_occupancy_feeds"
        f"?cairo_date=lt.{cutoff_date}&select=id,storage_bucket,storage_path",
        timeout=15,
        verify=SUPABASE_SSL_VERIFY,
    )
    if res.status_code != 200:
        return 0
    rows = res.json() or []
    if not rows:
        return 0

    by_bucket: dict[str, list[str]] = {}
    for row in rows:
        b = str(row.get("storage_bucket") or ELITE_COMPLY_BUCKET)
        p = str(row.get("storage_path") or "").strip()
        if p:
            by_bucket.setdefault(b, []).append(p)

    for bucket, prefixes in by_bucket.items():
        try:
            session.delete(
                f"{ELITE_COMPLY_SUPABASE_URL}/storage/v1/object/{bucket}",
                json={"prefixes": prefixes},
                headers={"Content-Type": "application/json"},
                timeout=20,
                verify=SUPABASE_SSL_VERIFY,
            )
        except Exception as err:
            log(f"[Elite-Comply] Storage prune warning for bucket '{bucket}': {err}", level="warning")

    del_res = session.delete(
        f"{ELITE_COMPLY_SUPABASE_URL}/rest/v1/bridge_occupancy_feeds?cairo_date=lt.{cutoff_date}",
        headers={"Prefer": "return=minimal"},
        timeout=15,
        verify=SUPABASE_SSL_VERIFY,
    )
    if del_res.status_code in (200, 204):
        log(f"[Elite-Comply] Pruned {len(rows)} snapshot(s) older than {cutoff_date} ({retention_days}d retention).")
        return len(rows)
    return 0


def poll_elite_comply_control(init_only: bool = False) -> None:
    """Polls Elite-Comply's bridge_sync_config for live schedule_hours, enabled flag, and Run-Now requests."""
    global _ec_enabled, _ec_schedule_hours, _ec_retention_days
    global _ec_last_seen_run_now_id, _ec_last_config_updated_at
    global _ec_last_uploaded_sha256, _ec_last_completed_slot_key, _ec_last_feed_fetched_at

    if not is_elite_comply_configured():
        return

    try:
        session = get_elite_comply_supabase_session()
        if not init_only and _ec_last_config_updated_at:
            meta_res = session.get(
                f"{ELITE_COMPLY_SUPABASE_URL}/rest/v1/bridge_sync_config?id=eq.default&select=updated_at",
                timeout=10,
                verify=SUPABASE_SSL_VERIFY,
            )
            if meta_res.status_code == 200 and meta_res.json():
                remote_ts = str(meta_res.json()[0].get("updated_at") or "")
                if remote_ts and remote_ts == _ec_last_config_updated_at:
                    return

        res = session.get(
            f"{ELITE_COMPLY_SUPABASE_URL}/rest/v1/bridge_sync_config"
            "?id=eq.default&select=enabled,schedule_hours,retention_days,run_now_request_id,updated_at",
            timeout=10,
            verify=SUPABASE_SSL_VERIFY,
        )
        if res.status_code != 200 or not res.json():
            if init_only:
                reason = (
                    f"HTTP {res.status_code}: {res.text[:120]}" if res.status_code != 200
                    else "bridge_sync_config has no 'default' row (run migration 0002_bridge_auto_fetch.sql)"
                )
                log(f"[Elite-Comply] Elite-Comply database NOT ready: {reason}", level="warning")
            return

        cfg = res.json()[0]
        if init_only:
            log("[Elite-Comply] Elite-Comply database reachable (bridge_sync_config OK).")
        if cfg.get("updated_at"):
            _ec_last_config_updated_at = str(cfg["updated_at"])

        new_enabled = bool(cfg.get("enabled", True))
        new_hours = parse_elite_comply_schedule_hours(cfg.get("schedule_hours"), default=_ec_schedule_hours)
        new_retention = max(1, min(90, int(cfg.get("retention_days") or ELITE_COMPLY_RETENTION_DAYS_ENV)))
        run_now_id = int(cfg.get("run_now_request_id") or 0)

        if init_only:
            _ec_enabled = new_enabled
            _ec_schedule_hours = new_hours
            _ec_retention_days = new_retention
            _ec_last_seen_run_now_id = run_now_id
            # Hydrate last uploaded SHA-256 & latest slot from DB so restarts preserve dedup state
            try:
                latest_res = session.get(
                    f"{ELITE_COMPLY_SUPABASE_URL}/rest/v1/bridge_occupancy_feeds"
                    "?select=cairo_date,slot_label,sha256,fetched_at&order=fetched_at.desc&limit=1",
                    timeout=10,
                    verify=SUPABASE_SSL_VERIFY,
                )
                if latest_res.status_code == 200 and latest_res.json():
                    latest = latest_res.json()[0]
                    _ec_last_uploaded_sha256 = str(latest.get("sha256") or "")
                    _ec_last_feed_fetched_at = str(latest.get("fetched_at") or "")
                    slot_lbl = str(latest.get("slot_label") or "")
                    c_date = str(latest.get("cairo_date") or "")
                    if c_date and len(slot_lbl) >= 2 and slot_lbl[:2].isdigit():
                        _ec_last_completed_slot_key = f"{c_date}T{slot_lbl[:2]}"
            except Exception:
                pass
            _update_elite_comply_config_status(last_status="online" if _ec_enabled else "paused")
            return

        if new_enabled != _ec_enabled:
            _ec_enabled = new_enabled
            log(f"[Elite-Comply] Remote sync state changed to {'ENABLED' if _ec_enabled else 'PAUSED'}.")
        if new_hours != _ec_schedule_hours:
            _ec_schedule_hours = new_hours
            log(f"[Elite-Comply] Remote schedule_hours updated to Cairo hours: {_ec_schedule_hours}")
        if new_retention != _ec_retention_days:
            _ec_retention_days = new_retention
            log(f"[Elite-Comply] Remote retention_days updated to {_ec_retention_days}d.")

        if run_now_id > _ec_last_seen_run_now_id:
            _ec_last_seen_run_now_id = run_now_id
            cairo_now = get_cairo_now()
            log("[Elite-Comply] Remote Run-Now requested. Executing immediate Occupancy fetch...")
            run_elite_comply_sync_job(
                force=True,
                slot_label=f"manual-{cairo_now.strftime('%H-%M')}",
            )
    except Exception as err:
        global _ec_session, _ec_poll_fail_count
        _ec_session = None
        _ec_poll_fail_count += 1
        if _ec_poll_fail_count == 1 or _ec_poll_fail_count % 5 == 0:
            log(f"[Elite-Comply] Control poll warning (#{_ec_poll_fail_count}): {err}", level="warning")


def _normalize_elite_comply_db_column_mode(column_mode: str) -> str:
    """Maps progressive fallback modes to values allowed by bridge_occupancy_feeds.column_mode CHECK constraint."""
    if column_mode in ("elite_comply", "standard_40", "fallback_visual"):
        return column_mode
    if column_mode.startswith("elite_comply_"):
        return "elite_comply"
    return "standard_40"


def run_elite_comply_sync_job(
    force: bool = False,
    dry_run: bool = False,
    slot_label: Optional[str] = None,
) -> bool:
    """Fetches a fresh Occupancy .xlsx from Power BI and uploads it to Elite-Comply's Supabase Storage + feeds table."""
    global _ec_last_uploaded_sha256

    if not dry_run and not is_elite_comply_configured():
        return False

    try:
        cairo_now = get_cairo_now()
        cairo_date_str = cairo_now.strftime("%Y-%m-%d")
        active_slot_label = slot_label or f"{cairo_now.hour:02d}:00"
        safe_slot_slug = re.sub(r"[^0-9A-Za-z_-]+", "-", active_slot_label).strip("-") or f"{cairo_now.hour:02d}-00"
        storage_path = f"{cairo_date_str}/{safe_slot_slug}.xlsx"
        file_name = f"BedOccupancy_{cairo_date_str}_{safe_slot_slug}.xlsx"

        log(f"[Elite-Comply] Starting Occupancy auto-fetch (slot={active_slot_label}, dry_run={dry_run})...")
        fortinet_reconnect()
        xlsx_bytes, column_mode, row_count = fetch_elite_comply_occupancy_xlsx()
        sha256_hex = hashlib.sha256(xlsx_bytes).hexdigest()
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()

        if dry_run:
            log(
                f"[Elite-Comply Dry-Run] Export OK | mode={column_mode} | rows={row_count} | "
                f"bytes={len(xlsx_bytes)} | sha256={sha256_hex[:12]} | target={storage_path}"
            )
            return True

        if not force and _ec_last_uploaded_sha256 and sha256_hex == _ec_last_uploaded_sha256:
            log(f"[Elite-Comply] Skipping upload: Occupancy .xlsx unchanged (sha256={sha256_hex[:12]}).")
            _update_elite_comply_config_status(last_status="unchanged", last_error=None, last_fetch_at=now_iso)
            return True

        session = get_elite_comply_supabase_session()
        upload_url = f"{ELITE_COMPLY_SUPABASE_URL}/storage/v1/object/{ELITE_COMPLY_BUCKET}/{storage_path}"
        upload_res = session.post(
            upload_url,
            data=xlsx_bytes,
            headers={
                "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "x-upsert": "true",
            },
            timeout=30,
            verify=SUPABASE_SSL_VERIFY,
        )
        if upload_res.status_code not in (200, 201):
            raise RuntimeError(f"Storage upload failed ({upload_res.status_code}): {upload_res.text[:200]}")

        feed_row = {
            "cairo_date": cairo_date_str,
            "slot_label": active_slot_label,
            "storage_bucket": ELITE_COMPLY_BUCKET,
            "storage_path": storage_path,
            "file_name": file_name,
            "sha256": sha256_hex,
            "byte_size": len(xlsx_bytes),
            "row_count": row_count,
            "column_mode": _normalize_elite_comply_db_column_mode(column_mode),
            "status": "ready",
            "error_message": None,
            "fetched_at": now_iso,
        }
        meta_res = session.post(
            f"{ELITE_COMPLY_SUPABASE_URL}/rest/v1/bridge_occupancy_feeds?on_conflict=storage_path",
            json=feed_row,
            headers={
                "Content-Type": "application/json",
                "Prefer": "resolution=merge-duplicates,return=minimal",
            },
            timeout=15,
            verify=SUPABASE_SSL_VERIFY,
        )
        if meta_res.status_code not in (200, 201, 204):
            raise RuntimeError(f"Metadata insert failed ({meta_res.status_code}): {meta_res.text[:200]}")

        _ec_last_uploaded_sha256 = sha256_hex
        prune_elite_comply_old_feeds(session, _ec_retention_days, cairo_now.date())
        _update_elite_comply_config_status(last_status="ready", last_error=None, last_fetch_at=now_iso)
        log(
            f"[Elite-Comply] Sync complete | path={storage_path} | mode={column_mode} | "
            f"rows={row_count} | bytes={len(xlsx_bytes)} | sha256={sha256_hex[:12]}"
        )
        return True
    except Exception as err:
        log(f"[Elite-Comply] Sync failed (isolated from main bridge): {err}", level="error")
        if not dry_run:
            _update_elite_comply_config_status(last_status="failed", last_error=str(err))
        return False


def maybe_run_scheduled_elite_comply_slot(now_cairo: Optional[datetime.datetime] = None) -> bool:
    """Checks whether the current Cairo wall-clock hour is a due Elite-Comply slot and executes it once."""
    global _ec_last_completed_slot_key, _ec_retry_after_ts
    if not is_elite_comply_configured() or not _ec_enabled:
        return False
    if time.time() < _ec_retry_after_ts:
        return False
    current = now_cairo or get_cairo_now()
    due = get_elite_comply_due_slot(current, _ec_schedule_hours, _ec_last_completed_slot_key)
    if not due:
        return False
    slot_key, slot_label = due
    ok = run_elite_comply_sync_job(force=False, slot_label=slot_label)
    if ok:
        _ec_last_completed_slot_key = slot_key
        _ec_retry_after_ts = 0.0
    else:
        _ec_retry_after_ts = time.time() + 300.0
    return ok


# --- EARLY DISCHARGE POWER BI SYNC (11:45 PM CAIRO — NEXT DAY'S CASES ONLY) ---

_early_discharge_last_synced_cairo_date: Optional[str] = None
_early_discharge_retry_after_ts: float = 0.0


def _normalize_early_discharge_date(val: Any) -> str:
    """Normalizes a Discharge Date cell from Power BI (date/datetime/ISO/MDY/DMY) to YYYY-MM-DD."""
    if val is None:
        return ""
    if isinstance(val, datetime.datetime):
        return val.date().isoformat()
    if isinstance(val, datetime.date):
        return val.isoformat()
    s = str(val).strip()
    if not s:
        return ""
    m_iso = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})", s)
    if m_iso:
        return f"{int(m_iso.group(1)):04d}-{int(m_iso.group(2)):02d}-{int(m_iso.group(3)):02d}"
    m_slash = re.match(r"^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2,4})", s)
    if m_slash:
        p1, p2, yr = int(m_slash.group(1)), int(m_slash.group(2)), int(m_slash.group(3))
        if yr < 100:
            yr += 2000
        if p1 > 12:
            day, month = p1, p2
        elif p2 > 12:
            month, day = p1, p2
        else:
            # Power BI export requests userPreferredLocale="en-US" (MM/DD/YYYY)
            month, day = p1, p2
        try:
            return datetime.date(yr, month, day).isoformat()
        except ValueError:
            return ""
    return ""


def summarize_powerbi_early_discharge_excel(excel_bytes: bytes) -> dict[str, Any]:
    """Returns diagnostic counts (total data rows and per-date distribution) for EarlyDischarge_Soussi."""
    if not excel_bytes:
        return {"total_rows": 0, "date_counts": {}}
    import openpyxl
    wb = openpyxl.load_workbook(io.BytesIO(excel_bytes), read_only=False, data_only=True)
    ws = wb.active
    if ws is None:
        return {"total_rows": 0, "date_counts": {}}

    rows = list(ws.iter_rows(values_only=True))
    header_idx: Optional[int] = None
    bed_col: Optional[int] = None
    date_col: Optional[int] = None
    for idx, row in enumerate(rows[:10]):
        if not row:
            continue
        norm_cells = [str(c or "").strip().lower() for c in row]
        b_idx = next((i for i, c in enumerate(norm_cells) if c in ("bed name", "bed", "room", "room name")), None)
        d_idx = next((i for i, c in enumerate(norm_cells) if c in ("discharge date", "dischargedate", "date")), None)
        if b_idx is not None and d_idx is not None:
            header_idx = idx
            bed_col = b_idx
            date_col = d_idx
            break

    if header_idx is None or bed_col is None or date_col is None:
        return {"total_rows": 0, "date_counts": {}}

    total_rows = 0
    date_counts: dict[str, int] = {}
    for row in rows[header_idx + 1:]:
        if not row or len(row) <= max(bed_col, date_col):
            continue
        raw_bed = str(row[bed_col] or "").strip()
        if not raw_bed:
            continue
        total_rows += 1
        d_norm = _normalize_early_discharge_date(row[date_col]) or "<unparsed>"
        date_counts[d_norm] = date_counts.get(d_norm, 0) + 1
    return {"total_rows": total_rows, "date_counts": date_counts}


def parse_powerbi_early_discharge_excel(excel_bytes: bytes, target_date_str: str) -> list[str]:
    """Parses EarlyDischarge_Soussi Power BI XLSX export and returns deduplicated Bed Names
    whose Discharge Date strictly matches target_date_str (YYYY-MM-DD)."""
    if not excel_bytes:
        return []
    import openpyxl
    # CRITICAL: Power BI's export for this report omits <dimension>, so read_only=True yields 1 empty row.
    wb = openpyxl.load_workbook(io.BytesIO(excel_bytes), read_only=False, data_only=True)
    ws = wb.active
    if ws is None:
        return []

    rows = list(ws.iter_rows(values_only=True))
    header_idx: Optional[int] = None
    bed_col: Optional[int] = None
    date_col: Optional[int] = None

    for idx, row in enumerate(rows[:10]):
        if not row:
            continue
        norm_cells = [str(c or "").strip().lower() for c in row]
        b_idx = next((i for i, c in enumerate(norm_cells) if c in ("bed name", "bed", "room", "room name")), None)
        d_idx = next((i for i, c in enumerate(norm_cells) if c in ("discharge date", "dischargedate", "date")), None)
        if b_idx is not None and d_idx is not None:
            header_idx = idx
            bed_col = b_idx
            date_col = d_idx
            break

    if header_idx is None or bed_col is None or date_col is None:
        log("[Early Discharge] Could not locate 'Bed Name' / 'Discharge Date' header in Power BI export.", level="warning")
        return []

    target_norm = _normalize_early_discharge_date(target_date_str) or target_date_str.strip()
    beds: list[str] = []
    seen: set[str] = set()

    for row in rows[header_idx + 1:]:
        if not row or len(row) <= max(bed_col, date_col):
            continue
        raw_bed = str(row[bed_col] or "").strip()
        if not raw_bed:
            continue
        row_date = _normalize_early_discharge_date(row[date_col])
        if row_date != target_norm:
            continue
        cleaned_bed = re.sub(r"\s+", " ", raw_bed)
        key = cleaned_bed.upper()
        if key not in seen:
            seen.add(key)
            beds.append(cleaned_bed)

    return beds


def fetch_powerbi_early_discharge_and_sync(
    target_date_str: Optional[str] = None,
    force: bool = False,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Fetches EarlyDischarge_Soussi from Power BI, filters to tomorrow (Cairo) by default,
    and replaces settings/early_discharge_rooms in Supabase + notifies Vercel Primary/Mirror."""
    cairo_now = get_cairo_now()
    resolved_target = (
        target_date_str.strip()
        if target_date_str and target_date_str.strip()
        else (cairo_now.date() + datetime.timedelta(days=1)).isoformat()
    )

    auth = HttpNtlmAuth(POWERBI_USER, POWERBI_PASS) if POWERBI_USER else None
    try:
        xlsx_bytes = _fetch_powerbi_table_export(
            POWERBI_EARLY_DISCHARGE_EXPORT_URL,
            fallback_model_id=POWERBI_EARLY_DISCHARGE_FALLBACK_MODEL_ID,
            auth=auth,
        )
    except Exception as exc:
        log(f"[Early Discharge] Failed to fetch Power BI export: {exc}", level="warning")
        return {"ok": False, "target_date": resolved_target, "beds": [], "error": str(exc)}

    beds = parse_powerbi_early_discharge_excel(xlsx_bytes, resolved_target)
    diag = summarize_powerbi_early_discharge_excel(xlsx_bytes)
    date_breakdown = ", ".join(f"{k}:{v}" for k, v in sorted(diag["date_counts"].items(), reverse=True)[:6]) or "none"
    rooms_text = "\n".join(beds)
    log(
        f"[Early Discharge] Target={resolved_target} | Exported {diag['total_rows']} row(s) "
        f"(dates: {date_breakdown}) | Matched {len(beds)} bed(s)"
        + (f": {', '.join(beds)}" if beds else " (none — will clear box)")
        + (" [DRY-RUN]" if dry_run else "")
    )

    if dry_run:
        return {"ok": True, "dry_run": True, "target_date": resolved_target, "beds": beds, "text": rooms_text}

    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    supa_ok = False
    try:
        session = get_supabase_session()
        res = session.post(
            SUPABASE_REST_URL,
            json=[{
                "path": "settings/early_discharge_rooms",
                "data": {"text": rooms_text},
                "updated_at": now_iso,
            }],
            timeout=15,
            verify=SUPABASE_SSL_VERIFY,
        )
        res.raise_for_status()
        supa_ok = True
        log(f"[Early Discharge] Replaced Supabase settings/early_discharge_rooms ({len(beds)} bed(s)).")
    except Exception as exc:
        log(f"[Early Discharge] Failed to upsert Supabase settings/early_discharge_rooms: {exc}", level="warning")

    # Also notify Primary & Mirror app endpoints so warm serverless instances update in-memory state immediately
    api_notified = 0
    for base in get_app_base_urls():
        try:
            r = requests.post(
                f"{base}/api/early-discharge-rooms",
                json={"text": rooms_text},
                timeout=15,
                verify=SUPABASE_SSL_VERIFY,
            )
            if r.ok:
                api_notified += 1
        except Exception as exc:
            log(f"[Early Discharge] Non-fatal API sync to {base} failed: {exc}", level="warning")

    return {
        "ok": supa_ok or api_notified > 0,
        "target_date": resolved_target,
        "beds": beds,
        "text": rooms_text,
        "supabase_ok": supa_ok,
        "api_notified": api_notified,
    }


def maybe_run_scheduled_early_discharge_sync(now_cairo: Optional[datetime.datetime] = None) -> bool:
    """Runs once daily at 02:00–02:12 Cairo for the same day (before the 02:15 AM Early Discharge cron)."""
    global _early_discharge_last_synced_cairo_date, _early_discharge_retry_after_ts
    if not EARLY_DISCHARGE_SYNC_ENABLED:
        return False
    if time.time() < _early_discharge_retry_after_ts:
        return False
    current = now_cairo or get_cairo_now()
    today_iso = current.date().isoformat()
    if _early_discharge_last_synced_cairo_date == today_iso:
        return False
    if current.hour != EARLY_DISCHARGE_SYNC_HOUR:
        return False
    if not (EARLY_DISCHARGE_SYNC_MINUTE <= current.minute <= EARLY_DISCHARGE_SYNC_WINDOW_END_MINUTE):
        return False

    log(
        f"[Early Discharge] Triggering scheduled {EARLY_DISCHARGE_SYNC_HOUR:02d}:"
        f"{EARLY_DISCHARGE_SYNC_MINUTE:02d} Cairo sync for today ({today_iso})..."
    )
    result = fetch_powerbi_early_discharge_and_sync(target_date_str=today_iso, force=True, dry_run=False)
    if result.get("ok"):
        _early_discharge_last_synced_cairo_date = today_iso
        _early_discharge_retry_after_ts = 0.0
        return True
    _early_discharge_retry_after_ts = time.time() + 120.0
    return False


# ===========================================================================
# ON-PREMISES HMIS PATIENT CRAWLER (TELEGRAM OTA — PREVIEW-FIRST & COMBINED)
# ===========================================================================

HMIS_CRAWLER_QUEUE_PATH: Final[str] = "settings/hmis_crawler_queue"
HMIS_CRAWLER_POLL_SEC: Final[float] = float(os.getenv("HMIS_CRAWLER_POLL_SEC", "10.0"))
HMIS_CRAWLER_IDLE_POLL_SEC: Final[float] = float(os.getenv("HMIS_CRAWLER_IDLE_POLL_SEC", str(HMIS_CRAWLER_POLL_SEC)))
HMIS_CRAWLER_BURST_POLL_SEC: Final[float] = float(os.getenv("HMIS_CRAWLER_BURST_POLL_SEC", "1.0"))
HMIS_CRAWLER_BURST_WINDOW_SEC: Final[float] = float(os.getenv("HMIS_CRAWLER_BURST_WINDOW_SEC", "90.0"))
HMIS_TELEGRAM_BOT_TOKEN: Final[str] = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
_HMIS_BATCH_POLL_PATHS: Final[tuple[str, ...]] = (
    "settings/hmis_crawler_queue",
    "settings/sync_control",
    "settings/elite_comply_control",
)
HMIS_CRAWLER_MAX_WORKERS: Final[int] = max(2, int(os.getenv("HMIS_CRAWLER_MAX_WORKERS", "6")))
HMIS_EPISODE_CACHE_TTL_SEC: Final[float] = float(os.getenv("HMIS_EPISODE_CACHE_TTL_SEC", "600.0"))
HMIS_EPISODE_CACHE_MAX_ENTRIES: Final[int] = 120
HMIS_DISCHARGE_ACTIONS_DRY_RUN: Final[bool] = os.getenv("HMIS_DISCHARGE_ACTIONS_DRY_RUN", "0").lower() in ("1", "true", "yes")
HMIS_DOCTOR_CALL_DRY_RUN: Final[bool] = os.getenv("HMIS_DOCTOR_CALL_DRY_RUN", "0").lower() in ("1", "true", "yes")
HMIS_DOCTOR_CALL_SEND_WHATSAPP: Final[bool] = os.getenv("HMIS_DOCTOR_CALL_SEND_WHATSAPP", "1").lower() not in ("0", "false", "no")
HMIS_DOCTOR_CALL_WHATSAPP_URL: Final[str] = os.getenv("HMIS_DOCTOR_CALL_WHATSAPP_URL", "http://10.12.0.50:5008/SendWhatsapp").strip()
HMIS_PHYSICIAN_ACTIONS_DRY_RUN: Final[bool] = os.getenv("HMIS_PHYSICIAN_ACTIONS_DRY_RUN", "0").lower() in ("1", "true", "yes")
HMIS_INVOICE_ACTIONS_DRY_RUN: Final[bool] = os.getenv("HMIS_INVOICE_ACTIONS_DRY_RUN", "0").lower() in ("1", "true", "yes")
HMIS_DEFAULT_PHYS_ID: Final[str] = "5cf2c183-c610-4f46-ad75-6416522b5bb4"
HMIS_MEDICAL_REPORT_TITLES: Final[set[str]] = {
    "medicalreport",
    "ermedicalreport",
    "medicalreporthandover",
}
_HMIS_ARABIC_INDIC_TRANS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")

_hmis_cached_token: str = ""
_hmis_cached_uid: str = ""
_hmis_cached_logo_uri: Optional[str] = None
_hmis_last_queue_updated_at: str = ""
_hmis_processed_job_ids: set[str] = set()
_hmis_worker_started: bool = False
_hmis_burst_until: float = 0.0
_hmis_lock = threading.Lock()
_hmis_cache_lock = threading.Lock()
_hmis_episode_cache: OrderedDict[tuple[Any, ...], tuple[float, Any]] = OrderedDict()
_hmis_http_session: Optional[requests.Session] = None
_hmis_callback_session: Optional[requests.Session] = None
_hmis_job_executor: Optional[Any] = None


def _hmis_get_http_session() -> requests.Session:
    global _hmis_http_session
    if _hmis_http_session is None:
        with _hmis_lock:
            if _hmis_http_session is None:
                s = requests.Session()
                s.headers.update({"Accept-Encoding": "gzip, deflate"})
                adapter = requests.adapters.HTTPAdapter(pool_connections=16, pool_maxsize=16)
                s.mount("http://", adapter)
                s.mount("https://", adapter)
                _hmis_http_session = s
    return _hmis_http_session


def _hmis_get_callback_session() -> requests.Session:
    global _hmis_callback_session
    if _hmis_callback_session is None:
        with _hmis_lock:
            if _hmis_callback_session is None:
                s = requests.Session()
                adapter = requests.adapters.HTTPAdapter(pool_connections=8, pool_maxsize=8)
                s.mount("http://", adapter)
                s.mount("https://", adapter)
                _hmis_callback_session = s
    return _hmis_callback_session


def _hmis_cache_get(key: tuple[Any, ...]) -> tuple[bool, Any]:
    now = time.time()
    with _hmis_cache_lock:
        entry = _hmis_episode_cache.get(key)
        if entry is None:
            return False, None
        expires_at, val = entry
        if expires_at < now:
            _hmis_episode_cache.pop(key, None)
            return False, None
        _hmis_episode_cache.move_to_end(key)
        return True, val


def _hmis_cache_set(key: tuple[Any, ...], val: Any, ttl_sec: float = HMIS_EPISODE_CACHE_TTL_SEC) -> None:
    expires_at = time.time() + max(5.0, ttl_sec)
    with _hmis_cache_lock:
        _hmis_episode_cache[key] = (expires_at, val)
        _hmis_episode_cache.move_to_end(key)
        while len(_hmis_episode_cache) > HMIS_EPISODE_CACHE_MAX_ENTRIES:
            _hmis_episode_cache.popitem(last=False)


def _hmis_get_json_cached(
    rel_path: str,
    params: Optional[dict[str, Any]] = None,
    timeout: int = 45,
) -> Any:
    cache_key = (rel_path, tuple(sorted((params or {}).items())))
    hit, cached = _hmis_cache_get(cache_key)
    if hit:
        return cached
    val = _hmis_get_json(rel_path, params=params, timeout=timeout)
    _hmis_cache_set(cache_key, val)
    return val


def _hmis_get_poll_interval(now_ts: Optional[float] = None) -> float:
    now = time.time() if now_ts is None else now_ts
    return HMIS_CRAWLER_BURST_POLL_SEC if now < _hmis_burst_until else HMIS_CRAWLER_IDLE_POLL_SEC


def hmis_normalize_digits(text: Any) -> str:
    return str(text or "").translate(_HMIS_ARABIC_INDIC_TRANS).strip()


def hmis_normalize_mrn_core(mrn: Any) -> str:
    s = hmis_normalize_digits(mrn)
    if not s.isdigit():
        return s.lower()
    return s.lstrip("0") or "0"


def hmis_sanitize_filename(text: str, max_len: int = 60) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", str(text or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ._")
    return (cleaned[:max_len] or "Document").replace(" ", "_")


def hmis_format_dt(dt_str: Any) -> str:
    s = str(dt_str or "").strip()
    return s.replace("T", " ").split(".")[0] if s else ""


def hmis_format_money(val: Any) -> str:
    try:
        return f"{float(val or 0):,.2f}"
    except (TypeError, ValueError):
        return "0.00"


def hmis_extract_iso_date(dt_str: Any) -> str:
    s = str(dt_str or "").strip()
    m = re.search(r"(\d{4}-\d{2}-\d{2})", s)
    if m:
        return m.group(1)
    m2 = re.search(r"(\d{2})[/-](\d{2})[/-](\d{4})", s)
    if m2:
        return f"{m2.group(3)}-{m2.group(2)}-{m2.group(1)}"
    return ""


def hmis_resolve_date_bounds(
    date_mode: str,
    target_date: Optional[str] = None,
    today_date: Optional[datetime.date] = None,
) -> tuple[str, str]:
    """Returns inclusive (from_iso, to_iso) bounds for HMIS queries & client-side filtering."""
    mode = str(date_mode or "all").strip().lower()
    today = today_date or get_cairo_now().date()
    if mode == "today":
        iso = today.strftime("%Y-%m-%d")
        return iso, iso
    if mode == "last_7d":
        start = (today - datetime.timedelta(days=6)).strftime("%Y-%m-%d")
        return start, today.strftime("%Y-%m-%d")
    if mode == "specific" and target_date:
        day = hmis_extract_iso_date(target_date)
        if day:
            return day, day
    return "2018-01-01", "2035-01-01"


def hmis_matches_date_filter(
    item_dt: Any,
    date_mode: str,
    target_date: Optional[str] = None,
    today_date: Optional[datetime.date] = None,
) -> bool:
    mode = str(date_mode or "all").strip().lower()
    if mode == "all":
        return True
    item_day = hmis_extract_iso_date(item_dt)
    if not item_day:
        return False
    d_from, d_to = hmis_resolve_date_bounds(mode, target_date, today_date=today_date)
    return d_from <= item_day <= d_to


def _hmis_get_token_info(force_refresh: bool = False) -> tuple[str, str]:
    global _hmis_cached_token, _hmis_cached_uid
    if _hmis_cached_token and _hmis_cached_uid and not force_refresh:
        return _hmis_cached_token, _hmis_cached_uid
    if not HMIS_USER or not HMIS_PASS:
        raise RuntimeError("Missing ELITE_USER / ELITE_PASS in bridge .env")
    res = _hmis_get_http_session().post(
        f"{HMIS_BASE_URL}/Elite/api/Token",
        data={"grant_type": "password", "username": HMIS_USER, "password": HMIS_PASS},
        timeout=20,
    )
    res.raise_for_status()
    tok_json = res.json() or {}
    tok = str(tok_json.get("access_token") or "").strip()
    uid = str(tok_json.get("UID") or tok_json.get("userID") or "").strip()
    if not tok:
        raise RuntimeError("HMIS /Elite/api/Token returned no access_token")
    _hmis_cached_token = tok
    _hmis_cached_uid = uid
    return tok, uid


def _hmis_get_token(force_refresh: bool = False) -> str:
    tok, _uid = _hmis_get_token_info(force_refresh=force_refresh)
    return tok


def _hmis_extract_error_message(res: requests.Response) -> str:
    """Extracts the deepest HMIS ExceptionMessage/Message (matching PatientInvoice.js getErrorMessage)."""
    raw_text = (res.text or "").strip()
    obj: Any = None
    if raw_text:
        try:
            obj = res.json()
        except Exception:
            obj = None
    if isinstance(obj, dict):
        cur: Any = obj
        message = ""
        seen_ids: set[int] = set()
        while isinstance(cur, dict) and id(cur) not in seen_ids:
            seen_ids.add(id(cur))
            exc_msg = str(cur.get("ExceptionMessage") or "").strip()
            msg = str(cur.get("Message") or "").strip()
            if exc_msg:
                message = exc_msg
            elif msg and msg != "An error has occurred.":
                message = msg
            cur = cur.get("InnerException")
        if message:
            message = re.split(r"[\r\n]+", message)[0]
            message = re.sub(r"\s*The transaction ended in the trigger\.?", "", message, flags=re.I)
            message = re.sub(r"\s*The batch has been aborted\.?", "", message, flags=re.I).strip()
            if message:
                return message
    if raw_text:
        return f"HTTP {res.status_code}: {raw_text[:200]}"
    return f"HTTP {res.status_code} {res.reason or 'Error'}"


def _hmis_safe_parse_json(res: requests.Response) -> Any:
    """Parses JSON body safely, returning None on HTTP 204 / empty 2xx responses."""
    if res.status_code == 204 or not (res.text or "").strip():
        return None
    try:
        return res.json()
    except Exception:
        return (res.text or "").strip()


def _hmis_build_auth_headers(force_refresh: bool = False) -> dict[str, str]:
    tok, uid = _hmis_get_token_info(force_refresh=force_refresh)
    headers = {"Authorization": f"Bearer {tok}"}
    if uid:
        headers["UID"] = uid
    return headers


def _hmis_get_json(rel_path: str, params: Optional[dict[str, Any]] = None, timeout: int = 45) -> Any:
    url = f"{HMIS_BASE_URL}/{rel_path.lstrip('/')}"
    sess = _hmis_get_http_session()
    last_exc: Optional[Exception] = None
    for attempt in range(2):
        try:
            headers = _hmis_build_auth_headers(force_refresh=False)
            res = sess.get(url, params=params, headers=headers, timeout=timeout)
            if res.status_code == 401:
                headers = _hmis_build_auth_headers(force_refresh=True)
                res = sess.get(url, params=params, headers=headers, timeout=timeout)
            if res.status_code in (502, 503, 504) and attempt == 0:
                time.sleep(1.5)
                continue
            if res.status_code >= 400:
                raise RuntimeError(_hmis_extract_error_message(res))
            return _hmis_safe_parse_json(res)
        except (requests.exceptions.Timeout, requests.exceptions.ConnectionError) as exc:
            last_exc = exc
            if attempt == 0:
                log(f"[HMIS HTTP] Transient error on {rel_path}, retrying once: {exc}", level="warning")
                time.sleep(1.5)
                continue
            raise
    if last_exc is not None:
        raise last_exc
    raise RuntimeError(f"HMIS GET failed: {rel_path}")


def _hmis_post_json(rel_path: str, payload: dict[str, Any], timeout: int = 30) -> Any:
    url = f"{HMIS_BASE_URL}/{rel_path.lstrip('/')}"
    sess = _hmis_get_http_session()
    headers = _hmis_build_auth_headers(force_refresh=False)
    res = sess.post(url, json=payload, headers=headers, timeout=timeout)
    if res.status_code == 401:
        headers = _hmis_build_auth_headers(force_refresh=True)
        res = sess.post(url, json=payload, headers=headers, timeout=timeout)
    if res.status_code >= 400:
        raise RuntimeError(_hmis_extract_error_message(res))
    return _hmis_safe_parse_json(res)


def _hmis_fetch_logo_data_uri() -> str:
    global _hmis_cached_logo_uri
    if _hmis_cached_logo_uri is not None:
        return _hmis_cached_logo_uri
    try:
        res = requests.get(
            f"{HMIS_BASE_URL}/MedicalModuleFinal/App_Client/Components/A0_SheetHeader/A0_SheetHeader.html",
            timeout=15,
        )
        res.raise_for_status()
        m = re.search(r"(data:image/png;base64,[A-Za-z0-9+/=]+)", res.text)
        _hmis_cached_logo_uri = m.group(1) if m else ""
    except Exception:
        _hmis_cached_logo_uri = ""
    return _hmis_cached_logo_uri


def hmis_search_patients(query: str) -> list[dict[str, Any]]:
    raw = hmis_normalize_digits(query)
    if not raw:
        return []
    is_numeric = raw.isdigit()
    core = (raw.lstrip("0") or "0") if is_numeric else ""
    candidates: list[str] = []
    if is_numeric:
        for c in (core.zfill(10), raw, core):
            if c and c not in candidates:
                candidates.append(c)
    else:
        candidates.append(raw)

    seen_guids: set[str] = set()
    results: list[dict[str, Any]] = []
    for cand in candidates:
        rows = _hmis_post_json(
            "MedicalModuleFinal/api/PatientList/GetAllPatientsBy",
            {
                "Search": cand.strip(),
                "Type": "All",
                "PhysID": HMIS_DEFAULT_PHYS_ID,
                "pageIndex": 1,
                "From": "2018-01-01",
                "To": "2035-01-01",
                "AdmissionType": "",
                "Status": "",
            },
            timeout=30,
        )
        if isinstance(rows, list):
            for r in rows:
                if not isinstance(r, dict):
                    continue
                pg = str(r.get("PatientGUID") or "").strip()
                if pg and pg not in seen_guids:
                    seen_guids.add(pg)
                    results.append(r)
        if is_numeric and any(
            hmis_normalize_mrn_core(r.get("PatientBarcode") or r.get("PatientID")) == core
            for r in results
        ):
            break

    if is_numeric and results:
        exact = [
            r for r in results
            if hmis_normalize_mrn_core(r.get("PatientBarcode") or r.get("PatientID")) == core
        ]
        if exact:
            return exact
    return results


def _hmis_compact_patient(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "patientGuid": str(row.get("PatientGUID") or "").strip(),
        "name": str(row.get("ArabicFullName") or row.get("EnglishFullName") or "Unknown").strip(),
        "mrn": str(row.get("PatientBarcode") or row.get("PatientID") or "").strip(),
        "age": str(row.get("PatientAgeDBComputed") or "").strip(),
        "gender": str(row.get("GenderGUID") or row.get("FLGenderName") or "").strip(),
    }


def hmis_get_patient_episodes(patient_guid: str) -> list[dict[str, Any]]:
    conds = _hmis_get_json(
        "MedicalModuleFinal/api/PhysicianPortal/GetConditionsFor",
        params={"patientGUID": patient_guid},
        timeout=45,
    )
    if not isinstance(conds, list):
        return []
    conds.sort(key=lambda c: str(c.get("CreatedAtDate") or c.get("CreationDatetime") or ""), reverse=True)
    return conds


def _hmis_compact_episode(ep: dict[str, Any]) -> dict[str, Any]:
    return {
        "visitGuid": str(ep.get("VisitGUID") or ep.get("PatientAdmissionGUID") or "").strip(),
        "conditionGuid": str(ep.get("ConditionGUID") or "").strip(),
        "date": hmis_extract_iso_date(ep.get("CreatedAtDate") or ep.get("CreationDatetime")),
        "type": str(ep.get("AdmissionTypeGUID") or "Visit").strip(),
        "clinic": str(ep.get("FLClinicName") or "").strip(),
        "title": str(ep.get("ConditionTitle") or "").strip(),
    }


def _hmis_split_investigation_label(raw_html: str) -> tuple[str, str]:
    s = raw_html or ""
    labels = re.findall(r"<label[^>]*>(.*?)</label>", s, flags=re.I | re.S)
    if labels:
        name = re.sub(r"<[^>]+>", "", html_lib.unescape(labels[0])).strip()
        note = re.sub(r"<[^>]+>", "", html_lib.unescape(labels[1])).strip() if len(labels) > 1 else ""
        return name or "Radiology Report", note
    plain = re.sub(r"<[^>]+>", " ", html_lib.unescape(s))
    plain = re.sub(r"\s+", " ", plain).strip()
    return plain or "Radiology Report", ""


def _hmis_clean_rad_html(raw: str) -> str:
    rad_html = raw or ""
    if "&lt;" in rad_html or "&gt;" in rad_html:
        rad_html = rad_html.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
    for pat in (
        r"<!--[\s\S]*?-->",
        r"<xml[^>]*>[\s\S]*?</xml>",
        r"<style[^>]*>[\s\S]*?</style>",
        r"<head[^>]*>[\s\S]*?</head>",
        r"@font-face\s*\{[^}]*\}",
        r"@page\s+[^{]*\{[^}]*\}",
        r"@list\s+[^{]*\{[^}]*\}",
        r"/\*\s*(?:Font|Style|List)\s+Definitions\s*\*/",
        r"(?:p|li|div|span|\.Mso)[a-zA-Z0-9\._\-]*\s*\{[^}]*\}",
        r"<\?xml[^>]*\?>",
        r"<!DOCTYPE[^>]*>",
        r"<meta[^>]*\/?>",
        r"<link[^>]*\/?>",
    ):
        rad_html = re.sub(pat, "", rad_html, flags=re.I)
    return rad_html.strip()


_HMIS_BASE_CSS: Final[str] = """
  @page { size: A4; margin: 12mm 12mm 15mm 12mm; @bottom-center { content: counter(page) " / " counter(pages); font-family: "Segoe UI", Tahoma, Arial, sans-serif; font-size: 9.5px; color: #4b5563; } }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  body { font-family: "Segoe UI", Tahoma, Geneva, Verdana, -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, "Geeza Pro", sans-serif; color: #111827; font-size: 11.5px; line-height: 1.45; margin: 0; padding: 0; }
  .doc-page-break { page-break-before: always; break-before: page; }
  .cover-box { border: 2px solid #1e3a8a; border-radius: 6px; padding: 14px 16px; margin-bottom: 14px; background: #f8fafc; }
  .cover-title { font-size: 17px; font-weight: 700; color: #1e3a8a; margin: 0 0 6px 0; }
  .toc-list { margin: 8px 0 0 18px; padding: 0; font-size: 11px; }
  .toc-list li { margin: 3px 0; }
  /* Repeating HMIS print wrapper table */
  table.hmis-print-table { width: 100%; border-collapse: collapse; border: none; margin: 0; }
  table.hmis-print-table > thead { display: table-header-group; }
  table.hmis-print-table > thead > tr > th { border: none; padding: 0 0 8px 0; font-weight: normal; text-align: left; }
  table.hmis-print-table > tbody > tr > td { border: none; padding: 0; vertical-align: top; }
  /* Official Elite Hospital boxed header */
  .header-box { border: 2px solid #111827; border-radius: 3px; padding: 8px 10px; margin-bottom: 8px; background: #fff; }
  .header-top { display: flex; align-items: center; border-bottom: 1.5px solid #111827; padding-bottom: 6px; margin-bottom: 7px; gap: 12px; }
  .logo-col { padding-right: 12px; border-right: 3px double #111827; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
  .brand-col { flex: 1; }
  .brand-col h1 { margin: 0; font-size: 19px; color: #000; font-weight: 700; }
  .brand-col .subtitle { font-size: 11.5px; color: #1f2937; margin-top: 1px; }
  .brand-col .dept { font-size: 13.5px; font-weight: 700; color: #1e3a8a; margin-top: 4px; }
  .grid { display: flex; flex-wrap: wrap; gap: 6px 8px; margin-bottom: 5px; }
  .field { flex: 1 1 20%; min-width: 95px; }
  .field-wide { flex: 2 1 42%; }
  .lbl { display: block; font-size: 9.5px; font-weight: 700; color: #000; margin-bottom: 1px; }
  .val { border: 1px solid #9ca3af; background: #f9fafb; border-radius: 2px; padding: 3px 6px; font-size: 11px; font-weight: 600; color: #000; min-height: 18px; unicode-bidi: plaintext; text-align: start; }
  /* Medical Report & Discharge Summary sections */
  .hmis-section { margin-bottom: 9px; border: 1px solid #374151; border-radius: 2px; overflow: hidden; page-break-inside: avoid; }
  .hmis-section-head { background: #e5e7eb; border-bottom: 1px solid #374151; padding: 4px 8px; font-size: 11px; font-weight: 700; color: #000; display: flex; justify-content: space-between; align-items: center; }
  .hmis-section-body { padding: 6px 9px; font-size: 11.5px; white-space: pre-wrap; word-break: break-word; unicode-bidi: plaintext; text-align: start; min-height: 20px; }
  .hmis-hr { border: none; border-top: 3px solid #111827; margin: 10px 0 8px 0; }
  .hmis-sig-grid { display: flex; justify-content: space-between; gap: 20px; margin-top: 22px; padding-top: 10px; page-break-inside: avoid; }
  .hmis-sig-box { flex: 1; text-align: center; font-size: 11px; font-weight: 700; color: #000; }
  .hmis-sig-line { border-bottom: 1px dashed #374151; height: 28px; margin: 0 12px 5px 12px; }
  /* Banners & notes */
  .banner { background: #eff6ff; border: 1px solid #bfdbfe; border-left: 4px solid #1d4ed8; border-radius: 3px; padding: 7px 10px; margin-bottom: 10px; }
  .banner-title { font-size: 14px; font-weight: 700; color: #1e3a8a; margin: 0 0 3px 0; }
  .banner-meta { font-size: 10.5px; color: #374151; display: flex; flex-wrap: wrap; gap: 10px 16px; }
  .clinical-note { margin-top: 5px; font-size: 10.5px; color: #374151; font-style: italic; }
  .report-body { padding: 6px 4px; font-size: 12px; line-height: 1.55; }
  /* Data tables (Invoices, Labs, Medical Report sub-tables) */
  table.data-table { width: 100%; border-collapse: collapse; margin-bottom: 10px; font-size: 10px; }
  table.data-table th { background: #1e3a8a; color: #ffffff; text-align: left; padding: 4px 5px; font-weight: 700; border: 1px solid #1e3a8a; }
  table.data-table th.num, table.data-table td.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  table.data-table td { border: 1px solid #d1d5db; padding: 3px 5px; vertical-align: top; unicode-bidi: plaintext; }
  table.data-table tr.group-row td, table.data-table tr.group-header-row td { background: #dbeafe; color: #1e3a8a; font-weight: 700; font-size: 10.5px; border-top: 1.5px solid #1e3a8a; border-bottom: 1px solid #93c5fd; padding: 4px 6px; }
  table.data-table tr.inv-subhead td { background: #f3f4f6; color: #111827; font-weight: 700; font-size: 10px; }
  table.data-table tr.subtotal-row td { background: #f8fafc; font-weight: 700; color: #0f172a; border-top: 1px solid #64748b; border-bottom: 1.5px solid #64748b; }
  table.data-table tr.fees-row td { background: #fefce8; font-weight: 700; color: #713f12; }
  table.data-table tr.grand-total-row td { background: #1e3a8a; color: #ffffff; font-weight: 700; font-size: 10.5px; }
  table.data-table tr.abnormal td.val-cell { color: #b91c1c; font-weight: 700; background: #fef2f2; }
  /* Exact HMIS per-category invoice blocks (Medications, Operations, Operations Consumables, etc.) */
  .inv-cat-block { margin-bottom: 11px; page-break-inside: auto; }
  .inv-cat-header { display: flex; justify-content: space-between; align-items: center; background: #dbeafe; border: 1px solid #1e3a8a; border-bottom: none; padding: 4px 8px; page-break-after: avoid; break-after: avoid; }
  .inv-cat-en { font-size: 11.5px; font-weight: 700; color: #1e3a8a; text-align: left; }
  .inv-cat-ar { font-size: 11.5px; font-weight: 700; color: #1e3a8a; text-align: right; direction: rtl; }
  /* LabResultPrint.html exact replica styling */
  .lab-meta-box { border: 1.5px solid #111827; margin-bottom: 6px; background: #fff; }
  table.lab-meta-table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
  table.lab-meta-table td { border: 1px solid #9ca3af; padding: 3px 6px; vertical-align: middle; }
  table.lab-meta-table .m-lbl { font-weight: 700; background: #f3f4f6; color: #111827; width: 16%; white-space: nowrap; }
  table.lab-meta-table .m-val { font-weight: 600; color: #000; width: 34%; unicode-bidi: plaintext; }
  table.lab-result-table { width: 100%; border-collapse: collapse; font-size: 10.5px; margin-bottom: 10px; }
  table.lab-result-table th { background: #e5e7eb; color: #000; font-weight: 700; border: 1px solid #374151; padding: 4px 6px; text-align: left; }
  table.lab-result-table td { border: 1px solid #9ca3af; padding: 3px 6px; vertical-align: top; }
  table.lab-result-table tr.group-header-row td { background: #dbeafe !important; color: #1e3a8a; font-weight: 700; font-size: 11px; border: 1px solid #1e3a8a; padding: 4px 6px; }
  table.lab-result-table tr.inv-header-row td { background: #f3f4f6; font-weight: 700; color: #111827; border: 1px solid #6b7280; }
  table.lab-result-table tr.abnormal td.val-cell { color: #b91c1c; font-weight: 700; background: #fef2f2; }
  .micro-compact-table td, .micro-compact-table th { font-size: 9px !important; padding: 2px 3px !important; }
  .badge-high { display: inline-block; background: #fee2e2; color: #991b1b; border: 1px solid #fca5a5; border-radius: 3px; padding: 1px 4px; font-size: 9.5px; font-weight: 700; }
  .badge-ok { display: inline-block; background: #dcfce7; color: #166534; border-radius: 3px; padding: 1px 4px; font-size: 9.5px; }
  /* Invoice Summary Box */
  .summary-box { border: 1.5px solid #1e3a8a; border-radius: 3px; background: #f8fafc; padding: 8px 12px; margin-top: 10px; page-break-inside: avoid; }
  .summary-title { font-size: 12px; font-weight: 700; color: #1e3a8a; margin-bottom: 6px; border-bottom: 1px solid #cbd5e1; padding-bottom: 3px; }
  .summary-grid { display: flex; flex-wrap: wrap; gap: 6px 18px; }
  .summary-item { flex: 1 1 28%; display: flex; justify-content: space-between; border-bottom: 1px dashed #d1d5db; padding: 2px 0; font-size: 10.5px; }
  .summary-item.total { font-weight: 700; color: #0f172a; font-size: 11.5px; }
  .footer { margin-top: 12px; padding-top: 6px; border-top: 1px solid #9ca3af; font-size: 9.5px; color: #4b5563; display: flex; justify-content: space-between; }
  .sub-table { width: 100%; border-collapse: collapse; font-size: 10px; margin: 2px 0; }
  .sub-table th { background: #f3f4f6; color: #000; border: 1px solid #6b7280; padding: 3px 5px; text-align: left; font-weight: 700; }
  .sub-table td { border: 1px solid #9ca3af; padding: 3px 5px; vertical-align: top; unicode-bidi: plaintext; }
"""

_HMIS_FIELD_LABELS: Final[dict[str, str]] = {
    "DiagnosisNotes": "Diagnosis & Notes (التشخيص وملاحظات)",
    "Diagnosis": "Diagnosis (التشخيص)",
    "ReasonForAdmission": "Reason for Admission (سبب دخول المستشفى)",
    "Symptoms": "Symptoms (الأعراض)",
    "Comorbidities": "Comorbidities / Medical History (التاريخ المرضي والأمراض المصاحبة)",
    "HospitalCourse": "Hospital Course & Discharge Conditions (تطور الحالة)",
    "ProgressNotes": "Progress Notes (ملاحظات المتابعة)",
    "TreatmentGiven": "Treatment & Medications (العلاج والأدوية)",
    "DischargeCondition": "Condition at Discharge (الحالة عند الخروج)",
    "FollowupInstructions": "Follow up Instructions (تعليمات المتابعة)",
    "Recommendations": "Recommendations (التوصيات)",
}

_HMIS_SUBTABLE_SPECS: Final[dict[str, tuple[str, list[tuple[str, list[str]]]]]] = {
    "ProgressNotes": (
        "Hospital Course / Progress Notes (تطور الحالة)",
        [
            ("Date (التاريخ)", ["Date", "CreationDate", "CreationDatetime"]),
            ("Note / Event (التطور)", ["Result", "Notes", "Description", "Name"]),
            ("By", ["By", "Physician", "EnglishFullName"]),
        ],
    ),
    "SignificantLabResults": (
        "Significant Lab Investigations (الفحوصات المعملية الهامة)",
        [
            ("Test (الفحص)", ["Lab", "TestName", "Name", "InvestigationName", "Test", "ComponentName"]),
            ("Result (النتيجه)", ["Result", "Value", "ResultString"]),
            ("Date (التاريخ)", ["Date", "CreationDate", "CreationDatetime", "OrderDate"]),
        ],
    ),
    "SignificantRadResults": (
        "Significant Rad Investigations (فحوصات الأشعة والتصوير الطبي الهامة)",
        [
            ("Investigation (الفحص)", ["Investigation", "Rad", "Name", "MIInvestigationName", "TestName"]),
            ("Result (النتيجه)", ["Result", "Report", "ReportHTML", "Findings"]),
            ("Date (التاريخ)", ["Date", "CreationDate", "CreationDatetime"]),
        ],
    ),
    "SignificantProcedures": (
        "Surgical Interventions (التدخلات الجراحية)",
        [
            ("Procedure", ["Procedure", "Name", "OperationName", "Title"]),
            ("Findings", ["Findings", "Result", "Notes", "Description"]),
            ("Date", ["Date", "CreationDate", "OperationDate"]),
        ],
    ),
    "SignificantConsultations": (
        "Consultations (الاستشارات الطبية أثناء الاقامة في المستشفى)",
        [
            ("Specialty", ["Specialty", "Speciality", "Department", "ClinicName"]),
            ("Physician", ["By", "Physician", "Doctor", "PhysicianName", "EnglishFullName"]),
            ("Findings / Notes", ["Findings", "Notes", "ConsultationNotes", "Result"]),
            ("Date", ["Date", "CreationDate", "CreationDatetime"]),
        ],
    ),
}


def _hmis_build_header_html(logo_uri: str, dept_title: str, pinfo: dict[str, Any]) -> str:
    episode_id = html_lib.escape(str(pinfo.get("PatientAdmissionCode") or ""))
    patient_id = html_lib.escape(str(pinfo.get("PatientBarcode") or pinfo.get("PatientID") or pinfo.get("mrn") or ""))
    patient_name = html_lib.escape(str(pinfo.get("ArabicFullName") or pinfo.get("EnglishFullName") or pinfo.get("name") or ""))
    age = html_lib.escape(str(pinfo.get("PatientAgeDBComputed") or pinfo.get("age") or ""))
    gender = html_lib.escape(str(pinfo.get("GenderGUID") or pinfo.get("FLGenderName") or pinfo.get("gender") or ""))
    fin_status = str(pinfo.get("FinancialStatusGUID") or "")
    inv_type = "Cash (نقدي)" if fin_status == "Cash" else ("Credit (تعاقد)" if fin_status else "")
    contractor = html_lib.escape(str(pinfo.get("ContractorName") or ""))
    logo_html = f'<img src="{logo_uri}" style="width:92px;height:102px;object-fit:contain;" />' if logo_uri else ""
    contractor_block = (
        f'<div class="field field-wide"><span class="lbl">Contractor Name</span><div class="val">{contractor}</div></div>'
        if contractor else ""
    )
    return (
        f'<div class="header-box"><div class="header-top"><div class="logo-col">{logo_html}</div>'
        f'<div class="brand-col"><h1>Elite Hospital</h1><div class="subtitle">Integrated Centers of Excellence</div>'
        f'<div class="dept">{html_lib.escape(dept_title)}</div></div></div>'
        f'<div class="grid"><div class="field"><span class="lbl">Episode ID</span><div class="val">{episode_id}</div></div>'
        f'<div class="field"><span class="lbl">Patient ID (MRN)</span><div class="val">{patient_id}</div></div>'
        f'<div class="field field-wide"><span class="lbl">Patient</span><div class="val" dir="auto">{patient_name}</div></div></div>'
        f'<div class="grid"><div class="field"><span class="lbl">Age</span><div class="val">{age}</div></div>'
        f'<div class="field"><span class="lbl">Gender</span><div class="val">{gender}</div></div>'
        f'<div class="field"><span class="lbl">Invoice Type (نوع الفاتورة)</span><div class="val">{inv_type}</div></div>'
        f'{contractor_block}</div></div>'
    )


def hmis_combine_category_html(title: str, category_label: str, patient_name: str, mrn: str, sections: list[tuple[str, str]]) -> str:
    """Combines multiple chronological A4 HTML document sections into a single printable HTML file."""
    body_parts: list[str] = []
    if len(sections) > 1:
        toc_items = "".join(f"<li>{html_lib.escape(lbl)}</li>" for lbl, _ in sections)
        body_parts.append(
            f'<div class="cover-box">'
            f'<div class="cover-title">{html_lib.escape(category_label)} — Combined Report ({len(sections)} items)</div>'
            f'<div><strong>Patient:</strong> <span dir="auto">{html_lib.escape(patient_name)}</span> &nbsp;|&nbsp; <strong>MRN:</strong> {html_lib.escape(mrn)}</div>'
            f'<ol class="toc-list">{toc_items}</ol>'
            f'</div>'
        )
    for idx, (_lbl, sec_html) in enumerate(sections):
        cls = "doc-page-break" if (idx > 0 or len(sections) > 1) else ""
        body_parts.append(f'<div class="{cls}">{sec_html}</div>')
    return (
        f'<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />'
        f'<title>{html_lib.escape(title)}</title><style>{_HMIS_BASE_CSS}</style></head>'
        f'<body>{"".join(body_parts)}</body></html>'
    )


def _hmis_format_sheet_value(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, str):
        return val.strip()
    if isinstance(val, list):
        parts = []
        for item in val:
            if isinstance(item, str) and item.strip():
                parts.append(f"• {item.strip()}")
            elif isinstance(item, dict):
                vals = [f"{k}: {v}" for k, v in item.items() if v not in (None, "", [], {}) and not k.endswith("GUID")]
                if vals:
                    parts.append("• " + " | ".join(vals))
        return "\n".join(parts)
    if isinstance(val, dict):
        return "\n".join(f"{k}: {v}" for k, v in val.items() if v not in (None, "", [], {}))
    return str(val).strip()


def _hmis_build_rad_section(logo_uri: str, pinfo: dict[str, Any], order: dict[str, Any], inv_name: str, note: str, cleaned_body: str) -> str:
    order_dt = html_lib.escape(hmis_format_dt(order.get("CreationDatetime")))
    physician = html_lib.escape(str(order.get("PhysicianName") or ""))
    seq_id = html_lib.escape(str(order.get("SeqID") or ""))
    status = html_lib.escape(str(order.get("StatusGUID") or ""))
    note_block = f'<div class="clinical-note"><strong>Clinical Indication:</strong> {html_lib.escape(note)}</div>' if note else ""
    return (
        f'{_hmis_build_header_html(logo_uri, "Radiology Center", pinfo)}'
        f'<div class="banner"><div class="banner-title">{html_lib.escape(inv_name)}</div>'
        f'<div class="banner-meta"><span><strong>Date:</strong> {order_dt}</span>'
        f'<span><strong>Accession:</strong> {seq_id}</span><span><strong>Physician:</strong> {physician}</span>'
        f'<span><strong>Status:</strong> {status}</span></div>{note_block}</div>'
        f'<div class="report-body">{cleaned_body}</div>'
        f'<div class="footer"><span>Elite Hospital — Cybernetics HMIS Radiology Report</span><span>Accession #{seq_id}</span></div>'
    )


def _hmis_gender_bilingual(gender_raw: Any) -> str:
    g = str(gender_raw or "").strip()
    gl = g.lower()
    if gl == "male":
        return "Male (ذكر)"
    if gl == "female":
        return "Female (أنثى)"
    return g


def _hmis_build_lab_section(
    logo_uri: str,
    pinfo: dict[str, Any],
    lab_order_guid: str,
    master_info: dict[str, Any],
    details: list[dict[str, Any]],
) -> str:
    """Mimics Cybernetics HMIS LabResultPrint.html with a page break per Print Group / Department."""
    patient_name = html_lib.escape(str(pinfo.get("ArabicFullName") or pinfo.get("EnglishFullName") or pinfo.get("name") or ""))
    mrn = html_lib.escape(str(pinfo.get("PatientID") or pinfo.get("PatientBarcode") or pinfo.get("mrn") or ""))
    gender = str(pinfo.get("GenderGUID") or pinfo.get("FLGenderName") or pinfo.get("gender") or "").strip()
    age = str(pinfo.get("PatientAgeDBComputed") or pinfo.get("age") or "").strip()
    gender_age = html_lib.escape(" / ".join(x for x in (gender, age) if x))
    order_dt = html_lib.escape(hmis_format_dt(master_info.get("ReceivedDate") or master_info.get("CreationDatetime") or (details[0].get("CreationDate") if details else "")))
    collected_dt = html_lib.escape(hmis_format_dt(master_info.get("CollectedDate")))
    confirmed_dt = html_lib.escape(hmis_format_dt(master_info.get("ConfirmedDate")))
    physician = html_lib.escape(str(master_info.get("EmployeeName") or master_info.get("PhysicianName") or ""))
    referred = html_lib.escape(str(master_info.get("EpisodeType") or pinfo.get("AdmissionTypeGUID") or ""))
    logo_html = f'<img class="logoElitexx" src="{logo_uri}" style="width:74px;height:82px;object-fit:contain;" />' if logo_uri else ""

    # Group by PrintGroupName (department) to match HMIS LabResultPrint.html page-break behavior
    dept_groups: OrderedDict[str, OrderedDict[str, list[dict[str, Any]]]] = OrderedDict()
    for row in details:
        dept = str(
            row.get("PrintGroupName")
            or row.get("DepartmentName")
            or row.get("GroupName")
            or row.get("InvestigationName")
            or "Laboratory"
        ).strip()
        inv = str(row.get("InvestigationName") or dept).strip()
        dept_groups.setdefault(dept, OrderedDict()).setdefault(inv, []).append(row)

    pages_html: list[str] = []
    for dept_idx, (dept_name, inv_map) in enumerate(dept_groups.items()):
        is_micro = "micro" in dept_name.lower() or "culture" in dept_name.lower() or any(
            any(str(r.get(ck) or "").strip() for ck in ("C2", "C3", "C4", "C5"))
            for rows in inv_map.values() for r in rows
        )
        has_pct = any(str(r.get("Percentage") or "").strip() for rows in inv_map.values() for r in rows)

        header_html = (
            f'<div class="header-box" style="margin-bottom:6px;">'
            f'<div class="header-top" style="margin-bottom:5px;padding-bottom:4px;">'
            f'<div class="logo-col">{logo_html}</div>'
            f'<div class="brand-col"><h1>Elite Hospital</h1><div class="subtitle">Integrated Centers of Excellence — Laboratory Center</div>'
            f'<div class="dept">{html_lib.escape(dept_name)}</div></div></div>'
            f'<table class="lab-meta-table">'
            f'<tr><td class="m-lbl">Patient Name</td><td class="m-val" dir="auto">{patient_name}</td>'
            f'<td class="m-lbl">Gender / Age</td><td class="m-val">{gender_age}</td></tr>'
            f'<tr><td class="m-lbl">Order Date</td><td class="m-val">{order_dt}</td>'
            f'<td class="m-lbl">Referred From / Code</td><td class="m-val">{referred}{f" / {mrn}" if mrn else f"{mrn}"}</td></tr>'
            f'<tr><td class="m-lbl">Collect Date</td><td class="m-val">{collected_dt or "—"}</td>'
            f'<td class="m-lbl">Verification Date</td><td class="m-val">{confirmed_dt or "—"}</td></tr>'
            f'{f"<tr><td class=\"m-lbl\">Physician</td><td class=\"m-val\" colspan=\"3\">{physician}</td></tr>" if physician else ""}'
            f'</table></div>'
        )

        rows_html: list[str] = []
        col_count = 6 if is_micro else (6 if has_pct else 5)
        for inv_name, items in inv_map.items():
            rows_html.append(f'<tr class="group-header-row"><td colspan="{col_count}">{html_lib.escape(inv_name)}</td></tr>')
            for it in items:
                comp = html_lib.escape(str(it.get("ComponentName") or it.get("col1") or inv_name).strip())
                val = html_lib.escape(str(it.get("ResultString") if it.get("ResultString") not in (None, "") else (it.get("Value") if it.get("Value") is not None else "")).strip())
                unit = html_lib.escape(re.sub(r"\s+", " ", str(it.get("Unit") or "")).strip())
                pct = html_lib.escape(str(it.get("Percentage") or "").strip())
                norm = str(it.get("NormalRange") or "").strip()
                if not norm:
                    rf, rt = it.get("RangeFrom"), it.get("RangeTo")
                    if rf not in (None, "", 0, 0.0) or rt not in (None, "", 0, 0.0):
                        norm = f"{rf} - {rt}"
                panic = str(it.get("PanicType") or "").strip()
                is_abn = bool(it.get("IsUpNormal")) or panic.lower() in ("highrisk", "critical", "panic", "high", "low")
                tr_cls = ' class="abnormal"' if is_abn else ""
                if panic and panic.lower() != "acceptable":
                    flag_html = f'<span class="badge-high">{html_lib.escape(panic)}</span>'
                elif it.get("IsUpNormal"):
                    flag_html = '<span class="badge-high">Abnormal</span>'
                elif panic.lower() == "acceptable":
                    flag_html = '<span class="badge-ok">Normal</span>'
                else:
                    flag_html = ""
                if is_micro:
                    c2 = html_lib.escape(str(it.get("C2") or "").strip())
                    c3 = html_lib.escape(str(it.get("C3") or "").strip())
                    c4 = html_lib.escape(str(it.get("C4") or "").strip())
                    c5 = html_lib.escape(str(it.get("C5") or "").strip())
                    rows_html.append(
                        f"<tr{tr_cls}><td>{comp}</td><td>{c2}</td><td class=\"val-cell\">{val}</td>"
                        f"<td>{c3}</td><td>{c4}</td><td>{c5}</td></tr>"
                    )
                elif has_pct:
                    rows_html.append(
                        f"<tr{tr_cls}><td>{comp}</td><td class=\"val-cell\">{val}</td><td>{unit}</td>"
                        f"<td>{pct}</td><td>{html_lib.escape(norm)}</td><td>{flag_html}</td></tr>"
                    )
                else:
                    rows_html.append(
                        f"<tr{tr_cls}><td>{comp}</td><td class=\"val-cell\">{val}</td><td>{unit}</td>"
                        f"<td>{html_lib.escape(norm)}</td><td>{flag_html}</td></tr>"
                    )

        table_cls = "lab-result-table micro-compact-table" if is_micro else "lab-result-table"
        if is_micro:
            thead_cols = (
                '<th style="width:28%">Organism / Item</th><th style="width:14%">Col 2</th>'
                '<th style="width:18%">Result</th><th style="width:13%">Col 3</th>'
                '<th style="width:13%">Col 4</th><th style="width:14%">Col 5</th>'
            )
        elif has_pct:
            thead_cols = (
                '<th style="width:32%">Test / Component</th><th style="width:14%">Result</th>'
                '<th style="width:12%">Unit</th><th style="width:10%">%</th>'
                '<th style="width:20%">Reference Range</th><th style="width:12%">Flag</th>'
            )
        else:
            thead_cols = (
                '<th style="width:34%">Test / Component</th><th style="width:16%">Result</th>'
                '<th style="width:14%">Unit</th><th style="width:24%">Reference Range</th>'
                '<th style="width:12%">Flag</th>'
            )

        sig_html = (
            '<div class="hmis-sig-grid">'
            '<div class="hmis-sig-box"><div class="hmis-sig-line"></div>Verified By / Pathologist</div>'
            '<div class="hmis-sig-box"><div class="hmis-sig-line"></div>Laboratory Director</div>'
            '</div>'
        )
        page_cls = "doc-page-break" if dept_idx > 0 else ""
        pages_html.append(
            f'<div class="{page_cls}">'
            f'<table class="hmis-print-table"><thead><tr><th>{header_html}</th></tr></thead>'
            f'<tbody><tr><td>'
            f'<table class="{table_cls}"><thead><tr>{thead_cols}</tr></thead>'
            f'<tbody>{"".join(rows_html)}</tbody></table>'
            f'{sig_html}'
            f'<div class="footer"><span>Elite Hospital — Cybernetics HMIS Laboratory Report ({html_lib.escape(dept_name)})</span>'
            f'<span>Order {html_lib.escape(lab_order_guid[:8])}</span></div>'
            f'</td></tr></tbody></table></div>'
        )
    return "".join(pages_html)


def hmis_group_lab_orders_by_day(
    orders: list[dict[str, Any]],
) -> OrderedDict[str, list[dict[str, Any]]]:
    """Groups resulted lab orders by calendar day (`YYYY-MM-DD`), sorted chronologically."""
    sorted_orders = sorted(
        orders,
        key=lambda o: (str(o.get("day_iso") or "9999-99-99"), str(o.get("sort_dt") or "")),
    )
    grouped: OrderedDict[str, list[dict[str, Any]]] = OrderedDict()
    for o in sorted_orders:
        day = str(o.get("day_iso") or "undated").strip() or "undated"
        grouped.setdefault(day, []).append(o)
    return grouped


def _hmis_build_daily_lab_section(
    logo_uri: str,
    pinfo: dict[str, Any],
    day_iso: str,
    day_orders: list[dict[str, Any]],
) -> str:
    """
    Renders ALL lab orders for a single calendar day under ONE single patient
    addresograph & day separator — continuous compact chronological layout
    with NO repeated headers and NO forced page breaks between orders.
    """
    patient_name = html_lib.escape(str(pinfo.get("ArabicFullName") or pinfo.get("EnglishFullName") or pinfo.get("name") or ""))
    mrn = html_lib.escape(str(pinfo.get("PatientID") or pinfo.get("PatientBarcode") or pinfo.get("mrn") or ""))
    gender = str(pinfo.get("GenderGUID") or pinfo.get("FLGenderName") or pinfo.get("gender") or "").strip()
    age = str(pinfo.get("PatientAgeDBComputed") or pinfo.get("age") or "").strip()
    gender_age = html_lib.escape(" / ".join(x for x in (gender, age) if x))
    referred = html_lib.escape(str((day_orders[0].get("master_info") or {}).get("EpisodeType") or pinfo.get("AdmissionTypeGUID") or "")) if day_orders else ""
    logo_html = f'<img class="logoElitexx" src="{logo_uri}" style="width:74px;height:82px;object-fit:contain;" />' if logo_uri else ""

    total_results = sum(len(o.get("details") or []) for o in day_orders)
    order_count = len(day_orders)
    order_word = "Order" if order_count == 1 else "Orders"

    all_depts: list[str] = []
    for o in day_orders:
        for row in o.get("details") or []:
            d = str(row.get("PrintGroupName") or row.get("DepartmentName") or row.get("GroupName") or "Laboratory").strip()
            if d and d not in all_depts:
                all_depts.append(d)
    dept_summary = html_lib.escape(" · ".join(all_depts[:4]) + (f" (+{len(all_depts) - 4})" if len(all_depts) > 4 else ""))

    header_html = (
        f'<div class="header-box" style="margin-bottom:8px;">'
        f'<div class="header-top" style="margin-bottom:5px;padding-bottom:4px;">'
        f'<div class="logo-col">{logo_html}</div>'
        f'<div class="brand-col"><h1>Elite Hospital</h1>'
        f'<div class="subtitle">Integrated Centers of Excellence — Laboratory Center</div>'
        f'<div class="dept">Day Separator: {html_lib.escape(day_iso)} &nbsp;·&nbsp; {order_count} {order_word} &nbsp;·&nbsp; {total_results} Result(s)</div></div></div>'
        f'<table class="lab-meta-table">'
        f'<tr><td class="m-lbl">Patient Name</td><td class="m-val" dir="auto">{patient_name}</td>'
        f'<td class="m-lbl">Gender / Age</td><td class="m-val">{gender_age}</td></tr>'
        f'<tr><td class="m-lbl">Day / Date</td><td class="m-val"><strong>{html_lib.escape(day_iso)}</strong> ({order_count} {order_word})</td>'
        f'<td class="m-lbl">Referred From / Code</td><td class="m-val">{referred}{f" / {mrn}" if mrn else f"{mrn}"}</td></tr>'
        f'{f"<tr><td class=\"m-lbl\">Departments</td><td class=\"m-val\" colspan=\"3\">{dept_summary}</td></tr>" if dept_summary else ""}'
        f'</table></div>'
    )

    order_blocks: list[str] = []
    for o in day_orders:
        lg = str(o.get("lab_order_guid") or "")
        master_info = o.get("master_info") or {}
        details = o.get("details") or []

        raw_dt = str(master_info.get("ReceivedDate") or master_info.get("CreationDatetime") or (details[0].get("CreationDate") if details else "") or "")
        order_dt = html_lib.escape(hmis_format_dt(raw_dt))
        collected_dt = html_lib.escape(hmis_format_dt(master_info.get("CollectedDate")))
        confirmed_dt = html_lib.escape(hmis_format_dt(master_info.get("ConfirmedDate")))
        physician = html_lib.escape(str(master_info.get("EmployeeName") or master_info.get("PhysicianName") or ""))

        dept_groups: OrderedDict[str, OrderedDict[str, list[dict[str, Any]]]] = OrderedDict()
        for row in details:
            dept = str(
                row.get("PrintGroupName")
                or row.get("DepartmentName")
                or row.get("GroupName")
                or row.get("InvestigationName")
                or "Laboratory"
            ).strip()
            inv = str(row.get("InvestigationName") or dept).strip()
            dept_groups.setdefault(dept, OrderedDict()).setdefault(inv, []).append(row)

        order_meta_parts = [f"<strong>Order {html_lib.escape(lg[:8])}</strong>"]
        if order_dt:
            order_meta_parts.append(order_dt)
        if collected_dt:
            order_meta_parts.append(f"Collected: {collected_dt}")
        if confirmed_dt:
            order_meta_parts.append(f"Verified: {confirmed_dt}")
        if physician:
            order_meta_parts.append(f"Dr: {physician}")
        order_meta_parts.append(html_lib.escape(" · ".join(dept_groups.keys())))

        order_blocks.append(
            f'<div style="background:#f1f5f9;border-left:4px solid #0f766e;padding:4px 8px;margin:8px 0 3px 0;font-size:10px;color:#0f172a;">'
            f'{" &nbsp;|&nbsp; ".join(order_meta_parts)}</div>'
        )

        for dept_name, inv_map in dept_groups.items():
            is_micro = "micro" in dept_name.lower() or "culture" in dept_name.lower() or any(
                any(str(r.get(ck) or "").strip() for ck in ("C2", "C3", "C4", "C5"))
                for rows in inv_map.values() for r in rows
            )
            has_pct = any(str(r.get("Percentage") or "").strip() for rows in inv_map.values() for r in rows)

            rows_html: list[str] = []
            col_count = 6 if is_micro else (6 if has_pct else 5)
            for inv_name, items in inv_map.items():
                rows_html.append(f'<tr class="group-header-row"><td colspan="{col_count}">{html_lib.escape(inv_name)}</td></tr>')
                for it in items:
                    comp = html_lib.escape(str(it.get("ComponentName") or it.get("col1") or inv_name).strip())
                    val = html_lib.escape(str(it.get("ResultString") if it.get("ResultString") not in (None, "") else (it.get("Value") if it.get("Value") is not None else "")).strip())
                    unit = html_lib.escape(re.sub(r"\s+", " ", str(it.get("Unit") or "")).strip())
                    pct = html_lib.escape(str(it.get("Percentage") or "").strip())
                    norm = str(it.get("NormalRange") or "").strip()
                    if not norm:
                        rf, rt = it.get("RangeFrom"), it.get("RangeTo")
                        if rf not in (None, "", 0, 0.0) or rt not in (None, "", 0, 0.0):
                            norm = f"{rf} - {rt}"
                    panic = str(it.get("PanicType") or "").strip()
                    is_abn = bool(it.get("IsUpNormal")) or panic.lower() in ("highrisk", "critical", "panic", "high", "low")
                    tr_cls = ' class="abnormal"' if is_abn else ""
                    if panic and panic.lower() != "acceptable":
                        flag_html = f'<span class="badge-high">{html_lib.escape(panic)}</span>'
                    elif it.get("IsUpNormal"):
                        flag_html = '<span class="badge-high">Abnormal</span>'
                    elif panic.lower() == "acceptable":
                        flag_html = '<span class="badge-ok">Normal</span>'
                    else:
                        flag_html = ""
                    if is_micro:
                        c2 = html_lib.escape(str(it.get("C2") or "").strip())
                        c3 = html_lib.escape(str(it.get("C3") or "").strip())
                        c4 = html_lib.escape(str(it.get("C4") or "").strip())
                        c5 = html_lib.escape(str(it.get("C5") or "").strip())
                        rows_html.append(
                            f"<tr{tr_cls}><td>{comp}</td><td>{c2}</td><td class=\"val-cell\">{val}</td>"
                            f"<td>{c3}</td><td>{c4}</td><td>{c5}</td></tr>"
                        )
                    elif has_pct:
                        rows_html.append(
                            f"<tr{tr_cls}><td>{comp}</td><td class=\"val-cell\">{val}</td><td>{unit}</td>"
                            f"<td>{pct}</td><td>{html_lib.escape(norm)}</td><td>{flag_html}</td></tr>"
                        )
                    else:
                        rows_html.append(
                            f"<tr{tr_cls}><td>{comp}</td><td class=\"val-cell\">{val}</td><td>{unit}</td>"
                            f"<td>{html_lib.escape(norm)}</td><td>{flag_html}</td></tr>"
                        )

            table_cls = "lab-result-table micro-compact-table" if is_micro else "lab-result-table"
            if is_micro:
                thead_cols = (
                    '<th style="width:28%">Organism / Item</th><th style="width:14%">Col 2</th>'
                    '<th style="width:18%">Result</th><th style="width:13%">Col 3</th>'
                    '<th style="width:13%">Col 4</th><th style="width:14%">Col 5</th>'
                )
            elif has_pct:
                thead_cols = (
                    '<th style="width:32%">Test / Component</th><th style="width:14%">Result</th>'
                    '<th style="width:12%">Unit</th><th style="width:10%">%</th>'
                    '<th style="width:20%">Reference Range</th><th style="width:12%">Flag</th>'
                )
            else:
                thead_cols = (
                    '<th style="width:34%">Test / Component</th><th style="width:16%">Result</th>'
                    '<th style="width:14%">Unit</th><th style="width:24%">Reference Range</th>'
                    '<th style="width:12%">Flag</th>'
                )

            order_blocks.append(
                f'<table class="{table_cls}"><thead><tr>{thead_cols}</tr></thead>'
                f'<tbody>{"".join(rows_html)}</tbody></table>'
            )

    sig_html = (
        '<div class="hmis-sig-grid">'
        '<div class="hmis-sig-box"><div class="hmis-sig-line"></div>Verified By / Pathologist</div>'
        '<div class="hmis-sig-box"><div class="hmis-sig-line"></div>Laboratory Director</div>'
        '</div>'
    )

    return (
        f'<table class="hmis-print-table"><thead><tr><th>{header_html}</th></tr></thead>'
        f'<tbody><tr><td>'
        f'{"".join(order_blocks)}'
        f'{sig_html}'
        f'<div class="footer"><span>Elite Hospital — Cybernetics HMIS Laboratory Report ({html_lib.escape(day_iso)})</span>'
        f'<span>{order_count} {order_word} · {total_results} Result(s)</span></div>'
        f'</td></tr></tbody></table>'
    )


def _hmis_render_subtable(items: Any, col_specs: list[tuple[str, list[str]]]) -> str:
    if not isinstance(items, list) or not items:
        return ""
    dict_items = [x for x in items if isinstance(x, dict)]
    if not dict_items:
        return ""
    head = "".join(f"<th>{html_lib.escape(hdr)}</th>" for hdr, _ in col_specs)
    body_rows: list[str] = []
    for row in dict_items:
        cells: list[str] = []
        any_val = False
        for _hdr, keys in col_specs:
            raw_v = ""
            for k in keys:
                if row.get(k) not in (None, ""):
                    raw_v = str(row.get(k)).strip()
                    break
            if raw_v:
                any_val = True
                if re.search(r"<(p|br|ul|li|div|b|strong|table)\b", raw_v, re.I):
                    cells.append(f"<td>{_hmis_clean_rad_html(raw_v)}</td>")
                else:
                    cells.append(f"<td>{html_lib.escape(hmis_format_dt(raw_v) if re.match(r'^\\d{4}-\\d{2}-\\d{2}T', raw_v) else raw_v)}</td>")
            else:
                cells.append("<td></td>")
        if any_val:
            body_rows.append(f"<tr>{''.join(cells)}</tr>")
    if not body_rows:
        return ""
    return f'<table class="sub-table"><thead><tr>{head}</tr></thead><tbody>{"".join(body_rows)}</tbody></table>'


def _hmis_build_med_header_html(logo_uri: str, title_bilingual: str, pinfo: dict[str, Any], sheet_meta: dict[str, Any]) -> str:
    patient_name = html_lib.escape(str(pinfo.get("ArabicFullName") or pinfo.get("EnglishFullName") or pinfo.get("name") or ""))
    mrn = html_lib.escape(str(pinfo.get("PatientBarcode") or pinfo.get("PatientID") or pinfo.get("mrn") or ""))
    age = html_lib.escape(str(pinfo.get("PatientAgeDBComputed") or pinfo.get("age") or ""))
    gender = html_lib.escape(_hmis_gender_bilingual(pinfo.get("GenderGUID") or pinfo.get("FLGenderName") or pinfo.get("gender")))
    fin_status = str(pinfo.get("FinancialStatusGUID") or "")
    inv_type = "Cash (نقدي)" if fin_status == "Cash" else ("Credit (تعاقد)" if fin_status else "")
    contractor = html_lib.escape(str(pinfo.get("ContractorName") or ""))
    adm_dt = html_lib.escape(hmis_format_dt(pinfo.get("AdmissionDate") or pinfo.get("AdmissionDateTime") or sheet_meta.get("AdmissionDate") or ""))
    dis_dt = html_lib.escape(hmis_format_dt(pinfo.get("DischargeDate") or pinfo.get("DischargeDateTime") or sheet_meta.get("DischargeDate") or ""))
    adm_unit = html_lib.escape(str(pinfo.get("AdmissionRoomCategory") or pinfo.get("RoomCategoryName") or pinfo.get("ClinicName") or ""))
    dis_unit = html_lib.escape(str(pinfo.get("DischargeRoomCategory") or pinfo.get("CurrentRoomCategory") or adm_unit))
    logo_html = f'<img src="{logo_uri}" style="width:78px;height:86px;object-fit:contain;" />' if logo_uri else ""
    return (
        f'<div class="header-box">'
        f'<div class="header-top"><div class="logo-col">{logo_html}</div>'
        f'<div class="brand-col"><h1>Elite Hospital</h1><div class="subtitle">Integrated Centers of Excellence</div>'
        f'<div class="dept">{html_lib.escape(title_bilingual)}</div></div></div>'
        f'<div class="grid">'
        f'<div class="field field-wide"><span class="lbl">Patient Name (اسم المريض)</span><div class="val" dir="auto">{patient_name}</div></div>'
        f'<div class="field"><span class="lbl">Patient\'s MRN (الرقم الطبي)</span><div class="val">{mrn}</div></div>'
        f'<div class="field"><span class="lbl">Age (العمر)</span><div class="val">{age}</div></div>'
        f'</div>'
        f'<div class="grid">'
        f'<div class="field"><span class="lbl">Gender (النوع)</span><div class="val">{gender}</div></div>'
        f'<div class="field"><span class="lbl">Invoice Type (نوع الفاتورة)</span><div class="val">{inv_type}</div></div>'
        f'<div class="field field-wide"><span class="lbl">Company Name (اسم الشركة)</span><div class="val">{contractor or "—"}</div></div>'
        f'</div>'
        f'<div class="grid">'
        f'<div class="field"><span class="lbl">Admission Date (تاريخ الدخول)</span><div class="val">{adm_dt or "—"}</div></div>'
        f'<div class="field"><span class="lbl">Discharge Date (تاريخ الخروج)</span><div class="val">{dis_dt or "—"}</div></div>'
        f'<div class="field"><span class="lbl">Admission Unit (وحدة الدخول)</span><div class="val">{adm_unit or "—"}</div></div>'
        f'<div class="field"><span class="lbl">Discharge Unit (وحدة الخروج)</span><div class="val">{dis_unit or "—"}</div></div>'
        f'</div></div>'
    )


def _hmis_build_discharge_summary_section(
    logo_uri: str,
    pinfo: dict[str, Any],
    sheet_meta: dict[str, Any],
    sheet_full: dict[str, Any],
    parsed: dict[str, Any],
) -> str:
    """Mimics Cybernetics HMIS DischargeSummary.html bilingual template."""
    created_dt = html_lib.escape(hmis_format_dt(sheet_full.get("CreationDate") or sheet_meta.get("CreationDate")))
    author = html_lib.escape(str(sheet_meta.get("EnglishFullName") or pinfo.get("EnglishFullName") or ""))
    seq_id = html_lib.escape(str(sheet_full.get("SeqID") or ""))
    header_html = _hmis_build_med_header_html(logo_uri, "Discharge Summary / ملخص الخروج", pinfo, sheet_meta)

    ds_fields = [
        ("Diagnosis", "Diagnosis / التشخيص"),
        ("Activity", "Activity / النشاط"),
        ("SickLeave", "Sick Leave / الإجازة المرضية"),
        ("DeviceInstructions", "Device / Medical Supply Instructions / تعليمات العناية بالمستلزم / الجهاز"),
        ("DischargeInstructions", "Discharge Instructions / تعليمات الخروج"),
        ("DressingInstructions", "Dressing Instructions / تعليمات العيار علي الجرح"),
        ("EmergencyCare", "When to Seek Emergency Care / يجب العودة لقسم الطوارئ في حالة حدوث ما يلي"),
        ("MedicationInstructions", "Medication Instructions / تعليمات الأدوية"),
        ("DischargeSummaryNote", "Discharge Summary / ملخص الخروج"),
    ]
    used_keys = {"ID", "Components", "UserName", "Password", "HasEdit", "IsRemoved"}
    blocks: list[str] = []

    for key, label in ds_fields:
        val = parsed.get(key)
        text = _hmis_format_sheet_value(val)
        if not text:
            continue
        used_keys.add(key)
        content_html = _hmis_clean_rad_html(text) if re.search(r"<(p|br|ul|li|div|b|strong|table)\b", text, re.I) else html_lib.escape(text)
        blocks.append(
            f'<div class="hmis-section"><div class="hmis-section-head">{html_lib.escape(label)}</div>'
            f'<div class="hmis-section-body" dir="auto">{content_html}</div></div>'
        )

    # Structured Discharge Medications table
    meds_keys = [k for k in parsed if "med" in k.lower() or "drug" in k.lower()]
    for mk in meds_keys:
        if mk in used_keys:
            continue
        mval = parsed.get(mk)
        if isinstance(mval, list) and mval and isinstance(mval[0], dict):
            used_keys.add(mk)
            tbl = _hmis_render_subtable(
                mval,
                [
                    ("Medication Name / اسم الدواء", ["DrugName", "MedicationName", "Name"]),
                    ("Route / الطريقة", ["RouteName", "Route"]),
                    ("Dose / الجرعة", ["Dose", "DoseUnitName"]),
                    ("Frequency / التكرار", ["Frequency"]),
                    ("Duration / المدة", ["Duration"]),
                    ("External / خارجي", ["IsExternal", "ExternalDrug"]),
                ],
            )
            if tbl:
                blocks.append(
                    f'<div class="hmis-section"><div class="hmis-section-head">Discharge Medications / أدوية الخروج</div>'
                    f'<div class="hmis-section-body" style="padding:4px;">{tbl}</div></div>'
                )

    for key, raw_v in parsed.items():
        if key in used_keys:
            continue
        text = _hmis_format_sheet_value(raw_v)
        if not text:
            continue
        lbl = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", key)
        content_html = _hmis_clean_rad_html(text) if re.search(r"<(p|br|ul|li|div|b|strong|table)\b", text, re.I) else html_lib.escape(text)
        blocks.append(
            f'<div class="hmis-section"><div class="hmis-section-head">{html_lib.escape(lbl)}</div>'
            f'<div class="hmis-section-body" dir="auto">{content_html}</div></div>'
        )

    if not blocks:
        blocks.append('<div class="hmis-section"><div class="hmis-section-body">No structured discharge summary content recorded.</div></div>')

    sig_html = (
        '<div class="hmis-sig-grid">'
        f'<div class="hmis-sig-box"><div class="hmis-sig-line"></div>Treating Physician (الطبيب المعالج){f"<br/><span style=\'font-weight:400;font-size:10px\'>{author}</span>" if author else ""}</div>'
        '<div class="hmis-sig-box"><div class="hmis-sig-line"></div>Medical Director (المدير الطبي)</div>'
        '</div>'
    )
    return (
        f'<table class="hmis-print-table"><thead><tr><th>{header_html}</th></tr></thead>'
        f'<tbody><tr><td>'
        f'<div class="banner-meta" style="margin-bottom:6px;"><span><strong>Report Date:</strong> {created_dt}</span>'
        f'{f"<span><strong>SeqID:</strong> {seq_id}</span>" if seq_id else ""}</div>'
        f'{"".join(blocks)}{sig_html}'
        f'<div class="footer"><span>Elite Hospital — Cybernetics HMIS Discharge Summary</span>'
        f'<span>Report #{seq_id or str(sheet_meta.get("ID") or "")[:8]}</span></div>'
        f'</td></tr></tbody></table>'
    )


def _hmis_build_med_report_section(logo_uri: str, pinfo: dict[str, Any], sheet_meta: dict[str, Any], sheet_full: dict[str, Any]) -> str:
    title_raw = str(sheet_meta.get("Title") or sheet_full.get("SheetTypGUID") or "Medical Report").strip()
    title_compact = title_raw.lower().replace(" ", "")
    raw_json = sheet_full.get("SheetJson")
    parsed: dict[str, Any] = {}
    if isinstance(raw_json, str) and raw_json.strip():
        try:
            obj = json.loads(raw_json)
            if isinstance(obj, dict):
                parsed = obj
        except Exception:
            parsed = {"Report": raw_json}
    elif isinstance(raw_json, dict):
        parsed = raw_json

    if "dischargesummary" in title_compact or "dischargecard" in title_compact:
        return _hmis_build_discharge_summary_section(logo_uri, pinfo, sheet_meta, sheet_full, parsed)

    if "ermedicalreport" in title_compact:
        bilingual_title = "ER Medical Report (تقرير طبي طوارئ)"
    elif "handover" in title_compact:
        bilingual_title = "Medical Report Handover (تقرير طبي تسليم)"
    else:
        bilingual_title = "Medical Report (تقرير طبي)"

    created_dt = html_lib.escape(hmis_format_dt(sheet_full.get("CreationDate") or sheet_meta.get("CreationDate")))
    author = html_lib.escape(str(sheet_meta.get("EnglishFullName") or pinfo.get("EnglishFullName") or ""))
    seq_id = html_lib.escape(str(sheet_full.get("SeqID") or ""))
    header_html = _hmis_build_med_header_html(logo_uri, bilingual_title, pinfo, sheet_meta)

    skip_keys = {"ID", "Components", "UserName", "Password", "HasEdit", "IsRemoved"}
    used_keys = set(skip_keys)
    sections_html: list[str] = []

    # 1. Standard bilingual clinical text sections in exact HMIS order (skip subtable keys handled below)
    for key, label in _HMIS_FIELD_LABELS.items():
        if key not in parsed or key in _HMIS_SUBTABLE_SPECS:
            continue
        text = _hmis_format_sheet_value(parsed.get(key))
        if not text:
            continue
        used_keys.add(key)
        content_html = _hmis_clean_rad_html(text) if re.search(r"<(p|br|ul|li|div|b|strong|table)\b", text, re.I) else html_lib.escape(text)
        sections_html.append(
            f'<div class="hmis-section"><div class="hmis-section-head">{html_lib.escape(label)}</div>'
            f'<div class="hmis-section-body" dir="auto">{content_html}</div></div>'
        )

    # 2. Structured HMIS sub-tables (Labs, Radiology, Surgeries, Consultations)
    for key, (label, col_specs) in _HMIS_SUBTABLE_SPECS.items():
        if key not in parsed:
            continue
        raw_val = parsed.get(key)
        tbl_html = _hmis_render_subtable(raw_val, col_specs)
        if tbl_html:
            used_keys.add(key)
            sections_html.append(
                f'<div class="hmis-section"><div class="hmis-section-head">{html_lib.escape(label)}</div>'
                f'<div class="hmis-section-body" style="padding:4px;">{tbl_html}</div></div>'
            )
        else:
            text = _hmis_format_sheet_value(raw_val)
            if text:
                used_keys.add(key)
                content_html = _hmis_clean_rad_html(text) if re.search(r"<(p|br|ul|li|div|b|strong|table)\b", text, re.I) else html_lib.escape(text)
                sections_html.append(
                    f'<div class="hmis-section"><div class="hmis-section-head">{html_lib.escape(label)}</div>'
                    f'<div class="hmis-section-body" dir="auto">{content_html}</div></div>'
                )

    # 3. Remaining non-empty keys so no clinical data is lost
    for key in parsed:
        if key in used_keys:
            continue
        text = _hmis_format_sheet_value(parsed.get(key))
        if not text:
            continue
        label = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", key)
        content_html = _hmis_clean_rad_html(text) if re.search(r"<(p|br|ul|li|div|b|strong|table)\b", text, re.I) else html_lib.escape(text)
        sections_html.append(
            f'<div class="hmis-section"><div class="hmis-section-head">{html_lib.escape(label)}</div>'
            f'<div class="hmis-section-body" dir="auto">{content_html}</div></div>'
        )

    if not sections_html:
        sections_html.append('<div class="hmis-section"><div class="hmis-section-body">No structured report content recorded.</div></div>')

    handed_block = ""
    if "handover" in title_compact:
        handed_to = html_lib.escape(str(parsed.get("HandedTo") or parsed.get("HandoverTo") or ""))
        handed_block = f'<div class="hmis-sig-box"><div class="hmis-sig-line"></div>Handed To{f"<br/><span style=\'font-weight:400;font-size:10px\'>{handed_to}</span>" if handed_to else ""}</div>'

    sig_html = (
        '<div class="hmis-sig-grid">'
        f'<div class="hmis-sig-box"><div class="hmis-sig-line"></div>Treating Physician (الطبيب المعالج){f"<br/><span style=\'font-weight:400;font-size:10px\'>{author}</span>" if author else ""}</div>'
        '<div class="hmis-sig-box"><div class="hmis-sig-line"></div>Medical Director (المدير الطبي)</div>'
        f'{handed_block}'
        '</div>'
    )
    return (
        f'<table class="hmis-print-table"><thead><tr><th>{header_html}</th></tr></thead>'
        f'<tbody><tr><td>'
        f'<div class="banner-meta" style="margin-bottom:6px;"><span><strong>Report Date:</strong> {created_dt}</span>'
        f'{f"<span><strong>SeqID:</strong> {seq_id}</span>" if seq_id else ""}</div>'
        f'{"".join(sections_html)}{sig_html}'
        f'<div class="footer"><span>Elite Hospital — Cybernetics HMIS {html_lib.escape(bilingual_title)}</span>'
        f'<span>Report #{seq_id or str(sheet_meta.get("ID") or "")[:8]}</span></div>'
        f'</td></tr></tbody></table>'
    )


def _hmis_build_invoice_header_html(
    logo_uri: str,
    pinfo: dict[str, Any],
    report_title: str,
    inv_header: dict[str, Any],
) -> str:
    contractor = html_lib.escape(str(inv_header.get("ContractorName") or pinfo.get("ContractorName") or ""))
    patient_name = html_lib.escape(str(pinfo.get("ArabicFullName") or pinfo.get("EnglishFullName") or pinfo.get("name") or ""))
    mrn = html_lib.escape(str(pinfo.get("PatientBarcode") or pinfo.get("PatientID") or pinfo.get("mrn") or ""))
    adm_dt = html_lib.escape(hmis_format_dt(inv_header.get("DateFrom") or pinfo.get("AdmissionDate")))
    dis_dt = html_lib.escape(hmis_format_dt(inv_header.get("CloseDate") or pinfo.get("DischargeDate")))
    inv_code = html_lib.escape(str(inv_header.get("PatientInvoiceCode") or inv_header.get("SeqID") or "Draft / Open"))
    ep_code = html_lib.escape(str(pinfo.get("PatientAdmissionCode") or inv_header.get("PatientAdmissionCode") or ""))
    fin_status = str(pinfo.get("FinancialStatusGUID") or inv_header.get("FinancialStatusGUID") or "")
    method = "Cash" if fin_status == "Cash" else ("Insured" if (fin_status or contractor) else "—")
    ins_no = html_lib.escape(str(inv_header.get("InsuranceNumber") or pinfo.get("InsuranceNumber") or ""))
    logo_html = f'<img src="{logo_uri}" style="width:74px;height:82px;object-fit:contain;" />' if logo_uri else ""
    return (
        f'<div class="header-box">'
        f'<div class="header-top"><div class="logo-col">{logo_html}</div>'
        f'<div class="brand-col"><h1>Elite Hospital</h1><div class="subtitle">Integrated Centers of Excellence</div>'
        f'<div class="dept">{html_lib.escape(report_title)}</div></div></div>'
        f'<div class="grid">'
        f'<div class="field field-wide"><span class="lbl">Contractor</span><div class="val">{contractor or "—"}</div></div>'
        f'<div class="field field-wide"><span class="lbl">Patient Name</span><div class="val" dir="auto">{patient_name}</div></div>'
        f'</div>'
        f'<div class="grid">'
        f'<div class="field"><span class="lbl">MRN</span><div class="val">{mrn}</div></div>'
        f'<div class="field"><span class="lbl">Admission Date</span><div class="val">{adm_dt or "—"}</div></div>'
        f'<div class="field"><span class="lbl">Discharge Date</span><div class="val">{dis_dt or "—"}</div></div>'
        f'<div class="field"><span class="lbl">Invoice Code</span><div class="val">{inv_code}</div></div>'
        f'</div>'
        f'<div class="grid">'
        f'<div class="field"><span class="lbl">Episode Code</span><div class="val">{ep_code or "—"}</div></div>'
        f'<div class="field"><span class="lbl">Method Of Payment</span><div class="val">{method}</div></div>'
        f'<div class="field field-wide"><span class="lbl">Insurance Number</span><div class="val">{ins_no or "—"}</div></div>'
        f'</div></div>'
    )


def _hmis_invoice_fees(inv_header: dict[str, Any]) -> tuple[float, float, float, float, float, float]:
    ps_sf = float(inv_header.get("PatientShareServiceFees") or 0)
    cs_sf = float(inv_header.get("CompanyShareServiceFees") or 0)
    tot_sf = ps_sf + cs_sf
    if tot_sf == 0:
        tot_sf = float(inv_header.get("ServiceFeesAfterDiscount") or inv_header.get("ServiceFees") or 0)
    ps_ms = float(inv_header.get("PatientShareMedicalStamp") or 0)
    cs_ms = float(inv_header.get("CompanyShareMedicalStamp") or 0)
    tot_ms = ps_ms + cs_ms
    if tot_ms == 0:
        tot_ms = float(inv_header.get("MedicalStamp") or 0)
    return tot_sf, ps_sf, cs_sf, tot_ms, ps_ms, cs_ms


def _hmis_build_invoice_summary_box(
    inv_header: dict[str, Any],
    fallback_before: float,
    fallback_disc: float,
    fallback_after: float,
    fallback_pat: float,
    fallback_comp: float,
) -> str:
    tot_sf, _, _, tot_ms, _, _ = _hmis_invoice_fees(inv_header)
    gross = float(inv_header.get("InvoiceTotal") or inv_header.get("OriginalTotal") or fallback_before)
    disc = float(inv_header.get("TotalContractDiscount") or fallback_disc)
    net = float(inv_header.get("InvoiceNetAmount") or inv_header.get("TotalNetAmount") or (fallback_after + tot_sf + tot_ms))
    comp = float(inv_header.get("CompanyShareAfterDiscount") or inv_header.get("CompanyShare") or fallback_comp)
    pat = float(inv_header.get("PatientShareAfterDiscount") or inv_header.get("PatientShare") or fallback_pat)
    paid = float(inv_header.get("TotalPayments") or inv_header.get("PaidAmount") or 0)
    rem = float(inv_header.get("CurrentRemaining") or inv_header.get("TotalRemainingPaid") or 0)
    return (
        f'<div class="summary-box"><div class="summary-title">Financial Summary (EGP / ج.م)</div><div class="summary-grid">'
        f'<div class="summary-item"><span>Total Before Discount EGP</span><span>{hmis_format_money(gross)}</span></div>'
        f'<div class="summary-item"><span>Total Discounts EGP</span><span>{hmis_format_money(disc)}</span></div>'
        f'<div class="summary-item"><span>Service Fees</span><span>{hmis_format_money(tot_sf)}</span></div>'
        f'<div class="summary-item"><span>Medical Stamp</span><span>{hmis_format_money(tot_ms)}</span></div>'
        f'<div class="summary-item total"><span>Net Invoice Total</span><span>{hmis_format_money(net)}</span></div>'
        f'<div class="summary-item"><span>Company Share</span><span>{hmis_format_money(comp)}</span></div>'
        f'<div class="summary-item"><span>Patient Share</span><span>{hmis_format_money(pat)}</span></div>'
        f'<div class="summary-item"><span>Total Paid</span><span>{hmis_format_money(paid)}</span></div>'
        f'<div class="summary-item total"><span>Remaining Balance</span><span>{hmis_format_money(rem)}</span></div>'
        f'</div></div>'
    )


def _hmis_invoice_line_shares(ln: dict[str, Any], inv_kind: str) -> tuple[float, float]:
    """Computes SubPatientShare / SubCompanyShare matching HMIS PatientInvoice.js formulas."""
    is_inpatient = inv_kind == "inpatient"
    if ln.get("SubPatientShare") is not None:
        ps = float(ln.get("SubPatientShare") or 0)
    else:
        net_ps = float(ln.get("NetPatientShare") if ln.get("NetPatientShare") is not None else (ln.get("PatientShare") or 0))
        if is_inpatient:
            net_ps += float(ln.get("PatientMedicalStamp") or 0) + float(ln.get("PatientServiceFees") or 0)
        ps = net_ps
    if ln.get("SubCompanyShare") is not None:
        cs = float(ln.get("SubCompanyShare") or 0)
    else:
        net_cs = float(ln.get("NetCompanyShare") if ln.get("NetCompanyShare") is not None else (ln.get("CompanyShare") or 0))
        if is_inpatient:
            net_cs += float(ln.get("CompanyMedicalStamp") or 0) + float(ln.get("CompanyServiceFees") or 0)
        cs = net_cs
    return ps, cs


def _hmis_group_invoice_lines_by_hmis_category(
    lines: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Groups invoice lines by official HMIS GroupLineName/GroupLineNameAR and sorts by OrderID."""
    buckets: dict[tuple[Any, ...], dict[str, Any]] = {}
    for ln in lines:
        if not isinstance(ln, dict):
            continue
        price = float(ln.get("LinePrice") or ln.get("Price") or 0)
        orig = float(ln.get("OriginalAmount") or 0)
        net = float(ln.get("NetAmount") or 0)
        if price <= 0 and orig <= 0 and net <= 0:
            continue
        line_type = str(ln.get("LineTypeGUID") or "").strip()
        group_guid = str(ln.get("GroupLineGUID") or "").strip()
        group_en = str(ln.get("GroupLineName") or ln.get("GroupName") or line_type or "Services").strip()
        group_ar = str(ln.get("GroupLineNameAR") or ln.get("GroupNameAR") or "").strip()
        raw_order = ln.get("OrderID")
        try:
            order_id = float(raw_order) if raw_order not in (None, "") else 9999.0
        except (TypeError, ValueError):
            order_id = 9999.0
        is_op_rep = bool(ln.get("IsAppearInOperationReport"))
        key = (line_type, group_guid, group_en, order_id, is_op_rep)
        b = buckets.setdefault(
            key,
            {
                "line_type": line_type,
                "group_guid": group_guid,
                "name_en": group_en,
                "name_ar": group_ar,
                "order_id": order_id,
                "is_op_rep": is_op_rep,
                "lines": [],
            },
        )
        if group_ar and not b["name_ar"]:
            b["name_ar"] = group_ar
        b["lines"].append(ln)

    ordered = sorted(buckets.values(), key=lambda x: (x["order_id"], x["name_en"].lower()))
    for cat in ordered:
        cat["lines"].sort(
            key=lambda x: (
                hmis_extract_iso_date(x.get("TD") or x.get("LineDate") or x.get("CreationDateTime")),
                str(x.get("LineName") or "").lower(),
            )
        )
    return ordered


def _hmis_format_invoice_item_name(it: dict[str, Any]) -> str:
    en = str(it.get("LineName") or "").strip()
    ar = str(it.get("LineNameAR") or "").strip()
    unit = str(it.get("UnitName") or it.get("Unit") or "").strip()
    unit_suffix = f" ({unit})" if (unit and unit.lower() != "each") else ""
    if en and ar and en.lower() != ar.lower():
        return (
            f"{html_lib.escape(en + unit_suffix)}"
            f"<br/><span style='color:#4b5563;font-size:9px' dir='rtl'>{html_lib.escape(ar)}</span>"
        )
    return html_lib.escape((en or ar or "Item") + unit_suffix)


def _hmis_build_invoice_section(
    logo_uri: str,
    pinfo: dict[str, Any],
    inv_kind: str,
    inv_header: dict[str, Any],
    lines: list[dict[str, Any]],
    date_note: str = "",
) -> str:
    """Company Detailed Date invoice template mimicking HMIS ShowDetailedStatmentCompany + ShowDetailedStatmentDates."""
    dept_label = "Inpatient" if inv_kind == "inpatient" else "Emergency (ER)"
    report_title = f"{dept_label} — Invoice Detailed Statement & Date (Company)"
    inv_code = html_lib.escape(str(inv_header.get("PatientInvoiceCode") or inv_header.get("SeqID") or ""))
    fin_status = str(pinfo.get("FinancialStatusGUID") or inv_header.get("FinancialStatusGUID") or "")
    is_insured = fin_status.lower() != "cash"

    categories = _hmis_group_invoice_lines_by_hmis_category(lines)
    cat_blocks_html: list[str] = []
    f_qty = f_before = f_disc = f_after = f_pat = f_comp = 0.0

    for cat in categories:
        gname_en = cat["name_en"]
        gname_ar = cat["name_ar"]
        g_items = cat["lines"]
        rows_html: list[str] = []
        gq = gb = gd = ga = gp = gc = 0.0
        for it in g_items:
            ldate = html_lib.escape(hmis_extract_iso_date(it.get("TD") or it.get("LineDate") or it.get("CreationDateTime")))
            disp = _hmis_format_invoice_item_name(it)
            qty = float(it.get("Qty") if it.get("Qty") is not None else (it.get("LineQuantity") or 0))
            up = float(it.get("LinePrice") or it.get("Price") or 0)
            net_before = float(it.get("OriginalAmount") or it.get("NetAmount") or (qty * up))
            disc = float(it.get("ContractDiscount") or 0) + float(it.get("TotalOtherDiscountValue") or 0)
            after_disc = float(it.get("LinePriceAfterContractDiscount") if it.get("LinePriceAfterContractDiscount") is not None else max(0.0, net_before - disc))
            ps, cs = _hmis_invoice_line_shares(it, inv_kind)
            if up == 0 and qty > 0:
                up = net_before / qty
            gq += qty; gb += net_before; gd += disc; ga += after_disc; gp += ps; gc += cs
            if is_insured:
                rows_html.append(
                    f'<tr><td style="white-space:nowrap">{ldate}</td><td>{disp}</td>'
                    f'<td class="num">{qty:g}</td><td class="num">{hmis_format_money(up)}</td>'
                    f'<td class="num">{hmis_format_money(net_before)}</td><td class="num">{hmis_format_money(disc)}</td>'
                    f'<td class="num">{hmis_format_money(after_disc)}</td><td class="num">{hmis_format_money(ps)}</td>'
                    f'<td class="num">{hmis_format_money(cs)}</td></tr>'
                )
            else:
                rows_html.append(
                    f'<tr><td style="white-space:nowrap">{ldate}</td><td>{disp}</td>'
                    f'<td class="num">{qty:g}</td><td class="num">{hmis_format_money(up)}</td>'
                    f'<td class="num">{hmis_format_money(net_before)}</td></tr>'
                )
        f_qty += gq; f_before += gb; f_disc += gd; f_after += ga; f_pat += gp; f_comp += gc
        if is_insured:
            rows_html.append(
                f'<tr class="subtotal-row"><td colspan="2">Subtotal — {html_lib.escape(gname_en)}</td>'
                f'<td class="num">{gq:g}</td><td></td>'
                f'<td class="num">{hmis_format_money(gb)}</td><td class="num">{hmis_format_money(gd)}</td>'
                f'<td class="num">{hmis_format_money(ga)}</td><td class="num">{hmis_format_money(gp)}</td>'
                f'<td class="num">{hmis_format_money(gc)}</td></tr>'
            )
            thead_html = (
                '<tr><th style="width:9%">Date</th><th style="width:29%">Name</th>'
                '<th class="num" style="width:5%">Qty</th><th class="num" style="width:9%">U.Price</th>'
                '<th class="num" style="width:10%">Before Disc</th><th class="num" style="width:9%">Discount</th>'
                '<th class="num" style="width:10%">After Disc</th><th class="num" style="width:9%">Patient Share</th>'
                '<th class="num" style="width:10%">Company Share</th></tr>'
            )
        else:
            rows_html.append(
                f'<tr class="subtotal-row"><td colspan="2">Subtotal — {html_lib.escape(gname_en)}</td>'
                f'<td class="num">{gq:g}</td><td></td>'
                f'<td class="num">{hmis_format_money(gb)}</td></tr>'
            )
            thead_html = (
                '<tr><th style="width:12%">Date</th><th style="width:52%">Name</th>'
                '<th class="num" style="width:8%">Qty</th><th class="num" style="width:14%">U.Price</th>'
                '<th class="num" style="width:14%">Total Amount</th></tr>'
            )

        ar_span = f'<span class="inv-cat-ar">{html_lib.escape(gname_ar)}</span>' if gname_ar else '<span class="inv-cat-ar"></span>'
        cat_blocks_html.append(
            f'<div class="inv-cat-block">'
            f'<div class="inv-cat-header"><span class="inv-cat-en">{html_lib.escape(gname_en)} ({len(g_items)})</span>{ar_span}</div>'
            f'<table class="data-table" style="margin-bottom:0;"><thead>{thead_html}</thead>'
            f'<tbody>{"".join(rows_html)}</tbody></table></div>'
        )

    if not cat_blocks_html:
        cat_blocks_html.append(
            '<table class="data-table"><tbody><tr><td style="text-align:center;color:#6b7280">No line items recorded.</td></tr></tbody></table>'
        )

    tot_sf, ps_sf, cs_sf, tot_ms, ps_ms, cs_ms = _hmis_invoice_fees(inv_header)
    totals_rows: list[str] = []
    if is_insured:
        if tot_sf > 0:
            totals_rows.append(
                f'<tr class="fees-row"><td colspan="6">Service Fees (رسوم الخدمة)</td>'
                f'<td class="num">{hmis_format_money(tot_sf)}</td><td class="num">{hmis_format_money(ps_sf)}</td>'
                f'<td class="num">{hmis_format_money(cs_sf)}</td></tr>'
            )
        if tot_ms > 0:
            totals_rows.append(
                f'<tr class="fees-row"><td colspan="6">Medical Stamp (الدمغة الطبية)</td>'
                f'<td class="num">{hmis_format_money(tot_ms)}</td><td class="num">{hmis_format_money(ps_ms)}</td>'
                f'<td class="num">{hmis_format_money(cs_ms)}</td></tr>'
            )
        totals_rows.append(
            f'<tr class="grand-total-row"><td colspan="2">Grand Total (EGP / ج.م)</td>'
            f'<td class="num">{f_qty:g}</td><td></td>'
            f'<td class="num">{hmis_format_money(f_before)}</td><td class="num">{hmis_format_money(f_disc)}</td>'
            f'<td class="num">{hmis_format_money(f_after + tot_sf + tot_ms)}</td><td class="num">{hmis_format_money(f_pat + ps_sf + ps_ms)}</td>'
            f'<td class="num">{hmis_format_money(f_comp + cs_sf + cs_ms)}</td></tr>'
        )
        totals_table_html = (
            '<table class="data-table" style="margin-top:8px;"><thead><tr>'
            '<th style="width:38%" colspan="2">Totals Breakdown</th><th class="num" style="width:5%">Qty</th><th style="width:9%"></th>'
            '<th class="num" style="width:10%">Before Disc</th><th class="num" style="width:9%">Discount</th>'
            '<th class="num" style="width:10%">After Disc</th><th class="num" style="width:9%">Patient Share</th>'
            '<th class="num" style="width:10%">Company Share</th></tr></thead>'
            f'<tbody>{"".join(totals_rows)}</tbody></table>'
        )
    else:
        if tot_sf > 0:
            totals_rows.append(f'<tr class="fees-row"><td colspan="4">Service Fees (رسوم الخدمة)</td><td class="num">{hmis_format_money(tot_sf)}</td></tr>')
        if tot_ms > 0:
            totals_rows.append(f'<tr class="fees-row"><td colspan="4">Medical Stamp (الدمغة الطبية)</td><td class="num">{hmis_format_money(tot_ms)}</td></tr>')
        totals_rows.append(
            f'<tr class="grand-total-row"><td colspan="2">Grand Total (EGP / ج.م)</td><td class="num">{f_qty:g}</td><td></td>'
            f'<td class="num">{hmis_format_money(f_before + tot_sf + tot_ms)}</td></tr>'
        )
        totals_table_html = f'<table class="data-table" style="margin-top:8px;"><tbody>{"".join(totals_rows)}</tbody></table>'

    note_html = f'<div class="clinical-note" style="margin-bottom:6px;">{html_lib.escape(date_note)}</div>' if date_note else ""
    header_html = _hmis_build_invoice_header_html(logo_uri, pinfo, report_title, inv_header)
    summary_html = _hmis_build_invoice_summary_box(inv_header, f_before, f_disc, f_after, f_pat, f_comp)
    return (
        f'<table class="hmis-print-table"><thead><tr><th>{header_html}</th></tr></thead>'
        f'<tbody><tr><td>{note_html}{"".join(cat_blocks_html)}{totals_table_html}{summary_html}'
        f'<div class="footer"><span>Elite Hospital — Cybernetics HMIS {html_lib.escape(report_title)}</span><span>Invoice {inv_code}</span></div>'
        f'</td></tr></tbody></table>'
    )


def _hmis_build_invoice_summarized_section(
    logo_uri: str,
    pinfo: dict[str, Any],
    inv_kind: str,
    inv_header: dict[str, Any],
    lines: list[dict[str, Any]],
    date_note: str = "",
) -> str:
    """Summarized Company invoice template (mimics HMIS ShowInvoiceGroupLine, sorted by OrderID)."""
    dept_label = "Inpatient" if inv_kind == "inpatient" else "Emergency (ER)"
    report_title = f"{dept_label} — Invoice Summary For Company"
    inv_code = html_lib.escape(str(inv_header.get("PatientInvoiceCode") or inv_header.get("SeqID") or ""))

    categories = _hmis_group_invoice_lines_by_hmis_category(lines)
    rows_html: list[str] = []
    t_qty = t_before = t_disc = t_after = t_comp = t_pat = 0.0
    for cat in categories:
        gname = cat["name_en"]
        gar = cat["name_ar"]
        bq = bb = bd = ba = bc = bp = 0.0
        for ln in cat["lines"]:
            qty = float(ln.get("Qty") if ln.get("Qty") is not None else (ln.get("LineQuantity") or 0))
            up = float(ln.get("LinePrice") or ln.get("Price") or 0)
            net_before = float(ln.get("OriginalAmount") or ln.get("NetAmount") or (qty * up))
            disc = float(ln.get("ContractDiscount") or 0) + float(ln.get("TotalOtherDiscountValue") or 0)
            after_disc = float(ln.get("LinePriceAfterContractDiscount") if ln.get("LinePriceAfterContractDiscount") is not None else max(0.0, net_before - disc))
            ps, cs = _hmis_invoice_line_shares(ln, inv_kind)
            bq += qty; bb += net_before; bd += disc; ba += after_disc; bc += cs; bp += ps
        disp = f"{html_lib.escape(gname)}"
        if gar and gar.lower() != gname.lower():
            disp += f"<br/><span style='color:#4b5563;font-size:9.5px' dir='rtl'>{html_lib.escape(gar)}</span>"
        t_qty += bq; t_before += bb; t_disc += bd
        t_after += ba; t_comp += bc; t_pat += bp
        rows_html.append(
            f'<tr><td>{disp}</td><td class="num">{bq:g}</td>'
            f'<td class="num">{hmis_format_money(bb)}</td><td class="num">{hmis_format_money(bd)}</td>'
            f'<td class="num">{hmis_format_money(ba)}</td><td class="num">{hmis_format_money(bc)}</td>'
            f'<td class="num">{hmis_format_money(bp)}</td></tr>'
        )
    if not rows_html:
        rows_html.append('<tr><td colspan="7" style="text-align:center;color:#6b7280">No line items recorded.</td></tr>')

    tot_sf, ps_sf, cs_sf, tot_ms, ps_ms, cs_ms = _hmis_invoice_fees(inv_header)
    if tot_sf > 0:
        rows_html.append(
            f'<tr class="fees-row"><td colspan="4">Service Fees (رسوم الخدمة)</td>'
            f'<td class="num">{hmis_format_money(tot_sf)}</td><td class="num">{hmis_format_money(cs_sf)}</td>'
            f'<td class="num">{hmis_format_money(ps_sf)}</td></tr>'
        )
    if tot_ms > 0:
        rows_html.append(
            f'<tr class="fees-row"><td colspan="4">Medical Stamp (الدمغة الطبية)</td>'
            f'<td class="num">{hmis_format_money(tot_ms)}</td><td class="num">{hmis_format_money(cs_ms)}</td>'
            f'<td class="num">{hmis_format_money(ps_ms)}</td></tr>'
        )
    rows_html.append(
        f'<tr class="grand-total-row"><td>Grand Total (EGP / ج.م)</td><td class="num">{t_qty:g}</td>'
        f'<td class="num">{hmis_format_money(t_before)}</td><td class="num">{hmis_format_money(t_disc)}</td>'
        f'<td class="num">{hmis_format_money(t_after + tot_sf + tot_ms)}</td><td class="num">{hmis_format_money(t_comp + cs_sf + cs_ms)}</td>'
        f'<td class="num">{hmis_format_money(t_pat + ps_sf + ps_ms)}</td></tr>'
    )

    note_html = f'<div class="clinical-note" style="margin-bottom:6px;">{html_lib.escape(date_note)}</div>' if date_note else ""
    header_html = _hmis_build_invoice_header_html(logo_uri, pinfo, report_title, inv_header)
    summary_html = _hmis_build_invoice_summary_box(inv_header, t_before, t_disc, t_after, t_pat, t_comp)
    return (
        f'<table class="hmis-print-table"><thead><tr><th>{header_html}</th></tr></thead>'
        f'<tbody><tr><td>{note_html}'
        f'<table class="data-table"><thead><tr>'
        f'<th style="width:32%">Service Group</th><th class="num" style="width:7%">Qty</th>'
        f'<th class="num" style="width:12%">Before Discount</th><th class="num" style="width:12%">Contract Discount</th>'
        f'<th class="num" style="width:13%">After Discount</th><th class="num" style="width:12%">Company Share</th>'
        f'<th class="num" style="width:12%">Patient Share</th>'
        f'</tr></thead><tbody>{"".join(rows_html)}</tbody></table>'
        f'{summary_html}'
        f'<div class="footer"><span>Elite Hospital — Cybernetics HMIS {html_lib.escape(report_title)}</span><span>Invoice {inv_code}</span></div>'
        f'</td></tr></tbody></table>'
    )


def _hmis_is_medical_report_sheet(sh: dict[str, Any]) -> bool:
    """Matches strictly official Medical Report sheets (excludes DischargeSummary / DischargeCard / DischargeOrder)."""
    if not isinstance(sh, dict) or sh.get("IsRemoved"):
        return False
    title_low = str(sh.get("Title") or "").lower().strip()
    title_compact = re.sub(r"[\s_-]+", "", title_low)
    return title_compact in HMIS_MEDICAL_REPORT_TITLES or "medicalreport" in title_compact


def hmis_scan_patient_inventory(
    patient_guid: str,
    episodes: list[dict[str, Any]],
    date_mode: str = "all",
    target_date: Optional[str] = None,
) -> tuple[dict[str, int], dict[str, str]]:
    """Fast parallel metadata scan with 10-min Preview-to-Fetch cache reuse."""
    from concurrent.futures import ThreadPoolExecutor

    counts = {"radiology": 0, "lab": 0, "medical_reports": 0, "invoice_inpatient": 0, "invoice_er": 0}
    seen_med: set[str] = set()
    seen_rad: set[str] = set()
    seen_lab: set[str] = set()
    seen_inv: set[str] = set()
    dates_found: list[str] = []
    q_from, q_to = hmis_resolve_date_bounds(date_mode, target_date)

    def _safe_get(rel_path: str, params: dict[str, Any], timeout: int, label: str) -> Any:
        try:
            # Reuse _hmis_get_json directly when mocked in tests; cache wraps it.
            hit, cached = _hmis_cache_get((rel_path, tuple(sorted(params.items()))))
            if hit:
                return cached
            val = _hmis_get_json(rel_path, params=params, timeout=timeout)
            _hmis_cache_set((rel_path, tuple(sorted(params.items()))), val)
            return val
        except Exception as exc:
            log(f"[HMIS Scan] {label} warn: {exc}", level="warning")
            return None

    ep_meta: list[tuple[str, str, str, str, str]] = []
    for ep in episodes:
        vid = str(ep.get("visitGuid") or ep.get("VisitGUID") or ep.get("PatientAdmissionGUID") or "").strip()
        cid = str(ep.get("conditionGuid") or ep.get("ConditionGUID") or "").strip()
        ep_type_low = str(ep.get("type") or ep.get("AdmissionTypeGUID") or "").lower()
        ep_date = hmis_extract_iso_date(ep.get("date") or ep.get("CreatedAtDate") or ep.get("CreationDatetime"))
        inv_kind = "inpatient" if "inpatient" in ep_type_low else ("er" if ("emergency" in ep_type_low or ep_type_low == "er") else "")
        if ep_date:
            dates_found.append(ep_date)
        ep_meta.append((vid, cid, ep_type_low, ep_date, inv_kind))

    with ThreadPoolExecutor(max_workers=min(HMIS_CRAWLER_MAX_WORKERS, max(1, len(ep_meta) * 3))) as pool:
        sheet_futs = [
            pool.submit(
                _safe_get,
                "MedicalModuleFinal/api/PhysicianPortal/GetClinicalSheets",
                {"from": q_from, "to": q_to, "episode": vid, "conditionGUID": cid},
                30,
                "GetClinicalSheets",
            )
            for vid, cid, _et, _ed, _ik in ep_meta
        ]
        order_futs = [
            pool.submit(
                _safe_get,
                "MedicalModuleFinal/api/PhysicianPortal/GetMedicalOrdersMaster",
                {"patienId": patient_guid, "condition": cid, "episodeGUID": vid, "datefrom": q_from, "dateTo": q_to},
                45,
                "GetMedicalOrdersMaster",
            )
            for vid, cid, _et, _ed, _ik in ep_meta
        ]
        inv_futs = [
            pool.submit(
                _safe_get,
                "BillingModuleHeaderOnly/api/PatientInvoice/GetPatientInvoiceHeaderIfExists",
                {"admissionGUID": vid},
                30,
                "Invoice header",
            )
            if (inv_kind and vid)
            else None
            for vid, _cid, _et, _ed, inv_kind in ep_meta
        ]

        for idx, (vid, _cid, _et, ep_date, inv_kind) in enumerate(ep_meta):
            sheets = sheet_futs[idx].result() or []
            if isinstance(sheets, list):
                for sh in sheets:
                    if not _hmis_is_medical_report_sheet(sh):
                        continue
                    sh_id = str(sh.get("ID") or "").strip()
                    sh_dt = sh.get("CreationDate") or sh.get("DateOnly")
                    if not sh_id or sh_id in seen_med or not hmis_matches_date_filter(sh_dt, date_mode, target_date):
                        continue
                    seen_med.add(sh_id)
                    counts["medical_reports"] += 1
                    d = hmis_extract_iso_date(sh_dt)
                    if d:
                        dates_found.append(d)

            orders = order_futs[idx].result() or {}
            if isinstance(orders, dict):
                for ro in (orders.get("RadOrders") or []):
                    if not isinstance(ro, dict):
                        continue
                    rid = str(ro.get("PatientMIOrderDetailGUID") or ro.get("SeqID") or "").strip()
                    if (rid and rid in seen_rad) or not hmis_matches_date_filter(ro.get("CreationDatetime"), date_mode, target_date):
                        continue
                    if not ((ro.get("ReportHTML") or "").strip() or (ro.get("Report") or "").strip()):
                        continue
                    if rid:
                        seen_rad.add(rid)
                    counts["radiology"] += 1
                    d = hmis_extract_iso_date(ro.get("CreationDatetime"))
                    if d:
                        dates_found.append(d)
                for lo in (orders.get("LabOrders") or []):
                    if not isinstance(lo, dict):
                        continue
                    lg = str(lo.get("PatientLabOrderGUID") or "").strip()
                    if not lg or lg in seen_lab or not hmis_matches_date_filter(lo.get("CreationDatetime"), date_mode, target_date):
                        continue
                    seen_lab.add(lg)
                    counts["lab"] += 1
                    d = hmis_extract_iso_date(lo.get("CreationDatetime"))
                    if d:
                        dates_found.append(d)

            if inv_futs[idx] is not None and vid not in seen_inv:
                inv_hdr = inv_futs[idx].result()
                if isinstance(inv_hdr, dict) and (inv_hdr.get("PatientInvoiceGUID") or inv_hdr.get("InvoiceDetails")):
                    all_lines = [ln for ln in (inv_hdr.get("InvoiceDetails") or []) if isinstance(ln, dict) and not ln.get("IsRemoved")]
                    if date_mode != "all":
                        day_lines = [ln for ln in all_lines if hmis_matches_date_filter(ln.get("LineDate") or ln.get("CreationDateTime"), date_mode, target_date)]
                        hdr_match = (
                            hmis_matches_date_filter(inv_hdr.get("DateFrom"), date_mode, target_date)
                            or hmis_matches_date_filter(inv_hdr.get("CloseDate"), date_mode, target_date)
                            or hmis_matches_date_filter(ep_date, date_mode, target_date)
                        )
                        if not day_lines and not hdr_match:
                            continue
                    seen_inv.add(vid)
                    counts[f"invoice_{inv_kind}"] += 1

    dates_found.sort()
    date_range = {"from": dates_found[0], "to": dates_found[-1]} if dates_found else {}
    return counts, date_range


def _hmis_get_tg_token() -> str:
    return (os.getenv("TELEGRAM_BOT_TOKEN") or HMIS_TELEGRAM_BOT_TOKEN or "").strip()


def _hmis_send_telegram_document_direct(
    chat_id: str,
    file_name: str,
    caption: str,
    html_content: str,
    post_fn: Optional[Any] = None,
) -> tuple[bool, str]:
    tok = _hmis_get_tg_token()
    if not tok:
        return False, "no_token"
    url = f"https://api.telegram.org/bot{tok}/sendDocument"
    reply_markup = json.dumps(
        {"inline_keyboard": [[{"text": "📄 Convert to PDF", "callback_data": "cc:hmis_pdf"}]]},
        ensure_ascii=False,
    )
    poster = post_fn or _hmis_get_callback_session().post
    try:
        res = poster(
            url,
            data={
                "chat_id": str(chat_id),
                "caption": str(caption or file_name)[:950],
                "reply_markup": reply_markup,
            },
            files={"document": (file_name, html_content.encode("utf-8"), "text/html")},
            timeout=45,
        )
        if 200 <= getattr(res, "status_code", 0) < 300:
            body = res.json() if hasattr(res, "json") else {"ok": True}
            if body.get("ok") is not False:
                return True, ""
            return False, str(body.get("description") or "telegram_error")[:120]
        return False, f"HTTP {res.status_code}: {str(getattr(res, 'text', ''))[:120]}"
    except requests.exceptions.ReadTimeout as exc:
        # Telegram already accepted the upload; avoid falling back to Vercel callback and sending a duplicate
        log(f"[HMIS Direct TG] sendDocument read timeout (assuming delivered, skipping fallback): {exc}", level="warning")
        return True, "read_timeout_assumed_sent"
    except Exception as exc:
        return False, str(exc)[:120]


def _hmis_edit_or_send_telegram_text_direct(
    chat_id: str,
    text: str,
    status_msg_id: Any = None,
    post_fn: Optional[Any] = None,
    reply_markup: Optional[dict[str, Any]] = None,
) -> tuple[bool, str]:
    tok = _hmis_get_tg_token()
    if not tok:
        return False, "no_token"
    poster = post_fn or _hmis_get_callback_session().post
    try:
        if status_msg_id is not None and str(status_msg_id).isdigit() and int(status_msg_id) > 0:
            edit_body: dict[str, Any] = {"chat_id": str(chat_id), "message_id": int(status_msg_id), "text": text[:4096]}
            if reply_markup is not None:
                edit_body["reply_markup"] = reply_markup
            edit_res = poster(
                f"https://api.telegram.org/bot{tok}/editMessageText",
                json=edit_body,
                timeout=20,
            )
            if 200 <= getattr(edit_res, "status_code", 0) < 300:
                return True, ""
            desc = str(getattr(edit_res, "text", "") or "").lower()
            if "message is not modified" in desc:
                return True, ""
        send_body: dict[str, Any] = {"chat_id": str(chat_id), "text": text[:4096]}
        if reply_markup is not None:
            send_body["reply_markup"] = reply_markup
        send_res = poster(
            f"https://api.telegram.org/bot{tok}/sendMessage",
            json=send_body,
            timeout=20,
        )
        if 200 <= getattr(send_res, "status_code", 0) < 300:
            return True, ""
        return False, f"HTTP {send_res.status_code}: {str(getattr(send_res, 'text', ''))[:120]}"
    except requests.exceptions.ReadTimeout as exc:
        # Telegram already received the text request; avoid falling back to Vercel callback and sending a duplicate
        log(f"[HMIS Direct TG] edit/sendMessage read timeout (assuming delivered, skipping fallback): {exc}", level="warning")
        return True, "read_timeout_assumed_sent"
    except Exception as exc:
        return False, str(exc)[:120]


def _hmis_format_complete_text(
    patient_name: str,
    mrn: str,
    files_sent: int,
    counts: dict[str, int],
    fetch_errors: list[str],
    delivery_errors: list[str],
) -> str:
    label = f"{patient_name} (MRN: {mrn})"
    if files_sent == 0:
        lines = [
            f"⚠️ HMIS Fetch Returned 0 File(s) — {label}",
            f"• Items found: Rad {counts.get('radiology', 0)} · Lab {counts.get('lab', 0)} · Med Rep {counts.get('medical_reports', 0)} · IP Inv {counts.get('invoice_inpatient', 0)} · ER Inv {counts.get('invoice_er', 0)}",
        ]
        if fetch_errors:
            lines.append(f"• Fetch error(s): {' | '.join(fetch_errors[:3])}")
        if delivery_errors:
            lines.append(f"• Delivery warning(s): {' | '.join(delivery_errors[:3])}")
        if not fetch_errors and not delivery_errors:
            lines.append("• No matching documents were found for the selected category/episode.")
        else:
            lines.append("• Please retry in a moment (the HMIS server may have timed out on a large record).")
        return "\n".join(lines)
    lines = [
        f"✅ HMIS Crawl Complete — {label}",
        f"• Delivered {files_sent} combined A4 HTML file(s)",
        f"• Items included: Rad {counts.get('radiology', 0)} · Lab {counts.get('lab', 0)} · Med Rep {counts.get('medical_reports', 0)} · IP Inv {counts.get('invoice_inpatient', 0)} · ER Inv {counts.get('invoice_er', 0)}",
    ]
    if fetch_errors:
        lines.append(f"⚠️ Partial fetch errors: {' | '.join(fetch_errors[:3])}")
    if delivery_errors:
        lines.append(f"⚠️ Delivery warnings: {' | '.join(delivery_errors[:3])}")
    lines.append('Tap "📄 Convert to PDF" below any file if you need an A4 PDF.')
    return "\n".join(lines)


def _hmis_post_callback(payload: dict[str, Any], post_fn: Optional[Any] = None) -> tuple[bool, str]:
    secret = (os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY") or SUPABASE_KEY or "").strip()
    if not secret:
        log("[HMIS Crawler] Missing SUPABASE_KEY; cannot sign callback.", level="warning")
        return False, "Missing SUPABASE_KEY"
    # Always send plain application/json (no Content-Encoding: gzip) so Vercel proxy & Express rawBody HMAC match 100%.
    # Compress large htmlContent inside JSON as htmlGzipBase64 (~15-20x smaller).
    outbound = dict(payload)
    if isinstance(outbound.get("htmlContent"), str) and len(outbound["htmlContent"].encode("utf-8")) > 64 * 1024:
        gz_bytes = gzip.compress(outbound["htmlContent"].encode("utf-8"))
        outbound["htmlGzipBase64"] = base64.b64encode(gz_bytes).decode("ascii")
        del outbound["htmlContent"]
    raw_body = json.dumps(outbound, ensure_ascii=False, separators=(",", ":"))
    raw_bytes = raw_body.encode("utf-8")
    ts_sec = int(time.time())
    sig = sign_vip_sync_events_payload(raw_body, ts_sec, secret)
    headers = {
        "Content-Type": "application/json",
        "X-VIP-Alert-Timestamp": str(ts_sec),
        "X-VIP-Alert-Signature": sig,
    }

    ordered_bases = _order_app_base_urls_by_health(get_app_base_urls())
    for idx, base in enumerate(ordered_bases):
        url = f"{base}/api/internal/hmis-crawler-callback"
        for attempt in range(2):
            try:
                active_poster = post_fn or _hmis_get_callback_session().post
                req_headers = headers if attempt == 0 else {**headers, "Connection": "close"}
                res = active_poster(url, data=raw_bytes, headers=req_headers, timeout=(8, 25))
                status = getattr(res, "status_code", 0)
                if 200 <= status < 300:
                    _APP_NODE_DISABLED_UNTIL.pop(base, None)
                    _APP_NODE_HEALTH_CACHE[base] = (time.time(), True, "hmis")
                    return True, ""
                body_preview = str(getattr(res, "text", ""))[:120]
                last_err = f"HTTP {status}: {body_preview}"
                now = time.time()
                if status == 402 or "DEPLOYMENT_DISABLED" in body_preview:
                    _APP_NODE_DISABLED_UNTIL[base] = now + _APP_NODE_DISABLED_COOLDOWN_SEC
                    _APP_NODE_HEALTH_CACHE[base] = (now, False, "disabled")
                    next_hint = f" Failing over to {ordered_bases[idx + 1]} (cooldown {int(_APP_NODE_DISABLED_COOLDOWN_SEC)}s)." if idx + 1 < len(ordered_bases) else ""
                    log(f"[HMIS Crawler] Callback {url} {last_err}.{next_hint}", level="warning")
                else:
                    _APP_NODE_HEALTH_CACHE[base] = (now, False, "error")
                    log(f"[HMIS Crawler] Callback {url} {last_err}", level="warning")
                break
            except Exception as exc:
                last_err = str(exc)[:120]
                if post_fn is None:
                    global _hmis_callback_session
                    with _hmis_lock:
                        _hmis_callback_session = None
                if attempt == 0:
                    log(f"[HMIS Crawler] Callback {url} transient error ({type(exc).__name__}); retrying on fresh socket...", level="warning")
                    continue
                _APP_NODE_HEALTH_CACHE[base] = (time.time(), False, "error")
                log(f"[HMIS Crawler] Callback {url} error: {exc}", level="warning")
    return False, last_err


def _hmis_execute_fetch(
    session_id: str,
    chat_id: str,
    patient: dict[str, Any],
    episodes: list[dict[str, Any]],
    selected: set[str],
    date_mode: str,
    target_date: Optional[str],
    invoice_mode: str,
    status_msg_id: Any = None,
) -> None:
    """Fetches selected HMIS categories in parallel (with RAM cache reuse) and streams each HTML file immediately."""
    from concurrent.futures import ThreadPoolExecutor

    pguid = str(patient.get("patientGuid") or "").strip()
    pname = str(patient.get("name") or "Patient").strip()
    mrn = str(patient.get("mrn") or "UnknownMRN").strip()
    q_from, q_to = hmis_resolve_date_bounds(date_mode, target_date)
    logo_uri = _hmis_fetch_logo_data_uri()
    slug = hmis_sanitize_filename(f"{pname}_{mrn}", max_len=45)

    files_sent = 0
    delivery_errors: list[str] = []
    fetch_errors: list[str] = []
    fetch_err_lock = threading.Lock()
    fetch_started_at = time.time()

    def _record_fetch_error(label: str, exc: Exception) -> None:
        msg = f"{label}: {str(exc)[:140]}"
        log(f"[HMIS Fetch] {msg}", level="warning")
        with fetch_err_lock:
            fetch_errors.append(msg)

    def _send_category(file_prefix: str, cat_label: str, secs: list[tuple[str, str]]) -> None:
        nonlocal files_sent
        if not secs:
            return
        fname = f"{file_prefix}_{slug}.html"
        caption = f"{cat_label} ({len(secs)} item(s)) — {pname} ({mrn})"
        combined_html = hmis_combine_category_html(
            f"{cat_label} - {pname}", cat_label, pname, mrn, secs
        )
        # Prefer direct Bridge -> Telegram delivery (0 Vercel calls & faster upload); auto-fallback to Vercel
        if _hmis_get_tg_token():
            ok_direct, err_direct = _hmis_send_telegram_document_direct(
                chat_id=chat_id,
                file_name=fname,
                caption=caption,
                html_content=combined_html,
            )
            if ok_direct:
                files_sent += 1
                return
            log(f"[HMIS Direct TG] Fallback to Vercel callback for {cat_label}: {err_direct}", level="warning")
        ok, err_msg = _hmis_post_callback({
            "event": "document",
            "sessionId": session_id,
            "chatId": chat_id,
            "fileName": fname,
            "category": cat_label,
            "caption": caption,
            "htmlContent": combined_html,
        })
        if ok:
            files_sent += 1
        else:
            delivery_errors.append(f"{cat_label}: {err_msg}")

    def _get_cached_or_fetch(rel_path: str, params: dict[str, Any], timeout: int) -> Any:
        key = (rel_path, tuple(sorted(params.items())))
        hit, val = _hmis_cache_get(key)
        if hit:
            return val
        val = _hmis_get_json(rel_path, params=params, timeout=timeout)
        _hmis_cache_set(key, val)
        return val

    # 1. Gather per-episode patient info & cached master payloads in parallel
    ep_items: list[dict[str, Any]] = []
    for ep in episodes:
        vid = str(ep.get("visitGuid") or ep.get("VisitGUID") or ep.get("PatientAdmissionGUID") or "").strip()
        cid = str(ep.get("conditionGuid") or ep.get("ConditionGUID") or "").strip()
        ep_type_low = str(ep.get("type") or ep.get("AdmissionTypeGUID") or "").lower()
        ep_date = hmis_extract_iso_date(ep.get("date") or ep.get("CreatedAtDate"))
        ep_items.append({"vid": vid, "cid": cid, "type_low": ep_type_low, "ep_date": ep_date, "pinfo": dict(patient), "sheets": [], "orders": {}, "inv_hdr": None})

    want_med = "medical_reports" in selected
    want_rad = "radiology" in selected
    want_lab = "lab" in selected
    want_any_ip = "invoice_inpatient" in selected
    want_any_er = "invoice_er" in selected

    with ThreadPoolExecutor(max_workers=HMIS_CRAWLER_MAX_WORKERS) as pool:
        def _load_pinfo(item: dict[str, Any]) -> None:
            try:
                res = _get_cached_or_fetch("MedicalModuleFinal/api/PhysicianPortal/GetPatientInfoBy", {"pid": pguid, "episodeGUID": item["vid"]}, 30)
                if isinstance(res, dict):
                    item["pinfo"] = res
            except Exception:
                pass

        def _load_sheets(item: dict[str, Any]) -> None:
            try:
                res = _get_cached_or_fetch("MedicalModuleFinal/api/PhysicianPortal/GetClinicalSheets", {"from": q_from, "to": q_to, "episode": item["vid"], "conditionGUID": item["cid"]}, 45)
                if isinstance(res, list):
                    item["sheets"] = res
            except Exception as exc:
                _record_fetch_error("Medical Reports", exc)

        def _load_orders(item: dict[str, Any]) -> None:
            try:
                res = _get_cached_or_fetch("MedicalModuleFinal/api/PhysicianPortal/GetMedicalOrdersMaster", {"patienId": pguid, "condition": item["cid"], "episodeGUID": item["vid"], "datefrom": q_from, "dateTo": q_to}, 60)
                if isinstance(res, dict):
                    item["orders"] = res
            except Exception as exc:
                _record_fetch_error("Lab/Radiology Orders", exc)

        def _load_inv(item: dict[str, Any]) -> None:
            try:
                item["inv_hdr"] = _get_cached_or_fetch("BillingModuleHeaderOnly/api/PatientInvoice/GetPatientInvoiceHeaderIfExists", {"admissionGUID": item["vid"]}, 90)
            except Exception as exc:
                item["inv_hdr"] = None
                _record_fetch_error(f"Invoice ({item['vid'][:8]})", exc)

        futs = []
        for item in ep_items:
            futs.append(pool.submit(_load_pinfo, item))
            if want_med:
                futs.append(pool.submit(_load_sheets, item))
            if want_rad or want_lab:
                futs.append(pool.submit(_load_orders, item))
            want_ep_inv = (want_any_ip and "inpatient" in item["type_low"]) or (want_any_er and ("emergency" in item["type_low"] or item["type_low"] == "er"))
            if want_ep_inv and item["vid"]:
                futs.append(pool.submit(_load_inv, item))
        for f in futs:
            f.result()

        # 2. Stream INVOICES immediately (usually 0 HMIS calls from Preview cache!)
        inv_ip_sections: list[tuple[str, str]] = []
        inv_er_sections: list[tuple[str, str]] = []
        seen_inv: set[str] = set()
        for item in ep_items:
            vid = item["vid"]
            inv_hdr = item["inv_hdr"]
            want_ip = want_any_ip and "inpatient" in item["type_low"]
            want_er = want_any_er and ("emergency" in item["type_low"] or item["type_low"] == "er")
            if not (want_ip or want_er) or not vid or vid in seen_inv:
                continue
            if not (isinstance(inv_hdr, dict) and (inv_hdr.get("PatientInvoiceGUID") or inv_hdr.get("InvoiceDetails"))):
                continue
            inv_kind = "inpatient" if want_ip else "er"
            all_lines = [ln for ln in (inv_hdr.get("InvoiceDetails") or []) if isinstance(ln, dict) and not ln.get("IsRemoved")]
            date_note = ""
            if date_mode != "all":
                day_lines = [ln for ln in all_lines if hmis_matches_date_filter(ln.get("LineDate") or ln.get("CreationDateTime"), date_mode, target_date)]
                hdr_match = (
                    hmis_matches_date_filter(inv_hdr.get("DateFrom"), date_mode, target_date)
                    or hmis_matches_date_filter(inv_hdr.get("CloseDate"), date_mode, target_date)
                    or hmis_matches_date_filter(item["ep_date"], date_mode, target_date)
                )
                if day_lines:
                    render_lines = day_lines
                    date_note = f"Filtered to {len(day_lines)} of {len(all_lines)} line items for selected date range."
                elif hdr_match:
                    render_lines = all_lines
                else:
                    continue
            else:
                render_lines = all_lines
            seen_inv.add(vid)
            inv_date = hmis_extract_iso_date(inv_hdr.get("DateFrom")) or item["ep_date"]
            inv_code_str = str(inv_hdr.get("PatientInvoiceCode") or vid[:8])
            target_list = inv_ip_sections if inv_kind == "inpatient" else inv_er_sections
            if invoice_mode == "summarized":
                target_list.append((f"{inv_date} — Summarized Invoice {inv_code_str}", _hmis_build_invoice_summarized_section(logo_uri, item["pinfo"], inv_kind, inv_hdr, render_lines, date_note=date_note)))
            elif invoice_mode == "both":
                target_list.append((f"{inv_date} — Summarized Invoice {inv_code_str}", _hmis_build_invoice_summarized_section(logo_uri, item["pinfo"], inv_kind, inv_hdr, render_lines, date_note=date_note)))
                target_list.append((f"{inv_date} — Detailed Date Invoice {inv_code_str}", _hmis_build_invoice_section(logo_uri, item["pinfo"], inv_kind, inv_hdr, render_lines, date_note=date_note)))
            else:
                target_list.append((f"{inv_date} — Detailed Date Invoice {inv_code_str}", _hmis_build_invoice_section(logo_uri, item["pinfo"], inv_kind, inv_hdr, render_lines, date_note=date_note)))
        _send_category("Inpatient_Invoice", "Inpatient Invoice", inv_ip_sections)
        _send_category("ER_Invoice", "ER Invoice", inv_er_sections)

        # 3. Stream RADIOLOGY immediately (0 HMIS calls from Preview cache!)
        rad_sections: list[tuple[str, str]] = []
        if want_rad:
            seen_rad: set[str] = set()
            for item in ep_items:
                orders = item["orders"]
                rad_orders = sorted(
                    [o for o in (orders.get("RadOrders") or []) if isinstance(o, dict)],
                    key=lambda o: (str(o.get("CreationDatetime") or ""), int(o.get("SeqID") or 0)),
                )
                for ro in rad_orders:
                    rid = str(ro.get("PatientMIOrderDetailGUID") or ro.get("SeqID") or "").strip()
                    if (rid and rid in seen_rad) or not hmis_matches_date_filter(ro.get("CreationDatetime"), date_mode, target_date):
                        continue
                    raw_rep = (ro.get("ReportHTML") or "").strip() or (ro.get("Report") or "").strip()
                    if not raw_rep:
                        continue
                    if rid:
                        seen_rad.add(rid)
                    inv_name, note = _hmis_split_investigation_label(ro.get("MIInvestigationName") or "")
                    lbl = f"{hmis_extract_iso_date(ro.get('CreationDatetime'))} — {inv_name}"
                    rad_sections.append((lbl, _hmis_build_rad_section(logo_uri, item["pinfo"], ro, inv_name, note, _hmis_clean_rad_html(raw_rep))))
        _send_category("Radiology", "Radiology Reports", rad_sections)

        # 4. Fetch & stream MEDICAL REPORTS in parallel
        med_sections: list[tuple[str, str]] = []
        if want_med:
            seen_med: set[str] = set()
            med_tasks: list[tuple[dict[str, Any], dict[str, Any], str, Any]] = []
            for item in ep_items:
                med_sheets = sorted(
                    [s for s in item["sheets"] if _hmis_is_medical_report_sheet(s)],
                    key=lambda x: str(x.get("CreationDate") or ""),
                )
                for sh in med_sheets:
                    sh_id = str(sh.get("ID") or "").strip()
                    sh_dt = sh.get("CreationDate") or sh.get("DateOnly")
                    if not sh_id or sh_id in seen_med or not hmis_matches_date_filter(sh_dt, date_mode, target_date):
                        continue
                    seen_med.add(sh_id)
                    med_tasks.append((item["pinfo"], sh, sh_id, sh_dt))

            def _fetch_sheet(task: tuple[dict[str, Any], dict[str, Any], str, Any]) -> Optional[tuple[str, str]]:
                pinfo_t, sh_t, sh_id_t, sh_dt_t = task
                try:
                    full_sh = _get_cached_or_fetch("ClinicalSheets/api/JsonClinicalSheets/GetSheetByID", {"sheetid": sh_id_t}, 30) or {}
                    lbl = f"{hmis_extract_iso_date(sh_dt_t)} — {sh_t.get('Title') or 'Medical Report'}"
                    return (lbl, _hmis_build_med_report_section(logo_uri, pinfo_t, sh_t, full_sh))
                except Exception:
                    return None

            for res in pool.map(_fetch_sheet, med_tasks):
                if res is not None:
                    med_sections.append(res)
        _send_category("Medical_Reports", "Medical Reports", med_sections)

        # 5. Fetch & stream LAB ORDERS in parallel — grouped with ONE addresograph / separator per day
        lab_sections: list[tuple[str, str]] = []
        lab_order_count = 0
        if want_lab:
            seen_lab: set[str] = set()
            lab_tasks: list[tuple[dict[str, Any], str, dict[str, Any]]] = []
            for item in ep_items:
                lab_groups: OrderedDict[str, dict[str, Any]] = OrderedDict()
                for lo in sorted([o for o in (item["orders"].get("LabOrders") or []) if isinstance(o, dict)], key=lambda x: str(x.get("CreationDatetime") or "")):
                    lg = str(lo.get("PatientLabOrderGUID") or "").strip()
                    if not lg or lg in seen_lab or not hmis_matches_date_filter(lo.get("CreationDatetime"), date_mode, target_date):
                        continue
                    lab_groups.setdefault(lg, lo)
                for lg, lo_meta in lab_groups.items():
                    seen_lab.add(lg)
                    lab_tasks.append((item["pinfo"], lg, lo_meta))

            def _fetch_lab(task: tuple[dict[str, Any], str, dict[str, Any]]) -> Optional[dict[str, Any]]:
                pinfo_t, lg_t, lo_meta_t = task
                try:
                    details = _get_cached_or_fetch("LaboratoryModule/api/LabResult/GetLabResultPrintDetails", {"LabOrderGUID": lg_t, "LabInvestigationGUID": ""}, 45) or []
                    valid = [d for d in details if isinstance(d, dict) and str(d.get("Value") or "").strip() != ""] if isinstance(details, list) else []
                    if not valid:
                        return None
                    master_info = dict(lo_meta_t)
                    try:
                        m_res = _get_cached_or_fetch("LaboratoryModule/api/LabResult/GetLabResultPrintMaster", {"LabOrderGUID": lg_t}, 30)
                        if isinstance(m_res, list) and m_res and isinstance(m_res[0], dict):
                            master_info.update(m_res[0])
                        elif isinstance(m_res, dict):
                            master_info.update(m_res)
                    except Exception:
                        pass
                    sort_dt = str(master_info.get("CreationDatetime") or lo_meta_t.get("CreationDatetime") or "")
                    day_iso = hmis_extract_iso_date(sort_dt) or "undated"
                    return {
                        "day_iso": day_iso,
                        "sort_dt": sort_dt,
                        "pinfo": pinfo_t,
                        "lab_order_guid": lg_t,
                        "master_info": master_info,
                        "details": valid,
                    }
                except Exception:
                    return None

            fetched_labs: list[dict[str, Any]] = []
            for res in pool.map(_fetch_lab, lab_tasks):
                if res is not None:
                    fetched_labs.append(res)
            lab_order_count = len(fetched_labs)
            for day_iso, day_orders in hmis_group_lab_orders_by_day(fetched_labs).items():
                first_pinfo = day_orders[0].get("pinfo") or patient
                inv_names: list[str] = []
                for o in day_orders:
                    for row in o.get("details") or []:
                        nm = str(row.get("InvestigationName") or "").strip()
                        if nm and nm not in inv_names:
                            inv_names.append(nm)
                preview = ", ".join(inv_names[:3]) + (f" (+{len(inv_names) - 3})" if len(inv_names) > 3 else "")
                ow = "Order" if len(day_orders) == 1 else "Orders"
                lbl = f"{day_iso} — {len(day_orders)} {ow}: {preview}" if preview else f"{day_iso} — {len(day_orders)} {ow}"
                lab_sections.append((lbl, _hmis_build_daily_lab_section(logo_uri, first_pinfo, day_iso, day_orders)))
        _send_category("Lab_Orders", "Laboratory Reports", lab_sections)

    elapsed_s = time.time() - fetch_started_at
    log(
        f"[HMIS Fetch] Done for {pname} ({mrn}) in {elapsed_s:.1f}s | "
        f"filesSent={files_sent} | fetchErrors={len(fetch_errors)} | deliveryErrors={len(delivery_errors)}"
    )
    counts_out = {
        "medical_reports": len(med_sections),
        "radiology": len(rad_sections),
        "lab": lab_order_count,
        "invoice_inpatient": len(inv_ip_sections),
        "invoice_er": len(inv_er_sections),
    }
    if _hmis_get_tg_token():
        complete_text = _hmis_format_complete_text(
            pname, mrn, files_sent, counts_out, fetch_errors, delivery_errors
        )
        ok_direct, err_direct = _hmis_edit_or_send_telegram_text_direct(
            chat_id=chat_id,
            text=complete_text,
            status_msg_id=status_msg_id,
        )
        if ok_direct:
            return
        log(f"[HMIS Direct TG] Fallback complete callback to Vercel: {err_direct}", level="warning")
    _hmis_post_callback({
        "event": "complete",
        "sessionId": session_id,
        "chatId": chat_id,
        "statusMessageId": status_msg_id,
        "patientName": pname,
        "mrn": mrn,
        "filesSent": files_sent,
        "fetchErrors": fetch_errors,
        "deliveryErrors": delivery_errors,
        "counts": counts_out,
    })


_HMIS_ER_TOKEN_RE: Final = re.compile(r"(?:\ber\b|emergency|observation|triage|طوارئ)", re.IGNORECASE)


def _hmis_is_er_case(structure: Any = "", bed: Any = "", visit_type: Any = "") -> bool:
    """Returns True if a patient's structure, bed, or visit type indicates Emergency (ER)."""
    combined = f"{structure or ''} {bed or ''} {visit_type or ''}".strip()
    return bool(combined and _HMIS_ER_TOKEN_RE.search(combined))


def hmis_list_nurse_discharge_cases(search: str = "") -> list[dict[str, Any]]:
    """Lists live Nurse Portal MedicalDischarge & FinancialDischarge cases (excluding companion beds)."""
    _tok, uid = _hmis_get_token_info(force_refresh=False)
    beds = _hmis_get_json(
        "NursingModule/api/Inpatient/GetHospitalStructure_Nurse_Modified",
        params={
            "patientSearch": "",
            "roomSearch": "",
            "empGUID": uid,
            "MedicalEntity": HMIS_MEDICAL_ENTITY,
        },
        timeout=45,
    )
    q = hmis_normalize_digits(search).lower()
    out: list[dict[str, Any]] = []
    for b in beds if isinstance(beds, list) else []:
        if not isinstance(b, dict):
            continue
        status = str(b.get("AdmissionStatus") or "").strip()
        if status not in ("MedicalDischarge", "FinancialDischarge"):
            continue
        bed_name = str(b.get("BedName_EN") or "").strip()
        if b.get("IsForCompanion") is True or b.get("CompanionGUID") or is_companion_bed(bed_name):
            continue
        name_ar = str(b.get("EnglishFullName") or b.get("ArabicFullName") or "").strip()
        name_en = str(b.get("ArabicFullName") or "").strip()
        mrn = str(b.get("PatientBarcode") or b.get("PatientID") or "").strip()
        structure = str(b.get("FloorStructureName_EN") or "").strip()
        if q:
            haystack = " ".join([bed_name, structure, mrn, hmis_normalize_mrn_core(mrn), name_ar, name_en]).lower()
            if q not in haystack and hmis_normalize_mrn_core(q) not in hmis_normalize_mrn_core(mrn):
                continue
        has_req_raw = b.get("HasDischargeRequest")
        has_req = has_req_raw is True or str(has_req_raw or "").strip().upper() == "TRUE"
        out.append({
            "episodeGuid": str(b.get("EpisodeGUID") or b.get("PatientAdmissionGUID") or "").strip(),
            "bedGuid": str(b.get("BedGUID") or "").strip(),
            "patientGuid": str(b.get("PatientGUID") or "").strip(),
            "mrn": mrn,
            "name": name_ar,
            "nameEn": name_en,
            "bed": bed_name,
            "structure": structure,
            "isEr": _hmis_is_er_case(structure, bed_name, b.get("VisitTypeGUID") or b.get("EpisodeTypeGUID") or ""),
            "admissionStatus": status,
            "hasDischargeRequest": has_req,
            "admissionDate": str(b.get("AdmissionDate") or "").strip(),
        })
    out.sort(key=lambda x: (0 if x["admissionStatus"] == "FinancialDischarge" else 1, x["bed"].lower()))
    return out


_HMIS_DISCHARGE_LABELS: Final[dict[str, str]] = {
    "cancel_medical": "Cancel Medical Discharge",
    "cancel_financial": "Cancel Financial Discharge",
    "physical_discharge": "Physical Discharge",
}


def hmis_execute_nurse_discharge_action(
    case: dict[str, Any],
    action: str,
    requested_by: str = "",
) -> dict[str, Any]:
    """Executes Cancel Medical / Cancel Financial / Physical Discharge via exact Nurse Portal endpoints (skips patient SMS)."""
    act = str(action or "").strip().lower()
    ep_guid = str(case.get("episodeGuid") or "").strip()
    bed_guid = str(case.get("bedGuid") or "").strip()
    pat_guid = str(case.get("patientGuid") or "").strip()
    mrn = str(case.get("mrn") or "N/A").strip()
    bed = str(case.get("bed") or "N/A").strip()
    pname = str(case.get("name") or case.get("nameEn") or mrn).strip()
    label = _HMIS_DISCHARGE_LABELS.get(act, act)

    if act not in _HMIS_DISCHARGE_LABELS:
        return {"ok": False, "dryRun": False, "action": act, "actionLabel": label, "patientName": pname, "mrn": mrn, "bed": bed, "message": f"Unsupported action: {act}"}
    if not ep_guid:
        return {"ok": False, "dryRun": False, "action": act, "actionLabel": label, "patientName": pname, "mrn": mrn, "bed": bed, "message": "Missing episodeGUID for selected patient."}
    if act == "physical_discharge" and (not bed_guid or not pat_guid):
        return {"ok": False, "dryRun": False, "action": act, "actionLabel": label, "patientName": pname, "mrn": mrn, "bed": bed, "message": "Missing bedGUID or patientGUID for Physical Discharge."}

    log(f"[HMIS Discharge] Requested by chat={requested_by} | action={act} | mrn={mrn} | bed={bed} | ep={ep_guid} | dry_run={HMIS_DISCHARGE_ACTIONS_DRY_RUN}")
    if HMIS_DISCHARGE_ACTIONS_DRY_RUN:
        msg = f"[DRY-RUN] Would execute {label} for {pname} (Bed {bed}, MRN {mrn}). No HMIS write performed."
        return {"ok": True, "dryRun": True, "action": act, "actionLabel": label, "patientName": pname, "mrn": mrn, "bed": bed, "message": msg}

    try:
        _tok, uid = _hmis_get_token_info(force_refresh=False)
        if act == "cancel_medical":
            _hmis_get_json(
                "NursingModule/api/Inpatient/CancelMedicalOrders",
                params={"episodeGUID": ep_guid, "employeeID": uid},
                timeout=30,
            )
            msg = "Medical Discharge Order Canceled Successfully."
        elif act == "cancel_financial":
            res = _hmis_get_json(
                "NursingModule/api/Inpatient/CancelFinancialOrders",
                params={"episodeGUID": ep_guid, "employeeID": uid, "patientGUID": pat_guid},
                timeout=30,
            )
            msg = (
                "Financial Discharge Order Canceled Successfully."
                if res is True
                else "Financial Discharge Cancel Request Sent Successfully."
            )
        else:
            # Physical Discharge — updates bed to VacantDirty & closes episode ONLY (skips PhysicalDischargeSMS)
            _hmis_post_json(
                "NursingModule/api/Inpatient/ApplyStatusWithPatient_NursePortal",
                {
                    "Name": uid,
                    "ValueString": ep_guid,
                    "ValueString5": "CloseEpisode",
                    "ID": bed_guid,
                    "ValueString4": "PhysicalDischarge",
                    "Code": "VacantDirty",
                    "ValueString2": pat_guid,
                },
                timeout=30,
            )
            msg = "Physical Discharge completed (bed marked VacantDirty, episode closed, no patient SMS sent)."

        log(f"[HMIS Discharge] SUCCESS | action={act} | mrn={mrn} | bed={bed} | {msg}")
        return {"ok": True, "dryRun": False, "action": act, "actionLabel": label, "patientName": pname, "mrn": mrn, "bed": bed, "message": msg}
    except Exception as exc:
        err_msg = str(exc)[:220]
        if act == "physical_discharge" and ("400" in err_msg or "500" in err_msg):
            err_msg = f"Unable to discharge (patient invoice may still be open): {err_msg}"
        log(f"[HMIS Discharge] FAILED | action={act} | mrn={mrn} | bed={bed} | {err_msg}", level="warning")
        return {"ok": False, "dryRun": False, "action": act, "actionLabel": label, "patientName": pname, "mrn": mrn, "bed": bed, "message": err_msg}


def hmis_execute_nurse_discharge_batch(
    cases: list[dict[str, Any]],
    action: str,
    requested_by: str = "",
) -> dict[str, Any]:
    """Executes a Nurse Discharge action across multiple selected patients (respects HMIS_DISCHARGE_ACTIONS_DRY_RUN)."""
    t0 = time.monotonic()
    act = str(action or "").strip().lower()
    label = _HMIS_DISCHARGE_LABELS.get(act, act)
    results: list[dict[str, Any]] = []
    ok_count = 0
    fail_count = 0
    for c in cases if isinstance(cases, list) else []:
        if not isinstance(c, dict):
            continue
        r = hmis_execute_nurse_discharge_action(c, act, requested_by=requested_by)
        results.append(r)
        if r.get("ok"):
            ok_count += 1
        else:
            fail_count += 1
    elapsed_ms = int((time.monotonic() - t0) * 1000)
    return {
        "ok": fail_count == 0 and ok_count > 0,
        "dryRun": HMIS_DISCHARGE_ACTIONS_DRY_RUN,
        "action": act,
        "actionLabel": label,
        "total": len(results),
        "okCount": ok_count,
        "failCount": fail_count,
        "elapsedMs": elapsed_ms,
        "results": results,
    }


def hmis_list_nurse_inpatients(search: str = "") -> list[dict[str, Any]]:
    """Lists active occupied inpatient beds from Nurse Portal (excluding companion beds) for Doctor Call."""
    _tok, uid = _hmis_get_token_info(force_refresh=False)
    beds = _hmis_get_json(
        "NursingModule/api/Inpatient/GetHospitalStructure_Nurse_Modified",
        params={
            "patientSearch": "",
            "roomSearch": "",
            "empGUID": uid,
            "MedicalEntity": HMIS_MEDICAL_ENTITY,
        },
        timeout=45,
    )
    phys_map: dict[str, str] = {}
    try:
        phys_list = _hmis_get_json_cached("NursingModule/api/Inpatient/GetPhysicians", timeout=25)
        for p in phys_list if isinstance(phys_list, list) else []:
            if isinstance(p, dict):
                pid = str(p.get("ID") or p.get("PhysicianGUID") or "").strip().lower()
                pname = str(p.get("Name") or p.get("EnglishFullName") or "").strip()
                if pid and pname:
                    phys_map[pid] = pname
    except Exception:
        pass

    q = hmis_normalize_digits(search).lower()
    out: list[dict[str, Any]] = []
    for b in beds if isinstance(beds, list) else []:
        if not isinstance(b, dict):
            continue
        ep_guid = str(b.get("PatientAdmissionGUID") or b.get("EpisodeGUID") or "").strip()
        pat_guid = str(b.get("PatientGUID") or "").strip()
        if not ep_guid or not pat_guid:
            continue
        bed_name = str(b.get("BedName_EN") or "").strip()
        if b.get("IsForCompanion") is True or b.get("CompanionGUID") or is_companion_bed(bed_name):
            continue
        name_ar = str(b.get("EnglishFullName") or b.get("ArabicFullName") or "").strip()
        name_en = str(b.get("ArabicFullName") or "").strip()
        mrn = str(b.get("PatientBarcode") or b.get("PatientID") or "").strip()
        structure = str(b.get("FloorStructureName_EN") or "").strip()
        floor_guid = str(b.get("FloorGUID") or "").strip()
        floor_name = str(b.get("FloorName_EN") or b.get("FloorName") or "").strip()
        fs_guid = str(b.get("FloorStructureGUID") or "").strip()
        adm_phys_id = str(b.get("AdmittingPhysicianGUID") or "").strip().lower()
        adm_phys = phys_map.get(adm_phys_id) or str(b.get("AdmittingPhysicianName") or b.get("PhysicianName") or "").strip()
        if q:
            haystack = " ".join([bed_name, structure, mrn, hmis_normalize_mrn_core(mrn), name_ar, name_en, adm_phys]).lower()
            if q not in haystack and hmis_normalize_mrn_core(q) not in hmis_normalize_mrn_core(mrn):
                continue
        out.append({
            "episodeGuid": ep_guid,
            "bedGuid": str(b.get("BedGUID") or "").strip(),
            "patientGuid": pat_guid,
            "floorGuid": floor_guid,
            "floorName": floor_name,
            "floorStructureGuid": fs_guid,
            "mrn": mrn,
            "name": name_ar,
            "nameEn": name_en,
            "bed": bed_name,
            "structure": structure,
            "isEr": _hmis_is_er_case(structure, bed_name, b.get("VisitTypeGUID") or b.get("EpisodeTypeGUID") or ""),
            "admittingPhysician": adm_phys,
            "admissionStatus": str(b.get("AdmissionStatus") or "").strip(),
            "admissionDate": str(b.get("AdmissionDate") or "").strip(),
        })
    out.sort(key=lambda x: x["bed"].lower())
    return out


def hmis_list_doctor_call_groups() -> list[dict[str, Any]]:
    """Fetches active DoctorCall specialty groups from TicketingModule/api/Feedback/GetItemgroups."""
    groups = _hmis_get_json_cached("TicketingModule/api/Feedback/GetItemgroups", timeout=30)
    out: list[dict[str, Any]] = []
    for g in groups if isinstance(groups, list) else []:
        if not isinstance(g, dict):
            continue
        if str(g.get("ParentGroupGUID") or "").strip().lower() != "doctorcall":
            continue
        status = str(g.get("StatusGUID") or "Active").strip().lower()
        if status and status != "active":
            continue
        gid = str(g.get("GroupGUID") or "").strip()
        name = str(g.get("FLGroupName") or g.get("SLGroupName") or g.get("GroupCode") or "").strip()
        if gid and name:
            out.append({
                "groupGuid": gid,
                "name": name,
                "code": str(g.get("GroupCode") or "").strip(),
            })
    out.sort(key=lambda x: x["name"].lower())
    return out


def hmis_list_recent_doctor_calls(days: int = 2) -> list[dict[str, Any]]:
    """Lists recent DoctorCall tickets from TicketingModule/api/Feedback/GetCasesBy."""
    now_c = get_cairo_now()
    dt_from = (now_c - datetime.timedelta(days=max(1, days))).strftime("%Y-%m-%d")
    dt_to = (now_c + datetime.timedelta(days=1)).strftime("%Y-%m-%d")
    rows = _hmis_get_json(
        "TicketingModule/api/Feedback/GetCasesBy",
        params={"id": 0, "from": dt_from, "to": dt_to, "status": "", "sourceType": "IT"},
        timeout=30,
    )
    out: list[dict[str, Any]] = []
    for r in rows if isinstance(rows, list) else []:
        if not isinstance(r, dict):
            continue
        cat = str(r.get("FeedbackCategory") or r.get("FeedbackCategoryGUID") or "").strip()
        if cat.lower() != "doctorcall":
            continue
        out.append({
            "feedbackGuid": str(r.get("FeedbackGUID") or "").strip(),
            "ticketNo": str(r.get("SeqID") or r.get("TicketNumber") or r.get("Code") or "").strip(),
            "status": str(r.get("Status") or r.get("FeedbackStatus") or "Open").strip(),
            "groupName": str(r.get("ItemGroupName") or r.get("FLGroupName") or "").strip(),
            "location": str(r.get("LocationName") or r.get("FloorStructureName_EN") or "").strip(),
            "createdBy": str(r.get("CreatedByName") or r.get("CreatedBy") or "").strip(),
            "date": str(r.get("FeedbackDate") or r.get("CreationDate") or "").strip(),
            "content": str(r.get("FeedbackContent") or "").strip()[:240],
        })
    out.sort(key=lambda x: x.get("date") or "", reverse=True)
    return out[:15]


def hmis_execute_doctor_call(
    case: dict[str, Any],
    group: Optional[dict[str, Any]] = None,
    note: str = "",
    feedback_type: str = "Request",
    requested_by: str = "",
) -> dict[str, Any]:
    """Creates a Nursing Portal System Doctor Call via TicketingModule/api/Feedback/SaveTicket (+ Dr.Call.His WhatsApp)."""
    import uuid

    ep_guid = str(case.get("episodeGuid") or "").strip()
    bed_guid = str(case.get("bedGuid") or "").strip()
    fs_guid = str(case.get("floorStructureGuid") or "").strip()
    mrn = str(case.get("mrn") or "N/A").strip()
    bed = str(case.get("bed") or "N/A").strip()
    pname = str(case.get("name") or case.get("nameEn") or mrn).strip()
    adm_phys = str(case.get("admittingPhysician") or "").strip()
    structure = str(case.get("structure") or "").strip()
    floor_name = str(case.get("floorName") or "").strip()
    grp_guid = str((group or {}).get("groupGuid") or "").strip() or None
    grp_name = str((group or {}).get("name") or "General").strip()
    clean_note = str(note or "").strip()
    fb_type = "Problem" if str(feedback_type or "").strip().lower() == "problem" else "Request"

    if not ep_guid or not fs_guid:
        return {
            "ok": False,
            "dryRun": False,
            "patientName": pname,
            "mrn": mrn,
            "bed": bed,
            "groupName": grp_name,
            "message": "Missing episodeGUID or floorStructureGUID for selected patient.",
        }

    hidden_summary = (
        f"Patient Barcode: {mrn}\r"
        f"Patient Name: {pname}\r"
        f"Admitting Phys: {adm_phys}\r"
        f"Bed: {bed}\r"
    )
    final_content = hidden_summary.rstrip() + (f"\r\n{clean_note}" if clean_note else "")

    log(
        f"[HMIS DoctorCall] Requested by chat={requested_by} | mrn={mrn} | bed={bed} | "
        f"group={grp_name} | ep={ep_guid} | dry_run={HMIS_DOCTOR_CALL_DRY_RUN}"
    )
    if HMIS_DOCTOR_CALL_DRY_RUN:
        msg = f"[DRY-RUN] Would submit Doctor Call ({grp_name}) for {pname} (Bed {bed}, MRN {mrn}). No HMIS write or WhatsApp sent."
        return {
            "ok": True,
            "dryRun": True,
            "patientName": pname,
            "mrn": mrn,
            "bed": bed,
            "groupName": grp_name,
            "message": msg,
        }

    try:
        _tok, uid = _hmis_get_token_info(force_refresh=False)
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
        ticket_info = {
            "CreatedByGUID": uid,
            "FeedbackCategoryGUID": "DoctorCall",
            "FeedbackContent": final_content,
            "FeedbackDate": now_iso,
            "FeedbackGUID": str(uuid.uuid4()),
            "FeedbackTypeGUID": fb_type,
            "FeedbackSource": "IT",
            "ItemGUID": None,
            "ItemGroupGUID": grp_guid,
            "LocationGUID": fs_guid,
            "ModuleID": ep_guid,
            "ScreenID": bed_guid or None,
        }
        _hmis_post_json("TicketingModule/api/Feedback/SaveTicket", ticket_info, timeout=30)

        wa_note = ""
        if HMIS_DOCTOR_CALL_SEND_WHATSAPP and HMIS_DOCTOR_CALL_WHATSAPP_URL:
            try:
                now_local = get_cairo_now().strftime("%m/%d/%Y, %I:%M:%S %p")
                wa_msg = (
                    f"Type: {fb_type}\r\n\r\n"
                    f"Category: DoctorCall\r\n\r\n"
                    f"Group: {grp_name}\r\n\r\n"
                    f"By: Telegram Admin\r\n\r\n"
                    f"Date: {now_local}\r\n\r\n"
                    f"Location: {floor_name}\r\n\r\n"
                    f"Sub.Location: {structure}\r\n\r\n"
                    f"\r\n{final_content.replace(chr(10), chr(13)).replace(chr(13), chr(13) + chr(10))}"
                )
                sess = _hmis_get_http_session()
                wa_res = sess.post(
                    HMIS_DOCTOR_CALL_WHATSAPP_URL,
                    json={"ToPhone": "Dr.Call.His", "Message": wa_msg},
                    timeout=10,
                )
                wa_note = " + Dr.Call.His WhatsApp sent." if 200 <= wa_res.status_code < 300 else f" (WhatsApp HTTP {wa_res.status_code})"
            except Exception as wa_exc:
                wa_note = f" (WhatsApp warn: {type(wa_exc).__name__})"

        msg = f"Doctor Call ({grp_name}) submitted to HMIS successfully.{wa_note}"
        log(f"[HMIS DoctorCall] SUCCESS | mrn={mrn} | bed={bed} | group={grp_name} | {msg}")
        return {
            "ok": True,
            "dryRun": False,
            "patientName": pname,
            "mrn": mrn,
            "bed": bed,
            "groupName": grp_name,
            "message": msg,
        }
    except Exception as exc:
        err_msg = str(exc)[:220]
        log(f"[HMIS DoctorCall] FAILED | mrn={mrn} | bed={bed} | group={grp_name} | {err_msg}", level="warning")
        return {
            "ok": False,
            "dryRun": False,
            "patientName": pname,
            "mrn": mrn,
            "bed": bed,
            "groupName": grp_name,
            "message": err_msg,
        }


def hmis_pp_list_patients(search: str = "") -> list[dict[str, Any]]:
    """Lists active inpatients (default) or searches all HMIS patients for Physician Portal."""
    q = str(search or "").strip()
    inpatients = hmis_list_nurse_inpatients(search=q)
    out: list[dict[str, Any]] = []
    seen_pguids: set[str] = set()
    for p in inpatients:
        pg = str(p.get("patientGuid") or "").strip()
        if not pg:
            continue
        seen_pguids.add(pg)
        out.append({
            "patientGuid": pg,
            "episodeGuid": str(p.get("episodeGuid") or "").strip(),
            "conditionGuid": "",
            "mrn": str(p.get("mrn") or "").strip(),
            "name": str(p.get("name") or p.get("nameEn") or "").strip(),
            "bed": str(p.get("bed") or "").strip(),
            "structure": str(p.get("structure") or "").strip(),
            "isEr": bool(p.get("isEr")) or _hmis_is_er_case(p.get("structure"), p.get("bed")),
            "admissionDate": str(p.get("admissionDate") or "").strip(),
            "admissionStatus": str(p.get("admissionStatus") or "").strip(),
        })
    if q and len(out) < 5:
        all_inp = hmis_list_nurse_inpatients(search="")
        inp_by_pg = {str(x.get("patientGuid") or "").lower(): x for x in all_inp if x.get("patientGuid")}
        matches = hmis_search_patients(q)
        for m in matches[:10]:
            cp = _hmis_compact_patient(m)
            pg = cp.get("patientGuid") or ""
            if not pg or pg in seen_pguids:
                continue
            seen_pguids.add(pg)
            live_inp = inp_by_pg.get(pg.lower())
            if live_inp:
                out.append({
                    "patientGuid": pg,
                    "episodeGuid": str(live_inp.get("episodeGuid") or "").strip(),
                    "conditionGuid": "",
                    "mrn": str(live_inp.get("mrn") or cp.get("mrn") or "").strip(),
                    "name": str(live_inp.get("name") or cp.get("name") or "").strip(),
                    "bed": str(live_inp.get("bed") or "").strip(),
                    "structure": str(live_inp.get("structure") or "").strip(),
                    "isEr": bool(live_inp.get("isEr")) or _hmis_is_er_case(live_inp.get("structure"), live_inp.get("bed")),
                    "admissionDate": str(live_inp.get("admissionDate") or "").strip(),
                    "admissionStatus": str(live_inp.get("admissionStatus") or "").strip(),
                })
                continue
            eps = hmis_get_patient_episodes(pg)
            ep0 = _hmis_compact_episode(eps[0]) if eps else {}
            ep_clinic = str(ep0.get("clinic") or ep0.get("type") or "").strip()
            ep_type = str(ep0.get("type") or "").strip()
            out.append({
                "patientGuid": pg,
                "episodeGuid": str(ep0.get("visitGuid") or "").strip(),
                "conditionGuid": str(ep0.get("conditionGuid") or "").strip(),
                "mrn": str(cp.get("mrn") or "").strip(),
                "name": str(cp.get("name") or "").strip(),
                "bed": "",
                "structure": ep_clinic,
                "isEr": _hmis_is_er_case(ep_clinic, "", ep_type),
                "admissionDate": str(ep0.get("date") or "").strip(),
                "admissionStatus": ep_type,
            })
    return out[:100]


def _hmis_pp_get_orders_master(pguid: str, eguid: str, cguid: str) -> dict[str, Any]:
    """Fetches & caches the 20-key GetMedicalOrdersMaster object (90-day window so long ICU stays are complete)."""
    now_c = get_cairo_now()
    q_from = (now_c - datetime.timedelta(days=90)).strftime("%Y-%m-%d")
    q_to = (now_c + datetime.timedelta(days=1)).strftime("%Y-%m-%d")
    res = _hmis_get_json_cached(
        "MedicalModuleFinal/api/PhysicianPortal/GetMedicalOrdersMaster",
        {"patienId": pguid, "condition": cguid, "episodeGUID": eguid, "datefrom": q_from, "dateTo": q_to},
        timeout=45,
    )
    return res if isinstance(res, dict) else {}


def _hmis_pp_format_vital_row(r: dict[str, Any]) -> str:
    dt = hmis_format_dt(r.get("CreationDate") or r.get("VitalSignDate") or r.get("Date"))
    parts: list[str] = []
    bph = r.get("BloodPressureH")
    bpl = r.get("BloodPressureL")
    if bph not in (None, "") or bpl not in (None, ""):
        parts.append(f"BP:{bph or '?'}/{bpl or '?'}")
    elif r.get("BP") not in (None, ""):
        parts.append(f"BP:{r.get('BP')}")
    for lbl, keys in [
        ("HR", ["HeartRate", "Pulse", "HR"]),
        ("T", ["Temp", "Temperature"]),
        ("SpO2", ["SpO2", "SPO2", "OxygenSaturation"]),
        ("RR", ["RespiratoryRate", "RR"]),
        ("Score", ["TotalScore"]),
    ]:
        for k in keys:
            if r.get(k) not in (None, ""):
                parts.append(f"{lbl}:{r.get(k)}")
                break
    if not parts:
        return ""
    return f"• {dt} — {' | '.join(parts)}"


def _hmis_pp_resolve_condition(patient: dict[str, Any]) -> tuple[str, str, str]:
    pguid = str(patient.get("patientGuid") or "").strip()
    eguid = str(patient.get("episodeGuid") or "").strip()
    cguid = str(patient.get("conditionGuid") or "").strip()
    if pguid and (not eguid or not cguid):
        try:
            eps = hmis_get_patient_episodes(pguid)
            for e in eps:
                ce = _hmis_compact_episode(e)
                if eguid and ce.get("visitGuid") == eguid:
                    cguid = ce.get("conditionGuid") or cguid
                    break
            if not eguid and eps:
                ce0 = _hmis_compact_episode(eps[0])
                eguid = ce0.get("visitGuid") or eguid
                cguid = ce0.get("conditionGuid") or cguid
            elif not cguid and eps:
                cguid = _hmis_compact_episode(eps[0]).get("conditionGuid") or ""
        except Exception:
            pass
    return pguid, eguid, cguid


_HMIS_UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
_HMIS_LOGGED_UNKNOWN_ORDER_BUCKETS: set[str] = set()


def _hmis_is_uuid_str(val: Any) -> bool:
    return bool(_HMIS_UUID_RE.match(str(val or "").strip()))


def _hmis_pp_extract_order_dt(o: dict[str, Any]) -> Any:
    for k in (
        "CreationDatetime",
        "CreationDateTime",
        "OrderDate",
        "OrderDateTime",
        "CreationDate",
        "RequestDate",
        "OperationDate",
        "Date",
    ):
        v = o.get(k)
        if v not in (None, ""):
            return v
    return ""


def _hmis_pp_extract_order_status(o: dict[str, Any]) -> str:
    for k in ("StatusName", "OrderStatusName", "Status", "OrderStatus", "StatusDescription", "RequestStatus", "StatusGUID"):
        v = str(o.get(k) or "").strip()
        if v and not _hmis_is_uuid_str(v):
            return v
    return ""


def _hmis_pp_extract_order_label(o: dict[str, Any], bucket_key: str) -> str:
    bucket_keys: dict[str, tuple[str, ...]] = {
        "rad": (
            "MIInvestigationName",
            "InvestigationName",
            "ServiceName",
            "RadName",
            "ModalityName",
            "ProcedureName",
            "Name",
            "FLName",
            "Description",
            "OrderName",
            "ItemName",
            "Notes",
        ),
        "lab": (
            "LabInvestigationName",
            "InvestigationName",
            "TestName",
            "LabTestName",
            "ProfileName",
            "PanelName",
            "ServiceName",
            "Name",
            "FLName",
            "OrderName",
            "ItemName",
            "Description",
            "OrderCode",
            "Code",
            "Notes",
        ),
        "surgery": (
            "FLOperationName",
            "OperationName",
            "SurgeryName",
            "ProcedureName",
            "ServiceName",
            "SLOperationName",
            "Name",
            "FLName",
            "Title",
            "Description",
            "OrderName",
            "Notes",
        ),
        "procedure": (
            "ProcedureName",
            "FLOperationName",
            "OperationName",
            "ServiceName",
            "Name",
            "FLName",
            "Title",
            "Description",
            "OrderName",
            "Notes",
        ),
        "instructions": (
            "Instruction",
            "Instructions",
            "PhysicianInstructions",
            "Notes",
            "Note",
            "Description",
            "Text",
            "Name",
        ),
    }
    for k in bucket_keys.get(bucket_key, ()):
        raw = o.get(k)
        if raw in (None, ""):
            continue
        s = str(raw).strip()
        if not s or _hmis_is_uuid_str(s):
            continue
        if bucket_key == "rad" and k == "MIInvestigationName":
            inv_nm, _ = _hmis_split_investigation_label(s)
            if inv_nm:
                return inv_nm[:90]
        clean = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", s)).strip()
        if clean:
            return clean[:90]

    # Generic case-insensitive fallback over descriptive non-GUID string fields
    hint_tokens = ("name", "title", "desc", "invest", "operat", "surg", "proc", "test", "service", "order", "instruct", "note", "text", "code")
    skip_tokens = ("guid", "date", "time", "status", "createdby", "modifiedby", "updatedby", "doctor", "physician", "patient", "mrn", "bed", "floor", "ward")
    for k, v in o.items():
        if not isinstance(v, str):
            continue
        kl = str(k).lower()
        if any(st in kl for st in skip_tokens) or kl.endswith("id"):
            continue
        if any(ht in kl for ht in hint_tokens):
            clean = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", v)).strip()
            if clean and not _hmis_is_uuid_str(clean):
                return clean[:90]

    if bucket_key not in _HMIS_LOGGED_UNKNOWN_ORDER_BUCKETS:
        _HMIS_LOGGED_UNKNOWN_ORDER_BUCKETS.add(bucket_key)
        log(f"[HMIS Physician Orders] Unmapped {bucket_key} order keys: {sorted(o.keys())[:30]}", level="warning")

    seq = str(o.get("OrderCode") or o.get("Code") or o.get("SeqID") or "").strip()
    if seq and not _hmis_is_uuid_str(seq):
        return f"Order #{seq}"
    return f"{bucket_key.title()} Order"


def _hmis_pp_sort_notes_desc(notes: list[Any]) -> list[dict[str, Any]]:
    valid = [n for n in notes if isinstance(n, dict)]

    def _note_sort_key(n: dict[str, Any]) -> str:
        for k in ("ProgressNotesDate", "CreationDate", "CreationDatetime", "CreationDateTime", "Date"):
            v = str(n.get(k) or "").strip()
            if v:
                return v
        return ""

    return sorted(valid, key=_note_sort_key, reverse=True)


def _hmis_pp_extract_note_text(n: dict[str, Any]) -> str:
    parts: list[str] = []
    for k in ("Notes", "Assesment", "Assessment", "Subjective", "Objective", "Progress_Plan", "Plan", "Description"):
        raw = str(n.get(k) or "").strip()
        if not raw:
            continue
        clean = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", raw)).strip()
        if clean and clean not in parts:
            parts.append(clean)
    return " | ".join(parts) if len(parts) > 1 else (parts[0] if parts else "")


def _hmis_pp_extract_note_author(n: dict[str, Any]) -> str:
    for k in ("PhysicianName", "DoctorName", "CreatedByName", "EmployeeName", "NurseName", "UserName", "CreatedBy"):
        v = str(n.get(k) or "").strip()
        if v and not _hmis_is_uuid_str(v):
            return v
    return ""


def _hmis_pi_fetch_applied_discounts(
    hdr: dict[str, Any],
    all_lines: list[dict[str, Any]],
    iguid: str = "",
) -> dict[str, Any]:
    """Extracts Contract Discount and Applied/Other Discounts (itemized via GetInvoiceDiscountList)."""
    line_contract = sum(float(ln.get("ContractDiscount") or 0) for ln in all_lines)
    line_other = sum(float(ln.get("TotalOtherDiscountValue") or 0) for ln in all_lines)
    contract_disc = float(hdr.get("TotalContractDiscount") or line_contract)
    hdr_other = float(
        hdr.get("TotalOtherDiscountValue")
        or hdr.get("TotalOtherDiscount")
        or hdr.get("ExtraDiscount")
        or hdr.get("PatientDiscount")
        or hdr.get("TotalPatientDiscount")
        or 0
    )
    invoice_guid = str(iguid or hdr.get("PatientInvoiceGUID") or "").strip()
    items: list[dict[str, Any]] = []
    if invoice_guid:
        try:
            discs = _hmis_get_json_cached(
                "BillingModule/api/PatientInvoice/GetInvoiceDiscountList",
                {"PatientInvoiceGUID": invoice_guid},
                timeout=25,
            )
            if isinstance(discs, list):
                for d in discs:
                    if not isinstance(d, dict):
                        continue
                    nm = str(
                        d.get("DiscountName")
                        or d.get("DiscountReason")
                        or d.get("Reason")
                        or d.get("GroupName")
                        or d.get("DiscountType")
                        or d.get("Description")
                        or "Discount"
                    ).strip()
                    pct = d.get("DiscountPercentage") if d.get("DiscountPercentage") is not None else d.get("Percentage")
                    amt = float(d.get("Amount") or d.get("DiscountAmount") or d.get("DiscountValue") or d.get("Value") or 0)
                    pct_f = 0.0
                    try:
                        pct_f = float(pct) if pct not in (None, "") else 0.0
                    except Exception:
                        pct_f = 0.0
                    if amt <= 0 and pct_f <= 0:
                        continue
                    lbl = f"{nm} ({pct_f:g}%)" if pct_f > 0 else nm
                    items.append({"label": lbl, "amount": amt, "percentage": pct_f})
        except Exception:
            pass

    items_sum = sum(float(it.get("amount") or 0) for it in items)
    applied_disc = items_sum if items_sum > 0 else max(hdr_other, line_other)
    total_disc_hdr = float(hdr.get("TotalDiscount") or 0)
    if applied_disc <= 0 and total_disc_hdr > contract_disc:
        applied_disc = max(0.0, total_disc_hdr - contract_disc)
    return {
        "contract_disc": contract_disc,
        "applied_disc": applied_disc,
        "items": items,
    }


def _hmis_pi_format_discount_lines(disc_info: dict[str, Any]) -> list[str]:
    """Formats unified Total Discount + Contract/Applied breakdown for Cash & Contracted invoices."""
    contract_disc = float(disc_info.get("contract_disc") or 0)
    applied_disc = float(disc_info.get("applied_disc") or 0)
    items = disc_info.get("items") if isinstance(disc_info.get("items"), list) else []
    total_disc = contract_disc + applied_disc
    if total_disc <= 0:
        return ["• Total Discount: 0.00 EGP"]
    out = [f"• Total Discount: {hmis_format_money(total_disc)} EGP"]
    if contract_disc > 0:
        out.append(f"  ↳ Contract Discount: {hmis_format_money(contract_disc)} EGP")
    if items:
        for it in items[:6]:
            out.append(f"  ↳ {it['label']}: {hmis_format_money(it['amount'])} EGP")
    elif applied_disc > 0:
        out.append(f"  ↳ Applied Discount: {hmis_format_money(applied_disc)} EGP")
    return out


def _hmis_pp_parse_sheet_note(full_sheet: Any) -> tuple[str, str]:
    """Extracts (note_text, final_diagnosis) from a GetSheetByID JSON clinical sheet."""
    if not isinstance(full_sheet, dict):
        return "", ""
    parsed: dict[str, Any] = {}
    raw_json = full_sheet.get("SheetJson") or full_sheet.get("Json") or full_sheet.get("Data")
    if isinstance(raw_json, str) and raw_json.strip():
        try:
            obj = json.loads(raw_json)
            if isinstance(obj, dict):
                parsed = obj
        except Exception:
            pass
    elif isinstance(raw_json, dict):
        parsed = raw_json

    dx = str(parsed.get("FinalDiagnosisName") or parsed.get("DiagnosisName") or "").strip()
    parts: list[str] = []
    for k in (
        "NewEvents",
        "Notes",
        "ProgressNote",
        "ProgressNotes",
        "Assesment",
        "Assessment",
        "Subjective",
        "Objective",
        "Progress_Plan",
        "Plan",
        "ClinicalCourse",
        "Summary",
        "Description",
    ):
        raw = parsed.get(k)
        if not isinstance(raw, str) or not raw.strip():
            continue
        # Preserve newlines for readability while stripping HTML tags
        clean = re.sub(r"<br\s*/?>", "\n", raw, flags=re.I)
        clean = re.sub(r"</p\s*>", "\n", clean, flags=re.I)
        clean = re.sub(r"<[^>]+>", " ", clean)
        clean = "\n".join(re.sub(r"[ \t]+", " ", ln).strip() for ln in clean.splitlines())
        clean = re.sub(r"\n{3,}", "\n\n", clean).strip()
        if clean and clean not in parts:
            parts.append(clean)
    return ("\n\n".join(parts), dx)


def _hmis_pp_fetch_doctor_notes(
    pguid: str,
    eguid: str,
    cguid: str,
    latest_only: bool = False,
) -> list[dict[str, Any]]:
    """Fetches doctors' progress notes ONLY (Final_ProgressNotes / ICU_ProgressNotes sheets + non-nurse ProgressNotes)."""
    now_c = get_cairo_now()
    q_from = (now_c - datetime.timedelta(days=90)).strftime("%Y-%m-%d")
    q_to = (now_c + datetime.timedelta(days=1)).strftime("%Y-%m-%d")

    sheets = _hmis_get_json_cached(
        "MedicalModuleFinal/api/PhysicianPortal/GetClinicalSheets",
        {"from": q_from, "to": q_to, "episode": eguid, "conditionGUID": cguid},
        timeout=30,
    ) or []
    doc_sheets: list[dict[str, Any]] = []
    if isinstance(sheets, list):
        for s in sheets:
            if not isinstance(s, dict) or s.get("IsRemoved"):
                continue
            title = str(s.get("Title") or "").strip()
            t_norm = title.lower().replace("_", "").replace(" ", "")
            if "progressnote" not in t_norm:
                continue
            pos = str(s.get("PositionCategoryGUID") or "").strip().lower()
            if "nurs" in pos or "nurs" in t_norm:
                continue
            if s.get("ID"):
                doc_sheets.append(s)

    doc_sheets.sort(
        key=lambda s: (
            str(s.get("CreationDate") or s.get("DateOnly") or ""),
            1 if str(s.get("Title") or "").lower() == "final_progressnotes" else 0,
        ),
        reverse=True,
    )

    notes_out: list[dict[str, Any]] = []

    if latest_only:
        for s in doc_sheets[:6]:
            try:
                full = _hmis_get_json_cached(
                    "ClinicalSheets/api/JsonClinicalSheets/GetSheetByID",
                    {"sheetid": s["ID"]},
                    timeout=25,
                )
                txt, dx = _hmis_pp_parse_sheet_note(full)
                if txt:
                    notes_out.append({
                        "date": str(s.get("CreationDate") or s.get("DateOnly") or ""),
                        "author": str(s.get("EnglishFullName") or "").strip(),
                        "title": str(s.get("Title") or "Doctor Progress Note").strip(),
                        "diagnosis": dx,
                        "text": txt,
                    })
                    break
            except Exception:
                continue
    elif doc_sheets:
        target_sheets = doc_sheets[:40]

        def _load_one(sh: dict[str, Any]) -> Optional[dict[str, Any]]:
            try:
                full = _hmis_get_json_cached(
                    "ClinicalSheets/api/JsonClinicalSheets/GetSheetByID",
                    {"sheetid": sh["ID"]},
                    timeout=25,
                )
                txt, dx = _hmis_pp_parse_sheet_note(full)
                if not txt:
                    return None
                return {
                    "date": str(sh.get("CreationDate") or sh.get("DateOnly") or ""),
                    "author": str(sh.get("EnglishFullName") or "").strip(),
                    "title": str(sh.get("Title") or "Doctor Progress Note").strip(),
                    "diagnosis": dx,
                    "text": txt,
                }
            except Exception:
                return None

        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=min(8, len(target_sheets))) as pool:
            for item in pool.map(_load_one, target_sheets):
                if item:
                    notes_out.append(item)

    # Also merge any non-nurse physician notes from GetMedicalOrdersMaster.ProgressNotes (e.g., SaveProgressNotes)
    if not latest_only or not notes_out:
        master = _hmis_pp_get_orders_master(pguid, eguid, cguid)
        raw_pnotes = master.get("ProgressNotes") if isinstance(master.get("ProgressNotes"), list) else []
        for n in _hmis_pp_sort_notes_desc(raw_pnotes):
            if n.get("IsByNurse"):
                continue
            txt = _hmis_pp_extract_note_text(n)
            if not txt:
                continue
            notes_out.append({
                "date": str(n.get("ProgressNotesDate") or n.get("CreationDate") or n.get("CreationDatetime") or ""),
                "author": _hmis_pp_extract_note_author(n),
                "title": "ProgressNote",
                "diagnosis": "",
                "text": txt,
            })

    # Sort newest-first & deduplicate identical normalized text (preferring Final_ProgressNotes)
    notes_out.sort(
        key=lambda x: (
            str(x.get("date") or ""),
            1 if str(x.get("title") or "").lower() == "final_progressnotes" else 0,
        ),
        reverse=True,
    )
    deduped: list[dict[str, Any]] = []
    seen_sigs: set[str] = set()
    for n in notes_out:
        sig = re.sub(r"\s+", " ", str(n.get("text") or "")).strip().lower()
        if not sig or sig in seen_sigs:
            continue
        seen_sigs.add(sig)
        deduped.append(n)
    return deduped[:1] if latest_only else deduped


def hmis_pp_get_orders_section(patient: dict[str, Any]) -> tuple[str, list[dict[str, Any]]]:
    """Returns (formatted_text, clickable_order_buttons) for Physician Portal Orders section."""
    pguid, eguid, cguid = _hmis_pp_resolve_condition(patient)
    if not pguid or not eguid:
        return "Missing patientGuid or episodeGuid for this patient.", []

    master = _hmis_pp_get_orders_master(pguid, eguid, cguid)
    lines: list[str] = []
    order_buttons: list[dict[str, Any]] = []

    # 1. Lab Orders (deduplicate by PatientLabOrderGUID, sort newest-first, clickable for HTML)
    raw_labs = [o for o in (master.get("LabOrders") or []) if isinstance(o, dict)]
    if raw_labs:
        raw_labs.sort(key=lambda o: str(_hmis_pp_extract_order_dt(o) or ""), reverse=True)
        lab_groups: OrderedDict[str, dict[str, Any]] = OrderedDict()
        for idx_l, lo in enumerate(raw_labs):
            lg = str(lo.get("PatientLabOrderGUID") or "").strip() or f"lab_{idx_l}"
            lbl = _hmis_pp_extract_order_label(lo, "lab")
            if lg not in lab_groups:
                lab_groups[lg] = {
                    "guid": str(lo.get("PatientLabOrderGUID") or "").strip(),
                    "labels": [lbl] if lbl else [],
                    "status": _hmis_pp_extract_order_status(lo),
                    "dt_raw": _hmis_pp_extract_order_dt(lo),
                    "seqId": str(lo.get("SeqID") or lo.get("OrderCode") or "").strip(),
                }
            elif lbl and lbl not in lab_groups[lg]["labels"]:
                lab_groups[lg]["labels"].append(lbl)

        lab_entries = list(lab_groups.values())
        lines.append(f"🧪 Lab Orders ({len(lab_entries)}):")
        for i, entry in enumerate(lab_entries[:12], start=1):
            lg = entry["guid"]
            lbl = ", ".join(entry["labels"]) if entry["labels"] else "Lab Order"
            if lg and (lbl.startswith("Order #") or lbl == "Lab Order") and i <= 6:
                try:
                    det = _hmis_get_json_cached(
                        "LaboratoryModule/api/LabResult/GetLabResultPrintDetails",
                        {"LabOrderGUID": lg, "LabInvestigationGUID": ""},
                        timeout=25,
                    )
                    if isinstance(det, list) and det:
                        invs: list[str] = []
                        for row in det:
                            if isinstance(row, dict):
                                inm = str(row.get("InvestigationName") or "").strip()
                                if inm and inm not in invs:
                                    invs.append(inm)
                        if invs:
                            lbl = ", ".join(invs[:3]) + (f" (+{len(invs) - 3})" if len(invs) > 3 else "")
                except Exception:
                    pass
            lbl = lbl[:90]
            st = entry["status"]
            dt_fmt = hmis_format_dt(entry["dt_raw"])
            dt_iso = hmis_extract_iso_date(entry["dt_raw"])
            lines.append(f"  {i}. {lbl}" + (f" ({st})" if st else "") + (f" · {dt_fmt}" if dt_fmt else ""))
            if lg:
                order_buttons.append({
                    "kind": "lab",
                    "orderGuid": lg,
                    "seqId": entry["seqId"],
                    "label": f"{i}. {lbl}",
                    "date": dt_iso,
                    "hasReport": True,
                })
        if len(lab_entries) > 12:
            lines.append(f"  (+{len(lab_entries) - 12} more lab orders)")
        lines.append("")

    # 2. Radiology Orders (sort newest-first, clickable for HTML)
    raw_rads = [o for o in (master.get("RadOrders") or []) if isinstance(o, dict)]
    if raw_rads:
        raw_rads.sort(key=lambda o: str(_hmis_pp_extract_order_dt(o) or ""), reverse=True)
        lines.append(f"🩻 Radiology Orders ({len(raw_rads)}):")
        for i, ro in enumerate(raw_rads[:12], start=1):
            rg = str(ro.get("PatientMIOrderDetailGUID") or "").strip()
            seq = str(ro.get("SeqID") or "").strip()
            lbl = _hmis_pp_extract_order_label(ro, "rad")
            has_rep = bool((ro.get("ReportHTML") or "").strip() or (ro.get("Report") or "").strip())
            st = _hmis_pp_extract_order_status(ro) or ("Reported" if has_rep else "")
            dt_raw = _hmis_pp_extract_order_dt(ro)
            dt_fmt = hmis_format_dt(dt_raw)
            dt_iso = hmis_extract_iso_date(dt_raw)
            lines.append(f"  {i}. {lbl}" + (f" ({st})" if st else "") + (f" · {dt_fmt}" if dt_fmt else ""))
            if rg or seq:
                order_buttons.append({
                    "kind": "rad",
                    "orderGuid": rg,
                    "seqId": seq,
                    "label": f"{i}. {lbl}",
                    "date": dt_iso,
                    "hasReport": has_rep,
                })
        if len(raw_rads) > 12:
            lines.append(f"  (+{len(raw_rads) - 12} more radiology orders)")
        lines.append("")

    # 3. Surgery, Procedure, Instructions
    other_buckets = [
        ("🔪 Surgery Orders", "surgery", master.get("SurgeryOrders")),
        ("🩺 Procedure Orders", "procedure", master.get("ProcedureOrders")),
        ("📌 Instructions", "instructions", master.get("Instructions")),
    ]
    for title, bkey, items in other_buckets:
        valid_items = [o for o in (items or []) if isinstance(o, dict)]
        if not valid_items:
            continue
        valid_items.sort(key=lambda o: str(_hmis_pp_extract_order_dt(o) or ""), reverse=True)
        lines.append(f"{title} ({len(valid_items)}):")
        for o in valid_items[:8]:
            nm = _hmis_pp_extract_order_label(o, bkey)
            st = _hmis_pp_extract_order_status(o)
            dt_fmt = hmis_format_dt(_hmis_pp_extract_order_dt(o))
            lines.append(f"  - {nm}" + (f" ({st})" if st else "") + (f" · {dt_fmt}" if dt_fmt else ""))
        if len(valid_items) > 8:
            lines.append(f"  (+{len(valid_items) - 8} more)")
        lines.append("")

    if order_buttons:
        lines.append("Tap any Lab or Radiology order below to download its HTML report:")

    text = "\n".join(lines).strip() or "No Lab/Rad/Surgery/Procedure orders found (90-day window)."
    return text, order_buttons[:30]


def hmis_pp_send_order_html(patient: dict[str, Any], order: dict[str, Any], session_id: str, chat_id: str) -> None:
    """Generates and sends a single Lab or Radiology order HTML report to Telegram."""
    pguid, eguid, cguid = _hmis_pp_resolve_condition(patient)
    pname = str(patient.get("name") or "Patient").strip()
    mrn = str(patient.get("mrn") or "N/A").strip()
    kind = str(order.get("kind") or "").strip().lower()
    order_guid = str(order.get("orderGuid") or "").strip()
    seq_id = str(order.get("seqId") or "").strip()
    label = str(order.get("label") or ("Radiology Order" if kind == "rad" else "Lab Order")).strip()
    order_date = str(order.get("date") or "").strip()

    def _notify_notice(msg: str) -> None:
        if _hmis_get_tg_token():
            ok_d, _ = _hmis_edit_or_send_telegram_text_direct(chat_id=chat_id, text=msg, status_msg_id=None)
            if ok_d:
                return
        _hmis_post_callback({"event": "progress", "sessionId": session_id, "chatId": chat_id, "message": msg})

    def _deliver_html(cat_key: str, cat_label: str, doc_label: str, section_html: str) -> None:
        safe_mrn = re.sub(r"[^A-Za-z0-9_-]", "", mrn) or "MRN"
        safe_name = re.sub(r"[^A-Za-z0-9]+", "_", pname).strip("_")[:28] or "Patient"
        safe_lbl = re.sub(r"[^A-Za-z0-9]+", "_", re.sub(r"^\d+\.\s*", "", label)).strip("_")[:28] or cat_key
        fname = f"HMIS_{safe_mrn}_{safe_name}_{cat_key}_{safe_lbl}.html"
        combined_html = hmis_combine_category_html(
            f"{cat_label} — {pname}",
            cat_label,
            pname,
            mrn,
            [(doc_label, section_html)],
        )
        caption = f"📄 {cat_label} — {pname} (MRN: {mrn})\n• {doc_label}"
        if _hmis_get_tg_token():
            ok_d, err_d = _hmis_send_telegram_document_direct(
                chat_id=chat_id,
                file_name=fname,
                caption=caption,
                html_content=combined_html,
            )
            if ok_d:
                return
            log(f"[HMIS PP Order HTML] Direct TG fallback: {err_d}", level="warning")
        _hmis_post_callback({
            "event": "document",
            "sessionId": session_id,
            "chatId": chat_id,
            "fileName": fname,
            "category": cat_label,
            "caption": caption,
            "htmlContent": combined_html,
        })

    if not pguid or not eguid:
        _notify_notice("❌ Missing patient/episode ID for this order.")
        return

    pinfo = _hmis_get_json_cached("MedicalModuleFinal/api/PhysicianPortal/GetPatientInfoBy", {"pid": pguid, "episodeGUID": eguid}, timeout=30)
    if isinstance(pinfo, list) and pinfo:
        pinfo = pinfo[0]
    if not isinstance(pinfo, dict):
        pinfo = dict(patient)
    logo_uri = _hmis_fetch_logo_data_uri()

    if kind == "lab":
        if not order_guid:
            _notify_notice(f"ℹ️ Missing Lab Order ID for {label}.")
            return
        details = _hmis_get_json_cached(
            "LaboratoryModule/api/LabResult/GetLabResultPrintDetails",
            {"LabOrderGUID": order_guid, "LabInvestigationGUID": ""},
            timeout=45,
        ) or []
        valid = [d for d in details if isinstance(d, dict) and str(d.get("Value") or "").strip() != ""] if isinstance(details, list) else []
        if not valid:
            dt_s = f" ({order_date})" if order_date else ""
            _notify_notice(f"ℹ️ No finalized lab results yet for {label}{dt_s}.")
            return
        master_info: dict[str, Any] = {"PatientLabOrderGUID": order_guid, "CreationDatetime": order_date}
        try:
            m_res = _hmis_get_json_cached("LaboratoryModule/api/LabResult/GetLabResultPrintMaster", {"LabOrderGUID": order_guid}, timeout=30)
            if isinstance(m_res, list) and m_res and isinstance(m_res[0], dict):
                master_info.update(m_res[0])
            elif isinstance(m_res, dict):
                master_info.update(m_res)
        except Exception:
            pass
        sort_dt = str(master_info.get("CreationDatetime") or order_date or "")
        day_iso = hmis_extract_iso_date(sort_dt) or order_date or "undated"
        order_obj = {
            "day_iso": day_iso,
            "sort_dt": sort_dt,
            "pinfo": pinfo,
            "lab_order_guid": order_guid,
            "master_info": master_info,
            "details": valid,
        }
        sec_html = _hmis_build_daily_lab_section(logo_uri, pinfo, day_iso, [order_obj])
        _deliver_html("Lab", "Laboratory Report", f"{day_iso} — {re.sub(r'^\\d+\\.\\s*', '', label)}", sec_html)
        return

    if kind == "rad":
        master = _hmis_pp_get_orders_master(pguid, eguid, cguid)
        rad_orders = [o for o in (master.get("RadOrders") or []) if isinstance(o, dict)]
        matched = None
        for ro in rad_orders:
            rg = str(ro.get("PatientMIOrderDetailGUID") or "").strip()
            rq = str(ro.get("SeqID") or "").strip()
            if (order_guid and rg == order_guid) or (seq_id and rq == seq_id):
                matched = ro
                break
        if not matched:
            _notify_notice(f"ℹ️ Radiology order not found in HMIS for {label}.")
            return
        raw_rep = (matched.get("ReportHTML") or "").strip() or (matched.get("Report") or "").strip()
        if not raw_rep:
            dt_s = f" ({order_date})" if order_date else ""
            _notify_notice(f"ℹ️ No finalized radiology report yet for {label}{dt_s}.")
            return
        inv_name, note = _hmis_split_investigation_label(matched.get("MIInvestigationName") or label)
        day_iso = hmis_extract_iso_date(matched.get("CreationDatetime")) or order_date or "undated"
        sec_html = _hmis_build_rad_section(logo_uri, pinfo, matched, inv_name, note, _hmis_clean_rad_html(raw_rep))
        _deliver_html("Radiology", "Radiology Report", f"{day_iso} — {inv_name}", sec_html)
        return

    _notify_notice(f"ℹ️ Unsupported order type: {kind or 'unknown'}.")


def hmis_pp_get_section(patient: dict[str, Any], section: str) -> str:
    """Fetches a read-only clinical section from MedicalModuleFinal/api/PhysicianPortal/* using verified live schemas."""
    sec = str(section or "overview").strip().lower()
    pguid, eguid, cguid = _hmis_pp_resolve_condition(patient)
    if not pguid or not eguid:
        return "Missing patientGuid or episodeGuid for this patient."

    now_c = get_cairo_now()
    q_to = (now_c + datetime.timedelta(days=1)).strftime("%Y-%m-%d")

    if sec == "overview":
        lines: list[str] = []
        pinfo = _hmis_get_json_cached("MedicalModuleFinal/api/PhysicianPortal/GetPatientInfoBy", {"pid": pguid, "episodeGUID": eguid}, timeout=30)
        if isinstance(pinfo, list) and pinfo:
            pinfo = pinfo[0]
        if isinstance(pinfo, dict):
            dx = str(pinfo.get("DiagnosisName") or pinfo.get("ProvisionalDiagnosis") or "").strip()
            phys = str(pinfo.get("PhysicianName") or pinfo.get("AdmittingPhysicianName") or "").strip()
            age = str(pinfo.get("Age") or "").strip()
            gender = str(pinfo.get("Gender") or "").strip()
            if age or gender:
                lines.append(f"• Demographics: {age} {gender}".strip())
            if phys:
                lines.append(f"• Physician: {phys}")
            if dx:
                lines.append(f"• Diagnosis: {dx}")
        master = _hmis_pp_get_orders_master(pguid, eguid, cguid)
        vitals = master.get("Vitals") if isinstance(master.get("Vitals"), list) else []
        if vitals and isinstance(vitals[0], dict):
            v_str = _hmis_pp_format_vital_row(vitals[0])
            if v_str:
                lines.append(f"• Latest Vitals: {v_str.lstrip('• ')}")
        allergies = master.get("Allergies") if isinstance(master.get("Allergies"), list) else []
        if not allergies:
            allergies = _hmis_get_json_cached("MedicalModuleFinal/api/PhysicianPortal/GetPatientAllergyBy", {"patientId": pguid}, timeout=25) or []
        if isinstance(allergies, list) and allergies:
            anames = [str(a.get("AllergyName") or a.get("SubstanceName") or a.get("Name") or a.get("Description") or "").strip() for a in allergies if isinstance(a, dict)]
            anames = [a for a in anames if a]
            lines.append(f"• Allergies ({len(anames)}): {', '.join(anames[:6]) or 'Recorded'}")
        else:
            lines.append("• Allergies: None recorded")
        meds = master.get("MedicationHistory") if isinstance(master.get("MedicationHistory"), list) else []
        labs = master.get("LabOrders") if isinstance(master.get("LabOrders"), list) else []
        rads = master.get("RadOrders") if isinstance(master.get("RadOrders"), list) else []
        surgs = master.get("SurgeryOrders") if isinstance(master.get("SurgeryOrders"), list) else []
        lines.append(f"• Episode Counts (90d): {len(meds)} Meds · {len(labs)} Lab · {len(rads)} Rad · {len(surgs)} Surgery")
        return "\n".join(lines) or "No overview details returned."

    if sec == "vitals":
        master = _hmis_pp_get_orders_master(pguid, eguid, cguid)
        rows = master.get("Vitals") if isinstance(master.get("Vitals"), list) else []
        if not rows:
            rows = _hmis_get_json("MedicalModuleFinal/api/PhysicianPortal/GetPatientVitalSigns", {"admId": eguid}, timeout=30) or []
        if not isinstance(rows, list) or not rows:
            return "No vital signs recorded for this episode."
        lines = [_hmis_pp_format_vital_row(r) for r in rows[:12] if isinstance(r, dict)]
        lines = [x for x in lines if x]
        return "\n".join(lines) or "No vital sign readings found."

    if sec == "allergies_dx":
        master = _hmis_pp_get_orders_master(pguid, eguid, cguid)
        lines = ["⚠️ Allergies:"]
        allergies = master.get("Allergies") if isinstance(master.get("Allergies"), list) else []
        if not allergies:
            allergies = _hmis_get_json("MedicalModuleFinal/api/PhysicianPortal/GetPatientAllergyBy", {"patientId": pguid}, timeout=25) or []
        if isinstance(allergies, list) and allergies:
            for a in allergies[:12]:
                if isinstance(a, dict):
                    nm = str(a.get("AllergyName") or a.get("SubstanceName") or a.get("Name") or a.get("Description") or "Allergy").strip()
                    sev = str(a.get("Severity") or a.get("Reaction") or "").strip()
                    lines.append(f"  - {nm}" + (f" ({sev})" if sev else ""))
        else:
            lines.append("  - None recorded")
        lines.append("\n🩺 Diagnoses:")
        dxs = master.get("Diagnosis") if isinstance(master.get("Diagnosis"), list) else []
        if not dxs:
            dxs = _hmis_get_json("MedicalModuleFinal/api/PhysicianPortal/GetDiagnosisByAdmission", {"admission": eguid}, timeout=25) or []
        if isinstance(dxs, list) and dxs:
            for d in dxs[:15]:
                if isinstance(d, dict):
                    code = str(d.get("ICDCode") or d.get("Code") or "").strip()
                    nm = str(d.get("DiagnosisName") or d.get("Description") or d.get("Name") or d.get("Diagnosis") or "").strip()
                    if nm or code:
                        lines.append(f"  - {f'[{code}] ' if code else ''}{nm}")
        else:
            lines.append("  - None recorded")
        return "\n".join(lines)

    if sec == "meds":
        master = _hmis_pp_get_orders_master(pguid, eguid, cguid)
        meds = master.get("MedicationHistory") if isinstance(master.get("MedicationHistory"), list) else []
        if not meds:
            return "No medications found for this episode (90-day window)."
        active_lines: list[str] = []
        stopped_count = 0
        for m in meds:
            if not isinstance(m, dict):
                continue
            status = str(m.get("StatusGUID") or m.get("Status") or "").strip()
            is_stopped = any(k in status.lower() for k in ("stop", "dc", "discont", "cancel", "hold", "reject"))
            if is_stopped:
                stopped_count += 1
                continue
            name = re.sub(r"<[^>]+>", " ", str(m.get("SystemMedication") or m.get("MedicationName") or m.get("ItemName") or "").strip())
            dose = str(m.get("Dose") or "").strip()
            freq = str(m.get("Frequency") or "").strip()
            route = str(m.get("ROD") or m.get("Route") or "").strip()
            note = str(m.get("PhysicianNotes") or "").strip()[:60]
            if not name:
                continue
            detail = " · ".join([x for x in [dose, freq, route] if x])
            line = f"• {name}" + (f" ({detail})" if detail else "") + (f" [{status}]" if status else "")
            if note:
                line += f"\n   ↳ {note}"
            active_lines.append(line)
            if len(active_lines) >= 22:
                break
        if not active_lines:
            return f"No active medications ({stopped_count} discontinued/stopped in history)."
        footer = f"\n\n({stopped_count} discontinued/stopped meds omitted)" if stopped_count else ""
        return "\n".join(active_lines) + footer

    if sec == "financial":
        pinfo = _hmis_get_json_cached("MedicalModuleFinal/api/PhysicianPortal/GetPatientInfoBy", {"pid": pguid, "episodeGUID": eguid}, timeout=30)
        if isinstance(pinfo, list) and pinfo:
            pinfo = pinfo[0]
        if not isinstance(pinfo, dict):
            pinfo = {}
        hdr = None
        try:
            hdr = _hmis_get_json_cached(
                "BillingModuleHeaderOnly/api/PatientInvoice/GetPatientInvoiceHeaderIfExists",
                {"admissionGUID": eguid},
                timeout=45,
            )
            if isinstance(hdr, list) and hdr:
                hdr = hdr[0]
        except Exception:
            hdr = None
        hdr_dict = hdr if isinstance(hdr, dict) else {}
        fin_status = str(hdr_dict.get("FinancialStatusGUID") or pinfo.get("FinancialStatusGUID") or "").strip()
        ct_raw = str(hdr_dict.get("ContractorType") or "").strip()
        ct_low = ct_raw.lower()
        contractor_name = str(
            hdr_dict.get("ContractorName")
            or pinfo.get("ContractorName")
            or ct_raw
            or ""
        ).strip()
        fin_low = fin_status.lower()
        c_low = contractor_name.lower()
        comp_share = float(hdr_dict.get("CompanyShareAfterDiscount") or hdr_dict.get("CompanyShare") or 0)

        is_cash_insured = (
            ("cash" in ct_low)
            or (bool(contractor_name) and any(k in c_low for k in ("كاش", "cash")) and comp_share <= 0)
        )
        is_pure_cash = (not is_cash_insured) and (
            fin_low == "cash"
            or c_low in ("cash", "نقدي", "نقدى", "self pay", "self-pay")
            or (not contractor_name and comp_share <= 0 and fin_low not in ("credit", "contract", "insured"))
        )
        show_cash_totals = is_pure_cash or is_cash_insured
        has_inv = bool(hdr_dict.get("PatientInvoiceGUID") or hdr_dict.get("InvoiceDetails") or hdr_dict.get("InvoiceNetAmount") is not None)
        lines: list[str] = []
        if show_cash_totals:
            if is_cash_insured:
                lines.append("• Payment Type: Cash (Cash Insured)")
                if contractor_name:
                    lines.append(f"• Contractor: {contractor_name}")
            else:
                lines.append("• Payment Type: Cash")
            if has_inv:
                is_er_p = bool(patient.get("isEr")) or _hmis_is_er_case(patient.get("structure"), patient.get("bed"))
                all_lines, totals = _hmis_pi_extract_lines_and_totals(hdr_dict, inv_kind=("er" if is_er_p else "inpatient"))
                disc_info = _hmis_pi_fetch_applied_discounts(hdr_dict, all_lines)
                lines.append(f"• Total Invoice: {hmis_format_money(totals['net'])} EGP")
                lines.extend(_hmis_pi_format_discount_lines(disc_info))
                lines.append(f"• Paid: {hmis_format_money(totals['paid'])} EGP")
                rem_suffix = " (Credit)" if totals["rem"] < 0 else ""
                lines.append(f"• Remaining: {hmis_format_money(totals['rem'])} EGP{rem_suffix}")
            else:
                lines.append("• Invoice: No invoice opened yet for this episode.")
        else:
            lines.append(f"• Payment Type: Contractor" + (f" ({ct_raw})" if ct_raw else ""))
            lines.append(f"• Contractor: {contractor_name or fin_status or 'Insured'}")
            if has_inv:
                is_er_p = bool(patient.get("isEr")) or _hmis_is_er_case(patient.get("structure"), patient.get("bed"))
                all_lines, _totals = _hmis_pi_extract_lines_and_totals(hdr_dict, inv_kind=("er" if is_er_p else "inpatient"))
                disc_info = _hmis_pi_fetch_applied_discounts(hdr_dict, all_lines)
                lines.extend(_hmis_pi_format_discount_lines(disc_info))
        return "\n".join(lines)

    if sec == "latest_note":
        doc_notes = _hmis_pp_fetch_doctor_notes(pguid, eguid, cguid, latest_only=True)
        if not doc_notes:
            return "No physician progress notes found for this episode."
        n = doc_notes[0]
        dt = hmis_format_dt(n.get("date"))
        author = str(n.get("author") or "").strip()
        title = str(n.get("title") or "Doctor Progress Note").strip()
        dx = str(n.get("diagnosis") or "").strip()
        out = [f"🩺 Doctor Progress Note ({title})"]
        if dt:
            out.append(f"• Date: {dt}")
        if author:
            out.append(f"• Doctor: {author}")
        if dx:
            out.append(f"• Diagnosis: {dx}")
        out.append("")
        out.append(str(n.get("text") or "")[:2800])
        return "\n".join(out)

    if sec == "orders":
        text, _btns = hmis_pp_get_orders_section(patient)
        return text

    if sec == "notes":
        doc_notes = _hmis_pp_fetch_doctor_notes(pguid, eguid, cguid, latest_only=False)
        if not doc_notes:
            return "No physician progress notes found for this episode."
        lines = [f"🩺 Doctors Progress Notes ({len(doc_notes)} unique):"]
        char_budget = 3250
        used = len(lines[0])
        shown = 0
        for idx, n in enumerate(doc_notes, start=1):
            dt = hmis_format_dt(n.get("date"))
            author = str(n.get("author") or "").strip()
            hdr_line = f"\n{idx}. {dt}" + (f" — Dr. {author}" if author else "")
            snippet = re.sub(r"\s+", " ", str(n.get("text") or "")).strip()
            max_snip = 320 if len(doc_notes) <= 6 else 220
            if len(snippet) > max_snip:
                snippet = snippet[: max_snip - 1].rstrip() + "…"
            block = f"{hdr_line}\n   {snippet}"
            if used + len(block) > char_budget and shown > 0:
                remaining = len(doc_notes) - shown
                lines.append(f"\n(+{remaining} older doctor note{'s' if remaining != 1 else ''} omitted to fit message limit)")
                break
            lines.append(block)
            used += len(block)
            shown += 1
        return "\n".join(lines)

    if sec == "attachments":
        atts = _hmis_get_json(
            "MedicalModuleFinal/api/PhysicianPortal/GetPatientAttacments",
            {"episode": eguid, "condition": cguid},
            timeout=30,
        )
        if not isinstance(atts, list) or not atts:
            return "No attachments found for this episode."
        lines = []
        for a in atts[:15]:
            if isinstance(a, dict):
                nm = str(a.get("AttachmentName") or a.get("FileName") or a.get("Description") or "Attachment").strip()
                tp = str(a.get("AttachmentTypeName") or a.get("Type") or "").strip()
                dt = hmis_format_dt(a.get("CreationDate") or a.get("Date"))
                lines.append(f"• {nm}" + (f" [{tp}]" if tp else "") + (f" · {dt}" if dt else ""))
        return "\n".join(lines) or "No attachments found."

    return f"Unsupported section: {sec}"


def hmis_pp_get_discharge_options() -> list[dict[str, str]]:
    rows = _hmis_get_json_cached("MedicalModuleFinal/api/PhysicianPortal/GetDischargeReasons", timeout=25)
    out = []
    for r in rows if isinstance(rows, list) else []:
        if isinstance(r, dict):
            rid = str(r.get("DischargeReasonGUID") or r.get("ID") or "").strip()
            nm = str(r.get("FLDischargeReasonName") or r.get("SLDischargeReasonName") or r.get("Name") or "").strip()
            if rid and nm:
                out.append({"id": rid, "name": nm})
    out.sort(key=lambda x: x["name"].lower())
    return out


def hmis_pp_get_consult_options() -> list[dict[str, str]]:
    rows = _hmis_get_json_cached("MedicalModuleFinal/api/PhysicianPortal/GetSpecialties", timeout=25)
    out = []
    for r in rows if isinstance(rows, list) else []:
        if isinstance(r, dict):
            sid = str(r.get("SpecialtyGUID") or r.get("ID") or "").strip()
            nm = str(r.get("FLSpecialtyName") or r.get("SLSpecialtyName") or r.get("Name") or "").strip()
            if sid and nm:
                out.append({"id": sid, "name": nm})
    out.sort(key=lambda x: x["name"].lower())
    return out


def hmis_pp_execute_discharge(
    patient: dict[str, Any],
    mode: str,
    reason: Optional[dict[str, Any]] = None,
    requested_by: str = "",
) -> dict[str, Any]:
    """Executes InsertDischargeOrder or CancelDischargeOrder via MedicalModuleFinal/api/PhysicianPortal/*."""
    import uuid

    pguid, eguid, _cguid = _hmis_pp_resolve_condition(patient)
    mrn = str(patient.get("mrn") or "N/A").strip()
    pname = str(patient.get("name") or mrn).strip()
    m_raw = str(mode or "").strip().lower()
    if m_raw == "cancel_financial":
        m = "cancel_financial"
        label = "Cancel Financial Discharge"
    elif m_raw == "cancel":
        m = "cancel"
        label = "Cancel Medical Discharge Order"
    else:
        m = "insert"
        label = "Insert Medical Discharge Order"
    if not eguid:
        return {"ok": False, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "message": "Missing episodeGUID."}

    log(f"[HMIS Physician] {label} by chat={requested_by} | mrn={mrn} | ep={eguid} | dry_run={HMIS_PHYSICIAN_ACTIONS_DRY_RUN}")
    if HMIS_PHYSICIAN_ACTIONS_DRY_RUN:
        return {"ok": True, "dryRun": True, "actionLabel": label, "patientName": pname, "mrn": mrn, "message": f"[DRY-RUN] Would execute {label} for {pname} ({mrn})."}

    try:
        _tok, uid = _hmis_get_token_info(force_refresh=False)
        if m == "cancel_financial":
            res_cf = _hmis_get_json(
                "NursingModule/api/Inpatient/CancelFinancialOrders",
                params={"episodeGUID": eguid, "employeeID": uid, "patientGUID": pguid},
                timeout=30,
            )
            msg = (
                "Financial Discharge Order canceled successfully."
                if res_cf is True
                else "Financial Discharge Cancel Request sent successfully."
            )
        elif m == "cancel":
            _hmis_post_json(
                "MedicalModuleFinal/api/PhysicianPortal/CancelDischargeOrder",
                {"EpisodeGUID": eguid, "DischargeOrderGUID": str(uuid.uuid4())},
                timeout=30,
            )
            msg = "Medical Discharge Order canceled in HMIS Physician Portal."
        else:
            now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
            now_cairo = get_cairo_now()
            reason_id = (reason or {}).get("id") or None
            payload = {
                "DischargeOrderGUID": str(uuid.uuid4()),
                "PatientGUID": pguid,
                "EpisodeGUID": eguid,
                "AdmissionDate": patient.get("admissionDate") or now_iso,
                "DischargeReasonGUID": reason_id,
                "DischargeDate": now_iso,
                "DischargeTime": now_cairo.strftime("%I:%M %p"),
                "CreatedBy": uid,
                "CreatedByName": "Telegram Admin",
            }
            if str(reason_id or "").strip().lower() == "death":
                payload["DeathDate"] = now_iso
            _hmis_post_json("MedicalModuleFinal/api/PhysicianPortal/InsertDischargeOrder", payload, timeout=30)
            msg = f"Medical Discharge Order inserted ({(reason or {}).get('name') or 'Routine'})."
        return {"ok": True, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "message": msg}
    except Exception as exc:
        return {"ok": False, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "message": str(exc)[:220]}


def hmis_pp_execute_progress_note(patient: dict[str, Any], note_text: str, requested_by: str = "") -> dict[str, Any]:
    """Saves a Physician Progress Note via MedicalModuleFinal/api/PhysicianPortal/SaveProgressNotes."""
    import uuid

    pguid, eguid, cguid = _hmis_pp_resolve_condition(patient)
    mrn = str(patient.get("mrn") or "N/A").strip()
    pname = str(patient.get("name") or mrn).strip()
    clean_note = str(note_text or "").strip()
    label = "Save Progress Note"
    if not eguid or not clean_note:
        return {"ok": False, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "message": "Missing episodeGUID or note text."}

    log(f"[HMIS Physician] SaveProgressNotes by chat={requested_by} | mrn={mrn} | ep={eguid} | dry_run={HMIS_PHYSICIAN_ACTIONS_DRY_RUN}")
    if HMIS_PHYSICIAN_ACTIONS_DRY_RUN:
        return {"ok": True, "dryRun": True, "actionLabel": label, "patientName": pname, "mrn": mrn, "message": f"[DRY-RUN] Would save progress note for {pname} ({mrn})."}

    try:
        _tok, uid = _hmis_get_token_info(force_refresh=False)
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
        payload = {
            "PatientProgressNotesGUID": str(uuid.uuid4()),
            "CreatedByGUID": uid,
            "AdmissionGUID": eguid,
            "ConditionGUID": cguid or None,
            "CreationDate": now_iso,
            "PatientGUID": pguid,
            "RoomCategoryGUID": patient.get("roomCategoryGuid") or None,
            "ProgressNotesDate": now_iso,
            "Notes": clean_note,
            "Subjective": None,
            "Objective": None,
            "Assesment": None,
            "Progress_Plan": None,
            "Goal": None,
            "IsByNurse": False,
        }
        _hmis_post_json("MedicalModuleFinal/api/PhysicianPortal/SaveProgressNotes", payload, timeout=30)
        return {"ok": True, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "message": "Progress note saved to HMIS Physician Portal."}
    except Exception as exc:
        return {"ok": False, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "message": str(exc)[:220]}


def hmis_pp_execute_consult(
    patient: dict[str, Any],
    specialty: dict[str, Any],
    consult_text: str,
    requested_by: str = "",
) -> dict[str, Any]:
    """Saves a Consultation Request via MedicalModuleFinal/api/PhysicianPortal/SaveConsultation."""
    import uuid

    pguid, eguid, cguid = _hmis_pp_resolve_condition(patient)
    mrn = str(patient.get("mrn") or "N/A").strip()
    pname = str(patient.get("name") or mrn).strip()
    spec_id = str((specialty or {}).get("id") or "").strip()
    spec_name = str((specialty or {}).get("name") or "Specialty").strip()
    reason = str(consult_text or "").strip()
    label = f"Consultation Request ({spec_name})"
    if not eguid or not spec_id or not reason:
        return {"ok": False, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "message": "Missing episode, specialty, or consultation reason."}

    log(f"[HMIS Physician] SaveConsultation by chat={requested_by} | mrn={mrn} | spec={spec_name} | dry_run={HMIS_PHYSICIAN_ACTIONS_DRY_RUN}")
    if HMIS_PHYSICIAN_ACTIONS_DRY_RUN:
        return {"ok": True, "dryRun": True, "actionLabel": label, "patientName": pname, "mrn": mrn, "message": f"[DRY-RUN] Would send consultation to {spec_name} for {pname} ({mrn})."}

    try:
        _tok, uid = _hmis_get_token_info(force_refresh=False)
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
        payload = {
            "AdmissionGUID": eguid,
            "ConditionGUID": cguid or None,
            "ConsultationFor": reason,
            "ConsultationReport": None,
            "ConsultationType": "Routine",
            "CreatedByGUID": uid,
            "CreationDate": now_iso,
            "HasEdit": False,
            "PatientConsultationRequestGUID": str(uuid.uuid4()),
            "PatientGUID": pguid,
            "PhysicianGUID": None,
            "RequestType": "Consultation",
            "SpecialtyGUID": spec_id,
        }
        _hmis_post_json("MedicalModuleFinal/api/PhysicianPortal/SaveConsultation", payload, timeout=30)
        return {"ok": True, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "message": f"Consultation request sent to {spec_name}."}
    except Exception as exc:
        return {"ok": False, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "message": str(exc)[:220]}


def _hmis_pi_compact_invoice(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "invoiceGuid": str(row.get("PatientInvoiceGUID") or row.get("InvoiceGUID") or row.get("ID") or "").strip(),
        "episodeGuid": str(row.get("PatientAdmissionGUID") or row.get("AdmissionGUID") or row.get("EpisodeGUID") or "").strip(),
        "patientGuid": str(row.get("PatientGUID") or "").strip(),
        "invoiceNo": str(row.get("PatientInvoiceCode") or row.get("InvoiceNumber") or row.get("Code") or row.get("SeqID") or "").strip(),
        "mrn": str(row.get("PatientBarcode") or row.get("PatientID") or row.get("MRN") or "").strip(),
        "patientName": str(row.get("EnglishFullName") or row.get("ArabicFullName") or row.get("PatientName") or "").strip(),
        "bed": str(row.get("BedName_EN") or row.get("BedName") or row.get("RoomName") or "").strip(),
        "structure": str(row.get("FloorStructureName_EN") or row.get("UnitName") or "").strip(),
        "status": str(row.get("InvoiceStatus") or row.get("Status") or row.get("StatusName") or "").strip(),
        "visitTypeGuid": str(row.get("VisitTypeGUID") or row.get("EpisodeTypeGUID") or "Inpatient").strip(),
        "medicalEntityGuid": str(row.get("MedicalEntityGUID") or HMIS_MEDICAL_ENTITY).strip(),
        "contractor": str(row.get("ContractorName") or row.get("CompanyName") or row.get("ContractorType") or "").strip(),
        "totalAmount": float(row.get("InvoiceNetAmount") or row.get("TotalNetAmount") or row.get("TotalAmount") or row.get("NetAmount") or 0),
        "patientShare": float(row.get("PatientShareAfterDiscount") or row.get("PatientShare") or row.get("TotalPatientShare") or 0),
        "remaining": float(row.get("CurrentRemaining") or row.get("TotalRemainingPaid") or row.get("Remaining") or row.get("RemainingAmount") or 0),
        "date": str(row.get("DateFrom") or row.get("InvoiceDate") or row.get("AdmissionDate") or "").strip(),
    }


def _hmis_pi_enrich_beds(invoices: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Enriches invoice records with live patient Bed, Unit, isAdmitted, and isEr flags."""
    if not invoices:
        return invoices
    try:
        inpatients = hmis_list_nurse_inpatients(search="")
        by_ep: dict[str, dict[str, Any]] = {}
        by_pat: dict[str, dict[str, Any]] = {}
        by_mrn: dict[str, dict[str, Any]] = {}
        for p in inpatients:
            if p.get("episodeGuid"):
                by_ep[p["episodeGuid"].lower()] = p
            if p.get("patientGuid"):
                by_pat[p["patientGuid"].lower()] = p
            if p.get("mrn"):
                by_mrn[hmis_normalize_mrn_core(p["mrn"])] = p
        for inv in invoices:
            m = (
                by_ep.get(str(inv.get("episodeGuid") or "").lower())
                or by_pat.get(str(inv.get("patientGuid") or "").lower())
                or by_mrn.get(hmis_normalize_mrn_core(inv.get("mrn") or ""))
            )
            if m:
                if not inv.get("episodeGuid") and m.get("episodeGuid"):
                    inv["episodeGuid"] = str(m.get("episodeGuid") or "").strip()
                if not inv.get("patientGuid") and m.get("patientGuid"):
                    inv["patientGuid"] = str(m.get("patientGuid") or "").strip()
                if not inv.get("bed"):
                    inv["bed"] = str(m.get("bed") or "").strip()
                if not inv.get("structure"):
                    inv["structure"] = str(m.get("structure") or "").strip()
                inv["isAdmitted"] = True
                inv["isEr"] = bool(m.get("isEr")) or _hmis_is_er_case(
                    inv.get("structure"), inv.get("bed"), inv.get("visitTypeGuid")
                )
            else:
                inv["isAdmitted"] = bool(inv.get("bed"))
                inv["isEr"] = _hmis_is_er_case(
                    inv.get("structure"), inv.get("bed"), inv.get("visitTypeGuid")
                )
    except Exception:
        for inv in invoices:
            inv.setdefault("isAdmitted", bool(inv.get("bed")))
            inv.setdefault("isEr", _hmis_is_er_case(inv.get("structure"), inv.get("bed"), inv.get("visitTypeGuid")))
    return invoices


def _hmis_pi_sort_key(inv: dict[str, Any]) -> tuple[int, str, int]:
    is_adm = bool(inv.get("isAdmitted"))
    bed = str(inv.get("bed") or "").lower()
    raw_no = re.sub(r"[^0-9]", "", str(inv.get("invoiceNo") or ""))
    seq_num = int(raw_no) if raw_no else 0
    return (0 if is_adm else 1, bed if is_adm else "", -seq_num)


def hmis_pi_list_open() -> list[dict[str, Any]]:
    """Lists Open Inpatient Invoices (live-verified: EpisodeTypeGUID=Inpatient, empty from/to), admitted first."""
    rows = _hmis_get_json(
        "BillingModule/api/PatientInvoice/GetInvoices",
        {
            "EpisodeTypeGUID": "Inpatient",
            "Code": "",
            "SelectedContractorGUID": "",
            "SelectedEmployeeGUID": "",
            "patientGUID": "",
            "admission": "",
            "status": "OpenedInvoices",
            "from": "",
            "to": "",
            "pageIndex": 1,
            "pageSize": 120,
        },
        timeout=45,
    )
    items = rows.get("Items") if isinstance(rows, dict) else (rows if isinstance(rows, list) else [])
    out = [_hmis_pi_compact_invoice(r) for r in (items or []) if isinstance(r, dict)]
    out = [x for x in out if x["invoiceGuid"] or x["episodeGuid"]]
    out = _hmis_pi_enrich_beds(out)
    out.sort(key=_hmis_pi_sort_key)
    return out[:100]


def hmis_pi_list_pending() -> list[dict[str, Any]]:
    """Lists Pending Invoices from GetPendingInvoices (falling back to GetInvoices status=PendingInvoice)."""
    _tok, uid = _hmis_get_token_info(force_refresh=False)
    rows = _hmis_get_json(
        "BillingModule/api/PatientInvoice/GetPendingInvoices",
        {"employeeGUID": uid, "medicalentity": HMIS_MEDICAL_ENTITY},
        timeout=45,
    )
    out = [_hmis_pi_compact_invoice(r) for r in (rows if isinstance(rows, list) else []) if isinstance(r, dict)]
    out = [x for x in out if x["invoiceGuid"] or x["episodeGuid"]]
    if not out:
        try:
            rows2 = _hmis_get_json(
                "BillingModule/api/PatientInvoice/GetInvoices",
                {
                    "EpisodeTypeGUID": "Inpatient",
                    "Code": "",
                    "SelectedContractorGUID": "",
                    "SelectedEmployeeGUID": "",
                    "patientGUID": "",
                    "admission": "",
                    "status": "PendingInvoice",
                    "from": "",
                    "to": "",
                    "pageIndex": 1,
                    "pageSize": 120,
                },
                timeout=45,
            )
            items2 = rows2.get("Items") if isinstance(rows2, dict) else (rows2 if isinstance(rows2, list) else [])
            out = [_hmis_pi_compact_invoice(r) for r in (items2 or []) if isinstance(r, dict)]
            out = [x for x in out if x["invoiceGuid"] or x["episodeGuid"]]
        except Exception:
            pass
    out = _hmis_pi_enrich_beds(out)
    out.sort(key=_hmis_pi_sort_key)
    return out[:100]


def hmis_pi_search(query: str) -> list[dict[str, Any]]:
    """Searches patient invoices by Patient Name, MRN, or Invoice Code."""
    q = str(query or "").strip()
    if not q:
        return hmis_pi_list_pending()
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    # 1. Try direct invoice search by code/admission
    try:
        now_c = get_cairo_now()
        dt_from = (now_c - datetime.timedelta(days=60)).strftime("%Y-%m-%d")
        dt_to = (now_c + datetime.timedelta(days=1)).strftime("%Y-%m-%d")
        rows = _hmis_get_json(
            "BillingModule/api/PatientInvoice/GetInvoices",
            {
                "EpisodeTypeGUID": "",
                "Code": q,
                "SelectedContractorGUID": "",
                "SelectedEmployeeGUID": "",
                "patientGUID": "",
                "admission": "",
                "status": "",
                "from": dt_from,
                "to": dt_to,
                "pageIndex": 1,
                "pageSize": 15,
            },
            timeout=45,
        )
        items = rows.get("Items") if isinstance(rows, dict) else (rows if isinstance(rows, list) else [])
        for r in items or []:
            if isinstance(r, dict):
                c = _hmis_pi_compact_invoice(r)
                key = c["invoiceGuid"] or c["episodeGuid"]
                if key and key not in seen:
                    seen.add(key)
                    out.append(c)
    except Exception:
        pass
    # 2. Also resolve via patient search -> episodes -> invoice header
    if len(out) < 5:
        try:
            matches = hmis_search_patients(q)
            for m in matches[:6]:
                cp = _hmis_compact_patient(m)
                pg = cp.get("patientGuid") or ""
                if not pg:
                    continue
                eps = hmis_get_patient_episodes(pg)
                for e in eps[:2]:
                    ce = _hmis_compact_episode(e)
                    eg = ce.get("visitGuid") or ""
                    if not eg:
                        continue
                    hdr = _hmis_get_json("BillingModule/api/PatientInvoice/GetInvoiceById", {"admissionGUIDOrInvoiceGUID": eg}, timeout=30)
                    if isinstance(hdr, list) and hdr:
                        hdr = hdr[0]
                    if isinstance(hdr, dict) and (hdr.get("PatientInvoiceGUID") or hdr.get("InvoiceGUID")):
                        c = _hmis_pi_compact_invoice(hdr)
                        if not c["patientName"]:
                            c["patientName"] = cp.get("name") or ""
                        if not c["mrn"]:
                            c["mrn"] = cp.get("mrn") or ""
                        if not c["episodeGuid"]:
                            c["episodeGuid"] = eg
                        if not c["patientGuid"]:
                            c["patientGuid"] = pg
                        key = c["invoiceGuid"] or c["episodeGuid"]
                        if key and key not in seen:
                            seen.add(key)
                            out.append(c)
        except Exception:
            pass
    return _hmis_pi_enrich_beds(out[:15])


def _hmis_pi_extract_lines_and_totals(
    hdr: dict[str, Any],
    inv_kind: str = "inpatient",
) -> tuple[list[dict[str, Any]], dict[str, float]]:
    """Extracts active invoice lines from InvoiceDetails (or fallback keys) and computes exact HMIS totals."""
    raw_lines = hdr.get("InvoiceDetails") or hdr.get("PatientInvoiceDetails") or hdr.get("Details") or []
    all_lines = [ln for ln in raw_lines if isinstance(ln, dict) and not ln.get("IsRemoved")]
    fb_before = 0.0
    fb_disc = 0.0
    fb_after = 0.0
    fb_pat = 0.0
    fb_comp = 0.0
    for ln in all_lines:
        qty = float(ln.get("Qty") if ln.get("Qty") is not None else (ln.get("LineQuantity") if ln.get("LineQuantity") is not None else (ln.get("Quantity") or 1)))
        up = float(ln.get("LinePrice") or ln.get("Price") or 0)
        orig = float(ln.get("OriginalAmount") or ln.get("NetAmount") or (qty * up))
        disc_ln = float(ln.get("ContractDiscount") or 0) + float(ln.get("TotalOtherDiscountValue") or 0)
        after_ln = float(
            ln.get("LinePriceAfterContractDiscount")
            if ln.get("LinePriceAfterContractDiscount") is not None
            else (ln.get("NetAmount") if ln.get("NetAmount") is not None else max(0.0, orig - disc_ln))
        )
        ps, cs = _hmis_invoice_line_shares(ln, inv_kind)
        fb_before += orig
        fb_disc += disc_ln
        fb_after += after_ln
        fb_pat += ps
        fb_comp += cs

    tot_sf, _, _, tot_ms, _, _ = _hmis_invoice_fees(hdr)
    gross = float(hdr.get("InvoiceTotal") or hdr.get("OriginalTotal") or fb_before)
    disc = float(hdr.get("TotalContractDiscount") or fb_disc)
    net = float(hdr.get("InvoiceNetAmount") or hdr.get("TotalNetAmount") or (fb_after + tot_sf + tot_ms))
    comp = float(hdr.get("CompanyShareAfterDiscount") or hdr.get("CompanyShare") or fb_comp)
    pat = float(hdr.get("PatientShareAfterDiscount") or hdr.get("PatientShare") or fb_pat)
    paid = float(hdr.get("TotalPayments") or hdr.get("PaidAmount") or 0)
    rem_raw = hdr.get("CurrentRemaining") if hdr.get("CurrentRemaining") is not None else hdr.get("TotalRemainingPaid")
    rem = float(rem_raw) if rem_raw is not None else max(0.0, (pat if pat > 0 else net) - paid)
    return all_lines, {
        "gross": gross,
        "disc": disc,
        "tot_sf": tot_sf,
        "tot_ms": tot_ms,
        "net": net,
        "comp": comp,
        "pat": pat,
        "paid": paid,
        "rem": rem,
    }


def hmis_pi_get_section(inv: dict[str, Any], section: str) -> tuple[str, Optional[tuple[str, str]]]:
    """Fetches a read-only section for a Patient Invoice. Returns (text, optional_(filename, html_str))."""
    sec = str(section or "summary").strip().lower()
    iguid = str(inv.get("invoiceGuid") or "").strip()
    eguid = str(inv.get("episodeGuid") or "").strip()
    pguid = str(inv.get("patientGuid") or "").strip()

    if sec == "summary":
        hdr = None
        if eguid:
            try:
                hdr = _hmis_get_json(
                    "BillingModuleHeaderOnly/api/PatientInvoice/GetPatientInvoiceHeaderIfExists",
                    {"admissionGUID": eguid},
                    timeout=60,
                )
            except Exception:
                hdr = None
        if isinstance(hdr, list) and hdr:
            hdr = hdr[0]
        if not isinstance(hdr, dict):
            hdr = _hmis_get_json(
                "BillingModule/api/PatientInvoice/GetInvoiceById",
                {"admissionGUIDOrInvoiceGUID": iguid or eguid},
                timeout=30,
            )
            if isinstance(hdr, list) and hdr:
                hdr = hdr[0]
        rem_so = None
        if pguid and (iguid or (isinstance(hdr, dict) and hdr.get("PatientInvoiceGUID"))):
            try:
                rem_so = _hmis_get_json(
                    "BillingModule/api/PatientInvoice/GetSOInvoiceRemaining",
                    {"Patient": pguid, "PatientInvoiceGUID": iguid or str(hdr.get("PatientInvoiceGUID") or "")},
                    timeout=25,
                )
            except Exception:
                rem_so = None
        lines: list[str] = []
        if isinstance(hdr, dict):
            bed_lbl = str(inv.get("bed") or hdr.get("BedName_EN") or hdr.get("BedName") or "").strip()
            unit_lbl = str(inv.get("structure") or hdr.get("FloorStructureName_EN") or "").strip()
            is_er_inv = bool(inv.get("isEr")) or _hmis_is_er_case(unit_lbl, bed_lbl, inv.get("visitTypeGuid") or hdr.get("VisitTypeGUID"))
            is_adm_inv = bool(inv.get("isAdmitted")) if "isAdmitted" in inv else bool(bed_lbl)
            inv_kind = "er" if is_er_inv else "inpatient"
            all_lines, totals = _hmis_pi_extract_lines_and_totals(hdr, inv_kind=inv_kind)

            inv_code = str(hdr.get("PatientInvoiceCode") or hdr.get("SeqID") or hdr.get("InvoiceNumber") or inv.get("invoiceNo") or "Draft / Open").strip()
            status = str(hdr.get("InvoiceStatus") or hdr.get("Status") or inv.get("status") or "N/A").strip()
            contractor = str(hdr.get("ContractorName") or hdr.get("ContractorType") or inv.get("contractor") or ("Cash" if str(hdr.get("FinancialStatusGUID") or "") == "Cash" else "—")).strip()

            lines.append(f"• Invoice #: {inv_code}")
            if bed_lbl:
                er_prefix = "ER — " if is_er_inv else ""
                lines.append(f"• Bed: {er_prefix}{bed_lbl}" + (f" ({unit_lbl})" if unit_lbl else ""))
            elif is_er_inv:
                lines.append("• Location: ER")
            elif not is_adm_inv:
                lines.append("• Admission: Out (Not Admitted)")
            disc_info = _hmis_pi_fetch_applied_discounts(hdr, all_lines, iguid=iguid)
            lines.extend([
                f"• Status: {status}",
                f"• Contractor: {contractor}",
                f"• Line Items: {len(all_lines)}",
                f"• Gross Total: {hmis_format_money(totals['gross'])} EGP",
                *_hmis_pi_format_discount_lines(disc_info),
            ])
            if totals["tot_sf"] > 0:
                lines.append(f"• Service Fees: {hmis_format_money(totals['tot_sf'])} EGP")
            if totals["tot_ms"] > 0:
                lines.append(f"• Medical Stamp: {hmis_format_money(totals['tot_ms'])} EGP")
            lines.extend([
                f"• Net Total: {hmis_format_money(totals['net'])} EGP",
                f"• Company Share: {hmis_format_money(totals['comp'])} EGP",
                f"• Patient Share: {hmis_format_money(totals['pat'])} EGP",
                f"• Paid: {hmis_format_money(totals['paid'])} EGP",
                f"• Remaining Balance: {hmis_format_money(totals['rem'])} EGP",
            ])
            if hdr.get("Notes") or hdr.get("InvoiceNotes"):
                lines.append(f"• Note: {str(hdr.get('Notes') or hdr.get('InvoiceNotes')).strip()[:200]}")
        if rem_so not in (None, "", 0, 0.0):
            lines.append(f"• SO Remaining: {rem_so}")
        return ("\n".join(lines) or "No invoice header details found."), None

    if sec == "payments":
        rows = _hmis_get_json("BillingModule/api/PatientInvoice/GetPaymentHistory", {"episodeGUID": eguid}, timeout=30)
        if not isinstance(rows, list) or not rows:
            return "No payment history found for this episode.", None
        lines = []
        for r in rows[:15]:
            if isinstance(r, dict):
                dt = hmis_format_dt(r.get("PaymentDate") or r.get("CreationDate") or r.get("Date"))
                amt = hmis_format_money(r.get("Amount") or r.get("PaidAmount") or 0)
                pm = str(r.get("PaymentMethod") or r.get("Type") or r.get("ReceiptNo") or "").strip()
                lines.append(f"• {dt} — {amt} EGP" + (f" ({pm})" if pm else ""))
        return ("\n".join(lines) or "No payments recorded."), None

    if sec == "discounts":
        lines = ["🏷 Invoice Discounts:"]
        resolved_iguid = iguid
        hdr_disc: dict[str, Any] = {}
        if not resolved_iguid and eguid:
            try:
                hdr_lookup = _hmis_get_json_cached(
                    "BillingModuleHeaderOnly/api/PatientInvoice/GetPatientInvoiceHeaderIfExists",
                    {"admissionGUID": eguid},
                    timeout=45,
                )
                if isinstance(hdr_lookup, list) and hdr_lookup:
                    hdr_lookup = hdr_lookup[0]
                if isinstance(hdr_lookup, dict):
                    hdr_disc = hdr_lookup
                    resolved_iguid = str(hdr_lookup.get("PatientInvoiceGUID") or "").strip()
            except Exception:
                pass
        disc_info = _hmis_pi_fetch_applied_discounts(hdr_disc, [], iguid=resolved_iguid)
        if disc_info["contract_disc"] > 0:
            lines.append(f"• Contract Discount: {hmis_format_money(disc_info['contract_disc'])} EGP")
        if disc_info["items"]:
            for it in disc_info["items"][:12]:
                lines.append(f"  - {it['label']}: {hmis_format_money(it['amount'])} EGP")
            lines.append(f"• Total Applied Discount: {hmis_format_money(disc_info['applied_disc'])} EGP")
        elif disc_info["applied_disc"] > 0:
            lines.append(f"• Total Applied Discount: {hmis_format_money(disc_info['applied_disc'])} EGP")
        else:
            lines.append("  - None recorded")
        return "\n".join(lines), None

    if sec == "non_reviewed":
        _tok, uid = _hmis_get_token_info(force_refresh=False)
        now_c = get_cairo_now()
        dt_from = (now_c - datetime.timedelta(days=14)).strftime("%Y-%m-%d")
        dt_to = (now_c + datetime.timedelta(days=1)).strftime("%Y-%m-%d")
        lines = ["🔎 Non-Reviewed Transactions (14d):"]
        try:
            nr = _hmis_get_json(
                "Billing_For2026_NoRecalc/api/PatientInvoice/GetNonReviewedTransactions",
                {"userId": uid, "fromDate": dt_from, "toDate": dt_to, "isSeen": False},
                timeout=30,
            )
            if isinstance(nr, list) and nr:
                for x in nr[:10]:
                    if isinstance(x, dict):
                        nm = str(x.get("ServiceName") or x.get("ItemName") or x.get("PatientName") or "Item").strip()
                        amt = hmis_format_money(x.get("Total") or x.get("Price") or 0)
                        lines.append(f"  - {nm}: {amt} EGP")
            else:
                lines.append("  - None")
        except Exception as e:
            lines.append(f"  - Unavailable ({type(e).__name__})")
        lines.append("\n⏳ Needs Approval:")
        try:
            na = _hmis_get_json("BillingModule/api/PatientInvoice/GetTransactionsNeedApproval", {"employeeGUID": uid}, timeout=30)
            if isinstance(na, list) and na:
                for x in na[:10]:
                    if isinstance(x, dict):
                        nm = str(x.get("ServiceName") or x.get("PatientName") or "Transaction").strip()
                        lines.append(f"  - {nm}")
            else:
                lines.append("  - None")
        except Exception as e:
            lines.append(f"  - Unavailable ({type(e).__name__})")
        return "\n".join(lines), None

    if sec == "log":
        rows = _hmis_get_json("BillingModule/api/PatientInvoice/GetInvoiceLog", {"PatientInvoiceGUID": iguid}, timeout=30) if iguid else []
        if not isinstance(rows, list) or not rows:
            return "No audit log entries found for this invoice.", None
        lines = []
        for r in rows[:15]:
            if isinstance(r, dict):
                dt = hmis_format_dt(r.get("LogDate") or r.get("CreationDate") or r.get("Date"))
                act = str(r.get("Action") or r.get("Description") or r.get("LogType") or "").strip()
                usr = str(r.get("UserName") or r.get("EmployeeName") or "").strip()
                lines.append(f"• {dt} — {act}" + (f" ({usr})" if usr else ""))
        return ("\n".join(lines) or "No log entries found."), None

    if sec == "print_html":
        hdr = _hmis_get_json("BillingModuleHeaderOnly/api/PatientInvoice/GetPatientInvoiceHeaderIfExists", {"admissionGUID": eguid}, timeout=60) if eguid else None
        if isinstance(hdr, list) and hdr:
            hdr = hdr[0]
        if not isinstance(hdr, dict):
            return "Unable to load printable invoice header.", None
        logo_uri = _hmis_fetch_logo_data_uri()
        is_er_inv = bool(inv.get("isEr")) or _hmis_is_er_case(inv.get("structure"), inv.get("bed"), inv.get("visitTypeGuid") or hdr.get("VisitTypeGUID"))
        inv_kind = "er" if is_er_inv else "inpatient"
        all_lines, _totals = _hmis_pi_extract_lines_and_totals(hdr, inv_kind=inv_kind)
        pinfo = {
            "EnglishFullName": inv.get("patientName") or hdr.get("EnglishFullName") or "",
            "PatientBarcode": inv.get("mrn") or hdr.get("PatientBarcode") or "",
            "FinancialStatusGUID": hdr.get("FinancialStatusGUID") or "",
            "ContractorName": hdr.get("ContractorName") or inv.get("contractor") or "",
        }
        sec_html = _hmis_build_invoice_section(logo_uri, pinfo, inv_kind, hdr, all_lines)
        doc_html = hmis_combine_category_html(
            f"{'ER ' if is_er_inv else ''}Invoice — {inv.get('patientName') or inv.get('mrn')}",
            "ER Invoice" if is_er_inv else "Inpatient Invoice",
            str(inv.get("patientName") or ""),
            str(inv.get("mrn") or ""),
            [("Invoice", sec_html)],
        )
        fname = f"{'ER_' if is_er_inv else ''}Invoice_{hmis_sanitize_filename(str(inv.get('mrn') or inv.get('invoiceNo') or 'patient'))}.html"
        return f"Printable HTML invoice generated ({len(all_lines)} line items) and sent directly to Telegram.", (fname, doc_html)

    return f"Unsupported invoice section: {sec}", None


_HMIS_INVOICE_ACTION_LABELS: Final[dict[str, str]] = {
    "approve": "Approve Invoice",
    "close": "Close Invoice",
    "reopen": "Reopen Invoice",
    "accountant": "Accountant Apply Action",
    "full_recalc": "Full Recalculate Invoice",
    "partial_recalc": "Partial Recalculate Invoice",
}


_hmis_employee_safe_cache: dict[str, Optional[str]] = {}


def _hmis_get_employee_safe_guid(uid: str) -> Optional[str]:
    """Resolves the employee's default SafeGUID via GetSafeForEmployee (cached per uid)."""
    if not uid:
        return None
    if uid in _hmis_employee_safe_cache:
        return _hmis_employee_safe_cache[uid]
    safe_guid: Optional[str] = None
    try:
        rows = _hmis_get_json("BillingModule/api/PatientInvoice/GetSafeForEmployee", {"employeeGUID": uid}, timeout=15)
        if isinstance(rows, list) and rows and isinstance(rows[0], dict):
            val = str(rows[0].get("SafeGUID") or "").strip()
            safe_guid = val or None
    except Exception:
        safe_guid = None
    _hmis_employee_safe_cache[uid] = safe_guid
    return safe_guid


def _hmis_build_close_invoice_payload(
    eguid: str,
    iguid: str,
    uid: str,
    safe_guid: Optional[str],
    inv: dict[str, Any],
    hdr: dict[str, Any],
) -> dict[str, Any]:
    """Builds the full CloseInvoice payload matching BillingModule PatientInvoice.prototype.CloseInvoice."""
    inv_no = str(inv.get("invoiceNo") or "").strip()
    is_er_inv = bool(inv.get("isEr")) or _hmis_is_er_case(
        inv.get("structure"), inv.get("bed"), inv.get("visitTypeGuid") or hdr.get("EpisodeTypeGUID") or hdr.get("VisitTypeGUID")
    )
    ep_type = (
        hdr.get("EpisodeTypeGUID")
        or inv.get("visitTypeGuid")
        or ("ER" if is_er_inv else "Inpatient")
    )
    return {
        "ID": eguid,
        "Code": uid,
        "Name": safe_guid,
        "ValueList": [],
        "ValueObject": {
            "PatientInvoiceGUID": iguid or hdr.get("PatientInvoiceGUID") or hdr.get("InvoiceGUID"),
            "DateFrom": hdr.get("DateFrom") or inv.get("date"),
            "CloseDate": hdr.get("CloseDate"),
            "PhysicianPayAll": hdr.get("PhysicianPayAll"),
            "PatientAdmissionGUID": hdr.get("PatientAdmissionGUID") or eguid,
            "PatientInvoiceCode": hdr.get("SeqID") or hdr.get("PatientInvoiceCode") or inv_no or None,
            "PatientInvoiceDescription": hdr.get("PatientInvoiceDescription"),
            "InvoiceTotal": hdr.get("InvoiceTotal"),
            "InvoiceStatus": hdr.get("InvoiceStatus") or inv.get("status") or "Opened",
            "DoesNeedRecalculation": hdr.get("DoesNeedRecalculation"),
            "AdmittingPhysicianGUID": hdr.get("AdmittingPhysicianGUID"),
            "CompanyShare": hdr.get("CompanyShare"),
            "PatientShare": hdr.get("PatientShare"),
            "TotalItems": hdr.get("TotalItems"),
            "TotalServices": hdr.get("TotalServices"),
            "TotalPackages": hdr.get("TotalPackages"),
            "MedicalStamp": hdr.get("MedicalStamp"),
            "ServiceFees": hdr.get("ServiceFees"),
            "DiscountServiceFeesGUID": hdr.get("DiscountServiceFeesGUID"),
            "ServiceFeesAfterDiscount": hdr.get("ServiceFeesAfterDiscount"),
            "DiscountServiceFeesValue": hdr.get("DiscountServiceFeesValue"),
            "PatientShareServiceFees": hdr.get("PatientShareServiceFees"),
            "CompanyShareServiceFees": hdr.get("CompanyShareServiceFees"),
            "PatientShareMedicalStamp": hdr.get("PatientShareMedicalStamp"),
            "CompanyShareMedicalStamp": hdr.get("CompanyShareMedicalStamp"),
            "InvoiceNetAmount": hdr.get("InvoiceNetAmount"),
            "TotalNetAmount": hdr.get("TotalNetAmount"),
            "EpisodeTypeGUID": ep_type,
            "PaymentBy": hdr.get("PaymentBy") or "Patient",
            "Notes": hdr.get("Notes"),
        },
        "ValueObject2": None,
    }


def hmis_pi_execute_action(inv: dict[str, Any], action: str, requested_by: str = "") -> dict[str, Any]:
    """Executes Approve / Close / Reopen / Accountant / FullRecalc / PartialRecalc on live HMIS Billing."""
    t0 = time.monotonic()
    act = str(action or "").strip().lower()
    label = _HMIS_INVOICE_ACTION_LABELS.get(act, act)
    iguid = str(inv.get("invoiceGuid") or "").strip()
    eguid = str(inv.get("episodeGuid") or "").strip()
    mrn = str(inv.get("mrn") or "N/A").strip()
    pname = str(inv.get("patientName") or mrn).strip()
    inv_no = str(inv.get("invoiceNo") or "").strip()
    cached_hdr: dict[str, Any] = {}

    if act not in _HMIS_INVOICE_ACTION_LABELS:
        return {"ok": False, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "invoiceNo": inv_no, "message": f"Unsupported action: {act}"}
    if not eguid and iguid and act in ("close", "reopen"):
        try:
            inv_lookup = _hmis_get_json("BillingModule/api/PatientInvoice/GetInvoiceById", {"admissionGUIDOrInvoiceGUID": iguid}, timeout=30)
            if isinstance(inv_lookup, list) and inv_lookup:
                inv_lookup = inv_lookup[0]
            if isinstance(inv_lookup, dict):
                cached_hdr = inv_lookup
                eguid = str(inv_lookup.get("PatientAdmissionGUID") or inv_lookup.get("AdmissionGUID") or inv_lookup.get("EpisodeGUID") or "").strip()
                if not iguid:
                    iguid = str(inv_lookup.get("PatientInvoiceGUID") or inv_lookup.get("InvoiceGUID") or "").strip()
        except Exception:
            pass
    if not iguid and eguid and act in ("approve", "close", "full_recalc", "partial_recalc", "accountant"):
        try:
            hdr_lookup = _hmis_get_json("BillingModuleHeaderOnly/api/PatientInvoice/GetPatientInvoiceHeaderIfExists", {"admissionGUID": eguid}, timeout=30)
            if isinstance(hdr_lookup, list) and hdr_lookup:
                hdr_lookup = hdr_lookup[0]
            if isinstance(hdr_lookup, dict):
                cached_hdr = hdr_lookup
                iguid = str(hdr_lookup.get("PatientInvoiceGUID") or hdr_lookup.get("InvoiceGUID") or "").strip()
        except Exception:
            pass
    if not iguid and act in ("approve", "full_recalc", "partial_recalc", "accountant"):
        return {"ok": False, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "invoiceNo": inv_no, "message": "Missing PatientInvoiceGUID."}
    if not eguid and act in ("close", "reopen"):
        return {"ok": False, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "invoiceNo": inv_no, "message": "Missing Episode/Admission GUID."}

    log(f"[HMIS Invoice] {label} by chat={requested_by} | mrn={mrn} | inv={iguid} | dry_run={HMIS_INVOICE_ACTIONS_DRY_RUN}")
    if HMIS_INVOICE_ACTIONS_DRY_RUN:
        elapsed_ms = int((time.monotonic() - t0) * 1000)
        return {"ok": True, "dryRun": True, "actionLabel": label, "patientName": pname, "mrn": mrn, "invoiceNo": inv_no, "elapsedMs": elapsed_ms, "message": f"[DRY-RUN] Would execute {label} for {pname} ({mrn})."}

    try:
        _tok, uid = _hmis_get_token_info(force_refresh=False)
        if act == "approve":
            _hmis_get_json("BillingModule/api/PatientInvoice/ApproveInvoice", {"invoiceGUID": iguid, "userId": uid, "action": "Approve"}, timeout=30)
            msg = "Invoice approved successfully."
        elif act == "close":
            hdr = cached_hdr
            if not hdr or "InvoiceNetAmount" not in hdr:
                try:
                    hdr_live = _hmis_get_json("BillingModuleHeaderOnly/api/PatientInvoice/GetPatientInvoiceHeaderIfExists", {"admissionGUID": eguid}, timeout=30)
                    if isinstance(hdr_live, list) and hdr_live:
                        hdr_live = hdr_live[0]
                    if isinstance(hdr_live, dict):
                        hdr = hdr_live
                        if not iguid:
                            iguid = str(hdr_live.get("PatientInvoiceGUID") or hdr_live.get("InvoiceGUID") or "").strip()
                except Exception:
                    pass
            if not hdr and (iguid or eguid):
                try:
                    hdr_fb = _hmis_get_json("BillingModule/api/PatientInvoice/GetInvoiceById", {"admissionGUIDOrInvoiceGUID": iguid or eguid}, timeout=30)
                    if isinstance(hdr_fb, list) and hdr_fb:
                        hdr_fb = hdr_fb[0]
                    if isinstance(hdr_fb, dict):
                        hdr = hdr_fb
                except Exception:
                    pass
            safe_guid = _hmis_get_employee_safe_guid(uid)
            close_payload = _hmis_build_close_invoice_payload(eguid, iguid, uid, safe_guid, inv, hdr if isinstance(hdr, dict) else {})
            _hmis_post_json(
                "BillingModuleRecalcNew2/api/PatientInvoice/CloseInvoice",
                close_payload,
                timeout=45,
            )
            with _hmis_cache_lock:
                _hmis_episode_cache.clear()
            msg = "Invoice closed successfully."
        elif act == "reopen":
            _hmis_get_json(
                "BillingModule/api/PatientInvoice/ReopenInvoice",
                {
                    "admissionGUID": eguid,
                    "empGUID": uid,
                    "EpisodeTypeGUID": inv.get("visitTypeGuid") or "Inpatient",
                    "clinic": inv.get("medicalEntityGuid") or HMIS_MEDICAL_ENTITY,
                },
                timeout=30,
            )
            msg = "Invoice reopened successfully."
        elif act == "accountant":
            _hmis_post_json(
                "BillingModule/api/PatientInvoice/AccountantApplyAction",
                {"PatientInvoiceGUID": iguid, "EmployeeGUID": uid, "Action": "Approve"},
                timeout=30,
            )
            msg = "Accountant action applied successfully."
        elif act == "full_recalc":
            _hmis_post_json(
                "Billing2026/api/PatientInvoice/FullRecalculate",
                {"ID": iguid, "Code": uid, "ValueList": []},
                timeout=90,
            )
            msg = "Full invoice recalculation completed."
        else:
            _hmis_get_json("BillingModule/api/PatientInvoice/PartialReCalculate", {"invoiceGUID": iguid}, timeout=60)
            msg = "Partial invoice recalculation completed."

        if act in ("full_recalc", "partial_recalc") and eguid:
            with _hmis_cache_lock:
                _hmis_episode_cache.clear()
            try:
                refreshed = _hmis_get_json("BillingModuleHeaderOnly/api/PatientInvoice/GetPatientInvoiceHeaderIfExists", {"admissionGUID": eguid}, timeout=45)
                if isinstance(refreshed, list) and refreshed:
                    refreshed = refreshed[0]
                if isinstance(refreshed, dict):
                    is_er_r = bool(inv.get("isEr")) or _hmis_is_er_case(inv.get("structure"), inv.get("bed"), inv.get("visitTypeGuid") or refreshed.get("VisitTypeGUID"))
                    _, tot_r = _hmis_pi_extract_lines_and_totals(refreshed, inv_kind="er" if is_er_r else "inpatient")
                    msg += f" Updated Net: {hmis_format_money(tot_r['net'])} EGP | Remaining: {hmis_format_money(tot_r['rem'])} EGP."
            except Exception:
                pass

        elapsed_ms = int((time.monotonic() - t0) * 1000)
        return {"ok": True, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "invoiceNo": inv_no, "elapsedMs": elapsed_ms, "message": f"{msg} ({elapsed_ms}ms)"}
    except Exception as exc:
        elapsed_ms = int((time.monotonic() - t0) * 1000)
        return {"ok": False, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "invoiceNo": inv_no, "elapsedMs": elapsed_ms, "message": str(exc)[:220]}


def hmis_pi_execute_action_batch(
    invoices: list[dict[str, Any]],
    action: str,
    requested_by: str = "",
) -> dict[str, Any]:
    """Executes a Patient Invoice write action (full_recalc, partial_recalc, close) across multiple invoices."""
    from concurrent.futures import ThreadPoolExecutor

    t0 = time.time()
    act = str(action or "").strip().lower()
    action_labels = {
        "full_recalc": "🔄 Full Recalculate",
        "partial_recalc": "⚡ Partial Recalculate",
        "close": "🔒 Close Invoice",
        "approve": "✅ Approve Invoice",
        "reopen": "🔓 Reopen Invoice",
        "accountant": "🧾 Accountant Apply Action",
    }
    label = action_labels.get(act, act or "Invoice Action")
    valid_invs = [inv for inv in (invoices or []) if isinstance(inv, dict)]
    if not valid_invs:
        return {
            "okCount": 0,
            "failCount": 0,
            "total": 0,
            "elapsedMs": 0,
            "dryRun": False,
            "actionLabel": label,
            "results": [],
        }

    def _run_one(inv: dict[str, Any]) -> dict[str, Any]:
        try:
            res = hmis_pi_execute_action(inv, act, requested_by=requested_by)
        except Exception as exc:
            res = {
                "ok": False,
                "dryRun": False,
                "actionLabel": label,
                "patientName": str(inv.get("patientName") or "Patient"),
                "mrn": str(inv.get("mrn") or "N/A"),
                "invoiceNo": str(inv.get("invoiceNo") or ""),
                "message": str(exc)[:180],
            }
        res["bed"] = str(inv.get("bed") or "").strip()
        return res

    max_workers = min(3, len(valid_invs))
    if max_workers <= 1:
        results = [_run_one(inv) for inv in valid_invs]
    else:
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            results = list(pool.map(_run_one, valid_invs))

    ok_count = sum(1 for r in results if r.get("ok"))
    fail_count = len(results) - ok_count
    dry_run = any(bool(r.get("dryRun")) for r in results)
    elapsed_ms = int((time.time() - t0) * 1000)
    log(
        f"[HMIS Invoice Batch] action={act} | total={len(results)} | ok={ok_count} | fail={fail_count} | "
        f"elapsed={elapsed_ms}ms | by={requested_by}"
    )
    return {
        "okCount": ok_count,
        "failCount": fail_count,
        "total": len(results),
        "elapsedMs": elapsed_ms,
        "dryRun": dry_run,
        "actionLabel": label,
        "results": results,
    }


def hmis_pi_execute_note(inv: dict[str, Any], note_text: str, requested_by: str = "") -> dict[str, Any]:
    """Saves an Invoice Note via BillingModule/api/PatientInvoice/SaveNote."""
    iguid = str(inv.get("invoiceGuid") or "").strip()
    mrn = str(inv.get("mrn") or "N/A").strip()
    pname = str(inv.get("patientName") or mrn).strip()
    inv_no = str(inv.get("invoiceNo") or "").strip()
    clean_note = str(note_text or "").strip()
    label = "Save Invoice Note"
    if not iguid or not clean_note:
        return {"ok": False, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "invoiceNo": inv_no, "message": "Missing PatientInvoiceGUID or note text."}

    log(f"[HMIS Invoice] SaveNote by chat={requested_by} | mrn={mrn} | inv={iguid} | dry_run={HMIS_INVOICE_ACTIONS_DRY_RUN}")
    if HMIS_INVOICE_ACTIONS_DRY_RUN:
        return {"ok": True, "dryRun": True, "actionLabel": label, "patientName": pname, "mrn": mrn, "invoiceNo": inv_no, "message": f"[DRY-RUN] Would save note on invoice {inv_no or iguid}."}

    try:
        _hmis_post_json("BillingModule/api/PatientInvoice/SaveNote", {"ID": iguid, "ValueString": clean_note}, timeout=30)
        return {"ok": True, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "invoiceNo": inv_no, "message": "Invoice note saved successfully."}
    except Exception as exc:
        return {"ok": False, "dryRun": False, "actionLabel": label, "patientName": pname, "mrn": mrn, "invoiceNo": inv_no, "message": str(exc)[:220]}


def _hmis_process_job(job: dict[str, Any]) -> None:
    action = str(job.get("action") or "").strip().lower()
    session_id = str(job.get("sessionId") or "").strip()
    chat_id = str(job.get("chatId") or "").strip()
    payload = job.get("payload") if isinstance(job.get("payload"), dict) else {}
    if not action or not chat_id:
        return

    try:
        if action == "nurse_discharge_list":
            search = str(payload.get("search") or "").strip()
            cases = hmis_list_nurse_discharge_cases(search=search)
            _hmis_post_callback({
                "event": "nurse_discharge_list",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                "search": search,
                "cases": cases,
            })
            return

        if action == "nurse_discharge_exec":
            case = payload.get("case") if isinstance(payload.get("case"), dict) else {}
            act = str(payload.get("action") or "").strip()
            requested_by = str(payload.get("requestedByChatId") or chat_id)
            result = hmis_execute_nurse_discharge_action(case, act, requested_by=requested_by)
            if _hmis_get_tg_token():
                icon = ("🧪" if result.get("dryRun") else "✅") if result.get("ok") else "❌"
                txt = (
                    f"{icon} {result.get('actionLabel') or act}\n"
                    f"• Patient: {result.get('patientName') or 'Patient'}\n"
                    f"• Bed: {result.get('bed') or 'N/A'} | MRN: {result.get('mrn') or 'N/A'}\n"
                    f"• Result: {result.get('message') or ''}"
                )
                markup = {
                    "inline_keyboard": [
                        [
                            {"text": "🔄 Refresh List", "callback_data": f"cc:nd_r:{session_id}"},
                            {"text": "❌ Close", "callback_data": f"cc:nd_x:{session_id}"},
                        ]
                    ]
                }
                ok_d, _ = _hmis_edit_or_send_telegram_text_direct(chat_id, txt, payload.get("statusMessageId"), reply_markup=markup)
                if ok_d:
                    return
            _hmis_post_callback({
                "event": "nurse_discharge_result",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                **result,
            })
            return

        if action == "nurse_discharge_batch_exec":
            cases = payload.get("cases") if isinstance(payload.get("cases"), list) else []
            act = str(payload.get("action") or "").strip()
            requested_by = str(payload.get("requestedByChatId") or chat_id)
            batch_res = hmis_execute_nurse_discharge_batch(cases, act, requested_by=requested_by)
            if _hmis_get_tg_token():
                icon = "🧪" if batch_res.get("dryRun") else ("✅" if batch_res.get("failCount") == 0 else "⚠️")
                lines = [
                    f"{icon} Batch {batch_res.get('actionLabel')} ({batch_res.get('okCount')}/{batch_res.get('total')} succeeded · {batch_res.get('elapsedMs')}ms)",
                ]
                for r in (batch_res.get("results") or [])[:15]:
                    st_ic = "✅" if r.get("ok") else "❌"
                    lines.append(f"{st_ic} {r.get('bed') or 'Bed'} — {r.get('patientName') or r.get('mrn')}: {str(r.get('message') or '')[:90]}")
                markup = {
                    "inline_keyboard": [
                        [
                            {"text": "🔄 Refresh List", "callback_data": f"cc:nd_r:{session_id}"},
                            {"text": "❌ Close", "callback_data": f"cc:nd_x:{session_id}"},
                        ]
                    ]
                }
                ok_d, _ = _hmis_edit_or_send_telegram_text_direct(chat_id, "\n".join(lines), payload.get("statusMessageId"), reply_markup=markup)
                if ok_d:
                    return
            _hmis_post_callback({
                "event": "nurse_discharge_batch_result",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                **batch_res,
            })
            return

        if action == "nurse_doctor_call_patients":
            search = str(payload.get("search") or "").strip()
            patients = hmis_list_nurse_inpatients(search=search)
            groups = hmis_list_doctor_call_groups()
            _hmis_post_callback({
                "event": "nurse_doctor_call_patients",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                "search": search,
                "patients": patients,
                "groups": groups,
            })
            return

        if action == "nurse_doctor_call_recent":
            calls = hmis_list_recent_doctor_calls(days=int(payload.get("days") or 2))
            if _hmis_get_tg_token():
                lines = [f"📋 Recent HMIS Doctor Calls ({len(calls)})"]
                if not calls:
                    lines.append("No Doctor Calls found in the last 48 hours.")
                else:
                    for i, c in enumerate(calls[:10], 1):
                        dt = str(c.get("date") or "").replace("T", " ").split(".")[0]
                        summary_line = str(c.get("content") or "").replace("\r\n", " | ").replace("\r", " | ").replace("\n", " | ")[:95]
                        lines.append(f"{i}. [{c.get('status') or 'Open'}] {c.get('groupName') or 'DoctorCall'} · {dt}\n   {summary_line}")
                markup = {
                    "inline_keyboard": [
                        [
                            {"text": "⬅️ Back to Patients", "callback_data": f"cc:dc_b:{session_id}"},
                            {"text": "❌ Close", "callback_data": f"cc:dc_x:{session_id}"},
                        ]
                    ]
                }
                ok_d, _err_d = _hmis_edit_or_send_telegram_text_direct(
                    chat_id=chat_id,
                    text="\n".join(lines),
                    status_msg_id=payload.get("statusMessageId"),
                    reply_markup=markup,
                )
                if ok_d:
                    return
            _hmis_post_callback({
                "event": "nurse_doctor_call_recent",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                "calls": calls,
            })
            return

        if action == "nurse_doctor_call_exec":
            case = payload.get("case") if isinstance(payload.get("case"), dict) else {}
            group = payload.get("group") if isinstance(payload.get("group"), dict) else None
            note = str(payload.get("note") or "").strip()
            fb_type = str(payload.get("feedbackType") or "Request").strip()
            requested_by = str(payload.get("requestedByChatId") or chat_id)
            result = hmis_execute_doctor_call(
                case,
                group=group,
                note=note,
                feedback_type=fb_type,
                requested_by=requested_by,
            )
            if _hmis_get_tg_token():
                icon = ("🧪" if result.get("dryRun") else "✅") if result.get("ok") else "❌"
                txt = (
                    f"{icon} System Doctor Call ({result.get('groupName') or 'DoctorCall'})\n"
                    f"• Patient: {result.get('patientName') or 'Patient'}\n"
                    f"• Bed: {result.get('bed') or 'N/A'} | MRN: {result.get('mrn') or 'N/A'}\n"
                    f"• Result: {result.get('message') or ''}"
                )
                markup = {
                    "inline_keyboard": [
                        [
                            {"text": "📋 Recent Calls", "callback_data": f"cc:dc_l:{session_id}"},
                            {"text": "🔄 Patients", "callback_data": f"cc:dc_r:{session_id}"},
                        ],
                        [{"text": "❌ Close", "callback_data": f"cc:dc_x:{session_id}"}],
                    ]
                }
                ok_d, _ = _hmis_edit_or_send_telegram_text_direct(chat_id, txt, payload.get("statusMessageId"), reply_markup=markup)
                if ok_d:
                    return
            _hmis_post_callback({
                "event": "nurse_doctor_call_result",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                **result,
            })
            return

        if action == "pp_patients":
            search = str(payload.get("search") or "").strip()
            patients = hmis_pp_list_patients(search=search)
            _hmis_post_callback({
                "event": "pp_patients",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                "search": search,
                "patients": patients,
            })
            return

        if action == "pp_section":
            patient = payload.get("patient") if isinstance(payload.get("patient"), dict) else {}
            sec = str(payload.get("section") or "overview").strip()
            order_buttons: Optional[list[dict[str, Any]]] = None
            if sec == "orders":
                body_text, order_buttons = hmis_pp_get_orders_section(patient)
                _hmis_post_callback({
                    "event": "pp_section",
                    "sessionId": session_id,
                    "chatId": chat_id,
                    "statusMessageId": payload.get("statusMessageId"),
                    "section": sec,
                    "bodyText": body_text,
                    "orderButtons": order_buttons,
                })
                return
            body_text = hmis_pp_get_section(patient, sec)
            if _hmis_get_tg_token():
                sec_labels = {
                    "overview": "📋 Clinical Overview",
                    "vitals": "💓 Vital Signs",
                    "financial": "💰 Financial Overview",
                    "latest_note": "📝 Latest Progress Note",
                    "allergies_dx": "⚠️ Allergies & Dx",
                    "meds": "💊 Active Meds",
                    "notes": "📝 Progress Notes",
                    "orders": "🧪 Orders (Lab/Rad/Surg)",
                    "attachments": "📎 Attachments",
                }
                is_er_p = bool(patient.get("isEr")) or _hmis_is_er_case(patient.get("structure"), patient.get("bed"))
                bed_lbl_p = str(patient.get("bed") or "").strip()
                bed_s = f" | {'ER ' if is_er_p else ''}{bed_lbl_p}" if bed_lbl_p else (" | ER" if is_er_p else "")
                hdr_txt = f"🩺 {sec_labels.get(sec, sec)}\n• {patient.get('name') or 'Patient'} | MRN: {patient.get('mrn') or 'N/A'}{bed_s}\n\n{(body_text or 'No records found.')[:3400]}"
                markup = {
                    "inline_keyboard": [
                        [
                            {"text": "🔄 Refresh", "callback_data": f"cc:pp_sec:{session_id}:{sec}"},
                            {"text": "⬅️ Patient Hub", "callback_data": f"cc:pp_hub:{session_id}"},
                        ],
                        [{"text": "❌ Close", "callback_data": f"cc:pp_x:{session_id}"}],
                    ]
                }
                ok_d, _err_d = _hmis_edit_or_send_telegram_text_direct(
                    chat_id=chat_id,
                    text=hdr_txt,
                    status_msg_id=payload.get("statusMessageId"),
                    reply_markup=markup,
                )
                if ok_d:
                    return
            _hmis_post_callback({
                "event": "pp_section",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                "section": sec,
                "bodyText": body_text,
            })
            return

        if action == "pp_order_html":
            patient = payload.get("patient") if isinstance(payload.get("patient"), dict) else {}
            order = payload.get("order") if isinstance(payload.get("order"), dict) else {}
            hmis_pp_send_order_html(patient, order, session_id=session_id, chat_id=chat_id)
            return

        if action == "pp_discharge_options":
            reasons = hmis_pp_get_discharge_options()
            _hmis_post_callback({
                "event": "pp_discharge_options",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                "reasons": reasons,
            })
            return

        if action == "pp_discharge_exec":
            patient = payload.get("patient") if isinstance(payload.get("patient"), dict) else {}
            mode = str(payload.get("mode") or "insert").strip()
            reason = payload.get("reason") if isinstance(payload.get("reason"), dict) else None
            result = hmis_pp_execute_discharge(patient, mode, reason=reason, requested_by=str(payload.get("requestedByChatId") or chat_id))
            if _hmis_get_tg_token():
                icon = ("🧪" if result.get("dryRun") else "✅") if result.get("ok") else "❌"
                txt = f"{icon} {result.get('actionLabel')}\n• Patient: {result.get('patientName')} | MRN: {result.get('mrn')}\n• Result: {result.get('message')}"
                markup = {"inline_keyboard": [[{"text": "⬅️ Patient Hub", "callback_data": f"cc:pp_hub:{session_id}"}, {"text": "❌ Close", "callback_data": f"cc:pp_x:{session_id}"}]]}
                ok_d, _ = _hmis_edit_or_send_telegram_text_direct(chat_id, txt, payload.get("statusMessageId"), reply_markup=markup)
                if ok_d:
                    return
            _hmis_post_callback({
                "event": "pp_action_result",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                **result,
            })
            return

        if action == "pp_note_exec":
            patient = payload.get("patient") if isinstance(payload.get("patient"), dict) else {}
            note_text = str(payload.get("note") or "").strip()
            result = hmis_pp_execute_progress_note(patient, note_text, requested_by=str(payload.get("requestedByChatId") or chat_id))
            if _hmis_get_tg_token():
                icon = ("🧪" if result.get("dryRun") else "✅") if result.get("ok") else "❌"
                txt = f"{icon} {result.get('actionLabel')}\n• Patient: {result.get('patientName')} | MRN: {result.get('mrn')}\n• Result: {result.get('message')}"
                markup = {"inline_keyboard": [[{"text": "⬅️ Patient Hub", "callback_data": f"cc:pp_hub:{session_id}"}, {"text": "❌ Close", "callback_data": f"cc:pp_x:{session_id}"}]]}
                ok_d, _ = _hmis_edit_or_send_telegram_text_direct(chat_id, txt, payload.get("statusMessageId"), reply_markup=markup)
                if ok_d:
                    return
            _hmis_post_callback({
                "event": "pp_action_result",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                **result,
            })
            return

        if action == "pp_consult_options":
            specs = hmis_pp_get_consult_options()
            _hmis_post_callback({
                "event": "pp_consult_options",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                "specialties": specs,
            })
            return

        if action == "pp_consult_exec":
            patient = payload.get("patient") if isinstance(payload.get("patient"), dict) else {}
            specialty = payload.get("specialty") if isinstance(payload.get("specialty"), dict) else {}
            consult_text = str(payload.get("consultText") or "").strip()
            result = hmis_pp_execute_consult(patient, specialty, consult_text, requested_by=str(payload.get("requestedByChatId") or chat_id))
            if _hmis_get_tg_token():
                icon = ("🧪" if result.get("dryRun") else "✅") if result.get("ok") else "❌"
                txt = f"{icon} {result.get('actionLabel')}\n• Patient: {result.get('patientName')} | MRN: {result.get('mrn')}\n• Result: {result.get('message')}"
                markup = {"inline_keyboard": [[{"text": "⬅️ Patient Hub", "callback_data": f"cc:pp_hub:{session_id}"}, {"text": "❌ Close", "callback_data": f"cc:pp_x:{session_id}"}]]}
                ok_d, _ = _hmis_edit_or_send_telegram_text_direct(chat_id, txt, payload.get("statusMessageId"), reply_markup=markup)
                if ok_d:
                    return
            _hmis_post_callback({
                "event": "pp_action_result",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                **result,
            })
            return

        if action in ("pi_open", "pi_pending", "pi_search"):
            q = str(payload.get("search") or "").strip() if action == "pi_search" else ""
            list_mode = "search" if q else ("open" if action == "pi_open" else "pending")
            invoices = hmis_pi_search(q) if q else (hmis_pi_list_open() if action == "pi_open" else hmis_pi_list_pending())
            _hmis_post_callback({
                "event": "pi_list",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                "search": q,
                "listMode": list_mode,
                "invoices": invoices,
            })
            return

        if action == "pi_section":
            inv = payload.get("invoice") if isinstance(payload.get("invoice"), dict) else {}
            sec = str(payload.get("section") or "summary").strip()
            body_text, html_att = hmis_pi_get_section(inv, sec)
            if html_att and _hmis_get_tg_token():
                fname, html_str = html_att
                _hmis_send_telegram_document_direct(
                    chat_id=chat_id,
                    file_name=fname,
                    caption=f"🖨 Patient Invoice — {inv.get('patientName') or inv.get('mrn')}",
                    html_content=html_str,
                )
            if _hmis_get_tg_token():
                sec_labels = {
                    "summary": "💰 Summary & Balance",
                    "payments": "💳 Payment History",
                    "discounts": "🏷 Discounts & Packages",
                    "non_reviewed": "🔎 Non-Reviewed / Approvals",
                    "log": "📜 Invoice Log",
                    "print_html": "🖨 Print HTML Invoice",
                }
                is_er_i = bool(inv.get("isEr")) or _hmis_is_er_case(inv.get("structure"), inv.get("bed"), inv.get("visitTypeGuid"))
                is_adm_i = bool(inv.get("isAdmitted")) if "isAdmitted" in inv else bool(inv.get("bed"))
                if inv.get("bed"):
                    bed_s = f" | {'ER ' if is_er_i else ''}🛏 {inv.get('bed')}"
                elif is_er_i:
                    bed_s = " | ER"
                elif not is_adm_i:
                    bed_s = " | Out"
                else:
                    bed_s = ""
                inv_s = f" | #{inv.get('invoiceNo')}" if inv.get("invoiceNo") else ""
                hdr_txt = f"💳 {sec_labels.get(sec, sec)}\n• {inv.get('patientName') or 'Patient'} | MRN: {inv.get('mrn') or 'N/A'}{bed_s}{inv_s}\n\n{(body_text or 'No records found.')[:3400]}"
                markup = {
                    "inline_keyboard": [
                        [
                            {"text": "🔄 Refresh", "callback_data": f"cc:pi_sec:{session_id}:{sec}"},
                            {"text": "⬅️ Invoice Hub", "callback_data": f"cc:pi_hub:{session_id}"},
                        ],
                        [{"text": "❌ Close", "callback_data": f"cc:pi_x:{session_id}"}],
                    ]
                }
                ok_d, _err_d = _hmis_edit_or_send_telegram_text_direct(
                    chat_id=chat_id,
                    text=hdr_txt,
                    status_msg_id=payload.get("statusMessageId"),
                    reply_markup=markup,
                )
                if ok_d:
                    return
            _hmis_post_callback({
                "event": "pi_section",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                "section": sec,
                "bodyText": body_text,
            })
            return

        if action == "pi_action_exec":
            inv = payload.get("invoice") if isinstance(payload.get("invoice"), dict) else {}
            act = str(payload.get("action") or "").strip()
            result = hmis_pi_execute_action(inv, act, requested_by=str(payload.get("requestedByChatId") or chat_id))
            if _hmis_get_tg_token():
                icon = ("🧪" if result.get("dryRun") else "✅") if result.get("ok") else "❌"
                inv_s = f" | #{result.get('invoiceNo')}" if result.get("invoiceNo") else ""
                txt = f"{icon} {result.get('actionLabel')}\n• Patient: {result.get('patientName')} | MRN: {result.get('mrn')}{inv_s}\n• Result: {result.get('message')}"
                markup = {"inline_keyboard": [[{"text": "⬅️ Invoice Hub", "callback_data": f"cc:pi_hub:{session_id}"}, {"text": "❌ Close", "callback_data": f"cc:pi_x:{session_id}"}]]}
                ok_d, _ = _hmis_edit_or_send_telegram_text_direct(chat_id, txt, payload.get("statusMessageId"), reply_markup=markup)
                if ok_d:
                    return
            _hmis_post_callback({
                "event": "pi_action_result",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                **result,
            })
            return

        if action == "pi_action_batch_exec":
            invoices_list = payload.get("invoices") if isinstance(payload.get("invoices"), list) else []
            act = str(payload.get("action") or "").strip()
            list_mode = str(payload.get("listMode") or "open").strip()
            requested_by = str(payload.get("requestedByChatId") or chat_id)
            batch_res = hmis_pi_execute_action_batch(invoices_list, act, requested_by=requested_by)
            if _hmis_get_tg_token():
                icon = "🧪" if batch_res.get("dryRun") else ("✅" if batch_res.get("failCount") == 0 else "⚠️")
                elapsed_s = float(batch_res.get("elapsedMs") or 0) / 1000.0
                lines = [
                    f"{icon} Batch {batch_res.get('actionLabel')} ({batch_res.get('okCount')}/{batch_res.get('total')} succeeded · {elapsed_s:.1f}s)",
                ]
                all_res = batch_res.get("results") or []
                ordered_res = [r for r in all_res if not r.get("ok")] + [r for r in all_res if r.get("ok")]
                for r in ordered_res[:20]:
                    st_ic = "✅" if r.get("ok") else "❌"
                    loc = str(r.get("bed") or (f"#{r.get('invoiceNo')}" if r.get("invoiceNo") else "Out"))
                    lines.append(f"{st_ic} {loc} — {r.get('patientName') or r.get('mrn')}: {str(r.get('message') or '')[:100]}")
                if len(ordered_res) > 20:
                    lines.append(f"(+{len(ordered_res) - 20} more)")
                refresh_mode = "pending" if list_mode == "pending" else "open"
                markup = {
                    "inline_keyboard": [
                        [
                            {"text": "🔄 Refresh List", "callback_data": f"cc:pi_mode:{session_id}:{refresh_mode}"},
                            {"text": "❌ Close", "callback_data": f"cc:pi_x:{session_id}"},
                        ]
                    ]
                }
                ok_d, _ = _hmis_edit_or_send_telegram_text_direct(
                    chat_id,
                    "\n".join(lines)[:3900],
                    payload.get("statusMessageId"),
                    reply_markup=markup,
                )
                if ok_d:
                    return
            _hmis_post_callback({
                "event": "pi_batch_result",
                "sessionId": session_id,
                "chatId": chat_id,
                "listMode": list_mode,
                "statusMessageId": payload.get("statusMessageId"),
                **batch_res,
            })
            return

        if action == "pi_note_exec":
            inv = payload.get("invoice") if isinstance(payload.get("invoice"), dict) else {}
            note_text = str(payload.get("note") or "").strip()
            result = hmis_pi_execute_note(inv, note_text, requested_by=str(payload.get("requestedByChatId") or chat_id))
            if _hmis_get_tg_token():
                icon = ("🧪" if result.get("dryRun") else "✅") if result.get("ok") else "❌"
                inv_s = f" | #{result.get('invoiceNo')}" if result.get("invoiceNo") else ""
                txt = f"{icon} {result.get('actionLabel')}\n• Patient: {result.get('patientName')} | MRN: {result.get('mrn')}{inv_s}\n• Result: {result.get('message')}"
                markup = {"inline_keyboard": [[{"text": "⬅️ Invoice Hub", "callback_data": f"cc:pi_hub:{session_id}"}, {"text": "❌ Close", "callback_data": f"cc:pi_x:{session_id}"}]]}
                ok_d, _ = _hmis_edit_or_send_telegram_text_direct(chat_id, txt, payload.get("statusMessageId"), reply_markup=markup)
                if ok_d:
                    return
            _hmis_post_callback({
                "event": "pi_action_result",
                "sessionId": session_id,
                "chatId": chat_id,
                "statusMessageId": payload.get("statusMessageId"),
                **result,
            })
            return

        if action == "search":
            query = str(payload.get("query") or "").strip()
            matches = hmis_search_patients(query)
            compact_patients = [_hmis_compact_patient(m) for m in matches[:15]]
            cb: dict[str, Any] = {
                "event": "search_results",
                "sessionId": session_id,
                "chatId": chat_id,
                "query": query,
                "patients": compact_patients,
            }
            if len(compact_patients) == 1:
                raw_eps = hmis_get_patient_episodes(compact_patients[0]["patientGuid"])
                compact_eps = [_hmis_compact_episode(e) for e in raw_eps]
                cb["episodes"] = compact_eps
                if compact_eps:
                    # Auto-preview the latest episode immediately (user can still tap "🔄 Episode")
                    inv_counts, date_range = hmis_scan_patient_inventory(
                        compact_patients[0]["patientGuid"], compact_eps[:1], "all", None
                    )
                    cb["selectedEpisodeIdx"] = 0
                    cb["inventoryCounts"] = inv_counts
                    cb["dateRange"] = date_range
            _hmis_post_callback(cb)
            return

        if action == "quick_fetch":
            query = str(payload.get("query") or "").strip()
            selected = set(payload.get("selectedTypes") or [])
            invoice_mode = str(payload.get("invoiceMode") or "detailed_date").strip().lower()
            if invoice_mode not in ("detailed_date", "summarized", "both"):
                invoice_mode = "detailed_date"
            matches = hmis_search_patients(query)
            compact_patients = [_hmis_compact_patient(m) for m in matches[:15]]
            if len(compact_patients) != 1:
                _hmis_post_callback({
                    "event": "search_results",
                    "sessionId": session_id,
                    "chatId": chat_id,
                    "query": query,
                    "patients": compact_patients,
                })
                return
            patient = compact_patients[0]
            raw_eps = hmis_get_patient_episodes(patient["patientGuid"])
            compact_eps = [_hmis_compact_episode(e) for e in raw_eps]
            if not compact_eps:
                _hmis_post_callback({
                    "event": "search_results",
                    "sessionId": session_id,
                    "chatId": chat_id,
                    "query": query,
                    "patients": compact_patients,
                    "episodes": [],
                })
                return
            _hmis_execute_fetch(
                session_id=session_id,
                chat_id=chat_id,
                patient=patient,
                episodes=compact_eps[:1],
                selected=selected,
                date_mode="all",
                target_date=None,
                invoice_mode=invoice_mode,
                status_msg_id=payload.get("statusMessageId"),
            )
            return

        if action == "episodes":
            patient = payload.get("patient") or {}
            pguid = str(patient.get("patientGuid") or "").strip()
            raw_eps = hmis_get_patient_episodes(pguid)
            compact_eps = [_hmis_compact_episode(e) for e in raw_eps]
            cb = {
                "event": "episodes_loaded",
                "sessionId": session_id,
                "chatId": chat_id,
                "episodes": compact_eps,
            }
            if len(compact_eps) == 1:
                inv_counts, date_range = hmis_scan_patient_inventory(pguid, compact_eps, "all", None)
                cb["inventoryCounts"] = inv_counts
                cb["dateRange"] = date_range
            _hmis_post_callback(cb)
            return

        if action == "preview":
            patient = payload.get("patient") or {}
            pguid = str(patient.get("patientGuid") or "").strip()
            episodes = payload.get("episodes") if isinstance(payload.get("episodes"), list) else []
            date_mode = str(payload.get("dateMode") or "all")
            target_date = payload.get("targetDate")
            inv_counts, date_range = hmis_scan_patient_inventory(pguid, episodes, date_mode, target_date)
            _hmis_post_callback({
                "event": "preview_ready",
                "sessionId": session_id,
                "chatId": chat_id,
                "inventoryCounts": inv_counts,
                "dateRange": date_range,
            })
            return

        if action == "fetch":
            patient = payload.get("patient") or {}
            episodes = payload.get("episodes") if isinstance(payload.get("episodes"), list) else []
            selected = set(payload.get("selectedTypes") or [])
            date_mode = str(payload.get("dateMode") or "all")
            target_date = payload.get("targetDate")
            invoice_mode = str(payload.get("invoiceMode") or "detailed_date").strip().lower()
            if invoice_mode not in ("detailed_date", "summarized", "both"):
                invoice_mode = "detailed_date"
            _hmis_execute_fetch(
                session_id=session_id,
                chat_id=chat_id,
                patient=patient,
                episodes=episodes,
                selected=selected,
                date_mode=date_mode,
                target_date=target_date,
                invoice_mode=invoice_mode,
                status_msg_id=payload.get("statusMessageId"),
            )
            return
    except Exception as exc:
        log(f"[HMIS Crawler] Job {action} failed: {exc}", level="error")
        _hmis_post_callback({
            "event": "error",
            "sessionId": session_id,
            "chatId": chat_id,
            "message": str(exc)[:300],
            "fatal": True,
        })


def _hmis_is_job_expired(job: dict[str, Any], max_age_sec: float = 600.0, now_ts: Optional[float] = None) -> bool:
    raw = str(job.get("createdAt") or "").strip()
    if not raw:
        return False
    try:
        dt = datetime.datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        now = time.time() if now_ts is None else now_ts
        return (now - dt.timestamp()) > max_age_sec
    except Exception:
        return False


def _hmis_poll_queue_once() -> None:
    global _hmis_last_queue_updated_at, _hmis_burst_until, _hmis_job_executor
    if not SUPABASE_KEY or not HMIS_USER or not HMIS_PASS:
        return
    try:
        session = get_supabase_session()
        if _hmis_last_queue_updated_at:
            meta = session.get(
                f"{SUPABASE_REST_URL}?path=eq.{HMIS_CRAWLER_QUEUE_PATH}&select=updated_at",
                timeout=8,
                verify=SUPABASE_SSL_VERIFY,
            )
            if meta.status_code == 200 and meta.json():
                remote_ts = str(meta.json()[0].get("updated_at") or "")
                if remote_ts and remote_ts == _hmis_last_queue_updated_at:
                    return
        res = session.get(
            f"{SUPABASE_REST_URL}?path=eq.{HMIS_CRAWLER_QUEUE_PATH}&select=data,updated_at",
            timeout=10,
            verify=SUPABASE_SSL_VERIFY,
        )
        if res.status_code != 200 or not res.json():
            return
        row0 = res.json()[0]
        remote_updated_at = str(row0.get("updated_at") or "")
        if remote_updated_at:
            _hmis_last_queue_updated_at = remote_updated_at
        data_obj = row0.get("data") or {}
        jobs = data_obj.get("jobs") if isinstance(data_obj, dict) else []
        if not isinstance(jobs, list) or not jobs:
            return

        pending: list[dict[str, Any]] = []
        expired_ids: set[str] = set()
        for j in jobs:
            if not isinstance(j, dict) or not j.get("jobId"):
                continue
            jid = str(j["jobId"])
            if jid in _hmis_processed_job_ids:
                continue
            if _hmis_is_job_expired(j):
                expired_ids.add(jid)
                log(f"[HMIS Crawler] Skipping expired job {jid} (action={j.get('action')})")
                continue
            pending.append(j)

        # Atomically claim & prune pending/expired jobs via optimistic-concurrency CAS PATCH
        claimed_ids = {str(j["jobId"]) for j in pending}
        to_remove = _hmis_processed_job_ids | claimed_ids | expired_ids
        remaining = [j for j in jobs if isinstance(j, dict) and str(j.get("jobId") or "") not in to_remove]
        if len(remaining) != len(jobs):
            new_ts = datetime.datetime.now(datetime.timezone.utc).isoformat()
            if remote_updated_at:
                from urllib.parse import quote
                patch_url = (
                    f"{SUPABASE_REST_URL}?path=eq.{HMIS_CRAWLER_QUEUE_PATH}"
                    f"&updated_at=eq.{quote(remote_updated_at, safe='')}"
                )
                prune_res = session.patch(
                    patch_url,
                    headers={**session.headers, "Prefer": "return=representation"},
                    json={"data": {"jobs": remaining}, "updated_at": new_ts},
                    timeout=10,
                    verify=SUPABASE_SSL_VERIFY,
                )
                if not (200 <= prune_res.status_code < 300):
                    log(f"[HMIS Crawler] Queue CAS claim HTTP {prune_res.status_code}; deferring to next poll.", level="warning")
                    return
                updated_rows = prune_res.json() if hasattr(prune_res, "json") else []
                if isinstance(updated_rows, list) and len(updated_rows) == 0:
                    log("[HMIS Crawler] Queue CAS claim won by another runner; skipping duplicate execution.")
                    _hmis_last_queue_updated_at = ""
                    return
                if isinstance(updated_rows, list) and updated_rows and isinstance(updated_rows[0], dict):
                    _hmis_last_queue_updated_at = str(updated_rows[0].get("updated_at") or new_ts)
                else:
                    _hmis_last_queue_updated_at = new_ts
            else:
                prune_res = session.post(
                    SUPABASE_REST_URL,
                    headers={**session.headers, "Prefer": "resolution=merge-duplicates"},
                    json={"path": HMIS_CRAWLER_QUEUE_PATH, "data": {"jobs": remaining}, "updated_at": new_ts},
                    timeout=10,
                    verify=SUPABASE_SSL_VERIFY,
                )
                if 200 <= prune_res.status_code < 300:
                    _hmis_last_queue_updated_at = new_ts

        _hmis_processed_job_ids.update(claimed_ids | expired_ids)

        if not pending:
            return

        # Extend adaptive burst window (1s poll for 90s while user is actively interacting)
        _hmis_burst_until = time.time() + HMIS_CRAWLER_BURST_WINDOW_SEC

        if _hmis_job_executor is None:
            from concurrent.futures import ThreadPoolExecutor
            _hmis_job_executor = ThreadPoolExecutor(max_workers=3, thread_name_prefix="hmis-job")

        for job in pending:
            jid = str(job["jobId"])
            log(f"[HMIS Crawler] Running job {jid} (action={job.get('action')})")
            _hmis_job_executor.submit(_hmis_process_job, job)
    except Exception as exc:
        log(f"[HMIS Crawler] Queue poll warn: {exc}", level="warning")


_hmis_node_updated_at: dict[str, str] = {}
_hmis_sync_control_dirty = threading.Event()
_hmis_ec_control_dirty = threading.Event()
_hmis_worker_thread: Optional[threading.Thread] = None
_hmis_worker_last_ok_ts: float = 0.0
_hmis_poll_fail_count: int = 0
_hmis_last_fortinet_heal_ts: float = 0.0


def _hmis_poll_all_control_nodes_once() -> None:
    """Single batched PostgREST metadata poll for HMIS queue + sync_control + elite_comply_control (~48% fewer Supabase calls).
    Resets stale HTTPS sessions on transport failure and auto-heals Fortinet captive portal after 3 consecutive errors.
    """
    global _hmis_worker_last_ok_ts, _hmis_poll_fail_count, _hmis_last_fortinet_heal_ts, _supabase_session
    if not SUPABASE_KEY:
        return
    try:
        session = get_supabase_session()
        in_csv = ",".join(_HMIS_BATCH_POLL_PATHS)
        meta = session.get(
            f"{SUPABASE_REST_URL}?path=in.({in_csv})&select=path,updated_at",
            timeout=(5, 10),
            verify=SUPABASE_SSL_VERIFY,
        )
        if meta.status_code != 200:
            return
        if _hmis_poll_fail_count > 0:
            log(f"[HMIS Crawler] Outbound Supabase poll recovered after {_hmis_poll_fail_count} transient error(s).")
            _hmis_poll_fail_count = 0
        _hmis_worker_last_ok_ts = time.time()
        rows = meta.json() or []
        changed: set[str] = set()
        for row in rows:
            if not isinstance(row, dict):
                continue
            p = str(row.get("path") or "").strip()
            ts = str(row.get("updated_at") or "").strip()
            if not p:
                continue
            if _hmis_node_updated_at.get(p) != ts:
                changed.add(p)
                _hmis_node_updated_at[p] = ts
        if "settings/hmis_crawler_queue" in changed and HMIS_USER and HMIS_PASS:
            _hmis_poll_queue_once()
        if "settings/sync_control" in changed:
            _hmis_sync_control_dirty.set()
        if "settings/elite_comply_control" in changed:
            _hmis_ec_control_dirty.set()
    except Exception as exc:
        _supabase_session = None
        _hmis_poll_fail_count += 1
        if _hmis_poll_fail_count == 1 or _hmis_poll_fail_count % 5 == 0:
            log(f"[HMIS Crawler] Batched poll warn (#{_hmis_poll_fail_count}): {exc}", level="warning")
        now_t = time.time()
        if _hmis_poll_fail_count >= 3 and (now_t - _hmis_last_fortinet_heal_ts) >= 120.0:
            _hmis_last_fortinet_heal_ts = now_t
            try:
                log("[HMIS Crawler] 3+ outbound Supabase failures; running Fortinet auto-reconnect...", level="warning")
                fortinet_reconnect()
            except Exception as f_exc:
                log(f"[HMIS Crawler] Fortinet auto-reconnect warn: {f_exc}", level="warning")


def _hmis_crawler_worker_loop() -> None:
    log(
        f"[HMIS Crawler] Background batched worker started "
        f"(adaptive poll: {HMIS_CRAWLER_BURST_POLL_SEC:.1f}s active / {HMIS_CRAWLER_IDLE_POLL_SEC:.1f}s idle)."
    )
    while True:
        try:
            _hmis_poll_all_control_nodes_once()
        except KeyboardInterrupt:
            return
        except BaseException as exc:
            log(f"[HMIS Crawler] Worker loop recovered from {type(exc).__name__}: {exc}", level="warning")
            time.sleep(2.0)
        time.sleep(max(0.5, _hmis_get_poll_interval()))


def _start_hmis_crawler_worker() -> None:
    global _hmis_worker_started, _hmis_worker_thread
    with _hmis_lock:
        if _hmis_worker_thread is not None and _hmis_worker_thread.is_alive():
            return
        _hmis_worker_started = True
        t = threading.Thread(target=_hmis_crawler_worker_loop, name="hmis-crawler-worker", daemon=True)
        _hmis_worker_thread = t
    t.start()


def handle_shutdown(signum: int, frame: Any) -> None:
    """Graceful termination handler."""
    log(f"Received exit signal ({signum}). Shutting down sync service cleanly.")
    sys.exit(0)


if __name__ == "__main__":
    signal.signal(signal.SIGINT, handle_shutdown)
    signal.signal(signal.SIGTERM, handle_shutdown)

    force_now = "--force" in sys.argv or os.getenv("FORCE_SYNC_NOW", "").strip() == "1"
    run_once = "--once" in sys.argv
    or_weekly_dry_run = "--or-weekly-dry-run" in sys.argv
    opd_dry_run = "--opd-dry-run" in sys.argv
    opd_sync_only = "--opd-sync-only" in sys.argv
    approvals_dry_run = "--approvals-dry-run" in sys.argv
    opd_live_dry_run = "--opd-live-dry-run" in sys.argv
    procedures_dry_run = "--procedures-dry-run" in sys.argv
    sync_new_feeds_only = "--sync-new-feeds-only" in sys.argv
    elite_comply_dry_run = "--elite-comply-dry-run" in sys.argv
    elite_comply_once = "--elite-comply-once" in sys.argv
    sync_early_discharge = "--sync-early-discharge" in sys.argv
    early_discharge_dry_run = "--dry-run" in sys.argv or "--early-discharge-dry-run" in sys.argv
    early_discharge_date_arg: Optional[str] = None
    if "--early-discharge-date" in sys.argv:
        try:
            d_idx = sys.argv.index("--early-discharge-date")
            if d_idx + 1 < len(sys.argv):
                early_discharge_date_arg = sys.argv[d_idx + 1].strip()
        except Exception:
            pass

    if sync_early_discharge:
        fortinet_reconnect()
        res = fetch_powerbi_early_discharge_and_sync(
            target_date_str=early_discharge_date_arg,
            force=True,
            dry_run=early_discharge_dry_run,
        )
        sys.exit(0 if res.get("ok") else 1)

    if elite_comply_dry_run or elite_comply_once:
        ok = run_elite_comply_sync_job(
            force=True,
            dry_run=elite_comply_dry_run,
            slot_label=f"manual-{get_cairo_now().strftime('%H-%M')}",
        )
        sys.exit(0 if ok else 1)

    if approvals_dry_run or opd_live_dry_run or procedures_dry_run or sync_new_feeds_only:
        fortinet_reconnect()
        if approvals_dry_run or sync_new_feeds_only:
            fetch_powerbi_approvals_and_sync(force=force_now, dry_run=approvals_dry_run)
        if opd_live_dry_run or sync_new_feeds_only:
            fetch_powerbi_opd_live_and_sync(force=True, dry_run=opd_live_dry_run)
        if procedures_dry_run or sync_new_feeds_only:
            fetch_powerbi_procedures_and_sync(force=force_now, dry_run=procedures_dry_run)
        sys.exit(0)

    if opd_dry_run or opd_sync_only:
        cairo_now = get_cairo_now()
        opd_target = cairo_now.date() + datetime.timedelta(days=1) if (cairo_now.hour == 23 and cairo_now.minute >= 30) else cairo_now.date()
        fortinet_reconnect()
        fetch_powerbi_opd_and_sync(target_date=opd_target, force=True, dry_run=opd_dry_run)
        sys.exit(0)

    if or_weekly_dry_run:
        log("[OR Future Dry-Run] Running read-only future OR weekly reconciliation check...")
        fortinet_reconnect()
        fetch_powerbi_or_future_and_sync(force=True, dry_run=True)
        sys.exit(0)

    poll_standalone_control(init_only=True)
    if is_elite_comply_configured():
        poll_elite_comply_control(init_only=True)
        log(
            f"[Elite-Comply] Enabled | Cairo hours={_ec_schedule_hours} | "
            f"bucket={ELITE_COMPLY_BUCKET} | retention={_ec_retention_days}d"
        )
        if _ec_enabled and is_elite_comply_catchup_due(_ec_last_feed_fetched_at):
            log("[Elite-Comply] Latest feed missing or older than 6h; running startup catch-up fetch.")
            try:
                run_elite_comply_sync_job(force=False, slot_label=f"catchup-{get_cairo_now().strftime('%H-%M')}")
            except Exception as e:
                log(f"[Elite-Comply] Startup catch-up non-fatal error: {e}", level="warning")
    else:
        log("[Elite-Comply] Disabled (ELITE_COMPLY_SUPABASE_URL / ELITE_COMPLY_SUPABASE_SERVICE_KEY not configured).")
    log(f"Hospital Occupancy Sync Service Online ({RUNNER_ID}). Initializing first run...")
    publish_standalone_heartbeat()
    run_sync_job(force=force_now)

    if run_once:
        log("Single sync cycle (--once) completed. Exiting.")
        sys.exit(0)

    schedule.every(30).minutes.do(run_sync_job)
    schedule.every(2).hours.do(run_or_sync_job)
    if OR_TRANSFER_WHATSAPP_ENABLED and OR_TRANSFER_FAST_WATCHER_ENABLED:
        schedule.every(OR_TRANSFER_FAST_WATCHER_INTERVAL_MIN).minutes.do(run_fast_or_transfer_watcher)
        log(
            f"[OR Transfer Watcher] Fast local Power BI Room<->OR & VIP watcher enabled "
            f"(every {OR_TRANSFER_FAST_WATCHER_INTERVAL_MIN} min; 0 cloud calls when idle)."
        )

    _last_hb_ts = time.time()
    _last_ctrl_ts = time.time()
    _start_hmis_crawler_worker()

    while True:
        check_cairo_day_rollover()
        if not _is_paused:
            schedule.run_pending()
            maybe_run_scheduled_early_discharge_sync()
        maybe_run_scheduled_elite_comply_slot()

        # Main-thread dispatch for control nodes (so sys.exit() on Env Push / OTA / Restart exits the whole process)
        if _hmis_sync_control_dirty.is_set():
            _hmis_sync_control_dirty.clear()
            poll_standalone_control(init_only=False)
        if _hmis_ec_control_dirty.is_set():
            _hmis_ec_control_dirty.clear()
            poll_elite_comply_control(init_only=False)

        # Watchdog: auto-restart hmis-crawler-worker if it ever stops unexpectedly
        if _hmis_worker_thread is None or not _hmis_worker_thread.is_alive():
            log("[HMIS Crawler] Worker thread was not alive; restarting automatically.", level="warning")
            _start_hmis_crawler_worker()

        now_ts = time.time()
        # Zero-cost fallback: only poll control directly from main thread if batched worker hasn't succeeded in >60s
        if (now_ts - _hmis_worker_last_ok_ts >= 60.0) and (now_ts - _last_ctrl_ts >= 60.0):
            _last_ctrl_ts = now_ts
            poll_standalone_control(init_only=False)
            poll_elite_comply_control(init_only=False)
        if now_ts - _last_hb_ts >= HEARTBEAT_INTERVAL_SEC:
            _last_hb_ts = now_ts
            publish_standalone_heartbeat(force=True)

        next_run = schedule.next_run()
        if next_run:
            now = datetime.datetime.now()
            time_remaining = (next_run - now).total_seconds()
            if time_remaining > 0 and sys.stdout.isatty():
                mins, secs = divmod(int(time_remaining), 60)
                state_tag = "PAUSED" if _is_paused else "ACTIVE"
                sys.stdout.write(f"\r[{now.strftime('%Y-%m-%d %H:%M:%S')}] [{state_tag}] Next sync in: {mins:02d}:{secs:02d}   ")
                sys.stdout.flush()
        time.sleep(1)

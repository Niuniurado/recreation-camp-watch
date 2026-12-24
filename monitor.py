#!/usr/bin/env python3
"""Recreation.gov campsite availability monitor & email notifier.

Read-only monitoring against public Recreation.gov campground availability JSON
endpoints. Pure Python standard library (zero third-party dependencies).
"""

from __future__ import annotations

import argparse
import dataclasses
import datetime as dt
import html
import json
import os
import re
import smtplib
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

API_BASE = "https://www.recreation.gov/api/camps/availability/campground"
SITE_URL_TEMPLATE = "https://www.recreation.gov/camping/campsites/{campsite_id}"
CAMPGROUND_URL_TEMPLATE = "https://www.recreation.gov/camping/campgrounds/{campground_id}"

AVAILABLE_STATUSES = {"Available", "Open"}
DEFAULT_USER_AGENT = (
    "CampWatch-Monitor/1.0 (+https://github.com/Niuniurado/recreation-camp-watch; "
    "personal campsite cancellation alert)"
)
MAX_RETRIES = 3
REQUEST_DELAY_SECONDS = 0.8


@dataclasses.dataclass(frozen=True)
class Match:
    watch_id: str
    watch_name: str
    campground_id: str
    campground_name: str
    campsite_id: str
    site: str
    loop: str
    campsite_type: str
    reserve_type: str
    check_in: str
    check_out: str
    nights: int
    max_people: int | None
    site_url: str
    campground_url: str

    @property
    def dedup_key(self) -> str:
        return f"{self.campground_id}:{self.campsite_id}:{self.check_in}:{self.nights}"


def parse_campground_id(raw: str | int) -> str:
    text = str(raw).strip()
    if text.isdigit():
        return text
    m = re.search(r"/camping/campgrounds/(\d+)", text)
    if m:
        return m.group(1)
    raise ValueError(f"无法识别的营地 ID 或链接: {raw!r}")


def parse_iso_date(value: str) -> dt.date:
    return dt.date.fromisoformat(value.strip()[:10])


def iter_months(start_date: dt.date, end_date: dt.date) -> list[dt.date]:
    """Return the 1st day of each month covering [start_date, end_date]."""
    months: list[dt.date] = []
    cur = dt.date(start_date.year, start_date.month, 1)
    last = dt.date(end_date.year, end_date.month, 1)
    while cur <= last:
        months.append(cur)
        if cur.month == 12:
            cur = dt.date(cur.year + 1, 1, 1)
        else:
            cur = dt.date(cur.year, cur.month + 1, 1)
    return months


def fetch_month_availability(campground_id: str, month_start: dt.date) -> dict[str, Any]:
    start_param = f"{month_start.year:04d}-{month_start.month:02d}-01T00:00:00.000Z"
    query = urllib.parse.urlencode({"start_date": start_param})
    url = f"{API_BASE}/{campground_id}/month?{query}"

    headers = {
        "User-Agent": DEFAULT_USER_AGENT,
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
    }

    last_err: Exception | None = None
    for attempt in range(1, MAX_RETRIES + 1):
        req = urllib.request.Request(url, headers=headers, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=25) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw)
        except urllib.error.HTTPError as exc:
            last_err = exc
            # Respect server back-off on rate limits or transient 5xx.
            if exc.code in (429, 500, 502, 503, 504) and attempt < MAX_RETRIES:
                retry_after = exc.headers.get("Retry-After")
                wait = float(retry_after) if retry_after and retry_after.isdigit() else 2.5 * attempt
                wait = min(wait, 20.0)
                print(
                    f"[warn] HTTP {exc.code} for campground {campground_id} ({month_start:%Y-%m}), "
                    f"retrying in {wait:.1f}s (attempt {attempt}/{MAX_RETRIES})...",
                    file=sys.stderr,
                )
                time.sleep(wait)
                continue
            raise
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            last_err = exc
            if attempt < MAX_RETRIES:
                wait = 2.0 * attempt
                print(
                    f"[warn] Request failed for campground {campground_id} ({month_start:%Y-%m}): {exc}, "
                    f"retrying in {wait:.1f}s (attempt {attempt}/{MAX_RETRIES})...",
                    file=sys.stderr,
                )
                time.sleep(wait)
                continue
            raise
    assert last_err is not None
    raise last_err


def site_matches_filters(campsite_id: str, site_data: dict[str, Any], watch: dict[str, Any]) -> bool:
    site_name = str(site_data.get("site") or "").strip()
    loop_name = str(site_data.get("loop") or "").strip()
    site_type = str(site_data.get("campsite_type") or "").upper()
    reserve_type = str(site_data.get("campsite_reserve_type") or "").upper()
    type_of_use = str(site_data.get("type_of_use") or "").upper()

    # Skip day-use / management-only entries unless explicitly targeted by ID.
    specific_ids = {str(x).strip() for x in (watch.get("specific_campsite_ids") or []) if str(x).strip()}
    specific_sites = {
        str(x).strip().upper().lstrip("0") or "0"
        for x in (watch.get("specific_sites") or [])
        if str(x).strip()
    }

    if specific_ids and str(campsite_id) not in specific_ids:
        return False

    if specific_sites:
        normalized_site = site_name.upper().lstrip("0") or "0"
        if site_name.upper() not in {str(x).strip().upper() for x in (watch.get("specific_sites") or [])} and normalized_site not in specific_sites:
            return False

    if not specific_ids:
        if watch.get("exclude_management", True) and "MANAGEMENT" in site_type:
            return False
        if type_of_use and type_of_use != "OVERNIGHT" and "DAY" in type_of_use:
            return False
        if watch.get("exclude_group", True) and ("GROUP" in site_type or "GROUP" in reserve_type):
            return False
        if watch.get("exclude_walkup", True) and ("WALK" in reserve_type or "WALK-UP" in site_type):
            return False
        if watch.get("exclude_accessible", False) and ("ACCESSIBLE" in site_type or "ADA" in site_type):
            return False

    loops = [str(x).strip().lower() for x in (watch.get("loops") or []) if str(x).strip()]
    if loops and not any(lp in loop_name.lower() for lp in loops):
        return False

    equipment = str(watch.get("equipment") or "any").lower()
    if equipment == "tent":
        # Allow standard or tent-capable sites; skip RV-only / horse-only / boat-only.
        if any(k in site_type for k in ("RV ONLY", "EQUESTRIAN", "HORSE", "BOAT")):
            return False
    elif equipment == "tent_only":
        if "TENT ONLY" not in site_type and "WALK TO" not in site_type:
            return False
    elif equipment == "rv":
        if "TENT ONLY" in site_type or "WALK TO" in site_type or "EQUESTRIAN" in site_type:
            return False
    elif equipment == "rv_hookups":
        if "ELECTRIC" not in site_type and "FULL HOOKUP" not in site_type:
            return False
        if "NONELECTRIC" in site_type:
            return False

    return True


def find_consecutive_matches(
    watch: dict[str, Any],
    campground_id: str,
    campground_name: str,
    campsites: dict[str, dict[str, Any]],
    today: dt.date | None = None,
) -> list[Match]:
    """Find all consecutive-night available stays across the campground."""
    start_date = parse_iso_date(watch["start_date"])
    end_date = parse_iso_date(watch["end_date"])
    nights = max(1, int(watch.get("nights") or 1))

    if today is not None and start_date < today:
        start_date = today

    if end_date < start_date:
        return []

    raw_checkin_days = watch.get("checkin_days")
    allowed_weekdays = (
        {int(d) for d in raw_checkin_days}
        if raw_checkin_days is not None and len(raw_checkin_days) > 0
        else None
    )

    # Note: `end_date` is the latest check-out date? To be intuitive for users,
    # if a user picks start_date=2027-07-01, end_date=2027-07-31, nights=2,
    # allow any stay whose check-in >= start_date and check-out <= end_date
    # (or if end_date == start_date, allow check-in on that date).
    latest_checkin = end_date - dt.timedelta(days=nights)
    if latest_checkin < start_date:
        latest_checkin = start_date

    matches: list[Match] = []
    for campsite_id, site_data in campsites.items():
        if not site_matches_filters(campsite_id, site_data, watch):
            continue

        raw_avail = site_data.get("availabilities") or {}
        avail_by_date: dict[str, str] = {
            k[:10]: str(v) for k, v in raw_avail.items() if isinstance(k, str) and len(k) >= 10
        }

        cur = start_date
        while cur <= latest_checkin:
            if allowed_weekdays is None or cur.weekday() in allowed_weekdays:
                stay_dates = [cur + dt.timedelta(days=i) for i in range(nights)]
                if all(avail_by_date.get(d.isoformat()) in AVAILABLE_STATUSES for d in stay_dates):
                    check_out = cur + dt.timedelta(days=nights)
                    max_people = site_data.get("max_num_people")
                    try:
                        max_people_int = int(max_people) if max_people is not None else None
                    except (TypeError, ValueError):
                        max_people_int = None

                    matches.append(
                        Match(
                            watch_id=str(watch.get("id") or campground_id),
                            watch_name=str(watch.get("name") or campground_name),
                            campground_id=str(campground_id),
                            campground_name=campground_name,
                            campsite_id=str(campsite_id),
                            site=str(site_data.get("site") or campsite_id),
                            loop=str(site_data.get("loop") or ""),
                            campsite_type=str(site_data.get("campsite_type") or ""),
                            reserve_type=str(site_data.get("campsite_reserve_type") or ""),
                            check_in=cur.isoformat(),
                            check_out=check_out.isoformat(),
                            nights=nights,
                            max_people=max_people_int,
                            site_url=SITE_URL_TEMPLATE.format(campsite_id=campsite_id),
                            campground_url=CAMPGROUND_URL_TEMPLATE.format(campground_id=campground_id),
                        )
                    )
            cur += dt.timedelta(days=1)

    matches.sort(key=lambda m: (m.check_in, m.campground_name, m.site))
    return matches


def merge_monthly_campsites(payloads: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    merged: dict[str, dict[str, Any]] = {}
    for payload in payloads:
        campsites = payload.get("campsites") or {}
        for cid, data in campsites.items():
            if cid not in merged:
                merged[cid] = dict(data)
                merged[cid]["availabilities"] = dict(data.get("availabilities") or {})
            else:
                merged[cid]["availabilities"].update(data.get("availabilities") or {})
    return merged


def filter_new_matches(
    matches: list[Match],
    notified: dict[str, str],
    now_utc: dt.datetime,
    cooldown_minutes: int,
) -> tuple[list[Match], dict[str, str]]:
    """Keep only matches not notified within cooldown_minutes; prune stale entries."""
    cooldown = dt.timedelta(minutes=max(1, cooldown_minutes))
    fresh_notified: dict[str, str] = {}
    today = now_utc.date()

    # Keep recent keys for dedup (prune entries older than 7 days or past check-in).
    for key, ts_str in notified.items():
        try:
            ts = dt.datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
            parts = key.split(":")
            if len(parts) >= 3:
                check_in = dt.date.fromisoformat(parts[2])
                if check_in < today - dt.timedelta(days=1):
                    continue
            if now_utc - ts <= dt.timedelta(days=7):
                fresh_notified[key] = ts_str
        except Exception:
            continue

    new_matches: list[Match] = []
    for match in matches:
        key = match.dedup_key
        prev_str = fresh_notified.get(key)
        if prev_str:
            try:
                prev_ts = dt.datetime.fromisoformat(prev_str.replace("Z", "+00:00"))
                if now_utc - prev_ts < cooldown:
                    continue
            except Exception:
                pass
        new_matches.append(match)

    return new_matches, fresh_notified


def format_weekday_zh(date_str: str) -> str:
    names = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
    d = parse_iso_date(date_str)
    return names[d.weekday()]


def build_email_content(matches: list[Match], max_items: int, checked_at_label: str) -> tuple[str, str, str]:
    shown = matches[:max_items]
    extra = max(0, len(matches) - len(shown))
    campgrounds = sorted({m.campground_name for m in matches})
    first_cg = campgrounds[0] if campgrounds else "目标营地"
    subject = f"⛺ 发现 {len(matches)} 个空余营位！{first_cg}" + (" 等" if len(campgrounds) > 1 else "")

    plain_lines = [
        f"检测到 {len(matches)} 个符合条件的 Recreation.gov 空余营位（检查时间：{checked_at_label}）：",
        "",
    ]
    for m in shown:
        in_wd = format_weekday_zh(m.check_in)
        out_wd = format_weekday_zh(m.check_out)
        plain_lines.extend(
            [
                f"• {m.campground_name} - 营位 {m.site}" + (f" ({m.loop})" if m.loop else ""),
                f"  日期：{m.check_in} ({in_wd}) → {m.check_out} ({out_wd})，共 {m.nights} 晚",
                f"  类型：{m.campsite_type}" + (f" | 最多 {m.max_people} 人" if m.max_people else ""),
                f"  直达该营位：{m.site_url}",
                f"  整个营地页：{m.campground_url}",
                "",
            ]
        )
    if extra:
        plain_lines.append(f"……还有 {extra} 个匹配营位未全部列出，请点击营地页查看。")
    plain_lines.append("提示：点开链接前确保已登录 Recreation.gov 账号并保存付款方式；加进购物车后系统会锁定 15 分钟。")
    plain_body = "\n".join(plain_lines)

    # Group shown matches by campground for clean scanning.
    grouped: dict[str, list[Match]] = {}
    for m in shown:
        grouped.setdefault(m.campground_name, []).append(m)

    sections_html: list[str] = []
    for cg_name, cg_matches in grouped.items():
        cg_url = html.escape(cg_matches[0].campground_url, quote=True)
        rows = []
        for m in cg_matches:
            in_wd = format_weekday_zh(m.check_in)
            out_wd = format_weekday_zh(m.check_out)
            loop_txt = f" · {html.escape(m.loop)}" if m.loop else ""
            people_txt = f" · 最多 {m.max_people} 人" if m.max_people else ""
            site_url = html.escape(m.site_url, quote=True)
            rows.append(
                f"""
                <tr>
                  <td style="padding:14px 16px;border-top:1px solid #E6E4DC;">
                    <div style="font-size:15px;font-weight:700;color:#1C201D;margin-bottom:4px;">
                      营位 #{html.escape(m.site)}<span style="font-weight:400;color:#5A635C;font-size:13px;">{loop_txt}</span>
                    </div>
                    <div style="font-size:13px;color:#333A35;margin-bottom:4px;">
                      📅 {html.escape(m.check_in)} ({in_wd}) → {html.escape(m.check_out)} ({out_wd}) · <strong>{m.nights} 晚</strong>
                    </div>
                    <div style="font-size:12px;color:#6A736C;margin-bottom:10px;">
                      {html.escape(m.campsite_type)}{people_txt}
                    </div>
                    <a href="{site_url}" target="_blank" rel="noopener noreferrer"
                       style="display:inline-block;background:#1F4E3D;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:600;padding:8px 16px;border-radius:8px;">
                      直达营位 #{html.escape(m.site)} 预约 →
                    </a>
                  </td>
                </tr>"""
            )
        sections_html.append(
            f"""
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
                   style="background:#FFFFFF;border:1px solid #DFDDD4;border-radius:12px;margin-bottom:16px;overflow:hidden;">
              <tr>
                <td style="padding:14px 16px;background:#EAF3EE;">
                  <div style="font-size:16px;font-weight:700;color:#163A2D;">{html.escape(cg_name)}</div>
                  <div style="font-size:12px;color:#3B7A57;margin-top:2px;">
                    发现 {len(cg_matches)} 个空位组合 · <a href="{cg_url}" style="color:#1F4E3D;">查看整个营地日历</a>
                  </div>
                </td>
              </tr>
              {''.join(rows)}
            </table>"""
        )

    extra_html = (
        f'<p style="font-size:13px;color:#5A635C;margin:8px 0 16px;">还有 <strong>{extra}</strong> 个空位未展开，请点击上方“查看整个营地日历”快速挑选。</p>'
        if extra
        else ""
    )

    html_body = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:20px;background:#F5F4F0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#1C201D;">
  <div style="max-width:600px;margin:0 auto;">
    <div style="padding:4px 0 16px;">
      <div style="font-size:12px;font-weight:600;color:#3B7A57;letter-spacing:0.06em;text-transform:uppercase;">CAMPWATCH ALERT</div>
      <h1 style="margin:6px 0 4px;font-size:22px;color:#1C201D;">发现 {len(matches)} 个空余营位</h1>
      <div style="font-size:12px;color:#6A736C;">检查时间：{html.escape(checked_at_label)}</div>
    </div>
    {''.join(sections_html)}
    {extra_html}
    <div style="background:#FDF5E8;border:1px solid #EED8B4;border-radius:10px;padding:12px 14px;font-size:12px;color:#6B4A14;line-height:1.5;">
      <strong>抢位小贴士：</strong>按钮直达放出的<strong>具体营位页</strong>，不用再在整个营地里翻找。建议提前登录 Recreation.gov 账号并保存付款方式；加进购物车后会为你<strong>锁定 15 分钟</strong>。
    </div>
  </div>
</body>
</html>"""

    return subject, plain_body, html_body


def send_email(subject: str, plain_body: str, html_body: str) -> None:
    smtp_host = os.environ.get("SMTP_HOST", "smtp.gmail.com").strip() or "smtp.gmail.com"
    smtp_port = int(os.environ.get("SMTP_PORT", "465").strip() or "465")
    smtp_user = os.environ.get("SMTP_USER", "").strip()
    smtp_pass = os.environ.get("SMTP_PASS", "").strip()
    email_to_raw = os.environ.get("EMAIL_TO", "").strip() or smtp_user

    if not smtp_user or not smtp_pass or not email_to_raw:
        raise RuntimeError(
            "缺少邮件环境变量：请配置 SMTP_USER、SMTP_PASS（例如 Gmail 应用专用密码）和 EMAIL_TO。"
        )

    recipients = [addr.strip() for addr in re.split(r"[,;\s]+", email_to_raw) if addr.strip()]
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = smtp_user
    msg["To"] = ", ".join(recipients)
    msg.attach(MIMEText(plain_body, "plain", "utf-8"))
    msg.attach(MIMEText(html_body, "html", "utf-8"))

    context = ssl.create_default_context()
    if smtp_port == 465:
        with smtplib.SMTP_SSL(smtp_host, smtp_port, context=context, timeout=25) as server:
            server.login(smtp_user, smtp_pass)
            server.sendmail(smtp_user, recipients, msg.as_string())
    else:
        with smtplib.SMTP(smtp_host, smtp_port, timeout=25) as server:
            server.ehlo()
            server.starttls(context=context)
            server.ehlo()
            server.login(smtp_user, smtp_pass)
            server.sendmail(smtp_user, recipients, msg.as_string())


def send_test_email(tz_name: str) -> None:
    now_label = dt.datetime.now(ZoneInfo(tz_name)).strftime("%Y-%m-%d %H:%M %Z")
    sample = Match(
        watch_id="test",
        watch_name="测试任务",
        campground_id="232447",
        campground_name="Upper Pines Campground（测试示例）",
        campsite_id="109",
        site="002",
        loop="Upper Pines",
        campsite_type="STANDARD NONELECTRIC",
        reserve_type="Site-Specific",
        check_in="2027-07-16",
        check_out="2027-07-18",
        nights=2,
        max_people=6,
        site_url=SITE_URL_TEMPLATE.format(campsite_id="109"),
        campground_url=CAMPGROUND_URL_TEMPLATE.format(campground_id="232447"),
    )
    subject, plain_body, html_body = build_email_content([sample], 5, now_label)
    send_email(f"[测试邮件] {subject}", plain_body, html_body)


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
        fh.write("\n")


def run_monitor(
    config_path: Path,
    state_dir: Path,
    dry_run: bool = False,
    ignore_dedup: bool = False,
) -> int:
    config = load_json(config_path, {})
    tz_name = str(config.get("timezone") or "America/Los_Angeles")
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz = ZoneInfo("America/Los_Angeles")
        tz_name = "America/Los_Angeles"

    now_utc = dt.datetime.now(dt.timezone.utc)
    now_local = now_utc.astimezone(tz)
    now_label = now_local.strftime("%Y-%m-%d %H:%M %Z")
    today = now_local.date()

    cooldown_minutes = int(config.get("cooldown_minutes") or 180)
    max_per_email = int(config.get("max_matches_per_email") or 25)
    watches = [w for w in (config.get("watches") or []) if w.get("enabled")]

    notified_path = state_dir / "notified.json"
    last_run_path = state_dir / "last_run.json"
    notified = load_json(notified_path, {})

    all_matches: list[Match] = []
    errors: list[str] = []
    checked_campgrounds: set[str] = set()
    month_cache: dict[tuple[str, str], dict[str, Any]] = {}

    if not watches:
        print("[info] 当前没有启用的监控任务（请在网页控制面板或 config.json 中开启）。")
        save_json(
            last_run_path,
            {
                "checked_at_utc": now_utc.isoformat(),
                "checked_at_label": now_label,
                "active_watches": 0,
                "checked_campgrounds": 0,
                "total_matches": 0,
                "new_matches": 0,
                "email_sent": False,
                "errors": [],
                "recent_matches": [],
            },
        )
        return 0

    for watch in watches:
        try:
            w_start = parse_iso_date(watch["start_date"])
            w_end = parse_iso_date(watch["end_date"])
        except Exception as exc:
            errors.append(f"任务「{watch.get('name', '?')}」日期格式无效: {exc}")
            continue

        if w_end < today:
            print(f"[info] 跳过已过期任务: {watch.get('name')} ({w_start} ~ {w_end})")
            continue

        effective_start = max(w_start, today)
        nights = max(1, int(watch.get("nights") or 1))
        fetch_end = max(w_end, effective_start + dt.timedelta(days=nights - 1))
        months = iter_months(effective_start, fetch_end)

        for cg in watch.get("campgrounds") or []:
            try:
                cg_id = parse_campground_id(cg["id"])
            except Exception as exc:
                errors.append(str(exc))
                continue
            cg_name = str(cg.get("name") or f"Campground {cg_id}")
            checked_campgrounds.add(cg_id)

            payloads: list[dict[str, Any]] = []
            cg_failed = False
            for m_start in months:
                cache_key = (cg_id, f"{m_start:%Y-%m}")
                if cache_key not in month_cache:
                    try:
                        month_cache[cache_key] = fetch_month_availability(cg_id, m_start)
                        time.sleep(REQUEST_DELAY_SECONDS)
                    except Exception as exc:
                        err_msg = f"查询 {cg_name} ({cg_id}) {m_start:%Y-%m} 失败: {exc}"
                        print(f"[error] {err_msg}", file=sys.stderr)
                        errors.append(err_msg)
                        cg_failed = True
                        break
                payloads.append(month_cache[cache_key])

            if cg_failed:
                continue

            campsites = merge_monthly_campsites(payloads)
            found = find_consecutive_matches(watch, cg_id, cg_name, campsites, today=today)
            print(
                f"[info] {watch.get('name')} | {cg_name} ({cg_id}): "
                f"扫描 {len(campsites)} 个营位，命中 {len(found)} 个空位组合"
            )
            all_matches.extend(found)

    # Deduplicate matches found across overlapping watches in the same run.
    unique_by_key: dict[str, Match] = {}
    for m in all_matches:
        unique_by_key.setdefault(m.dedup_key, m)
    unique_matches = sorted(unique_by_key.values(), key=lambda m: (m.check_in, m.campground_name, m.site))

    if ignore_dedup:
        new_matches = unique_matches
        fresh_notified = notified
    else:
        new_matches, fresh_notified = filter_new_matches(
            unique_matches, notified, now_utc, cooldown_minutes
        )

    email_sent = False
    if new_matches:
        subject, plain_body, html_body = build_email_content(new_matches, max_per_email, now_label)
        if dry_run:
            print(f"[dry-run] 发现 {len(new_matches)} 个新空位，跳过发信。")
            print(plain_body)
        else:
            try:
                send_email(subject, plain_body, html_body)
                email_sent = True
                print(f"[info] 已发送提醒邮件，共 {len(new_matches)} 个新空位。")
                ts_iso = now_utc.isoformat()
                for m in new_matches:
                    fresh_notified[m.dedup_key] = ts_iso
            except Exception as exc:
                err_msg = f"发送邮件失败: {exc}"
                print(f"[error] {err_msg}", file=sys.stderr)
                errors.append(err_msg)
    else:
        print(f"[info] 本次检查完毕，共命中 {len(unique_matches)} 个（均为已提醒过或无新空位）。")

    if not dry_run:
        save_json(notified_path, fresh_notified)
        save_json(
            last_run_path,
            {
                "checked_at_utc": now_utc.isoformat(),
                "checked_at_label": now_label,
                "active_watches": len(watches),
                "checked_campgrounds": len(checked_campgrounds),
                "total_matches": len(unique_matches),
                "new_matches": len(new_matches),
                "email_sent": email_sent,
                "errors": errors[:10],
                "recent_matches": [dataclasses.asdict(m) for m in unique_matches[:20]],
            },
        )

    return 1 if errors and not email_sent and len(checked_campgrounds) == 0 else 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Recreation.gov campsite availability monitor")
    parser.add_argument("--config", type=Path, default=Path("config.json"))
    parser.add_argument("--state-dir", type=Path, default=Path("state"))
    parser.add_argument("--dry-run", action="store_true", help="Do not send email or update state files")
    parser.add_argument("--ignore-dedup", action="store_true", help="Ignore cooldown dedup cache")
    parser.add_argument("--test-email", action="store_true", help="Send a sample test email and exit")
    args = parser.parse_args()

    if args.test_email:
        cfg = load_json(args.config, {})
        send_test_email(str(cfg.get("timezone") or "America/Los_Angeles"))
        print("[info] 测试邮件已发送！")
        return 0

    return run_monitor(
        config_path=args.config,
        state_dir=args.state_dir,
        dry_run=args.dry_run,
        ignore_dedup=args.ignore_dedup,
    )


if __name__ == "__main__":
    raise SystemExit(main())

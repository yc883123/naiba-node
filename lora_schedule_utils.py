"""按步 LoRA 强度调度的纯解析工具。

前端把每条 LoRA 的曲线配置存在 ``lora_data`` 的 ``strength_schedule`` 字段里：

    {"enabled": true, "start_strength": 1.0, "end_strength": 0.2,
     "curve": "linear", "points": 20, "strength_list": ""}

这里只负责把该配置解析成后端实际使用的强度列表、算缓存签名、生成
``lora_info`` 里显示的 M 列表，不依赖 torch / ComfyUI，便于单独测试。
"""

from __future__ import annotations

import json
import math
import re
from typing import Any

CURVE_NAMES = ("linear", "ease_in", "ease_out", "ease_in_out", "cosine")
MAX_LIST_POINTS = 2000
MIN_POINTS = 2
MAX_POINTS = 200

_LIST_SEPARATORS = re.compile(r"[,;\s，、]+")


def curve_value(curve: str, t: float) -> float:
    """与前端画布一致的单调 0 -> 1 曲线。"""
    t = min(1.0, max(0.0, float(t)))
    if curve == "linear":
        return t
    if curve == "ease_in":
        return t * t
    if curve == "ease_out":
        return 1.0 - (1.0 - t) * (1.0 - t)
    if curve == "ease_in_out":
        return t * t * (3.0 - 2.0 * t)
    if curve == "cosine":
        return 0.5 - 0.5 * math.cos(math.pi * t)
    raise ValueError(f"未知曲线类型: {curve!r}（可选: {', '.join(CURVE_NAMES)}）")


def generate_strengths(
    start_strength: float,
    end_strength: float,
    curve: str,
    points: int,
) -> list[float]:
    points = int(points)
    if points < MIN_POINTS or points > MAX_POINTS:
        raise ValueError(f"points 必须在 {MIN_POINTS}..{MAX_POINTS} 之间，收到 {points}")
    if curve not in CURVE_NAMES:
        raise ValueError(f"未知曲线类型: {curve!r}（可选: {', '.join(CURVE_NAMES)}）")
    start = float(start_strength)
    end = float(end_strength)
    if not (math.isfinite(start) and math.isfinite(end)):
        raise ValueError("开始/结束强度必须是有限数值")

    span = points - 1
    return [
        start + (end - start) * curve_value(curve, i / span)
        for i in range(points)
    ]


def parse_strength_list(text: Any) -> list[float]:
    """解析手动强度列表；空文本表示按曲线参数生成。"""
    text = "" if text is None else str(text).strip()
    if not text:
        return []
    if text[0] in "[(":
        text = text[1:]
    if text and text[-1] in "])":
        text = text[:-1]

    values: list[float] = []
    for token in _LIST_SEPARATORS.split(text):
        if not token:
            continue
        try:
            value = float(token)
        except ValueError as exc:
            raise ValueError(
                f"强度列表含非数字项 {token!r}；请用逗号/空格分隔数字"
            ) from exc
        if not math.isfinite(value):
            raise ValueError(f"强度列表含非有限数值: {token!r}")
        values.append(value)

    if len(values) > MAX_LIST_POINTS:
        raise ValueError(
            f"强度列表过长（{len(values)} 项，上限 {MAX_LIST_POINTS}）"
        )
    return values


def resolve_schedule(
    schedule: Any,
    fallback_strength: float = 1.0,
) -> tuple[list[float], bool]:
    """把一条 ``strength_schedule`` 解析成 (强度列表, 是否手动列表)。

    手动列表非空时优先；否则按 start/end/curve/points 生成。
    """
    if not isinstance(schedule, dict):
        raise ValueError("strength_schedule 必须是对象")
    if schedule.get("enabled") is not True:
        raise ValueError("strength_schedule 未启用")

    fallback = float(fallback_strength)
    start = float(schedule.get("start_strength", fallback))
    end = float(schedule.get("end_strength", start))
    curve = str(schedule.get("curve", "linear"))
    points = schedule.get("points", 20)
    try:
        points = int(points)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"points 不是整数: {points!r}") from exc

    manual = parse_strength_list(schedule.get("strength_list", ""))
    if manual:
        return manual, True
    return generate_strengths(start, end, curve, points), False


def strength_for_step(schedule: list[float], step: int) -> float:
    if not schedule:
        raise ValueError("强度列表不能为空")
    if step <= 0:
        return schedule[0]
    if step >= len(schedule):
        return schedule[-1]
    return schedule[step]


def is_curve_enabled(config: Any) -> bool:
    """该 LoRA 是否明确启用曲线模式（只看 enabled: true）。"""
    if not isinstance(config, dict):
        return False
    schedule = config.get("strength_schedule")
    return isinstance(schedule, dict) and schedule.get("enabled") is True


def has_enabled_curve(configs: list[Any]) -> bool:
    """至少有一条已启用 LoRA 使用曲线模式时，才走混合后端。"""
    for config in configs:
        if not isinstance(config, dict):
            continue
        if config.get("enabled", False) is not True:
            continue
        if is_curve_enabled(config):
            return True
    return False


def schedule_signature(schedule: Any, strength_clip: Any = None) -> str:
    """供 IS_CHANGED 使用的稳定签名；不解析强度，避免无效数据抛错。"""
    source = schedule if isinstance(schedule, dict) else {}
    payload = {
        "enabled": source.get("enabled") is True,
        "start_strength": source.get("start_strength"),
        "end_strength": source.get("end_strength"),
        "curve": source.get("curve"),
        "points": source.get("points"),
        "strength_list": source.get("strength_list"),
    }
    if strength_clip is not None:
        payload["strength_clip"] = strength_clip
    return json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def format_strength_list(values: list[float], digits: int = 3) -> str:
    """输出 lora_info 里的 M 列表，例如 [0.000, 0.053, 0.105]。"""
    return "[" + ", ".join(f"{float(value):.{digits}f}" for value in values) + "]"

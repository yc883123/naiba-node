"""按步 LoRA 调度解析测试（独立脚本，无 ComfyUI / pytest 依赖）。

运行：python tests/test_lora_schedule_utils.py
"""

import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "lora_schedule_utils", ROOT / "lora_schedule_utils.py"
)
mod = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(mod)


def test_linear_generation():
    values, manual = mod.resolve_schedule(
        {
            "enabled": True,
            "start_strength": 0.0,
            "end_strength": 1.0,
            "curve": "linear",
            "points": 5,
            "strength_list": "",
        }
    )
    assert manual is False
    assert values == [0.0, 0.25, 0.5, 0.75, 1.0]


def test_manual_list_priority():
    values, manual = mod.resolve_schedule(
        {
            "enabled": True,
            "start_strength": 0.0,
            "end_strength": 1.0,
            "curve": "linear",
            "points": 20,
            "strength_list": "1，0.8 0.5\n0.2",
        }
    )
    assert manual is True
    assert values == [1.0, 0.8, 0.5, 0.2]


def test_missing_fields_use_fallback():
    values, _ = mod.resolve_schedule(
        {"enabled": True, "start_strength": 0.7, "end_strength": 0.7, "points": 3}
    )
    assert values == [0.7, 0.7, 0.7]


def test_invalid_inputs_raise():
    for schedule in (
        {"enabled": True, "curve": "nope", "points": 3},
        {"enabled": True, "points": 1},
        {"enabled": True, "points": 3, "strength_list": "1, x"},
        {"enabled": False},
    ):
        try:
            mod.resolve_schedule(schedule)
        except ValueError:
            pass
        else:
            raise AssertionError(f"expected ValueError for {schedule!r}")


def test_signature_changes_with_schedule():
    base = {
        "enabled": True,
        "start_strength": 0.0,
        "end_strength": 1.0,
        "curve": "linear",
        "points": 20,
        "strength_list": "",
    }
    sig1 = mod.schedule_signature(base, 1.0)
    changed = dict(base)
    changed["curve"] = "cosine"
    sig2 = mod.schedule_signature(changed, 1.0)
    assert sig1 != sig2
    assert "cosine" in sig2
    json.loads(sig1)  # 必须是合法 JSON


def test_strength_for_step_holds_or_truncates():
    schedule = [0.0, 0.5, 1.0]
    assert mod.strength_for_step(schedule, 0) == 0.0
    assert mod.strength_for_step(schedule, 2) == 1.0
    assert mod.strength_for_step(schedule, 5) == 1.0


def test_curve_detection():
    constant = {"enabled": True, "name": "a"}
    curve = {
        "enabled": True,
        "name": "b",
        "strength_schedule": {"enabled": True},
    }
    disabled_curve = {
        "enabled": False,
        "name": "c",
        "strength_schedule": {"enabled": True},
    }
    assert mod.is_curve_enabled(curve)
    assert not mod.is_curve_enabled(constant)
    assert mod.has_enabled_curve([constant, curve])
    assert not mod.has_enabled_curve([constant, disabled_curve])


def test_format_list():
    assert mod.format_strength_list([0.0, 0.755, 1.0]) == "[0.000, 0.755, 1.000]"


for name, fn in list(globals().items()):
    if name.startswith("test_") and callable(fn):
        fn()
print("lora_schedule_utils tests passed")

"""
Visual LoRA Loader 节点 - 带 lora_testing 风格弹窗的可视化LoRA加载器
支持全屏模态弹窗选择LoRA，含图片预览、搜索、文件夹浏览、网格/列表视图切换
前端UI由 js/visual_lora_loader.js 提供
"""

import json
import logging
import os
import folder_paths
import comfy.utils
import comfy.sd

from .lora_load_utils import (
    ensure_lora_has_compatible_patches,
    parse_lora_list,
    resolve_lora_name,
)
from .lora_schedule_utils import (
    format_strength_list,
    has_enabled_curve,
    is_curve_enabled,
    resolve_schedule,
    schedule_signature,
)
from .lora_curve_dynamic import (
    attach_curve_states,
    build_curve_state,
    load_lora_file_cached,
    resolve_compute_dtype,
)

LOG = logging.getLogger("naiba.visual_lora_loader")
CURVE_COMPUTE_PRECISION = "bf16"


def _load_lora_cached_sha256(lora_name: str) -> str | None:
    """
    读取 LoRA 的 SHA256 哈希值。
    优先从全局离线缓存(naiba_sha256_cache.json)读取，其次回退到
    模型同目录的 .civitai.info.json 文件。

    Args:
        lora_name: LoRA 文件名（可能带前导斜杠/反斜杠）

    Returns:
        str | None: SHA256 哈希值，如果都查不到则返回 None
    """
    if not lora_name:
        return None

    # 1) 优先：全局离线缓存（离线缓存SHA256/批量同步写入）
    try:
        from . import sha256_cache
        sha = sha256_cache.get(lora_name)
        if not sha:
            norm = lora_name.replace("\\", "/").lstrip("/")
            if norm != lora_name:
                sha = sha256_cache.get(norm)
        if sha:
            return sha
    except Exception:
        pass

    # 2) 回退：模型同目录的 .civitai.info.json
    try:
        lora_path = folder_paths.get_full_path("loras", lora_name)
        if not lora_path or not os.path.exists(lora_path):
            return None

        metadata_path = os.path.splitext(lora_path)[0] + ".civitai.info.json"
        if not os.path.exists(metadata_path):
            return None

        with open(metadata_path, "r", encoding="utf-8") as f:
            metadata = json.load(f)

        if isinstance(metadata, dict):
            return metadata.get("hash")
    except Exception:
        return None

    return None


def _load_lora_download_url(lora_name: str) -> str | None:
    """
    读取 LoRA 的 Civitai 下载链接。
    从模型同目录的 .civitai.info.json 中取 version_id，
    按 Civitai 官方下载地址格式构造链接（与 civitai_utils.build_civitai_version_info 的回退逻辑一致）。

    Args:
        lora_name: LoRA 文件名（可能带前导斜杠/反斜杠）

    Returns:
        str | None: 下载链接，未同步或读取失败时返回 None
    """
    if not lora_name:
        return None
    try:
        lora_path = folder_paths.get_full_path("loras", lora_name)
        if not lora_path or not os.path.exists(lora_path):
            return None
        metadata_path = os.path.splitext(lora_path)[0] + ".civitai.info.json"
        if not os.path.exists(metadata_path):
            return None
        with open(metadata_path, "r", encoding="utf-8") as f:
            metadata = json.load(f)
        if isinstance(metadata, dict):
            version_id = metadata.get("version_id")
            if version_id:
                return f"https://civitai.com/api/download/models/{version_id}"
    except (OSError, ValueError, TypeError) as e:
        print(f"[VisualLoRALoader] 读取 LoRA 下载链接失败 {lora_name}: {e}")
    return None


def _load_lora_trigger_words(lora_name: str) -> list[str]:
    """
    读取 LoRA 的 Civitai 触发词（只读模型同目录的 .civitai.info.json）。

    Args:
        lora_name: 已解析的 LoRA 名称

    Returns:
        list[str]: 去空后的触发词列表；无元数据/无词条/解析失败时返回空列表
    """
    if not lora_name:
        return []
    try:
        lora_path = folder_paths.get_full_path("loras", lora_name)
        if not lora_path:
            return []
        metadata_path = os.path.splitext(lora_path)[0] + ".civitai.info.json"
        if not os.path.exists(metadata_path):
            return []
        with open(metadata_path, "r", encoding="utf-8") as f:
            metadata = json.load(f)
    except (OSError, ValueError, TypeError) as e:
        print(
            f"[VisualLoRALoader] 读取触发词失败 {lora_name}: "
            f"{type(e).__name__}: {e}"
        )
        return []

    if not isinstance(metadata, dict):
        print(f"[VisualLoRALoader] 触发词元数据格式无效 {lora_name}: 顶层不是对象")
        return []

    raw_words = metadata.get("trigger_words", []) or metadata.get("trained_words", [])
    if isinstance(raw_words, str):
        raw_words = [raw_words]
    if not isinstance(raw_words, list):
        print(f"[VisualLoRALoader] 触发词元数据格式无效 {lora_name}: 词条不是数组")
        return []

    words = []
    for word in raw_words:
        if word is None:
            continue
        # 折叠换行/连续空白，避免多行词条破坏单行提示词
        text = " ".join(str(word).split())
        if text:
            words.append(text)
    return words


def _load_lora_custom_prompt(lora_name: str) -> str:
    """
    读取 LoRA 的 .custom.info.json 中的自定义提示词（custom_prompt）。

    Args:
        lora_name: 已解析的 LoRA 名称

    Returns:
        str: 折叠空白后的自定义提示词；无自定义数据/字段为空/解析失败时返回空字符串
    """
    if not lora_name:
        return ""
    try:
        lora_path = folder_paths.get_full_path("loras", lora_name)
        if not lora_path:
            return ""
        custom_data_path = os.path.splitext(lora_path)[0] + ".custom.info.json"
        if not os.path.exists(custom_data_path):
            return ""
        with open(custom_data_path, "r", encoding="utf-8") as f:
            custom_data = json.load(f)
    except (OSError, ValueError, TypeError) as e:
        print(
            f"[VisualLoRALoader] 读取自定义提示词失败 {lora_name}: "
            f"{type(e).__name__}: {e}"
        )
        return ""

    if not isinstance(custom_data, dict):
        print(f"[VisualLoRALoader] 自定义提示词数据格式无效 {lora_name}: 顶层不是对象")
        return ""

    prompt = custom_data.get("custom_prompt", "")
    if not isinstance(prompt, str):
        prompt = str(prompt) if prompt else ""
    return " ".join(prompt.split())


def _build_trigger_words_text(lora_configs: list) -> str:
    """
    汇总所有已启用 LoRA 的 Civitai 触发词与自定义提示词。

    判定只看 enabled 开关（不要求实际加载成功或权重非 0）。按配置顺序收集，
    每个 LoRA 先取其 Civitai 触发词，再取 .custom.info.json 的 custom_prompt，
    重复内容保留首次出现，最终以英文逗号+空格连接。
    """
    words = []
    seen = set()
    for config in lora_configs:
        if not isinstance(config, dict) or not config.get("enabled", False):
            continue
        try:
            lora_name = resolve_lora_name(config)
        except Exception as e:
            # 名称解析失败（如 SHA256 对应多个本地路径）不应影响模型加载，
            # 回退到配置名并留下日志，便于用户核对。
            lora_name = str(config.get("name", "")).replace("\\", "/")
            print(f"[VisualLoRALoader] 解析触发词来源名称失败 {lora_name}: {e}")
        for word in _load_lora_trigger_words(str(lora_name)):
            if word not in seen:
                seen.add(word)
                words.append(word)
        custom_prompt = _load_lora_custom_prompt(str(lora_name))
        if custom_prompt and custom_prompt not in seen:
            seen.add(custom_prompt)
            words.append(custom_prompt)
    return ", ".join(words)


def _build_lora_info_text(lora_configs: list) -> str:
    """
    把 LoRA 配置列表渲染成人类可读的多行文本。

    每行格式: 序号. [开关状态] 名称 | M:模型权重 C:CLIP权重 | 下载链接 | sha256: 哈希

    常值 LoRA 的 M 仍是单个数字；曲线 LoRA 的 M 换成后端实际使用的强度列表，
    例如 ``M:[0.000, 0.053, 0.105] C:1.00``。
    """
    if not lora_configs:
        return "（未选择任何 LoRA）"
    lines = []
    for index, config in enumerate(lora_configs, start=1):
        if not isinstance(config, dict):
            lines.append(f"{index}. [配置无效]")
            continue
        name = str(config.get("name", "")).replace("\\", "/")
        enabled = bool(config.get("enabled", False))
        enabled_label = "开" if enabled else "关"
        try:
            strength_model = float(config.get("strength_model", 1.0))
            strength_clip = float(config.get("strength_clip", 1.0))
        except (TypeError, ValueError):
            strength_model = 1.0
            strength_clip = 1.0

        m_value = f"{strength_model:.2f}"
        # 只有实际启用的曲线 LoRA 才显示 M 列表；禁用条目保持旧版常值文本，
        # 保证“只有常值 LoRA”时 lora_info 与修改前逐字节一致。
        if enabled and is_curve_enabled(config):
            try:
                schedule_values, _manual = resolve_schedule(
                    config.get("strength_schedule"),
                    fallback_strength=strength_model,
                )
                m_value = format_strength_list(schedule_values)
            except Exception as e:
                print(f"[VisualLoRALoader] 读取曲线强度失败 {name}: {e}")
                m_value = "（曲线配置无效）"

        # 防御性解析：info 输出绝不打断模型加载本身
        try:
            resolved_name = resolve_lora_name(config)
        except Exception as e:
            print(f"[VisualLoRALoader] 解析 LoRA 名称失败 {name}: {e}")
            resolved_name = name
        resolved_display = str(resolved_name).replace("\\", "/")
        download_url = _load_lora_download_url(str(resolved_name)) or _load_lora_download_url(name)
        download_label = download_url if download_url else "（未同步到 Civitai，无下载链接）"
        # sha256 已由 load_loras 统一回填（全局缓存/元数据文件），缺失时明确标注
        sha256 = str(config.get("sha256") or "").strip()
        sha_label = sha256 if sha256 else "（无 sha256）"
        lines.append(
            f"{index}. [{enabled_label}] {resolved_display} | "
            f"M:{m_value} C:{strength_clip:.2f} | {download_label} | sha256: {sha_label}"
        )
    return "\n".join(lines)


class VisualLoRALoader:
    """
    可视化LoRA加载器节点
    通过前端JS扩展提供全屏模态弹窗选择LoRA，支持多选、权重控制、预设管理
    所有LoRA配置以JSON格式存储在隐藏的lora_data字段中
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "lora_data": ("STRING", {
                    "default": "[]",
                    "multiline": True,
                    "tooltip": "LoRA配置JSON数据（由前端弹窗UI自动管理，无需手动编辑）"
                }),
            },
            "optional": {
                "model": ("MODEL", {"tooltip": "输入的扩散模型（可选，不连接时仅加载CLIP部分）"}),
                "clip": ("CLIP", {"tooltip": "输入的CLIP模型（可选，不连接时仅加载模型部分）"}),
            }
        }

    @classmethod
    def IS_CHANGED(cls, lora_data="[]", model=None, clip=None):
        """把已启用 LoRA 的元数据 mtime+size 纳入缓存签名。

        常值-only 时返回的字符串与旧版完全一致。只有已启用 LoRA 明确开启
        ``strength_schedule`` 时，才额外加入该条曲线的签名；这样曲线参数
        变化会重新执行，而不会破坏原有的常值缓存行为。
        """
        try:
            loras = parse_lora_list(lora_data, "lora_data")
        except ValueError:
            # JSON 无效时交给 execute() 报明确错误；这里返回稳定签名避免反复重跑
            return f"invalid-json:{lora_data}"

        parts = []
        for config in loras:
            if not isinstance(config, dict) or not config.get("enabled", False):
                continue
            try:
                lora_name = resolve_lora_name(config)
            except Exception as e:
                lora_name = str(config.get("name", "")).replace("\\", "/")
                print(f"[VisualLoRALoader] IS_CHANGED 解析 LoRA 名称失败 {lora_name}: {e}")

            if is_curve_enabled(config):
                try:
                    curve_signature = schedule_signature(
                        config.get("strength_schedule"),
                        config.get("strength_clip", 1.0),
                    )
                except Exception as e:
                    curve_signature = f"error:{type(e).__name__}:{e}"
                parts.append(
                    f"curve:{lora_name}:model={config.get('strength_model')}:"
                    f"{curve_signature}"
                )

            lora_path = folder_paths.get_full_path("loras", str(lora_name))
            if not lora_path:
                parts.append(f"{lora_name}=missing")
                continue
            base_path = os.path.splitext(lora_path)[0]
            signatures = []
            for suffix in (".civitai.info.json", ".custom.info.json"):
                try:
                    stat = os.stat(base_path + suffix)
                    signatures.append(f"{suffix}:{stat.st_mtime_ns}:{stat.st_size}")
                except OSError:
                    signatures.append(f"{suffix}:none")
            parts.append(f"{lora_name}=" + ",".join(signatures))
        return "|".join(parts)

    RETURN_TYPES = ("MODEL", "CLIP", "STRING", "STRING", "STRING", "STRING")
    RETURN_NAMES = ("model", "clip", "lora_names", "preset_json", "lora_info", "trigger_words")
    FUNCTION = "load_loras"
    CATEGORY = "naiba-node"
    DESCRIPTION = (
        "可视化LoRA加载器节点 - 点击按钮弹出全屏模态弹窗选择LoRA。\n"
        "弹窗支持图片预览、搜索导航、文件夹浏览、网格/列表视图切换。\n"
        "每个LoRA都有独立的启用开关和M/C权重控制（M=Model, C=CLIP）。\n"
        "M 支持常值或按采样步的曲线调度；曲线 LoRA 用 forward 分支动态施加，"
        "多条曲线会合并 hook 加速，串联的多个本节点也会合并。\n"
        "配置会自动保存到工作流中，支持预设管理。\n"
        "trigger_words 输出所有已启用 LoRA 的 Civitai 触发词与自定义提示词，英文逗号分隔。"
    )
    SEARCH_ALIASES = [
        "naiba", "visual lora", "lora picker", "lora browser", "lora gallery",
        "curve", "schedule", "曲线", "按步",
    ]

    def load_loras(self, model=None, lora_data="[]", clip=None):
        """
        读取JSON配置：常值 LoRA 继续走原来的 load_lora_for_models 路径；
        含曲线 LoRA 时，常值部分保持原路径，曲线部分改走按步 forward 分支。
        """
        loras = parse_lora_list(lora_data, "lora_data")
        if not has_enabled_curve(loras):
            return self._load_constant_loras(loras, model, clip, lora_data)
        return self._load_with_curves(loras, model, clip, lora_data)

    def _load_constant_loras(self, loras, model, clip, lora_data):
        """旧版常量路径原样保留，保证只有常值 LoRA 时行为与输出完全一致。"""
        # 只记录真正成功应用的 LoRA；失败项汇总后让节点明确报错。
        loaded_lora_names = []
        load_failures = []

        # 依次应用每个启用的LoRA
        for preset_index, lora_config in enumerate(loras):
            if not isinstance(lora_config, dict):
                load_failures.append(f"第 {preset_index + 1} 项不是 LoRA 对象")
                continue
            # 检查是否启用
            if not lora_config.get("enabled", False):
                continue

            # 获取LoRA文件名
            configured_name = lora_config.get("name", "")
            if not configured_name:
                load_failures.append(f"第 {preset_index + 1} 项已启用但缺少 name")
                continue

            # 获取权重
            strength_model = float(lora_config.get("strength_model", 1.0))
            strength_clip = float(lora_config.get("strength_clip", 1.0))

            # 如果Model为None，则强制strength_model为0
            if model is None:
                strength_model = 0

            # 如果CLIP为None，则强制strength_clip为0
            if clip is None:
                strength_clip = 0

            # 权重都为0则跳过
            if strength_model == 0 and strength_clip == 0:
                continue

            try:
                lora_name = resolve_lora_name(lora_config)
                # 加载LoRA文件
                lora_path = folder_paths.get_full_path_or_raise("loras", lora_name)
                lora = comfy.utils.load_torch_file(lora_path, safe_load=True)
                lora = ensure_lora_has_compatible_patches(
                    model, clip, lora, strength_model, strength_clip
                )

                # 应用LoRA到模型和CLIP（如果为None则跳过对应部分）
                model, clip = comfy.sd.load_lora_for_models(
                    model, clip, lora, strength_model, strength_clip
                )
                loaded_lora_names.append(lora_name)
            except Exception as e:
                load_failures.append(f"{configured_name}: {type(e).__name__}: {e}")
                continue

        if load_failures:
            details = "\n".join(f"- {item}" for item in load_failures)
            raise RuntimeError(
                f"Visual LoRA Loader 有 {len(load_failures)} 个 LoRA 未能应用：\n{details}"
            )

        return self._finalize_outputs(
            loras, model, clip, loaded_lora_names, lora_data
        )

    def _apply_constant_entry(self, lora_config, model, clip):
        """混合路径中的常值 LoRA：与旧版逐项逻辑一致。"""
        strength_model = float(lora_config.get("strength_model", 1.0))
        strength_clip = float(lora_config.get("strength_clip", 1.0))

        if model is None:
            strength_model = 0
        if clip is None:
            strength_clip = 0
        if strength_model == 0 and strength_clip == 0:
            return model, clip, None

        lora_name = resolve_lora_name(lora_config)
        lora_path = folder_paths.get_full_path_or_raise("loras", lora_name)
        lora = comfy.utils.load_torch_file(lora_path, safe_load=True)
        lora = ensure_lora_has_compatible_patches(
            model, clip, lora, strength_model, strength_clip
        )
        model, clip = comfy.sd.load_lora_for_models(
            model, clip, lora, strength_model, strength_clip
        )
        return model, clip, lora_name

    def _load_with_curves(self, loras, model, clip, lora_data):
        """混合路径：常值保持原权重合并；曲线 LoRA 构建按步 forward 分支。"""
        loaded_lora_names = []
        load_failures = []
        curve_states = []
        curve_configs = {}
        compute_dtype = resolve_compute_dtype(CURVE_COMPUTE_PRECISION)

        for preset_index, lora_config in enumerate(loras):
            if not isinstance(lora_config, dict):
                load_failures.append(f"第 {preset_index + 1} 项不是 LoRA 对象")
                continue
            if not lora_config.get("enabled", False):
                continue

            configured_name = lora_config.get("name", "")
            if not configured_name:
                load_failures.append(f"第 {preset_index + 1} 项已启用但缺少 name")
                continue

            if not is_curve_enabled(lora_config):
                try:
                    model, clip, lora_name = self._apply_constant_entry(
                        lora_config, model, clip
                    )
                    if lora_name:
                        loaded_lora_names.append(lora_name)
                except Exception as e:
                    load_failures.append(
                        f"{configured_name}: {type(e).__name__}: {e}"
                    )
                continue

            # ---- 曲线 LoRA ----
            try:
                lora_name = resolve_lora_name(lora_config)
                fallback_strength = float(lora_config.get("strength_model", 1.0))
                schedule_values, manual = resolve_schedule(
                    lora_config.get("strength_schedule"),
                    fallback_strength=fallback_strength,
                )
                strength_clip = float(lora_config.get("strength_clip", 1.0))
                if clip is None:
                    strength_clip = 0.0
                lora_path = folder_paths.get_full_path_or_raise("loras", lora_name)
                raw_lora = load_lora_file_cached(lora_path)
            except Exception as e:
                load_failures.append(
                    f"{configured_name}: {type(e).__name__}: {e}"
                )
                continue

            applied_model = False
            applied_clip = False

            if model is not None:
                try:
                    state, configs, adapter_count, module_count = build_curve_state(
                        model,
                        lora_name,
                        raw_lora,
                        schedule_values,
                        manual,
                        compute_dtype,
                    )
                    if state is not None:
                        curve_states.append(state)
                        applied_model = True
                        LOG.info(
                            "曲线 LoRA %s：%d 个模块 / %d 个适配器，%d 点%s列表",
                            lora_name,
                            module_count,
                            adapter_count,
                            len(schedule_values),
                            "手动" if manual else "自动",
                        )
                    if configs:
                        curve_configs.update(configs)
                        applied_model = True
                except Exception as e:
                    load_failures.append(
                        f"{configured_name}: {type(e).__name__}: {e}"
                    )
                    continue

            if clip is not None and strength_clip != 0:
                try:
                    _, new_clip = comfy.sd.load_lora_for_models(
                        None, clip, raw_lora, 0, strength_clip
                    )
                    if new_clip is not None:
                        clip = new_clip
                        applied_clip = True
                except Exception as e:
                    load_failures.append(
                        f"{configured_name}: {type(e).__name__}: {e}"
                    )
                    continue

            if applied_model or applied_clip:
                loaded_lora_names.append(lora_name)
            else:
                LOG.info(
                    "曲线 LoRA %s 没有可应用的 MODEL/CLIP 权重，跳过", lora_name
                )

        if load_failures:
            details = "\n".join(f"- {item}" for item in load_failures)
            raise RuntimeError(
                f"Visual LoRA Loader 有 {len(load_failures)} 个 LoRA 未能应用：\n{details}"
            )

        if curve_states or curve_configs:
            try:
                model = attach_curve_states(model, curve_states, curve_configs)
            except Exception as e:
                raise RuntimeError(
                    f"曲线 LoRA 动态挂载失败: {type(e).__name__}: {e}"
                ) from e

        return self._finalize_outputs(
            loras, model, clip, loaded_lora_names, lora_data
        )

    def _finalize_outputs(self, loras, model, clip, loaded_lora_names, lora_data):
        """构造 lora_names / preset_json / lora_info / trigger_words 输出。"""
        lora_names_json = json.dumps(loaded_lora_names, ensure_ascii=False)

        # 为每个 LoRA 尝试从缓存读取 SHA256（从 .civitai.info.json）
        loras_with_sha256 = []
        for lora_config in loras:
            lora_entry = dict(lora_config)  # 复制一份，避免修改原始数据

            # 如果已经有 sha256 字段则保留，否则尝试从缓存读取
            if "sha256" not in lora_entry:
                lora_name = lora_entry.get("name", "")
                if lora_name:
                    cached_sha256 = _load_lora_cached_sha256(lora_name)
                    if cached_sha256:
                        lora_entry["sha256"] = cached_sha256

            loras_with_sha256.append(lora_entry)

        # 输出完整的LoRA配置JSON（与预设JSON格式一致）
        try:
            preset_json = json.dumps(loras_with_sha256, ensure_ascii=False, indent=2)
        except Exception:
            preset_json = lora_data if lora_data.strip() else "[]"

        # 输出人类可读的 LoRA 信息（名称/开关/权重/Civitai下载链接）
        try:
            lora_info_text = _build_lora_info_text(loras_with_sha256)
        except Exception as e:
            # 信息输出失败不影响模型加载，但要留日志并明确报错占位
            print(f"[VisualLoRALoader] 生成 lora_info 失败: {e}")
            lora_info_text = "（生成 LoRA 信息失败，详见控制台日志）"

        # 输出已启用 LoRA 的 Civitai 触发词（顺序同配置，去重，英文逗号分隔）
        try:
            trigger_words_text = _build_trigger_words_text(loras)
        except Exception as e:
            # 触发词属于辅助输出，失败不能让模型加载整体失败，但必须留日志
            print(f"[VisualLoRALoader] 汇总 trigger_words 失败: {e}")
            trigger_words_text = ""

        return (
            model,
            clip,
            lora_names_json,
            preset_json,
            lora_info_text,
            trigger_words_text,
        )


# 节点映射
NODE_CLASS_MAPPINGS = {
    "VisualLoRALoader": VisualLoRALoader,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "VisualLoRALoader": "Visual LoRA Loader",
}

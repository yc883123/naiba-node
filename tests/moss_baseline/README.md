# MOSS-Image 常值 / 曲线 / 混合 LoRA 正确性基线

这组图片是在 **Visual LoRA Loader 后端尚未支持 `strength_schedule`** 时留存的基线，
用于后续比较「常值 LoRA」「曲线 LoRA」「二者混合」三种情况下，修改前后生成结果是否像素一致。

## 文件

| 文件 | 场景 |
|---|---|
| `constant_only.png` | 只有常值 LoRA：Visual LoRA Loader 固定应用 Mrpopo 0.5、Emberveil 0.5；两个 LoRA Step Schedule 节点均为 `None` |
| `curve_only.png` | 只有曲线 LoRA：Visual LoRA Loader 四条全部禁用；由 luminous-sketch（linear 0→1）和 slateamber（cosine 0→1）两个 PSL 节点提供曲线 |
| `mixed.png` | 混合：Mrpopo/Emberveil 常值 + luminous-sketch/slateamber 曲线 |
| `manifest.json` | 完整配置、prompt id、PNG/pixel SHA256、未来测试步骤 |
| `compare_pixels.py` | 像素级比较工具 |

三张图都是 1024×1024 RGB。**正确性判据是解码后的 RGB 像素一致**，不是 PNG 文件哈希
（PNG 元数据里包含 prompt/workflow，换 prompt 后文件哈希必然不同）。
每张基线 PNG 自带的 `prompt` / `workflow` 元数据保留了生成时的完整配置，可用
Pillow 或 ComfyUI 的图片信息面板查看。

## 后端实现后的验证结果（2026-12-05）

- 后端实现提交：`2ebde06`（曲线 LoRA forward 分支 + 多节点合并）；预设差异适配：`88e0da5`。
- 六种情况全部通过像素级对照（`verification_after_backend.json`）：
  - `constant_only`、`curve_only`、`mixed`；
  - 以及把 LoRA 拆到两个串联 Visual LoRA Loader 的 `chained_*` 版本。
- 常值-only 的 `lora_names` / `preset_json` / `lora_info` / `trigger_words` 与修改前逐字节一致。
- 曲线 LoRA 的 `lora_info` 已输出 M 列表（如 `M:[0.000, 0.333, 0.667, 1.000]`）。
- 预设保存/加载能完整保留 `strength_schedule`；预设差异/重置能识别曲线变化，禁用曲线仍按常值处理。
- 两个曲线 LoRA 在同一节点合并为 168 个模块 hook、123 个 rank 拼接组；两个串联节点也合并成同一组 hook。

## 生成条件

- 工作流：`Unsaved Workflow (2)`，实际连接的正向提示词是 `landscape`
- UNET：`moss_image/moss_image_sft_int8_convrot.safetensors`
- CLIP：`moss_image/qwen3.5_9b_bf16.safetensors`（type `moss_image`）
- VAE：`moss_image/flux2-vae.safetensors`
- 种子 `1`（fixed）、`20` 步、`euler` / `simple`、`1024×1024`、batch 1
- Visual LoRA Loader 的 CLIP 输入未连接，后端会把 `strength_clip` 强制为 0；
  两个 PSL 节点也只修改 MODEL。因此曲线 LoRA 是 model-only 的。

## 修改后端之后怎么测

1. 两个 PSL 节点设为 `None`（或 bypass），曲线交给 Visual LoRA Loader 的 `strength_schedule`。
2. 保持 UNET/CLIP/VAE、提示词、种子、步数、采样器、尺寸不变。
3. 按 `manifest.json` 里 `future_test_plan` 配置三种场景：
   - 常值：Mrpopo 0.5 + Emberveil 0.5，曲线两条禁用。
   - 曲线：常值两条禁用；luminous-sketch `linear 0→1`、slateamber `cosine 0→1`，20 点。
   - 混合：常值两条启用，曲线两条启用。
4. 三张新图保存为 `candidates/constant_only.png` 等，执行：

```powershell
# 使用带 Pillow/numpy 的 Python
python tests\moss_baseline\compare_pixels.py
```

默认读取 `tests/moss_baseline/candidates/<case>.png`；也可以传 `--candidate-dir`。

输出 `PASS` 表示像素完全一致；若 `FAIL`，脚本会打印 `pixel_sha256` 和
mean/max diff，便于判断是精度误差还是实现差异。

## 注意

- **不要覆盖这三个基线 PNG**；新图放 `candidates/`。
- 曲线模式要复现 PSL 的逐 step 强度映射和 bf16 计算精度；精度不同可能只产生很小的像素差。
- 曲线两条 LoRA 必须保持 model-only（CLIP 不参与），否则结果不可能与基线一致。
- 基线图片通过 `.gitignore` 例外显式纳入版本控制；`candidates/` 下的新图默认仍被忽略。

/**
 * Visual LoRA Loader — 按步强度曲线弹窗（纯前端迭代）
 *
 * 给每个已选 LoRA 维护一份按步强度调度配置，入口是节点已选行里 M 字符
 * 右侧的小曲线缩略图（点击切到曲线模式并打开面板；点击数值框切回常值模式）。
 * 面板选项对齐 psl_comfyui_utilities 的 LoRA Step Schedule (Bypass)：
 * 开始强度 / 结束强度 / 曲线 / 曲线点数 / 强度列表，下方是可拖动的曲线图。
 *
 * 配置保存在 lora_data 每项的 `strength_schedule` 字段里：
 *   {
 *     enabled: boolean,
 *     start_strength: number,
 *     end_strength: number,
 *     curve: "linear" | "ease_in" | "ease_out" | "ease_in_out" | "cosine",
 *     points: number,
 *     strength_list: string
 *   }
 *
 * 当前阶段只做前端：数据随工作流/预设一起保存，执行端（视觉 LoRA 加载器
 * 后端）尚未读取该字段，面板底部会明确标注。
 */

const PANEL_WIDTH = 400;
const PANEL_Z_INDEX = 99990;
const PANEL_ID = "naiba-lsc-panel";
const STYLE_ID = "naiba-lsc-popup-styles";
const MIN_STRENGTH = -10;
const MAX_STRENGTH = 10;
const MIN_POINTS = 2;
const MAX_POINTS = 200;

// 构建标记：刷新页面后可在控制台确认模块确实重新加载（排查前端缓存用）
if (typeof window !== "undefined") {
    window.__NAIBA_LORA_CURVE_BUILD__ = "2026-12-05.11";
}

export const CURVE_OPTIONS = [
    ["linear", "线性"],
    ["ease_in", "二次加速"],
    ["ease_out", "二次减速"],
    ["ease_in_out", "S 曲线"],
    ["cosine", "余弦"],
];

export const CURVE_LABELS = Object.freeze(Object.fromEntries(CURVE_OPTIONS));

let activePopup = null;

/* ------------------------------------------------------------------ */
/*  数值与列表工具                                                     */
/* ------------------------------------------------------------------ */

function clamp(value, lo, hi) {
    return Math.min(hi, Math.max(lo, value));
}

function toFiniteNumber(value, fallback) {
    const num = typeof value === "number" ? value : Number(value);
    return Number.isFinite(num) ? num : fallback;
}

function trimNumber(value, digits = 3) {
    const scale = 10 ** digits;
    let rounded = Math.round(value * scale) / scale;
    if (Object.is(rounded, -0)) rounded = 0;
    return String(rounded);
}

/**
 * 把任意来源（lora_data / 新建）的调度配置归一化成完整结构。
 * @param {object} raw 原始调度配置
 * @param {number} fallbackStrength 缺省开始/结束强度
 * @param {number} fallbackPoints 缺省点数（用于首次打开的默认值）
 */
export function normalizeSchedule(raw, fallbackStrength = 1, fallbackPoints = 20) {
    const fallback = clamp(toFiniteNumber(fallbackStrength, 1), MIN_STRENGTH, MAX_STRENGTH);
    const source = raw && typeof raw === "object" ? raw : {};
    const start = clamp(
        toFiniteNumber(source.start_strength, fallback),
        MIN_STRENGTH,
        MAX_STRENGTH
    );
    const end = clamp(
        toFiniteNumber(source.end_strength, start),
        MIN_STRENGTH,
        MAX_STRENGTH
    );
    const curve = CURVE_LABELS[source.curve] ? source.curve : "linear";
    const points = Math.round(
        clamp(toFiniteNumber(source.points, fallbackPoints), MIN_POINTS, MAX_POINTS)
    );
    return {
        enabled: source.enabled === true,
        start_strength: start,
        end_strength: end,
        curve,
        points,
        strength_list:
            typeof source.strength_list === "string" ? source.strength_list : "",
    };
}

/** 解析手动强度列表；空串表示交给曲线生成。 */
function parseStrengthList(text) {
    let raw = typeof text === "string" ? text.trim() : String(text ?? "").trim();
    if (!raw) return { values: [], error: null, empty: true };
    if (raw[0] === "[" || raw[0] === "(") raw = raw.slice(1);
    if (raw && (raw[raw.length - 1] === "]" || raw[raw.length - 1] === ")")) {
        raw = raw.slice(0, -1);
    }
    const tokens = raw.split(/[,;\s，、]+/).filter(Boolean);
    const values = [];
    for (const token of tokens) {
        const value = Number(token);
        if (!Number.isFinite(value)) {
            return { values: [], error: `无法解析「${token}」`, empty: false };
        }
        values.push(value);
    }
    return { values, error: null, empty: false };
}

function curveValue(curve, t) {
    const x = clamp(t, 0, 1);
    switch (curve) {
        case "ease_in":
            return x * x;
        case "ease_out":
            return 1 - (1 - x) * (1 - x);
        case "ease_in_out":
            return x * x * (3 - 2 * x);
        case "cosine":
            return 0.5 - 0.5 * Math.cos(Math.PI * x);
        case "linear":
        default:
            return x;
    }
}

function generateSchedule(start, end, curve, points) {
    const count = Math.round(clamp(toFiniteNumber(points, 20), MIN_POINTS, MAX_POINTS));
    const span = count - 1;
    const values = [];
    for (let i = 0; i < count; i += 1) {
        values.push(start + (end - start) * curveValue(curve, i / span));
    }
    return values;
}

function formatList(values) {
    return values.map((value) => trimNumber(value)).join(", ");
}

/**
 * 按目标点数调整手动强度列表：
 * - 超出目标点数的尾部丢弃；
 * - 不足时复制最后一个值补齐；
 * - 空列表（自动曲线）保持空，交给 points 重新生成；
 * - 解析失败返回原始文本与错误，调用方决定是否保留。
 *
 * @param {string} text 原始强度列表
 * @param {number} targetPoints 目标点数
 * @returns {{text: string, error: string|null}}
 */
export function resizeStrengthList(text, targetPoints) {
    const raw = typeof text === "string" ? text : "";
    if (!raw.trim()) return { text: raw, error: null };
    const parsed = parseStrengthList(raw);
    if (parsed.error) return { text: raw, error: parsed.error };
    const count = Math.round(
        clamp(toFiniteNumber(targetPoints, 20), MIN_POINTS, MAX_POINTS)
    );
    const values = parsed.values.slice(0, count);
    if (!values.length) return { text: "", error: null };
    while (values.length < count) values.push(values[values.length - 1]);
    return { text: formatList(values), error: null };
}

/** 计算面板实际显示的曲线：手动列表优先，否则按曲线参数生成。 */
function resolveSchedule(schedule) {
    const reference = generateSchedule(
        schedule.start_strength,
        schedule.end_strength,
        schedule.curve,
        schedule.points
    );
    const manual = parseStrengthList(schedule.strength_list);
    if (manual.error) {
        return { reference, values: [], manual: true, error: manual.error };
    }
    if (!manual.empty) {
        return { reference, values: manual.values, manual: true, error: null };
    }
    return { reference, values: reference, manual: false, error: null };
}

function computeRange(values, reference) {
    const all = [...values, ...reference].filter((value) => Number.isFinite(value));
    if (!all.length) return [-1, 1];
    let lo = Math.min(0, ...all);
    let hi = Math.max(0, ...all);
    if (hi - lo < 0.4) {
        const mid = (hi + lo) / 2;
        lo = mid - 0.2;
        hi = mid + 0.2;
    }
    const pad = Math.max(0.02, (hi - lo) * 0.12);
    return [lo - pad, hi + pad];
}

function describeSchedule(raw, fallbackStrength = 1) {
    const schedule = normalizeSchedule(raw, fallbackStrength);
    if (!schedule.enabled) return "按步强度曲线：未启用（点击设置）";
    const resolved = resolveSchedule(schedule);
    if (resolved.error) {
        return `按步强度曲线：已启用，但强度列表解析失败（${resolved.error}）`;
    }
    const curveLabel = CURVE_LABELS[schedule.curve] || schedule.curve;
    const mode = resolved.manual ? "手动列表" : curveLabel;
    return `按步强度曲线：已启用 · ${mode} · ${resolved.values.length} 点`;
}

/* ------------------------------------------------------------------ */
/*  样式                                                               */
/* ------------------------------------------------------------------ */

function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
        .naiba-lsc-panel {
            position: fixed;
            z-index: ${PANEL_Z_INDEX};
            width: ${PANEL_WIDTH}px;
            max-width: calc(100vw - 16px);
            max-height: calc(100vh - 16px);
            display: flex;
            flex-direction: column;
            background: #141b2e;
            border: 1px solid #2a3a5c;
            border-radius: 8px;
            box-shadow: 0 12px 40px rgba(0, 0, 0, 0.55);
            color: #e0e0e0;
            font: 12px/1.45 "Segoe UI", "Microsoft YaHei", sans-serif;
            overflow: hidden;
            visibility: hidden;
        }
        .naiba-lsc-header {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 10px 12px;
            background: #16213e;
            border-bottom: 1px solid #2a3a5c;
            cursor: move;
            user-select: none;
            flex: 0 0 auto;
        }
        .naiba-lsc-heading { flex: 1 1 auto; min-width: 0; }
        .naiba-lsc-title {
            font-size: 13px;
            font-weight: 600;
            color: #e8ecf5;
            line-height: 1.2;
        }
        .naiba-lsc-sub {
            margin-top: 2px;
            font-size: 10px;
            color: #8a94a8;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .naiba-lsc-badge {
            flex: 0 0 auto;
            padding: 2px 7px;
            border-radius: 9px;
            border: 1px solid #4a6f9f;
            background: rgba(78, 163, 232, 0.16);
            color: #a9d8ff;
            font-size: 10px;
            line-height: 1.3;
            white-space: nowrap;
        }
        .naiba-lsc-badge.off {
            border-color: #2a3a5c;
            background: rgba(255, 255, 255, 0.04);
            color: #8a94a8;
        }
        .naiba-lsc-close {
            flex: 0 0 auto;
            width: 22px;
            height: 22px;
            border: none;
            border-radius: 4px;
            background: transparent;
            color: #8a94a8;
            font-size: 13px;
            line-height: 1;
            cursor: pointer;
            padding: 0;
        }
        .naiba-lsc-close:hover { color: #fff; background: rgba(255, 255, 255, 0.1); }
        .naiba-lsc-body {
            padding: 10px 12px 12px;
            overflow-y: auto;
            display: flex;
            flex-direction: column;
            gap: 9px;
            min-height: 0;
        }
        .naiba-lsc-row {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 8px;
        }
        .naiba-lsc-field {
            display: flex;
            align-items: center;
            gap: 6px;
            min-width: 0;
        }
        .naiba-lsc-label {
            flex: 0 0 auto;
            color: #9aa6bb;
            font-size: 11px;
            white-space: nowrap;
        }
        .naiba-lsc-input {
            flex: 1 1 auto;
            min-width: 0;
            height: 24px;
            padding: 2px 6px;
            background: #0a0f1e;
            border: 1px solid #2a3a5c;
            border-radius: 4px;
            color: #e0e0e0;
            font-size: 11px;
            box-sizing: border-box;
            outline: none;
        }
        .naiba-lsc-input:focus { border-color: #5b7bb5; }
        .naiba-lsc-input::placeholder { color: #5a657a; }
        .naiba-lsc-input-group {
            display: flex;
            flex: 1 1 auto;
            min-width: 0;
            align-items: stretch;
        }
        .naiba-lsc-input-group > .naiba-lsc-input {
            flex: 1 1 auto;
            min-width: 0;
            border-top-right-radius: 0;
            border-bottom-right-radius: 0;
        }
        .naiba-lsc-sync {
            flex: 0 0 auto;
            width: 26px;
            height: 24px;
            padding: 0;
            border: 1px solid #2a3a5c;
            border-left: none;
            border-radius: 0 4px 4px 0;
            background: #25304a;
            color: #cfe4ff;
            font-size: 15px;
            line-height: 1;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            box-sizing: border-box;
        }
        .naiba-lsc-sync:hover { filter: brightness(1.18); }
        .naiba-lsc-sync:active { filter: brightness(0.9); }
        .naiba-lsc-sync.ok {
            background: #2d6a4f;
            border-color: #3a7a5a;
            color: #d8ffe8;
        }
        .naiba-lsc-sync.error {
            background: #6e3a3a;
            border-color: #8a4a4a;
            color: #ffd8d8;
        }
        .naiba-lsc-chartbar {
            display: flex;
            align-items: center;
            gap: 6px;
            min-height: 20px;
        }
        .naiba-lsc-status {
            flex: 1 1 auto;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            color: #8ab4d8;
            font-size: 11px;
        }
        .naiba-lsc-btn {
            flex: 0 0 auto;
            height: 22px;
            padding: 0 8px;
            border-radius: 4px;
            border: 1px solid #3a4a6a;
            background: #25304a;
            color: #dbe3f1;
            font-size: 11px;
            line-height: 1;
            cursor: pointer;
        }
        .naiba-lsc-btn:hover { filter: brightness(1.15); }
        .naiba-lsc-btn:active { filter: brightness(0.92); }
        .naiba-lsc-btn.primary { background: #3a5f8f; border-color: #4a6f9f; }
        .naiba-lsc-btn.danger { background: #6e3a3a; border-color: #8a4a4a; }
        .naiba-lsc-canvas {
            width: 100%;
            height: 180px;
            display: block;
            background: #0d1322;
            border: 1px solid #26324a;
            border-radius: 6px;
            touch-action: none;
            cursor: crosshair;
            box-sizing: border-box;
        }
        .naiba-lsc-hint {
            color: #6b7688;
            font-size: 10px;
            line-height: 1.5;
        }
        .naiba-lsc-footnote {
            color: #5f6a7d;
            font-size: 10px;
            border-top: 1px solid #22304a;
            padding-top: 7px;
            line-height: 1.5;
        }
    `;
    document.head.appendChild(style);
}

/* ------------------------------------------------------------------ */
/*  行内入口按钮（M 右侧、数值框左侧的小曲线缩略图）                    */
/* ------------------------------------------------------------------ */

function paintMiniCurve(canvas, schedule, fallbackStrength, cssWidth = 18, cssHeight = 16) {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(6, Number(cssWidth) || 18);
    const height = Math.max(6, Number(cssHeight) || 16);
    const pixelW = Math.max(1, Math.round(width * dpr));
    const pixelH = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW;
        canvas.height = pixelH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const normalized = normalizeSchedule(schedule, fallbackStrength);
    const resolved = resolveSchedule(normalized);
    const values = resolved.values.length ? resolved.values : resolved.reference;
    if (!values.length) return;

    // 点太多时抽稀，避免小图标里挤成一团
    const maxPoints = 60;
    const step = Math.max(1, Math.ceil(values.length / maxPoints));
    const sampled = [];
    for (let i = 0; i < values.length; i += step) sampled.push(values[i]);
    if (sampled[sampled.length - 1] !== values[values.length - 1]) {
        sampled.push(values[values.length - 1]);
    }

    let lo = Math.min(...sampled);
    let hi = Math.max(...sampled);
    if (hi - lo < 0.2) {
        const mid = (hi + lo) / 2;
        lo = mid - 0.1;
        hi = mid + 0.1;
    }
    const pad = 2.5;
    const plotW = width - pad * 2;
    const plotH = height - pad * 2;
    const xFor = (index) =>
        pad + (sampled.length <= 1 ? plotW / 2 : (index / (sampled.length - 1)) * plotW);
    const yFor = (value) => pad + ((hi - value) / (hi - lo)) * plotH;

    if (resolved.manual && !resolved.error) {
        // 手动模式：参考曲线用暗橙虚线，当前列表用实线
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([2, 2]);
        ctx.strokeStyle = "rgba(165, 121, 58, 0.55)";
        ctx.lineWidth = 1;
        resolved.reference.forEach((value, index) => {
            const x = pad + (index / Math.max(1, resolved.reference.length - 1)) * plotW;
            const y = yFor(value);
            if (index === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.restore();
    }

    let stroke = "#7b8798";
    if (resolved.error) stroke = "#e07a7a";
    else if (normalized.enabled) stroke = "#7fc4ff";

    // 启用时给曲线下方补一层淡填充，让入口更像"迷你曲线图"
    if (normalized.enabled && !resolved.error && sampled.length > 1) {
        ctx.save();
        ctx.beginPath();
        sampled.forEach((value, index) => {
            const x = xFor(index);
            const y = yFor(value);
            if (index === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.lineTo(xFor(sampled.length - 1), pad + plotH);
        ctx.lineTo(xFor(0), pad + plotH);
        ctx.closePath();
        ctx.fillStyle = "rgba(78, 163, 232, 0.16)";
        ctx.fill();
        ctx.restore();
    }

    ctx.beginPath();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    sampled.forEach((value, index) => {
        const x = xFor(index);
        const y = yFor(value);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // 首尾点：启用时高亮，未启用时保持暗色
    ctx.fillStyle = resolved.error ? "#e07a7a" : normalized.enabled ? "#a9d8ff" : "#6b7688";
    for (const index of [0, sampled.length - 1]) {
        if (index < 0) continue;
        ctx.beginPath();
        ctx.arc(xFor(index), yFor(sampled[index]), 1.4, 0, Math.PI * 2);
        ctx.fill();
    }
}

/**
 * 创建行内曲线入口按钮。
 * @param {object} schedule 当前 LoRA 的 strength_schedule（可为 undefined）
 * @param {number} fallbackStrength 固定 M 权重（未启用曲线时的回退值）
 * @param {object} [options] { width, height } 外框 CSS 尺寸，默认 20x18
 */
export function createCurveEntryButton(schedule, fallbackStrength = 1, options = {}) {
    const width = Math.max(18, Number(options.width) || 20);
    const height = Math.max(16, Number(options.height) || 18);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "naiba-lsc-entry";
    button.style.cssText = `
        flex:0 0 auto;width:${width}px;height:${height}px;padding:0;margin:0;
        display:flex;align-items:center;justify-content:center;
        background:#0f1729;border:1px solid #2a3a5c;border-radius:3px;
        cursor:pointer;box-sizing:border-box;line-height:1;transition:opacity 0.15s, filter 0.15s;
    `;
    const canvas = document.createElement("canvas");
    canvas.style.cssText =
        `width:${width - 2}px;height:${height - 2}px;display:block;pointer-events:none;`;
    button.appendChild(canvas);

    let current = normalizeSchedule(schedule, fallbackStrength);

    const refresh = () => {
        paintMiniCurve(canvas, current, fallbackStrength, width - 2, height - 2);
        const enabled = current.enabled === true;
        const resolved = resolveSchedule(current);
        button.style.borderColor = enabled ? "#4a6f9f" : "#2a3a5c";
        button.style.background = enabled ? "rgba(78, 163, 232, 0.12)" : "#0f1729";
        button.setAttribute("aria-label", describeSchedule(current, fallbackStrength));
        if (resolved.error) {
            button.style.borderColor = "#8a4a4a";
        }
    };

    refresh();

    return {
        el: button,
        update(nextSchedule) {
            current = normalizeSchedule(nextSchedule, fallbackStrength);
            refresh();
        },
        getSchedule: () => ({ ...current }),
    };
}

/* ------------------------------------------------------------------ */
/*  弹窗                                                               */
/* ------------------------------------------------------------------ */

function makeField(labelText, control) {
    const field = document.createElement("div");
    field.className = "naiba-lsc-field";
    const label = document.createElement("span");
    label.className = "naiba-lsc-label";
    label.textContent = labelText;
    field.append(label, control);
    return field;
}

function makeDecimalInput(value, inputMode = "decimal") {
    const input = document.createElement("input");
    // 用 text 而不是 number：浏览器不会把 step 当成合法性约束，
    // 0.87 这类不落在 0.05 网格上的数值也能正常输入，且不会弹原生校验气泡。
    input.type = "text";
    input.inputMode = inputMode;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.className = "naiba-lsc-input";
    input.value = String(value);
    return input;
}

function makeButton(label, className) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `naiba-lsc-btn ${className}`.trim();
    button.textContent = label;
    // 避免按钮上的指针/滚轮事件继续传给画布或其他节点 UI
    for (const eventName of [
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "click",
        "dblclick",
        "wheel",
        "contextmenu",
    ]) {
        button.addEventListener(eventName, (event) => event.stopPropagation());
    }
    return button;
}

function positionPanel(panel, anchor) {
    const anchorRect = anchor.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const margin = 8;
    let left = anchorRect.right + margin;
    if (left + panelRect.width > window.innerWidth - margin) {
        left = anchorRect.left - panelRect.width - margin;
    }
    left = clamp(left, margin, Math.max(margin, window.innerWidth - panelRect.width - margin));
    let top = anchorRect.top;
    if (top + panelRect.height > window.innerHeight - margin) {
        top = anchorRect.top + anchorRect.height - panelRect.height;
    }
    top = clamp(top, margin, Math.max(margin, window.innerHeight - panelRect.height - margin));
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
}

export function closeLoraCurvePopup() {
    if (!activePopup) return;
    const { panel, cleanup } = activePopup;
    activePopup = null;
    try {
        cleanup();
    } catch (error) {
        console.warn("[VisualLoRALoader] 关闭曲线面板时清理失败:", error);
    }
    panel.remove();
}

/**
 * 打开（或切换关闭）按步强度曲线面板。
 *
 * @param {object} options
 * @param {HTMLElement} options.anchor 入口按钮（面板定位锚点）
 * @param {string} [options.loraName] 面板副标题显示的 LoRA 名
 * @param {object} [options.schedule] 当前调度配置
 * @param {number} [options.fallbackStrength] 固定 M 权重
 * @param {(schedule: object) => void} [options.onChange] 任意改动时回调（已归一化）
 * @param {(points: number) => number} [options.onSyncPoints] 把点数同步到当前节点其它 LoRA，返回同步数量
 * @param {() => void} [options.onClose]
 * @returns {object|null} 面板控制句柄；同一入口重复点击时为 null
 */
export function openLoraCurvePopup({
    anchor,
    loraName = "",
    schedule,
    fallbackStrength = 1,
    onChange,
    onSyncPoints,
    onClose,
} = {}) {
    if (!anchor || !anchor.isConnected) {
        console.warn("[VisualLoRALoader] 曲线面板锚点不在页面上，取消打开");
        return null;
    }
    if (activePopup && activePopup.anchor === anchor) {
        closeLoraCurvePopup();
        return null;
    }
    closeLoraCurvePopup();
    injectStyles();

    const state = normalizeSchedule(schedule, fallbackStrength);

    /* ---------- 骨架 ---------- */
    const panel = document.createElement("div");
    panel.className = "naiba-lsc-panel";
    panel.id = PANEL_ID;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "按步强度曲线");

    const header = document.createElement("div");
    header.className = "naiba-lsc-header";

    const heading = document.createElement("div");
    heading.className = "naiba-lsc-heading";
    const title = document.createElement("div");
    title.className = "naiba-lsc-title";
    title.textContent = "按步强度曲线";
    const subtitle = document.createElement("div");
    subtitle.className = "naiba-lsc-sub";
    subtitle.textContent = loraName || "（未命名 LoRA）";
    heading.append(title, subtitle);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "naiba-lsc-close";
    closeBtn.textContent = "\u2715";
    closeBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        closeLoraCurvePopup();
    });

    // 模式由行内「曲线 / 常值」切换控制，面板只负责编辑曲线，不再放重复的启用开关
    const modeBadge = document.createElement("span");
    modeBadge.className = "naiba-lsc-badge";
    modeBadge.textContent = "曲线模式";

    header.append(heading, modeBadge, closeBtn);

    const body = document.createElement("div");
    body.className = "naiba-lsc-body";

    /* ---------- 数值字段 ---------- */
    const startInput = makeDecimalInput(trimNumber(state.start_strength));
    const endInput = makeDecimalInput(trimNumber(state.end_strength));
    const curveSelect = document.createElement("select");
    curveSelect.className = "naiba-lsc-input";
    for (const [value, label] of CURVE_OPTIONS) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        curveSelect.appendChild(option);
    }
    curveSelect.value = state.curve;
    const pointsInput = makeDecimalInput(String(state.points), "numeric");

    // 曲线点数右侧的同步按钮：只同步当前节点内其它 LoRA 的点数
    const syncPointsBtn = document.createElement("button");
    syncPointsBtn.type = "button";
    syncPointsBtn.className = "naiba-lsc-sync";
    syncPointsBtn.textContent = "⟳";
    syncPointsBtn.title = "点击后同步点数到所有lora";
    for (const eventName of [
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "click",
        "dblclick",
        "wheel",
        "contextmenu",
    ]) {
        syncPointsBtn.addEventListener(eventName, (event) => event.stopPropagation());
    }

    let syncFlashTimer = null;
    const flashSyncButton = (stateName, label) => {
        if (syncFlashTimer !== null) clearTimeout(syncFlashTimer);
        syncPointsBtn.textContent = label;
        syncPointsBtn.classList.remove("ok", "error");
        syncPointsBtn.classList.add(stateName);
        syncFlashTimer = setTimeout(() => {
            syncFlashTimer = null;
            syncPointsBtn.textContent = "⟳";
            syncPointsBtn.classList.remove("ok", "error");
        }, 1000);
    };

    syncPointsBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (typeof onSyncPoints !== "function") return;
        let touched = 0;
        try {
            touched = onSyncPoints(
                Math.round(clamp(state.points, MIN_POINTS, MAX_POINTS))
            ) ?? 0;
        } catch (error) {
            console.error("[VisualLoRALoader] 同步曲线点数失败:", error);
            flashSyncButton("error", "!");
            return;
        }
        if (touched > 0) flashSyncButton("ok", "✓");
    });

    const pointsControl = document.createElement("div");
    pointsControl.className = "naiba-lsc-input-group";
    pointsControl.append(pointsInput, syncPointsBtn);

    const listInput = document.createElement("input");
    listInput.type = "text";
    listInput.className = "naiba-lsc-input";
    listInput.value = state.strength_list;
    listInput.placeholder = "留空=按曲线生成；也可填 1.0, 0.8, 0.5";

    const row1 = document.createElement("div");
    row1.className = "naiba-lsc-row";
    row1.append(
        makeField("开始强度", startInput),
        makeField("结束强度", endInput)
    );

    const row2 = document.createElement("div");
    row2.className = "naiba-lsc-row";
    row2.append(
        makeField("曲线", curveSelect),
        makeField("曲线点数", pointsControl)
    );

    const listRow = document.createElement("div");
    listRow.className = "naiba-lsc-field";
    const listLabel = document.createElement("span");
    listLabel.className = "naiba-lsc-label";
    listLabel.textContent = "强度列表";
    listRow.append(listLabel, listInput);

    /* ---------- 图表区 ---------- */
    const chartBar = document.createElement("div");
    chartBar.className = "naiba-lsc-chartbar";
    const statusEl = document.createElement("span");
    statusEl.className = "naiba-lsc-status";
    const generateBtn = makeButton("曲线生成", "primary");
    const clearBtn = makeButton("清空", "danger");
    chartBar.append(statusEl, generateBtn, clearBtn);

    const canvas = document.createElement("canvas");
    canvas.className = "naiba-lsc-canvas";
    const ctx = canvas.getContext("2d");

    const hint = document.createElement("div");
    hint.className = "naiba-lsc-hint";
    hint.textContent = "悬浮读数 · 拖动/滚轮 ±0.05 改强度 · 步数多则末尾保持，少则取前缀";

    const footnote = document.createElement("div");
    footnote.className = "naiba-lsc-footnote";
    footnote.textContent =
        `固定 M 值 ${trimNumber(clamp(toFiniteNumber(fallbackStrength, 1), MIN_STRENGTH, MAX_STRENGTH))} · `
        + "曲线数据随工作流/预设保存，当前为前端预览；执行端接入后生效";

    body.append(
        row1,
        row2,
        listRow,
        chartBar,
        canvas,
        hint,
        footnote
    );
    panel.append(header, body);
    document.body.appendChild(panel);

    /* ---------- 状态与提交 ---------- */
    let drawScheduled = false;
    let drag = null; // { index, range, values }
    let hoverIndex = -1;
    let closed = false;

    const commit = () => {
        if (typeof onChange !== "function") return;
        try {
            onChange({ ...state });
        } catch (error) {
            console.error("[VisualLoRALoader] 曲线配置写回失败:", error);
            statusEl.textContent = "配置写回失败，详见控制台";
            statusEl.style.color = "#e07a7a";
        }
    };

    const paintModeBadge = () => {
        modeBadge.textContent = state.enabled ? "曲线模式" : "未启用";
        modeBadge.classList.toggle("off", !state.enabled);
    };

    /* ---------- 画布 ---------- */
    function layout() {
        const width = Math.max(1, canvas.clientWidth);
        const height = Math.max(1, canvas.clientHeight);
        const left = 38;
        const right = 12;
        const top = 26;
        const bottom = 20;
        return {
            width,
            height,
            left,
            right,
            top,
            bottom,
            plotW: Math.max(1, width - left - right),
            plotH: Math.max(1, height - top - bottom),
        };
    }

    function xFor(index, count, geo) {
        if (count <= 1) return geo.left + geo.plotW / 2;
        return geo.left + (index / (count - 1)) * geo.plotW;
    }

    function yFor(value, range, geo) {
        const [lo, hi] = range;
        const span = hi - lo || 1;
        return geo.top + ((hi - value) / span) * geo.plotH;
    }

    function valueFor(y, range, geo) {
        const [lo, hi] = range;
        const t = clamp((y - geo.top) / geo.plotH, 0, 1);
        return hi - t * (hi - lo);
    }

    function localPoint(event, geo) {
        const rect = canvas.getBoundingClientRect();
        return {
            x: (event.clientX - rect.left) * (geo.width / Math.max(1, rect.width)),
            y: (event.clientY - rect.top) * (geo.height / Math.max(1, rect.height)),
        };
    }

    function xIndexOf(x, y, count, geo) {
        if (count <= 0) return -1;
        if (x < geo.left - 4 || x > geo.left + geo.plotW + 4) return -1;
        if (y < geo.top - 4 || y > geo.top + geo.plotH + 10) return -1;
        if (count === 1) return 0;
        const t = clamp((x - geo.left) / geo.plotW, 0, 1);
        return Math.round(t * (count - 1));
    }

    function roundRectPath(context, x, y, w, h, r) {
        const radius = Math.min(r, Math.max(0, w / 2), Math.max(0, h / 2));
        context.beginPath();
        context.moveTo(x + radius, y);
        context.arcTo(x + w, y, x + w, y + h, radius);
        context.arcTo(x + w, y + h, x, y + h, radius);
        context.arcTo(x, y + h, x, y, radius);
        context.arcTo(x, y, x + w, y, radius);
        context.closePath();
    }

    function writeValues(values) {
        state.strength_list = formatList(values);
        if (listInput.value !== state.strength_list) {
            listInput.value = state.strength_list;
        }
        commit();
    }

    function strokePolyline(values, range, geo, color, width, dash) {
        if (!values.length) return;
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash(dash || []);
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        if (values.length === 1) {
            const y = yFor(values[0], range, geo);
            ctx.moveTo(geo.left, y);
            ctx.lineTo(geo.left + geo.plotW, y);
        } else {
            for (let i = 0; i < values.length; i += 1) {
                const x = xFor(i, values.length, geo);
                const y = yFor(values[i], range, geo);
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
        }
        ctx.stroke();
        ctx.restore();
    }

    function draw() {
        drawScheduled = false;
        if (closed || !panel.isConnected || !ctx) return;
        const geo = layout();
        if (geo.width <= 1 || geo.height <= 1) return;

        const resolved = resolveSchedule(state);
        const range = drag ? drag.range : computeRange(resolved.values, resolved.reference);

        const dpr = window.devicePixelRatio || 1;
        const pixelW = Math.max(1, Math.round(geo.width * dpr));
        const pixelH = Math.max(1, Math.round(geo.height * dpr));
        if (canvas.width !== pixelW || canvas.height !== pixelH) {
            canvas.width = pixelW;
            canvas.height = pixelH;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, geo.width, geo.height);

        // 横向网格与 Y 轴刻度
        ctx.font = "10px monospace";
        ctx.textBaseline = "middle";
        ctx.textAlign = "right";
        for (let i = 0; i <= 4; i += 1) {
            const t = i / 4;
            const y = geo.top + t * geo.plotH;
            ctx.beginPath();
            ctx.strokeStyle = "#242c3c";
            ctx.lineWidth = 1;
            ctx.moveTo(geo.left, y);
            ctx.lineTo(geo.left + geo.plotW, y);
            ctx.stroke();
            const value = range[1] - t * (range[1] - range[0]);
            ctx.fillStyle = "#667085";
            ctx.fillText(trimNumber(value, 2), geo.left - 4, y);
        }

        // X 轴刻度（调度点序号，不是采样步号）
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillStyle = "#667085";
        const count = resolved.values.length || resolved.reference.length;
        if (count > 1) {
            ctx.fillText("0", geo.left, geo.top + geo.plotH + 4);
            ctx.fillText(String(count - 1), geo.left + geo.plotW, geo.top + geo.plotH + 4);
            if (count > 2) {
                const mid = Math.floor((count - 1) / 2);
                ctx.fillText(String(mid), xFor(mid, count, geo), geo.top + geo.plotH + 4);
            }
        } else {
            ctx.fillText("0", geo.left + geo.plotW / 2, geo.top + geo.plotH + 4);
        }

        // 零线
        if (range[0] < 0 && range[1] > 0) {
            const zeroY = yFor(0, range, geo);
            ctx.beginPath();
            ctx.strokeStyle = "#3a4254";
            ctx.lineWidth = 1;
            ctx.moveTo(geo.left, zeroY);
            ctx.lineTo(geo.left + geo.plotW, zeroY);
            ctx.stroke();
        }

        // 手动模式下显示参考曲线（虚线）
        if (resolved.manual && !resolved.error) {
            strokePolyline(resolved.reference, range, geo, "#a5793a", 1.2, [4, 4]);
        }

        if (resolved.error) {
            statusEl.textContent = `强度列表解析失败：${resolved.error}`;
            statusEl.style.color = "#e07a7a";
            return;
        }

        // 当前生效曲线（实线）
        const lineColor = state.enabled ? "#4ea3e8" : "#5f6b7d";
        strokePolyline(resolved.values, range, geo, lineColor, 1.8, []);

        const focusIndex = Number.isInteger(drag?.index) ? drag.index : hoverIndex;
        const validFocus =
            focusIndex >= 0 && focusIndex < resolved.values.length ? focusIndex : -1;

        // 悬浮/拖动时：竖向指示线，标出当前聚焦的调度点
        if (validFocus >= 0) {
            const fx = xFor(validFocus, resolved.values.length, geo);
            ctx.save();
            ctx.beginPath();
            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = "rgba(127, 196, 255, 0.5)";
            ctx.lineWidth = 1;
            ctx.moveTo(fx, geo.top);
            ctx.lineTo(fx, geo.top + geo.plotH);
            ctx.stroke();
            ctx.restore();
        }

        const showDots = resolved.values.length <= 300;
        const radius = resolved.values.length > 64 ? 2 : 3.5;
        for (let i = 0; i < resolved.values.length; i += 1) {
            const x = xFor(i, resolved.values.length, geo);
            const y = yFor(resolved.values[i], range, geo);
            if (showDots) {
                ctx.beginPath();
                ctx.fillStyle = i === validFocus
                    ? "#ffd479"
                    : state.enabled
                        ? "#7fc4ff"
                        : "#7b8798";
                ctx.arc(x, y, radius, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        // 聚焦点：高亮圆环 + 顶部读数（#序号 + 强度）
        if (validFocus >= 0) {
            const fx = xFor(validFocus, resolved.values.length, geo);
            const fy = yFor(resolved.values[validFocus], range, geo);
            ctx.save();
            ctx.beginPath();
            ctx.arc(fx, fy, radius + 2.5, 0, Math.PI * 2);
            ctx.strokeStyle = "#ffd479";
            ctx.lineWidth = 1.5;
            ctx.stroke();

            const label = `#${validFocus}  ${trimNumber(resolved.values[validFocus], 3)}`;
            ctx.font = "10px monospace";
            const textW = ctx.measureText(label).width;
            const badgeW = Math.max(46, textW + 12);
            const badgeH = 15;
            const badgeX = clamp(
                fx - badgeW / 2,
                geo.left,
                Math.max(geo.left, geo.left + geo.plotW - badgeW)
            );
            const badgeY = 4;
            roundRectPath(ctx, badgeX, badgeY, badgeW, badgeH, 4);
            ctx.fillStyle = "#0f1729";
            ctx.fill();
            ctx.strokeStyle = "#3a4a6a";
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.fillStyle = "#cfe4ff";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(label, badgeX + badgeW / 2, badgeY + badgeH / 2 + 0.5);
            ctx.restore();
        }

        // 状态行
        if (!state.enabled) {
            statusEl.textContent = resolved.manual
                ? `未启用 · 手动 ${resolved.values.length} 点`
                : `未启用 · ${CURVE_LABELS[state.curve] || state.curve} ${resolved.values.length} 点`;
            statusEl.style.color = "#7b8798";
        } else if (resolved.manual) {
            statusEl.textContent = `手动 · ${resolved.values.length} 点`;
            statusEl.style.color = "#d0a04a";
        } else {
            statusEl.textContent = `${CURVE_LABELS[state.curve] || state.curve} · ${resolved.values.length} 点`;
            statusEl.style.color = "#8ab4d8";
        }
    }

    function requestDraw() {
        if (drawScheduled || closed) return;
        drawScheduled = true;
        requestAnimationFrame(draw);
    }

    /* ---------- 输入绑定 ---------- */
    const applyStart = (value) => {
        state.start_strength = Math.round(clamp(value, MIN_STRENGTH, MAX_STRENGTH) * 1000) / 1000;
        commit();
    };
    const applyEnd = (value) => {
        state.end_strength = Math.round(clamp(value, MIN_STRENGTH, MAX_STRENGTH) * 1000) / 1000;
        commit();
    };
    const applyPoints = (value) => {
        state.points = Math.round(clamp(value, MIN_POINTS, MAX_POINTS));
        commit();
    };

    const bindDecimalInput = (input, apply, normalize) => {
        input.addEventListener("input", () => {
            const raw = input.value.trim();
            if (!raw) return; // 输入过程中的空串/负号不提交
            const value = Number(raw);
            if (!Number.isFinite(value)) return;
            apply(value);
            requestDraw();
        });
        // 失焦/回车时才回写规范化后的显示值，避免打字途中被改写打断输入
        input.addEventListener("change", () => {
            normalize();
            requestDraw();
        });
    };

    bindDecimalInput(
        startInput,
        applyStart,
        () => {
            startInput.value = trimNumber(state.start_strength);
        }
    );
    bindDecimalInput(
        endInput,
        applyEnd,
        () => {
            endInput.value = trimNumber(state.end_strength);
        }
    );
    bindDecimalInput(
        pointsInput,
        applyPoints,
        () => {
            pointsInput.value = String(state.points);
        }
    );

    curveSelect.addEventListener("change", () => {
        state.curve = CURVE_LABELS[curveSelect.value] ? curveSelect.value : "linear";
        commit();
        requestDraw();
    });

    listInput.addEventListener("input", () => {
        state.strength_list = listInput.value;
        commit();
        requestDraw();
    });

    // 文本输入框没有原生 step：滚轮/方向键都手动按 0.05（曲线点数按 1）
    const bindWheelStep = (input, step, min, max, apply) => {
        input.addEventListener("wheel", (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!event.deltaY) return;
            const raw = input.value.trim();
            if (!raw) return;
            const current = Number(raw);
            if (!Number.isFinite(current)) return;
            const direction = event.deltaY < 0 ? 1 : -1;
            const next = clamp(
                Math.round((current + direction * step) * 1000) / 1000,
                min,
                max
            );
            input.value = trimNumber(next);
            apply(next);
            requestDraw();
        }, { passive: false });
    };

    const bindArrowStep = (input, step, min, max, apply) => {
        input.addEventListener("keydown", (event) => {
            if (event.key === "Enter") {
                event.preventDefault();
                input.blur();
                return;
            }
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            const raw = input.value.trim();
            if (!raw) return;
            const current = Number(raw);
            if (!Number.isFinite(current)) return;
            const direction = event.key === "ArrowUp" ? 1 : -1;
            const next = clamp(
                Math.round((current + direction * step) * 1000) / 1000,
                min,
                max
            );
            input.value = trimNumber(next);
            apply(next);
            requestDraw();
        });
    };

    bindWheelStep(startInput, 0.05, MIN_STRENGTH, MAX_STRENGTH, applyStart);
    bindWheelStep(endInput, 0.05, MIN_STRENGTH, MAX_STRENGTH, applyEnd);
    bindWheelStep(pointsInput, 1, MIN_POINTS, MAX_POINTS, applyPoints);
    bindArrowStep(startInput, 0.05, MIN_STRENGTH, MAX_STRENGTH, applyStart);
    bindArrowStep(endInput, 0.05, MIN_STRENGTH, MAX_STRENGTH, applyEnd);
    bindArrowStep(pointsInput, 1, MIN_POINTS, MAX_POINTS, applyPoints);

    generateBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        drag = null;
        hoverIndex = -1;
        writeValues(
            generateSchedule(
                state.start_strength,
                state.end_strength,
                state.curve,
                state.points
            )
        );
        requestDraw();
    });

    clearBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        drag = null;
        hoverIndex = -1;
        state.strength_list = "";
        listInput.value = "";
        commit();
        requestDraw();
    });

    /* ---------- 画布拖动 / 悬浮 / 滚轮 ---------- */
    function onPointerDown(event) {
        if (event.button !== undefined && event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();

        const resolved = resolveSchedule(state);
        if (resolved.error) return;
        const geo = layout();
        const point = localPoint(event, geo);
        const index = xIndexOf(point.x, point.y, resolved.values.length, geo);
        if (index < 0) return;
        const range = computeRange(resolved.values, resolved.reference);

        let values = resolved.values;
        if (!resolved.manual) {
            // 第一次拖动把自动曲线落成显式列表，之后进入手动模式
            values = resolved.reference.slice();
            writeValues(values);
        }

        drag = { index, range, values: values.slice() };
        hoverIndex = index;
        try {
            canvas.setPointerCapture?.(event.pointerId);
        } catch (error) {
            console.warn("[VisualLoRALoader] setPointerCapture 失败:", error);
        }
        canvas.style.cursor = "grabbing";
        requestDraw();
    }

    function onPointerMove(event) {
        event.stopPropagation();
        const geo = layout();
        const point = localPoint(event, geo);

        if (drag) {
            event.preventDefault();
            const value = valueFor(point.y, drag.range, geo);
            drag.values[drag.index] = Math.round(value * 1000) / 1000;
            writeValues(drag.values);
            requestDraw();
            return;
        }

        const resolved = resolveSchedule(state);
        if (resolved.error) {
            if (hoverIndex !== -1) {
                hoverIndex = -1;
                canvas.style.cursor = "crosshair";
                requestDraw();
            }
            return;
        }
        const index = xIndexOf(point.x, point.y, resolved.values.length, geo);
        if (index !== hoverIndex) {
            hoverIndex = index;
            canvas.style.cursor = index >= 0 ? "grab" : "crosshair";
            requestDraw();
        }
    }

    function onWheel(event) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.deltaY) return;
        const resolved = resolveSchedule(state);
        if (resolved.error) return;
        const geo = layout();
        const point = localPoint(event, geo);
        const index = xIndexOf(point.x, point.y, resolved.values.length, geo);
        if (index < 0) return;

        const values = (resolved.manual ? resolved.values : resolved.reference).slice();
        const direction = event.deltaY < 0 ? 1 : -1;
        values[index] = clamp(
            Math.round((values[index] + direction * 0.05) * 1000) / 1000,
            MIN_STRENGTH,
            MAX_STRENGTH
        );
        writeValues(values);
        hoverIndex = index;
        requestDraw();
    }

    function endDrag(event) {
        if (!drag) return;
        event.stopPropagation();
        drag = null;
        canvas.style.cursor = "crosshair";
        try {
            if (event.pointerId !== undefined && canvas.hasPointerCapture?.(event.pointerId)) {
                canvas.releasePointerCapture(event.pointerId);
            }
        } catch (error) {
            console.warn("[VisualLoRALoader] releasePointerCapture 失败:", error);
        }
        // 松开后如果鼠标仍在图上，保持焦点读数；否则清空
        const resolved = resolveSchedule(state);
        if (!resolved.error) {
            const geo = layout();
            const point = localPoint(event, geo);
            hoverIndex = xIndexOf(point.x, point.y, resolved.values.length, geo);
        } else {
            hoverIndex = -1;
        }
        canvas.style.cursor = hoverIndex >= 0 ? "grab" : "crosshair";
        requestDraw();
    }

    for (const eventName of [
        "pointerdown",
        "pointermove",
        "pointerup",
        "pointercancel",
        "mousedown",
        "mouseup",
        "dblclick",
        "contextmenu",
    ]) {
        canvas.addEventListener(eventName, (event) => event.stopPropagation());
    }
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("pointerleave", () => {
        if (drag) return;
        if (hoverIndex !== -1) {
            hoverIndex = -1;
            canvas.style.cursor = "crosshair";
            requestDraw();
        }
    });
    canvas.addEventListener("wheel", onWheel, { passive: false });

    /* ---------- 拖拽面板 ---------- */
    let panelDrag = null;
    header.addEventListener("pointerdown", (event) => {
        if (event.button !== undefined && event.button !== 0) return;
        if (event.target.closest("button")) return;
        const rect = panel.getBoundingClientRect();
        panelDrag = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            left: rect.left,
            top: rect.top,
        };
        header.setPointerCapture?.(event.pointerId);
        event.preventDefault();
    });
    header.addEventListener("pointermove", (event) => {
        if (!panelDrag || event.pointerId !== panelDrag.pointerId) return;
        const rect = panel.getBoundingClientRect();
        const margin = 8;
        const nextLeft = clamp(
            panelDrag.left + (event.clientX - panelDrag.startX),
            margin,
            Math.max(margin, window.innerWidth - rect.width - margin)
        );
        const nextTop = clamp(
            panelDrag.top + (event.clientY - panelDrag.startY),
            margin,
            Math.max(margin, window.innerHeight - rect.height - margin)
        );
        panel.style.left = `${Math.round(nextLeft)}px`;
        panel.style.top = `${Math.round(nextTop)}px`;
    });
    const endPanelDrag = (event) => {
        if (!panelDrag || event.pointerId !== panelDrag.pointerId) return;
        panelDrag = null;
        try {
            if (header.hasPointerCapture?.(event.pointerId)) {
                header.releasePointerCapture(event.pointerId);
            }
        } catch (error) {
            console.warn("[VisualLoRALoader] 面板拖拽释放失败:", error);
        }
    };
    header.addEventListener("pointerup", endPanelDrag);
    header.addEventListener("pointercancel", endPanelDrag);

    /* ---------- 生命周期 ---------- */
    const onDocumentPointerDown = (event) => {
        if (!panel.isConnected) {
            closeLoraCurvePopup();
            return;
        }
        if (panel.contains(event.target) || anchor.contains(event.target)) return;
        closeLoraCurvePopup();
    };

    const onKeyDown = (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        closeLoraCurvePopup();
    };

    const onWindowResize = () => {
        if (!panel.isConnected || !anchor.isConnected) {
            closeLoraCurvePopup();
            return;
        }
        positionPanel(panel, anchor);
    };

    // 节点行列表滚动后锚点会移走，固定的弹窗会看起来"脱锚"，直接关闭更干净
    const onDocumentScroll = (event) => {
        if (panel.contains(event.target)) return;
        closeLoraCurvePopup();
    };

    document.addEventListener("pointerdown", onDocumentPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("scroll", onDocumentScroll, true);
    window.addEventListener("resize", onWindowResize);

    const cleanup = () => {
        closed = true;
        if (syncFlashTimer !== null) {
            clearTimeout(syncFlashTimer);
            syncFlashTimer = null;
        }
        document.removeEventListener("pointerdown", onDocumentPointerDown, true);
        document.removeEventListener("keydown", onKeyDown, true);
        document.removeEventListener("scroll", onDocumentScroll, true);
        window.removeEventListener("resize", onWindowResize);
        if (typeof onClose === "function") {
            try {
                onClose();
            } catch (error) {
                console.warn("[VisualLoRALoader] 曲线面板关闭回调失败:", error);
            }
        }
    };

    activePopup = { panel, anchor, cleanup };

    /* ---------- 初始渲染 ---------- */
    paintModeBadge();
    positionPanel(panel, anchor);
    panel.style.visibility = "visible";

    requestAnimationFrame(() => {
        requestDraw();
    });

    return {
        panel,
        close: closeLoraCurvePopup,
        getSchedule: () => ({ ...state }),
    };
}

/** 供外部在当前弹窗附近刷新（例如 LoRA 行被替换时主动关闭）。 */
export function isLoraCurvePopupOpen() {
    return Boolean(activePopup && activePopup.panel.isConnected);
}

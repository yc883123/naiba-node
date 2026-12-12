/**
 * Visual LoRA Loader - 前端UI扩展
 * 提供全屏模态弹窗选择LoRA，支持图片预览、搜索导航、文件夹浏览、网格/列表视图切换
 */

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { createPresetsModal, openSavePresetDialog, openResetToPresetDialog, getLoadedPresetName, setLoadedPresetName } from "./naiba_preset_utils.js";
import { createCurveEntryButton, openLoraCurvePopup, closeLoraCurvePopup, normalizeSchedule, resizeStrengthList } from "./lora_curve_popup.js";

// 当前节点「首次打开曲线面板」的点数默认值；存 node.properties，随工作流保存。
const FIRST_OPEN_POINTS_PROP = "naiba_visual_lora_first_points";

// ========== 灰态 M 输入框：隐藏原生上下箭头 ==========
// 曲线模式下 M 输入框置灰，原生 number 输入框仍会在悬浮时显示上下箭头，
// 容易让人误以为可以点按改值。用类名只在该状态下隐藏 spinner。
const M_CURVE_SPINNER_STYLE_ID = "naiba-visual-lora-mode-styles";

function ensureVisualLoraModeStyles() {
    if (document.getElementById(M_CURVE_SPINNER_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = M_CURVE_SPINNER_STYLE_ID;
    style.textContent = `
        input.naiba-lora-m-curve::-webkit-inner-spin-button,
        input.naiba-lora-m-curve::-webkit-outer-spin-button {
            -webkit-appearance: none;
            margin: 0;
        }
        input.naiba-lora-m-curve {
            -moz-appearance: textfield;
        }
    `;
    document.head.appendChild(style);
}

ensureVisualLoraModeStyles();

// ========== 颜色常量 ==========
const COLORS = {
    modalBg: "#1a1a2e",
    headerBg: "#16213e",
    contentBg: "#0f1729",
    accent: "#6c5ce7",
    accentHover: "#7c6cf7",
    danger: "#ff6b6b",
    dangerHover: "#ff8b8b",
    success: "#2ed573",
    favorite: "#ff9f43",      // 收藏按钮颜色（橙色）
    favoriteActive: "#ff6b6b", // 已收藏颜色（红色）
    text: "#e0e0e0",
    textDim: "#888",
    border: "#2a3a5c",
    inputBg: "#0a0f1e",
    listItemBg: "#16213e",
    listItemHover: "#1e2a4a",
    listItemActive: "#2a3a6a",
    cardBg: "#16213e",
    cardBorder: "#2a3a5c",
    favoriteBorder: "#ff9f43", // 收藏卡片边框颜色
    disabled: "#555555",       // 禁用状态颜色（灰色）
    disabledSelected: "#e8a0a0", // 选中但禁用的边框颜色（淡红：与未选中区分，不与危险红混淆）
};

// ========== 开关组件 ==========
function createToggle(initial, onChange) {
    const el = document.createElement("div");
    el.style.cssText = `
        position:relative;width:36px;height:20px;border-radius:10px;
        cursor:pointer;transition:background 0.2s;flex-shrink:0;
        background:${initial ? COLORS.accent : "#3a3a5a"};
    `;
    const knob = document.createElement("div");
    knob.style.cssText = `
        position:absolute;top:2px;left:${initial ? "18" : "2"}px;
        width:16px;height:16px;background:#fff;border-radius:50%;
        transition:left 0.2s;pointer-events:none;
    `;
    el.appendChild(knob);

    let val = initial;
    const update = () => {
        el.style.background = val ? COLORS.accent : "#3a3a5a";
        knob.style.left = val ? "18px" : "2px";
    };

    el.addEventListener("click", () => { val = !val; update(); onChange(val); });

    return { el, getValue: () => val, setValue: (v) => { val = v; update(); } };
}

// ========== 浮动预览管理 ==========
let _visualLoraFloatPreview = null;
let _visualLoraFloatImg = null;
let _visualLoraFloatLoading = null;
let _visualLoraFloatPreviewTimer = null;
let _visualLoraFloatLastPointer = { x: 0, y: 0 };
let _visualLoraFloatEdgePad = 16;

function hideVisualLoraFloatPreview() {
    if (_visualLoraFloatPreviewTimer) { clearTimeout(_visualLoraFloatPreviewTimer); _visualLoraFloatPreviewTimer = null; }
    if (_visualLoraFloatPreview) {
        _visualLoraFloatPreview.style.display = "none";
        _visualLoraFloatPreview._name = null;
    }
}

function placeVisualLoraFloatPreview(ev) {
    if (!_visualLoraFloatPreview) return;
    const pad = _visualLoraFloatEdgePad;
    const vpW = window.innerWidth || document.documentElement.clientWidth;
    const vpH = window.innerHeight || document.documentElement.clientHeight;
    const rect = _visualLoraFloatPreview.getBoundingClientRect();
    let x = (ev.clientX ?? _visualLoraFloatLastPointer.x) + 20;
    let y = (ev.clientY ?? _visualLoraFloatLastPointer.y) - 10;
    x = Math.max(pad, Math.min(x, vpW - pad - (rect.width || 0)));
    y = Math.max(pad, Math.min(y, vpH - pad - (rect.height || 0)));
    _visualLoraFloatPreview.style.left = x + "px";
    _visualLoraFloatPreview.style.top = y + "px";
}

function showVisualLoraFloatPreview(url) {
    if (!_visualLoraFloatPreview) {
        _visualLoraFloatPreview = document.createElement("div");
        _visualLoraFloatPreview.style.cssText = "position:fixed;z-index:99999;background:#000;display:none;pointer-events:none;max-width:160px;max-height:480px;";
        _visualLoraFloatLoading = document.createElement("div");
        _visualLoraFloatLoading.textContent = "Loading preview...";
        _visualLoraFloatLoading.style.cssText = "color:#bbb;font-size:12px;padding:12px 16px;white-space:nowrap;";
        _visualLoraFloatPreview.appendChild(_visualLoraFloatLoading);
        _visualLoraFloatImg = document.createElement("img");
        _visualLoraFloatImg.onload = function() {
            if (_visualLoraFloatLoading) _visualLoraFloatLoading.style.display = "none";
            if (_visualLoraFloatImg) _visualLoraFloatImg.style.display = "";
        };
        _visualLoraFloatImg.style.cssText = "display:none;max-width:160px;max-height:480px;";
        _visualLoraFloatPreview.appendChild(_visualLoraFloatImg);
        document.body.appendChild(_visualLoraFloatPreview);
    }
    if (_visualLoraFloatPreview._name === url) {
        _visualLoraFloatPreview.style.display = "block";
        placeVisualLoraFloatPreview(_visualLoraFloatLastPointer);
        return;
    }
    _visualLoraFloatPreview._name = url;
    _visualLoraFloatImg.style.display = "none";
    _visualLoraFloatImg.removeAttribute("src");
    if (_visualLoraFloatLoading) { _visualLoraFloatLoading.style.display = ""; _visualLoraFloatLoading.textContent = "Loading preview..."; }
    _visualLoraFloatPreview.style.display = "block";
    _visualLoraFloatImg.src = url;
    placeVisualLoraFloatPreview(_visualLoraFloatLastPointer);
}

function scheduleVisualLoraFloatPreview(ev, url) {
    _visualLoraFloatLastPointer = { x: ev.clientX, y: ev.clientY };
    if (_visualLoraFloatPreviewTimer) { clearTimeout(_visualLoraFloatPreviewTimer); _visualLoraFloatPreviewTimer = null; }
    _visualLoraFloatPreviewTimer = setTimeout(function() { _visualLoraFloatPreviewTimer = null; showVisualLoraFloatPreview(url); }, 320);
}

// ========== 单例模态框管理 ==========
let currentModal = null;

/**
 * 创建Visual LoRA Loader模态框
 * @param {Object} node - ComfyUI 节点实例
 * @param {Array} loraList - LoRA文件列表
 */
function createVisualLoraModal(node, loraList) {
    // 防止重复打开
    if (currentModal) {
        currentModal.focus();
        return;
    }
    // 全屏选择器会重排节点行，行内曲线面板失去锚点，先关闭
    closeLoraCurvePopup();

    // ========== 创建模态框容器 ==========
    const overlay = document.createElement("div");
    overlay.style.cssText = `
        position:fixed;top:0;left:0;width:100%;height:100%;
        background:rgba(0,0,0,0.8);z-index:10000;
        display:flex;align-items:center;justify-content:center;
    `;

    const modal = document.createElement("div");
    modal.style.cssText = `
        width:90vw;max-width:1200px;height:85vh;
        background:${COLORS.modalBg};
        border-radius:8px;border:1px solid ${COLORS.border};
        display:flex;flex-direction:column;overflow:hidden;
        box-shadow:0 10px 40px rgba(0,0,0,0.5);
    `;

    // ========== 标题栏 ==========
    const header = document.createElement("div");
    header.style.cssText = `
        display:flex;align-items:center;justify-content:space-between;
        padding:12px 16px;background:${COLORS.headerBg};
        border-bottom:1px solid ${COLORS.border};
    `;

    const title = document.createElement("div");
    title.textContent = "Visual LoRA Loader";
    title.style.cssText = `color:${COLORS.text};font-size:16px;font-weight:600;`;

    const headerRight = document.createElement("div");
    headerRight.style.cssText = "display:flex;align-items:center;gap:12px;";

    // 视图切换按钮
    const viewToggle = document.createElement("div");
    viewToggle.style.cssText = `
        display:flex;align-items:center;gap:4px;
        background:${COLORS.inputBg};border-radius:4px;padding:2px;
    `;

    const gridViewBtn = document.createElement("button");
    gridViewBtn.textContent = "网格";
    gridViewBtn.style.cssText = `
        padding:4px 8px;border:none;background:${COLORS.accent};
        color:white;border-radius:3px;cursor:pointer;font-size:11px;
    `;

    const listViewBtn = document.createElement("button");
    listViewBtn.textContent = "列表";
    listViewBtn.style.cssText = `
        padding:4px 8px;border:none;background:transparent;
        color:${COLORS.textDim};border-radius:3px;cursor:pointer;font-size:11px;
    `;

    viewToggle.appendChild(gridViewBtn);
    viewToggle.appendChild(listViewBtn);
    headerRight.appendChild(viewToggle);

    // 关闭按钮
    const closeBtn = document.createElement("div");
    closeBtn.textContent = "\u2715";
    closeBtn.style.cssText = `
        color:${COLORS.textDim};cursor:pointer;font-size:16px;
        padding:4px 8px;border-radius:4px;transition:all 0.15s;
    `;
    closeBtn.addEventListener("mouseenter", () => {
        closeBtn.style.color = COLORS.text;
        closeBtn.style.background = "rgba(255,255,255,0.1)";
    });
    closeBtn.addEventListener("mouseleave", () => {
        closeBtn.style.color = COLORS.textDim;
        closeBtn.style.background = "none";
    });
    closeBtn.addEventListener("click", () => closeModal());

    header.appendChild(title);
    header.appendChild(headerRight);
    header.appendChild(closeBtn);
    modal.appendChild(header);

    // ========== 工具栏 ==========
    const toolbar = document.createElement("div");
    toolbar.style.cssText = `
        display:flex;align-items:center;gap:12px;padding:8px 16px;
        background:${COLORS.headerBg};border-bottom:1px solid ${COLORS.border};
    `;

    // 搜索框
    const searchInput = document.createElement("input");
    searchInput.type = "text";
    searchInput.placeholder = "搜索LoRA...";
    searchInput.style.cssText = `
        flex:1;max-width:300px;padding:6px 10px;
        background:${COLORS.inputBg};border:1px solid ${COLORS.border};
        border-radius:4px;color:${COLORS.text};font-size:12px;outline:none;
    `;

    // 文件夹导航
    const folderNav = document.createElement("div");
    folderNav.style.cssText = `
        display:flex;align-items:center;gap:4px;flex:1;
    `;

    const currentPath = document.createElement("span");
    currentPath.textContent = "/";
    currentPath.style.cssText = `color:${COLORS.textDim};font-size:12px;`;

    folderNav.appendChild(currentPath);

    // 当前目录真实路径解析（junction/symlink -> 真实物理路径），缓存避免重复请求
    const realPathCache = {};
    const setCurrentPathText = (virtualPath) => {
        currentPath.textContent = virtualPath;
        currentPath.title = virtualPath;
        if (Object.prototype.hasOwnProperty.call(realPathCache, virtualPath)) {
            if (realPathCache[virtualPath]) currentPath.textContent = realPathCache[virtualPath];
            return;
        }
        fetch(`/naiba/lora/realpath?path=${encodeURIComponent(virtualPath)}`)
            .then(r => r.json())
            .then(d => {
                const rp = d && d.real_path;
                realPathCache[virtualPath] = rp || null;
                if (rp) { currentPath.textContent = rp; currentPath.title = virtualPath; }
            })
            .catch(() => { realPathCache[virtualPath] = null; });
    };

    // 排序方式切换（字母序 / 修改时间倒序），选择持久化到 localStorage
    const SORT_MODE_STORAGE_KEY = "naiba_visual_lora_sort_mode";
    let sortMode = "name";
    try {
        if (localStorage.getItem(SORT_MODE_STORAGE_KEY) === "time") sortMode = "time";
    } catch (e) { /* localStorage 不可用时保持默认字母序 */ }

    // LoRA 文件修改时间（name -> ms），懒加载：首次切到时间排序或恢复时间排序时才请求
    let loraMtimes = null;
    let loraMtimesPromise = null;
    const ensureLoraMtimes = (force = false) => {
        if (force) { loraMtimes = null; loraMtimesPromise = null; }
        // 空对象视为未就绪：拉取失败后再次调用会真正重新请求，而不是永远拿到空缓存
        if (loraMtimes && Object.keys(loraMtimes).length > 0) return Promise.resolve(loraMtimes);
        if (!loraMtimesPromise) {
            loraMtimesPromise = api.fetchApi("/naiba/lora/mtimes")
                .then((r) => r.json())
                .then((d) => {
                    loraMtimes = (d && d.mtimes) || {};
                    return loraMtimes;
                })
                .catch((e) => {
                    console.warn("[VisualLoRALoader] 加载LoRA修改时间失败，时间排序退化为字母序:", e);
                    loraMtimes = {};
                    return loraMtimes;
                });
        }
        return loraMtimesPromise;
    };

    // 按当前排序方式排序列表（默认保持原有字母序不动；时间倒序时最新在前）
    const applyCurrentSort = (list) => {
        if (sortMode !== "time") return list;
        const mtimes = loraMtimes || {};
        // mtimes 的键是 object_info 原始名（Windows 下 "\" 分隔），而目录树拼接出的
        // 显示名是 "/" 分隔且带前导斜杠（如 "/anima/xxx"），直接查表会让子目录文件
        // 全部拿不到时间、退化成字母序（此前只有刷新按钮路径用原始名，排序才"碰巧"正确）。
        const norm = (n) => String(n || "").replace(/\\/g, "/").replace(/^\/+/, "");
        const timeOf = new Map(Object.entries(mtimes).map(([k, v]) => [norm(k), v]));
        return [...list].sort((a, b) => {
            const ta = timeOf.get(norm(a)) ?? 0;
            const tb = timeOf.get(norm(b)) ?? 0;
            if (tb !== ta) return tb - ta;
            return norm(a).localeCompare(norm(b));
        });
    };

    const sortBtn = document.createElement("button");
    sortBtn.style.cssText = `
        padding:6px 12px;background:transparent;
        color:${COLORS.textDim};border:1px solid ${COLORS.border};
        border-radius:4px;cursor:pointer;font-size:12px;
    `;
    const updateSortBtnUI = () => {
        if (sortMode === "time") {
            sortBtn.textContent = "排序: 最新优先";
            sortBtn.style.background = COLORS.accent;
            sortBtn.style.color = "white";
            sortBtn.style.borderColor = COLORS.accent;
            sortBtn.title = "当前按修改时间倒序（最新在前），点击恢复字母序";
        } else {
            sortBtn.textContent = "排序: 字母序";
            sortBtn.style.background = "transparent";
            sortBtn.style.color = COLORS.textDim;
            sortBtn.style.borderColor = COLORS.border;
            sortBtn.title = "当前按字母序，点击切换为修改时间倒序（最新在前）";
        }
    };
    updateSortBtnUI();
    sortBtn.addEventListener("click", () => {
        sortMode = sortMode === "time" ? "name" : "time";
        try { localStorage.setItem(SORT_MODE_STORAGE_KEY, sortMode); } catch (e) { /* 忽略持久化失败 */ }
        updateSortBtnUI();
        renderLoraList();
        // 时间排序依赖文件修改时间，数据未就绪时先按原序渲染，就绪后重排
        if (sortMode === "time") {
            ensureLoraMtimes().then(() => { if (sortMode === "time") renderLoraList(); });
        }
    });

    // 预设按钮
    const presetBtn = document.createElement("button");
    presetBtn.textContent = "预设";
    presetBtn.style.cssText = `
        padding:6px 12px;background:${COLORS.accent};
        color:white;border:none;border-radius:4px;cursor:pointer;font-size:12px;
    `;
    presetBtn.addEventListener("click", () => {
        openPresetsModal(node);
    });

    toolbar.appendChild(searchInput);
    toolbar.appendChild(folderNav);
    toolbar.appendChild(sortBtn);
    toolbar.appendChild(presetBtn);
    
    // 刷新列表按钮
    const refreshBtn = document.createElement("button");
    refreshBtn.textContent = "刷新列表";
    refreshBtn.style.cssText = `
        padding:6px 12px;background:transparent;
        color:${COLORS.textDim};border:1px solid ${COLORS.border};
        border-radius:4px;cursor:pointer;font-size:12px;
    `;
    refreshBtn.addEventListener("click", async () => {
        refreshBtn.disabled = true;
        refreshBtn.textContent = "刷新中...";
        try {
            const resp = await api.fetchApi("/object_info/LoraLoader");
            const info = await resp.json();
            if (info.LoraLoader?.input?.required?.lora_name) {
                const newList = info.LoraLoader.input.required.lora_name[0] || [];
                // 更新 loraList（通过闭包引用的外部变量）
                loraList.length = 0;
                loraList.push(...newList);
                filteredLoras = [...loraList];
                // 更新文件夹结构
                folderStructure = buildFolderStructure(loraList);
                // 重新渲染列表
                renderLoraList();
                // 文件列表可能已变化，失效修改时间缓存并按需重排
                ensureLoraMtimes(true).then(() => {
                    if (sortMode === "time") renderLoraList();
                });
            }
        } catch (e) {
            console.warn("[VisualLoRALoader] 刷新列表失败:", e);
        }
        refreshBtn.textContent = "刷新列表";
        refreshBtn.disabled = false;
    });
    toolbar.appendChild(refreshBtn);
    
    modal.appendChild(toolbar);

    // ========== 内容区域 ==========
    const content = document.createElement("div");
    content.style.cssText = `
        flex:1;display:flex;overflow:hidden;
    `;

    // 左侧文件夹树
    const sidebar = document.createElement("div");
    sidebar.style.cssText = `
        width:200px;border-right:1px solid ${COLORS.border};
        overflow-y:auto;padding:8px;
    `;

    // 右侧LoRA列表
    const mainContent = document.createElement("div");
    mainContent.style.cssText = `
        flex:1;overflow-y:auto;padding:8px;
    `;

    content.appendChild(sidebar);
    content.appendChild(mainContent);
    modal.appendChild(content);

    // ========== 底部状态栏 ==========
    const statusBar = document.createElement("div");
    statusBar.style.cssText = `
        display:flex;align-items:center;justify-content:space-between;
        padding:8px 16px;background:${COLORS.headerBg};
        border-top:1px solid ${COLORS.border};
    `;

    const selectedCount = document.createElement("span");
    selectedCount.textContent = "已选择: 0 个LoRA";
    selectedCount.style.cssText = `color:${COLORS.textDim};font-size:12px;`;

    const buttonGroup = document.createElement("div");
    buttonGroup.style.cssText = "display:flex;gap:8px;";

    const cancelBtn = document.createElement("button");
    cancelBtn.textContent = "取消";
    cancelBtn.style.cssText = `
        padding:8px 16px;background:transparent;
        color:${COLORS.textDim};border:1px solid ${COLORS.border};
        border-radius:4px;cursor:pointer;font-size:12px;
    `;
    cancelBtn.addEventListener("click", () => closeModal());

    const applyBtn = document.createElement("button");
    applyBtn.textContent = "应用";
    applyBtn.style.cssText = `
        padding:8px 16px;background:${COLORS.accent};
        color:white;border:none;border-radius:4px;cursor:pointer;font-size:12px;
    `;
    applyBtn.addEventListener("click", () => {
        applySelectedLoras();
        closeModal();
    });

    buttonGroup.appendChild(cancelBtn);
    buttonGroup.appendChild(applyBtn);

    statusBar.appendChild(selectedCount);
    statusBar.appendChild(buttonGroup);
    modal.appendChild(statusBar);

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    // ========== 内部状态 ==========
    let currentView = "grid"; // "grid" or "list"
    let currentFolder = "/";
    let currentCategory = "all"; // "all", "selected", 或 "favorite"
    // 选中状态提升为节点级，确保画布显示区与弹窗内部始终保持一致
    const selectedLoras = (node._visualSelectedLoras = node._visualSelectedLoras || new Map()); // name -> {strength_model, strength_clip, enabled}

    // 选中键归一化匹配（规范形：正斜杠分隔、无前导斜杠，与 lora_data 存储格式一致）：
    // - lora_data 中的名字是 "anima/xxx"（无前导斜杠）
    // - 「全部」视图卡片名来自 getLorasInFolder，输出 "/anima/xxx"（带前导斜杠）
    // - 刷新按钮路径的名字来自 object_info，Windows 下是 "anima\xxx"（反斜杠）
    // 三种形态必须视为同一个文件，否则「全部」视图下已选 LoRA 显示为未选中（连带启用状态也错）
    const normalizeSelectionKey = (name) => String(name || "").replace(/\\/g, "/").replace(/^\/+/, "");
    const findSelectionKey = (lora) => {
        const target = normalizeSelectionKey(lora);
        for (const key of selectedLoras.keys()) {
            if (normalizeSelectionKey(key) === target) return key;
        }
        return null;
    };
    const getSelectionConfig = (lora) => {
        const key = findSelectionKey(lora);
        return key === null ? null : selectedLoras.get(key);
    };
    let favoriteLoras = new Map(); // name -> {custom_prompt, custom_image_path, favorited_at}
    let filteredLoras = [...loraList];
    let folderStructure = buildFolderStructure(loraList);

    // ========== 加载收藏数据 ==========
    async function loadFavorites() {
        try {
            const response = await api.fetchApi('/naiba/lora/favorites/list');
            const result = await response.json();
            if (result.success && result.favorites) {
                favoriteLoras.clear();
                Object.entries(result.favorites).forEach(([name, data]) => {
                    favoriteLoras.set(name, data);
                });
            }
        } catch (e) {
            console.warn("[VisualLoRALoader] 加载收藏数据失败:", e);
        }
    }

    // ========== 切换收藏状态 ==========
    async function toggleFavorite(loraName) {
        const isFavorited = favoriteLoras.has(loraName);
        
        try {
            if (isFavorited) {
                // 取消收藏
                const response = await api.fetchApi(`/naiba/lora/favorites/remove?name=${encodeURIComponent(loraName)}`, {
                    method: 'DELETE'
                });
                const result = await response.json();
                if (result.success) {
                    favoriteLoras.delete(loraName);
                    renderFolderTree();
                    renderLoraList();
                }
            } else {
                // 添加收藏
                const response = await api.fetchApi('/naiba/lora/favorites/add', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name: loraName })
                });
                const result = await response.json();
                if (result.success && result.favorite) {
                    favoriteLoras.set(loraName, result.favorite);
                    renderFolderTree();
                    renderLoraList();
                }
            }
        } catch (e) {
            console.warn("[VisualLoRALoader] 收藏操作失败:", e);
        }
    }

    // 从节点加载现有选择
    function loadExistingSelection() {
        const loraDataWidget = node.widgets?.find((w) => w.name === "lora_data");
        // 每次打开弹窗都先清空，再以 lora_data 为准重建，保证与画布一致
        selectedLoras.clear();
        if (!loraDataWidget) return;
        try {
            const data = JSON.parse(loraDataWidget.value || "[]");
            data.forEach(item => {
                if (item.name) {
                    // 保留所有字段（包括 sha256 等额外字段）；键规范化，
                    // 避免 "/anima/x" 与 "anima/x" 两种历史形态并存造成重复条目
                    const config = { ...item };
                    config.strength_model = config.strength_model || 1.0;
                    config.strength_clip = config.strength_clip || 1.0;
                    if (config.enabled === undefined) config.enabled = true;
                    selectedLoras.set(normalizeSelectionKey(item.name), config);
                }
            });
        } catch (e) {
            console.warn("[VisualLoraLoader] 加载现有选择失败:", e);
        }
    }
    loadExistingSelection();

    // ========== 关闭模态框 ==========
    function closeModal() {
        document.body.removeChild(overlay);
        currentModal = null;
        document.removeEventListener("keydown", escHandler);
    }

    // ESC 关闭
    const escHandler = (e) => {
        if (e.key === "Escape") closeModal();
    };
    document.addEventListener("keydown", escHandler);

    // ========== 构建文件夹结构 ==========
    function buildFolderStructure(loraList) {
        // 每次全量重建：复用旧对象会残留已删除文件的目录条目与父目录引用
        const structure = { "/": [] };

        loraList.forEach(lora => {
            const parts = lora.split(/[\\/]/);
            if (parts.length === 1) {
                // 根目录文件
                structure["/"].push(lora);
            } else {
                // 子目录文件
                let currentPath = "/";
                for (let i = 0; i < parts.length - 1; i++) {
                    const folder = parts[i];
                    const parentPath = currentPath;
                    currentPath = currentPath === "/" ? `/${folder}` : `${currentPath}/${folder}`;
                    
                    if (!structure[currentPath]) {
                        structure[currentPath] = [];
                        // 确保父目录存在
                        if (!structure[parentPath]) {
                            structure[parentPath] = [];
                        }
                        // 添加子目录引用
                        if (!structure[parentPath].includes(folder + "/")) {
                            structure[parentPath].push(folder + "/");
                        }
                    }
                }
                // 添加文件到最终目录
                if (!structure[currentPath]) {
                    structure[currentPath] = [];
                }
                structure[currentPath].push(parts[parts.length - 1]);
            }
        });
        
        return structure;
    }

    // ========== 视图切换 ==========
    gridViewBtn.addEventListener("click", () => {
        currentView = "grid";
        gridViewBtn.style.background = COLORS.accent;
        gridViewBtn.style.color = "white";
        listViewBtn.style.background = "transparent";
        listViewBtn.style.color = COLORS.textDim;
        renderLoraList();
    });

    listViewBtn.addEventListener("click", () => {
        currentView = "list";
        listViewBtn.style.background = COLORS.accent;
        listViewBtn.style.color = "white";
        gridViewBtn.style.background = "transparent";
        gridViewBtn.style.color = COLORS.textDim;
        renderLoraList();
    });

    // ========== 搜索功能 ==========
    searchInput.addEventListener("input", () => {
        const searchTerm = searchInput.value.toLowerCase();
        if (searchTerm) {
            // 搜索所有LoRA，忽略文件夹结构
            filteredLoras = loraList.filter(lora => 
                lora.toLowerCase().includes(searchTerm)
            );
            currentPath.textContent = `/搜索: ${searchTerm}`;
        } else {
            // 恢复当前文件夹视图
            filteredLoras = getLorasInFolder(currentFolder);
            setCurrentPathText(currentFolder);
        }
        renderLoraList();
    });

    // ========== 获取文件夹中的LoRA ==========
    function getLorasInFolder(folder) {
        const items = folderStructure[folder] || [];
        const loras = [];
        
        items.forEach(item => {
            if (item.endsWith("/")) {
                // 这是子文件夹，递归获取所有LoRA
                const subFolder = folder === "/" ? `/${item.slice(0, -1)}` : `${folder}/${item.slice(0, -1)}`;
                loras.push(...getLorasInFolder(subFolder));
            } else {
                // 这是LoRA文件
                const fullPath = folder === "/" ? item : `${folder}/${item}`;
                loras.push(fullPath);
            }
        });
        
        return loras;
    }

    // ========== 渲染文件夹树 ==========
    function renderFolderTree() {
        sidebar.innerHTML = "";
        
        // 类别选项卡
        const categoryTabs = document.createElement("div");
        categoryTabs.style.cssText = `
            display:flex;gap:2px;margin-bottom:8px;
            background:${COLORS.inputBg};border-radius:4px;padding:2px;
        `;
        
        const allTab = document.createElement("button");
        allTab.textContent = "全部";
        allTab.style.cssText = `
            flex:1;padding:6px 8px;border:none;
            background:${currentCategory === "all" ? COLORS.accent : "transparent"};
            color:${currentCategory === "all" ? "white" : COLORS.textDim};
            border-radius:3px;cursor:pointer;font-size:11px;
        `;
        allTab.addEventListener("click", () => {
            currentCategory = "all";
            // 恢复当前文件夹视图
            filteredLoras = getLorasInFolder(currentFolder);
            renderFolderTree();
            renderLoraList();
        });
        
        const selectedTab = document.createElement("button");
        selectedTab.textContent = "已选择";
        selectedTab.style.cssText = `
            flex:1;padding:6px 8px;border:none;
            background:${currentCategory === "selected" ? COLORS.accent : "transparent"};
            color:${currentCategory === "selected" ? "white" : COLORS.textDim};
            border-radius:3px;cursor:pointer;font-size:11px;
        `;
        selectedTab.addEventListener("click", () => {
            currentCategory = "selected";
            // 只显示已选择的LoRA
            filteredLoras = Array.from(selectedLoras.keys());
            renderFolderTree();
            renderLoraList();
        });
        
        const favoriteTab = document.createElement("button");
        favoriteTab.textContent = "收藏";
        favoriteTab.style.cssText = `
            flex:1;padding:6px 8px;border:none;
            background:${currentCategory === "favorite" ? COLORS.favorite : "transparent"};
            color:${currentCategory === "favorite" ? "white" : COLORS.textDim};
            border-radius:3px;cursor:pointer;font-size:11px;
        `;
        favoriteTab.addEventListener("click", () => {
            currentCategory = "favorite";
            // 只显示收藏的LoRA
            filteredLoras = Array.from(favoriteLoras.keys());
            renderFolderTree();
            renderLoraList();
        });
        
        categoryTabs.appendChild(allTab);
        categoryTabs.appendChild(selectedTab);
        categoryTabs.appendChild(favoriteTab);
        sidebar.appendChild(categoryTabs);
        
        // 根目录（仅在"全部"类别下显示）
        if (currentCategory === "all") {
            const rootItem = document.createElement("div");
            rootItem.textContent = "根目录";
            rootItem.style.cssText = `
                padding:6px 8px;cursor:pointer;font-size:12px;
                color:${currentFolder === "/" ? COLORS.accent : COLORS.text};
                background:${currentFolder === "/" ? COLORS.listItemActive : "transparent"};
                border-radius:4px;margin-bottom:4px;
            `;
            rootItem.addEventListener("click", () => {
                currentFolder = "/";
                setCurrentPathText("/");
                filteredLoras = getLorasInFolder("/");
                renderFolderTree();
                renderLoraList();
            });
            sidebar.appendChild(rootItem);
            
            // 渲染文件夹树
            renderFolderLevel("/", sidebar);
        } else if (currentCategory === "selected") {
            // 已选择类别下，显示提示信息
            const info = document.createElement("div");
            info.style.cssText = `
                padding:8px;font-size:11px;color:${COLORS.textDim};
                text-align:center;
            `;
            info.textContent = `已选择 ${selectedLoras.size} 个LoRA`;
            sidebar.appendChild(info);
        } else if (currentCategory === "favorite") {
            // 收藏类别下，显示提示信息
            const info = document.createElement("div");
            info.style.cssText = `
                padding:8px;font-size:11px;color:${COLORS.textDim};
                text-align:center;
            `;
            info.textContent = `收藏 ${favoriteLoras.size} 个LoRA`;
            sidebar.appendChild(info);
        }
    }

    // ========== 递归渲染文件夹层级 ==========
    // ancestorLines: 每个祖先层是否需要延续线（true=│，false=空位），用于树形制表符
    function renderFolderLevel(folder, container, ancestorLines = []) {
        const items = folderStructure[folder] || [];
        const folders = items.filter(item => item.endsWith("/"));

        folders.forEach((folderItem, idx) => {
            const folderName = folderItem.slice(0, -1);
            const fullPath = folder === "/" ? `/${folderName}` : `${folder}/${folderName}`;
            const isLast = idx === folders.length - 1;

            const folderElement = document.createElement("div");
            folderElement.style.cssText = `
                display:flex;align-items:center;cursor:pointer;font-size:12px;
                padding:4px 8px;border-radius:4px;margin-bottom:2px;
                color:${currentFolder === fullPath ? COLORS.accent : COLORS.text};
                background:${currentFolder === fullPath ? COLORS.listItemActive : "transparent"};
            `;

            // 树形制表符：根层只缩进不画符号（用户偏好）；子层祖先画 │/空位，本层画 ├/└
            const guideStyle = "flex:0 0 16px;font-family:Consolas,'Courier New',monospace;font-size:12px;line-height:1;text-align:center;";
            ancestorLines.forEach((hasLine, level) => {
                const g = document.createElement("span");
                // level 0 是根层祖先：永远画空位，不画延续线（根目录下不延伸竖线）
                g.textContent = (level === 0 || !hasLine) ? " " : "│";
                g.style.cssText = guideStyle + `color:${COLORS.textDim};opacity:0.5;`;
                folderElement.appendChild(g);
            });
            if (ancestorLines.length > 0) {
                const branch = document.createElement("span");
                branch.textContent = isLast ? "└" : "├";
                branch.style.cssText = guideStyle + `color:${COLORS.textDim};`;
                folderElement.appendChild(branch);
            } else {
                // 根层：占一个引导位宽度的纯缩进，保持子层符号与父目录文字对齐
                const indent = document.createElement("span");
                indent.style.cssText = guideStyle;
                folderElement.appendChild(indent);
            }

            const folderIcon = document.createElement("span");
            folderIcon.textContent = "📁";
            folderIcon.style.cssText = "flex:0 0 auto;margin-right:4px;";

            const folderText = document.createElement("span");
            folderText.textContent = folderName;

            folderElement.appendChild(folderIcon);
            folderElement.appendChild(folderText);

            folderElement.addEventListener("click", () => {
                currentFolder = fullPath;
                setCurrentPathText(fullPath);
                filteredLoras = getLorasInFolder(fullPath);
                renderFolderTree();
                renderLoraList();
            });

            container.appendChild(folderElement);

            // 递归渲染子文件夹：本层是否延续线取决于自己是不是最后一个兄弟
            renderFolderLevel(fullPath, container, ancestorLines.concat([!isLast]));
        });
    }

    // ========== 渲染LoRA列表 ==========
    function renderLoraList() {
        mainContent.innerHTML = "";
        
        // 根据当前类别确定要渲染的LoRA列表
        let lorasToRender = filteredLoras;
        if (currentCategory === "selected") {
            lorasToRender = Array.from(selectedLoras.keys());
        } else if (currentCategory === "favorite") {
            lorasToRender = Array.from(favoriteLoras.keys());
        }
        
        // 搜索过滤：对当前类别的数据源应用搜索词过滤
        const currentSearchTerm = searchInput.value.toLowerCase().trim();
        if (currentSearchTerm) {
            lorasToRender = lorasToRender.filter(lora =>
                lora.toLowerCase().includes(currentSearchTerm)
            );
        }

        // 应用排序方式（默认字母序保持原状，时间模式最新在前）
        lorasToRender = applyCurrentSort(lorasToRender);
        
        if (lorasToRender.length === 0) {
            const emptyMsg = document.createElement("div");
            if (currentCategory === "selected") {
                emptyMsg.textContent = "未选择任何LoRA";
            } else if (currentCategory === "favorite") {
                emptyMsg.textContent = "尚未收藏任何LoRA";
            } else {
                emptyMsg.textContent = "没有找到LoRA文件";
            }
            emptyMsg.style.cssText = `
                color:${COLORS.textDim};text-align:center;padding:40px;font-size:14px;
            `;
            mainContent.appendChild(emptyMsg);
            return;
        }

        if (currentView === "grid") {
            // 网格视图
            const grid = document.createElement("div");
            grid.style.cssText = `
                display:grid;grid-template-columns:repeat(auto-fill, minmax(200px, 1fr));
                gap:12px;padding:8px;
            `;

            lorasToRender.forEach(lora => {
                const selKey = findSelectionKey(lora);
                const isSelected = selKey !== null;
                const isFavorited = favoriteLoras.has(lora);
                const isEnabled = isSelected ? (selectedLoras.get(selKey).enabled !== false) : true;
                const card = document.createElement("div");
                
                // 卡片边框样式：选中=高亮紫(强对比)，选中但禁用=淡红边框(与未选中区分)，
                // 收藏=橙色，普通=默认，未选中禁用=灰色
                let borderColor = COLORS.cardBorder;
                let boxShadow = '';
                let borderWidth = "1px";
                if (isSelected && !isEnabled) {
                    borderColor = COLORS.disabledSelected;
                    borderWidth = "2px";
                    boxShadow = `box-shadow:0 0 0 2px ${COLORS.disabledSelected}55;`;
                } else if (!isEnabled) {
                    borderColor = COLORS.disabled;
                    boxShadow = `box-shadow:0 0 0 1px ${COLORS.disabled}40;`;
                } else if (isSelected) {
                    borderColor = COLORS.accent;
                    borderWidth = "2px";
                    boxShadow = `box-shadow:0 0 0 3px ${COLORS.accent}, 0 0 14px ${COLORS.accent}90;`;
                } else if (isFavorited) {
                    borderColor = COLORS.favoriteBorder;
                    boxShadow = `box-shadow:0 0 0 2px ${COLORS.favoriteBorder}40;`;
                }

                card.style.cssText = `
                    background:${isSelected && isEnabled ? "#242145" : COLORS.cardBg};
                    border:${borderWidth} solid ${borderColor};
                    border-radius:6px;padding:12px;cursor:pointer;
                    transition:all 0.15s;position:relative;
                    ${boxShadow}
                    ${!isEnabled ? "opacity:0.6;filter:grayscale(0.4);" : ""}
                `;

                // 图片预览区域
                const preview = document.createElement("div");
                preview.style.cssText = `
                    width:100%;aspect-ratio:1/1;background:${COLORS.inputBg};
                    border-radius:4px;margin-bottom:8px;display:flex;
                    align-items:center;justify-content:center;
                    color:${COLORS.textDim};font-size:12px;overflow:hidden;
                    position:relative;
                `;
                
                // 尝试加载预览图 - 使用本地匹配 API
                const previewImg = document.createElement("img");
                previewImg.style.cssText = `
                    width:100%;height:100%;object-fit:contain;display:none;
                `;

                // 图片加载失败时显示文字提示，但保留其他元素（收藏按钮、红叉按钮）
                previewImg.onload = () => {
                    previewImg.style.display = "block";
                    preview.querySelectorAll("[data-no-preview]").forEach((el) => el.remove());
                };
                previewImg.onerror = () => {
                    // 默认隐藏 + onload 才显示：404 时浏览器会在 onerror 触发前画出破损图标，先隐藏避免闪烁
                    previewImg.style.display = "none";
                    preview.querySelectorAll("[data-no-preview]").forEach((el) => el.remove());
                    // 创建文字提示
                    const noPreviewText = document.createElement("div");
                    noPreviewText.dataset.noPreview = "1";
                    noPreviewText.style.cssText = `
                        color:${COLORS.textDim};font-size:11px;
                        position:absolute;top:50%;left:50%;
                        transform:translate(-50%,-50%);
                        pointer-events:none;
                    `;
                    noPreviewText.textContent = "无预览图";
                    // 插入到 preview 开头，不影响其他子元素
                    preview.insertBefore(noPreviewText, preview.firstChild);
                };
                
                // 使用本地匹配 API 获取预览图
                // 传递完整的 LoRA 路径（包括子目录），而不是只传文件名
                const previewUrl = `/naiba/lora/preview?name=${encodeURIComponent(normalizeSelectionKey(lora))}`;
                previewImg.src = previewUrl;
                preview.appendChild(previewImg);

                // 收藏按钮（右下角）
                const favBtn = document.createElement("div");
                favBtn.style.cssText = `
                    position:absolute;bottom:8px;right:8px;z-index:10;
                    width:28px;height:28px;border-radius:50%;
                    display:flex;align-items:center;justify-content:center;
                    cursor:pointer;font-size:16px;
                    background:rgba(0,0,0,0.5);backdrop-filter:blur(4px);
                    transition:all 0.2s;
                    color:${isFavorited ? COLORS.favoriteActive : COLORS.textDim};
                `;
                favBtn.textContent = isFavorited ? "♥" : "♡";
                favBtn.title = isFavorited ? "取消收藏" : "收藏";
                favBtn.addEventListener("click", async (e) => {
                    e.stopPropagation();
                    await toggleFavorite(lora);
                });
                favBtn.addEventListener("mouseenter", () => {
                    favBtn.style.transform = "scale(1.1)";
                });
                favBtn.addEventListener("mouseleave", () => {
                    favBtn.style.transform = "scale(1)";
                });
                preview.appendChild(favBtn);

                // LoRA名称
                const name = document.createElement("div");
                name.textContent = lora.split('/').pop().split('\\').pop();
                name.style.cssText = `
                    color:${COLORS.text};font-size:12px;
                    white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
                `;

                // 文件路径
                const path = document.createElement("div");
                path.textContent = lora;
                path.style.cssText = `
                    color:${COLORS.textDim};font-size:10px;
                    white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
                    margin-top:4px;
                `;

                card.appendChild(preview);
                card.appendChild(name);
                card.appendChild(path);

                // 权重控制区域（初始隐藏，选中时显示）
                const weightControls = document.createElement("div");
                weightControls.style.cssText = `
                    display:flex;
                    align-items:center;gap:6px;margin-top:8px;
                    padding-top:8px;border-top:1px solid ${COLORS.border};
                `;

                const mLabel = document.createElement("span");
                mLabel.textContent = "M:";
                mLabel.style.cssText = `color:${COLORS.textDim};font-size:10px;`;

                const mInput = document.createElement("input");
                mInput.type = "number";
                mInput.value = getSelectionConfig(lora)?.strength_model ?? 1.0;
                mInput.min = -10;
                mInput.max = 10;
                mInput.step = 0.1;
                mInput.style.cssText = `
                    width:45px;padding:2px 4px;background:${COLORS.inputBg};
                    border:1px solid ${COLORS.border};border-radius:3px;
                    color:${COLORS.text};font-size:10px;text-align:center;
                `;
                mInput.addEventListener("change", (e) => {
                    e.stopPropagation();
                    const selKey = findSelectionKey(lora);
                    if (selKey !== null) {
                        selectedLoras.get(selKey).strength_model = parseFloat(mInput.value);
                    }
                });
                mInput.addEventListener("click", (e) => e.stopPropagation());

                const cLabel = document.createElement("span");
                cLabel.textContent = "C:";
                cLabel.style.cssText = `color:${COLORS.textDim};font-size:10px;`;

                const cInput = document.createElement("input");
                cInput.type = "number";
                cInput.value = getSelectionConfig(lora)?.strength_clip ?? 1.0;
                cInput.min = -10;
                cInput.max = 10;
                cInput.step = 0.1;
                cInput.style.cssText = `
                    width:45px;padding:2px 4px;background:${COLORS.inputBg};
                    border:1px solid ${COLORS.border};border-radius:3px;
                    color:${COLORS.text};font-size:10px;text-align:center;
                `;
                cInput.addEventListener("change", (e) => {
                    e.stopPropagation();
                    const selKey = findSelectionKey(lora);
                    if (selKey !== null) {
                        selectedLoras.get(selKey).strength_clip = parseFloat(cInput.value);
                    }
                });
                cInput.addEventListener("click", (e) => e.stopPropagation());

                weightControls.appendChild(mLabel);
                weightControls.appendChild(mInput);
                weightControls.appendChild(cLabel);
                weightControls.appendChild(cInput);

                card.appendChild(weightControls);

                // 启用/禁用开关（常显，无圆点，高亮 div 表达状态）
                const toggleRow = document.createElement("div");
                toggleRow.style.cssText = `
                    display:flex;align-items:center;justify-content:space-between;
                    margin-top:6px;padding:4px 6px;
                    background:${COLORS.inputBg};border-radius:4px;
                `;

                const toggleLabel = document.createElement("span");
                toggleLabel.textContent = isEnabled ? "已启用" : "已禁用";
                toggleLabel.style.cssText = `
                    font-size:10px;color:${isEnabled ? COLORS.success : COLORS.disabled};
                `;

                const toggleSwitch = document.createElement("div");
                toggleSwitch.style.cssText = `
                    width:32px;height:16px;border-radius:8px;
                    background:${isEnabled ? COLORS.success : COLORS.disabled};
                    border:1px solid ${isEnabled ? COLORS.success : COLORS.disabled};
                    position:relative;cursor:pointer;transition:all 0.2s;
                `;
                const paintSwitch = (on) => {
                    toggleSwitch.style.background = on ? COLORS.success : COLORS.disabled;
                    toggleSwitch.style.borderColor = on ? COLORS.success : COLORS.disabled;
                    const knob = document.createElement("div");
                    knob.style.cssText = `
                        width:12px;height:12px;border-radius:50%;background:white;
                        position:absolute;top:1px;${on ? "left:17px;" : "left:1px;"};
                        transition:all 0.2s;pointer-events:none;
                    `;
                    toggleSwitch.innerHTML = "";
                    toggleSwitch.appendChild(knob);
                };
                paintSwitch(isEnabled);

                // 增量刷新单张卡片外观（避免整体 renderLoraList 重渲染带来的迟滞）
                const refreshCardState = () => {
                    const selKey = findSelectionKey(lora);
                    const sel = selKey !== null;
                    const fav = favoriteLoras.has(lora);
                    const en = sel ? (selectedLoras.get(selKey).enabled !== false) : true;
                    let bc = COLORS.cardBorder, bs = "none", bw = "1px", bg = COLORS.cardBg;
                    if (sel && !en) {
                        // 选中但禁用：淡红边框，与未选中的灰色禁用卡区分
                        bc = COLORS.disabledSelected;
                        bw = "2px";
                        bs = `0 0 0 2px ${COLORS.disabledSelected}55`;
                    } else if (!en) {
                        bc = COLORS.disabled; bs = `0 0 0 1px ${COLORS.disabled}40`;
                    } else if (sel) {
                        bc = COLORS.accent; bs = `0 0 0 3px ${COLORS.accent}, 0 0 14px ${COLORS.accent}90`;
                        bw = "2px"; bg = "#242145";
                    } else if (fav) {
                        bc = COLORS.favoriteBorder; bs = `0 0 0 2px ${COLORS.favoriteBorder}40`;
                    }
                    card.style.borderColor = bc;
                    card.style.borderWidth = bw;
                    card.style.boxShadow = bs;
                    card.style.background = bg;
                    card.style.opacity = en ? "1" : "0.6";
                    card.style.filter = en ? "none" : "grayscale(0.4)";
                    toggleLabel.textContent = en ? "已启用" : "已禁用";
                    toggleLabel.style.color = en ? COLORS.success : COLORS.disabled;
                    paintSwitch(en);
                };

                toggleSwitch.addEventListener("click", (e) => {
                    e.stopPropagation();
                    const selKey = findSelectionKey(lora);
                    if (selKey === null) {
                        selectedLoras.set(normalizeSelectionKey(lora), {
                            strength_model: parseFloat(mInput.value) || 1.0,
                            strength_clip: parseFloat(cInput.value) || 1.0,
                            enabled: true
                        });
                    } else {
                        const config = selectedLoras.get(selKey);
                        config.enabled = !config.enabled;
                    }
                    updateSelectedCount();
                    refreshCardState();
                });

                toggleRow.appendChild(toggleLabel);
                toggleRow.appendChild(toggleSwitch);
                card.appendChild(toggleRow);

                card.addEventListener("click", () => {
                    const selKey = findSelectionKey(lora);
                    const wasSelected = selKey !== null;
                    if (wasSelected) {
                        selectedLoras.delete(selKey);
                    } else {
                        selectedLoras.set(normalizeSelectionKey(lora), {
                            strength_model: parseFloat(mInput.value) || 1.0,
                            strength_clip: parseFloat(cInput.value) || 1.0,
                            enabled: true
                        });
                    }
                    updateSelectedCount();
                    // “已选择”类别下取消选中需移除该卡片，仍走整体重渲染；其余情况增量刷新
                    if (currentCategory === "selected" && wasSelected) {
                        renderLoraList();
                    } else {
                        refreshCardState();
                    }
                });

                grid.appendChild(card);
            });

            mainContent.appendChild(grid);
        } else {
            // 列表视图
            const list = document.createElement("div");
            list.style.cssText = `
                display:flex;flex-direction:column;gap:4px;padding:8px;
            `;

            lorasToRender.forEach(lora => {
                const selKey = findSelectionKey(lora);
                const isSelected = selKey !== null;
                const isFavorited = favoriteLoras.has(lora);
                const isEnabled = isSelected ? (selectedLoras.get(selKey).enabled !== false) : true;
                const item = document.createElement("div");

                // 列表项边框样式：选中但禁用=淡红，未选中禁用=灰色，选中=紫色，收藏=橙色
                let borderColor = "transparent";
                let borderStyle = "";
                if (isSelected && !isEnabled) {
                    borderColor = COLORS.disabledSelected;
                    borderStyle = `border:2px solid ${borderColor};box-shadow:0 0 0 2px ${COLORS.disabledSelected}55;`;
                } else if (!isEnabled) {
                    borderColor = COLORS.disabled;
                    borderStyle = `border:1px solid ${borderColor};box-shadow:0 0 0 1px ${COLORS.disabled}40;`;
                } else if (isSelected) {
                    borderColor = COLORS.accent;
                    borderStyle = `border:2px solid ${borderColor};box-shadow:0 0 0 2px ${COLORS.accent}, 0 0 10px ${COLORS.accent}80;`;
                } else if (isFavorited) {
                    borderColor = COLORS.favoriteBorder;
                    borderStyle = `border:1px solid ${borderColor};box-shadow:0 0 0 1px ${COLORS.favoriteBorder}40;`;
                } else {
                    borderStyle = `border:1px solid transparent;`;
                }

                item.style.cssText = `
                    display:flex;align-items:center;gap:12px;
                    padding:8px 12px;background:${COLORS.listItemBg};
                    border-radius:4px;cursor:pointer;
                    transition:all 0.2s;position:relative;
                    ${!isEnabled ? "opacity:0.6;filter:grayscale(0.4);" : ""}
                    ${isSelected && isEnabled ? `background:${COLORS.listItemActive};` : ""}
                    ${borderStyle}
                `;

                // 复选框
                const checkbox = document.createElement("input");
                checkbox.type = "checkbox";
                checkbox.checked = findSelectionKey(lora) !== null;
                checkbox.style.cssText = "accent-color: #6c5ce7;";

                // LoRA名称
                const name = document.createElement("span");
                name.textContent = lora.split('/').pop().split('\\').pop();
                name.style.cssText = `color:${COLORS.text};font-size:12px;flex:1;`;

                // 文件路径
                const path = document.createElement("span");
                path.textContent = lora;
                path.style.cssText = `color:${COLORS.textDim};font-size:11px;flex:2;`;

                // 收藏按钮
                const favBtn = document.createElement("div");
                favBtn.style.cssText = `
                    width:24px;height:24px;border-radius:50%;
                    display:flex;align-items:center;justify-content:center;
                    cursor:pointer;font-size:14px;
                    transition:all 0.2s;flex-shrink:0;
                    color:${isFavorited ? COLORS.favoriteActive : COLORS.textDim};
                    background:${isFavorited ? "rgba(255,107,107,0.1)" : "transparent"};
                `;
                favBtn.textContent = isFavorited ? "♥" : "♡";
                favBtn.title = isFavorited ? "取消收藏" : "收藏";
                favBtn.addEventListener("click", async (e) => {
                    e.stopPropagation();
                    await toggleFavorite(lora);
                });
                favBtn.addEventListener("mouseenter", () => {
                    favBtn.style.transform = "scale(1.15)";
                });
                favBtn.addEventListener("mouseleave", () => {
                    favBtn.style.transform = "scale(1)";
                });

                // 权重控制（常显）
                const weightControls = document.createElement("div");
                weightControls.style.cssText = "display:flex;align-items:center;gap:8px;";

                    const mLabel = document.createElement("span");
                    mLabel.textContent = "M:";
                    mLabel.style.cssText = `color:${COLORS.textDim};font-size:11px;`;

                    const mInput = document.createElement("input");
                    mInput.type = "number";
                    mInput.value = getSelectionConfig(lora)?.strength_model ?? 1.0;
                    mInput.min = -10;
                    mInput.max = 10;
                    mInput.step = 0.1;
                    mInput.style.cssText = `
                        width:50px;padding:2px 4px;background:${COLORS.inputBg};
                        border:1px solid ${COLORS.border};border-radius:3px;
                        color:${COLORS.text};font-size:11px;text-align:center;
                    `;
                    mInput.addEventListener("change", () => {
                        const selKey = findSelectionKey(lora);
                        if (selKey !== null) {
                            selectedLoras.get(selKey).strength_model = parseFloat(mInput.value);
                        }
                    });

                    const cLabel = document.createElement("span");
                    cLabel.textContent = "C:";
                    cLabel.style.cssText = `color:${COLORS.textDim};font-size:11px;`;

                    const cInput = document.createElement("input");
                    cInput.type = "number";
                    cInput.value = getSelectionConfig(lora)?.strength_clip ?? 1.0;
                    cInput.min = -10;
                    cInput.max = 10;
                    cInput.step = 0.1;
                    cInput.style.cssText = `
                        width:50px;padding:2px 4px;background:${COLORS.inputBg};
                        border:1px solid ${COLORS.border};border-radius:3px;
                        color:${COLORS.text};font-size:11px;text-align:center;
                    `;
                    cInput.addEventListener("change", () => {
                        const selKey = findSelectionKey(lora);
                        if (selKey !== null) {
                            selectedLoras.get(selKey).strength_clip = parseFloat(cInput.value);
                        }
                    });

                    weightControls.appendChild(mLabel);
                    weightControls.appendChild(mInput);
                    weightControls.appendChild(cLabel);
                    weightControls.appendChild(cInput);

                item.appendChild(checkbox);
                item.appendChild(name);
                item.appendChild(path);
                item.appendChild(favBtn);

                // 启用/禁用开关（常显，无圆点）
                const toggleSwitch = document.createElement("div");
                toggleSwitch.style.cssText = `
                    width:32px;height:16px;border-radius:8px;flex-shrink:0;
                    background:${isEnabled ? COLORS.success : COLORS.disabled};
                    border:1px solid ${isEnabled ? COLORS.success : COLORS.disabled};
                    position:relative;cursor:pointer;transition:all 0.2s;
                `;
                const paintSwitchL = (on) => {
                    toggleSwitch.style.background = on ? COLORS.success : COLORS.disabled;
                    toggleSwitch.style.borderColor = on ? COLORS.success : COLORS.disabled;
                    const knob = document.createElement("div");
                    knob.style.cssText = `
                        width:12px;height:12px;border-radius:50%;background:white;
                        position:absolute;top:1px;${on ? "left:17px;" : "left:1px;"};
                        transition:all 0.2s;pointer-events:none;
                    `;
                    toggleSwitch.innerHTML = "";
                    toggleSwitch.appendChild(knob);
                };
                paintSwitchL(isEnabled);
                toggleSwitch.title = isEnabled ? "点击禁用" : "点击启用";
                toggleSwitch.addEventListener("click", (e) => {
                    e.stopPropagation();
                    const selKey = findSelectionKey(lora);
                    if (selKey === null) {
                        selectedLoras.set(normalizeSelectionKey(lora), {
                            strength_model: parseFloat(mInput.value) || 1.0,
                            strength_clip: parseFloat(cInput.value) || 1.0,
                            enabled: true
                        });
                    } else {
                        const config = selectedLoras.get(selKey);
                        config.enabled = !config.enabled;
                    }
                    renderLoraList();
                });
                item.appendChild(toggleSwitch);

                if (weightControls) item.appendChild(weightControls);

                item.addEventListener("click", (e) => {
                    if (e.target.tagName === "INPUT") return;
                    const selKey = findSelectionKey(lora);
                    const wasSelected = selKey !== null;
                    if (wasSelected) {
                        selectedLoras.delete(selKey);
                    } else {
                        selectedLoras.set(normalizeSelectionKey(lora), {
                            strength_model: parseFloat(mInput.value) || 1.0,
                            strength_clip: parseFloat(cInput.value) || 1.0,
                            enabled: true
                        });
                    }
                    updateSelectedCount();
                    renderLoraList();
                });

                list.appendChild(item);
            });

            mainContent.appendChild(list);
        }
    }

    // ========== 更新选中计数 ==========
    function updateSelectedCount() {
        selectedCount.textContent = `已选择: ${selectedLoras.size} 个LoRA`;
    }

    // ========== 应用选中的LoRA ==========
    function applySelectedLoras() {
        const data = [];
        selectedLoras.forEach((config, name) => {
            data.push({
                ...config,
                name: name,
                strength_model: config.strength_model,
                strength_clip: config.strength_clip,
                enabled: config.enabled
            });
        });

        // 更新节点数据
        const loraDataWidget = node.widgets?.find((w) => w.name === "lora_data");
        if (loraDataWidget) {
            loraDataWidget.value = JSON.stringify(data);
        }

        // 更新显示区域
        if (node._updateVisualLoraDisplay) {
            node._updateVisualLoraDisplay();
        }
        
        // 触发节点重绘
        if (node._triggerVisualLoraResize) {
            node._triggerVisualLoraResize();
        }
    }

    // ========== 预设管理 ==========
    function openPresetsModal(node) {
        // 传递回调函数，在导入预设后关闭主模态框
        createPresetsModal(node, () => {
            closeModal();
        });
    }

    // ========== 初始化 ==========
    loadFavorites().then(async () => {
        renderFolderTree();
        // 打开弹窗时立即拉取最新文件列表与修改时间，确保首次渲染即为正确的时间排序
        // （此前复用页面加载时捕获的旧列表，必须手动点刷新排序才正确）
        try {
            const resp = await api.fetchApi("/object_info/LoraLoader");
            const info = await resp.json();
            if (info.LoraLoader?.input?.required?.lora_name) {
                const newList = info.LoraLoader.input.required.lora_name[0] || [];
                loraList.length = 0;
                loraList.push(...newList);
                folderStructure = buildFolderStructure(loraList);
            }
        } catch (e) {
            console.warn("[VisualLoRALoader] 打开时刷新列表失败，使用页面加载时的列表:", e);
        }
        try { await ensureLoraMtimes(true); } catch (e) { /* 拉取失败时排序退化为字母序 */ }
        filteredLoras = getLorasInFolder("/");
        renderLoraList();
        updateSelectedCount();
    });

    // 设置单例
    currentModal = modal;

    // 暴露重新加载选中状态的函数，供节点“清除”按钮同步（清空）弹窗内的选中
    node._visualModalReload = () => {
        if (!currentModal) return;
        loadExistingSelection();
        renderLoraList();
        updateSelectedCount();
    };

    modal.focus = () => {
        overlay.style.display = "flex";
    };
}

// ========== 注册扩展 ==========

app.registerExtension({
    name: "naiba.VisualLoraLoader",

    async beforeRegisterNodeDef(nodeType, nodeData, appInstance) {
        if (nodeData.name !== "VisualLoRALoader") return;

        // 获取Lora文件列表
        let loraList = [];
        try {
            const resp = await api.fetchApi("/object_info/LoraLoader");
            const info = await resp.json();
            if (info.LoraLoader?.input?.required?.lora_name) {
                loraList = info.LoraLoader.input.required.lora_name[0] || [];
            }
        } catch (e) {
            console.warn("[VisualLoraLoader] Cannot fetch Lora list:", e);
        }
        const normalizePreviewName = (value) => String(value || "").replace(/\\/g, "/").replace(/^\/+/, "");
        const normalizeLoraPath = (value) => normalizePreviewName(value).toLocaleLowerCase();
        const availableLoraPaths = new Set(loraList.map(normalizeLoraPath));

        const origOnNodeCreated = nodeType.prototype.onNodeCreated;

        nodeType.prototype.onNodeCreated = function () {
            origOnNodeCreated?.apply(this, arguments);
            const node = this;
            node._visualLoraUIInitialized = false;

            // 查找 lora_data 控件
            const loraDataWidget = node.widgets?.find((w) => w.name === "lora_data");
            
            // 如果找到了，确保隐藏它
            if (loraDataWidget) {
                loraDataWidget.hidden = true;
                if (loraDataWidget.inputEl) loraDataWidget.inputEl.style.display = "none";
                if (loraDataWidget.element) loraDataWidget.element.style.display = "none";
            }

            // 序列化
            node._serializeVisualLoraData = function () {
                // 这个函数在模态框中调用时会更新lora_data
            };

            // 反序列化
            node._deserializeVisualLoraData = function () {
                if (!loraDataWidget) return [];
                try { return JSON.parse(loraDataWidget.value || "[]"); }
                catch { return []; }
            };

            // 创建按钮行
            const buttonRow = document.createElement("div");
            buttonRow.style.cssText = "display:flex;gap:8px;width:100%;min-width:0;flex:0 0 auto;";

            // 按钮行统一低饱和深色调（明度对齐右侧「全部开启/清除」，高饱和亮色长时间观看易视觉疲劳）
            const ROW_PURPLE_BG = "#5544a6";
            const ROW_PURPLE_BG_HOVER = "#6352b8";
            const ROW_BLUE_BG = "#3a5f8f";
            const ROW_BLUE_BG_HOVER = "#446c9e";

            // 创建打开弹窗的按钮
            const openBtn = document.createElement("button");
            openBtn.textContent = "打开 LoRA 选择器";
            openBtn.style.cssText = `
                flex:1;padding:10px;margin:8px 0;
                background:${ROW_PURPLE_BG};color:white;
                border:none;border-radius:6px;cursor:pointer;
                font-size:13px;font-weight:500;
                transition:background 0.2s;
            `;
            openBtn.addEventListener("mouseenter", () => {
                openBtn.style.background = ROW_PURPLE_BG_HOVER;
            });
            openBtn.addEventListener("mouseleave", () => {
                openBtn.style.background = ROW_PURPLE_BG;
            });
            openBtn.addEventListener("click", () => {
                createVisualLoraModal(node, loraList);
            });

            // 创建一键清除按钮（低饱和暗红：高饱和亮红长时间观看易视觉疲劳）
            const CLEAR_BTN_BG = "#b0524d";
            const CLEAR_BTN_BG_HOVER = "#c26863";
            const clearBtn = document.createElement("button");
            clearBtn.textContent = "清除";
            clearBtn.style.cssText = `
                padding:10px 16px;margin:8px 0;
                background:${CLEAR_BTN_BG};color:white;
                border:none;border-radius:6px;cursor:pointer;
                font-size:13px;font-weight:500;
                transition:background 0.2s;
            `;
            clearBtn.addEventListener("mouseenter", () => {
                clearBtn.style.background = CLEAR_BTN_BG_HOVER;
            });
            clearBtn.addEventListener("mouseleave", () => {
                clearBtn.style.background = CLEAR_BTN_BG;
            });
            clearBtn.addEventListener("click", () => {
                // 清除所有选择
                if (node._commitVisualLoraData) node._commitVisualLoraData([]);
                else {
                    const loraDataWidget = node.widgets?.find((w) => w.name === "lora_data");
                    if (loraDataWidget) loraDataWidget.value = "[]";
                }
                // 数据已清空，来源预设记录一并失效（持久化记录同步移除）
                setLoadedPresetName(node, null);
                // 同步清空弹窗内的选中状态（若弹窗已打开）
                if (node._visualSelectedLoras) {
                    node._visualSelectedLoras.clear();
                }
                if (node._visualModalReload) {
                    node._visualModalReload();
                }
                // 更新显示区域
                if (node._updateVisualLoraDisplay) {
                    node._updateVisualLoraDisplay();
                }
                // 触发节点重绘
                if (node._triggerVisualLoraResize) {
                    node._triggerVisualLoraResize();
                }
            });

            buttonRow.appendChild(openBtn);

            // 悬停封面预览开关（垂直布局：标签在上，开关在下）
            const previewContainer = document.createElement("div");
            previewContainer.style.cssText = `
                display:flex;flex-direction:column;align-items:center;
                justify-content:center;gap:2px;
                padding:0 10px;margin:8px 0;
                background:transparent;
                border:1px solid ${COLORS.border};
                border-radius:6px;
                min-width:60px;
                align-self:stretch;
            `;

            const previewLabel = document.createElement("span");
            previewLabel.textContent = "预览";
            previewLabel.title = "悬停显示LoRA封面预览";
            previewLabel.style.cssText = `color:${COLORS.textDim};font-size:11px;`;
            previewContainer.appendChild(previewLabel);

            const previewToggle = createToggle(true, (val) => {
                node._previewEnabled = val;
                if (!val) hideVisualLoraFloatPreview(); // 关闭时立即收起可能残留的浮层
            });
            previewContainer.appendChild(previewToggle.el);

            buttonRow.appendChild(previewContainer);

            // 创建预设按钮（调取预设）
            const presetBtn = document.createElement("button");
            presetBtn.textContent = "预设";
            presetBtn.title = "调取预设";
            presetBtn.style.cssText = `
                padding:10px 16px;margin:8px 0;
                background:${ROW_PURPLE_BG};color:white;
                border:none;border-radius:6px;cursor:pointer;
                font-size:13px;font-weight:500;
                transition:background 0.2s;
            `;
            presetBtn.addEventListener("mouseenter", () => {
                presetBtn.style.background = ROW_PURPLE_BG_HOVER;
            });
            presetBtn.addEventListener("mouseleave", () => {
                presetBtn.style.background = ROW_PURPLE_BG;
            });
            presetBtn.addEventListener("click", () => {
                createPresetsModal(node);
            });

            buttonRow.appendChild(presetBtn);

            // 保存按钮（预填最近导入的预设名与封面，方便覆盖迭代）
            const savePresetBtn = document.createElement("button");
            savePresetBtn.textContent = "保存";
            savePresetBtn.title = "保存当前选择为预设";
            savePresetBtn.style.cssText = `
                padding:10px 16px;margin:8px 0;
                background:${ROW_BLUE_BG};color:white;
                border:none;border-radius:6px;cursor:pointer;
                font-size:13px;font-weight:500;
                transition:background 0.2s;
            `;
            savePresetBtn.addEventListener("mouseenter", () => {
                savePresetBtn.style.background = ROW_BLUE_BG_HOVER;
            });
            savePresetBtn.addEventListener("mouseleave", () => {
                savePresetBtn.style.background = ROW_BLUE_BG;
            });
            savePresetBtn.addEventListener("click", () => {
                openSavePresetDialog(node, { defaultName: getLoadedPresetName(node) });
            });

            buttonRow.appendChild(savePresetBtn);

            // 重置按钮：恢复为来源预设保存时的状态（先展示差异再确认）
            const RESET_BTN_BG = "#356a6f";
            const RESET_BTN_BG_HOVER = "#3f7d83";
            const resetBtn = document.createElement("button");
            resetBtn.textContent = "重置";
            resetBtn.title = "重置为来源预设的保存状态";
            resetBtn.style.cssText = `
                padding:10px 16px;margin:8px 0;
                background:${RESET_BTN_BG};color:white;
                border:none;border-radius:6px;cursor:pointer;
                font-size:13px;font-weight:500;
                transition:background 0.2s;
            `;
            resetBtn.addEventListener("mouseenter", () => {
                resetBtn.style.background = RESET_BTN_BG_HOVER;
            });
            resetBtn.addEventListener("mouseleave", () => {
                resetBtn.style.background = RESET_BTN_BG;
            });
            resetBtn.addEventListener("click", () => {
                openResetToPresetDialog(node, getLoadedPresetName(node));
            });

            buttonRow.appendChild(resetBtn);

            buttonRow.appendChild(clearBtn);

            // 已选择 LoRA 搜索
            const searchBar = document.createElement("div");
            searchBar.style.cssText = `
                display:flex;align-items:center;gap:6px;width:100%;
                flex:0 0 auto;min-width:0;box-sizing:border-box;
            `;

            const searchInput = document.createElement("input");
            searchInput.type = "text";
            searchInput.placeholder = "搜索已选择的 LoRA";
            searchInput.style.cssText = `
                flex:1;min-width:0;height:28px;padding:4px 8px;
                background:${COLORS.inputBg};border:1px solid ${COLORS.border};
                border-radius:4px;color:${COLORS.text};font-size:11px;
                box-sizing:border-box;
            `;

            const searchCount = document.createElement("span");
            searchCount.style.cssText = `color:${COLORS.textDim};font-size:10px;white-space:nowrap;`;

            const dragDisabledHint = document.createElement("span");
            dragDisabledHint.textContent = "搜索时不可排序";
            dragDisabledHint.style.cssText = `color:${COLORS.favorite};font-size:10px;white-space:nowrap;display:none;`;

            const clearSearchBtn = document.createElement("button");
            clearSearchBtn.type = "button";
            clearSearchBtn.textContent = "清空";
            clearSearchBtn.title = "清空搜索（Esc）";
            clearSearchBtn.style.cssText = `
                height:28px;padding:0 8px;background:transparent;
                border:1px solid ${COLORS.border};border-radius:4px;
                color:${COLORS.textDim};font-size:10px;cursor:pointer;
            `;

            searchBar.appendChild(searchInput);
            searchBar.appendChild(searchCount);
            searchBar.appendChild(dragDisabledHint);
            searchBar.appendChild(clearSearchBtn);

            // 创建显示区域，显示已选择的LoRA信息
            const displayArea = document.createElement("div");
            displayArea.style.cssText = `
                position:relative;width:100%;padding:8px;margin:0;
                background:${COLORS.inputBg};border:1px solid ${COLORS.border};
                border-radius:4px;font-size:12px;color:${COLORS.text};
                min-height:40px;overflow-y:auto;overflow-x:hidden;
                flex:1 1 auto;box-sizing:border-box;overscroll-behavior:contain;
            `;
            displayArea.innerHTML = "<div style='color:#888;'>未选择任何LoRA</div>";

            let loraData = [];
            let dragState = null;
            let autoScrollFrame = null;
            let autoScrollVelocity = 0;
            let layoutFrame = null;
            let initTimer = null;

            const readLoraData = () => {
                const widget = node.widgets?.find((w) => w.name === "lora_data");
                if (!widget) return [];
                try {
                    const data = JSON.parse(widget.value || "[]");
                    return Array.isArray(data) ? data : [];
                } catch {
                    return [];
                }
            };

            const normalizedSearch = () => searchInput.value.trim().toLocaleLowerCase().replace(/\\/g, "/");
            const isSearchActive = () => normalizedSearch().length > 0;

            const markWorkflowChanged = (widget) => {
                widget.callback?.(widget.value, app.canvas, node);
                node.graph?.change?.();
                node.setDirtyCanvas?.(true, true);
                node.graph?.setDirtyCanvas(true, true);
            };

            const commitLoraData = (data, rerender = true) => {
                const widget = node.widgets?.find((w) => w.name === "lora_data");
                if (!widget) return false;

                loraData = data;
                const value = JSON.stringify(data);
                const changed = widget.value !== value;
                if (changed) {
                    widget.value = value;
                    markWorkflowChanged(widget);
                }
                if (rerender) renderDisplayArea(false);
                return changed;
            };

            const stopAutoScroll = () => {
                autoScrollVelocity = 0;
                if (autoScrollFrame !== null) cancelAnimationFrame(autoScrollFrame);
                autoScrollFrame = null;
            };

            const cleanupDrag = () => {
                if (!dragState) return null;
                const state = dragState;
                dragState = null;
                stopAutoScroll();
                state.handle.removeEventListener("pointermove", onDragPointerMove);
                state.handle.removeEventListener("pointerup", onDragPointerUp);
                state.handle.removeEventListener("pointercancel", onDragPointerCancel);
                state.handle.removeEventListener("lostpointercapture", onLostPointerCapture);
                document.removeEventListener("keydown", onDragKeyDown, true);
                state.row.style.opacity = state.rowOpacity;
                state.insertionLine.remove();
                if (state.handle.hasPointerCapture?.(state.pointerId)) {
                    state.handle.releasePointerCapture(state.pointerId);
                }
                return state;
            };

            const cancelDrag = () => {
                cleanupDrag();
            };

            const positionInsertionLine = (viewportTop) => {
                if (!dragState) return;
                const areaRect = displayArea.getBoundingClientRect();
                const clampedTop = Math.max(areaRect.top + 1, Math.min(viewportTop, areaRect.bottom - 1));
                const horizontalInset = Math.min(8, areaRect.width / 4);
                dragState.insertionLine.style.left = `${areaRect.left + horizontalInset}px`;
                dragState.insertionLine.style.width = `${Math.max(0, areaRect.width - horizontalInset * 2)}px`;
                dragState.insertionLine.style.top = `${clampedTop - 1}px`;
            };

            const updateDropTarget = (clientY) => {
                if (!dragState) return;
                const rows = Array.from(displayArea.querySelectorAll("[data-lora-row-index]"));
                if (rows.length === 0) return;

                const rects = rows.map((row) => row.getBoundingClientRect());
                const gaps = [{ gapIndex: 0, viewportTop: rects[0].top }];
                for (let i = 1; i < rects.length; i++) {
                    gaps.push({
                        gapIndex: i,
                        viewportTop: (rects[i - 1].bottom + rects[i].top) / 2,
                    });
                }
                gaps.push({ gapIndex: rects.length, viewportTop: rects[rects.length - 1].bottom });

                const target = gaps.reduce((nearest, gap) =>
                    Math.abs(gap.viewportTop - clientY) < Math.abs(nearest.viewportTop - clientY)
                        ? gap
                        : nearest
                );
                dragState.insertIndex = target.gapIndex > dragState.sourceIndex
                    ? target.gapIndex - 1
                    : target.gapIndex;
                positionInsertionLine(target.viewportTop);
            };

            const runAutoScroll = () => {
                autoScrollFrame = null;
                if (!dragState || autoScrollVelocity === 0) return;
                const previousScrollTop = displayArea.scrollTop;
                displayArea.scrollTop += autoScrollVelocity;
                if (displayArea.scrollTop !== previousScrollTop) {
                    updateDropTarget(dragState.clientY);
                    autoScrollFrame = requestAnimationFrame(runAutoScroll);
                }
            };

            const updateAutoScroll = (clientY) => {
                const rect = displayArea.getBoundingClientRect();
                const edgeSize = Math.min(44, rect.height / 3);
                if (clientY < rect.top + edgeSize) {
                    autoScrollVelocity = -Math.min(16, Math.max(2, (rect.top + edgeSize - clientY) / 3));
                } else if (clientY > rect.bottom - edgeSize) {
                    autoScrollVelocity = Math.min(16, Math.max(2, (clientY - (rect.bottom - edgeSize)) / 3));
                } else {
                    stopAutoScroll();
                    return;
                }
                if (autoScrollFrame === null) autoScrollFrame = requestAnimationFrame(runAutoScroll);
            };

            function onDragPointerMove(event) {
                if (!dragState || event.pointerId !== dragState.pointerId) return;
                event.preventDefault();
                event.stopPropagation();
                dragState.clientY = event.clientY;
                updateDropTarget(event.clientY);
                updateAutoScroll(event.clientY);
            }

            function finishDrag(commit) {
                const state = cleanupDrag();
                if (!state || !commit || state.insertIndex === state.sourceIndex) return;
                const [moved] = loraData.splice(state.sourceIndex, 1);
                loraData.splice(state.insertIndex, 0, moved);
                commitLoraData(loraData, true);
            }

            function onDragPointerUp(event) {
                if (!dragState || event.pointerId !== dragState.pointerId) return;
                event.preventDefault();
                event.stopPropagation();
                updateDropTarget(event.clientY);
                finishDrag(true);
            }

            function onDragPointerCancel(event) {
                if (!dragState || event.pointerId !== dragState.pointerId) return;
                finishDrag(false);
            }

            function onLostPointerCapture(event) {
                if (!dragState || event.pointerId !== dragState.pointerId) return;
                finishDrag(false);
            }

            function onDragKeyDown(event) {
                if (event.key !== "Escape" || !dragState) return;
                event.preventDefault();
                event.stopPropagation();
                finishDrag(false);
            }

            const startDrag = (event, index, row) => {
                if (event.button !== 0 || event.isPrimary === false || isSearchActive() || loraData.length < 2) return;
                event.preventDefault();
                event.stopPropagation();
                cancelDrag();

                const handle = event.currentTarget;
                const insertionLine = document.createElement("div");
                insertionLine.style.cssText = `
                    position:fixed;height:2px;
                    background:${COLORS.accent};border-radius:1px;
                    pointer-events:none;z-index:100000;
                `;
                document.body.appendChild(insertionLine);
                dragState = {
                    pointerId: event.pointerId,
                    sourceIndex: index,
                    insertIndex: index,
                    clientY: event.clientY,
                    row,
                    rowOpacity: row.style.opacity,
                    handle,
                    insertionLine,
                };
                row.style.opacity = "0.55";
                handle.addEventListener("pointermove", onDragPointerMove);
                handle.addEventListener("pointerup", onDragPointerUp);
                handle.addEventListener("pointercancel", onDragPointerCancel);
                handle.addEventListener("lostpointercapture", onLostPointerCapture);
                document.addEventListener("keydown", onDragKeyDown, true);
                handle.setPointerCapture(event.pointerId);
                updateDropTarget(event.clientY);
            };

            // 更新显示区域的函数 - 可编辑的 M/C 权重与启用开关，写回 lora_data
            const renderDisplayArea = (reloadData = true) => {
                cancelDrag();
                // 行会被整体重建，行内曲线面板的锚点即将失效，先关闭避免挂空
                closeLoraCurvePopup();
                if (reloadData) loraData = readLoraData();
                refreshToggleAllLabel();

                const searchTerm = normalizedSearch();
                const entries = loraData.map((lora, index) => ({ lora, index }));
                const visibleEntries = searchTerm
                    ? entries.filter(({ lora }) => String(lora?.name || "").toLocaleLowerCase().replace(/\\/g, "/").includes(searchTerm))
                    : entries;

                displayArea.innerHTML = "";
                // 当前渲染中每一行的曲线缩略图更新器；点数同步时只重绘这些行，
                // 不走整体 renderDisplayArea，避免把正在操作的曲线面板关掉。
                const rowControls = new Map();
                searchCount.textContent = `${visibleEntries.length} / ${loraData.length}`;
                dragDisabledHint.style.display = searchTerm ? "inline" : "none";
                clearSearchBtn.disabled = searchInput.value.length === 0;
                clearSearchBtn.style.opacity = clearSearchBtn.disabled ? "0.45" : "1";
                clearSearchBtn.style.cursor = clearSearchBtn.disabled ? "default" : "pointer";

                if (loraData.length === 0) {
                    const empty = document.createElement("div");
                    empty.style.cssText = "color:#888;font-size:12px;";
                    empty.textContent = "未选择任何LoRA";
                    displayArea.appendChild(empty);
                    return;
                }

                if (visibleEntries.length === 0) {
                    const empty = document.createElement("div");
                    empty.style.cssText = "color:#888;font-size:12px;text-align:center;padding:12px 4px;";
                    empty.textContent = "没有匹配的 LoRA";
                    displayArea.appendChild(empty);
                    return;
                }

                visibleEntries.forEach(({ lora, index }) => {
                    const isEnabled = lora.enabled !== false;
                    const isMissing = !!lora.name && !availableLoraPaths.has(normalizeLoraPath(lora.name));
                    const row = document.createElement("div");
                    row.dataset.loraRowIndex = String(index);
                    // 节点面板行不加边框（用户偏好），仅用背景色区分状态
                    row.style.cssText = `
                        display:flex;align-items:center;gap:6px;
                        padding:4px 6px;margin:3px 0;border-radius:4px;
                        background:${isMissing ? "rgba(255,107,107,0.12)" : (isEnabled ? COLORS.listItemBg : "rgba(22,33,62,0.4)")};
                        border:1px solid transparent;
                        ${!isEnabled && !isMissing ? "opacity:0.55;" : ""}
                    `;

                    const dragHandle = document.createElement("div");
                    const dragEnabled = !searchTerm && loraData.length > 1;
                    dragHandle.textContent = "⋮⋮";
                    dragHandle.title = dragEnabled ? "拖拽排序" : (searchTerm ? "清空搜索后可排序" : "至少需要两个 LoRA");
                    dragHandle.style.cssText = `
                        flex:0 0 auto;width:12px;color:${COLORS.textDim};font-size:12px;
                        line-height:18px;text-align:center;user-select:none;touch-action:none;
                        cursor:${dragEnabled ? "grab" : "not-allowed"};opacity:${dragEnabled ? "1" : "0.35"};
                    `;
                    dragHandle.addEventListener("pointerdown", (event) => startDrag(event, index, row));
                    row.appendChild(dragHandle);

                    const name = document.createElement("div");
                    name.textContent = (lora.name || "").replace(/\\/g, "/");
                    name.title = isMissing ? `本地未匹配: ${lora.name}` : (lora.name || "");
                    name.style.cssText = `
                        flex:1;min-width:0;color:${isMissing ? COLORS.danger : (isEnabled ? COLORS.text : COLORS.disabled)};
                        font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
                    `;
                    row.appendChild(name);

                    // 添加悬停预览事件
                    const previewUrl = `/naiba/lora/preview?name=${encodeURIComponent(normalizePreviewName(lora.name))}`;
                    name.addEventListener("mouseenter", (ev) => {
                        if (!isMissing && lora.name && node._previewEnabled !== false) {
                            // 封面浮层显示期间隐藏浏览器原生 title 提示框，避免两者叠加
                            name.dataset.titleBackup = name.title;
                            name.removeAttribute("title");
                            scheduleVisualLoraFloatPreview(ev, previewUrl);
                        }
                    });
                    name.addEventListener("mousemove", (ev) => {
                        _visualLoraFloatLastPointer = { x: ev.clientX, y: ev.clientY };
                        placeVisualLoraFloatPreview(ev);
                    });
                    name.addEventListener("mouseleave", () => {
                        hideVisualLoraFloatPreview();
                        if (name.dataset.titleBackup !== undefined) {
                            name.title = name.dataset.titleBackup;
                            delete name.dataset.titleBackup;
                        }
                    });

                    const mkNum = (label, val, onInput) => {
                        const wrap = document.createElement("div");
                        wrap.style.cssText = "display:flex;align-items:center;gap:2px;";
                        const lbl = document.createElement("span");
                        lbl.textContent = label;
                        lbl.style.cssText = `color:${COLORS.textDim};font-size:10px;`;
                        const inp = document.createElement("input");
                        inp.type = "number";
                        inp.value = val;
                        inp.min = -10; inp.max = 10; inp.step = 0.1;
                        inp.style.cssText = `
                            width:42px;padding:2px 3px;background:${COLORS.inputBg};
                            border:1px solid ${COLORS.border};border-radius:3px;
                            color:${COLORS.text};font-size:10px;text-align:center;
                        `;
                        const apply = () => {
                            let v = parseFloat(inp.value);
                            if (isNaN(v)) v = 0;
                            v = Math.max(-10, Math.min(10, v));
                            inp.value = v;
                            onInput(v);
                        };
                        inp.addEventListener("change", apply);
                        inp.addEventListener("wheel", (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            const dir = e.deltaY < 0 ? 1 : -1;
                            let v = parseFloat(inp.value);
                            if (isNaN(v)) v = 0;
                            v = Math.max(-10, Math.min(10, v + dir * 0.1));
                            v = parseFloat(v.toFixed(4));
                            inp.value = v;
                            onInput(v);
                        }, { passive: false });
                        wrap.appendChild(lbl);
                        wrap.appendChild(inp);
                        return wrap;
                    };

                    const mWrap = mkNum("M", lora.strength_model ?? 1.0, (v) => {
                        lora.strength_model = v;
                        commitLoraData(loraData, false);
                    });
                    const cWrap = mkNum("C", lora.strength_clip ?? 1.0, (v) => {
                        lora.strength_clip = v;
                        commitLoraData(loraData, false);
                    });

                    const mInputEl = mWrap.querySelector("input");

                    // M 字符右侧、数值框左侧的模式入口：与输入框同宽同高（42x20）
                    // 点击入口 = 曲线模式并打开面板；点击数值框 = 常值模式；
                    // 非当前模式的一侧置灰，但仍可点击切回。
                    const curveBtn = createCurveEntryButton(
                        lora.strength_schedule,
                        lora.strength_model ?? 1.0,
                        { width: 42, height: 20 }
                    );
                    if (mInputEl) mWrap.insertBefore(curveBtn.el, mInputEl);

                    const readFirstOpenPoints = () => {
                        const raw = node.properties?.[FIRST_OPEN_POINTS_PROP];
                        const value = Number(raw);
                        return Number.isFinite(value)
                            ? Math.min(200, Math.max(2, Math.round(value)))
                            : 20;
                    };
                    const normalizeRowSchedule = () =>
                        normalizeSchedule(
                            lora.strength_schedule,
                            lora.strength_model ?? 1.0,
                            readFirstOpenPoints()
                        );

                    const applyModeUI = (schedule) => {
                        const curveActive = schedule?.enabled === true;
                        curveBtn.el.style.opacity = curveActive ? "1" : "0.45";
                        curveBtn.el.style.filter = curveActive ? "none" : "grayscale(1)";
                        if (!mInputEl) return;
                        // 灰态隐藏原生上下箭头，亮态恢复
                        mInputEl.classList.toggle("naiba-lora-m-curve", curveActive);
                        mInputEl.style.opacity = curveActive ? "0.45" : "1";
                        mInputEl.style.color = curveActive ? "#7d8798" : COLORS.text;
                        mInputEl.style.background = curveActive
                            ? "rgba(10, 15, 30, 0.55)"
                            : COLORS.inputBg;
                        mInputEl.style.borderColor = COLORS.border;
                        mInputEl.style.cursor = curveActive ? "pointer" : "text";
                    };

                    const switchToCurveMode = () => {
                        const schedule = normalizeRowSchedule();
                        if (!schedule.enabled) {
                            schedule.enabled = true;
                            lora.strength_schedule = schedule;
                            curveBtn.update(schedule);
                            applyModeUI(schedule);
                            commitLoraData(loraData, false);
                        }
                        return schedule;
                    };

                    const switchToConstantMode = () => {
                        const schedule = lora.strength_schedule;
                        if (schedule && schedule.enabled === true) {
                            const next = normalizeRowSchedule();
                            next.enabled = false;
                            lora.strength_schedule = next;
                            curveBtn.update(next);
                            applyModeUI(next);
                            commitLoraData(loraData, false);
                        } else {
                            applyModeUI(schedule);
                        }
                        // 常值模式下曲线面板没有意义，切换到常值即收起
                        closeLoraCurvePopup();
                    };

                    curveBtn.el.addEventListener("click", (event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        const schedule = switchToCurveMode();
                        openLoraCurvePopup({
                            anchor: curveBtn.el,
                            loraName: String(lora.name || "").replace(/\\/g, "/"),
                            schedule,
                            fallbackStrength: lora.strength_model ?? 1.0,
                            onChange: (nextSchedule) => {
                                lora.strength_schedule = nextSchedule;
                                curveBtn.update(nextSchedule);
                                applyModeUI(nextSchedule);
                                commitLoraData(loraData, false);
                            },
                            onSyncPoints: (points) => {
                                const target = Math.round(Number(points));
                                if (!Number.isFinite(target)) return 0;

                                // 记录「首次打开面板时的点数」：同步后新增的 LoRA 还没有
                                // strength_schedule，首次打开时用它作为 points 的默认值。
                                node.properties = node.properties || {};
                                const previousFirstOpenPoints =
                                    node.properties[FIRST_OPEN_POINTS_PROP];
                                node.properties[FIRST_OPEN_POINTS_PROP] = target;

                                let otherCount = 0;
                                let touched = 0;
                                // 只遍历本节点闭包里的 loraData，范围不会跨出当前节点
                                for (let i = 0; i < loraData.length; i += 1) {
                                    if (i === index) continue;
                                    const item = loraData[i];
                                    if (!item || typeof item !== "object") continue;
                                    otherCount += 1;

                                    const otherSchedule = item.strength_schedule;
                                    if (!otherSchedule || typeof otherSchedule !== "object") {
                                        // 未配置曲线的行不写入调度，首次打开面板时由
                                        // 节点级默认点数补入，避免给未使用曲线的行塞数据
                                        continue;
                                    }

                                    otherSchedule.points = target;
                                    const resized = resizeStrengthList(
                                        otherSchedule.strength_list,
                                        target
                                    );
                                    if (resized.error) {
                                        // 列表本身无效时保留原文本，只同步点数并留日志
                                        console.warn(
                                            `[VisualLoRALoader] 同步点数时未改动无效强度列表 `
                                            + `${item.name || i}: ${resized.error}`
                                        );
                                    } else {
                                        otherSchedule.strength_list = resized.text;
                                    }
                                    rowControls.get(i)?.updateChip(otherSchedule);
                                    touched += 1;
                                }

                                if (touched > 0) {
                                    commitLoraData(loraData, false);
                                }
                                if (previousFirstOpenPoints !== target) {
                                    // 只改了节点属性、没有改 lora_data 时也要让工作流记住它
                                    node.graph?.change?.();
                                    node.setDirtyCanvas?.(true, true);
                                }
                                return otherCount;
                            },
                        });
                    });

                    if (mInputEl) {
                        // 曲线模式下（输入框置灰）的第一次点击只负责切到常值模式：
                        // 拦掉 mousedown 默认行为，避免同一次点击顺带聚焦、选中或
                        // 触发原生 number 输入框的上下箭头步进，从而误改数值。
                        mInputEl.addEventListener("mousedown", (event) => {
                            if (lora.strength_schedule?.enabled !== true) return;
                            event.preventDefault();
                            event.stopImmediatePropagation();
                            switchToConstantMode();
                        }, true);
                        // 灰态下滚轮也不应改值；亮态交还给 mkNum 既有的 0.1 步进
                        mInputEl.addEventListener("wheel", (event) => {
                            if (lora.strength_schedule?.enabled !== true) return;
                            event.preventDefault();
                            event.stopImmediatePropagation();
                        }, { capture: true, passive: false });
                        // focus 覆盖键盘 Tab 路径；鼠标点击时上面的 mousedown 已拦截
                        mInputEl.addEventListener("focus", switchToConstantMode);
                        mInputEl.addEventListener("click", switchToConstantMode);
                    }

                    applyModeUI(lora.strength_schedule);

                    row.appendChild(mWrap);
                    row.appendChild(cWrap);

                    // 启用开关（无圆点的高亮 div）
                    const toggle = document.createElement("div");
                    const paintToggle = (on) => {
                        toggle.style.cssText = `
                            width:34px;height:18px;border-radius:9px;cursor:pointer;
                            flex-shrink:0;transition:all 0.2s;position:relative;
                            background:${on ? COLORS.success : COLORS.disabled};
                            border:1px solid ${on ? COLORS.success : COLORS.disabled};
                        `;
                        const knob = document.createElement("div");
                        knob.style.cssText = `
                            position:absolute;top:1px;${on ? "left:17px;" : "left:1px;"};
                            width:14px;height:14px;border-radius:50%;background:#fff;
                            transition:all 0.2s;pointer-events:none;
                        `;
                        toggle.innerHTML = "";
                        toggle.appendChild(knob);
                    };
                    paintToggle(isEnabled);
                    toggle.addEventListener("click", () => {
                        lora.enabled = !isEnabled;
                        commitLoraData(loraData, true);
                    });
                    row.appendChild(toggle);

                    // 移除按钮：直接从已选列表删除该 LoRA，无需打开选择器
                    const removeBtn = document.createElement("div");
                    removeBtn.textContent = "✕";
                    removeBtn.title = "从列表移除";
                    removeBtn.style.cssText = `
                        flex-shrink:0;width:18px;height:18px;border-radius:4px;
                        display:flex;align-items:center;justify-content:center;
                        color:${COLORS.textDim};font-size:11px;line-height:1;
                        cursor:pointer;transition:all 0.15s;user-select:none;
                    `;
                    removeBtn.addEventListener("mouseenter", () => {
                        removeBtn.style.color = "#fff";
                        removeBtn.style.background = COLORS.danger;
                    });
                    removeBtn.addEventListener("mouseleave", () => {
                        removeBtn.style.color = COLORS.textDim;
                        removeBtn.style.background = "transparent";
                    });
                    removeBtn.addEventListener("click", (e) => {
                        e.stopPropagation();
                        // index 是 loraData 中的原始下标，搜索过滤状态下删除依然准确
                        loraData.splice(index, 1);
                        commitLoraData(loraData, true);
                    });
                    row.appendChild(removeBtn);

                    rowControls.set(index, {
                        updateChip: (schedule) => curveBtn.update(schedule),
                    });
                    displayArea.appendChild(row);
                });
            };

            const clearSearch = () => {
                if (!searchInput.value) return;
                searchInput.value = "";
                renderDisplayArea(false);
                searchInput.focus();
            };

            searchInput.addEventListener("input", () => renderDisplayArea(false));
            searchInput.addEventListener("keydown", (event) => {
                if (event.key !== "Escape" || !searchInput.value) return;
                event.preventDefault();
                event.stopPropagation();
                clearSearch();
            });
            clearSearchBtn.addEventListener("click", clearSearch);
            displayArea.addEventListener("wheel", (event) => {
                event.stopPropagation();
                if (!dragState) return;
                event.preventDefault();
                displayArea.scrollTop += event.deltaY;
                updateDropTarget(dragState.clientY);
            }, { passive: false });

            // 全开/关切换：一键翻转所有已选 LoRA 的启用开关（位于清除按钮左侧）
            // 配色用低饱和深色调（暗绿/暗琥珀）：与旁边的清除按钮同为高饱和亮色时容易视觉疲劳
            const TOGGLE_ALL_IDLE_BG = "#2d6a4f";
            const TOGGLE_ALL_IDLE_HOVER = "#388061";
            const TOGGLE_ALL_ON_BG = "#a06a28";
            const TOGGLE_ALL_ON_HOVER = "#b57c35";
            const toggleAllState = () => loraData.length > 0 && loraData.every((lora) => lora?.enabled !== false);
            const toggleAllBg = (allOn) => (allOn ? TOGGLE_ALL_ON_BG : TOGGLE_ALL_IDLE_BG);
            const toggleAllHoverBg = (allOn) => (allOn ? TOGGLE_ALL_ON_HOVER : TOGGLE_ALL_IDLE_HOVER);
            const toggleAllBtn = document.createElement("button");
            toggleAllBtn.style.cssText = `
                padding:10px 16px;margin:8px 0;
                background:${TOGGLE_ALL_IDLE_BG};color:white;
                border:none;border-radius:6px;cursor:pointer;
                font-size:13px;font-weight:500;flex:0 0 auto;
                transition:background 0.2s;
            `;
            const refreshToggleAllLabel = () => {
                const allOn = toggleAllState();
                toggleAllBtn.textContent = allOn ? "全关" : "全开";
                toggleAllBtn.title = allOn ? "一键关闭所有已选 LoRA" : "一键开启所有已选 LoRA";
                toggleAllBtn.style.background = toggleAllBg(allOn);
            };
            toggleAllBtn.addEventListener("mouseenter", () => {
                toggleAllBtn.style.background = toggleAllHoverBg(toggleAllState());
            });
            toggleAllBtn.addEventListener("mouseleave", () => {
                toggleAllBtn.style.background = toggleAllBg(toggleAllState());
            });
            toggleAllBtn.addEventListener("click", () => {
                if (loraData.length === 0) return;
                const allOn = loraData.every((lora) => lora?.enabled !== false);
                const next = !allOn;
                loraData.forEach((lora) => { lora.enabled = next; });
                commitLoraData(loraData, true);
            });
            // 插入到清除按钮左侧
            buttonRow.insertBefore(toggleAllBtn, clearBtn);

            // 将renderDisplayArea附加到节点对象上，以便在模态框中调用
            node._updateVisualLoraDisplay = () => renderDisplayArea(true);
            node._commitVisualLoraData = (data) => commitLoraData(data, true);

            // 创建容器
            const container = document.createElement("div");
            container.style.cssText = "display:flex;flex-direction:column;gap:4px;width:100%;height:100%;min-height:0;box-sizing:border-box;overflow:hidden;";
            container.appendChild(buttonRow);
            container.appendChild(searchBar);
            container.appendChild(displayArea);

            // 注册DOM控件
            const minWidgetHeight = 132;
            const domWidget = node.addDOMWidget("visual_lora_container", "VISUAL_LORA_CONTAINER", container, {
                getValue() { return ""; },
                setValue() {},
                getMinHeight() { return minWidgetHeight; },
                getMaxHeight() { return Math.max(minWidgetHeight, node.size?.[1] || minWidgetHeight); },
            });

            const widgetElement = domWidget.element || container;
            const syncWidgetLayout = () => {
                layoutFrame = null;
                for (const element of [widgetElement, container]) {
                    element.style.width = "100%";
                    element.style.height = "100%";
                    element.style.minHeight = "0";
                    element.style.maxHeight = "100%";
                    element.style.overflow = "hidden";
                    element.style.boxSizing = "border-box";
                }
            };

            const scheduleLayoutSync = () => {
                if (layoutFrame !== null) cancelAnimationFrame(layoutFrame);
                layoutFrame = requestAnimationFrame(syncWidgetLayout);
                node.setDirtyCanvas?.(true, true);
                node.graph?.setDirtyCanvas(true, true);
            };

            const origOnResize = node.onResize;
            node.onResize = function () {
                const result = origOnResize?.apply(this, arguments);
                scheduleLayoutSync();
                return result;
            };

            const origOnRemoved = node.onRemoved;
            node.onRemoved = function () {
                cancelDrag();
                closeLoraCurvePopup();
                if (layoutFrame !== null) cancelAnimationFrame(layoutFrame);
                layoutFrame = null;
                if (initTimer !== null) clearTimeout(initTimer);
                initTimer = null;
                hideVisualLoraFloatPreview();
                return origOnRemoved?.apply(this, arguments);
            };

            node._triggerVisualLoraResize = scheduleLayoutSync;

            node.minWidth = 250;
            node.minHeight = Math.max(node.minHeight || 0, 180);

            // ========== 初始化恢复数据 ==========
            initTimer = setTimeout(() => {
                initTimer = null;
                if (node._visualLoraUIInitialized) return;
                node._visualLoraUIInitialized = true;

                node._deserializeVisualLoraData();
                renderDisplayArea(true);
                scheduleLayoutSync();
            }, 150);
        };
    },
});

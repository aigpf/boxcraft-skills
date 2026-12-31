/* =====================================================================
 *  盒型工坊 · 参数化包装设计器（前端界面 + 渲染 + 导出）
 *  结构：基础工具 → 折叠动画数学（本地每帧计算）→ 服务端刀版客户端 → 2D SVG 渲染 → 导入导出 → UI
 *  刀版几何由服务端计算引擎 box-calc-engine 提供（https://box.qianqianquege.com）：
 *    POST /api/v2/boxes  盒型目录与材质列表（经 inject-common 投影为界面元数据）
 *    POST /api/dieline      按唯一 id 计算刀版 JSON（dieline/v1 输出投影，含 3D 折叠树）
 *    POST /api/v2/dieline   取 fold.anim / fold.stages 真实折角与阶段时序，轻量投影到 v1 铰链
 *  如需改接口地址，可在加载本文件前设置 window.__BOX_CALC_API__ = 'https://xxx'
 *  3D 预览由页面底部的内联 module 动态加载 Three.js 后调用 window.boot3D
 * ===================================================================== */
(function(){
'use strict';

/* ------------------------------ 基础工具 ------------------------------ */
const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hyp = (x, y) => Math.sqrt(x*x + y*y);

/* ------------------------------ 折叠进度数学（3D 每帧本地计算，不访问服务端） ------------------------------ */
function foldEase(u){ u = clamp(u, 0, 1); return u * u * (3 - 2 * u); }
function foldProgressFor(model, parentId, childId, p){
  const st = model && model.foldPlan && model.foldPlan.byChild[childId];
  if(!st) return foldEase(p);
  return foldEase((clamp(p, 0, 1) - st.from) / Math.max(1e-6, st.to - st.from));
}
function foldStageAt(model, p){
  const plan = model && model.foldPlan;
  if(!plan || !plan.stages.length) return null;
  p = clamp(p, 0, 1);
  const total = plan.stages.length;
  if(p <= 0.0001) return { index: -1, total, name: '展开', key: 'flat' };
  if(p >= 0.9999) return { index: total, total, name: '完成', key: 'done' };
  // 各步时间窗可以重叠；显示当前刚开始的那一步，更贴近包装设计逐步接力的观感。
  const active = plan.stages.filter(st => p >= st.from - 1e-6 && p <= st.to + 1e-6);
  const st = active.length ? active.reduce((a, b) => (b.from > a.from ? b : a))
                           : plan.stages.find(s => p < s.to) || plan.stages[plan.stages.length - 1];
  return { index: st.index, total, name: st.name, key: st.key };
}

/* ------------------------------ 3D 折叠矩阵（纯数学，由 boot3D 传入 THREE） ------------------------------ */
function computeMatrices(model, p, THREE){
  const M4 = THREE.Matrix4, V3 = THREE.Vector3;
  const out = {};
  const rootMat = {};

  if(model.roots.includes('lidTop') && model.roots.includes('baseBottom')){
    // 天地盖 / 对盖盒：前几步各自折好底盒和盒盖，最后一步把盒盖翻转 180° 扣到底盒上
    const base = model.byId.baseBottom, lid = model.byId.lidTop;
    const flip = model.foldPlan && model.foldPlan.stages.find(s => s.key === 'flip');
    const u = flip ? foldEase((clamp(p, 0, 1) - flip.from) / Math.max(1e-6, flip.to - flip.from)) : foldEase(p);
    const endZ = Math.max(model.meta.Hb + model.vals.t, model.meta.Hg) + 0.2;
    const lift = Math.sin(Math.PI * u) * Math.max(70, model.meta.Hb * 1.8);
    const z = endZ * u + lift;
    const m = new M4().makeTranslation((base.c3[0] - lid.c3[0]) * u, (base.c3[1] - lid.c3[1]) * u, z);
    m.multiply(new M4().makeTranslation(lid.c3[0], lid.c3[1], 0))
     .multiply(new M4().makeRotationX(Math.PI * u))
     .multiply(new M4().makeTranslation(-lid.c3[0], -lid.c3[1], 0));
    rootMat.lidTop = m;
    rootMat.baseBottom = new M4();
  } else if(model.roots.includes('sBottom')){         // 抽屉盒：套筒套住内盒，内盒水平抽拉
    const tb = model.byId.tBottom, sb = model.byId.sBottom;
    const u = foldEase(p);
    rootMat.sBottom = new M4().makeTranslation(tb.c3[0] - sb.c3[0], tb.c3[1] - sb.c3[1], -(model.meta.d + 0.2));
    rootMat.tBottom = new M4().makeTranslation((1 - u) * model.vals.L * 0.68, 0, 0);
  }

  for(const r of model.roots){
    out[r] = rootMat[r] || new M4();
    const q = [r];
    while(q.length){
      const pid = q.shift();
      for(const cid of (model.children[pid] || [])){
        const ch = model.byId[cid], h = ch.hinge;
        const ang = h.sign * h.deg * DEG * foldProgressFor(model, pid, cid, p);
        const A = new V3(h.A[0], h.A[1], 0);
        const axis = new V3(h.dir[0], h.dir[1], 0).normalize();
        const Hm = new M4().makeTranslation(A.x, A.y, A.z)
          .multiply(new M4().makeRotationAxis(axis, ang))
          .multiply(new M4().makeTranslation(-A.x, -A.y, -A.z));
        out[cid] = new M4().multiplyMatrices(out[pid], Hm);
        q.push(cid);
      }
    }
  }

  // 三角桌牌：整套面板绕顶脊整体旋转，两片对称张成 A 字站立在地面 z=0 上
  if(model.roots.includes('tFront')){
    const W = model.vals.W, th = clamp(model.vals.H, 1, 2 * W * 0.95);
    const beta = Math.asin(clamp(th / (2 * W), 0.001, 0.95));
    const rot = -Math.PI / 2 - beta;
    const A = new V3(0, -W, 0);                       // 顶脊（2D y=W → 3D y=-W）
    const G = new M4().makeTranslation(0, 0, W * Math.cos(beta))
      .multiply(new M4().makeTranslation(A.x, A.y, A.z))
      .multiply(new M4().makeRotationX(rot))
      .multiply(new M4().makeTranslation(-A.x, -A.y, -A.z));
    for(const k in out){ if(out[k]) out[k] = new M4().multiplyMatrices(G, out[k]); }
  }

  // 围框（围条）：默认折成一个横放的矩形管，再整体绕 X 轴竖起来，成为立放的闭合方框
  if(model.roots.includes('r0')){
    const G = new M4().makeTranslation(0, 0, model.vals.H).multiply(new M4().makeRotationX(-Math.PI / 2));
    for(const k in out){ if(out[k]) out[k] = new M4().multiplyMatrices(G, out[k]); }
  }
  return out;
}

/* ------------------------------ 服务端刀版接口客户端 ------------------------------ */
// 统一走线上域名：本地双击（file://）与线上打开都连同一个服务，不再依赖本机 7007。
// 运行时由 bridge.js 包装 fetch 并对计算接口签名，裸调会被服务端 401 拒绝。
const API_BASE = (typeof window.__BOX_CALC_API__ === 'string' && window.__BOX_CALC_API__)
  ? window.__BOX_CALC_API__.replace(/\/+$/, '')
  : 'https://box.qianqianquege.com';

async function apiRequest(path, opts){
  let res;
  try {
    res = await fetch(API_BASE + path, opts);
  } catch(err){
    if(err && err.name === 'AbortError') throw err;
    throw new Error('连接不上计算服务（' + (API_BASE || location.origin) + path + '）');
  }
  let json = null;
  try { json = await res.json(); } catch(_){ /* 非 JSON 响应 */ }
  if(!res.ok || !json || json.ok === false){
    const rawErr = json && json.error;
    const info = (rawErr && typeof rawErr === 'object')
      ? rawErr
      : { code: 'HTTP_' + res.status, message: (typeof rawErr === 'string' && rawErr) || res.statusText || ('请求失败（' + res.status + '）') };
    const e = new Error(info.message || '请求失败');
    e.code = info.code; e.status = res.status; e.details = info.details || null;
    throw e;
  }
  return json.data;
}
function escapeHtml(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}

/* ------------------------------ 全局状态 ------------------------------ */
const PAPERS = [
  { id: 'white', name: '白卡纸', fill: '#ffffff', cut: '#4b453d', crease: '#c17a34', chip: 'linear-gradient(135deg,#ffffff,#ece9e2)', roughness: 0.80 },
  { id: 'wlz', name: '瓦楞纸', fill: '#c9a87f', cut: '#5a3f24', crease: '#fff7e8', chipKey: 'wlz100', texKey: 'wlz500', edgeKey: 'wlz1', roughness: 0.94 },
  { id: 'qsnpz', name: '浅色牛皮纸', fill: '#e6c48b', cut: '#6a4a28', crease: '#fff7e8', chipKey: 'qsnpz100', texKey: 'qsnpz500', roughness: 0.94 },
  { id: 'ssnpz', name: '深色牛皮纸', fill: '#c99a63', cut: '#5a3b1f', crease: '#fff7e8', chipKey: 'ssnpz100', texKey: 'ssnpz500', roughness: 0.94 }
];

let MATERIALS = [];            // 由 /api/boxes 下发
let BOX_META = [];             // 由服务端盒型目录投影出的可用元数据
const BOX_BY_ID = Object.create(null);

const SURF = window.BoxSurfaces || null;
const CUSTOM_COLORS_KEY = 'bxh_custom_surface_colors';
/* 全局界面配置缓存（localStorage）：跨设计记住用户的界面选择，提升体验 */
const CONFIG_KEY = 'bxh_workbench_config';
const DEFAULT_CONFIG = { rpTab: 'canvas', assetTab: 'vector', surfaceTab: 'color', layerPanel: false,
  showAnno: true, showGuide: true, showRuler: true };
function loadConfig(){
  try {
    const v = JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}');
    const cfg = Object.assign({}, DEFAULT_CONFIG, (v && typeof v === 'object' && !Array.isArray(v)) ? v : {});
    if(cfg.rpTab === 'font'){ cfg.rpTab = 'asset'; cfg.assetTab = 'font'; }
    if(cfg.rpTab !== 'canvas' && cfg.rpTab !== 'asset') cfg.rpTab = DEFAULT_CONFIG.rpTab;
    if(cfg.assetTab !== 'vector' && cfg.assetTab !== 'font' && cfg.assetTab !== 'bitmap' && cfg.assetTab !== 'ai') cfg.assetTab = DEFAULT_CONFIG.assetTab;
    if(cfg.surfaceTab !== 'color' && cfg.surfaceTab !== 'texture' && cfg.surfaceTab !== 'aitexture') cfg.surfaceTab = DEFAULT_CONFIG.surfaceTab;
    ['showAnno','showGuide','showRuler'].forEach(k => { cfg[k] = cfg[k] !== false; });
    delete cfg.assetKey;
    return cfg;
  } catch(_){ return Object.assign({}, DEFAULT_CONFIG); }
}
const config = loadConfig();
function saveConfig(patch){
  try {
    const raw = JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}');
    Object.assign(config, (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {}, patch || {});
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  } catch(_){ Object.assign(config, patch || {}); }
}
// 首次启用本地缓存时，沿用当前草稿里已调好的三个开关，避免升级后状态跳回默认
function adoptDraftViewPrefs(d){
  let raw = {};
  try { raw = JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}') || {}; } catch(_){}
  const patch = {};
  ['showAnno','showGuide','showRuler'].forEach(k => {
    if(d && typeof d[k] === 'boolean' && typeof raw[k] !== 'boolean') patch[k] = d[k];
  });
  if(Object.keys(patch).length) saveConfig(patch);
}
// 三个视图开关以浏览器本地缓存为准，跨设计/刷新保持一致
function syncViewToggles(){
  app.showAnno = config.showAnno;
  app.showGuide = config.showGuide;
  app.showRuler = config.showRuler;
  document.body.classList.toggle('no-guide', !app.showGuide);
  document.body.classList.toggle('no-ruler', !app.showRuler);
  if(els.chkAnno) els.chkAnno.checked = app.showAnno;
  if(els.chkGuide) els.chkGuide.checked = app.showGuide;
  if(els.chkRuler) els.chkRuler.checked = app.showRuler;
}
function loadCustomColors(){
  try {
    const v = JSON.parse(localStorage.getItem(CUSTOM_COLORS_KEY) || '[]');
    return Array.isArray(v) ? v.filter(x => /^#[0-9a-fA-F]{6}$/.test(x)).slice(-8) : [];
  } catch(_){ return []; }
}
let customColors = loadCustomColors();

const app = {
  defId: '', params: {}, paperId: 'white', model: null, dxf: null,
  surfaces: SURF ? SURF.normalizePair(window.__BXH_SURFACES__ || window.__BXH_SURFACE__) : { front: { mode: 'none' }, back: { mode: 'none' } },  // 外侧/内侧各自独立的颜色与纹理
  finish: ['none', 'gloss', 'matte', 'varnish'].indexOf(window.__BXH_FINISH__) >= 0 ? window.__BXH_FINISH__ : 'none',  // 表面处理：无效果 / 光膜 / 哑膜 / 光油（3D 材质表现）
  bleed: Math.max(0, Math.min(10, Number(window.__BXH_BLEED__) >= 0 ? Number(window.__BXH_BLEED__) : 3)), // 出血线 mm（0~10，默认 3，近似）
  assetLib: [],                 // 全局共享素材库：所有盒型共用同一批上传的位图 / SVG 矢量
  texLib: [],                   // 全局共享纹理库：与素材位图分开存储
  aiTexLib: [],                 // 在线 AI 生成的纹理库（「AI纹理」页签）
  aiAssetLib: [],               // 在线 AI 生成的图片 / 矢量库（「AI生图」页签）
  fluteRows: 1,                 // 瓦楞层数（切口边缘截面行数）：三层=1、五层=2、七层=3
  view: { cx: 0, cy: 0, w: 500 }, fitW: 500, fitted: true,
  showAnno: config.showAnno, Wpx: 900, Hpx: 640, foldP: 1,
  guides: { h: [], v: [] }, showGuide: config.showGuide, showRuler: config.showRuler,
  art: { side: 'front', sel: null, hoverPid: null, selFloat: null, selGroup: null, marqueeSel: [], elLock: true, elLockPos: false, byDef: {} },   // 2D 图案/颜色：按盒型、正反面、面板分开保存
  hooks3D: { rebuild: null, setFold: null, setPaper: null, refreshArt: null, setFinish: null },
  cache: {},                    // 刀版结果缓存：盒子 id + 参数 → 服务端返回 data
  busy: false, dirty: false,
  _baseSig: '', _draftChecked: false   // 草稿：设计稿指纹 & 本次会话是否已尝试恢复
};
// 当前编辑侧的表面（颜色 / 纹理 / 上传图片）；兼容旧的单对象 surface
const curSurface = (side) => {
  const s = side || app.art.side;
  return SURF ? SURF.surfaceOf(app.surfaces, s) : (app.surfaces[s] || { mode: 'none' });
};
// 单个面可独立设置颜色 / 纹理（右下角区域选择双击选面后生效）
const facePatternId = pid => 'bxhFacePattern_' + String(pid).replace(/[^a-zA-Z0-9_-]/g, '_');
const selFacePanel = (side) => {
  const s = side || app.art.side;
  if(s !== app.art.side || !app.art.sel || !app.model || !app.model.byId) return null;
  return app.model.byId[app.art.sel] || null;
};
const faceSurfaceOf = d => (SURF && SURF.faceSurface) ? SURF.faceSurface(d) : { mode: 'none' };
// 右侧「颜色 / 背景」当前作用对象：已选面则用该面独立表面，否则用整侧表面
function activeSurface(side){
  const p = selFacePanel(side);
  if(p){
    const d = getDeco(p.id, side);
    const fs = faceSurfaceOf(d);
    if(fs.mode !== 'none') return fs;
    if(d && d.color && !d.floatId) return { mode: 'color', color: d.color };
  }
  return curSurface(side);
}
function selectFace(pid){
  if(app.dxf || !app.model || !app.model.byId) return;
  if(pid && !app.model.byId[pid]) return;
  if(app.art.selFloat) selectFloat(null);
  app.art.sel = pid || null;
  app.art.hoverPid = null;
  _miniKey = '';
  if(pid && window.__BXH_TABS__){
    const tab = document.querySelector('.rp-tab[data-tab="canvas"]');
    if(tab) tab.click();
  }
  render2D(); updateArtUI(); renderSwatches();
  scheduleSave();
}
// 单面模式：在「颜色 / 背景」上方显示「返回全部面」按钮（无提示文字），右栏仅隐藏尺寸/材质与表面处理
function syncFaceModeUI(){
  const p = selFacePanel();
  if(els.rightPane) els.rightPane.classList.toggle('face-mode', !!p);
  if(els.faceModeBar) els.faceModeBar.hidden = !p;
}
const basePaper = () => PAPERS.find(p => p.id === app.paperId) || PAPERS[0];
// 结构纸纹理（瓦楞 / 牛皮等）：用户未单独设置表面颜色或纹理时，2D / PDF / 3D 统一铺纸张本身的纹理
const PAPER_TILE_MM = 150;
function paperPatternSvg(paper, surface){
  const s = surface || curSurface();
  if(s && s.mode && s.mode !== 'none') return '';
  const texKey = paper && paper.texKey;
  const uri = texKey && window.__TEXDATA ? window.__TEXDATA[texKey] : null;
  if(!uri) return '';
  return '<pattern id="bxhPaperPattern" patternUnits="userSpaceOnUse" width="' + PAPER_TILE_MM + '" height="' + PAPER_TILE_MM +
    '"><image href="' + uri + '" x="0" y="0" width="' + PAPER_TILE_MM + '" height="' + PAPER_TILE_MM + '" preserveAspectRatio="none"/></pattern>';
}
function paperPanelFill(paper, surface){
  const s = surface || curSurface();
  if(s && (s.mode === 'texture' || s.mode === 'image')) return 'url(#bxhSurfacePattern)';
  const texKey = paper && paper.texKey;
  if(texKey && window.__TEXDATA && window.__TEXDATA[texKey]) return 'url(#bxhPaperPattern)';
  return (paper && paper.fill) || '#ffffff';
}
// 单个面的最终显示填充：单面纹理 > 单面色 > 整侧表面 > 纸张本色
// 单面聚焦（app.art.sel）时绝不叠加橙色高光，保证颜色/纹理所见即所得
function panelFillOf(pid, highlight){
  if(highlight && !app.art.sel) return '#f6c39a';
  const d = (curArt()[app.art.side] || {})[pid];
  const fs = faceSurfaceOf(d);
  if(fs.mode === 'texture' || fs.mode === 'image') return 'url(#' + facePatternId(pid) + ')';
  if(d && d.color && !d.floatId) return d.color;
  return paperPanelFill(curPaper(), curSurface());
}

/* ------------------------------ 全局共享素材库（所有盒型共用） ------------------------------ */
// 单用户本地使用：素材位图 / SVG 矢量落盘到 _library/assets，上传的纸面纹理单独落盘到 _library/textures，
// 两者分开存储、所有盒型各自共享；设计稿本身仍把用到的素材以 data URI 内嵌进 surface / artByDef，保证预览自包含。
const GLOBAL_ASSETS_KEY = 'bxh_global_assets';
const _assetSrcCache = Object.create(null);
function libBitmaps(){ return (app.assetLib || []).filter(x => x && x.kind !== 'vector'); }
function libVectors(){ return (app.assetLib || []).filter(x => x && x.kind === 'vector'); }
const libUrl = u => (u && window.BoxWebImage && window.BoxWebImage.origUrl) ? window.BoxWebImage.origUrl(u) : u;
// 库图 → 可用 src：优先 fetch 转 data URI（可入草稿/导出）；若受限来源下 CORS 不可用，
// 退回绝对 URL —— SVG <image> 与 new Image() 均可直接显示，AI 生图/纹理点选不再失效。
function libImageSrc(item, cache){
  if(!item) return Promise.resolve('');
  if(item._dataSrc || item.dataSrc) return Promise.resolve(item._dataSrc || item.dataSrc);
  const url = item.url;
  if(!url) return Promise.resolve('');
  if(cache[url]) return Promise.resolve(cache[url]);
  return fetch(url).then(r => {
    if(!r.ok) throw new Error('HTTP ' + r.status);
    return r.blob();
  }).then(blob => new Promise((resolve, reject) => {
    const rd = new FileReader();
    rd.onload = () => {
      const s = String(rd.result || '');
      const done = web => { cache[url] = web; item._dataSrc = web; resolve(web); };
      if(window.BoxWebImage && window.BoxWebImage.ensure) window.BoxWebImage.ensure(s).then(done, () => done(s));
      else done(s);
    };
    rd.onerror = reject;
    rd.readAsDataURL(blob);
  })).catch(() => { cache[url] = url; return url; });
}
function normalizeAssetItems(list){
  if(!Array.isArray(list)) return [];
  return list.filter(x => x && (x.dataSrc || x.url || x.svg))
    .map(x => Object.assign({}, x, {
      id: String(x.id || x.name || x.dataSrc || x.url || '').slice(0, 160),
      url: libUrl(x.url),
      kind: x.kind === 'vector' || (!x.dataSrc && /\.svg(?:\?|$)/i.test(x.file || x.url || '')) ? 'vector' : 'bitmap'
    }));
}
function saveAssetCache(items){
  try { localStorage.setItem(GLOBAL_ASSETS_KEY, JSON.stringify(items.slice(0, 12))); } catch(_){}
}
function loadAssetCache(){
  try { return normalizeAssetItems(JSON.parse(localStorage.getItem(GLOBAL_ASSETS_KEY) || '[]')); }
  catch(_){ return []; }
}
function assetSrc(item){ return libImageSrc(item, _assetSrcCache); }
function hydrateAssets(){
  for(const item of libBitmaps()) assetSrc(item).catch(() => {});
}
function refreshAssetUI(){
  if(typeof renderVectorAssets === 'function') renderVectorAssets();
  if(typeof renderBitmapAssets === 'function') renderBitmapAssets();
  if(typeof renderAIAssets === 'function') renderAIAssets();
  if(typeof renderAITextures === 'function') renderAITextures();
  if(typeof renderSwatches === 'function') renderSwatches();
}
async function loadAssetLibrary(){
  try {
    const r = await draftFetch('/api/assets');
    app.assetLib = normalizeAssetItems(r && r.assets);
    saveAssetCache(app.assetLib);
    hydrateAssets();
  } catch(_){
    app.assetLib = loadAssetCache();
  }
  refreshAssetUI();
  return app.assetLib;
}
async function uploadGlobalAsset(o){
  const item = {
    id: 'local_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
    kind: o.kind === 'vector' ? 'vector' : 'bitmap',
    name: String(o.name || '素材').slice(0, 80),
    dataSrc: o.dataSrc || '', svg: o.svg || ''
  };
  try {
    const payload = {
      name: item.name,
      kind: item.kind,
      dataSrc: item.svg ? svgToDataUri(item.svg) : item.dataSrc
    };
    const r = await draftFetch('/api/asset', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    Object.assign(item, r.asset || {}, { duplicate: !!r.duplicate });
    await loadAssetLibrary();
  } catch(_){
    // 服务不可用时退回浏览器本地全局缓存（同样跨盒型共享）
    const list = app.assetLib.filter(x => x.dataSrc !== item.dataSrc && x.svg !== item.svg);
    list.push(item);
    app.assetLib = list;
    saveAssetCache(list);
    refreshAssetUI();
  }
  return item;
}
async function deleteGlobalAsset(id){
  try { await draftFetch('/api/asset?id=' + encodeURIComponent(id), { method: 'DELETE' }); } catch(_){}
  app.assetLib = app.assetLib.filter(x => x.id !== id);
  saveAssetCache(app.assetLib);
  refreshAssetUI();
}
/* ------------------------------ 全局共享纹理库（与素材位图分开） ------------------------------ */
const GLOBAL_TEXTURES_KEY = 'bxh_global_textures';
const _texSrcCache = Object.create(null);
function libTextures(){ return (app.texLib || []).filter(Boolean); }
function normalizeTextureItems(list){
  if(!Array.isArray(list)) return [];
  return list.filter(x => x && (x.dataSrc || x.url))
    .map(x => Object.assign({}, x, {
      id: String(x.id || x.name || x.url || '').slice(0, 160),
      url: libUrl(x.url)
    }));
}
function saveTextureCache(items){
  try { localStorage.setItem(GLOBAL_TEXTURES_KEY, JSON.stringify(items.slice(0, 12))); } catch(_){}
}
function loadTextureCache(){
  try { return normalizeTextureItems(JSON.parse(localStorage.getItem(GLOBAL_TEXTURES_KEY) || '[]')); }
  catch(_){ return []; }
}
function textureSrc(item){ return libImageSrc(item, _texSrcCache); }
function hydrateTextures(){
  for(const item of libTextures()) textureSrc(item).catch(() => {});
}
async function loadTextureLibrary(){
  try {
    const r = await draftFetch('/api/textures');
    app.texLib = normalizeTextureItems(r && r.textures);
    saveTextureCache(app.texLib);
    hydrateTextures();
  } catch(_){
    app.texLib = loadTextureCache();
  }
  if(typeof renderSwatches === 'function') renderSwatches();
  return app.texLib;
}
async function uploadGlobalTexture(o){
  const item = {
    id: 'tex_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
    name: String(o.name || '纹理').slice(0, 80),
    dataSrc: o.dataSrc || ''
  };
  try {
    const r = await draftFetch('/api/texture', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: item.name, dataSrc: item.dataSrc })
    });
    Object.assign(item, r.texture || {}, { duplicate: !!r.duplicate });
    await loadTextureLibrary();
  } catch(_){
    const list = app.texLib.filter(x => x.dataSrc !== item.dataSrc);
    list.push(item);
    app.texLib = list;
    saveTextureCache(list);
    if(typeof renderSwatches === 'function') renderSwatches();
  }
  return item;
}
async function deleteGlobalTexture(id){
  try { await draftFetch('/api/texture?id=' + encodeURIComponent(id), { method: 'DELETE' }); } catch(_){}
  app.texLib = app.texLib.filter(x => x.id !== id);
  saveTextureCache(app.texLib);
  if(typeof renderSwatches === 'function') renderSwatches();
}
/* ------------------------------ 在线 AI 生图双库（AI纹理 / AI生图） ------------------------------ */
// 与手动上传的纹理库 / 素材库完全分离：
// 在线 AI 生成的是纹理 → POST /api/ai-save(type=texture) 落 ai_textures/，显示在「AI纹理」；
// 生成的是图片 / 矢量 → POST /api/ai-save(type=bitmap|vector) 落 ai_assets/，显示在「AI生图」。
const AI_TEX_CACHE_KEY = 'bxh_ai_textures';
const AI_ASSET_CACHE_KEY = 'bxh_ai_assets';
const _aiTexSrcCache = Object.create(null);
const _aiAssetSrcCache = Object.create(null);
function aiTexSrc(item){ return libImageSrc(item, _aiTexSrcCache); }
function aiAssetSrc(item){
  if(!item) return Promise.resolve('');
  if(item.kind === 'vector' && item.svg) return Promise.resolve(svgToDataUri(item.svg));
  return libImageSrc(item, _aiAssetSrcCache);
}
function saveAICaches(){
  try { localStorage.setItem(AI_TEX_CACHE_KEY, JSON.stringify(app.aiTexLib.slice(0, 24))); } catch(_){}
  try { localStorage.setItem(AI_ASSET_CACHE_KEY, JSON.stringify(app.aiAssetLib.slice(0, 24))); } catch(_){}
}
function loadAICaches(){
  try { app.aiTexLib = normalizeTextureItems(JSON.parse(localStorage.getItem(AI_TEX_CACHE_KEY) || '[]')); } catch(_){ app.aiTexLib = []; }
  try { app.aiAssetLib = normalizeAssetItems(JSON.parse(localStorage.getItem(AI_ASSET_CACHE_KEY) || '[]')); } catch(_){ app.aiAssetLib = []; }
}
const _aiLibSig = () => (app.aiTexLib || []).map(x => x.id).join(',') + '|' + (app.aiAssetLib || []).map(x => x.id).join(',');
async function loadAILibraries(){
  let prev = _aiLibSig();
  loadAICaches();
  try {
    const [t, a] = await Promise.all([draftFetch('/api/ai-textures'), draftFetch('/api/ai-assets')]);
    app.aiTexLib = normalizeTextureItems(t && t.textures).map(x => Object.assign({ kind: 'texture' }, x));
    app.aiAssetLib = normalizeAssetItems(a && a.assets);
    saveAICaches();
  } catch(_){}
  for(const item of app.aiTexLib) aiTexSrc(item).catch(() => {});
  for(const item of app.aiAssetLib) aiAssetSrc(item).catch(() => {});
  if(_aiLibSig() !== prev){
    if(typeof renderAITextures === 'function') renderAITextures();
    if(typeof renderAIAssets === 'function') renderAIAssets();
    if(typeof renderSwatches === 'function') renderSwatches();
  }
  return _aiLibSig();
}
async function deleteAITexture(id){
  try { await draftFetch('/api/ai-texture?id=' + encodeURIComponent(id), { method: 'DELETE' }); } catch(_){}
  app.aiTexLib = app.aiTexLib.filter(x => x.id !== id);
  saveAICaches();
  if(typeof renderAITextures === 'function') renderAITextures();
  if(typeof renderSwatches === 'function') renderSwatches();
}
async function deleteAIAsset(id){
  try { await draftFetch('/api/ai-asset?id=' + encodeURIComponent(id), { method: 'DELETE' }); } catch(_){}
  app.aiAssetLib = app.aiAssetLib.filter(x => x.id !== id);
  saveAICaches();
  if(typeof renderAIAssets === 'function') renderAIAssets();
}
// 轻量轮询：agent 在线生图入库后，不必手动刷新工作台即可看到新结果
function startAILibraryWatch(){
  if(window.__bxhAiWatch) return;
  window.__bxhAiWatch = setInterval(() => {
    if(document.visibilityState === 'visible') loadAILibraries().catch(() => {});
  }, 5000);
}
// 旧草稿里的按盒型私有上传，首次打开时一次性并入各自的全局库
function migrateLegacyAssets(d){
  if(!d) return;
  const jobs = [];
  for(const src of (Array.isArray(d.customSurfaces) ? d.customSurfaces : [])){
    if(typeof src !== 'string' || src.indexOf('data:image/') !== 0) continue;
    jobs.push(uploadGlobalTexture({ name: '纹理', dataSrc: src }));
  }
  for(const a of (Array.isArray(d.customVectors) ? d.customVectors : [])){
    if(!a || typeof a.svg !== 'string') continue;
    jobs.push(uploadGlobalAsset({ name: a.name || '矢量', kind: 'vector', svg: a.svg }));
  }
  if(jobs.length) Promise.all(jobs).then(rs => {
    const n = rs.filter(x => !x.duplicate).length;
    if(n) toast('已将 ' + n + ' 个已上传素材同步到全局素材库');
  });
}

/* ------------------------------ 草稿：本地服务优先 / localStorage 兜底 ------------------------------ */
// 工作台改色/贴图/参数只改内存，刷新会从 design.json 重来，故需持久化草稿。
// 主存储是本地 7107 服务（落盘到 designs/<id>/draft.json，agent 固化直接读、无容量上限）；
// 服务未启动时自动退回 localStorage（仅存小字段，大图不写本地避免配额超限）。
// 设计稿一旦写回更新（指纹变化），旧草稿自动作废。
const DRAFT_API = '';  // 同源：页面由 7107 托管时 /api/... 即本地服务；其它来源自动回退 7107
const DRAFT_FALLBACK_ORIGIN = (location.protocol === 'file:' || location.port !== '7107')
  ? 'http://127.0.0.1:7107' : '';
function draftId(){
  const d = (window.__BXH_DATA__ || {}).design || {};
  return String((d.meta && d.meta.design_id) || 'default');
}
async function draftFetch(path, opts){
  try {
    const res = await fetch(DRAFT_API + path, opts);
    if(!res.ok) throw new Error('draft HTTP ' + res.status);
    return await res.json();
  } catch(err){
    if(!DRAFT_FALLBACK_ORIGIN) throw err;
    const res2 = await fetch(DRAFT_FALLBACK_ORIGIN + path, opts);
    if(!res2.ok) throw new Error('draft HTTP ' + res2.status);
    return res2.json();
  }
}
function designSig(){
  const d = (window.__BXH_DATA__ || {}).design || {};
  const faces = d.faces || {};
  return JSON.stringify({
    id: (d.meta || {}).design_id, rev: (d.meta || {}).revision,
    updated: (d.meta || {}).updated_at,
    box: d.box && d.box.params, surface: d.style && d.style.surface,
    faceKeys: Object.keys(faces).sort()
  });
}
function draftKey(){ return 'bxh_draft_' + draftId(); }
// localStorage 兜底只存小字段：大图 base64（surface 图 / artByDef）不写本地，避免撑爆配额。
function localDraft(payload){
  return {
    v: 1, sig: app._baseSig, ts: payload.ts, defId: payload.defId,
    params: payload.params, surface: payload.surface, paperId: payload.paperId, finish: payload.finish,
    guides: payload.guides, showGuide: payload.showGuide, showRuler: payload.showRuler, showAnno: payload.showAnno
  };
}
// 草稿体积治理：AI 元素会以完整 base64 写进 artByDef，重复添加后可达 10MB+，
// 大 body 连续 POST 容易触发 ERR_CONNECTION_RESET。落盘前对超大位图做一次性
// 去重 + 缩放压缩（仍保持 data URI，agent 读 draft.json 的 schema 不变）。
const _draftImgCompact = Object.create(null);
const _draftImgPending = Object.create(null);
function compactImageDataUri(src){
  if(typeof src !== 'string' || src.length < 300 * 1024) return Promise.resolve(src);
  if(!/^data:image\/(png|jpe?g|webp);base64,/i.test(src)) return Promise.resolve(src);
  if(_draftImgCompact[src]) return Promise.resolve(_draftImgCompact[src]);
  if(_draftImgPending[src]) return _draftImgPending[src];
  const p = new Promise(resolve => {
    const im = new Image();
    const done = out => {
      if(Object.keys(_draftImgCompact).length > 32) delete _draftImgCompact[Object.keys(_draftImgCompact)[0]];
      _draftImgCompact[src] = out;
      delete _draftImgPending[src];
      resolve(out);
    };
    im.onload = () => {
      try{
        const w = im.naturalWidth || 0, h = im.naturalHeight || 0;
        if(!w || !h) return done(src);
        const sc = Math.min(1, 1200 / Math.max(w, h));
        const cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(w * sc));
        cv.height = Math.max(1, Math.round(h * sc));
        cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
        const out = cv.toDataURL('image/webp', 0.86);
        done(out.length < src.length ? out : src);
      }catch(_){ done(src); }
    };
    im.onerror = () => done(src);
    im.src = src;
  });
  _draftImgPending[src] = p;
  return p;
}
async function compactDraftImages(payload){
  const jobs = [];
  const walk = o => {
    if(!o || typeof o !== 'object') return;
    if(typeof o.src === 'string' && o.src.length >= 300 * 1024) jobs.push([o, 'src']);
    if(typeof o.dataSrc === 'string' && o.dataSrc.length >= 300 * 1024) jobs.push([o, 'dataSrc']);
    for(const v of Object.values(o)) if(v && typeof v === 'object') walk(v);
  };
  walk(payload.artByDef);
  walk(payload.surface);
  await Promise.all(jobs.map(([o, k]) => compactImageDataUri(o[k]).then(s => { o[k] = s; })));
  return payload;
}
window.__BXH_DRAFT_COMPACT__ = { compactImageDataUri, compactDraftImages };
let draftSaving = false, draftSaveQueued = false;
async function saveDraft(){
  if(draftSaving){ draftSaveQueued = true; return; }
  draftSaving = true;
  try{
    do {
      draftSaveQueued = false;
      const payload = await compactDraftImages({
        v: 1, sig: app._baseSig, ts: Date.now(),
        defId: app.defId,
        params: JSON.parse(JSON.stringify(app.params)),
        surface: app.surfaces, paperId: app.paperId, finish: app.finish,
        artByDef: JSON.parse(JSON.stringify(app.art.byDef)),
        side: app.art.side,
        guides: JSON.parse(JSON.stringify(app.guides)),
        showGuide: app.showGuide, showRuler: app.showRuler, showAnno: app.showAnno
      });
      // 主路径：写本地服务（落盘，agent 可读）
      try{
        await draftFetch('/api/draft', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ id: draftId(), draft: payload }) });
        try{ localStorage.removeItem(draftKey()); }catch(_){}
        syncThumb();
        return;
      }catch(_){ /* 服务连接中断，走兜底 */ }
      // 兜底：localStorage 小字段（按 v1.1.0 约定不显示草稿提示）
      try{
        localStorage.setItem(draftKey(), JSON.stringify(localDraft(payload)));
      }catch(_){ /* 本地空间不足时静默忽略 */ }
    } while(draftSaveQueued);
  } finally { draftSaving = false; }
}
/* 设计稿是否相对默认样式有实质改动（尺寸/材质/纸色/贴图/图案/添加图片）。
 * 参考线、标尺、视图开关只影响编辑视角，不算改稿。 */
function isDesignModified(){
  const D = (window.__BXH_DATA__ || {}).design || {};
  const baseP = (D.box && D.box.params) || {}, curP = app.params[app.defId] || {};
  for(const k of ['L','W','H','t']) if(Math.abs(Number(curP[k]) - Number(baseP[k])) > 0.001) return true;
  const baseSurf = (D.style && D.style.surface) || { mode: 'none' };
  const pair = s => SURF ? SURF.normalizePair(s) : { front: s, back: s };
  if(JSON.stringify(app.surfaces) !== JSON.stringify(pair(baseSurf))) return true;
  if(app.finish && app.finish !== 'none') return true;
  if(app.paperId && app.paperId !== 'wlz') return true;
  const art = (app.art.byDef || {})[app.defId];
  if(art && (Object.keys(art.front || {}).length || Object.keys(art.back || {}).length)) return true;
  return false;
}
/* 把当前 2D 刀版渲染成缩略图 PNG（去掉编辑框与参考线），用于「我的设计」卡片。 */
function captureThumbPng(){
  if(!els.stage || !app.model || !app.model.bbox) return Promise.resolve(null);
  try{
    // 缩略图不受单面聚焦的 10% 淡化影响
    const prevSel = app.art.sel;
    let clone;
    try{
      if(prevSel){ app.art.sel = null; render2D(); }
      clone = els.stage.cloneNode(true);
    } finally {
      if(prevSel){ app.art.sel = prevSel; render2D(); }
    }
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const sel = clone.querySelector('#artSel'); if(sel) sel.remove();
    ['#floatSel', '#groupSel', '#marqueeSelBox', '#marqueeBox', '#guideLayer', '#annoLayer'].forEach(q => {
      const n = clone.querySelector(q); if(n) n.remove();
    });
    const bb = app.model.bbox, pad = Math.max(bb.w, bb.h) * 0.045;
    const vw = bb.w + pad * 2, vh = bb.h + pad * 2;
    clone.setAttribute('viewBox', (bb.x0 - pad).toFixed(2) + ' ' + (bb.y0 - pad).toFixed(2) + ' ' + vw.toFixed(2) + ' ' + vh.toFixed(2));
    clone.setAttribute('width', vw.toFixed(2)); clone.setAttribute('height', vh.toFixed(2));
    const xml = new XMLSerializer().serializeToString(clone);
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        try{
          const W = 480, H = 300, cv = document.createElement('canvas');
          cv.width = W; cv.height = H;
          const g = cv.getContext('2d');
          g.fillStyle = '#f5f1e8'; g.fillRect(0, 0, W, H);
          const r = Math.min(W / vw, H / vh), dw = vw * r, dh = vh * r;
          g.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
          resolve(cv.toDataURL('image/png'));
        }catch(_){ resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    });
  }catch(_){ return Promise.resolve(null); }
}
let thumbSyncing = false;
async function syncThumb(){
  const id = draftId();
  if(!id || !app.model || thumbSyncing) return;
  thumbSyncing = true;
  try{
    if(!isDesignModified()){
      await draftFetch('/api/thumb', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ id, clear:true }) });
      return;
    }
    const png = await captureThumbPng();
    if(png) await draftFetch('/api/thumb', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ id, png }) });
  }catch(_){ /* 服务不可用时忽略，下次改稿再同步 */ }
  finally { thumbSyncing = false; }
}
let draftTimer = null;
function scheduleSave(){
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, 450);
}
async function readDraft(){
  // 主路径：从本地服务读（服务在则草稿一定落盘在这里）
  try{
    const r = await draftFetch('/api/draft?id=' + encodeURIComponent(draftId()));
    const o = r && r.draft;
    if(o && o.v === 1 && o.sig === app._baseSig) return o;
  }catch(_){ /* 服务未启动，走兜底 */ }
  // 兜底：localStorage
  try{
    const raw = localStorage.getItem(draftKey());
    if(!raw) return null;
    const o = JSON.parse(raw);
    if(!o || o.v !== 1 || o.sig !== app._baseSig) { localStorage.removeItem(draftKey()); return null; }
    return o;
  }catch(_){ return null; }
}
async function restoreDraft(){
  const d = await readDraft();
  if(!d) return false;
  if(d.params && typeof d.params === 'object') for(const k of Object.keys(d.params)) app.params[k] = d.params[k];
  // 草稿与设计稿同源时，若用户未手动改过尺寸，一律以 design.json 为准：
  // 避免受限环境抽样写回的随机尺寸草稿持续污染刀版（此时 selectDef 尚未执行，取 design.box.id）
  const dd = window.__BXH_DATA__ && window.__BXH_DATA__.design;
  const did = dd && dd.box && dd.box.id, dp = dd && dd.box && dd.box.params;
  if(did && dp && !(app.params[did] && app.params[did].__sizeManual)){
    app.params[did] = Object.assign({}, app.params[did], dp, { __sizeManual: false });
    if(els.dimInputs) els.dimInputs.querySelectorAll('input[data-key]').forEach(inp => {
      const k = inp.dataset.key; if(dp[k] != null) inp.value = dp[k];
    });
  }
  if(d.surface) app.surfaces = SURF ? SURF.normalizePair(d.surface) : { front: d.surface, back: d.surface };
  // 旧草稿里按盒型隔离的上传，一次性迁移到全局共享素材库
  migrateLegacyAssets(d);
  if(d.paperId) app.paperId = d.paperId;
  if(['none', 'gloss', 'matte', 'varnish'].indexOf(d.finish) >= 0){
    app.finish = d.finish;
    if(els.finishSel) els.finishSel.value = app.finish;
  }
  if(d.artByDef && typeof d.artByDef === 'object'){
    app.art.byDef = d.artByDef;
    const tightened = normalizeArtSvgSrcs(app.art.byDef);
    app._svgNormDone = true;
    if(tightened) scheduleSave();
  }
  if(d.side) app.art.side = d.side;
  if(d.guides) app.guides = d.guides;
  adoptDraftViewPrefs(d);
  // 告诉注入垫片：art 和纸色已被草稿接管，别再用设计稿覆盖。
  app._pumpedDefs = app._pumpedDefs || {};
  Object.keys(app.art.byDef).forEach(k => { app._pumpedDefs[k] = true; });
  app._paperTouched = true;
  // 视图开关以浏览器本地缓存为准，不用草稿里的旧状态覆盖
  syncViewToggles();
  // 草稿恢复可能晚于 3D 初始化：同步刷新 3D 材质，让首屏就贴上元素与覆膜效果
  if(app.hooks3D && app.hooks3D.setFinish) app.hooks3D.setFinish();
  if(app.hooks3D && app.hooks3D.refreshArt && app.model) app.hooks3D.refreshArt();
  return true;
}
// 导出完整 design.json：把当前内存状态合并回设计稿结构，供 WorkBuddy 写回本地库。
function buildDesignFile(){
  const D = window.__BXH_DATA__ || {};
  const B = window.__BXH__;
  const src = JSON.parse(JSON.stringify(D.design || {}));
  const defId = app.defId;
  const bySide = app.art.byDef[defId] || { front:{}, back:{} };
  src.box = src.box || {};
  src.box.params = Object.assign({}, src.box.params, app.params[defId] || {});
  src.style = src.style || {};
  src.style.surface = app.surfaces;
  src.style.finish = app.finish;
  const faces = src.faces || {};
  for(const key of Object.keys(faces)){
    const parsed = B && B.parseFaceKey ? B.parseFaceKey(key)
      : (key.indexOf('@') < 0 ? {panelId:key, side:'front'} : {panelId:key.split('@')[0], side:key.split('@')[1]||'front'});
    const deco = (bySide[parsed.side] || {})[parsed.panelId];
    const face = faces[key];
    if(!deco) continue;                       // 当前会话没碰过这面：保留设计稿原样
    face.side = parsed.side;
    face.color = deco.color || '';
    face.surface = deco.surface || null;
    if(deco.src || deco.dataSrc){
      const uri = deco.src || deco.dataSrc;
      face.art = Object.assign({}, face.art || {}, {
        dataSrc: uri, src: uri, aspect: deco.aspect, cx: deco.cx, cy: deco.cy,
        wFrac: deco.wFrac, rot: deco.rot, origName: deco.origName || '',
        floatId: deco.floatId || '', opacity: deco.opacity != null ? deco.opacity : 1,
        flipH: !!deco.flipH, flipV: !!deco.flipV, z: deco.z || 0, svgColor: deco.svgColor || ''
      });
    } else { face.art = null; }
  }
  // 在设计稿中新建的面底色 / 面纹理也要写回 faces（键 = panelId 或 panelId@back）
  for(const side of ['front', 'back']){
    for(const pid of Object.keys(bySide[side] || {})){
      const deco = bySide[side][pid];
      if(!deco || (!deco.color && !deco.surface)) continue;
      const key = side === 'back' ? pid + '@back' : pid;
      if(!faces[key]) faces[key] = { side, color: '', surface: null, art: null, text: [] };
      faces[key].side = side;
      faces[key].color = deco.color || '';
      faces[key].surface = deco.surface || null;
    }
  }
  src.faces = faces;
  if(bySide.floats) src.floats = JSON.parse(JSON.stringify(bySide.floats));
  src.meta = src.meta || {};
  src.meta.revision = (src.meta.revision || 0) + 1;   // 写回后指纹变化 → 旧草稿自动作废
  src.meta.updated_at = new Date().toISOString().slice(0,10);
  return src;
}
// 本地文件导出（design.json）一律还原原图，Web 端仍保持 ≤1920×1080
async function restoreOriginals(obj){
  if(!window.BoxWebImage || !window.BoxWebImage.origSrc) return obj;
  const walk = async v => {
    if(typeof v === 'string'){
      if(/^data:image\/(png|jpe?g|webp)|^\/(assets|textures|ai-assets|ai-textures)\//i.test(v))
        return window.BoxWebImage.origSrc(v);
      return v;
    }
    if(Array.isArray(v)) return Promise.all(v.map(walk));
    if(v && typeof v === 'object'){
      const o = {};
      for(const [k, x] of Object.entries(v)) o[k] = await walk(x);
      return o;
    }
    return v;
  };
  return walk(obj);
}
async function exportDesignFile(){
  const design = await restoreOriginals(buildDesignFile());
  const id = (design.meta && design.meta.design_id) || 'default';
  download('design.json', JSON.stringify(design, null, 2), 'application/json;charset=utf-8');
  const tip = '把导出的 design.json 写回设计库 ' + id + '：覆盖 _bxh-data/_library/designs/' + id + '/design.json，然后重建页面，让成品台与在线发布同步这次修改';
  try{ if(navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(tip); }catch(_){}
  toast('已导出 design.json，拖回 WorkBuddy 即可写回');
}

const curDef = () => BOX_BY_ID[app.defId];
/** 盒型 id 漏字容错（如 bk-9ab70b5 → bk-b9ab70b5）：编辑距离 ≤2 时给出唯一近似匹配 */
function editDistBox(a, b){
  const s = String(a || ''), t = String(b || '');
  const dp = Array.from({ length: s.length + 1 }, (_, i) => [i].concat(new Array(t.length).fill(0)));
  for (let j = 0; j <= t.length; j++) dp[0][j] = j;
  for (let i = 1; i <= s.length; i++) for (let j = 1; j <= t.length; j++)
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
  return dp[s.length][t.length];
}
function nearestDefId(want, metas){
  const w = String(want || '').toLowerCase();
  if (w.length < 6) return null;
  let best = null, bd = 99;
  for (const d of metas || []){
    const dist = editDistBox(w, String(d.id || '').toLowerCase());
    if (dist < bd){ bd = dist; best = d; }
  }
  return bd <= 2 ? best : null;
}
const curPaper = (side) => {
  const base = basePaper();
  const p = SURF ? SURF.patchPaper(base, curSurface(side)) : Object.assign({}, base);
  if(!SURF) p.cut = p.crease = '#000000';
  return p;
};
// 右上角图例条固定浅色样式：橙色「查看支持盒型」+ 黑色切线/压痕线，不随纸色切深色态
function syncLegendInk(){
  const el = document.querySelector('.legend');
  if(!el) return;
  el.style.setProperty('--ink-line', '#000000');
  el.classList.remove('ink-white');
}
const curVals = () => app.params[app.defId];
const curMat = () => MATERIALS.find(m => m.t > 0 && Math.abs(m.t - curVals().t) < 0.005);
// 结构材质 -> 纸色：选了瓦楞纸，2D/3D 就必须用瓦楞纸外观（牛皮瓦楞纹理）。
function paperIdOfMaterial(mt, t){
  const name = (mt && mt.name) ? String(mt.name) : '';
  const group = (mt && mt.group) ? String(mt.group) : '';
  // 与尺寸/材质弹窗 paperOfMat 一致：白牛皮/白卡/铜版为白色，普通牛皮为浅牛皮、深色/美卡牛皮为深牛皮
  if(group === '瓦楞纸' || /瓦/.test(name)) return 'wlz';
  if(/白卡|铜版|白牛皮/.test(name) || group === '铜版纸') return 'white';
  if(/牛皮|灰板|裱纸|礼盒/.test(name) || (+t >= 1.2)) return /深色|美卡/.test(name) ? 'ssnpz' : 'qsnpz';
  return 'white';
}
// 统一切换纸色：同步色卡高亮、2D 重绘、3D 纸巾材质。
function setPaperId(id){
  if(!PAPERS.some(p => p.id === id)) return;
  app.paperId = id;
  if(typeof renderSwatches === 'function') renderSwatches();
  if(typeof render2D === 'function' && app.model) render2D();
  if(app.hooks3D && app.hooks3D.setPaper) app.hooks3D.setPaper(basePaper());
  if(app.hooks3D && app.hooks3D.refreshArt && app.model) app.hooks3D.refreshArt();
  if(typeof syncSizeMatView === 'function') syncSizeMatView();
  scheduleSave();
}
// 颜色/纹理只改当前侧（外侧/内侧各自独立）；若右下角选定了某个面，则只改该面的独立底色 / 纹理。
// 不改结构参数，所以不触发「生成刀版」提示。
function setSurface(surface){
  const norm = SURF ? SURF.normalize(surface) : { mode: 'none' };
  const p = selFacePanel();
  if(p){
    const d = ensureDeco(p.id);
    delete d.floatId;   // 面级 deco 不承载浮层身份，避免面底色判定被误挡
    if(norm.mode === 'color'){
      d.color = norm.color;
      delete d.surface;
    } else if(norm.mode === 'texture' || norm.mode === 'image'){
      d.surface = norm;
      if(!d.color) d.color = '';
    } else {
      delete d.color;
      delete d.surface;
      dropDecoIfEmpty(p.id);
    }
  } else {
    app.surfaces[app.art.side] = norm;
  }
  if(typeof renderSwatches === 'function') renderSwatches();
  if(typeof render2D === 'function' && app.model) render2D();
  if(typeof updateArtUI === 'function') updateArtUI();
  if(app.hooks3D && app.hooks3D.setPaper) app.hooks3D.setPaper(basePaper());
  if(app.hooks3D && app.hooks3D.refreshArt && app.model) app.hooks3D.refreshArt();
  if(typeof syncSizeMatView === 'function') syncSizeMatView();
  scheduleSave();
}
// 表面处理（覆膜）：只影响 3D 材质金属度 / 粗糙度 / 环境反射与点光源高光，不改 2D 刀版
function setFinish(finish){
  if(['none', 'gloss', 'matte', 'varnish'].indexOf(finish) < 0) finish = 'none';
  app.finish = finish;
  if(els.finishSel) els.finishSel.value = finish;
  if(app.hooks3D && app.hooks3D.setFinish) app.hooks3D.setFinish();
  window.dispatchEvent(new CustomEvent('bxh:finish', { detail: { finish } }));
  scheduleSave();
}
function fluteRowsOf(t, mat){
  if(mat && mat.rows > 0) return mat.rows;
  if(mat && mat.rows === 0) return 1;
  return t >= 8 ? 3 : t >= 4.5 ? 2 : 1;   // 自定义纸厚按厚度估算层数
}

const els = {};
['stage','stageWrap','dimInputs','advInputs','advGroup','matSel','tRange','tVal','swatches',
 'summary','btnReset','stageInfo','chkAnno','btnFit','btnZoomIn','btnZoomOut','card3d','cv3d','foldRange',
 'foldVal','btnFoldPlay','btnExpand','c3dFallback',
 'btnPdfPrintCmyk','btnPdfPrintRgb','btnPdfStruct','btnDxf','btnPngPreview','toast','artGroup','artFront','artBack','artPanelLabel','artColor','btnArtClearColor',
 'btnArtClearImg','artPresets','btnArtUpload','fileArt','artSideBadge',
 'btnApply','dirtyTip','btnSaveDesign','apiBanner','btnShare','btnShareClose','shareMask','btnShareCopy','shareTip',
 'btnPreview','pvMask','pvFrame','pvName','pvClose','pvOpen',
 'btnDerive','deriveMask','deriveVariant','deriveAccentPick','deriveAccent','deriveTitle','deriveOK','deriveCancel','deriveClose','deriveErr','deriveMaster',
 'miniStage','mmOuter','mmInner','mmModelId','mmSelName','headMeta','headBoxId','headBoxIdVal','headTypeId','btnCopyBoxId','btnRegionToggle','zoomPctVal','btnZoomActual','btnZoomFit',
 'rulerH','rulerV','rulerCorner','viewMenu','viewDock','btnViewToggle','btnLayerToggle','layerFloat','lfList','lfCount','lfClose','btnGuideH','btnGuideV','btnGuideClear','chkGuide','chkRuler',
 'surfaceTabs','surfTabColor','surfTabTexture','surfTabAITexture','surfacePaneColor','surfacePaneTexture','surfacePaneAITexture','texGrid','aiTexGrid','finishSel','rightPane','faceModeBar','btnFaceModeExit',
 'assetTabs','assetTabVector','assetTabFont','assetTabBitmap','assetTabAI','assetPaneVector','assetPaneFont','assetPaneBitmap','assetPaneAI','assetVectorGrid','assetBitmapGrid','aiAssetGrid','fontGrid','fileAsset','fileVector',
 'colorPop','cpClose','cpCanvas','cpHue','cpHex','cpPreview','cpPick','cpAdd',
 'cpDialog','cpdClose','cpdCanvas','cpdHue','cpdPick','cpdPreview','cpdR','cpdG','cpdB','cpdHex','cpdCancel','cpdOk',
 'txColor','elColor',
 'btnEditSizeMat','sizeMatMask','sizeEditFrame','smSizeText','smMatText','smMatSwatch','smThickText'].forEach(id => { els[id] = document.getElementById(id); });

/* ------------------------------ 2D 图案 / 颜色状态与几何助手 ------------------------------ */
const ART_SIDE_NAME = { front: '正面（外表面）', back: '背面（内表面）' };
const artImgs = {};
function curArt(){
  let a = app.art.byDef[app.defId];
  if(!a){ a = { front: {}, back: {} }; app.art.byDef[app.defId] = a; }
  return a;
}
function getDeco(panelId, side){
  const a = curArt();
  return ((a[side || app.art.side] || {})[panelId]) || null;
}
function ensureDeco(panelId, side){
  const a = curArt(), s = side || app.art.side;
  a[s] = a[s] || {};
  let d = a[s][panelId];
  if(!d){ d = { color: '', src: '', dataSrc: '', aspect: 1, cx: 0.5, cy: 0.5, wFrac: 0.8, rot: 0, origName: '' }; a[s][panelId] = d; }
  return d;
}
function dropDecoIfEmpty(panelId){
  const a = curArt(), map = a[app.art.side] || {};
  const d = map[panelId];
  if(d && !d.color && !d.src && !(d.surface && d.surface.mode && d.surface.mode !== 'none')) delete map[panelId];
}
function panelBBox(pts){
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for(const q of pts){ if(q[0] < x0) x0 = q[0]; if(q[0] > x1) x1 = q[0]; if(q[1] < y0) y0 = q[1]; if(q[1] > y1) y1 = q[1]; }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}
function panelLabel(p){ return (p && (p.name || p.id)) || ''; }
function decoGeom(p, d){
  const bb = panelBBox(p.pts);
  const cx = bb.x0 + (d.cx != null ? d.cx : 0.5) * bb.w;
  const cy = bb.y0 + (d.cy != null ? d.cy : 0.5) * bb.h;
  const dw = Math.max(2, (d.wFrac != null ? d.wFrac : 0.8) * bb.w);
  const dh = dw / Math.max(0.001, d.aspect || 1);
  return { bb, cx, cy, dw, dh, rot: d.rot || 0 };
}
function getArtImage(src){
  if(!src) return null;
  let im = artImgs[src];
  if(!im){ im = new Image(); im.src = src; artImgs[src] = im; }
  return im;
}
function updateArtUI(){
  renderLayerPanel();
  if(typeof syncFaceModeUI === 'function') syncFaceModeUI();
  const disabled = !!app.dxf || !app.model;
  if(els.artSideBadge) els.artSideBadge.textContent = '正在编辑：' + (app.art.side === 'front' ? '正面' : '背面');
  const p = (!disabled && app.art.sel && app.model) ? app.model.byId[app.art.sel] : null;
  if(els.mmSelName){
    els.mmSelName.textContent = p ? panelLabel(p) : '未选择面';
    els.mmSelName.classList.toggle('sel', !!p);
  }
  if(!els.artGroup) return;
  const d = p ? getDeco(p.id) : null;
  els.artGroup.classList.toggle('art-disabled', disabled);
  els.artFront.classList.toggle('active', app.art.side === 'front');
  els.artBack.classList.toggle('active', app.art.side === 'back');
  els.artPanelLabel.textContent = disabled ? '导入的 DXF 不支持图案编辑' : (p ? ('已选面：' + panelLabel(p) + '（右侧颜色/纹理仅作用于此面）') : '双击右下角区域选择里的面可单独上色 / 贴纹理');
  els.artPanelLabel.classList.toggle('sel', !!p);
  els.artColor.disabled = disabled || !p;
  els.btnArtUpload.disabled = disabled || !p;
  els.btnArtClearColor.disabled = disabled || !p || !(d && d.color);
  els.btnArtClearImg.disabled = disabled || !p || !(d && d.src);
  els.artColor.value = (d && d.color) ? d.color : '#d2732b';
}
function clearSelection(){
  if(!app.art.sel) return false;
  app.art.sel = null;
  updateArtUI();
  render2D();   // 同时去掉主画布高亮并重绘 minimap
  return true;
}
function artChanged(){
  if(typeof syncFloatDeco === 'function') syncFloatDeco();
  const p = app.art.sel && app.model ? app.model.byId[app.art.sel] : null;
  if(p && getDeco(p.id) && !getDeco(p.id).src && !getDeco(p.id).color) dropDecoIfEmpty(p.id);
  render2D();
  updateArtUI();
  renderLayerPanel();
  if(app.hooks3D.refreshArt) app.hooks3D.refreshArt();
  scheduleSave();
}

/* ------------------------------ 2D 刀版渲染 ------------------------------ */
function ptsStr(pts){
  let s = '';
  for(const q of pts) s += q[0].toFixed(2) + ',' + q[1].toFixed(2) + ' ';
  return s;
}
function segPath(segs){
  let d = '';
  for(const e of segs) d += 'M' + e[0].toFixed(2) + ' ' + e[1].toFixed(2) + 'L' + e[2].toFixed(2) + ' ' + e[3].toFixed(2);
  return d;
}
// 出血线：复刻 box-calc-engine/public/cline/preview.html 的近似算法（不是精确矢量外扩/布尔偏移）
// 从 v2 faces 的 dlist + x/y 偏移拼印刷面轮廓（排除粘口 HK）；先 2×BL 粗描边，
// 再以页面背景色 (2×BL - 2×线宽) 挖空内侧；颜色与线宽和切线一致（随材质黑白切换）。
// k = mm/px，用于把 mm 参数换算成 SVG 用户单位，保证可见线固定 0.6px，不随缩放忽粗忽细。
function bleedToPath(dlist, ox, oy){
  ox = ox || 0; oy = oy || 0;
  const r4 = x => Math.round(x * 10000) / 10000;
  let s = '';
  for(const o of (dlist || [])){
    if(o.m === 'M') s += 'M' + r4(o.x + ox) + ',' + r4(o.y + oy) + ' ';
    else if(o.m === 'L') s += 'L' + r4(o.x + ox) + ',' + r4(o.y + oy) + ' ';
    else if(o.m === 'A') s += 'A' + o.rx + ',' + o.ry + ' 0 0 ' + (o.dir ? 1 : 0) + ' ' + r4(o.x + ox) + ',' + r4(o.y + oy) + ' ';
    else if(o.m === 'Z') s += 'Z ';
  }
  return s.trim();
}
function bleedSvg(m, bl, k, fill, mirror, ink){
  if(!(bl > 0) || !m) return '';
  const faces = m._bleedFaces || m.faces;
  if(!Array.isArray(faces) || !faces.length) return '';
  // 出血轮廓只随刀版 faces 变化：缓存拼接结果，缩放/重绘不再重复遍历全部 dlist
  if(m._bleedPathFor !== faces){
    const hasGlue = faces.some(f => f.name === 'HK');
    m._bleedPathFor = faces;
    m._bleedPath = faces.filter(f => !hasGlue || f.name !== 'HK').map(f => bleedToPath(f.dlist, f.x, f.y)).join(' ');
  }
  const dPrint = m._bleedPath;
  if(!dPrint) return '';
  const lw = 0.6 * k;      // SVG 线宽按 mm/px 补偿，屏幕视觉宽度固定 0.6px（与切线一致）
  const outer = bl * 2;    // SVG 用户单位就是 mm：2×BL 描边 → 出血线距轮廓正好 BL mm（同参考页）
  const inner = outer - lw * 2;
  const tr = mirror && m.bbox ? ' transform="translate(' + (m.bbox.x0 + m.bbox.x1).toFixed(3) + ' 0) scale(-1 1)"' : '';
  // 内侧用当前纸面颜色/纹理回填：出血带与面材质连成一体，只剩距轮廓 BL 的细线
  let s = '<g pointer-events="none"' + tr + '>';
  s += '<path d="' + dPrint + '" fill="none" stroke="' + ink + '" stroke-width="' + outer.toFixed(3) + '" stroke-linejoin="round"/>';
  if(inner > 0.05 * k) s += '<path d="' + dPrint + '" fill="none" stroke="' + fill + '" stroke-width="' + inner.toFixed(3) + '" stroke-linejoin="round"/>';
  return s + '</g>';
}
// 折线端点吸附：服务端折线在翻盖拐角处存在 0.3~1.2mm 偏移，吸附后接缝对齐不出现碎头
function snapCreaseSegs(segs, tol){
  tol = tol || 1.2;
  const nodes = [];
  const node = (x, y) => {
    for(const n of nodes) if(Math.hypot(n[0] - x, n[1] - y) <= tol) return n;
    const p = [x, y]; nodes.push(p); return p;
  };
  const out = [], seen = new Set();
  for(const e of (segs || [])){
    const a = node(e[0], e[1]), b = node(e[2], e[3]);
    if(a === b) continue;
    const k = (a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]))
      ? a[0].toFixed(2) + ',' + a[1].toFixed(2) + '|' + b[0].toFixed(2) + ',' + b[1].toFixed(2)
      : b[0].toFixed(2) + ',' + b[1].toFixed(2) + '|' + a[0].toFixed(2) + ',' + a[1].toFixed(2);
    if(seen.has(k)) continue;
    seen.add(k);
    out.push([a[0], a[1], b[0], b[1]]);
  }
  return out;
}
// 显式生成定长虚线：每段从完整虚线起笔、末端不残留短碎线，配合 butt 端点杜绝灰边/脏接缝
function creaseDashSegs(segs, dash, gap){
  const out = [], P = dash + gap;
  for(const e of (segs || [])){
    const dx = e[2] - e[0], dy = e[3] - e[1], len = Math.hypot(dx, dy);
    if(len < dash * 0.7) continue;
    const ux = dx / len, uy = dy / len;
    for(let t = 0; t + dash * 0.7 <= len + 1e-6; t += P){
      const end = Math.min(t + dash, len);
      if(end - t < dash * 0.7) continue;
      out.push([e[0] + ux * t, e[1] + uy * t, e[0] + ux * end, e[1] + uy * end]);
    }
  }
  return out;
}

/* 包装设计真实 DXF 刀版：直接按文件坐标绘制（切线 + 压痕线，含圆弧 / 椭圆） */
function renderDxf2D(){
  const m = app.dxf; if(!m) return;
  const W = Math.max(50, app.Wpx), H = Math.max(50, app.Hpx);
  const k = app.view.w / W;
  syncViewTransform();
  const paper = curPaper();
  const surf0 = curSurface();
  const cut = paper.cut, cre = paper.crease;
  syncLegendInk(cut);
  const patternDef = (SURF ? SURF.patternSvg(surf0) : '') + paperPatternSvg(paper, surf0);
  const panelFill = paperPanelFill(paper, surf0);
  const f = n => n.toFixed(3);
  let s = '';
  // 纸面底色：用展开外接矩形做淡底，让刀线更清楚
  const defsMarkup = '<defs>' + patternDef + '</defs>';
  s += '<rect x="' + f(m.bbox.x0) + '" y="' + f(m.bbox.y0) + '" width="' + f(m.bbox.w) + '" height="' + f(m.bbox.h) + '" fill="' + panelFill + '" opacity="0.55" rx="' + f(2 * k) + '"/>';
  s += '<path d="' + m.cutPath + '" fill="none" stroke="' + cut + '" stroke-width="' + f(0.6 * k) + '" stroke-linecap="round" stroke-linejoin="round"/>';
  s += '<path d="' + m.foldPath + '" fill="none" stroke="' + paper.fill + '" stroke-width="' + f(2 * k) + '" stroke-linecap="round"/>';
  s += '<path d="' + m.foldPath + '" fill="none" stroke="' + cre + '" stroke-width="' + f(1 * k) + '" stroke-dasharray="' + f(8 * k) + ' ' + f(6 * k) + '" stroke-linecap="butt" opacity="0.95"/>';
  if(app.showAnno){
    const bb = m.bbox, off = 17 * k, fs = 11.5 * k, lw = 0.6 * k;
    s += '<g font-family="\'Noto Sans SC\',\'PingFang SC\',\'Microsoft YaHei\',sans-serif" fill="' + cut + '" opacity="0.7">';
    const yT = bb.y0 - off, xm = (bb.x0 + bb.x1) / 2;
    s += '<path d="M' + f(bb.x0) + ' ' + f(yT) + 'H' + f(bb.x1) + 'M' + f(bb.x0) + ' ' + f(yT - 4 * k) + 'V' + f(yT + 4 * k) + 'M' + f(bb.x1) + ' ' + f(yT - 4 * k) + 'V' + f(yT + 4 * k) + '" stroke="' + cut + '" stroke-width="' + f(lw) + '" fill="none" opacity="0.55"/>';
    s += '<text class="anno-dim" x="' + f(xm) + '" y="' + f(yT - 9 * k) + '" font-size="' + f(fs) + '" font-weight="600" fill="#5a5147" text-anchor="middle" paint-order="stroke" stroke="' + paper.fill + '" stroke-width="' + f(4 * k) + '" stroke-linejoin="round">展开宽 ' + m.bbox.w.toFixed(1) + ' mm</text>';
    const xL = bb.x0 - off, ym = (bb.y0 + bb.y1) / 2;
    s += '<path d="M' + f(xL) + ' ' + f(bb.y0) + 'V' + f(bb.y1) + 'M' + f(xL - 4 * k) + ' ' + f(bb.y0) + 'H' + f(xL + 4 * k) + 'M' + f(xL - 4 * k) + ' ' + f(bb.y1) + 'H' + f(xL + 4 * k) + '" stroke="' + cut + '" stroke-width="' + f(lw) + '" fill="none" opacity="0.55"/>';
    s += '<text class="anno-dim" x="' + f(xL - 9 * k) + '" y="' + f(ym) + '" font-size="' + f(fs) + '" font-weight="600" fill="#5a5147" text-anchor="middle" transform="rotate(-90 ' + f(xL - 9 * k) + ' ' + f(ym) + ')" paint-order="stroke" stroke="' + paper.fill + '" stroke-width="' + f(4 * k) + '" stroke-linejoin="round">展开高 ' + m.bbox.h.toFixed(1) + ' mm</text>';
    s += '</g>';
  }
  s += guideSvg();
  setStageContent(defsMarkup, s);
  updateInfo();
  drawRulers();
}

/* 解析包装设计导出的 ASCII DXF：只取 cuts / folds 两层，支持 LINE / ARC / ELLIPSE，全部按真实坐标绘制 */
function parseBaoxiaoheDxf(txt, fileName){
  const raw = txt.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs = [];
  for(let i = 0; i + 1 < raw.length; i += 2){
    const c = parseInt(raw[i].trim(), 10);
    if(isNaN(c)) break;
    pairs.push([c, raw[i + 1].trim()]);
  }
  let inEnt = false; const ents = []; let cur = null;
  for(let i = 0; i < pairs.length; i++){
    const [c, v] = pairs[i];
    if(c === 0 && v === 'SECTION' && pairs[i + 1] && pairs[i + 1][1] === 'ENTITIES'){ inEnt = true; i++; continue; }
    if(inEnt && c === 0 && v === 'ENDSEC') break;
    if(!inEnt) continue;
    if(c === 0){
      if(cur) ents.push(cur);
      cur = { type: v, d: [] };
    } else if(cur) cur.d.push([c, v]);
  }
  if(cur) ents.push(cur);
  const gv = (e, code) => { const p = e.d.find(q => q[0] === code); return p ? p[1] : ''; };
  const gf = (e, code, d = 0) => { const v = parseFloat(gv(e, code)); return isFinite(v) ? v : d; };
  // MTEXT 文本整理（用于读取文件里标注的内尺寸 / 纸厚等）
  const notes = [];
  for(const e of ents){
    if(e.type !== 'MTEXT') continue;
    let t = e.d.filter(q => q[0] === 3).map(q => q[1]).join('') + (gv(e, 1) || '');
    t = t.replace(/\{[^{}]*?\|[^{}]*?;?/g, '').replace(/\\[A-Za-z][^;]*;/g, '').replace(/\\P/g, '\n').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
    if(t) notes.push(t);
  }
  const items = { cutPath: '', foldPath: '', cuts: 0, folds: 0, arcs: 0, ellipses: 0 };
  const xs = [], ys = [];
  const addPt = (x, y) => { const fx = x, fy = -y; xs.push(fx); ys.push(fy); return [fx, fy]; }; // 翻 y 轴：DXF y 向上 → SVG y 向下
  let cutPath = '', foldPath = '';
  for(const e of ents){
    const layer = gv(e, 8);
    if(layer !== 'cuts' && layer !== 'folds') continue;
    if(e.type === 'LINE'){
      const a = addPt(gf(e, 10), gf(e, 20)), b = addPt(gf(e, 11), gf(e, 21));
      const d = 'M' + a[0].toFixed(2) + ' ' + a[1].toFixed(2) + 'L' + b[0].toFixed(2) + ' ' + b[1].toFixed(2);
      if(layer === 'cuts'){ cutPath += d; items.cuts++; } else { foldPath += d; items.folds++; }
    } else if(e.type === 'ARC' && layer === 'cuts'){
      const cx = gf(e, 10), cy = gf(e, 20), r = gf(e, 40), a0 = gf(e, 50), a1 = gf(e, 51);
      let delta = a1 - a0; if(delta <= 0) delta += 360;
      const p0 = addPt(cx + r * Math.cos(a0 * Math.PI / 180), cy + r * Math.sin(a0 * Math.PI / 180));
      const p1 = addPt(cx + r * Math.cos(a1 * Math.PI / 180), cy + r * Math.sin(a1 * Math.PI / 180));
      // 取弧中点扩展包围盒
      const am = a0 + delta / 2;
      addPt(cx + r * Math.cos(am * Math.PI / 180), cy + r * Math.sin(am * Math.PI / 180));
      cutPath += 'M' + p0[0].toFixed(2) + ' ' + p0[1].toFixed(2) + 'A' + r.toFixed(2) + ' ' + r.toFixed(2) + ' 0 ' + (delta > 180 ? 1 : 0) + ' 0 ' + p1[0].toFixed(2) + ' ' + p1[1].toFixed(2);
      items.arcs++;
    } else if(e.type === 'ELLIPSE' && layer === 'cuts'){
      const cx = gf(e, 10), cy = gf(e, 20), mx = gf(e, 11), my = gf(e, 21), ratio = gf(e, 40, 1), t0 = gf(e, 41), t1 = gf(e, 42);
      let tt1 = t1; if(tt1 <= t0) tt1 += Math.PI * 2;
      const nx = -my * ratio, ny = mx * ratio;
      let d = '', prev = null;
      const steps = 24;
      for(let s = 0; s <= steps; s++){
        const t = t0 + (tt1 - t0) * s / steps;
        const pt = addPt(cx + mx * Math.cos(t) + nx * Math.sin(t), cy + my * Math.cos(t) + ny * Math.sin(t));
        d += (s === 0 ? 'M' : 'L') + pt[0].toFixed(2) + ' ' + pt[1].toFixed(2);
      }
      cutPath += d; items.ellipses++;
    }
  }
  const bb = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  bb.w = bb.x1 - bb.x0; bb.h = bb.y1 - bb.y0;
  return { fileName: fileName || '包装设计刀版.dxf', cutPath, foldPath, cuts: items.cuts, folds: items.folds, arcs: items.arcs, ellipses: items.ellipses, notes, bbox: bb };
}

function importDxfText(txt, fileName){
  const m = parseBaoxiaoheDxf(txt, fileName);
  if(!m.cutPath){ toast('这个 DXF 里没找到包装设计的切线层（cuts）'); return; }
  app.dxf = m;
  renderDxf2D();
  renderDxfSummary();
  app.fitted = true;
  fitView();
  els.card3d.classList.add('dxf-mode');
  els.cv3d.style.display = 'none';
  els.c3dFallback.style.display = 'flex';
  els.c3dFallback.textContent = '已载入包装设计真实刀版：2D 与文件逐线一致；3D 折叠下一步接入';
  els.dimInputs.style.opacity = '0.45'; els.dimInputs.style.pointerEvents = 'none';
  els.advInputs.style.opacity = '0.45'; els.advInputs.style.pointerEvents = 'none';
  els.tRange.disabled = true; els.matSel.disabled = true;
  updateArtUI();
  toast('已载入包装设计 DXF：切线 ' + m.cuts + ' 段，压痕 ' + m.folds + ' 段');
}

/* ------------------------------ 标尺与参考线（辅助视图，不进导出） ------------------------------ */
// 平移只改变 viewBox，刀版内的所有几何/纹理/图片都在模型坐标系里，无需重建 SVG
function syncViewTransform(){
  const W = Math.max(50, app.Wpx), H = Math.max(50, app.Hpx);
  const k = app.view.w / W, vh = k * H;
  const vx = app.view.cx - app.view.w / 2, vy = app.view.cy - vh / 2;
  els.stage.setAttribute('viewBox', vx.toFixed(3) + ' ' + vy.toFixed(3) + ' ' + app.view.w.toFixed(3) + ' ' + vh.toFixed(3));
}
// 把 <defs>（纹理 pattern / clipPath）与场景内容分开，只有 defs 变化时才替换，
// 避免每次缩放重建 <image href="data:..."> 触发纹理重新解码/栅格化
let _stageDefsEl = null, _stageSceneEl = null, _stageDefsMarkup = '';
function stageLayers(){
  if(!_stageDefsEl || !_stageSceneEl || !els.stage.contains(_stageDefsEl)){
    els.stage.textContent = '';
    _stageDefsEl = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    _stageDefsEl.setAttribute('id', 'bxhDefs');
    _stageSceneEl = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    _stageSceneEl.setAttribute('id', 'bxhScene');
    els.stage.appendChild(_stageDefsEl);
    els.stage.appendChild(_stageSceneEl);
    _stageDefsMarkup = '';
  }
  return { defs: _stageDefsEl, scene: _stageSceneEl };
}
function setStageContent(defsMarkup, sceneMarkup){
  const { defs, scene } = stageLayers();
  if(defsMarkup !== _stageDefsMarkup){ defs.innerHTML = defsMarkup; _stageDefsMarkup = defsMarkup; }
  scene.innerHTML = sceneMarkup;
}
function viewGeom(){
  const W = Math.max(50, app.Wpx), H = Math.max(50, app.Hpx);
  const k = app.view.w / W, vw = app.view.w, vh = k * H;
  return { W:W, H:H, k:k, vx:app.view.cx - vw/2, vy:app.view.cy - vh/2, vw:vw, vh:vh };
}
function rulerStep(k){
  const steps = [1,2,5,10,20,50,100,200,500,1000,2000,5000];
  for(let i=0;i<steps.length;i++) if(steps[i]/k >= 55) return steps[i];
  return steps[steps.length-1];
}
function drawRulers(){
  if(!app.showRuler || !els.rulerH || !els.rulerV) return;
  const g = viewGeom(), step = rulerStep(g.k), minor = step/5;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const hc = els.rulerH, vc = els.rulerV, hh = 18, vw = 18;
  const hw = g.W, vh = g.H;
  if(hc.width !== Math.round(hw*dpr) || hc.height !== Math.round(hh*dpr)){ hc.width = Math.round(hw*dpr); hc.height = Math.round(hh*dpr); }
  if(vc.width !== Math.round(vw*dpr) || vc.height !== Math.round(vh*dpr)){ vc.width = Math.round(vw*dpr); vc.height = Math.round(vh*dpr); }
  const h = hc.getContext('2d'), v = vc.getContext('2d');
  h.setTransform(dpr,0,0,dpr,0,0); v.setTransform(dpr,0,0,dpr,0,0);
  h.clearRect(0,0,hw,hh); v.clearRect(0,0,vw,vh);
  // 标尺 canvas 与 #stage 同原点同尺寸；只用前 18px 画标尺带，避开左上角方块
  h.fillStyle = '#f7f4ee'; h.fillRect(18,0,hw-18,hh);
  v.fillStyle = '#f7f4ee'; v.fillRect(0,18,vw,vh-18);
  h.strokeStyle = '#b8ae9e'; v.strokeStyle = '#b8ae9e';
  h.fillStyle = '#6d6355'; v.fillStyle = '#6d6355';
  h.font = '9px system-ui,sans-serif'; v.font = '9px system-ui,sans-serif';
  h.textBaseline = 'top';
  const isMajor = m => Math.abs(m/step - Math.round(m/step)) < 1e-6;
  let m = Math.ceil(g.vx/minor)*minor;
  for(; m <= g.vx+g.vw+1e-6; m += minor){
    const px = (m-g.vx)/g.k, major = isMajor(m);
    if(px < 18) continue;
    h.beginPath(); h.moveTo(px+0.5, major ? hh-9 : hh-4); h.lineTo(px+0.5, hh); h.stroke();
    if(major) h.fillText(String(Math.round(m)), px+2, 1);
  }
  m = Math.ceil(g.vy/minor)*minor;
  for(; m <= g.vy+g.vh+1e-6; m += minor){
    const py = (m-g.vy)/g.k, major = isMajor(m);
    if(py < 18) continue;
    v.beginPath(); v.moveTo(vw-(major ? 9 : 4), py+0.5); v.lineTo(vw, py+0.5); v.stroke();
    if(major){ v.save(); v.translate(vw-11, py-1); v.rotate(-Math.PI/2); v.fillText(String(Math.round(m)),0,0); v.restore(); }
  }
}
function guideSvg(){
  if(!app.showGuide || !app.guides) return '';
  const g = viewGeom(), k = g.k, f = n => n.toFixed(3);
  let s = '<g id="guideLayer" pointer-events="none">';
  (app.guides.h||[]).forEach((y,i)=>{
    s += '<line data-guide-vis="h:'+i+'" x1="'+f(g.vx)+'" y1="'+f(y)+'" x2="'+f(g.vx+g.vw)+'" y2="'+f(y)+'" stroke="#e07b39" stroke-width="'+f(0.6*k)+'" opacity=".85"/>';
    s += '<line data-guide="h:'+i+'" x1="'+f(g.vx)+'" y1="'+f(y)+'" x2="'+f(g.vx+g.vw)+'" y2="'+f(y)+'" stroke="transparent" stroke-width="'+f(11*k)+'" pointer-events="stroke" style="cursor:ns-resize"/>';
    if(app.guideDrag && app.guideDrag.axis === 'h' && app.guideDrag.idx === i){
      s += '<g class="guide-tip" pointer-events="none" transform="translate('+f(g.vx+g.vw/2)+' '+f(y)+')">'
         + '<rect x="'+f(-24*k)+'" y="'+f(-9*k)+'" width="'+f(48*k)+'" height="'+f(18*k)+'" rx="'+f(4*k)+'" fill="#1c1c1c" opacity="0.92"/>'
         + '<text x="0" y="'+f(0.5*k)+'" font-size="'+f(10.5*k)+'" fill="#fff" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">Y: '+y.toFixed(1)+'</text></g>';
    }
  });
  (app.guides.v||[]).forEach((x,i)=>{
    s += '<line data-guide-vis="v:'+i+'" x1="'+f(x)+'" y1="'+f(g.vy)+'" x2="'+f(x)+'" y2="'+f(g.vy+g.vh)+'" stroke="#e07b39" stroke-width="'+f(0.6*k)+'" opacity=".85"/>';
    s += '<line data-guide="v:'+i+'" x1="'+f(x)+'" y1="'+f(g.vy)+'" x2="'+f(x)+'" y2="'+f(g.vy+g.vh)+'" stroke="transparent" stroke-width="'+f(11*k)+'" pointer-events="stroke" style="cursor:ew-resize"/>';
    if(app.guideDrag && app.guideDrag.axis === 'v' && app.guideDrag.idx === i){
      s += '<g class="guide-tip" pointer-events="none" transform="translate('+f(x)+' '+f(g.vy+g.vh/2)+')">'
         + '<rect x="'+f(-24*k)+'" y="'+f(-9*k)+'" width="'+f(48*k)+'" height="'+f(18*k)+'" rx="'+f(4*k)+'" fill="#1c1c1c" opacity="0.92"/>'
         + '<text x="0" y="'+f(0.5*k)+'" font-size="'+f(10.5*k)+'" fill="#fff" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">X: '+x.toFixed(1)+'</text></g>';
    }
  });
  s += '</g>';
  return s;
}

function render2D(){
  if(app.dxf){ renderDxf2D(); return; }
  if(!app._svgNormDone){ if(normalizeArtSvgSrcs(app.art.byDef)) scheduleSave(); app._svgNormDone = true; }
  const m = app.model; if(!m) return;
  if(migrateStaticTextFloats()){
    updateArtUI();
    if(app.hooks3D && app.hooks3D.refreshArt) app.hooks3D.refreshArt();
    scheduleSave();
  }
  const W = Math.max(50, app.Wpx), H = Math.max(50, app.Hpx);
  const k = app.view.w / W;                       // mm / px
  syncViewTransform();
  const paper = curPaper();
  const surf0 = curSurface();
  const fill = paper.fill, cut = paper.cut, cre = paper.crease;
  syncLegendInk(cut);
  const panelFill = paperPanelFill(paper, surf0);
  const patternDef = (SURF ? SURF.patternSvg(surf0) : '') + paperPatternSvg(paper, surf0);
  const bgHole = '#edeae3';
  const f = n => n.toFixed(3);
  let s = '';

  // 内侧（背面）：整张刀版左右镜像，模拟从盒子里面看
  const mirror = app.art.side === 'back';
  const mx = x => mirror ? (m.bbox.x0 + m.bbox.x1 - x) : x;
  const mpts = pts => pts.map(q => [mx(q[0]), q[1]]);

  // 纸面（底色 / 图片按当前正反面分别绘制）
  const artMap = curArt()[app.art.side] || {};
  let defsMarkup = '<defs>' + patternDef;
  for(const p of m.panels){
    const cid = String(p.id).replace(/[^a-zA-Z0-9_-]/g, '_');
    defsMarkup += '<clipPath id="pclip-' + cid + '"><polygon points="' + ptsStr(mpts(p.pts)) + '"/></clipPath>';
    const fs = faceSurfaceOf(artMap[p.id]);
    if(SURF && (fs.mode === 'texture' || fs.mode === 'image')){
      defsMarkup += SURF.patternSvg(fs, facePatternId(p.id));
    }
  }
  defsMarkup += '</defs>';
  // 最底层出血线（与切线同色，内侧用当前纸色/纹理回填，使出血带也带材质；BL=0 时为空）
  const focusPid = (app.art.sel && m.byId && m.byId[app.art.sel]) ? app.art.sel : null;
  // 单面聚焦模式：其余一切（出血/其它面/挖孔/刀线/浮层/标注/参考线）统一 10% 透明度，
  // 选中面以真实颜色/纹理置顶满不透明显示，仅保留细描边指示当前面，不叠加橙色高光。
  let scene = bleedSvg(m, app.bleed, k, panelFill, mirror, cut);
  const panelSvg = (p, focused) => {
    const d = artMap[p.id];
    const fs = faceSurfaceOf(d);
    const pfill = panelFillOf(p.id, false);
    const pstroke = focused ? '#e06e1b' : (pfill.indexOf('url(') === 0 ? panelFill : pfill);
    const coords = ptsStr(mpts(p.pts));
    let out = '<g data-pid="' + p.id + '">';
    // 单面纹理叠在单面底色之上，透明底纹理不会丢底色
    if(d && d.color && !d.floatId && (fs.mode === 'texture' || fs.mode === 'image')){
      out += '<polygon data-pid="' + p.id + '" points="' + coords + '" fill="' + d.color + '" stroke="none"/>';
    }
    out += '<polygon data-pid="' + p.id + '" points="' + coords + '" fill="' + pfill + '" stroke="' + pstroke + '" stroke-width="' + f((focused ? 1.2 : 0.6) * k) + '"/>';
    out += '</g>';
    return out;
  };
  scene += '<g stroke-linejoin="round">';
  for(const p of m.panels){
    if(p.id === focusPid) continue;
    scene += panelSvg(p, false);
  }
  scene += '</g>';
  // 挖空
  for(const h of m.holes){
    scene += '<polygon pointer-events="none" points="' + ptsStr(mpts(h.pts)) + '" fill="' + bgHole + '" stroke="' + cut + '" stroke-width="' + f(0.6 * k) + '" stroke-linejoin="round"/>';
  }
  // 切线
  const mseg = seg => [mx(seg[0]), seg[1], mx(seg[2]), seg[3]];
  scene += '<path pointer-events="none" d="' + segPath(m.cutSegs.map(mseg)) + '" fill="none" stroke="' + cut + '" stroke-width="' + f(0.6 * k) + '" stroke-linecap="round" stroke-linejoin="round"/>';
  // 压痕线：先铺纯纸色不透明底衬（butt 端点，不侵入切线），再绘显式定长虚线；纹理/图片纸面保留纹理不铺纯色
  const creaseBase = (panelFill && panelFill.indexOf('url(') === 0) ? '' : panelFill;
  if(m._snapCreaseFor !== m.creaseSegs){ m._snapCreaseFor = m.creaseSegs; m._snapCrease = snapCreaseSegs(m.creaseSegs); }
  const crSegs = m._snapCrease;
  if(creaseBase) scene += '<path pointer-events="none" d="' + segPath(crSegs.map(mseg)) + '" fill="none" stroke="' + creaseBase + '" stroke-width="' + f(2 * k) + '" stroke-linecap="butt"/>';
  scene += '<path pointer-events="none" d="' + segPath(creaseDashSegs(crSegs, 8 * k, 6 * k).map(mseg)) + '" fill="none" stroke="' + cre + '" stroke-width="' + f(1 * k) + '" stroke-linecap="butt" opacity="0.95"/>';
  // 图片素材浮在所有面之上：不套单面 clip、不被其他面遮挡，同一浮层只绘制一次，可跨多个面
  scene += '<g id="artImageLayer">';
  const floatList = floatLayersOf(app.art.side);
  for(const it of floatList){
    // 内侧视图刀版镜像，但文字始终正向可读，不随刀版左右翻转
    const fmirror = mirror && !it.isText;
    const icx = mx(it.cx), irot = fmirror ? -(it.rot || 0) : (it.rot || 0);
    const fx = (fmirror ? -1 : 1) * (it.flipH ? -1 : 1), fy = it.flipV ? -1 : 1;
    const op = it.opacity != null ? it.opacity : 1;
    // 浮层命中改由 hitFloatAtModel 按 z 与面积判定，避免透明大图的 pointer-events="all" 矩形吞掉小元素点击
    scene += '<image href="' + (it.srcRaw || it.src) + '" data-float="' + escapeHtml(it.key) + '" opacity="' + f(op) + '" x="' + f(-it.dw / 2) + '" y="' + f(-it.dh / 2) + '" width="' + f(it.dw) + '" height="' + f(it.dh) + '" preserveAspectRatio="none" transform="translate(' + f(icx) + ' ' + f(it.cy) + ') rotate(' + f(irot) + ') scale(' + fx + ' ' + fy + ')" pointer-events="none" style="cursor:default"/>';
  }
  scene += '</g>';
  // 浮层元素控制点：文字仅左右两侧各 2 个控制点（左右拖拽等比缩放，不变形）；图片为四角等比、上下调高、左右调宽 + 下方旋转手柄
  if(app.art.selFloat){
    const ref = getFloatRef(app.art.selFloat, m, artMap);
    if(ref && !(curArt()[app.art.side].lockedFloats && curArt()[app.art.side].lockedFloats[app.art.selFloat])){
      const g = decoGeom(ref.p, ref.d);
      const fid = escapeHtml(app.art.selFloat);
      const isTextFloat = !!(ref.d.text || ref.d.isText);
      const fmirror = mirror && !isTextFloat;
      const icx = mx(g.cx), irot = fmirror ? -(ref.d.rot || 0) : (ref.d.rot || 0);
      const hw = g.dw / 2, hh = g.dh / 2, rS = 4.2 * k, lwS = 1.8 * k;
      const hs = isTextFloat ? [
        ['tw', -hw, -hh, 'ew-resize', 'ew-resize'],
        ['bw', -hw, hh, 'ew-resize', 'ew-resize'],
        ['te', hw, -hh, 'ew-resize', 'ew-resize'],
        ['be', hw, hh, 'ew-resize', 'ew-resize']
      ] : [
        ['nw', -hw, -hh, 'nwse-resize', 'nesw-resize'],
        ['n', 0, -hh, 'ns-resize', 'ns-resize'],
        ['ne', hw, -hh, 'nesw-resize', 'nwse-resize'],
        ['e', hw, 0, 'ew-resize', 'ew-resize'],
        ['se', hw, hh, 'nwse-resize', 'nesw-resize'],
        ['s', 0, hh, 'ns-resize', 'ns-resize'],
        ['sw', -hw, hh, 'nesw-resize', 'nwse-resize'],
        ['w', -hw, 0, 'ew-resize', 'ew-resize']
      ];
      scene += '<g id="floatSel" transform="translate(' + f(icx) + ' ' + f(g.cy) + ') rotate(' + f(irot) + ')' + (fmirror ? ' scale(-1 1)' : '') + '">';
      scene += '<rect x="' + f(-hw) + '" y="' + f(-hh) + '" width="' + f(g.dw) + '" height="' + f(g.dh) + '" fill="rgba(0,0,0,0)" stroke="#f07d1a" stroke-width="' + f(lwS) + '" data-act="fmove" data-float="' + fid + '" pointer-events="all" style="cursor:default"/>';
      hs.forEach(([h, x, y, cur, curM]) => {
        scene += '<rect x="' + f(x-rS) + '" y="' + f(y-rS) + '" width="' + f(2*rS) + '" height="' + f(2*rS) + '" rx="' + f(0.8*k) + '" fill="#f07d1a" stroke="#fff" stroke-width="' + f(0.8*k) + '" data-act="fscale" data-handle="' + h + '" data-float="' + fid + '" pointer-events="all" style="cursor:' + (fmirror ? curM : cur) + '"/>';
      });
      const ry = hh + 20 * k;
      scene += '<line x1="0" y1="' + f(hh) + '" x2="0" y2="' + f(ry - 8*k) + '" stroke="#f07d1a" stroke-width="' + f(lwS) + '" pointer-events="none"/>';
      scene += '<circle cx="0" cy="' + f(ry) + '" r="' + f(8*k) + '" fill="#f07d1a" stroke="#fff" stroke-width="' + f(1.2*k) + '" data-act="frotate" data-float="' + fid + '" pointer-events="all" style="cursor:grab"/>';
      scene += '<text x="0" y="' + f(ry + 3.4*k) + '" text-anchor="middle" font-size="' + f(11*k) + '" fill="#fff" pointer-events="none">↻</text>';
      scene += '</g>';
    }
  }

  // 标注
  if(app.showAnno){
    const bb = m.bbox, off = 17 * k, fs = 11.5 * k, lw = 0.6 * k;
    scene += '<g id="annoLayer" pointer-events="none" font-family="\'Noto Sans SC\',\'PingFang SC\',\'Microsoft YaHei\',sans-serif" fill="' + cut + '" opacity="0.66">';
    /* 画布不显示各面名称（面名标签已隐藏，展开尺寸标注保留） */
    // 顶部：展开宽
    const yT = bb.y0 - off, xm = (bb.x0 + bb.x1) / 2;
    scene += '<path d="M' + f(bb.x0) + ' ' + f(yT) + 'H' + f(bb.x1) + 'M' + f(bb.x0) + ' ' + f(yT - 4 * k) + 'V' + f(yT + 4 * k) + 'M' + f(bb.x1) + ' ' + f(yT - 4 * k) + 'V' + f(yT + 4 * k) + '" stroke="' + cut + '" stroke-width="' + f(lw) + '" fill="none" opacity="0.55"/>';
    scene += '<text class="anno-dim" x="' + f(xm) + '" y="' + f(yT - 9 * k) + '" font-size="' + f(fs) + '" font-weight="600" fill="#5a5147" text-anchor="middle" paint-order="stroke" stroke="#edeae3" stroke-width="' + f(4 * k) + '" stroke-linejoin="round">展开宽 ' + Math.round(bb.w) + ' mm</text>';
    // 左侧：展开高
    const xL = bb.x0 - off, ym = (bb.y0 + bb.y1) / 2;
    scene += '<path d="M' + f(xL) + ' ' + f(bb.y0) + 'V' + f(bb.y1) + 'M' + f(xL - 4 * k) + ' ' + f(bb.y0) + 'H' + f(xL + 4 * k) + 'M' + f(xL - 4 * k) + ' ' + f(bb.y1) + 'H' + f(xL + 4 * k) + '" stroke="' + cut + '" stroke-width="' + f(lw) + '" fill="none" opacity="0.55"/>';
    scene += '<text class="anno-dim" x="' + f(xL - 9 * k) + '" y="' + f(ym) + '" font-size="' + f(fs) + '" font-weight="600" fill="#5a5147" text-anchor="middle" transform="rotate(-90 ' + f(xL - 9 * k) + ' ' + f(ym) + ')" paint-order="stroke" stroke="#edeae3" stroke-width="' + f(4 * k) + '" stroke-linejoin="round">展开高 ' + Math.round(bb.h) + ' mm</text>';
    scene += '</g>';
  }
  // 选中面板时仅保留高亮填充，不再叠加额外边框颜色；旧式单面 deco 编辑框仍按需显示
  const selP = !app.art.selFloat && app.art.sel && m.byId ? m.byId[app.art.sel] : null;
  const selD = selP ? artMap[selP.id] : null;
  if(selP && selD && selD.src && !selD.floatId){
    const lwS = 1.8 * k, rS = 7 * k;
    scene += '<g id="artSel">';
    const g = decoGeom(selP, selD);
    const icx = mx(g.cx), irot = mirror ? -(selD.rot || 0) : (selD.rot || 0);
    scene += '<g transform="translate(' + f(icx) + ' ' + f(g.cy) + ') rotate(' + f(irot) + ')' + (mirror ? ' scale(-1 1)' : '') + '">';
    scene += '<rect x="' + f(-g.dw / 2) + '" y="' + f(-g.dh / 2) + '" width="' + f(g.dw) + '" height="' + f(g.dh) + '" fill="rgba(0,0,0,0)" stroke="#d2732b" stroke-width="' + f(lwS) + '" stroke-dasharray="' + f(4 * k) + ' ' + f(3 * k) + '" data-act="move" data-pid="' + selP.id + '" pointer-events="all" style="cursor:default"/>';
    scene += '<line x1="0" y1="' + f(-g.dh / 2) + '" x2="0" y2="' + f(-g.dh / 2 - 16 * k) + '" stroke="#d2732b" stroke-width="' + f(lwS) + '" pointer-events="none"/>';
    scene += '<circle cx="0" cy="' + f(-g.dh / 2 - 16 * k) + '" r="' + f(rS) + '" fill="#fff" stroke="#d2732b" stroke-width="' + f(lwS) + '" data-act="rotate" data-pid="' + selP.id + '" pointer-events="all" style="cursor:grab"/>';
    scene += '<rect x="' + f(g.dw / 2 - rS) + '" y="' + f(g.dh / 2 - rS) + '" width="' + f(2 * rS) + '" height="' + f(2 * rS) + '" rx="' + f(1.5 * k) + '" fill="#fff" stroke="#d2732b" stroke-width="' + f(lwS) + '" data-act="scale" data-pid="' + selP.id + '" pointer-events="all" style="cursor:nwse-resize"/>';
    scene += '</g>';
    scene += '</g>';
  }
  scene += guideSvg();
  scene += selectionSvg(m, artMap, mirror, k);
  s += focusPid
    ? '<g id="bxhFocusDim" opacity="0.1">' + scene + '</g><g id="bxhFocusFace" stroke-linejoin="round">' + panelSvg(m.byId[focusPid], true) + '</g>'
    : scene;
  setStageContent(defsMarkup, s);
  updateInfo();
  renderMiniMap();
  drawRulers();
}

/* 区域选择：右下角迷你刀版，点面即可选中（与主画布双向同步） */
let _miniKey = '';
function renderMiniMap(){
  if(!els.miniStage) return;
  const m = app.model;
  const faceSig = m && !app.dxf ? Object.keys(curArt()[app.art.side] || {}).map(pid => {
    const d = curArt()[app.art.side][pid];
    return pid + ':' + (d.color || '') + ':' + (d.surface ? (d.surface.mode + (d.surface.texture || d.surface.dataSrc || '')) : '');
  }).join(',') : '';
  const key = m && !app.dxf ? [m, app.art.side, app.art.sel, app.art.hoverPid, faceSig].join('|') : 'none';
  if(key === _miniKey) return;
  _miniKey = key;
  if(!m || app.dxf){ els.miniStage.innerHTML = ''; return; }
  const bb = m.bbox || { x0: 0, y0: 0, x1: 1, y1: 1 };
  const pad = Math.max(4, (bb.w || bb.x1 - bb.x0) * 0.02);
  const mw = (bb.x1 - bb.x0) + pad * 2, mh = (bb.y1 - bb.y0) + pad * 2;
  els.miniStage.setAttribute('viewBox', (bb.x0 - pad).toFixed(2) + ' ' + (bb.y0 - pad).toFixed(2) + ' ' + mw.toFixed(2) + ' ' + mh.toFixed(2));
  const mr = els.miniStage.getBoundingClientRect();
  const km = Math.min((mr.width || mw) / mw, (mr.height || mh) / mh) || 1;
  const mirror = app.art.side === 'back';
  const mx = x => mirror ? (bb.x0 + bb.x1 - x) : x;
  const mpts = pts => pts.map(q => [mx(q[0]), q[1]]);
  const f = n => n.toFixed(2);
  let s = '';
  const artMap = curArt()[app.art.side] || {};
  for(const p of m.panels){
    const isSel = app.art.sel === p.id;
    const isHover = !app.art.sel && app.art.hoverPid === p.id;
    const d = artMap[p.id], fs = faceSurfaceOf(d);
    const base = (fs.mode === 'texture' || fs.mode === 'image') ? '#f1e2c8' : ((d && d.color && !d.floatId) ? d.color : '#efece6');
    const fill = isHover ? '#f6c39a' : base;
    const stroke = isSel ? '#e06e1b' : (isHover ? '#d2732b' : '#b9b2a6');
    s += '<polygon data-pid="' + p.id + '" class="' + (isSel ? 'is-sel' : '') + '" points="' + ptsStr(mpts(p.pts)) + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + f((isSel ? 1.6 : 0.6) * km) + '" stroke-linejoin="round"><title>' + escapeHtml(panelLabel(p)) + '（双击单独设置颜色/纹理）</title></polygon>';
  }
  els.miniStage.innerHTML = s;
  if(els.mmOuter) els.mmOuter.classList.toggle('active', !mirror);
  if(els.mmInner) els.mmInner.classList.toggle('active', mirror);
  if(els.mmModelId || els.headBoxIdVal){
    const d = (window.__BXH_DATA__ && window.__BXH_DATA__.design) || {};
    const boxId = (m.box && m.box.id) ? m.box.id : (d.box && d.box.id) || '—';
    if(els.mmModelId) els.mmModelId.textContent = boxId;
    syncHeadIds(boxId);
  }
}
/* 设计稿 ID（URL ?id= 优先，单设计内联页回退 design.meta.design_id）与盒型 ID 分开显示 */
function currentDesignId(){
  const d = (window.__BXH_DATA__ && window.__BXH_DATA__.design) || {};
  let id = '';
  try { id = decodeURIComponent(new URLSearchParams(location.search).get('id') || '').trim(); } catch(_){}
  return id || String((d.meta && d.meta.design_id) || '').trim() || '—';
}
function syncHeadIds(boxId){
  const designId = currentDesignId();
  const d = (window.__BXH_DATA__ && window.__BXH_DATA__.design) || {};
  const bid = boxId || (d.box && d.box.id) || '—';
  if(els.headBoxIdVal) els.headBoxIdVal.textContent = designId;
  if(els.headTypeId) els.headTypeId.textContent = bid && bid !== '—' ? '盒型 ' + bid : '';
  if(els.headBoxId){
    const name = (BOX_BY_ID[bid] || {}).name || (d.box && d.box.name) || '';
    els.headBoxId.title = '设计稿 ID：' + designId + '\n盒型 ID：' + bid + (name ? '（' + name + '）' : '');
  }
}
/* 浏览器标签标题带设计名 + 当前尺寸 + 设计稿 ID，多个同类型标签一眼可分 */
function updatePageTitle(){
  const d = (window.__BXH_DATA__ && window.__BXH_DATA__.design) || {};
  const boxId = (d.box && d.box.id) || '';
  const boxName = (d.box && d.box.name) || (BOX_BY_ID[boxId] || {}).name || '';
  const designName = String((d.meta && d.meta.title) || boxName || '未命名设计').trim();
  const p = (app.params && app.params[app.defId]) || (d.box && d.box.params) || {};
  const fmt = v => Number(v) > 0 ? String(Number(Number(v).toFixed(1))) : '';
  const dims = ['L','W','H'].map(k => fmt(p[k]));
  const size = dims.every(Boolean) ? dims.join('×') + ' mm' : '';
  const typePart = boxName && boxName !== designName && !designName.includes(boxName) ? '（' + boxName + '）' : '';
  const id = currentDesignId();
  const parts = ['盒子工坊-' + designName + typePart];
  if(size) parts.push(size);
  if(id && id !== '—') parts.push(id);
  document.title = parts.join(' · ');
}

/* 区域选择悬浮高亮：只更新面填充，不重建画布，避免闪烁和打断元素编辑。
   单面聚焦模式下不叠加高光，选中面始终显示真实颜色/纹理，其余部分保持 10% 透明度。 */
function setHoverPanel(pid){
  if(app.dxf || !app.model) pid = null;
  if(pid && !app.model.byId[pid]) pid = null;
  if(app.art.hoverPid === pid) return;
  app.art.hoverPid = pid;
  const focus = app.art.sel;
  const baseFill = panelFillOf('', false);
  if(els.stage){
    els.stage.querySelectorAll('polygon[data-pid]').forEach(el => {
      if(el.getAttribute('stroke') === 'none') return;
      const id = el.getAttribute('data-pid');
      const on = !focus && app.art.hoverPid === id;
      const fill = panelFillOf(id, on);
      el.setAttribute('fill', fill);
      if(focus && id === focus) el.setAttribute('stroke', '#e06e1b');
      else if(fill.indexOf('url(') !== 0) el.setAttribute('stroke', fill);
      else el.setAttribute('stroke', baseFill);
    });
  }
  if(els.miniStage){
    const artMap = curArt()[app.art.side] || {};
    els.miniStage.querySelectorAll('polygon[data-pid]').forEach(el => {
      const id = el.getAttribute('data-pid');
      const isSel = focus === id, on = !focus && app.art.hoverPid === id;
      const d = artMap[id], fs = faceSurfaceOf(d);
      const base = (fs.mode === 'texture' || fs.mode === 'image') ? '#f1e2c8' : ((d && d.color && !d.floatId) ? d.color : '#efece6');
      el.setAttribute('fill', on ? '#f6c39a' : base);
      el.setAttribute('stroke', isSel ? '#e06e1b' : (on ? '#d2732b' : '#b9b2a6'));
    });
  }
  if(els.mmSelName){
    const p = pid ? app.model.byId[pid] : (app.art.sel && app.model.byId[app.art.sel]);
    els.mmSelName.textContent = p ? panelLabel(p) : '未选择面';
    els.mmSelName.classList.toggle('sel', !!p);
  }
}

function curBBox(){
  if(app.dxf) return { x0: app.dxf.bbox.x0, x1: app.dxf.bbox.x1, y0: app.dxf.bbox.y0, y1: app.dxf.bbox.y1, w: app.dxf.bbox.w, h: app.dxf.bbox.h };
  return app.model.bbox;
}
function updateInfo(){
  updatePageTitle();
  const zoomPct = Math.round((app.Wpx / app.view.w) / (96 / 25.4) * 100);  // 1mm = 96/25.4 CSS px，实际大小 = 100%
  if(els.zoomPctVal) els.zoomPctVal.textContent = zoomPct + '%';
  const item = (label, val) => '<span class="hm-item">' + label + (val ? '<b>' + val + '</b>' : '') + '</span>';
  if(app.dxf){
    if(els.headMeta) els.headMeta.innerHTML = item('展开 ', app.dxf.bbox.w.toFixed(1) + ' × ' + app.dxf.bbox.h.toFixed(1) + ' mm');
    return;
  }
  const m = app.model; if(!m) return;
  if(els.headMeta) els.headMeta.innerHTML = item('展开 ', Math.round(m.bbox.w) + ' × ' + Math.round(m.bbox.h) + ' mm');
  syncSizeMatView();
}

/* ------------------------------ 视图控制 ------------------------------ */
function fitView(){
  if(!app.dxf && !app.model) return;
  const bb = curBBox();
  const W = Math.max(50, app.Wpx), H = Math.max(50, app.Hpx);
  app.view.cx = (bb.x0 + bb.x1) / 2;
  app.view.cy = (bb.y0 + bb.y1) / 2;
  const needW = Math.max((bb.w + 110) * 1.1, (bb.h + 110) * 1.1 * W / H);
  app.view.w = needW;
  app.fitW = needW;
  render2D();
}
function zoomAt(clientX, clientY, factor){
  const r = els.stage.getBoundingClientRect();
  const px = clientX - r.left, py = clientY - r.top;
  const k = app.view.w / app.Wpx;
  const mx = app.view.cx + (px - app.Wpx / 2) * k;
  const my = app.view.cy + (py - app.Hpx / 2) * k;
  const minW = 45, maxW = Math.max(6000, curBBox().w * 4 + 400);
  const nw = clamp(app.view.w / factor, minW, maxW);
  const k2 = nw / app.Wpx;
  app.view.cx = mx - (px - app.Wpx / 2) * k2;
  app.view.cy = my - (py - app.Hpx / 2) * k2;
  app.view.w = nw;
  app.fitted = false;
  render2D();
}

/* ------------------------------ 汇总信息 ------------------------------ */
function renderDxfSummary(){
  const m = app.dxf; if(!m) return;
  // 从文件标注中读取内尺寸 / 纸厚 / 材质（没有就留空）
  const triples = [];
  for(const t of m.notes){
    const re = /([\d.]+)\s*\(L\)\s*[X×]\s*([\d.]+)\s*\(W\)\s*[X×]\s*([\d.]+)\s*\(H\)/gi;
    let r; while((r = re.exec(t))) triples.push(r[1] + ' × ' + r[2] + ' × ' + r[3] + ' mm');
  }
  let thick = '';
  for(const t of m.notes){ const r = /^([\d.]+)\s*mm$/i.exec(t.trim()); if(r){ thick = r[1] + ' mm'; break; } }
  const inner = triples[1] || triples[0] || '—';
  els.summary.innerHTML =
    '<div class="row"><span>文件标注内尺寸</span><b>' + inner + '</b></div>' +
    (thick ? '<div class="row"><span>文件标注纸厚</span><b>' + thick + '</b></div>' : '') +
    '<div class="row"><span>实际展开尺寸</span><b>' + m.bbox.w.toFixed(1) + ' × ' + m.bbox.h.toFixed(1) + ' mm</b></div>' +
    '<div class="row"><span>文件来源</span><b>' + m.fileName + '</b></div>' +
    '<div class="row"><span>刀线统计</span><b>切' + m.cuts + ' · 压' + m.folds + ' · 弧' + m.arcs + (m.ellipses ? ' · 椭圆' + m.ellipses : '') + '</b></div>' +
    '<div class="note">当前显示的是包装设计编辑器导出的原始刀版数据（切线 / 压痕线 / 圆弧均按文件坐标 1:1 绘制，未做二次近似）；文件已包含真实的纸厚补偿与拐角让位细节。点击左侧任意盒型或修改右侧参数即可回到内置参数化盒型；导入刀版的 3D 折叠将在结构映射完成后接入。</div>';
}
function renderSummary(){
  if(app.dxf){ renderDxfSummary(); return; }
  const m = app.model, v = curVals();
  const mat = curMat();
  const t = +v.t;
  const dimVal = v.L + ' × ' + v.W + ' × ' + v.H + ' mm';
  els.summary.innerHTML =
    '<div class="row"><span>展开尺寸</span><b>' + Math.round(m.bbox.w) + ' × ' + Math.round(m.bbox.h) + ' mm</b></div>' +
    '<div class="row"><span>净用纸面积</span><b>' + (m.netArea / 1e6).toFixed(3) + ' ㎡</b></div>' +
    '<div class="row"><span>成型尺寸</span><b>' + dimVal + '</b></div>' +
    '<div class="row"><span>结构统计</span><b>' + ((m.panels || []).length) + ' 面 · ' + ((m.creases || []).length) + ' 折痕' + ((m.holes || []).length ? ' · ' + m.holes.length + ' 孔' : '') + '</b></div>' +
    '<div class="row"><span>纸厚 / 材质</span><b>' + t.toFixed(1) + ' mm · ' + (mat ? mat.name : '—') + '</b></div>' +
    '<div class="note">长宽高与纸厚由服务端盒型公式统一计算，刀版包含纸厚补偿与压痕折叠数据；3D 按纸厚把每块面板拉伸成真实厚度板材。量产前请结合材质、楞向与打样核对。</div>';
}

/* ------------------------------ 服务端刀版：提交 / 应用 / 草稿状态 ------------------------------ */
function setBusy(b){
  app.busy = !!b;
  if(els.btnApply){
    els.btnApply.disabled = !!b;
    els.btnApply.textContent = b ? '计算中…' : '生成刀版';
    els.btnApply.classList.toggle('busy', !!b);
  }
}
function setDirty(d){
  app.dirty = !!d;
  if(els.dirtyTip) els.dirtyTip.textContent = app.dirty ? '参数已修改，点「生成刀版」生效' : (app.model ? '已是最新刀版' : '');
  if(els.btnApply) els.btnApply.classList.toggle('dirty', app.dirty);
  if(app.dirty) scheduleSave();   // 参数草稿也自动保存
}
function showBanner(kind, msg, withRetry){
  if(!els.apiBanner) return;
  if(!kind || !msg){ els.apiBanner.className = 'api-banner'; els.apiBanner.innerHTML = ''; return; }
  els.apiBanner.className = 'api-banner show ' + kind;
  els.apiBanner.innerHTML = '';
  const span = document.createElement('span'); span.textContent = msg; els.apiBanner.appendChild(span);
  if(kind === 'error' && withRetry){
    const b = document.createElement('button'); b.type = 'button'; b.textContent = '刷新重试';
    b.addEventListener('click', () => location.reload());
    els.apiBanner.appendChild(b);
  }
}

// 与服务端 limits / 计算服务一致：最小边 ≤30→0.5、≤80→3、≤115→4、更大→5，并受盒型纸厚上限约束
function tierMaxOf(def, v){
  const tlim = (def.params && def.params.t) || {};
  const hard = Number(tlim.max);
  const hardMax = Number.isFinite(hard) ? hard : 5;
  const m = Math.min(+v.L, +v.W, +v.H);
  const tier = !Number.isFinite(m) ? hardMax : (m <= 30 ? 0.5 : m <= 80 ? 3 : m <= 115 ? 4 : 5);
  return Math.min(hardMax, tier);
}
// 统一极限值处理：各参数 min/max、W ≤ wRule×L、纸厚随尺寸档上限
function clampSizeParams(def, v){
  const out = {}, notes = [];
  const ps = def.params || {};
  for(const k of ['L','W','H','t']){
    const pd = ps[k]; if(!pd) continue;
    let val = (v[k] == null || v[k] === '') ? pd.def : +v[k];
    if(!isFinite(val)) val = pd.def;
    const c = clamp(val, pd.min, pd.max);
    if(Math.abs(c - val) > 1e-9) notes.push(k + ' 压到 ' + pd.min + '~' + pd.max + ' 边界 ' + c + ' mm');
    out[k] = c;
  }
  const wr = Number(def.limits && def.limits.wRule);
  if(Number.isFinite(wr) && wr > 0 && ps.W){
    const wmax = Math.max(ps.W.min, Math.floor(wr * out.L * 100) / 100);
    if(out.W > wmax + 1e-9){ notes.push('宽 W 按 ' + wr + '×长 压到 ' + wmax + ' mm'); out.W = wmax; }
  }
  if(ps.t){
    const hi = Math.min(ps.t.max, tierMaxOf(def, out));
    if(out.t > hi + 1e-9){ out.t = +hi.toFixed(2); notes.push('纸厚 t 按当前尺寸档上限压到 ' + hi + ' mm'); }
  }
  return { params:out, notes:notes };
}
// 把草稿参数整理成发给服务端的 payload；NX 未手动改过时不传，让服务端按纸厚自动联动
function buildPayload(def, v){
  const cr = clampSizeParams(def, v);
  const payload = {};
  for(const k in def.params){
    const pd = def.params[k];
    let val = (v[k] == null || v[k] === '') ? pd.def : +v[k];
    if(!isFinite(val)) val = pd.def;
    val = clamp(val, pd.min, pd.max);
    if(['L','W','H','t'].indexOf(k) >= 0) val = cr.params[k];
    payload[k] = val;
  }
  if(def.params.NX && def.params.NX.auto && !v.__nxManual) delete payload.NX;
  return payload;
}
function payloadKey(defId, payload){
  return defId + '|' + Object.keys(payload).sort().map(k => k + '=' + (+payload[k]).toFixed(4)).join(',');
}
function mergeServerParams(def, v, sp){
  if(!sp) return;
  for(const k in def.params){ if(sp[k] != null) v[k] = sp[k]; }
}

// 服务端投影会把压痕边同时计入 cutSegs；剔除完全重合及共线部分重叠的切线（含折线微倾 / 端点吸附偏差），
// 避免压痕虚线上叠着切线实线变成灰底 / 黑白交替的脏虚线
function stripCreaseCuts(m){
  if(!m || !Array.isArray(m.cutSegs) || !Array.isArray(m.creaseSegs) || !m.creaseSegs.length) return m;
  const eps = 0.01, tol = 0.85, angTol = 0.03;
  const cr = m.creaseSegs.filter(e => Math.hypot(e[2] - e[0], e[3] - e[1]) > eps);
  const out = [];
  for(const c of m.cutSegs){
    const dx = c[2] - c[0], dy = c[3] - c[1], len = Math.hypot(dx, dy);
    if(len <= eps) continue;
    const ux = dx / len, uy = dy / len, spans = [];
    for(const e of cr){
      const cdx = e[2] - e[0], cdy = e[3] - e[1], clen = Math.hypot(cdx, cdy);
      if(clen <= eps) continue;
      const eux = cdx / clen, euy = cdy / clen;
      if(Math.abs(ux * euy - uy * eux) > angTol) continue;
      const t1 = (e[0] - c[0]) * ux + (e[1] - c[1]) * uy;
      const t2 = (e[2] - c[0]) * ux + (e[3] - c[1]) * uy;
      const a = Math.max(0, Math.min(t1, t2)), b = Math.min(len, Math.max(t1, t2));
      if(b - a <= 1.0) continue;
      // 按重叠区间内两点到折线直线的垂距判定，避免折线微倾时整段漏裁
      const n1 = Math.abs((c[0] + ux * a - e[0]) * (-euy) + (c[1] + uy * a - e[1]) * eux);
      const n2 = Math.abs((c[0] + ux * b - e[0]) * (-euy) + (c[1] + uy * b - e[1]) * eux);
      if(Math.max(n1, n2) > tol) continue;
      spans.push([a - 0.12, b + 0.12]);
    }
    if(!spans.length){ out.push(c); continue; }
    spans.sort((p, q) => p[0] - q[0]);
    const mg = [spans[0].slice()];
    for(let i = 1; i < spans.length; i++){
      const last = mg[mg.length - 1];
      if(spans[i][0] <= last[1]) last[1] = Math.max(last[1], spans[i][1]);
      else mg.push(spans[i].slice());
    }
    let cur = 0;
    for(const sp of mg){
      if(sp[0] - cur > 0.25) out.push([c[0] + ux * cur, c[1] + uy * cur, c[0] + ux * sp[0], c[1] + uy * sp[0]]);
      cur = Math.max(cur, sp[1]);
    }
    if(len - cur > 0.25) out.push([c[0] + ux * cur, c[1] + uy * cur, c[2], c[3]]);
  }
  m.cutSegs = out;
  return m;
}

// 把服务端返回的刀版数据装到页面：补 byId / def，退出 DXF 预览，刷新 2D / 3D / 汇总
let textFontsRefreshed = false;
function applyModel(data, def, opts){
  stripCreaseCuts(data);
  if(app.dxf){
    app.dxf = null;
    els.card3d.classList.remove('dxf-mode');
    els.cv3d.style.display = '';
    if(window.__BOX3D && window.__BOX3D.THREE) els.c3dFallback.style.display = 'none';
    els.dimInputs.style.opacity = ''; els.dimInputs.style.pointerEvents = '';
    els.advInputs.style.opacity = ''; els.advInputs.style.pointerEvents = '';
    els.tRange.disabled = false; els.matSel.disabled = false;
  }
  if(!data.byId){
    const byId = {};
    for(const p of data.panels) byId[p.id] = p;
    data.byId = byId;
  }
  // v2 生产数据的真实折角与阶段时序（由 requestModel 附带，失败时沿用 v1 默认 90°）
  if(data._v2fold && window.__BXH__ && window.__BXH__.attachFoldAnim){
    window.__BXH__.attachFoldAnim(data, data._v2fold);
  }
  data.def = def;
  app.model = data;
  if(app.art.sel && !app.model.byId[app.art.sel]) app.art.sel = null;
  // 纸色由注入垫片在 dieline 请求时按结构材质确定（晚于 initApp 的首次 renderSwatches），
  // 这里补一次色卡高亮同步，保证「选了瓦楞纸」时高亮/2D/3D 一致。
  if(typeof renderSwatches === 'function') renderSwatches();
  if(opts && opts.fit){ app.fitted = true; fitView(); } else render2D();
  renderSummary();
  updateArtUI();
  if(app.hooks3D.rebuild) app.hooks3D.rebuild(app.model, app.foldP);
  if(!textFontsRefreshed){ textFontsRefreshed = true; refreshAllTextFonts(); }
}

let reqSeq = 0, reqAbort = null;
async function requestModel(opts){
  opts = opts || {};
  const def = curDef(); if(!def) return;
  const v = curVals();
  const payload = buildPayload(def, v);
  const key = payloadKey(def.id, payload) + '|bl=' + app.bleed;
  const seq = ++reqSeq;
  if(reqAbort){ try{ reqAbort.abort(); }catch(_){} reqAbort = null; }
  setBusy(false);       // 上一次请求若被取消，先恢复按钮状态（缓存命中时不会再置忙）

  // 同一盒型 + 同一组参数直接复用上次结果
  const cached = app.cache[key];
  if(cached){
    mergeServerParams(def, v, cached.params);
    syncTUI();
    showBanner(null);
    applyModel(cached, def, opts);
    setDirty(false);
    return;
  }

  const ctrl = new AbortController();
  reqAbort = ctrl;
  setBusy(true);
  showBanner('loading', '正在计算刀版…');
  try {
    const data = await apiRequest('/api/dieline', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ box: def.id, params: payload }),
      signal: ctrl.signal
    });
    if(seq !== reqSeq || app.defId !== def.id) return;
    // 轻量对齐 v2 生产数据：额外取 fold.anim / fold.stages，按折痕投影到 v1 铰链
    try {
      const mcur = curMat();
      const v2 = await apiRequest('/api/v2/dieline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: def.id, L: payload.L, W: payload.W, H: payload.H, t: payload.t, materialCode: mcur && mcur.code, bleed: app.bleed }),
        signal: ctrl.signal
      });
      if(v2 && v2.fold) data._v2fold = v2.fold;
      if(v2 && v2.params) data._v2params = v2.params;
      if(v2 && v2.sizeBasis) data._v2sizeBasis = v2.sizeBasis;
      if(v2 && Array.isArray(v2.faces)) data._bleedFaces = v2.faces;
    } catch(_){ /* v2 不可用时沿用 v1 默认 90°，不影响主流程 */ }
    if(seq !== reqSeq || app.defId !== def.id) return;
    app.cache[key] = data;
    mergeServerParams(def, v, data.params);
    if(data.warnings && data.warnings.length) toast(data.warnings[0].message);
    applyModel(data, def, opts);
    const curKey = payloadKey(def.id, buildPayload(def, v));
    if(curKey === key){ syncTUI(); setDirty(false); }
    else { syncSliderUI(); setDirty(true); }   // 请求期间又改了参数：保留草稿，等下一次提交
    showBanner(null);
  } catch(err){
    if(err && err.name === 'AbortError') return;
    if(seq !== reqSeq) return;
    const msg = (err && err.message) ? err.message : String(err);
    showBanner('error', '刀版计算失败：' + msg);
    setDirty(true);
    toast('计算失败：' + msg);
  } finally {
    if(seq === reqSeq){
      setBusy(false);
      if(reqAbort === ctrl) reqAbort = null;
    }
  }
}

// 点「生成刀版」/ 回车：把草稿夹到允许范围后统一提交
function applyDraft(){
  const def = curDef(); if(!def) return;
  const v = curVals();
  const cr = clampSizeParams(def, v);
  for(const k in def.params){
    const pd = def.params[k];
    let val = (v[k] == null || v[k] === '') ? pd.def : +v[k];
    if(!isFinite(val)) val = pd.def;
    v[k] = clamp(val, pd.min, pd.max);
    if(['L','W','H','t'].indexOf(k) >= 0) v[k] = cr.params[k];
  }
  syncInputsUI();
  setDirty(true);
  requestModel({ fit: false });
}

/* ------------------------------ 参数面板 ------------------------------ */
// 只刷新纸厚滑块 / 材质下拉 / 厚度数值
function syncSliderUI(){
  const v = curVals(); if(!v) return;
  const mat = curMat();
  app.fluteRows = fluteRowsOf(+v.t, mat);
  els.tRange.value = v.t;
  els.tVal.textContent = (+v.t).toFixed(1) + ' mm';
  els.matSel.value = mat ? String(MATERIALS.indexOf(mat)) : String(MATERIALS.length - 1);
}
// 把草稿值写回所有输入框（不改变修改状态）
function syncInputsUI(){
  const v = curVals(); if(!v) return;
  els.dimInputs.querySelectorAll('input[data-key]').forEach(inp => { const k = inp.dataset.key; if(v[k] != null) inp.value = v[k]; });
  els.advInputs.querySelectorAll('input[data-key]').forEach(inp => { const k = inp.dataset.key; if(v[k] != null) inp.value = v[k]; });
}
function syncTUI(){
  syncSliderUI();
  syncInputsUI();
  syncSizeMatView();
}
/* 尺寸/材质文本卡片：随当前参数、材质、纸色实时刷新 */
function fmtNum(n){ const x = Number(n); return Number.isFinite(x) ? String(+x.toFixed(2)) : '-'; }
function syncSizeMatView(){
  const v = (typeof curVals === 'function') ? curVals() : null;
  if(!v) return;
  if(els.smSizeText) els.smSizeText.textContent = 'L:' + fmtNum(v.L) + ' W:' + fmtNum(v.W) + ' H:' + fmtNum(v.H);
  const mat = (typeof curMat === 'function') ? curMat() : null;
  if(els.smMatText){
    els.smMatText.textContent = mat ? mat.name
      : (els.matSel && els.matSel.selectedIndex >= 0 && els.matSel.options[els.matSel.selectedIndex]
        ? els.matSel.options[els.matSel.selectedIndex].text : '-');
  }
  // 材质缩略图只表示结构材质本色，固定不受「颜色/背景」里的颜色与纹理影响
  const base = (typeof basePaper === 'function') ? basePaper() : null;
  if(els.smMatSwatch && base){
    const chipUri = base.chipKey && window.__TEXDATA ? window.__TEXDATA[base.chipKey] : null;
    els.smMatSwatch.style.backgroundImage = chipUri ? 'url("' + chipUri + '")' : (base.chip ? base.chip : 'none');
    els.smMatSwatch.style.backgroundSize = chipUri ? 'cover' : '';
    els.smMatSwatch.style.backgroundColor = base.fill || '#c9a87f';
  }
  if(els.smThickText) els.smThickText.textContent = fmtNum(v.t) + 'mm';
}
function draftInput(key, rawValue){
  const def = curDef(), v = curVals(); if(!def || !v) return;
  const pd = def.params[key]; if(!pd) return;
  const val = parseFloat(rawValue);
  if(!isFinite(val)) return;
  v[key] = val;                       // 先按草稿保留，点「生成刀版」时再夹取并提交
  if(key === 'NX') v.__nxManual = true;
  if(['L','W','H','t'].indexOf(key) >= 0) v.__sizeManual = true;
  if(key === 't'){
    const mat = MATERIALS.find(m => m.t > 0 && Math.abs(m.t - val) < 0.005);
    els.tVal.textContent = val.toFixed(1) + ' mm';
    els.matSel.value = mat ? String(MATERIALS.indexOf(mat)) : String(MATERIALS.length - 1);
  }
  setDirty(true);
  syncSizeMatView();
}
function renderParamInputs(){
  const def = curDef(), v = curVals();
  els.dimInputs.innerHTML = '';
  for(const key in def.params){
    const pd = def.params[key]; if(!pd.basic) continue;
    const el = document.createElement('label'); el.className = 'field';
    el.innerHTML = '<span>' + pd.label + '</span><div class="inp"><input type="number" min="' + pd.min + '" max="' + pd.max + '" step="' + pd.step + '" value="' + v[key] + '"><i>mm</i></div>';
    const input = el.querySelector('input');
    input.dataset.key = key;
    input.addEventListener('input', () => draftInput(key, input.value));
    input.addEventListener('blur', () => { const cur = curVals(); if(cur && cur[key] != null) input.value = cur[key]; });
    input.addEventListener('keydown', e => { if(e.key === 'Enter'){ e.preventDefault(); input.blur(); applyDraft(); } });
    els.dimInputs.appendChild(el);
  }
  els.advInputs.innerHTML = '';
  let hasAdv = false;
  for(const key in def.params){
    const pd = def.params[key]; if(!pd.adv) continue;
    hasAdv = true;
    const el = document.createElement('label'); el.className = 'field';
    el.innerHTML = '<span>' + pd.label + '</span><div class="inp"><input type="number" min="' + pd.min + '" max="' + pd.max + '" step="' + pd.step + '" value="' + v[key] + '"><i>mm</i></div>';
    const input = el.querySelector('input');
    input.dataset.key = key;
    input.addEventListener('input', () => draftInput(key, input.value));
    input.addEventListener('blur', () => { const cur = curVals(); if(cur && cur[key] != null) input.value = cur[key]; });
    input.addEventListener('keydown', e => { if(e.key === 'Enter'){ e.preventDefault(); input.blur(); applyDraft(); } });
    els.advInputs.appendChild(el);
  }
  els.advGroup.style.display = hasAdv ? '' : 'none';

  els.matSel.innerHTML = MATERIALS.map((mt, i) => '<option value="' + i + '">' + mt.name + (mt.t ? ' · ' + mt.t.toFixed(1) + ' mm' : '') + '</option>').join('');
  syncTUI();
}

/* ------------------------------ 颜色 / 纹理 ------------------------------ */
let surfaceUIReady = false;
let surfaceTab = config.surfaceTab || 'color';
let cpState = { h: 0, s: 1, v: 1, hex: '#FFFFFF' };

function paintCp(){
  const cv = els.cpCanvas; if(!cv) return;
  const g = cv.getContext('2d'); if(!g || !cv.width) return;
  const w = cv.width, h = cv.height;
  g.fillStyle = SURF.hsvToHex(cpState.h, 1, 1); g.fillRect(0, 0, w, h);
  let grd = g.createLinearGradient(0, 0, w, 0);
  grd.addColorStop(0, '#fff'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.fillRect(0, 0, w, h);
  grd = g.createLinearGradient(0, 0, 0, h);
  grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(1, '#000');
  g.fillStyle = grd; g.fillRect(0, 0, w, h);
  // 当前选中位置指示圈：深色外描边 + 白色内圈，在深浅底色上都清晰可见
  const cx = cpState.s * w, cy = (1 - cpState.v) * h;
  g.save();
  g.beginPath(); g.arc(cx, cy, 8, 0, Math.PI * 2);
  g.lineWidth = 2; g.strokeStyle = 'rgba(0,0,0,.45)'; g.stroke();
  g.beginPath(); g.arc(cx, cy, 6.5, 0, Math.PI * 2);
  g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
  g.restore();
}
function swatchInk(hex){
  const s = String(hex || '').replace('#', '');
  if(!/^[0-9a-fA-F]{6}$/.test(s)) return '#ffffff';
  const r = parseInt(s.slice(0,2),16), g = parseInt(s.slice(2,4),16), b = parseInt(s.slice(4,6),16);
  return (0.299*r + 0.587*g + 0.114*b) > 165 ? '#4b453d' : '#ffffff';
}
function syncHex(){
  cpState.hex = SURF.hsvToHex(cpState.h, cpState.s, cpState.v);
  if(els.cpHex) els.cpHex.value = cpState.hex;
  if(els.cpPreview) els.cpPreview.style.background = cpState.hex;
  if(els.colorPop) els.colorPop.style.setProperty('--cp-hue', SURF.hsvToHex(cpState.h, 1, 1));
  // 取色器打开时，第一个「自定义颜色」格子实时预览当前拾取色
  if(els.colorPop && !els.colorPop.hidden && els.swatches){
    const cb = els.swatches.querySelector('.sw-custom');
    if(cb){
      cb.style.background = cpState.hex;
      cb.classList.add('is-colored');
      cb.style.color = swatchInk(cpState.hex);
    }
  }
}

function bindSurfacePicker(){
  if(surfaceUIReady || !SURF || !els.cpCanvas) return;
  surfaceUIReady = true;
  const cv = els.cpCanvas;
  function pickAt(e){
    const r = cv.getBoundingClientRect();
    cpState.s = clamp((e.clientX - r.left) / r.width, 0, 1);
    cpState.v = 1 - clamp((e.clientY - r.top) / r.height, 0, 1);
    syncHex(); paintCp();
  }
  let dragging = false;
  cv.addEventListener('pointerdown', e => { dragging = true; cv.setPointerCapture(e.pointerId); pickAt(e); });
  cv.addEventListener('pointermove', e => { if(dragging) pickAt(e); });
  cv.addEventListener('pointerup', () => { dragging = false; });
  if(els.cpHue) els.cpHue.addEventListener('input', () => {
    cpState.h = +els.cpHue.value; syncHex(); paintCp();
  });
  if(els.cpHex) els.cpHex.addEventListener('change', () => {
    const hsv = SURF.hexToHsv(els.cpHex.value);
    cpState.h = hsv.h; cpState.s = hsv.s; cpState.v = hsv.v;
    if(els.cpHue) els.cpHue.value = Math.round(cpState.h);
    syncHex(); paintCp();
  });
  if(els.cpClose) els.cpClose.addEventListener('click', closeColorPop);
  if(els.cpAdd) els.cpAdd.addEventListener('click', () => {
    const hex = cpState.hex.toUpperCase();
    customColors = customColors.filter(c => c.toUpperCase() !== hex);
    customColors.push(hex);
    if(customColors.length > 8) customColors = customColors.slice(-8);
    try { localStorage.setItem(CUSTOM_COLORS_KEY, JSON.stringify(customColors)); } catch(_){}
    setSurface({ mode: 'color', color: hex });
    closeColorPop();
  });
  if(els.cpPick) els.cpPick.addEventListener('click', async () => {
    if(typeof window.EyeDropper !== 'function'){ toast('当前浏览器不支持屏幕取色，可直接输入 HEX'); return; }
    try {
      const res = await new window.EyeDropper().open();
      const hsv = SURF.hexToHsv(res.sRGBHex);
      cpState.h = hsv.h; cpState.s = hsv.s; cpState.v = hsv.v;
      if(els.cpHue) els.cpHue.value = Math.round(cpState.h);
      syncHex(); paintCp();
    } catch(_){}
  });
  document.addEventListener('pointerdown', e => {
    if(!els.colorPop || els.colorPop.hidden) return;
    if(e.target.closest('#colorPop') || e.target.closest('.sw-custom') || e.target.closest('#cpDialog') || e.target.closest('.cp-trigger')) return;
    closeColorPop();
  });
  document.addEventListener('keydown', e => { if(e.key === 'Escape') closeColorPop(); });
  if(els.btnFaceModeExit) els.btnFaceModeExit.addEventListener('click', () => {
    closeColorPop();
    selectFace(null);
    toast('已返回全部面：颜色/纹理恢复作用于整' + (app.art.side === 'front' ? '外侧' : '内侧'));
  });
  paintCp();
}

function openColorPop(anchor){
  if(!els.colorPop || !SURF) return;
  bindSurfacePicker();
  const cur0 = activeSurface();
  const cur = cur0.mode === 'color' ? cur0.color : '#ffffff';
  const hsv = SURF.hexToHsv(cur);
  cpState.h = hsv.h; cpState.s = hsv.s; cpState.v = hsv.v; cpState.hex = String(cur).toUpperCase();
  if(els.cpHue) els.cpHue.value = Math.round(cpState.h);
  els.colorPop.hidden = false;
  const r = anchor ? anchor.getBoundingClientRect() : { left: 120, bottom: 200, width: 34 };
  const pop = els.colorPop.getBoundingClientRect();
  const left = clamp(r.left - 8, 10, Math.max(10, window.innerWidth - pop.width - 10));
  const top = clamp(r.bottom + 8, 10, Math.max(10, window.innerHeight - pop.height - 10));
  els.colorPop.style.left = left + 'px';
  els.colorPop.style.top = top + 'px';
  syncHex(); paintCp();
}
function closeColorPop(){
  if(els.colorPop) els.colorPop.hidden = true;
  if(typeof renderSwatches === 'function') renderSwatches();  // 未应用时还原首格为当前底色或彩虹轮
}

/* ------------------------------ 文字 / 矢量颜色弹窗：确认后才生效，不实时改变 ------------------------------ */
const cpdState = { h: 0, s: 0, v: 0, hex: '#1D1B19', onOk: null };
let cpdBound = false;
function setColorTrigger(id, hex){
  const b = document.getElementById(id); if(!b) return;
  const v = String(hex || '#1d1b19');
  b.value = v;
  const sw = b.querySelector('.cp-swatch');
  if(sw) sw.style.background = v;
}
function cpdHexToRgb(hex){
  const s = String(hex || '').replace('#', '');
  const full = s.length === 3 ? s.split('').map(c => c + c).join('') : s;
  if(!/^[0-9a-f]{6}$/i.test(full)) return { r: 0, g: 0, b: 0 };
  const n = parseInt(full, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function cpdEl(id){ return document.getElementById(id); }
function paintCpd(){
  const cv = cpdEl('cpdCanvas'); if(!cv) return;
  const g = cv.getContext('2d'); if(!g || !cv.width) return;
  const w = cv.width, h = cv.height;
  g.fillStyle = SURF.hsvToHex(cpdState.h, 1, 1); g.fillRect(0, 0, w, h);
  let grd = g.createLinearGradient(0, 0, w, 0);
  grd.addColorStop(0, '#fff'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.fillRect(0, 0, w, h);
  grd = g.createLinearGradient(0, 0, 0, h);
  grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(1, '#000');
  g.fillStyle = grd; g.fillRect(0, 0, w, h);
  const cx = cpdState.s * w, cy = (1 - cpdState.v) * h;
  g.save();
  g.beginPath(); g.arc(cx, cy, 8, 0, Math.PI * 2);
  g.lineWidth = 2; g.strokeStyle = 'rgba(0,0,0,.45)'; g.stroke();
  g.beginPath(); g.arc(cx, cy, 6.5, 0, Math.PI * 2);
  g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
  g.restore();
}
function syncCpd(){
  cpdState.hex = SURF.hsvToHex(cpdState.h, cpdState.s, cpdState.v);
  const pv = cpdEl('cpdPreview'), hx = cpdEl('cpdHex'), box = cpdEl('cpDialog');
  if(pv) pv.style.background = cpdState.hex;
  if(hx) hx.value = cpdState.hex.toUpperCase();
  if(box) box.style.setProperty('--cp-hue', SURF.hsvToHex(cpdState.h, 1, 1));
  const rgb = cpdHexToRgb(cpdState.hex);
  if(cpdEl('cpdR')) cpdEl('cpdR').value = rgb.r;
  if(cpdEl('cpdG')) cpdEl('cpdG').value = rgb.g;
  if(cpdEl('cpdB')) cpdEl('cpdB').value = rgb.b;
  paintCpd();
}
function cpdFromHex(raw){
  if(!/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(raw || '').trim())) return false;
  const hsv = SURF.hexToHsv(raw);
  cpdState.h = hsv.h; cpdState.s = hsv.s; cpdState.v = hsv.v;
  if(cpdEl('cpdHue')) cpdEl('cpdHue').value = Math.round(cpdState.h);
  syncCpd();
  return true;
}
function closeColorDialog(){
  const box = cpdEl('cpDialog');
  if(box) box.hidden = true;
  cpdState.onOk = null;
}
function bindColorDialog(){
  if(cpdBound || !cpdEl('cpDialog') || !SURF) return;
  cpdBound = true;
  const cv = cpdEl('cpdCanvas');
  function pickAt(e){
    const r = cv.getBoundingClientRect();
    cpdState.s = clamp((e.clientX - r.left) / r.width, 0, 1);
    cpdState.v = 1 - clamp((e.clientY - r.top) / r.height, 0, 1);
    syncCpd();
  }
  let dragging = false;
  cv.addEventListener('pointerdown', e => { dragging = true; cv.setPointerCapture(e.pointerId); pickAt(e); });
  cv.addEventListener('pointermove', e => { if(dragging) pickAt(e); });
  cv.addEventListener('pointerup', () => { dragging = false; });
  if(cpdEl('cpdHue')) cpdEl('cpdHue').addEventListener('input', () => { cpdState.h = +cpdEl('cpdHue').value; syncCpd(); });
  if(cpdEl('cpdHex')) cpdEl('cpdHex').addEventListener('change', () => { if(!cpdFromHex(cpdEl('cpdHex').value)) syncCpd(); });
  const onRgb = () => {
    const r = clamp(Math.round(+cpdEl('cpdR').value || 0), 0, 255);
    const g = clamp(Math.round(+cpdEl('cpdG').value || 0), 0, 255);
    const b = clamp(Math.round(+cpdEl('cpdB').value || 0), 0, 255);
    cpdFromHex('#' + [r, g, b].map(v => ('0' + v.toString(16)).slice(-2)).join(''));
  };
  ['cpdR','cpdG','cpdB'].forEach(id => { const n = cpdEl(id); if(n) n.addEventListener('change', onRgb); });
  if(cpdEl('cpdPick')) cpdEl('cpdPick').addEventListener('click', async () => {
    if(typeof window.EyeDropper !== 'function'){ toast('当前浏览器不支持屏幕取色，可直接输入 RGB / HEX'); return; }
    try { const res = await new window.EyeDropper().open(); cpdFromHex(res.sRGBHex); } catch(_){}
  });
  if(cpdEl('cpdOk')) cpdEl('cpdOk').addEventListener('click', () => {
    const cb = cpdState.onOk, hex = cpdState.hex.toUpperCase();
    closeColorDialog();
    if(cb) cb(hex);
  });
  if(cpdEl('cpdCancel')) cpdEl('cpdCancel').addEventListener('click', closeColorDialog);
  if(cpdEl('cpdClose')) cpdEl('cpdClose').addEventListener('click', closeColorDialog);
  document.addEventListener('pointerdown', e => {
    const box = cpdEl('cpDialog');
    if(!box || box.hidden) return;
    if(e.target.closest('#cpDialog') || e.target.closest('.cp-trigger')) return;
    closeColorDialog();
  });
  document.addEventListener('keydown', e => { if(e.key === 'Escape') closeColorDialog(); });
}
function openColorDialog(hex, onOk, anchor){
  bindColorDialog();
  const box = cpdEl('cpDialog'); if(!box || !SURF) return;
  const start = String(hex || '#1d1b19');
  const hsv = SURF.hexToHsv(start);
  cpdState.h = hsv.h; cpdState.s = hsv.s; cpdState.v = hsv.v;
  cpdState.hex = start.toUpperCase();
  cpdState.onOk = onOk || null;
  if(cpdEl('cpdHue')) cpdEl('cpdHue').value = Math.round(cpdState.h);
  box.hidden = false;
  const r = anchor ? anchor.getBoundingClientRect() : { left: window.innerWidth - 320, top: 200, bottom: 230, width: 42 };
  const pop = box.getBoundingClientRect();
  const preferLeft = r.left - pop.width - 12 >= 10;
  const left = preferLeft ? (r.left - pop.width - 8) : clamp(r.left - 8, 10, Math.max(10, window.innerWidth - pop.width - 10));
  const top = preferLeft ? clamp(r.top - 10, 10, Math.max(10, window.innerHeight - pop.height - 10))
                         : clamp(r.bottom + 8, 10, Math.max(10, window.innerHeight - pop.height - 10));
  box.style.left = left + 'px';
  box.style.top = top + 'px';
  syncCpd();
}

function renderSwatches(){
  if(!els.swatches || !SURF) return;
  bindSurfacePicker();
  bindSurfaceUpload();
  if(typeof renderBitmapAssets === 'function') renderBitmapAssets();
  els.swatches.innerHTML = '';
  if(els.texGrid) els.texGrid.innerHTML = '';
  if(els.surfaceTabs){
    els.surfaceTabs.querySelectorAll('.surface-tab').forEach(b => {
      b.classList.toggle('active', b.dataset.surface === surfaceTab);
    });
  }
  if(els.surfacePaneColor) els.surfacePaneColor.classList.toggle('active', surfaceTab === 'color');
  if(els.surfacePaneTexture) els.surfacePaneTexture.classList.toggle('active', surfaceTab === 'texture');
  if(els.surfacePaneAITexture) els.surfacePaneAITexture.classList.toggle('active', surfaceTab === 'aitexture');
  if(typeof renderAITextures === 'function') renderAITextures();

  if(typeof syncFaceModeUI === 'function') syncFaceModeUI();
  const surface = activeSurface();
  function swatch(cls, bg, title, onClick, active){
    const b = document.createElement('button');
    b.className = 'sw ' + cls + (active ? ' active' : '');
    if(bg) b.style.background = bg;
    b.title = title;
    b.dataset.surfaceKey = title;
    b.addEventListener('click', onClick);
    els.swatches.appendChild(b);
    return b;
  }
  const surfColor = surface.mode === 'color' ? String(surface.color || '').toUpperCase() : '';
  const isPresetColor = c => SURF.COLORS.some(x => x.value.toUpperCase() === String(c || '').toUpperCase());
  const pickerActive = !!surfColor && !isPresetColor(surfColor);
  // 当前是颜色选择器设定的自定义色时，首格直接显示该颜色并处于选中态；否则显示彩虹轮作为取色入口
  const customBtn = swatch('sw-custom', pickerActive ? surfColor : '', '自定义颜色', function(){ openColorPop(this); }, pickerActive);
  if(pickerActive) customBtn.classList.add('is-colored');
  customBtn.style.color = pickerActive ? swatchInk(surfColor) : '#ffffff';
  customBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
  swatch('sw-none', '', '纸张本色', () => setSurface({ mode: 'none' }), surface.mode === 'none');
  for(const c of SURF.COLORS){
    const active = surface.mode === 'color' && String(surface.color || '').toUpperCase() === c.value.toUpperCase();
    swatch('sw-color', c.value, c.name, () => setSurface({ mode: 'color', color: c.value }), active);
  }
  for(const c of customColors){
    // 与首格当前自定义色相同的历史项不再重复出块，避免双选中
    if(pickerActive && String(c).toUpperCase() === surfColor) continue;
    const active = !pickerActive && surface.mode === 'color' && String(surface.color || '').toUpperCase() === c.toUpperCase();
    swatch('sw-color', c, '自定义 ' + c, () => setSurface({ mode: 'color', color: c }), active);
  }

  // 第一个格子固定为「+」上传入口，上传后的图片另起一格显示（不再覆盖此格）
  const upBtn = document.createElement('button');
  upBtn.className = 'tex-item tex-upload';
  upBtn.title = '上传场景图片作为纹理（JPG / PNG / WebP，≤3MB，自动平铺）';
  upBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg><span>上传</span>';
  upBtn.addEventListener('click', () => { const f = document.getElementById('fileSurface'); if(f) f.click(); });
  if(els.texGrid) els.texGrid.appendChild(upBtn);

  // 纹理库（与素材位图分开存储）：各自成格，右上角可删除；点选即用作当前纸面纹理
  libTextures().forEach((item, idx) => {
    const cell = document.createElement('div');
    cell.className = 'tex-cell';
    const b = document.createElement('button');
    const isActive = surface.mode === 'image' && (surface.dataSrc === item.dataSrc || surface.dataSrc === item._dataSrc || surface.dataSrc === item.url);
    b.className = 'tex-item tex-custom' + (isActive ? ' active' : '');
    b.style.backgroundImage = 'url("' + (window.BoxWebImage ? window.BoxWebImage.thumbUrl(item.url || item.dataSrc) : (item.url || item.dataSrc)) + '")';
    b.title = '使用纹理「' + (item.name || '纹理 ' + (idx + 1)) + '」（自动平铺，所有盒型共享）';
    b.innerHTML = '<span>' + (item.name || '纹理 ' + (idx + 1)) + '</span>';
    b.addEventListener('click', () => textureSrc(item).then(src => {
      if(src) setSurface({ mode: 'image', dataSrc: src });
    }));
    cell.appendChild(b);
    const del = document.createElement('button');
    del.className = 'tex-del';
    del.type = 'button';
    del.title = '从纹理库删除这张图片（不影响素材位图）';
    del.textContent = '×';
    del.addEventListener('click', e => {
      e.stopPropagation();
      deleteGlobalTexture(item.id);
      if(surface.mode === 'image' && (surface.dataSrc === item.dataSrc || surface.dataSrc === item._dataSrc || surface.dataSrc === item.url)){
        const next = libTextures().find(x => x.id !== item.id);
        if(next) textureSrc(next).then(src => setSurface({ mode: 'image', dataSrc: src }));
        else setSurface({ mode: 'none' });
      }
      toast('已从纹理库删除');
    });
    cell.appendChild(del);
    if(els.texGrid) els.texGrid.appendChild(cell);
  });

  for(const t of SURF.TEXTURES){
    const b = document.createElement('button');
    const uri = SURF.textureUri(t.id);
    b.className = 'tex-item' + (surface.mode === 'texture' && surface.texture === t.id ? ' active' : '');
    b.style.backgroundImage = 'url("' + uri + '")';
    b.dataset.texture = t.id;
    b.title = t.name;
    b.innerHTML = '<span>' + t.name + '</span>';
    b.addEventListener('click', () => {
      surfaceTab = 'texture';
      setSurface({ mode: 'texture', texture: t.id });
    });
    if(els.texGrid) els.texGrid.appendChild(b);
  }
}

/* 在线 AI 生成的纹理：显示在「AI纹理」页签，点选即作可平铺纸面 */
function renderAITextures(){
  const g = els.aiTexGrid; if(!g) return;
  g.innerHTML = '';
  const surface = activeSurface();
  const list = app.aiTexLib || [];
  if(els.surfTabAITexture) els.surfTabAITexture.textContent = list.length ? ('AI纹理 ' + list.length) : 'AI纹理';
  if(!list.length){
    const empty = document.createElement('div');
    empty.className = 'ai-empty';
    empty.textContent = '暂无 AI 纹理 · 用下方提示词让 AI 在线生成后会自动存到这里';
    g.appendChild(empty);
    return;
  }
  list.forEach((item, idx) => {
    const cell = document.createElement('div');
    cell.className = 'tex-cell';
    const b = document.createElement('button');
    const isActive = surface.mode === 'image' && (surface.dataSrc === item.dataSrc || surface.dataSrc === item._dataSrc || surface.dataSrc === item.url);
    b.className = 'tex-item tex-custom' + (isActive ? ' active' : '');
    b.style.backgroundImage = 'url("' + (window.BoxWebImage ? window.BoxWebImage.thumbUrl(item.url || item.dataSrc) : (item.url || item.dataSrc)) + '")';
    b.title = '使用 AI 纹理「' + (item.name || 'AI纹理 ' + (idx + 1)) + '」（自动平铺）';
    b.innerHTML = '<span>' + (item.name || 'AI纹理 ' + (idx + 1)) + '</span>';
    b.addEventListener('click', () => aiTexSrc(item).then(src => { if(src) setSurface({ mode: 'image', dataSrc: src }); else toast('AI 纹理读取失败，请检查 7107 本地服务'); }));
    cell.appendChild(b);
    const del = document.createElement('button');
    del.className = 'tex-del';
    del.type = 'button';
    del.title = '从 AI 纹理库删除';
    del.textContent = '×';
    del.addEventListener('click', e => { e.stopPropagation(); deleteAITexture(item.id); toast('已从 AI 纹理库删除'); });
    cell.appendChild(del);
    g.appendChild(cell);
  });
}

/* 在线 AI 生成的图片 / 矢量：显示在「AI生图」页签，点选即贴到刀版 */
function renderAIAssets(){
  const g = els.aiAssetGrid; if(!g) return;
  g.innerHTML = '';
  const list = app.aiAssetLib || [];
  if(els.assetTabAI) els.assetTabAI.textContent = list.length ? ('AI生图 ' + list.length) : 'AI生图';
  if(!list.length){
    const empty = document.createElement('div');
    empty.className = 'ai-empty';
    empty.textContent = '暂无 AI 生图 · 用下方提示词让 AI 在线生成后会自动存到这里';
    g.appendChild(empty);
    return;
  }
  list.forEach((item, idx) => {
    const cell = document.createElement('div');
    cell.className = 'asset-cell';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'asset-card asset-bmp';
    const isVec = item.kind === 'vector';
    b.title = (item.name || 'AI生图 ' + (idx + 1)) + (isVec ? '（AI 矢量）' : '（AI 图片）');
    b.dataset.assetKind = 'ai'; b.dataset.assetKey = item.id;
    if(isVec){
      b.className = 'asset-card asset-vector';
      b.innerHTML = item.svg || '';
      if(!item.svg && item.url) fetch(item.url).then(r => r.text()).then(t => { item.svg = t; b.innerHTML = t; }).catch(() => {});
    } else {
      const thumb = window.BoxWebImage ? window.BoxWebImage.thumbUrl(item.url || item.dataSrc) : (item.url || item.dataSrc);
      b.innerHTML = '<span class="asset-bmp-img" style="background-image:url(\'' + thumb + '\')"></span><span class="asset-bmp-title">' + (item.name || 'AI生图 ' + (idx + 1)) + '</span>';
    }
    b.addEventListener('click', () => pickAsset('ai', item.id));
    cell.appendChild(b);
    const del = document.createElement('button');
    del.className = 'tex-del';
    del.type = 'button';
    del.title = '从 AI 生图库删除';
    del.textContent = '×';
    del.addEventListener('click', e => { e.stopPropagation(); deleteAIAsset(item.id); toast('已从 AI 生图库删除'); });
    cell.appendChild(del);
    g.appendChild(cell);
  });
}

/* 两个 AI 页签的「复制生图提示词」：把设计定位与入库规则写进提示词，agent 生图后自动归档 */
function aiGenPrompt(which){
  const d = (window.__BXH_DATA__ && window.__BXH_DATA__.design) || {};
  const m = d.meta || {};
  const who = m.design_id ? ('设计 id：' + m.design_id + (m.title ? '（' + m.title + '）' : '')) : (m.title ? ('设计：' + m.title) : '');
  const target = which === 'texture'
    ? '生成一张可平铺的包装纸纹理（无文字、无字母），用作当前设计纸面；生成后把纹理存到「AI纹理」库'
    : '生成一张包装平面图片或 SVG 矢量素材（无文字、无字母），用于贴到当前刀版；生成后把图片 / 矢量存到「AI生图」库';
  return '请在线用 AI ' + target + '，调用 node scripts/ai_save.js 按类型归档' + (who ? '，' + who : '') + '，并让我在工作台里直接选用';
}
document.addEventListener('click', e => {
  const btn = e.target.closest('.ai-hint-btn[data-ai-prompt]');
  if(!btn) return;
  const txt = aiGenPrompt(btn.dataset.aiPrompt);
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(txt).then(() => toast('已复制 AI 生图提示词，发给 WorkBuddy 即可')).catch(() => toast(txt));
  } else toast(txt);
});

/* 上传图片统一限制：只接受可解析的场景照片 JPG / PNG / WebP，且不超过 3MB。返回空串表示通过，否则返回提示文案 */
const UPLOAD_MAX_BYTES = 3 * 1024 * 1024;
const UPLOAD_MIME_RE = /^image\/(jpeg|png|webp)$/;
function checkUploadImage(file){
  if(!file) return '请选择图片文件';
  const mime = String(file.type || '').toLowerCase();
  const ext = String(file.name || '').match(/\.([a-z0-9]+)$/i);
  const byExt = ext && /^(jpe?g|png|webp)$/i.test(ext[1]);
  if(!UPLOAD_MIME_RE.test(mime) && !byExt) return '只支持 JPG / PNG / WebP 场景图片';
  if(file.size > UPLOAD_MAX_BYTES) return '图片不能超过 3MB，请换一张小一些的';
  if(!file.size) return '图片内容为空，请重新选择';
  return '';
}

// 自定义图片纹理：读取为 data URI，作为可平铺纸面写入 surface（随草稿/设计稿一起保存）
function bindSurfaceUpload(){
  const f = document.getElementById('fileSurface');
  if(!f || f.dataset.bound) return;
  f.dataset.bound = '1';
  f.addEventListener('change', () => {
    const file = f.files && f.files[0];
    f.value = '';
    if(!file) return;
    const err = checkUploadImage(file);
    if(err){ toast(err); return; }
    const rd = new FileReader();
    rd.onload = () => {
      const src = String(rd.result || '');
      if(src.indexOf('data:image/') !== 0){ toast('图片读取失败'); return; }
      // 解码校验：确认浏览器能真正解析这张场景图，避免坏图 / 不支持编码进到平铺材质
      const probe = new Image();
      probe.onload = () => {
        if(!probe.naturalWidth || !probe.naturalHeight){ toast('无法识别这张图片，请换一张场景照片'); return; }
        surfaceTab = 'texture';
        uploadGlobalTexture({ name: file.name.replace(/\.[^.]+$/, ''), dataSrc: src }).then(() => {
          setSurface({ mode: 'image', dataSrc: src });
          toast('已加入纹理库（自动平铺，与素材位图分开存储）');
        });
      };
      probe.onerror = () => toast('无法解析这张图片，请换一张 JPG / PNG / WebP 场景图');
      probe.src = src;
    };
    rd.onerror = () => toast('图片读取失败，请重试');
    rd.readAsDataURL(file);
  });
}

if(els.surfaceTabs) els.surfaceTabs.addEventListener('click', e => {
  const b = e.target.closest('.surface-tab'); if(!b) return;
  surfaceTab = b.dataset.surface || 'color';
  saveConfig({ surfaceTab });
  renderSwatches();
});
if(els.finishSel){
  els.finishSel.value = app.finish;
  els.finishSel.addEventListener('change', () => setFinish(els.finishSel.value));
}
/* ------------------------------ 素材面板：矢量 / 位图 ------------------------------ */
/* 每个 SVG 的 viewBox 已按可见图形边界收紧（含描边 + 0.3 抗锯齿余量），选中框与图形完全贴合 */
const VECTOR_ASSETS = [
  { name:'实心正方形', svg:'<svg viewBox="6.7 6.7 34.6 34.6" width="346" height="346"><rect x="7" y="7" width="34" height="34" fill="currentColor"/></svg>' },
  { name:'实心三角形', svg:'<svg viewBox="5.7 5.7 36.6 34.6" width="366" height="346"><polygon points="24,6 42,40 6,40" fill="currentColor"/></svg>' },
  { name:'实心圆形', svg:'<svg viewBox="5.7 5.7 36.6 36.6" width="366" height="366"><circle cx="24" cy="24" r="18" fill="currentColor"/></svg>' },
  { name:'实心五角星', svg:'<svg viewBox="4.2 4.7 39.6 36.6" width="396" height="366"><polygon points="24,5 29.5,18 43.5,18.5 32.5,27 36.5,41 24,33 11.5,41 15.5,27 4.5,18.5 18.5,18" fill="currentColor"/></svg>' },
  { name:'实心菱形', svg:'<svg viewBox="4.7 4.7 38.6 38.6" width="386" height="386"><polygon points="24,5 43,24 24,43 5,24" fill="currentColor"/></svg>' },
  { name:'实心六边形', svg:'<svg viewBox="6.7 4.7 34.6 38.6" width="346" height="386"><polygon points="24,5 41,14.5 41,33.5 24,43 7,33.5 7,14.5" fill="currentColor"/></svg>' },
  { name:'圆角实心正方形', svg:'<svg viewBox="6.7 6.7 34.6 34.6" width="346" height="346"><rect x="7" y="7" width="34" height="34" rx="6" fill="currentColor"/></svg>' },
  { name:'圆角实心三角形', svg:'<svg viewBox="4.7 6.2 38.6 34.1" width="386" height="341"><path d="M20 9q4-5 8 0l14 26q3 5-3 5H9q-6 0-3-5z" fill="currentColor"/></svg>' },
  { name:'实心椭圆', svg:'<svg viewBox="4.7 10.7 38.6 26.6" width="386" height="266"><ellipse cx="24" cy="24" rx="19" ry="13" fill="currentColor"/></svg>' },
  { name:'空心正方形', svg:'<svg viewBox="7.4 7.4 33.2 33.2" width="332" height="332"><rect x="9" y="9" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2.6"/></svg>' },
  { name:'空心三角形', svg:'<svg viewBox="6.4 7.4 35.2 32.2" width="352" height="322"><polygon points="24,9 40,38 8,38" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round"/></svg>' },
  { name:'空心圆形', svg:'<svg viewBox="7.4 7.4 33.2 33.2" width="332" height="332"><circle cx="24" cy="24" r="15" fill="none" stroke="currentColor" stroke-width="2.6"/></svg>' },
  { name:'空心五角星', svg:'<svg viewBox="4.5 5.5 39 36" width="390" height="360"><polygon points="24,7 29,19 42,19 31,27 35,40 24,32 13,40 17,27 6,19 19,19" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/></svg>' },
  { name:'空心菱形', svg:'<svg viewBox="5.4 5.4 37.2 37.2" width="372" height="372"><polygon points="24,7 41,24 24,41 7,24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round"/></svg>' },
  { name:'空心六边形', svg:'<svg viewBox="7.4 5.4 33.2 37.2" width="332" height="372"><polygon points="24,7 39,15.5 39,32.5 24,41 9,32.5 9,15.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round"/></svg>' },
  { name:'圆角空心正方形', svg:'<svg viewBox="6.4 6.4 35.2 35.2" width="352" height="352"><rect x="8" y="8" width="32" height="32" rx="6" fill="none" stroke="currentColor" stroke-width="2.6"/></svg>' },
  { name:'圆角空心三角形', svg:'<svg viewBox="4.45 6.95 39.1 34.6" width="391" height="346"><path d="M20 11q4-5 8 0l13 24q3 5-3 5H10q-6 0-3-5z" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/></svg>' },
  { name:'空心椭圆', svg:'<svg viewBox="5.4 10.4 37.2 27.2" width="372" height="272"><ellipse cx="24" cy="24" rx="17" ry="12" fill="none" stroke="currentColor" stroke-width="2.6"/></svg>' }
];
const assetState = { tab: config.assetTab };

/* SVG 内容边界收紧：把 viewBox 贴紧可见图形，避免四周透明留白导致选中框/贴图比图形大一圈 */
const _svgTightCache = Object.create(null);
function tightenSvgText(text){
  let s = String(text || '').trim();
  if(!s || !/<svg[\s>]/i.test(s)) return s;
  if(/^data:image\/svg\+xml/i.test(s)) return normalizeSvgSrc(s);
  if(_svgTightCache[s]) return _svgTightCache[s];
  if(!/xmlns\s*=/.test(s.slice(0, 240))) s = s.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  let doc;
  try { doc = new DOMParser().parseFromString(s, 'image/svg+xml'); } catch(_){ return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s); }
  const root = doc && doc.documentElement;
  if(!root || root.tagName.toLowerCase() !== 'svg') return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s);
  const NS = 'http://www.w3.org/2000/svg';
  const probe = document.createElementNS(NS, 'svg');
  probe.setAttribute('width', '100'); probe.setAttribute('height', '100');
  probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;visibility:hidden;pointer-events:none;overflow:visible;';
  Array.from(root.attributes).forEach(a => {
    const n = a.name.toLowerCase();
    if(n !== 'viewbox' && n !== 'width' && n !== 'height' && n !== 'xmlns' && !n.startsWith('xmlns:')){
      try { probe.setAttribute(a.name, a.value); } catch(_){}
    }
  });
  Array.from(root.childNodes).forEach(child => probe.appendChild(document.importNode(child, true)));
  document.body.appendChild(probe);
  let bb = null, maxStroke = 0;
  try { bb = probe.getBBox(); } catch(_){}
  probe.querySelectorAll('*').forEach(el => {
    const st = el.getAttribute('stroke');
    if(st && st !== 'none'){
      const sw = parseFloat(el.getAttribute('stroke-width') || '1');
      if(isFinite(sw) && sw > maxStroke) maxStroke = sw;
    }
  });
  probe.remove();
  if(!bb || !isFinite(bb.width) || bb.width <= 0 || !isFinite(bb.height) || bb.height <= 0){
    const uri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s);
    _svgTightCache[s] = uri;
    return uri;
  }
  const pad = maxStroke / 2 + 0.3;
  const vw = +(bb.width + pad * 2).toFixed(3);
  const vh = +(bb.height + pad * 2).toFixed(3);
  const x = +(bb.x - pad).toFixed(3), y = +(bb.y - pad).toFixed(3);
  root.setAttribute('viewBox', [x, y, vw, vh].map(n => (+n.toFixed(3))).join(' '));
  // 浏览器读取 SVG naturalWidth/naturalHeight 时会取整，放大 10 倍并取整避免比例误差
  root.setAttribute('width', Math.max(1, Math.round(vw * 10)));
  root.setAttribute('height', Math.max(1, Math.round(vh * 10)));
  let out;
  try { out = new XMLSerializer().serializeToString(root); } catch(_){ out = s; }
  const uri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(out);
  _svgTightCache[s] = uri;
  return uri;
}
function normalizeSvgSrc(src){
  if(!src || !/^data:image\/svg\+xml/i.test(src)) return src;
  if(src.indexOf('data-bxh-process') >= 0) return src;  // 已应用工艺的派生 SVG 保持滤镜与尺寸不变
  if(_svgTightCache[src]) return _svgTightCache[src];
  try{
    const raw = decodeURIComponent(src.replace(/^data:image\/svg\+xml(?:;charset=[^,]+)?,/, ''));
    const tight = tightenSvgText(raw);
    _svgTightCache[src] = tight;
    return tight;
  }catch(_){ return src; }
}
function svgViewBoxAspect(src){
  try{
    const raw = decodeURIComponent(String(src).replace(/^data:image\/svg\+xml(?:;charset=[^,]+)?,/, ''));
    const m = raw.match(/viewBox\s*=\s*["']([^"']+)["']/i);
    if(m){
      const a = m[1].trim().split(/[\s,]+/).map(Number);
      if(a.length === 4 && a[2] > 0 && a[3] > 0) return a[2] / a[3];
    }
  }catch(_){}
  return null;
}
function normalizeArtSvgSrcs(byDef){
  let changed = false;
  if(!byDef || typeof byDef !== 'object') return changed;
  for(const def in byDef){
    const sides = byDef[def];
    if(!sides || typeof sides !== 'object') continue;
    if(sides.floats){
      for(const side of ['front', 'back']){
        for(const f of (sides.floats[side] || [])){
          if(!f || (f.processes && f.processes.length)) continue;  // 已应用工艺的元素保留原图与派生图
          if(!f || typeof f.src !== 'string' || !/^data:image\/svg\+xml/i.test(f.src)) continue;
          const tight = normalizeSvgSrc(f.src);
          if(tight === f.src) continue;
          const asp = svgViewBoxAspect(tight);
          f.src = tight;
          if(typeof f.dataSrc !== 'string' || !f.dataSrc || /^data:image\/svg\+xml/i.test(f.dataSrc)) f.dataSrc = tight;
          if(asp) f.aspect = asp;
          changed = true;
        }
      }
    }
    for(const side in sides){
      if(side === 'floats') continue;
      const map = sides[side];
      if(!map || typeof map !== 'object') continue;
      for(const pid in map){
        const d = map[pid];
        if(!d || typeof d.src !== 'string' || !/^data:image\/svg\+xml/i.test(d.src)) continue;
        const tight = normalizeSvgSrc(d.src);
        if(tight === d.src) continue;
        const asp = svgViewBoxAspect(tight);
        d.src = tight;
        if(typeof d.dataSrc !== 'string' || !d.dataSrc || /^data:image\/svg\+xml/i.test(d.dataSrc)) d.dataSrc = tight;
        if(asp) d.aspect = asp;
        changed = true;
      }
    }
  }
  return changed;
}
function svgToDataUri(svg){
  return tightenSvgText(svg);
}
// 浮层元素权威存储：a.floats = { front: [deco...], back: [deco...] }
// 每个元素独立保存一份（以 basePid 为基准面的相对坐标），互不覆盖；
// 每面单槽的 a[side][pid] 由 rebuildPanelDecos 重建，仅作旧流程/导出兼容。
function ensureFloatStore(a){
  if(!a || typeof a !== 'object') return { front: [], back: [] };
  if(!a.floats || typeof a.floats !== 'object') a.floats = { front: [], back: [] };
  a.floats.front = a.floats.front || [];
  a.floats.back = a.floats.back || [];
  if(!app.art.deletedIds) app.art.deletedIds = new Set();
  let fixSeq = 0;
  // 所有浮层必须有唯一 floatId，否则画布点选/右侧删除会失效（手写 design.json 常见遗漏）
  for(const side of ['front', 'back']){
    const seen = Object.create(null);
    for(const f of a.floats[side]){
      if(!f || typeof f !== 'object') continue;
      if(!f.floatId || typeof f.floatId !== 'string' || seen[f.floatId] || app.art.deletedIds.has(f.floatId)){
        f.floatId = 'fl_fix_' + Date.now().toString(36) + '_' + (++fixSeq);
      }
      seen[f.floatId] = true;
      if(!f.basePid && app.model && app.model.panels && app.model.panels.length) f.basePid = app.model.panels[0].id;
    }
  }
  // 旧草稿/设计稿：从每面单槽 deco 迁移一次；已删除元素不再从残留单槽复活
  for(const side of ['front', 'back']){
    const map = a[side];
    if(!map || typeof map !== 'object') continue;
    const seen = Object.create(null);
    for(const f of a.floats[side]) if(f && f.floatId) seen[f.floatId] = true;
    for(const pid of Object.keys(map)){
      const d = map[pid];
      if(!d || !d.src || d.color) continue;
      const fid = d.floatId || ('p:' + pid);
      if(seen[fid] || app.art.deletedIds.has(fid)){ if(!d.floatId) d.floatId = fid; continue; }
      // 单槽 deco 若与已有浮层同源（不管 floatId 是否一致），只回填 id，不再重复迁移出第二份
      const dup = a.floats[side].find(f => f && f.floatId && (f.dataSrc || f.src) === (d.dataSrc || d.src));
      if(dup){ d.floatId = dup.floatId; seen[dup.floatId] = true; continue; }
      seen[fid] = true;
      d.floatId = fid;
      const migrated = Object.assign({}, d, { floatId: fid, basePid: pid });
      delete migrated.surface;   // surface 属于面级外观，不属于图片浮层
      a.floats[side].push(migrated);
    }
  }
  // 旧草稿里工艺曾写入 SVG 滤镜，统一重算为「只改颜色」的纯色版本
  for(const side of ['front', 'back']){
    for(const f of a.floats[side]){
      if(f && Array.isArray(f.processes) && f.processes.length) refreshFloatProcessSrc(f);
    }
  }
  return a.floats;
}
// 删除浮层前清掉每面单槽 deco 的对应残留，避免 ensureFloatStore 迁移时把它复活
function clearDecoByFloatIds(a, side, ids){
  if(!a) return;
  const s = side || app.art.side, map = a[s];
  if(!map || typeof map !== 'object') return;
  for(const pid of Object.keys(map)){
    const d = map[pid];
    if(!d || !d.floatId || !ids.has(d.floatId)) continue;
    d.src = ''; d.dataSrc = ''; d.origName = ''; d.floatId = '';
    if(!d.color && !(d.surface && d.surface.mode && d.surface.mode !== 'none')) delete map[pid];
  }
}
// 按所有浮层元素的实际覆盖关系重建每面单槽 deco（保留面板底色与锁定状态）
function rebuildPanelDecos(a, side){
  if(!a || !app.model || !app.model.panels) return;
  const s = side || app.art.side;
  const map = a[s] = a[s] || {};
  const colors = Object.create(null), surfaces = Object.create(null);
  for(const pid of Object.keys(map)){
    const d = map[pid];
    if(d && d.floatId) delete d.floatId;   // 兼容旧数据：面 deco 不应带浮层身份
    if(d && d.color) colors[pid] = d.color;
    if(d && d.surface && d.surface.mode && d.surface.mode !== 'none') surfaces[pid] = JSON.parse(JSON.stringify(d.surface));
  }
  const locked = map.lockedFloats;
  for(const pid of Object.keys(map)) delete map[pid];
  for(const pid in colors) map[pid] = { color: colors[pid], surface: surfaces[pid] || null, src: '', dataSrc: '', aspect: 1, cx: 0.5, cy: 0.5, wFrac: 0.8, rot: 0, origName: '' };
  for(const pid in surfaces) if(!map[pid]) map[pid] = { color: '', surface: surfaces[pid], src: '', dataSrc: '', aspect: 1, cx: 0.5, cy: 0.5, wFrac: 0.8, rot: 0, origName: '' };
  if(locked) map.lockedFloats = locked;
  const floats = ensureFloatStore(a)[s];
  const ordered = floats.slice().sort((x, y) => (x.z || 0) - (y.z || 0) || (x.created || 0) - (y.created || 0));
  for(const f of ordered){
    if(!f || !f.src) continue;
    const bp = app.model.byId[f.basePid] || app.model.panels[0];
    if(!bp) continue;
    const g = decoGeom(bp, f);
    const rad = (f.rot || 0) * Math.PI / 180;
    const rw = g.dw * Math.abs(Math.cos(rad)) + g.dh * Math.abs(Math.sin(rad));
    const rh = g.dw * Math.abs(Math.sin(rad)) + g.dh * Math.abs(Math.cos(rad));
    const rect = { x0: g.cx - rw / 2, y0: g.cy - rh / 2, x1: g.cx + rw / 2, y1: g.cy + rh / 2 };
    for(const p of app.model.panels){
      const bb = panelBBox(p.pts);
      const ix = Math.min(rect.x1, bb.x1) - Math.max(rect.x0, bb.x0);
      const iy = Math.min(rect.y1, bb.y1) - Math.max(rect.y0, bb.y0);
      if(ix <= 0 || iy <= 0) continue;
      const d = ensureDeco(p.id, s);
      const faceColor = (d.color && !d.floatId) ? d.color : '';
      Object.assign(d, f, {
        cx: (g.cx - bb.x0) / Math.max(1e-3, bb.w),
        cy: (g.cy - bb.y0) / Math.max(1e-3, bb.h),
        wFrac: g.dw / Math.max(1e-3, bb.w),
        basePid: f.basePid
      });
      delete d.floatId;        // 浮层身份只留在 a.floats，不能写进面 deco
      d.color = faceColor;     // 面级底色优先于浮层元素自身的 color
      if(surfaces[p.id]) d.surface = surfaces[p.id];
      else delete d.surface;
    }
  }
}
// 把一张浮层图片按绝对坐标归属到所有相交的面（同一 floatId 各面共享同一张图）
function assignFloatDeco(src, name, nw, nh, targetP, floatId, dataSrc, dx, dy, fitMode){
  const m = app.model;
  const tb = panelBBox(targetP.pts);
  // 点击添加沿用铺满面的 cover；拖拽到指定位置用 contain 比例，避免一拖就盖住整面
  const fullCover = Math.max(tb.w / nw, tb.h / nh);
  const cover = fitMode === 'drop'
    ? Math.max(Math.min(tb.w / nw, tb.h / nh) * 0.55, fullCover * 0.28)
    : fullCover;
  const absW = nw * cover, absH = nh * cover;
  const X = tb.x0 + tb.w / 2 + (dx || 0), Y = tb.y0 + tb.h / 2 + (dy || 0);
  const rect = { x0: X - absW / 2, y0: Y - absH / 2, x1: X + absW / 2, y1: Y + absH / 2 };
  let count = 0;
  for(const p of m.panels){
    const bb = panelBBox(p.pts);
    const ix = Math.min(rect.x1, bb.x1) - Math.max(rect.x0, bb.x0);
    const iy = Math.min(rect.y1, bb.y1) - Math.max(rect.y0, bb.y0);
    if(ix <= 0 || iy <= 0) continue;
    count++;
  }
  const a = curArt(), side = app.art.side, store = ensureFloatStore(a);
  let maxZ = 0;
  store[side].forEach(f => { if(f && typeof f.z === 'number') maxZ = Math.max(maxZ, f.z); });
  store[side].push({
    floatId, basePid: targetP.id, src, dataSrc: dataSrc || src, origName: name || '',
    created: Date.now(), aspect: nw / nh,
    cx: (X - tb.x0) / Math.max(1e-3, tb.w),
    cy: (Y - tb.y0) / Math.max(1e-3, tb.h),
    wFrac: absW / Math.max(1e-3, tb.w),
    rot: 0, flipH: false, flipV: false, opacity: 1, z: maxZ + 1, color: ''
  });
  rebuildPanelDecos(a, side);
  return count;
}
// 找到某个浮层元素的代表面板与 deco（权威记录优先，旧单面 deco 兜底）
function getFloatRef(floatId, m, artMap){
  if(!floatId || !m || !m.panels) return null;
  const a = app.art.byDef[app.defId];
  const store = a ? ensureFloatStore(a) : null;
  const f = store && store[app.art.side].find(x => x && x.floatId === floatId);
  if(f){
    const p = m.byId[f.basePid] || m.panels[0];
    return p ? { p: p, d: f } : null;
  }
  for(const p of m.panels){
    const d = artMap && artMap[p.id];
    if(!d || !d.src) continue;
    if((d.floatId || ('p:' + p.id)) === floatId) return { p: p, d: d };
  }
  return null;
}
// 拖动/缩放/旋转浮层元素时，更新该元素的权威记录并重建每面归属，
// 不影响同一区域的其它元素；放大新覆盖的面、缩小不再覆盖的面都与 2D/3D 一致
function syncFloatDecoByFloat(floatId, basePid, base){
  const a = curArt(), side = app.art.side;
  if(!a || !app.model || !base || !floatId) return;
  const store = ensureFloatStore(a);
  let rec = store[side].find(x => x && x.floatId === floatId);
  if(!rec){
    rec = Object.assign({}, base, { floatId, basePid });
    store[side].push(rec);
  } else if(rec !== base){
    Object.assign(rec, base, { floatId, basePid: rec.basePid || basePid });
  }
  rebuildPanelDecos(a, side);
}
function syncFloatDeco(){
  if(!app.art.sel || !app.model) return;
  const ref = getFloatRef(app.art.sel, app.model, curArt()[app.art.side]);
  if(!ref || !ref.d || !ref.d.src || !ref.d.floatId) return;
  syncFloatDecoByFloat(ref.d.floatId, ref.p.id, ref.d);
}
// 汇总某一面（front/back）上所有浮层元素的全局展开图坐标，供 2D/3D 统一按材质绘制
function floatLayersOf(side){
  const s = side || app.art.side;
  const byDef = app.art.byDef[app.defId];
  const m = app.model;
  if(!m || !m.panels) return [];
  const store = byDef ? ensureFloatStore(byDef)[s] : [];
  const list = [];
  const ordered = store.slice().sort((x, y) => (x.z || 0) - (y.z || 0) || (x.created || 0) - (y.created || 0));
  for(const f of ordered){
    if(!f || !f.src) continue;
    const bp = m.byId[f.basePid] || m.panels[0];
    if(!bp) continue;
    if(f.text) ensureTextBoxMeta(f, bp);
    const g = decoGeom(bp, f);
    list.push({
      key: f.floatId, src: f.src || f.dataSrc, srcRaw: f.src,
      baseSrc: f.dataSrc || f.src, svgColor: f.svgColor || '',
      processes: Array.isArray(f.processes) ? f.processes.map(p => ({ type: p.type, variant: p.variant })) : [],
      name: f.origName || '', panelId: bp.id,
      isSvg: /^data:image\/svg\+xml/.test(f.src || ''), isText: !!(f.text || f.isText), created: f.created || 0,
      cx: g.cx, cy: g.cy, dw: g.dw, dh: g.dh,
      rot: f.rot || 0, flipH: !!f.flipH, flipV: !!f.flipV,
      opacity: f.opacity != null ? f.opacity : 1, z: f.z || 0
    });
  }
  list.sort((x, y) => x.z - y.z || x.created - y.created);
  return list;
}
/* ================= 框选 / 嵌套组合 / 拆分组 =================
 * 组记录在权威浮层数组 a.floats[side] 中：{floatId, kind:'group', children:[id...]}
 * 组本身不带 src，因此 floatLayersOf / rebuildPanelDecos / 3D / PDF / 缩略图
 * 全部只读叶子元素，无需感知组；组合的选中、移动、缩放、旋转由本模块统一递归施加到叶子。
 */
const GROUP_KIND = 'group';
function isGroupNode(n){ return !!(n && n.kind === GROUP_KIND); }
function groupStore(side){ return ensureFloatStore(curArt())[side || app.art.side] || []; }
function findFloatNode(id, side){
  if(!id) return null;
  return groupStore(side).find(x => x && x.floatId === id) || null;
}
function parentGroupOf(id, side){
  return groupStore(side).find(x => isGroupNode(x) && Array.isArray(x.children) && x.children.indexOf(id) >= 0) || null;
}
function topGroupOf(id, side){
  let cur = id, top = null, guard = 0;
  while(cur && guard++ < 40){
    const p = parentGroupOf(cur, side);
    if(!p) break;
    top = p; cur = p.floatId;
  }
  return top;
}
function isDescendantOf(id, ancestorId, side, seen){
  seen = seen || new Set();
  if(!id || !ancestorId || id === ancestorId || seen.has(id)) return false;
  seen.add(id);
  const p = parentGroupOf(id, side);
  if(!p) return false;
  return p.floatId === ancestorId || isDescendantOf(p.floatId, ancestorId, side, seen);
}
function isAncestorOf(id, childId, side){ return isDescendantOf(childId, id, side); }
function collectLeafIds(id, side, out, seen){
  out = out || []; seen = seen || new Set();
  if(!id || seen.has(id)) return out;
  seen.add(id);
  const node = findFloatNode(id, side);
  if(!node) return out;
  if(!isGroupNode(node)){ out.push(id); return out; }
  for(const cid of (node.children || [])) collectLeafIds(cid, side, out, seen);
  return out;
}
function collectNodeIds(id, side, out, seen){
  out = out || []; seen = seen || new Set();
  if(!id || seen.has(id)) return out;
  seen.add(id);
  out.push(id);
  const node = findFloatNode(id, side);
  if(isGroupNode(node)) for(const cid of (node.children || [])) collectNodeIds(cid, side, out, seen);
  return out;
}
function groupDepth(id, side){
  let d = 0, cur = id, guard = 0;
  while(cur && guard++ < 40){
    const p = parentGroupOf(cur, side);
    if(!p) break;
    d++; cur = p.floatId;
  }
  return d;
}
function leafGeomOf(id, m, artMap){
  const ref = getFloatRef(id, m, artMap);
  if(!ref || !ref.d || !ref.p || !ref.d.src) return null;
  const g = decoGeom(ref.p, ref.d);
  const rad = (g.rot || 0) * Math.PI / 180;
  const rw = g.dw * Math.abs(Math.cos(rad)) + g.dh * Math.abs(Math.sin(rad));
  const rh = g.dw * Math.abs(Math.sin(rad)) + g.dh * Math.abs(Math.cos(rad));
  return { x0: g.cx - rw / 2, y0: g.cy - rh / 2, x1: g.cx + rw / 2, y1: g.cy + rh / 2,
           cx: g.cx, cy: g.cy, dw: g.dw, dh: g.dh, rot: g.rot || 0, bb: g.bb, p: ref.p, d: ref.d, isGroup: false };
}
function nodeGeom(id, m, artMap, seen){
  seen = seen || new Set();
  if(!id || seen.has(id)) return null;
  seen.add(id);
  const node = findFloatNode(id);
  if(!isGroupNode(node)){
    const lg = leafGeomOf(id, m, artMap);
    return lg ? Object.assign(lg, { w: lg.x1 - lg.x0, h: lg.y1 - lg.y0, node }) : null;
  }
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, any = false;
  for(const cid of (node.children || [])){
    const cg = nodeGeom(cid, m, artMap, seen);
    if(!cg) continue;
    any = true;
    x0 = Math.min(x0, cg.x0); y0 = Math.min(y0, cg.y0);
    x1 = Math.max(x1, cg.x1); y1 = Math.max(y1, cg.y1);
  }
  if(!any) return null;
  return { x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2,
           w: x1 - x0, h: y1 - y0, dw: x1 - x0, dh: y1 - y0, rot: 0, isGroup: true, node };
}
function leafSnapshot(gid){
  return collectLeafIds(gid).map(id => {
    const lg = leafGeomOf(id, app.model, curArt()[app.art.side]);
    return lg ? { id, d: lg.d, p: lg.p, bb: lg.bb, cx: lg.cx, cy: lg.cy, dw: lg.dw, dh: lg.dh,
                  aspect: lg.d.aspect || 1, wFrac: lg.d.wFrac, rot: lg.d.rot || 0,
                  textSize: lg.d.text && lg.d.text.size } : null;
  }).filter(Boolean);
}
// 基于初始快照对组内所有叶子施加变换，避免连续拖动时产生累积误差
function applyGroupSnapshot(snap, mapper, finish){
  const a = curArt();
  for(const it of snap){
    const next = mapper(it);
    if(!next) continue;
    const bb = it.bb;
    if(next.cx != null) it.d.cx = (next.cx - bb.x0) / Math.max(1e-3, bb.w);
    if(next.cy != null) it.d.cy = (next.cy - bb.y0) / Math.max(1e-3, bb.h);
    if(next.dw != null){
      it.d.wFrac = next.dw / Math.max(1e-3, bb.w);
      it.d.aspect = next.dw / Math.max(0.001, next.dh != null ? next.dh : (next.dw / (it.aspect || 1)));
    }
    if(next.rot != null) it.d.rot = next.rot;
    if(next.textSize != null && it.d.text) it.d.text.size = next.textSize;
  }
  if(finish !== false) rebuildPanelDecos(a, app.art.side);
}
function snapshotGroupBBox(snap){
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, any = false;
  for(const it of snap){
    const g = decoGeom(it.p, it.d);
    const rad = (it.d.rot || 0) * Math.PI / 180;
    const rw = g.dw * Math.abs(Math.cos(rad)) + g.dh * Math.abs(Math.sin(rad));
    const rh = g.dw * Math.abs(Math.sin(rad)) + g.dh * Math.abs(Math.cos(rad));
    any = true;
    x0 = Math.min(x0, g.cx - rw / 2); y0 = Math.min(y0, g.cy - rh / 2);
    x1 = Math.max(x1, g.cx + rw / 2); y1 = Math.max(y1, g.cy + rh / 2);
  }
  return any ? { x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 } : null;
}
function rectIntersects(a, b){
  return Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0;
}
function pickNodesInRect(r){
  const m = app.model, artMap = curArt()[app.art.side] || {};
  const store = groupStore();
  const parents = new Set();
  for(const n of store) if(isGroupNode(n)) for(const cid of (n.children || [])) parents.add(cid);
  const hit = [];
  for(const n of store){
    if(!n || !n.floatId || parents.has(n.floatId)) continue;
    const g = nodeGeom(n.floatId, m, artMap);
    if(g && rectIntersects(g, r)) hit.push(n.floatId);
  }
  return hit;
}
function clearGroupSelection(){
  app.art.selGroup = null;
  app.art.marqueeSel = [];
  app.marqueeRect = null;
  if(window.__BXH_TABS__) window.__BXH_TABS__.hideGroup();
}
function selectGroup(gid){
  if(window.__BXH_CLOSE_EL_POPS__) window.__BXH_CLOSE_EL_POPS__();
  app.art.selFloat = null;
  app.art.marqueeSel = [];
  app.art.selGroup = findFloatNode(gid) && isGroupNode(findFloatNode(gid)) ? gid : null;
  if(app.art.selGroup && window.__BXH_TABS__) window.__BXH_TABS__.showGroup();
  else if(window.__BXH_TABS__) window.__BXH_TABS__.hideGroup();
  render2D(); updateGroupPanel(); renderLayerPanel();
}
function setMarqueeSelection(ids){
  if(window.__BXH_CLOSE_EL_POPS__) window.__BXH_CLOSE_EL_POPS__();
  app.art.selFloat = null;
  app.art.selGroup = null;
  app.art.marqueeSel = Array.isArray(ids) ? ids.slice() : [];
  if(app.art.marqueeSel.length && window.__BXH_TABS__) window.__BXH_TABS__.showGroup();
  else if(window.__BXH_TABS__) window.__BXH_TABS__.hideGroup();
  render2D(); updateGroupPanel(); renderLayerPanel();
}
function combineSelection(){
  const store = groupStore();
  let ids = (app.art.marqueeSel || []).filter(id => findFloatNode(id));
  // 移除已被其它选中项包含的祖先/后代冗余，保证顶层互不包含
  ids = ids.filter(id => !ids.some(other => other !== id && isAncestorOf(other, id)));
  if(ids.length < 2){ toast('请先框选至少 2 个元素'); return null; }
  const first = findFloatNode(ids[0]);
  let maxZ = 0;
  store.forEach(f => { if(f && typeof f.z === 'number') maxZ = Math.max(maxZ, f.z); });
  const gid = 'g-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  store.push({
    floatId: gid, kind: GROUP_KIND, children: ids.slice(),
    basePid: (first && first.basePid) || (app.model && app.model.panels[0] && app.model.panels[0].id) || '',
    created: Date.now(), z: maxZ + 1
  });
  selectGroup(gid);
  artChanged();
  toast('已组合 ' + ids.length + ' 个元素' + (ids.some(id => isGroupNode(findFloatNode(id))) ? '（支持嵌套）' : ''));
  return gid;
}
function ungroupSelection(){
  const gid = app.art.selGroup;
  if(!gid) return false;
  const store = groupStore();
  const idx = store.findIndex(x => isGroupNode(x) && x.floatId === gid);
  if(idx < 0) return false;
  const grp = store[idx], kids = (grp.children || []).slice();
  const parent = parentGroupOf(gid);
  if(parent) parent.children = parent.children.reduce((acc, c) => acc.concat(c === gid ? kids : [c]), []);
  store.splice(idx, 1);
  app.art.selGroup = null;
  app.art.marqueeSel = kids;
  if(parent){
    app.art.marqueeSel = [];
    selectGroup(parent.floatId);
  } else {
    render2D(); updateGroupPanel(); renderLayerPanel();
  }
  artChanged();
  toast('已拆分组');
  return true;
}
function deleteGroupById(gid){
  const store = groupStore();
  const ids = new Set(collectNodeIds(gid));
  if(!ids.size) return false;
  const locked = (curArt()[app.art.side] || {}).lockedFloats;
  if(locked) ids.forEach(id => delete locked[id]);
  clearDecoByFloatIds(curArt(), app.art.side, ids);
  if(!app.art.deletedIds) app.art.deletedIds = new Set();
  ids.forEach(id => app.art.deletedIds.add(id));
  const before = store.length;
  app.art.byDef[app.defId].floats[app.art.side] = store.filter(x => !x || !ids.has(x.floatId));
  app.art.selGroup = null; app.art.marqueeSel = []; app.art.selFloat = null;
  if(window.__BXH_TABS__) window.__BXH_TABS__.hideGroup();
  if(before === app.art.byDef[app.defId].floats[app.art.side].length) return false;
  artChanged();
  toast('已删除组及其元素');
  return true;
}
// 对齐目标：选中组→对齐其直接子项；框选多选→对齐所选顶层节点
function alignSelection(mode){
  let ids = app.art.selGroup
    ? ((findFloatNode(app.art.selGroup) || {}).children || []).slice()
    : (app.art.marqueeSel || []).slice();
  ids = ids.filter(id => findFloatNode(id));
  if(ids.length < 2) return;
  const m = app.model, artMap = curArt()[app.art.side] || {};
  const geoms = ids.map(id => ({ id, g: nodeGeom(id, m, artMap) })).filter(x => x.g);
  if(geoms.length < 2) return;
  const x0 = Math.min(...geoms.map(x => x.g.x0)), x1 = Math.max(...geoms.map(x => x.g.x1));
  const y0 = Math.min(...geoms.map(x => x.g.y0)), y1 = Math.max(...geoms.map(x => x.g.y1));
  for(const { id, g } of geoms){
    let dx = 0, dy = 0;
    if(mode === 'left') dx = x0 - g.x0;
    else if(mode === 'hcenter') dx = (x0 + x1) / 2 - g.cx;
    else if(mode === 'right') dx = x1 - g.x1;
    else if(mode === 'top') dy = y0 - g.y0;
    else if(mode === 'vcenter') dy = (y0 + y1) / 2 - g.cy;
    else if(mode === 'bottom') dy = y1 - g.y1;
    if(Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) continue;
    const snap = leafSnapshot(id);
    applyGroupSnapshot(snap, it => ({ cx: it.cx + dx, cy: it.cy + dy }), false);
  }
  rebuildPanelDecos(curArt(), app.art.side);
  artChanged();
}
function groupSelSvg(gid, g, mirror, k){
  const f = n => n.toFixed(3);
  const bb = app.model.bbox;
  const mx = x => mirror ? (bb.x0 + bb.x1 - x) : x;
  const X0 = Math.min(mx(g.x0), mx(g.x1)), X1 = Math.max(mx(g.x0), mx(g.x1));
  const hw = (X1 - X0) / 2, hh = (g.y1 - g.y0) / 2, cx = (X0 + X1) / 2, cy = (g.y0 + g.y1) / 2;
  const gidEsc = escapeHtml(gid);
  const lw = 1.8 * k, rS = 4.5 * k;
  let s = '<g id="groupSel" data-group="' + gidEsc + '">';
  s += '<rect data-act="gmove" data-group="' + gidEsc + '" x="' + f(X0) + '" y="' + f(g.y0) + '" width="' + f(X1 - X0) + '" height="' + f(g.y1 - g.y0) +
       '" fill="rgba(240,125,26,0.045)" stroke="#f07d1a" stroke-width="' + f(lw) + '" pointer-events="all"/>';
  const hs = [['nw', -hw, -hh, 'nwse-resize'], ['n', 0, -hh, 'ns-resize'], ['ne', hw, -hh, 'nesw-resize'],
              ['e', hw, 0, 'ew-resize'], ['se', hw, hh, 'nwse-resize'], ['s', 0, hh, 'ns-resize'],
              ['sw', -hw, hh, 'nesw-resize'], ['w', -hw, 0, 'ew-resize']];
  hs.forEach(([h, x, y, cur]) => {
    s += '<rect data-act="gscale" data-group="' + gidEsc + '" data-handle="' + h + '" x="' + f(cx + x - rS) + '" y="' + f(cy + y - rS) +
         '" width="' + f(2 * rS) + '" height="' + f(2 * rS) + '" rx="' + f(1 * k) + '" fill="#f07d1a" stroke="#fff" stroke-width="' + f(0.9 * k) +
         '" pointer-events="all" style="cursor:' + cur + '"/>';
  });
  const ry = g.y1 + 20 * k;
  s += '<line x1="' + f(cx) + '" y1="' + f(g.y1) + '" x2="' + f(cx) + '" y2="' + f(ry - 8 * k) + '" stroke="#f07d1a" stroke-width="' + f(lw) + '" pointer-events="none"/>';
  s += '<circle cx="' + f(cx) + '" cy="' + f(ry) + '" r="' + f(8 * k) + '" fill="#f07d1a" stroke="#fff" stroke-width="' + f(1.2 * k) +
       '" data-act="grotate" data-group="' + gidEsc + '" pointer-events="all" style="cursor:grab"/>';
  s += '<text x="' + f(cx) + '" y="' + f(ry + 3.4 * k) + '" text-anchor="middle" font-size="' + f(11 * k) + '" fill="#fff" pointer-events="none">↻</text>';
  const tagW = 28 * k, tagH = 15 * k, tagX = X1 + 6 * k, tagY = g.y0 - tagH;
  s += '<rect data-gp-tag="rect" x="' + f(tagX) + '" y="' + f(tagY) + '" width="' + f(tagW) + '" height="' + f(tagH) + '" rx="' + f(3 * k) + '" fill="#f07d1a" pointer-events="none"/>';
  s += '<text data-gp-tag="text" x="' + f(tagX + tagW / 2) + '" y="' + f(tagY + tagH * 0.72) + '" text-anchor="middle" font-size="' + f(10 * k) + '" font-weight="600" fill="#fff" pointer-events="none">组</text>';
  s += '</g>';
  return s;
}
// 框选动态矩形：拖拽期间用 DOM 增量更新，不重建整张 SVG
function marqueeBoxGeom(r, mirror){
  const bb = app.model.bbox;
  const mx = x => mirror ? (bb.x0 + bb.x1 - x) : x;
  const X0 = Math.min(mx(r.x0), mx(r.x1)), X1 = Math.max(mx(r.x0), mx(r.x1));
  return { x: X0, y: Math.min(r.y0, r.y1), w: X1 - X0, h: Math.abs(r.y1 - r.y0) };
}
function paintMarqueeBox(){
  const r = app.marqueeRect;
  const old = els.stage && els.stage.querySelector('#marqueeBox');
  if(!r || !app.model || !app.model.bbox){ if(old) old.remove(); return; }
  const k = app.view.w / Math.max(50, app.Wpx);
  const g = marqueeBoxGeom(r, app.art.side === 'back');
  const fv = n => Number(n).toFixed(3);
  let box = old;
  if(!box){
    box = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    box.setAttribute('id', 'marqueeBox');
    box.setAttribute('pointer-events', 'none');
    box.innerHTML = '<rect class="mb-rect" fill="rgba(240,125,26,0.11)" stroke="#f07d1a" pointer-events="none"/>' +
      '<g class="mb-label" style="display:none" pointer-events="none">' +
      '<rect class="mb-bg" fill="#f07d1a"/>' +
      '<text class="mb-txt" font-weight="600" fill="#fff" text-anchor="middle"></text></g>';
    stageLayers().scene.appendChild(box);
  }
  const rect = box.querySelector('.mb-rect');
  rect.setAttribute('x', fv(g.x)); rect.setAttribute('y', fv(g.y));
  rect.setAttribute('width', fv(g.w)); rect.setAttribute('height', fv(g.h));
  rect.setAttribute('stroke-width', fv(1.2 * k));
  rect.setAttribute('stroke-dasharray', fv(4 * k) + ' ' + fv(3 * k));
  const label = box.querySelector('.mb-label');
  const dragged = g.w > 3 * k || g.h > 3 * k;
  if(label) label.style.display = dragged ? '' : 'none';
  if(dragged){
    const n = pickNodesInRect(r).length;
    const tw = 58 * k, th = 16 * k, tx = g.x + g.w + 5 * k, ty = g.y - th;
    const bg = label.querySelector('.mb-bg');
    bg.setAttribute('x', fv(tx)); bg.setAttribute('y', fv(ty));
    bg.setAttribute('width', fv(tw)); bg.setAttribute('height', fv(th));
    bg.setAttribute('rx', fv(3 * k));
    const txt = label.querySelector('.mb-txt');
    txt.setAttribute('x', fv(tx + tw / 2)); txt.setAttribute('y', fv(ty + th * 0.72));
    txt.setAttribute('font-size', fv(9.5 * k));
    txt.textContent = '框选 ' + n + ' 个';
  }
}
function selectionSvg(m, artMap, mirror, k){
  const f = n => n.toFixed(3);
  const bb = app.model.bbox;
  const mx = x => mirror ? (bb.x0 + bb.x1 - x) : x;
  let s = '';
  if(app.art.selGroup && !app.art.selFloat){
    const g = nodeGeom(app.art.selGroup, m, artMap);
    if(g) s += groupSelSvg(app.art.selGroup, g, mirror, k);
  } else if(app.art.marqueeSel && app.art.marqueeSel.length){
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, any = false;
    for(const id of app.art.marqueeSel){
      const g = nodeGeom(id, m, artMap);
      if(!g) continue;
      any = true;
      x0 = Math.min(x0, g.x0); y0 = Math.min(y0, g.y0); x1 = Math.max(x1, g.x1); y1 = Math.max(y1, g.y1);
      const X0 = Math.min(mx(g.x0), mx(g.x1)), X1 = Math.max(mx(g.x0), mx(g.x1));
      s += '<rect x="' + f(X0) + '" y="' + f(g.y0) + '" width="' + f(X1 - X0) + '" height="' + f(g.y1 - g.y0) +
           '" fill="rgba(240,125,26,0.08)" stroke="#f07d1a" stroke-width="' + f(1.2 * k) + '" pointer-events="none"/>';
    }
    if(any){
      const X0 = Math.min(mx(x0), mx(x1)), X1 = Math.max(mx(x0), mx(x1));
      s += '<rect id="marqueeSelBox" x="' + f(X0) + '" y="' + f(y0) + '" width="' + f(X1 - X0) + '" height="' + f(y1 - y0) +
           '" fill="none" stroke="#f07d1a" stroke-width="' + f(1.5 * k) + '" stroke-dasharray="' + f(5 * k) + ' ' + f(3 * k) + '" pointer-events="none"/>';
      const tw = 56 * k, th = 16 * k, tx = X1 + 5 * k, ty = y0 - th;
      s += '<rect x="' + f(tx) + '" y="' + f(ty) + '" width="' + f(tw) + '" height="' + f(th) + '" rx="' + f(3 * k) + '" fill="#f07d1a" pointer-events="none"/>';
      s += '<text x="' + f(tx + tw / 2) + '" y="' + f(ty + th * 0.72) + '" text-anchor="middle" font-size="' + f(9.5 * k) +
           '" font-weight="600" fill="#fff" pointer-events="none">已选 ' + app.art.marqueeSel.length + '</text>';
    }
  }
  if(app.marqueeRect){
    const r = app.marqueeRect, g = marqueeBoxGeom(r, mirror);
    s += '<g id="marqueeBox" pointer-events="none">';
    s += '<rect class="mb-rect" x="' + f(g.x) + '" y="' + f(g.y) + '" width="' + f(g.w) + '" height="' + f(g.h) +
         '" fill="rgba(240,125,26,0.11)" stroke="#f07d1a" stroke-width="' + f(1.2 * k) +
         '" stroke-dasharray="' + f(4 * k) + ' ' + f(3 * k) + '" pointer-events="none"/>';
    const dragged = g.w > 3 * k || g.h > 3 * k;
    const tw = 58 * k, th = 16 * k, tx = g.x + g.w + 5 * k, ty = g.y - th;
    // 始终输出 .mb-label，避免 paintMarqueeBox() 增量更新时找不到节点抛错
    s += '<g class="mb-label" pointer-events="none"' + (dragged ? '' : ' style="display:none"') + '>' +
         '<rect class="mb-bg" x="' + f(tx) + '" y="' + f(ty) + '" width="' + f(tw) + '" height="' + f(th) +
         '" rx="' + f(3 * k) + '" fill="#f07d1a" pointer-events="none"/>' +
         '<text class="mb-txt" x="' + f(tx + tw / 2) + '" y="' + f(ty + th * 0.72) +
         '" font-size="' + f(9.5 * k) + '" font-weight="600" fill="#fff" text-anchor="middle" pointer-events="none">框选 ' +
         pickNodesInRect(r).length + ' 个</text></g>';
    s += '</g>';
  }
  return s;
}
function updateGroupPanel(){
  const setText = (id, v) => { const e = document.getElementById(id); if(e) e.textContent = v; };
  const combine = document.getElementById('gpCombine'), ungroup = document.getElementById('gpUngroup');
  const alignWrap = document.getElementById('gpAlignWrap');
  const tip = document.getElementById('gpTip'), tree = document.getElementById('gpTree');
  const nSel = (app.art.marqueeSel || []).length;
  if(combine){ combine.hidden = nSel < 2; combine.textContent = '组合所选' + (nSel >= 2 ? ' (' + nSel + ')' : ''); }
  if(ungroup) ungroup.hidden = !app.art.selGroup;
  if(alignWrap) alignWrap.hidden = !!app.art.selGroup || nSel < 2;
  if(tip){
    if(app.art.selGroup){
      const gid = app.art.selGroup, leaves = collectLeafIds(gid), depth = groupDepth(gid);
      tip.textContent = '已选中组：含 ' + leaves.length + ' 个元素' + (depth ? '（第 ' + (depth + 1) + ' 层嵌套）' : '') +
        '。可直接拖动 / 缩放 / 旋转整组，或点「拆分组」解除当前层组合。';
    } else if(nSel >= 2){
      tip.textContent = '已框选 ' + nSel + ' 个顶层元素，点击「组合所选」即可成组；组可继续与其它元素或组嵌套组合。';
    } else {
      tip.textContent = '在画布空白处按住鼠标拖拽框选多个元素，即可组合成组；点击组内元素会选中整个组。';
    }
  }
  if(tree){
    const store = groupStore();
    const groups = store.filter(isGroupNode);
    if(!groups.length){ tree.innerHTML = '<div class="gp-tree-empty">当前面还没有组合</div>'; }
    else {
      const top = groups.filter(g => !parentGroupOf(g.floatId));
      const renderItem = (gid, indent) => {
        const node = findFloatNode(gid); if(!isGroupNode(node)) return '';
        const leaves = collectLeafIds(gid).length;
        let html = '<div class="gp-tree-item" data-gp-tree="' + escapeHtml(gid) + '" style="padding-left:' + (4 + indent * 12) + 'px">' +
          '<span>▣</span><b>组</b><span>(' + leaves + ' 个元素)</span></div>';
        for(const cid of (node.children || [])) if(isGroupNode(findFloatNode(cid))) html += renderItem(cid, indent + 1);
        return html;
      };
      tree.innerHTML = top.map(g => renderItem(g.floatId, 0)).join('');
    }
  }
}
function bindGroupPanel(){
  const on = (id, evt, fn) => { const n = document.getElementById(id); if(n && !n.dataset.gpBound){ n.dataset.gpBound = '1'; n.addEventListener(evt, fn); } };
  on('gpCombine', 'click', combineSelection);
  on('gpUngroup', 'click', ungroupSelection);
  const alignRow = document.getElementById('gpAlign');
  if(alignRow && !alignRow.dataset.gpBound){
    alignRow.dataset.gpBound = '1';
    alignRow.addEventListener('click', e => {
      const b = e.target.closest('[data-gp-align]');
      if(b) alignSelection(b.getAttribute('data-gp-align'));
    });
  }
  const tree = document.getElementById('gpTree');
  if(tree && !tree.dataset.gpBound){
    tree.dataset.gpBound = '1';
    tree.addEventListener('click', e => {
      const b = e.target.closest('[data-gp-tree]');
      if(b) selectGroup(b.getAttribute('data-gp-tree'));
    });
  }
}
// 选中/取消选中刀版上的浮层元素（与面选中独立，不高亮面）
function selectFloat(floatId){
  if(floatId){
    const top = topGroupOf(floatId);
    if(top) return selectGroup(top.floatId);  // 点组内元素 → 选中其最外层组
  }
  if(window.__BXH_CLOSE_EL_POPS__) window.__BXH_CLOSE_EL_POPS__();
  app.art.selFloat = floatId || null;
  app.art.selGroup = null;
  app.art.marqueeSel = [];
  if(floatId){
    if(app.art.sel) clearSelection();
    const ref = app.model ? getFloatRef(floatId, app.model, curArt()[app.art.side]) : null;
    const isText = !!(ref && ref.d && ref.d.text);
    if(window.__BXH_TABS__){ isText ? window.__BXH_TABS__.showText() : window.__BXH_TABS__.showElement(); }
  } else if(window.__BXH_TABS__){
    window.__BXH_TABS__.hideElement();
    window.__BXH_TABS__.hideText();
    window.__BXH_TABS__.hideGroup();
  }
  render2D();
  updateElementPanel();
  updateTextPanel();
  updateGroupPanel();
  renderLayerPanel();
}
// 按 floatId 删除浮层元素（右侧删除按钮与 Delete 快捷键共用）
function deleteFloatById(fid){
  if(!fid || !app.model) return false;
  const a = curArt(), side = app.art.side, store = ensureFloatStore(a);
  const kill = new Set([fid]);
  clearDecoByFloatIds(a, side, kill);
  if(!app.art.deletedIds) app.art.deletedIds = new Set();
  app.art.deletedIds.add(fid);
  const before = store[side].length;
  store[side] = store[side].filter(f => !f || f.floatId !== fid);
  let found = store[side].length !== before;
  if(!found){
    const map = a[side] || {};
    for(const pid of Object.keys(map)){
      const d = map[pid];
      if(d && d.floatId === fid){ d.src = ''; d.dataSrc = ''; d.origName = ''; d.floatId = ''; delete map[pid]; found = true; }
    }
  }
  if(found){
    // 同步清理所在组的子引用，避免出现悬空节点（不再调 ensureFloatStore，防止单槽残留复活）
    const st = store[side];
    for(let i = st.length - 1; i >= 0; i--){
      const n = st[i];
      if(isGroupNode(n)){
        n.children = (n.children || []).filter(c => c !== fid);
        if(!n.children.length){
          st.splice(i, 1);
          if(app.art.selGroup === n.floatId) app.art.selGroup = null;
        }
      }
    }
    app.art.marqueeSel = (app.art.marqueeSel || []).filter(c => c !== fid);
    rebuildPanelDecos(a, side);
    selectFloat(null);
    artChanged();
    toast('已删除元素');
  }
  return found;
}
// 屏幕指针 → 展开图模型坐标（与画布浮层拖拽同源：内侧视图做水平镜像换算）
function clientToArtModel(clientX, clientY){
  if(!els.stage) return null;
  const pt = els.stage.createSVGPoint(); pt.x = clientX; pt.y = clientY;
  const ctm = els.stage.getScreenCTM(); if(!ctm) return null;
  const q = pt.matrixTransform(ctm.inverse());
  if(app.art.side === 'back' && app.model && app.model.bbox){
    const bb = app.model.bbox;
    return [bb.x0 + bb.x1 - q.x, q.y];
  }
  return [q.x, q.y];
}
// 浮层几何命中：同点重叠时优先 z 高、面积小的元素，避免大透明 PNG 的矩形盖住小花边/文字
function hitFloatAtModel(x, y){
  if(!app.model || !app.model.bbox) return null;
  const bb = app.model.bbox, mirror = app.art.side === 'back';
  const mx = v => mirror ? (bb.x0 + bb.x1 - v) : v;
  const hits = [];
  for(const it of floatLayersOf(app.art.side)){
    const cx = mx(it.cx), cy = it.cy;
    const rad = (mirror && !it.isText ? -(it.rot || 0) : (it.rot || 0)) * Math.PI / 180;
    const dx = x - cx, dy = y - cy;
    const lx = dx * Math.cos(rad) + dy * Math.sin(rad);
    const ly = -dx * Math.sin(rad) + dy * Math.cos(rad);
    if(Math.abs(lx) <= it.dw / 2 + 0.6 && Math.abs(ly) <= it.dh / 2 + 0.6)
      hits.push({ key: it.key, z: it.z || 0, area: it.dw * it.dh });
  }
  if(!hits.length) return null;
  // 面积最小的命中优先：小花边/文字不会被上层大透明 PNG 的矩形吞掉；选大图可点其空白区域或从图层面板点选
  hits.sort((a, b) => (a.area - b.area) || (b.z - a.z));
  return hits[0].key;
}
function pointInPoly(x, y, pts){
  let inside = false;
  for(let i = 0, j = pts.length - 1; i < pts.length; j = i++){
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if(((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-9) + xi)) inside = !inside;
  }
  return inside;
}
// 落点所在面（重叠时取面积更小、更具体的面）；不在任何面内则吸附到最近的面
function panelAtArtPoint(x, y){
  if(!app.model || !app.model.panels || !app.model.panels.length) return null;
  let hit = null, bestArea = Infinity;
  for(const p of app.model.panels){
    if(!pointInPoly(x, y, p.pts)) continue;
    const bb = panelBBox(p.pts), area = bb.w * bb.h;
    if(area < bestArea){ bestArea = area; hit = p; }
  }
  if(hit) return hit;
  let nearest = null, bestD = Infinity;
  for(const p of app.model.panels){
    const bb = panelBBox(p.pts);
    const dx = Math.max(bb.x0 - x, 0, x - bb.x1), dy = Math.max(bb.y0 - y, 0, y - bb.y1);
    const d = dx * dx + dy * dy;
    if(d < bestD){ bestD = d; nearest = p; }
  }
  return nearest;
}
function clampToPanel(pt, p){
  const bb = panelBBox(p.pts);
  return [Math.max(bb.x0, Math.min(bb.x1, pt[0])), Math.max(bb.y0, Math.min(bb.y1, pt[1]))];
}
// 点击素材格子：把该矢量/位图浮贴到刀版上；dropPt 为拖拽落点（模型坐标），缺省则沿用点击铺满逻辑
function applyAssetToPanel(src, name, dropPt){
  if(app.dxf || !app.model || !app.model.panels || !app.model.panels.length){ toast('请先加载刀版'); return; }
  const dropPanel = dropPt ? panelAtArtPoint(dropPt[0], dropPt[1]) : null;
  const dropXY = dropPanel ? clampToPanel(dropPt, dropPanel) : null;
  let p = dropPanel || (app.art.sel && app.model.byId[app.art.sel]);
  if(!p){
    let best = null, bestArea = -1;
    for(const q of app.model.panels){
      const bb = panelBBox(q.pts);
      const area = bb.w * bb.h;
      if(area > bestArea){ bestArea = area; best = q; }
    }
    p = best;   // 仅用面积最大的面作为落点计算位置，不选中、不高亮任何面
  }
  if(!p) return;
  const defIdAtClick = app.defId, pidAtClick = p.id;
  const doApply = (nw, nh) => {
    if(app.defId !== defIdAtClick || !app.model || !app.model.byId[pidAtClick]) return;
    const target = app.model.byId[pidAtClick];
    const w = nw || 1, h = nh || 1;
    const tb = panelBBox(target.pts);
    const cover = Math.max(tb.w / w, tb.h / h);
    const absW = w * cover, absH = h * cover;
    const stepX = Math.max(12, absW * 0.18), stepY = Math.max(12, absH * 0.18);
    const existing = floatLayersOf(app.art.side);
    let dx = 0, dy = 0;
    if(dropXY){
      dx = dropXY[0] - (tb.x0 + tb.w / 2);
      dy = dropXY[1] - (tb.y0 + tb.h / 2);
    } else {
      // 连续点击素材时错开落点，避免新元素完全盖住前面放置的元素
      for(let i = 0; i < 24; i++){
        const X = tb.x0 + tb.w / 2 + dx, Y = tb.y0 + tb.h / 2 + dy;
        if(!existing.some(L => Math.abs(L.cx - X) < stepX && Math.abs(L.cy - Y) < stepY)) break;
        dx += stepX; dy += stepY;
      }
    }
    const floatId = 'fl_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    const count = assignFloatDeco(src, name, w, h, target, floatId, undefined, dx, dy, dropXY ? 'drop' : undefined);
    artChanged();
    selectFloat(floatId);   // 新元素自动进入选中态，右侧自动切到「元素」tab
    toast(dropXY ? ('已放到「' + panelLabel(target) + '」指定位置')
      : ('已放到「' + panelLabel(target) + '」等 ' + count + ' 个面的' + (app.art.side === 'front' ? '正面' : '背面')));
  };
  const im = getArtImage(src);
  if(im && im.complete && im.naturalWidth){ doApply(im.naturalWidth, im.naturalHeight); }
  else {
    const probe = new Image();
    probe.onload = () => doApply(probe.naturalWidth || 1, probe.naturalHeight || 1);
    probe.onerror = () => toast('素材读取失败，请重试');
    probe.src = src;
    artImgs[src] = probe;
  }
}
function pickAsset(kind, key, dropPt){
  if(kind === 'vector'){
    const a = VECTOR_ASSETS[key];
    if(a) applyAssetToPanel(svgToDataUri(a.svg), a.name, dropPt);
  } else if(kind === 'ai'){
    const item = (app.aiAssetLib || []).find(x => x.id === key);
    if(!item) return;
    if(item.kind === 'vector'){
      const apply = svgText => applyAssetToPanel(svgToDataUri(svgText), item.name || 'AI矢量', dropPt);
      if(item.svg) apply(item.svg);
      else if(item.url) fetch(item.url).then(r => r.text()).then(t => { item.svg = t; apply(t); }).catch(() => toast('AI 矢量读取失败'));
    } else {
      aiAssetSrc(item).then(src => { if(src) applyAssetToPanel(src, item.name || 'AI生图', dropPt); else toast('AI 生图读取失败，请检查 7107 本地服务'); });
    }
  } else if(kind === 'custom' || kind === 'bitmap'){
    const item = app.assetLib.find(x => x.id === key);
    if(!item) return;
    if(item.kind === 'vector'){
      const src = item.svg ? svgToDataUri(item.svg) : '';
      if(src) applyAssetToPanel(src, item.name || '矢量', dropPt);
      else if(item.url) fetch(item.url).then(r => r.text()).then(t => applyAssetToPanel(svgToDataUri(t), item.name || '矢量', dropPt));
    } else {
      assetSrc(item).then(src => { if(src) applyAssetToPanel(src, item.name || '位图', dropPt); });
    }
  }
}
function sanitizeSvg(text){
  if(!text || text.indexOf('<svg') < 0) return null;
  let doc;
  try { doc = new DOMParser().parseFromString(text, 'image/svg+xml'); }
  catch(_){ return null; }
  if(!doc || doc.querySelector('parsererror')) return null;
  const root = doc.documentElement;
  if(!root || root.tagName.toLowerCase() !== 'svg') return null;
  const banned = new Set(['script','foreignobject','iframe','object','embed','link','style','image','animate','animatetransform','set','audio','video']);
  root.querySelectorAll('*').forEach(el => {
    if(banned.has(el.tagName.toLowerCase())){ el.remove(); return; }
    Array.from(el.attributes).forEach(a => {
      const n = a.name.toLowerCase();
      const v = String(a.value || '').replace(/\s+/g, '').toLowerCase();
      if(n.startsWith('on') || v.startsWith('javascript:') || v.startsWith('data:text/html')) el.removeAttribute(a.name);
    });
  });
  Array.from(root.attributes).forEach(a => {
    if(a.name.toLowerCase().startsWith('on')) root.removeAttribute(a.name);
  });
  if(!root.getAttribute('viewBox')){
    const w = parseFloat(root.getAttribute('width')) || 48;
    const h = parseFloat(root.getAttribute('height')) || 48;
    root.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
  }
  root.setAttribute('width', '100%');
  root.setAttribute('height', '100%');
  return new XMLSerializer().serializeToString(root);
}
function renderVectorAssets(){
  const g = els.assetVectorGrid; if(!g) return;
  g.innerHTML = '';
  const up = document.createElement('button');
  up.type = 'button';
  up.className = 'asset-upload';
  up.title = '上传 SVG 矢量素材';
  up.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg><span>上传 SVG</span>';
  up.addEventListener('click', () => { if(els.fileVector) els.fileVector.click(); });
  g.appendChild(up);
  libVectors().forEach(a => {
    const cell = document.createElement('div');
    cell.className = 'asset-cell';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'asset-card asset-vector';
    b.title = (a.name || '矢量') + '（全局共享）';
    b.dataset.assetKind = 'custom'; b.dataset.assetKey = a.id;
    b.innerHTML = a.svg || '';
    if(!a.svg && a.url){
      fetch(a.url).then(r => r.text()).then(t => { a.svg = t; b.innerHTML = t; }).catch(() => {});
    }
    b.addEventListener('click', () => pickAsset('custom', a.id));
    cell.appendChild(b);
    const del = document.createElement('button');
    del.className = 'tex-del';
    del.type = 'button';
    del.title = '从全局素材库删除这个矢量';
    del.textContent = '×';
    del.addEventListener('click', e => { e.stopPropagation(); deleteGlobalAsset(a.id); toast('已从全局素材库删除'); });
    cell.appendChild(del);
    g.appendChild(cell);
  });
  VECTOR_ASSETS.forEach((a, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'asset-card asset-vector';
    b.title = a.name;
    b.dataset.assetKind = 'vector'; b.dataset.assetKey = String(i);
    b.innerHTML = a.svg;
    b.addEventListener('click', () => pickAsset('vector', i));
    g.appendChild(b);
  });
}
function renderBitmapAssets(){
  const g = els.assetBitmapGrid; if(!g) return;
  g.innerHTML = '';
  const up = document.createElement('button');
  up.type = 'button';
  up.className = 'asset-upload';
  up.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg><span>上传位图</span><small class="asset-upload-tip">支持 JPG / PNG / WebP，≤3MB</small>';
  up.addEventListener('click', () => { if(els.fileAsset) els.fileAsset.click(); });
  g.appendChild(up);
  libBitmaps().forEach((item, idx) => {
    const cell = document.createElement('div');
    cell.className = 'asset-cell';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'asset-card asset-bmp';
    b.title = (item.name || '位图 ' + (idx + 1)) + '（全局共享，可作素材或纹理）';
    b.dataset.assetKind = 'bitmap'; b.dataset.assetKey = item.id;
    const thumb = window.BoxWebImage ? window.BoxWebImage.thumbUrl(item.url || item.dataSrc) : (item.url || item.dataSrc);
    b.innerHTML = '<span class="asset-bmp-img" style="background-image:url(\'' + thumb + '\')"></span><span class="asset-bmp-title">位图 ' + (idx + 1) + '</span>';
    b.addEventListener('click', () => pickAsset('bitmap', item.id));
    cell.appendChild(b);
    const del = document.createElement('button');
    del.className = 'tex-del';
    del.type = 'button';
    del.title = '从全局素材库删除这张位图';
    del.textContent = '×';
    del.addEventListener('click', e => { e.stopPropagation(); deleteGlobalAsset(item.id); toast('已从全局素材库删除'); });
    cell.appendChild(del);
    g.appendChild(cell);
  });
}
function bindAssetPanel(){
  if(els.assetTabs){
    els.assetTabs.addEventListener('click', e => {
      const b = e.target.closest('.surface-tab'); if(!b) return;
      assetState.tab = b.dataset.asset || 'vector';
      saveConfig({ assetTab: assetState.tab });
      els.assetTabs.querySelectorAll('.surface-tab').forEach(x => x.classList.toggle('active', x === b));
      if(els.assetPaneVector) els.assetPaneVector.classList.toggle('active', assetState.tab === 'vector');
      if(els.assetPaneFont) els.assetPaneFont.classList.toggle('active', assetState.tab === 'font');
      if(els.assetPaneBitmap) els.assetPaneBitmap.classList.toggle('active', assetState.tab === 'bitmap');
      if(els.assetPaneAI) els.assetPaneAI.classList.toggle('active', assetState.tab === 'ai');
    });
  }
  if(els.fileAsset && !els.fileAsset.dataset.bound){
    els.fileAsset.dataset.bound = '1';
    els.fileAsset.addEventListener('change', () => {
      const file = els.fileAsset.files && els.fileAsset.files[0];
      els.fileAsset.value = '';
      if(!file) return;
      const err = checkUploadImage(file);
      if(err){ toast(err); return; }
      const rd = new FileReader();
      rd.onload = () => {
        const src = String(rd.result || '');
        if(src.indexOf('data:image/') !== 0){ toast('图片读取失败'); return; }
        const probe = new Image();
        probe.onload = () => {
          if(!probe.naturalWidth || !probe.naturalHeight){ toast('无法识别这张图片'); return; }
          uploadGlobalAsset({ name: file.name.replace(/\.[^.]+$/, ''), dataSrc: src, kind: 'bitmap' })
            .then(() => toast('已添加位图到全局素材库，所有盒型共享'));
        };
        probe.onerror = () => toast('无法解析这张图片，请换一张 JPG / PNG / WebP 图');
        probe.src = src;
      };
      rd.onerror = () => toast('图片读取失败，请重试');
      rd.readAsDataURL(file);
    });
  }
  if(els.fileVector && !els.fileVector.dataset.bound){
    els.fileVector.dataset.bound = '1';
    els.fileVector.addEventListener('change', () => {
      const file = els.fileVector.files && els.fileVector.files[0];
      els.fileVector.value = '';
      if(!file) return;
      const isSvg = /\.svg$/i.test(file.name) || file.type === 'image/svg+xml';
      if(!isSvg){ toast('只能上传 SVG 格式矢量素材'); return; }
      if(file.size > 3 * 1024 * 1024){ toast('SVG 文件不能超过 3MB'); return; }
      const rd = new FileReader();
      rd.onload = () => {
        const clean = sanitizeSvg(String(rd.result || ''));
        if(!clean){ toast('无法解析这个 SVG 文件'); return; }
        const name = file.name.replace(/\.svg$/i, '');
        uploadGlobalAsset({ name: name, kind: 'vector', svg: clean })
          .then(() => toast('已上传 SVG 到全局素材库，点击网格即可贴到刀版'));
      };
      rd.onerror = () => toast('SVG 读取失败，请重试');
      rd.readAsText(file, 'utf-8');
    });
  }
  // 恢复全局配置缓存：用户上次选择的「矢量 / 字体 / 位图 / AI生图」标签
  els.assetTabs.querySelectorAll('.surface-tab').forEach(x => x.classList.toggle('active', x.dataset.asset === assetState.tab));
  if(els.assetPaneVector) els.assetPaneVector.classList.toggle('active', assetState.tab === 'vector');
  if(els.assetPaneFont) els.assetPaneFont.classList.toggle('active', assetState.tab === 'font');
  if(els.assetPaneBitmap) els.assetPaneBitmap.classList.toggle('active', assetState.tab === 'bitmap');
  if(els.assetPaneAI) els.assetPaneAI.classList.toggle('active', assetState.tab === 'ai');
  renderVectorAssets();
  renderBitmapAssets();
  renderAIAssets();
  bindAssetDrag();
}

/* ---------------- 素材按住拖拽到画布指定位置（矢量 / 字体 / 位图 / AI生图） ---------------- */
let assetDrag = null, assetDragSuppressClick = 0, assetDragBound = false;
function bindAssetDrag(){
  if(assetDragBound) return;
  assetDragBound = true;
  const payloadOf = card => {
    if(card.classList.contains('font-card')) return { kind: 'font', key: card.dataset.font };
    const kind = card.dataset.assetKind;
    return kind ? { kind, key: card.dataset.assetKey } : null;
  };
  const ghostHtml = card => {
    if(card.classList.contains('font-card')){
      const s = card.querySelector('.font-sample');
      return s ? s.innerHTML : '<span style="font-size:22px;font-weight:700">字</span>';
    }
    return card.innerHTML;
  };
  const overStage = (x, y) => {
    if(!els.stage) return false;
    const r = els.stage.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  };
  const cleanup = d => {
    if(d.ghost) d.ghost.remove();
    if(d.marker) d.marker.remove();
    if(d.card) d.card.classList.remove('dragging-source');
    document.body.classList.remove('asset-dragging');
  };
  // 素材卡内的缩略图 <img> 默认可被浏览器原生拖动，会触发 dragstart 并中断 pointermove，
  // 导致自定义拖拽失效；统一拦掉卡片范围内的原生拖拽，走我们的落点逻辑
  document.addEventListener('dragstart', e => {
    if(e.target && e.target.closest && e.target.closest('.asset-card, .font-card')) e.preventDefault();
  });
  document.addEventListener('pointerdown', e => {
    if(e.button !== 0) return;
    const card = e.target.closest && e.target.closest('.asset-card, .font-card');
    if(!card || card.classList.contains('asset-upload') || card.classList.contains('font-import-btn') || card.closest('.tex-del')) return;
    if(e.target && e.target.tagName === 'IMG') e.target.setAttribute('draggable', 'false');
    const payload = payloadOf(card);
    if(!payload) return;
    assetDrag = { x0: e.clientX, y0: e.clientY, payload, card, active: false, ghost: null, marker: null };
  });
  document.addEventListener('pointermove', e => {
    const d = assetDrag; if(!d) return;
    if(!d.active){
      if(Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 6) return;
      d.active = true;
      d.ghost = document.createElement('div');
      d.ghost.className = 'asset-drag-ghost';
      d.ghost.innerHTML = ghostHtml(d.card);
      document.body.appendChild(d.ghost);
      d.marker = document.createElement('div');
      d.marker.className = 'asset-drop-marker';
      d.marker.innerHTML = '<i></i><span></span>';
      document.body.appendChild(d.marker);
      d.card.classList.add('dragging-source');
      document.body.classList.add('asset-dragging');
    }
    e.preventDefault();
    d.ghost.style.left = e.clientX + 'px';
    d.ghost.style.top = e.clientY + 'px';
    const over = overStage(e.clientX, e.clientY);
    d.marker.hidden = !over;
    d.ghost.style.opacity = over ? '.55' : '.92';
    if(over){
      const pt = clientToArtModel(e.clientX, e.clientY);
      const p = pt ? panelAtArtPoint(pt[0], pt[1]) : null;
      const tag = d.marker.querySelector('span');
      if(tag) tag.textContent = p ? panelLabel(p) : '请拖到盒型面板上';
    }
  }, { passive: false });
  const finish = (e, doDrop) => {
    const d = assetDrag; assetDrag = null;
    if(!d || !d.active) return;
    assetDragSuppressClick = Date.now() + 400;
    cleanup(d);
    if(!doDrop || !overStage(e.clientX, e.clientY)) return;
    const pt = clientToArtModel(e.clientX, e.clientY);
    if(!pt) return;
    if(d.payload.kind === 'font'){
      ensureFontDownloaded(d.payload.key, () => addTextFloat(d.payload.key, pt));
    } else {
      pickAsset(d.payload.kind, d.payload.key, pt);
    }
  };
  document.addEventListener('pointerup', e => finish(e, true));
  document.addEventListener('pointercancel', e => finish(e, false));
  // 拖拽结束时吞掉可能补发的 click，避免重复添加一份素材
  document.addEventListener('click', e => {
    if(Date.now() < assetDragSuppressClick && e.target.closest && e.target.closest('.asset-card, .font-card')){
      e.stopPropagation(); e.preventDefault();
    }
  }, true);
}

/* ------------------------------ 字体库：下载状态角标与按需下载 ------------------------------ */
const FONT_CATALOG = Array.isArray(window.__BXH_FONT_CATALOG__) ? window.__BXH_FONT_CATALOG__ : [];
const FALLBACK_FONT_KEY = (FONT_CATALOG[0] && FONT_CATALOG[0].key) || 'fangyuan';
const fontState = Object.create(null);
let fontPollTimer = null;

function fontCardOf(key){
  return document.querySelector('#fontGrid .font-card[data-font="' + key + '"]');
}
function renderFontBadge(key, st){
  const card = fontCardOf(key);
  const badge = card && card.querySelector('.font-badge');
  if(!badge) return;
  const bar = card.querySelector('.font-progress > i');
  card.classList.toggle('loading', !!st.downloading);
  badge.className = 'font-badge';
  if(st.downloading){
    badge.classList.add('busy');
    badge.textContent = '下载中' + (st.progress != null ? ' ' + Math.round(st.progress * 100) + '%' : '');
  } else if(st.downloaded){
    badge.classList.add('done');
    badge.textContent = '已下载';
  } else if(st.error){
    badge.classList.add('fail');
    badge.textContent = '下载失败';
  } else {
    badge.textContent = '未下载';
  }
  if(bar) bar.style.width = (st.downloaded ? 100 : (st.progress != null ? st.progress * 100 : 0)) + '%';
}
function isFontReady(key){
  const st = fontState[key];
  return !!(st && st.downloaded);
}
function syncFontSelectOptions(){
  const sel = document.getElementById('txFont');
  if(!sel || !FONT_CATALOG.length) return;
  const prev = sel.value;
  const statusKnown = Object.keys(fontState).length > 0;
  const items = FONT_CATALOG.map(f => {
    const disabled = statusKnown && !isFontReady(f.key);
    return { key: f.key, name: f.name + (disabled ? '（未下载）' : ''), disabled };
  });
  const sig = items.map(i => i.key + '|' + (i.disabled ? '0' : '1')).join(',');
  if(sel.dataset.sig === sig) return;
  sel.dataset.sig = sig;
  sel.innerHTML = items.map(i =>
    '<option value="' + i.key + '"' + (i.disabled ? ' disabled' : '') + '>' + i.name + '</option>'
  ).join('');
  if(prev && items.some(i => i.key === prev && !i.disabled)) sel.value = prev;
  else {
    const first = items.find(i => !i.disabled);
    if(first) sel.value = first.key;
  }
}
function renderCustomFontCards(){
  const grid = document.getElementById('fontGrid'); if(!grid) return;
  Array.from(grid.querySelectorAll('.font-cell.font-custom-cell')).forEach(n => n.remove());
  Object.keys(fontState).forEach(key => {
    const st = fontState[key];
    if(!st || !st.custom || !st.downloaded) return;
    const cell = document.createElement('div');
    cell.className = 'font-cell font-custom-cell';
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'font-card font-custom'; b.dataset.font = key;
    b.setAttribute('aria-label', st.name || '自定义字体');
    b.innerHTML = '<span class="font-badge done">已下载</span><span class="font-sample">'
      + (st.thumbUrl ? '<img class="font-thumb" draggable="false" src="' + st.thumbUrl + '" alt="">' : '')
      + '</span><span class="font-progress"><i></i></span>';
    const img = b.querySelector('.font-thumb');
    const sample = b.querySelector('.font-sample');
    if(img){
      img.addEventListener('error', () => { img.remove(); sample.textContent = st.name || '自定义字体'; });
    } else {
      // 缩略图选填：未提供时用该字体本身渲染文字预览
      sample.textContent = (st.name || '自定义字体').slice(0, 4);
      sample.style.fontFamily = '"BXH-' + key + '", sans-serif';
      registerFontFace(st).then(ok => { if(!ok) sample.style.fontFamily = ''; });
    }
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'tex-del font-del';
    del.title = '删除自定义字体「' + (st.name || '自定义字体') + '」';
    del.setAttribute('aria-label', del.title);
    del.textContent = '×';
    del.addEventListener('click', e => { e.stopPropagation(); deleteCustomFont(key); });
    cell.appendChild(b);
    cell.appendChild(del);
    grid.appendChild(cell);
  });
}
async function deleteCustomFont(key){
  const st = fontState[key];
  if(!st || !st.custom) return;
  try {
    const data = await draftFetch('/api/font-delete?key=' + encodeURIComponent(key), { method: 'DELETE' }).catch(() => ({}));
    if(!data || !data.ok) throw new Error((data && data.error) || '删除失败');
    delete fontState[key];
    delete fontFacePromises['BXH-' + key];
    try { document.fonts.forEach(f => { if(f.family.replace(/^["']|["']$/g, '') === 'BXH-' + key) document.fonts.delete(f); }); } catch(_){}
    const ci = FONT_CATALOG.findIndex(f => f.key === key);
    if(ci >= 0) FONT_CATALOG.splice(ci, 1);
    renderCustomFontCards();
    syncFontSelectOptions();
    toast('已删除字体「' + (st.name || '自定义字体') + '」');
  } catch(err){ toast('删除失败：' + (err.message || '未知错误')); }
}
function mergeCustomFontStatus(fonts){
  (fonts || []).forEach(st => {
    if(!st || !st.custom || !st.downloaded) return;
    if(!FONT_CATALOG.some(f => f.key === st.key))
      FONT_CATALOG.push({ key: st.key, name: st.name, file: st.file, custom: true, thumbUrl: st.thumbUrl });
  });
  renderCustomFontCards();
}
async function loadFontStatus(){
  try {
    const data = await draftFetch('/api/fonts');
    (data.fonts || []).forEach(st => { fontState[st.key] = st; renderFontBadge(st.key, st); });
    mergeCustomFontStatus(data.fonts || []);
    syncFontSelectOptions();
    return true;
  } catch(_){ return false; }
}
const fontFacePromises = Object.create(null);
function registerFontFace(st){
  if(!st || !st.downloaded || !window.FontFace || !document.fonts) return Promise.resolve(false);
  const family = 'BXH-' + st.key;
  // 注意：document.fonts.check() 对未注册的字体族也会返回 true，必须用 FontFaceSet 实际列表判断
  let loaded = false;
  try { document.fonts.forEach(f => { if(f.family.replace(/^["']|["']$/g, '') === family && f.status === 'loaded') loaded = true; }); } catch(_){}
  if(loaded) return Promise.resolve(true);
  if(fontFacePromises[family]) return fontFacePromises[family];
  try {
    const fontUrl = (window.BoxWebImage && window.BoxWebImage.absLibUrl) ? window.BoxWebImage.absLibUrl(st.url) : st.url;
    fontFacePromises[family] = new FontFace(family, 'url("' + fontUrl + '")').load()
      .then(face => { document.fonts.add(face); return true; })
      .catch(() => { delete fontFacePromises[family]; return false; });
    return fontFacePromises[family];
  } catch(_){ return Promise.resolve(false); }
}
function pollFontDownload(key, onDone){
  clearTimeout(fontPollTimer);
  const step = async () => {
    const ok = await loadFontStatus();
    if(!ok){ fontPollTimer = setTimeout(step, 1200); return; }
    const st = fontState[key];
    if(st && st.downloading){ fontPollTimer = setTimeout(step, 250); return; }
    if(st && st.downloaded){
      await registerFontFace(st);
      const def = FONT_CATALOG.find(f => f.key === key);
      toast((def ? def.name : '字体') + ' 已下载，可以使用了');
      if(typeof onDone === 'function') onDone();
    } else if(st && st.error){
      toast('字体下载失败：' + st.error);
    }
  };
  fontPollTimer = setTimeout(step, 250);
}
async function ensureFontDownloaded(key, onReady){
  if(!key || key === 'default'){ if(typeof onReady === 'function') onReady(); return; }
  if(!FONT_CATALOG.some(f => f.key === key)) return;
  if(!(await loadFontStatus())){ toast('当前页面无法连接字体服务'); return; }
  const st = fontState[key];
  if(st && st.downloaded){
    await registerFontFace(st);
    if(typeof onReady === 'function') onReady();
    return;
  }
  if(st && st.downloading){ pollFontDownload(key, onReady); return; }
  st.downloading = true; st.progress = 0; st.error = null;
  renderFontBadge(key, st);
  try {
    await draftFetch('/api/font-download', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key })
    });
    pollFontDownload(key, onReady);
  } catch(_){
    st.downloading = false; st.error = '无法连接下载服务';
    renderFontBadge(key, st);
    toast('无法连接字体下载服务');
  }
}
function readFileAsDataUri(file){
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(new Error('读取文件失败'));
    fr.readAsDataURL(file);
  });
}
function shrinkThumbDataUri(dataUri, maxSize){
  return new Promise(resolve => {
    const im = new Image();
    im.onload = () => {
      if(im.width <= maxSize && im.height <= maxSize) return resolve(dataUri);
      const sc = Math.min(maxSize / im.width, maxSize / im.height);
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(im.width * sc)); cv.height = Math.max(1, Math.round(im.height * sc));
      cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
      resolve(cv.toDataURL('image/png'));
    };
    im.onerror = () => resolve(dataUri);
    im.src = dataUri;
  });
}
function makeDialogDraggable(dlg, head){
  if(!dlg || !head || head.dataset.dragBound) return;
  head.dataset.dragBound = '1';
  let dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
  head.addEventListener('pointerdown', e => {
    if(e.button !== 0 || (e.target && e.target.closest && e.target.closest('button'))) return;
    const r = dlg.getBoundingClientRect();
    dlg.style.transform = 'none';
    dlg.style.left = r.left + 'px';
    dlg.style.top = r.top + 'px';
    dragging = true; sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
    dlg.classList.add('dragging');
    try{ head.setPointerCapture(e.pointerId); }catch(_){}
    e.preventDefault();
  });
  head.addEventListener('pointermove', e => {
    if(!dragging) return;
    const maxX = Math.max(4, window.innerWidth - dlg.offsetWidth - 4);
    const maxY = Math.max(4, window.innerHeight - dlg.offsetHeight - 4);
    dlg.style.left = Math.min(Math.max(4, ox + e.clientX - sx), maxX) + 'px';
    dlg.style.top = Math.min(Math.max(4, oy + e.clientY - sy), maxY) + 'px';
  });
  const stop = e => {
    if(!dragging) return;
    dragging = false;
    dlg.classList.remove('dragging');
    try{ head.releasePointerCapture(e.pointerId); }catch(_){}
  };
  head.addEventListener('pointerup', stop);
  head.addEventListener('pointercancel', stop);
}
function bindFontImport(){
  const dlg = document.getElementById('fontImportDialog');
  const btn = document.getElementById('fontImportBtn');
  if(!dlg || !btn || btn.dataset.bound) return;
  btn.dataset.bound = '1';
  makeDialogDraggable(dlg, dlg.querySelector('.fi-head'));
  const fiFont = document.getElementById('fiFont');
  const fiThumb = document.getElementById('fiThumb');
  const fiName = document.getElementById('fiName');
  const fiFontName = document.getElementById('fiFontName');
  const fiThumbPreview = document.getElementById('fiThumbPreview');
  const fiThumbImg = document.getElementById('fiThumbImg');
  const fiOk = document.getElementById('fiOk');
  let fontData = null, fontName = '', thumbData = null;
  const close = () => { dlg.hidden = true; };
  btn.addEventListener('click', () => {
    fiFont.value = ''; fiThumb.value = ''; fiName.value = '';
    fiFontName.textContent = '支持 woff2 / woff / ttf / otf，最大 20MB';
    fiThumbPreview.hidden = true; fiThumbImg.removeAttribute('src');
    fontData = null; fontName = ''; thumbData = null;
    dlg.style.transform = ''; dlg.style.left = ''; dlg.style.top = '';
    dlg.hidden = false;
  });
  document.getElementById('fiClose').addEventListener('click', close);
  document.getElementById('fiCancel').addEventListener('click', close);
  document.addEventListener('pointerdown', e => {
    const t = e.target && e.target.closest ? e.target : null;
    if(!dlg.hidden && !(t && (t.closest('#fontImportDialog') || t.closest('#fontImportBtn')))) close();
  }, true);
  document.addEventListener('keydown', e => { if(e.key === 'Escape' && !dlg.hidden) close(); });
  fiFont.addEventListener('change', async () => {
    const f = fiFont.files && fiFont.files[0];
    fontData = null; fontName = '';
    if(!f){ fiFontName.textContent = '支持 woff2 / woff / ttf / otf，最大 20MB'; return; }
    if(f.size > 20 * 1024 * 1024){ toast('字体文件不能超过 20MB'); fiFont.value = ''; return; }
    fiFontName.textContent = '已选择：' + f.name;
    fontData = await readFileAsDataUri(f);
    fontName = f.name;
  });
  fiThumb.addEventListener('change', async () => {
    const f = fiThumb.files && fiThumb.files[0];
    thumbData = null;
    if(!f){ fiThumbPreview.hidden = true; return; }
    if(f.size > 2 * 1024 * 1024){ toast('缩略图不能超过 2MB'); fiThumb.value = ''; return; }
    const uri = await readFileAsDataUri(f);
    thumbData = await shrinkThumbDataUri(uri, 400);
    fiThumbImg.src = thumbData;
    fiThumbPreview.hidden = false;
  });
  fiOk.addEventListener('click', async () => {
    if(!fontData){ toast('请先选择字体文件'); return; }
    fiOk.disabled = true; fiOk.textContent = '导入中…';
    try {
      const data = await draftFetch('/api/font-import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fontData, fontName, thumbData, name: fiName.value.trim() })
      });
      if(!data || !data.ok) throw new Error((data && data.error) || '导入失败');
      await loadFontStatus();
      close();
      toast('已导入字体「' + (fiName.value.trim() || fontName.replace(/\.[^.]+$/, '')) + '」');
    } catch(err){ toast('导入失败：' + (err.message || '未知错误')); }
    finally { fiOk.disabled = false; fiOk.textContent = '确认导入'; }
  });
}
function bindFontPanel(){
  const grid = document.getElementById('fontGrid');
  if(!grid || grid.dataset.bound) return;
  grid.dataset.bound = '1';
  grid.addEventListener('click', e => {
    const card = e.target.closest('.font-card'); if(!card) return;
    const key = card.dataset.font;
    ensureFontDownloaded(key, () => addTextFloat(key));
  });
  bindFontImport();
  loadFontStatus();
}

/* ------------------------------ 文字元素：点击字体在画布中间生成并选中 ------------------------------ */
const TEXT_DEFAULT = {
  content: '双击修改文字', fontKey: FALLBACK_FONT_KEY, size: 48.6,
  bold: false, italic: false, underline: false, strike: false,
  uppercase: false, tight: false, shadow: false, lineheight: false,
  align: 'center', effect: 'none', effectStrength: 50, effectColors: null, color: '#1d1b19'
};
// 自研文字特效色板：沿用品牌暖橙 + 墨黑 + 科技蓝 + 薄荷青，参考交互结构但配色独立设计
const TEXT_EFFECTS = [
  { id: 'outline',  name: '描边投影', colors: ['#1D1B19', '#2BB88E', '#131211'], slots: ['主色', '偏移色', '轮廓色'] },
  { id: 'hollow',   name: '空心描边', colors: ['#3B82C4', '#FFFFFF', '#244E7E'], slots: ['线色', '内芯色', '外沿色'] },
  { id: 'thick',    name: '粗体描边', colors: ['#3B82C4', '#FFFFFF', '#244E7E'], slots: ['描边色', '内芯色', '外沿色'] },
  { id: 'extrude',  name: '立体投影', colors: ['#F2994A', '#1D1B19'],             slots: ['主色', '立体色'] },
  { id: 'gradient', name: '渐变描边', colors: ['#F27B6B', '#FFB07C', '#3B82C4', '#244E7E'], slots: ['渐变起', '渐变止', '描边色', '光晕色'] },
  { id: 'duotone',  name: '双色分层', colors: ['#FFF8EE', '#2BB88E', '#3B82C4', '#244E7E'], slots: ['轮廓色', '主色', '底层色', '高光色'] }
];
function effectDef(id){ return TEXT_EFFECTS.find(x => x.id === id) || null; }
function effectCfg(t){
  const def = effectDef(t && t.effect);
  if(!def) return null;
  const src = Array.isArray(t.effectColors) ? t.effectColors : [];
  const colors = def.colors.map((c, i) => /^#[0-9a-f]{6}$/i.test(String(src[i] || '')) ? src[i].toUpperCase() : c);
  const k = clamp(t.effectStrength == null ? 50 : (+t.effectStrength || 0) / 100, 0, 1);
  return { def, colors, k };
}
function drawEffectPass(ctx, lines, info, letter, opt){
  lines.forEach((ln, i) => {
    const ix = info[i].x, iy = info[i].y, w = info[i].w;
    ctx.save();
    ctx.textBaseline = 'middle';
    if(opt.shadow){ ctx.shadowColor = opt.shadow; ctx.shadowBlur = opt.blur || 0; }
    if(opt.fill !== false){
      if(opt.gradient){
        const g = ctx.createLinearGradient(ix, iy - sizeOfGrad(opt), ix + Math.max(20, w), iy + sizeOfGrad(opt));
        g.addColorStop(0, opt.gradient[0]); g.addColorStop(1, opt.gradient[1] || opt.gradient[0]);
        ctx.fillStyle = g;
      } else ctx.fillStyle = opt.fill;
    }
    if(opt.stroke && opt.lw > 0){ ctx.lineJoin = 'round'; ctx.lineWidth = opt.lw; ctx.strokeStyle = opt.stroke; }
    const one = (s, px) => {
      if(opt.stroke && opt.lw > 0) ctx.strokeText(s, px + (opt.dx || 0), iy + (opt.dy || 0));
      if(opt.fill !== false) ctx.fillText(s, px + (opt.dx || 0), iy + (opt.dy || 0));
    };
    if(letter !== 0 && ln.length > 1){
      let cx = ix;
      for(const ch of ln){ one(ch, cx); cx += ctx.measureText(ch).width + letter; }
    } else one(ln, ix);
    ctx.restore();
  });
}
function sizeOfGrad(opt){ return Math.max(8, (opt.lw || 8) * 0.8); }
function drawTextEffect(ctx, t, lines, info, size, letter){
  const cfg = effectCfg(t);
  if(!cfg) return false;
  const { def, colors, k } = cfg, id = def.id;
  if(id === 'outline'){
    const d = size * (0.03 + 0.14 * k);
    drawEffectPass(ctx, lines, info, letter, { fill: colors[2], stroke: colors[2], lw: Math.max(1, size * (0.04 + 0.08 * k)), dx: d * 1.5, dy: d * 1.5 });
    drawEffectPass(ctx, lines, info, letter, { fill: colors[1], stroke: colors[2], lw: Math.max(1, size * (0.03 + 0.05 * k)), dx: d, dy: d });
    drawEffectPass(ctx, lines, info, letter, { fill: colors[0], stroke: colors[2], lw: Math.max(1, size * 0.03) });
  } else if(id === 'hollow'){
    drawEffectPass(ctx, lines, info, letter, { fill: false, stroke: colors[2], lw: Math.max(1, size * (0.05 + 0.14 * k)) });
    drawEffectPass(ctx, lines, info, letter, { fill: colors[1], stroke: colors[0], lw: Math.max(1.5, size * (0.02 + 0.07 * k)) });
  } else if(id === 'thick'){
    drawEffectPass(ctx, lines, info, letter, { fill: false, stroke: colors[2], lw: Math.max(2, size * (0.08 + 0.20 * k)) });
    drawEffectPass(ctx, lines, info, letter, { fill: colors[0], stroke: colors[0], lw: Math.max(1.5, size * (0.04 + 0.12 * k)) });
    drawEffectPass(ctx, lines, info, letter, { fill: colors[1] });
  } else if(id === 'extrude'){
    const steps = Math.max(2, Math.round(2 + 10 * k));
    const dx = size * (0.02 + 0.07 * k), dy = size * (0.02 + 0.07 * k);
    for(let i = steps; i >= 1; i--)
      drawEffectPass(ctx, lines, info, letter, { fill: colors[1], stroke: colors[1], lw: Math.max(1, size * 0.025), dx: dx * i / steps, dy: dy * i / steps });
    drawEffectPass(ctx, lines, info, letter, { fill: colors[0], stroke: colors[1], lw: Math.max(1, size * 0.04) });
  } else if(id === 'gradient'){
    drawEffectPass(ctx, lines, info, letter, { fill: false, stroke: colors[2], lw: Math.max(1.5, size * (0.04 + 0.14 * k)), shadow: colors[3] || colors[2], blur: size * 0.12 * k });
    drawEffectPass(ctx, lines, info, letter, { gradient: [colors[0], colors[1]], stroke: colors[3] || colors[2], lw: Math.max(1, size * 0.02) });
  } else if(id === 'duotone'){
    const dx = size * (0.04 + 0.15 * k), dy = size * (0.03 + 0.10 * k);
    drawEffectPass(ctx, lines, info, letter, { fill: colors[2], stroke: colors[3] || colors[2], lw: Math.max(1, size * 0.03), dx: -dx, dy: dy });
    drawEffectPass(ctx, lines, info, letter, { fill: colors[3] || colors[2], dx: dx * 0.45, dy: -dy * 0.45 });
    drawEffectPass(ctx, lines, info, letter, { fill: colors[1], stroke: colors[0], lw: Math.max(1.5, size * (0.03 + 0.06 * k)) });
  }
  return true;
}
function effectThumbCanvas(def, colors, strength){
  const cv = document.createElement('canvas');
  cv.width = 46; cv.height = 46;
  const ctx = cv.getContext('2d');
  ctx.font = '700 28px Arial, "Microsoft YaHei", sans-serif';
  const w = ctx.measureText('A').width;
  const t = { effect: def.id, effectStrength: strength == null ? 50 : strength,
              effectColors: colors || def.colors, color: (colors || def.colors)[0], align: 'center' };
  drawTextEffect(ctx, t, ['A'], [{ x: (46 - w) / 2, y: 25, w }], 28, 0);
  return cv;
}
function textFontFamily(key){
  if(key && FONT_CATALOG.some(f => f.key === key))
    return '"BXH-' + key + '", -apple-system, "Microsoft YaHei", sans-serif';
  return '-apple-system,BlinkMacSystemFont,"Microsoft YaHei","PingFang SC",sans-serif';
}
async function ensureTextFontReady(key){
  if(!key || !FONT_CATALOG.some(f => f.key === key)) return;
  try {
    const data = await draftFetch('/api/fonts');
    const st = (data.fonts || []).find(f => f.key === key);
    if(st && st.downloaded) await registerFontFace(st);
    if(document.fonts && document.fonts.load){
      try { await document.fonts.load('48px "BXH-' + key + '"'); } catch(_){}
    }
  } catch(_){}
}
function measureTextLine(ctx, s, letter){
  return ctx.measureText(s).width + Math.max(0, Array.from(s).length - 1) * letter;
}
function wrapTextLines(ctx, text, maxPx, letter){
  const out = [];
  for(const para of (text || ' ').split('\n')){
    if(!para){ out.push(''); continue; }
    let cur = '', lastSpace = -1;
    for(const ch of Array.from(para)){
      const cw = ctx.measureText(ch).width + (cur ? letter : 0);
      if(cur && measureTextLine(ctx, cur, letter) + cw > maxPx){
        const cut = lastSpace > 0 ? lastSpace : cur.length;
        out.push(cur.slice(0, cut).replace(/\s+$/, ''));
        const rest = cur.slice(cut).replace(/^\s+/, '');
        cur = rest + ch;
        lastSpace = -1;
      } else {
        cur += ch;
        if(ch === ' ' || ch === '\u3000') lastSpace = cur.length;
      }
    }
    out.push(cur);
  }
  return out.length ? out : [' '];
}
// textbox 模式：boxPx 为不可见文本框的像素宽度，字号 size 恒定；控制点只改 boxPx，不缩放字形
function renderTextCanvas(t, boxPx){
  const cv = document.createElement('canvas');
  const ctx = cv.getContext('2d');
  const size = Math.max(8, Math.min(300, +t.size || 48.6));
  const font = [t.italic ? 'italic' : '', t.bold ? '700' : '400', size + 'px', textFontFamily(t.fontKey)].filter(Boolean).join(' ');
  ctx.font = font;
  let text = String(t.content == null ? '双击修改文字' : t.content);
  if(t.uppercase) text = text.toUpperCase();
  const lh = size * (t.lineheight ? 1.65 : (t.tight ? 1.06 : 1.28));
  const letter = t.tight ? -1.2 : 0;
  const padX = Math.ceil(size * 0.34), padY = Math.ceil(size * 0.24);
  const eff = t.effect || 'none';
  const cfg = effectCfg(t);
  const extra = cfg ? Math.ceil(size * (0.16 + 0.22 * cfg.k)) : (eff !== 'none' ? Math.ceil(size * 0.18) : 0);
  const avail = (boxPx > 0 ? boxPx : Infinity) - (padX + extra) * 2;
  const lines = wrapTextLines(ctx, text, avail, letter);
  let maxW = 0;
  for(const ln of lines) maxW = Math.max(maxW, measureTextLine(ctx, ln, letter));
  cv.width = Math.max(48, boxPx > 0 ? Math.max(Math.round(boxPx), Math.ceil(maxW + (padX + extra) * 2)) : Math.ceil(maxW + (padX + extra) * 2));
  cv.height = Math.max(28, Math.ceil(lines.length * lh + padY * 2 + extra * 2));
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = t.color || '#1d1b19';
  if(eff === 'shadow'){
    ctx.shadowColor = 'rgba(0,0,0,.38)'; ctx.shadowBlur = size * 0.15;
    ctx.shadowOffsetX = size * 0.05; ctx.shadowOffsetY = size * 0.07;
  }
  if(eff === 'stroke'){ ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(1, size * 0.055); ctx.strokeStyle = '#ffffff'; }
  const info = lines.map((ln, i) => {
    const w = measureTextLine(ctx, ln, letter);
    let x = extra + padX;
    if(t.align === 'center') x = (cv.width - w) / 2;
    else if(t.align === 'right' || t.align === 'justify') x = cv.width - extra - padX - w;
    return { x, y: extra + padY + lh * (i + 0.5), w };
  });
  if(!drawTextEffect(ctx, t, lines, info, size, letter)){
    lines.forEach((ln, i) => {
      const { x, y } = info[i];
      const drawOne = (s, px) => {
        if(eff === 'stroke') ctx.strokeText(s, px, y);
        ctx.fillText(s, px, y);
      };
      if(letter !== 0 && ln.length > 1){
        let cx = x;
        for(const ch of ln){ drawOne(ch, cx); cx += ctx.measureText(ch).width + letter; }
      } else drawOne(ln, x);
    });
  }
  if(t.underline || t.strike){
    lines.forEach((ln, i) => {
      const { x, y, w } = info[i];
      const uy = t.strike ? y : y + size * 0.42;
      ctx.save(); ctx.shadowColor = 'transparent';
      ctx.strokeStyle = t.color || '#1d1b19'; ctx.lineWidth = Math.max(1.5, size * 0.045);
      ctx.beginPath(); ctx.moveTo(x, uy); ctx.lineTo(x + w, uy); ctx.stroke(); ctx.restore();
    });
  }
  return { src: cv.toDataURL('image/png'), w: cv.width, h: cv.height };
}
// 按文字对象的不可见文本框宽度重绘：字号 t.size 与像素密度 t.pxPerMm 恒定，字形永不被拉伸
function renderTextBox(d, bb){
  const t = d.text;
  const ppm = Math.max(0.2, +t.pxPerMm || 3.2);
  const rendered = renderTextCanvas(t, Math.max(24, Math.round((+t.boxW || 40) * ppm)));
  artImgs[rendered.src] = getArtImage(rendered.src);
  d.src = rendered.src;
  d.dataSrc = rendered.src;
  d.origName = t.content || '文字';
  d.aspect = rendered.w / Math.max(1, rendered.h);
  if(bb) d.wFrac = (rendered.w / ppm) / Math.max(1e-3, bb.w);
  refreshFloatProcessSrc(d);
  if(d.src !== rendered.src) artImgs[d.src] = getArtImage(d.src);
  return rendered;
}
// 兼容旧式设计稿：faces[pid].text + copy 是只读静态排版层（只画 2D、不进 floats，
// 导致选不中 / 属性栏找不到 / 3D 看不到）。打开工作台时把所有静态 text 一次性
// 升级/合并到标准可编辑文字 floats，并彻底清空静态 text，禁止任何「一份可编辑 +
// 一份写死在 SVG」的双重叠影；floatId 固定，刷新不重复生成。
function migrateStaticTextFloats(){
  if(window.__BXH_STATIC_TEXT_MIGRATED__) return false;
  const design = (window.__BXH_DATA__ && window.__BXH_DATA__.design) || {};
  const faces = design.faces || {}, copy = design.copy || {};
  const faceKeys = Object.keys(faces);
  const hasStatic = faceKeys.some(k => Array.isArray(faces[k] && faces[k].text) && faces[k].text.length);
  if(!hasStatic) return false;
  if(!app.model || !app.model.byId) return false;
  window.__BXH_STATIC_TEXT_MIGRATED__ = true;
  const ppm = 3; // 静态层 t.size 单位为 mm，3 canvas px/mm 保持物理字号一致
  let added = 0, removed = 0;
  for(const side of ['front', 'back']){
    const a = app.art.byDef[app.defId];
    if(!a) continue;
    const store = ensureFloatStore(a);
    const known = Object.create(null);
    let maxZ = 0;
    for(const f of store[side]){
      if(!f) continue;
      if(f.floatId) known[f.floatId] = true;
      if(typeof f.z === 'number') maxZ = Math.max(maxZ, f.z);
    }
    for(const key of faceKeys){
      const f = faces[key];
      if(!f || !Array.isArray(f.text) || !f.text.length) continue;
      const i = key.indexOf('@');
      const pid = i < 0 ? key : key.slice(0, i);
      const fside = i < 0 ? (f.side || 'front') : (key.slice(i + 1) || 'front');
      if(fside !== side) continue;
      const p = app.model.byId[pid] || (app.model.panels || []).find(q => q.id === pid);
      const bb = p ? panelBBox(p.pts) : null;
      for(const t of f.text){
        if(!t) continue;
        const content = (t.key ? copy[t.key] : t.content);
        if(content == null || content === '') continue;
        const cx = t.cx != null ? t.cx : 0.5, cy = t.cy != null ? t.cy : 0.5;
        const fid = ('fl_static_' + side + '_' + pid + '_' + (t.key || 'inline')).replace(/[^a-zA-Z0-9_-]/g, '_');
        if(known[fid]){ removed++; continue; }
        // 已存在同文案浮层（可能来自 floats 或草稿）→ 仅清静态层，绝不重复生成
        const dup = store[side].some(q => q && q.text && String(q.text.content) === String(content));
        if(dup || !p || !bb){ known[fid] = true; removed++; continue; }
        const align = (t.anchor === 'start' || t.anchor === 'left') ? 'left'
          : (t.anchor === 'end' || t.anchor === 'right') ? 'right' : 'center';
        const txt = Object.assign({}, TEXT_DEFAULT, {
          content: String(content), fontKey: FALLBACK_FONT_KEY,
          size: Math.max(8, Math.min(300, (+t.size || 12) * ppm)),
          bold: true, align, color: t.color || '#1d1b19',
          pxPerMm: ppm, boxW: Math.max(20, bb.w * 0.9)
        });
        const d = {
          floatId: fid, basePid: p.id, origName: '文字', created: Date.now(),
          cx, cy, rot: +t.rot || 0, flipH: false, flipV: false, opacity: 1,
          z: ++maxZ, isText: true, text: txt, src: '', dataSrc: '', aspect: 1, wFrac: 0.8
        };
        renderTextBox(d, bb);
        store[side].push(d);
        known[fid] = true;
        added++;
        removed++;
      }
      f.text = [];
    }
  }
  if(hasStatic){
    // 立刻清空已渲染的静态 SVG <text> 层，并通知注入层永久禁用静态排版，防止重影
    const stage = document.getElementById('stage');
    const layer = stage && stage.querySelector('g[data-bxh-text]');
    if(layer) layer.innerHTML = '';
    window.dispatchEvent(new CustomEvent('bxh:statictextmigrated'));
  }
  return added > 0 || removed > 0;
}
// 兼容旧文字数据：按当前显示尺寸初始化文本框宽度与像素密度
function ensureTextBoxMeta(d, p){
  if(!d || !d.text || !p) return;
  if(+d.text.boxW > 0 && +d.text.pxPerMm > 0) return;
  const g = decoGeom(p, d);
  const rendered0 = renderTextCanvas(d.text);
  d.text.pxPerMm = Math.max(0.2, rendered0.w / Math.max(1e-3, g.dw));
  d.text.boxW = g.dw;
  renderTextBox(d, panelBBox(p.pts));
}
function addTextFloat(fontKey, dropPt){
  if(app.dxf || !app.model || !app.model.panels || !app.model.panels.length){ toast('请先加载刀版'); return; }
  const t = Object.assign({}, TEXT_DEFAULT, { fontKey: fontKey || FALLBACK_FONT_KEY });
  const dropPanel = dropPt ? panelAtArtPoint(dropPt[0], dropPt[1]) : null;
  const dropXY = dropPanel ? clampToPanel(dropPt, dropPanel) : null;
  let target = dropPanel || (app.art.sel && app.model.byId[app.art.sel]) || null;
  if(!target){
    let best = null, bestArea = -1;
    for(const q of app.model.panels){
      const bb = panelBBox(q.pts), area = bb.w * bb.h;
      if(area > bestArea){ bestArea = area; best = q; }
    }
    target = best;
  }
  if(!target) return;
  const tb = panelBBox(target.pts);
  const dw = Math.min(tb.w * 0.62, tb.h * 1.5);
  const rendered0 = renderTextCanvas(t);
  const ppm = Math.max(0.2, rendered0.w / Math.max(1e-3, dw));
  t.pxPerMm = ppm;
  t.boxW = dw;
  const rendered = renderTextCanvas(t, Math.max(24, Math.round(dw * ppm)));
  const aspect = rendered.w / Math.max(1, rendered.h);
  const floatId = 'fl_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  const a = curArt(), side = app.art.side, store = ensureFloatStore(a);
  let maxZ = 0;
  store[side].forEach(f => { if(f && typeof f.z === 'number') maxZ = Math.max(maxZ, f.z); });
  artImgs[rendered.src] = getArtImage(rendered.src);
  store[side].push({
    floatId, basePid: target.id, src: rendered.src, dataSrc: rendered.src, origName: '文字',
    created: Date.now(), aspect,
    cx: dropXY ? (dropXY[0] - tb.x0) / Math.max(1e-3, tb.w) : 0.5,
    cy: dropXY ? (dropXY[1] - tb.y0) / Math.max(1e-3, tb.h) : 0.5,
    wFrac: (rendered.w / ppm) / Math.max(1e-3, tb.w),
    rot: 0, flipH: false, flipV: false, opacity: 1, z: maxZ + 1, color: '',
    isText: true, text: t
  });
  rebuildPanelDecos(a, side);
  artChanged();
  selectFloat(floatId);
  ensureTextFontReady(t.fontKey).then(() => updateTextFloat({}));
  toast(dropXY ? '已在指定位置添加文字，双击可修改内容' : '已在画布中间添加文字，双击可修改内容');
}
function currentTextRef(){
  const fid = app.art.selFloat;
  if(!fid || !app.model) return null;
  const ref = getFloatRef(fid, app.model, curArt()[app.art.side]);
  return ref && ref.d && ref.d.text ? Object.assign({ fid }, ref) : null;
}
function updateTextFloat(patch){
  const ref = currentTextRef(); if(!ref) return;
  ensureTextBoxMeta(ref.d, ref.p);
  ref.d.text = Object.assign({}, TEXT_DEFAULT, ref.d.text, patch);
  renderTextBox(ref.d, panelBBox(ref.p.pts));
  syncFloatDecoByFloat(ref.fid, ref.p.id, ref.d);
  render2D();
  artChanged();
  updateTextPanel();
}
function renderEffectGrid(){
  const grid = document.getElementById('txEffectGrid');
  if(!grid || grid.dataset.ready) return;
  grid.dataset.ready = '1';
  const none = document.createElement('button');
  none.type = 'button'; none.className = 'tx-eff-none'; none.dataset.txEffect = 'none'; none.title = '无特效';
  grid.appendChild(none);
  TEXT_EFFECTS.forEach(def => {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.txEffect = def.id; b.title = def.name;
    b.appendChild(effectThumbCanvas(def, def.colors, 50));
    grid.appendChild(b);
  });
}
function updateEffectUI(t){
  const cfg = effectCfg(t);
  const icon = document.getElementById('txEffectIcon');
  const name = document.getElementById('txEffectName');
  const params = document.getElementById('txEffectParams');
  const strength = cfg ? (t.effectStrength == null ? 50 : clamp(+t.effectStrength, 0, 100)) : 50;
  if(icon){
    icon.innerHTML = '';
    icon.classList.toggle('none', !cfg);
    if(cfg) icon.appendChild(effectThumbCanvas(cfg.def, cfg.colors, strength));
  }
  if(name) name.textContent = cfg ? cfg.def.name : '文字特效';
  if(params) params.hidden = !cfg;
  document.querySelectorAll('#txEffectGrid [data-tx-effect]').forEach(b => {
    b.classList.toggle('active', (cfg ? cfg.def.id : 'none') === b.getAttribute('data-tx-effect'));
  });
  if(!cfg) return;
  const rng = document.getElementById('txEffectStrength'), num = document.getElementById('txEffectStrengthVal');
  if(rng){ rng.value = strength; rng.style.setProperty('--p', strength + '%'); }
  if(num) num.value = strength;
  const box = document.getElementById('txEffectColors');
  if(box){
    if(box.children.length !== cfg.def.slots.length){
      box.innerHTML = '';
      cfg.def.slots.forEach((slot, i) => {
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'cp-trigger'; btn.dataset.slot = String(i);
        btn.title = slot; btn.setAttribute('aria-label', slot);
        box.appendChild(btn);
      });
    }
    Array.from(box.children).forEach((btn, i) => {
      btn.style.background = cfg.colors[i];
      btn.title = cfg.def.slots[i];
    });
  }
}
function updateTextPanel(){
  const ref = currentTextRef(); if(!ref) return;
  const t = ref.d.text, set = (id, v) => { const e = document.getElementById(id); if(e) e.value = v; };
  syncFontSelectOptions();
  if(!FONT_CATALOG.some(f => f.key === t.fontKey) || !isFontReady(t.fontKey)){
    const ready = FONT_CATALOG.find(f => isFontReady(f.key));
    const key = ready ? ready.key : FALLBACK_FONT_KEY;
    set('txFont', key);
    ensureTextFontReady(key).then(() => updateTextFloat({ fontKey: key }));
  } else set('txFont', t.fontKey);
  set('txSize', t.size);
  setColorTrigger('txColor', t.color || '#1d1b19');
  const op = Math.round((ref.d.opacity != null ? ref.d.opacity : 1) * 100);
  set('txOpacity', op); set('txOpacityVal', op);
  document.querySelectorAll('#txStyleRow [data-tx]').forEach(b => {
    b.classList.toggle('active', !!t[b.getAttribute('data-tx')]);
  });
  document.querySelectorAll('#txAlignRow [data-tx-align]').forEach(b => {
    b.classList.toggle('active', t.align === b.getAttribute('data-tx-align'));
  });
  updateEffectUI(t);
  const lockEl = document.getElementById('txLock');
  const a = curArt()[app.art.side];
  if(lockEl) lockEl.classList.toggle('active', !!(a.lockedFloats && a.lockedFloats[ref.fid]));
  renderProcessUI();
}
function openTextInlineEditor(){
  const ref = currentTextRef(); if(!ref || !els.stage) return;
  const g = decoGeom(ref.p, ref.d);
  const pt = els.stage.createSVGPoint();
  pt.x = g.cx; pt.y = g.cy;
  const ctm = els.stage.getScreenCTM(); if(!ctm) return;
  const sc = pt.matrixTransform(ctm);
  let inp = document.getElementById('txInlineEdit');
  if(inp) inp.remove();
  inp = document.createElement('input');
  inp.id = 'txInlineEdit'; inp.type = 'text'; inp.className = 'tx-inline-edit';
  inp.value = ref.d.text.content || '';
  inp.style.left = Math.max(8, sc.x - 110) + 'px';
  inp.style.top = Math.max(8, sc.y - 18) + 'px';
  document.body.appendChild(inp);
  let done = false;
  const finish = ok => {
    if(done) return; done = true;
    const val = inp.value;
    inp.remove();
    if(ok && val !== ref.d.text.content) updateTextFloat({ content: val });
  };
  inp.addEventListener('keydown', e => {
    e.stopPropagation();
    if(e.key === 'Enter') finish(true);
    else if(e.key === 'Escape') finish(false);
  });
  inp.addEventListener('blur', () => finish(true));
  inp.addEventListener('pointerdown', e => e.stopPropagation());
  inp.focus(); inp.select();
}
// 页面加载/恢复草稿后，按真实字体重绘所有文字浮层（修复旧快照用系统默认字形渲染的问题）
async function refreshAllTextFonts(){
  if(!app.model || !app.model.panels) return;
  const keys = new Set(), items = [];
  Object.keys(app.art.byDef || {}).forEach(defId => {
    const a = app.art.byDef[defId];
    ['front', 'back'].forEach(s => {
      (ensureFloatStore(a)[s] || []).forEach(f => {
        if(!f || !f.text) return;
        const bp = app.model.byId[f.basePid] || app.model.panels[0];
        if(!bp) return;
        ensureTextBoxMeta(f, bp);
        const k = f.text.fontKey;
        if(k && FONT_CATALOG.some(x => x.key === k)) keys.add(k);
        items.push({ d: f, bp });
      });
    });
  });
  if(!items.length) return;
  await Promise.all(Array.from(keys).map(ensureTextFontReady));
  let changed = false;
  items.forEach(({ d, bp }) => {
    const before = d.src;
    renderTextBox(d, panelBBox(bp.pts));
    if(d.src !== before) changed = true;
  });
  if(changed){
    render2D();
    if(app.hooks3D && app.hooks3D.refreshArt) app.hooks3D.refreshArt();
  }
}
function bindTextPanel(){
  const sel = document.getElementById('txFont');
  if(sel && !sel.dataset.bound){
    sel.dataset.bound = '1';
    syncFontSelectOptions();
    sel.addEventListener('change', e => {
      const key = e.target.value;
      if(!isFontReady(key)){
        const ref = currentTextRef();
        const fallback = (FONT_CATALOG.find(f => isFontReady(f.key)) || {}).key || '';
        e.target.value = (ref && ref.d.text && isFontReady(ref.d.text.fontKey)) ? ref.d.text.fontKey : fallback;
        toast('该字体尚未下载，请先在「素材 → 字体」中下载后再使用');
        return;
      }
      ensureFontDownloaded(key, async () => {
        await ensureTextFontReady(key);
        updateTextFloat({ fontKey: key });
      });
    });
  }
  const on = (id, evt, fn) => {
    const node = document.getElementById(id);
    if(node && !node.dataset.bound){ node.dataset.bound = '1'; node.addEventListener(evt, fn); }
  };
  on('txSize', 'change', e => { const v = parseFloat(e.target.value); if(v > 0) updateTextFloat({ size: v }); });
  document.querySelectorAll('#txStyleRow [data-tx], #txSpacingRow [data-tx]').forEach(b => {
    if(b.dataset.bound) return;
    b.dataset.bound = '1';
    b.addEventListener('click', () => {
      const ref = currentTextRef(); if(!ref) return;
      const k = b.getAttribute('data-tx');
      if(k === 'shadow'){
        const on = ref.d.text.effect === 'extrude';
        updateTextFloat(on ? { effect: 'none', effectStrength: 50, effectColors: null }
                           : { effect: 'extrude', effectStrength: 50, effectColors: effectDef('extrude').colors.slice() });
        return;
      }
      updateTextFloat({ [k]: !ref.d.text[k] });
    });
  });
  document.querySelectorAll('#txAlignRow [data-tx-align]').forEach(b => {
    if(b.dataset.bound) return;
    b.dataset.bound = '1';
    b.addEventListener('click', () => updateTextFloat({ align: b.getAttribute('data-tx-align') }));
  });
  renderEffectGrid();
  const closeEffectGrid = () => {
    const grid = document.getElementById('txEffectGrid'); if(grid) grid.hidden = true;
    const btn = document.getElementById('txEffectBtn'); if(btn) btn.classList.remove('open');
  };
  on('txEffectBtn', 'click', () => {
    const grid = document.getElementById('txEffectGrid'); if(!grid) return;
    grid.hidden = !grid.hidden;
    const btn = document.getElementById('txEffectBtn'); if(btn) btn.classList.toggle('open', !grid.hidden);
  });
  on('txEffectGrid', 'click', e => {
    const b = e.target.closest('[data-tx-effect]'); if(!b) return;
    const key = b.getAttribute('data-tx-effect');
    const patch = key === 'none'
      ? { effect: 'none', effectStrength: 50, effectColors: null }
      : { effect: key, effectStrength: 50, effectColors: effectDef(key).colors.slice() };
    updateTextFloat(patch);
    closeEffectGrid();
  });
  document.addEventListener('pointerdown', e => {
    const grid = document.getElementById('txEffectGrid');
    if(!grid || grid.hidden) return;
    if(e.target.closest('#txEffectGrid') || e.target.closest('#txEffectBtn')) return;
    closeEffectGrid();
  });
  on('txEffectStrength', 'input', e => {
    const v = clamp(Math.round(+e.target.value || 0), 0, 100);
    e.target.style.setProperty('--p', v + '%');
    const num = document.getElementById('txEffectStrengthVal'); if(num) num.value = v;
    updateTextFloat({ effectStrength: v });
  });
  on('txEffectStrengthVal', 'change', e => {
    const v = clamp(Math.round(+e.target.value || 0), 0, 100);
    const rng = document.getElementById('txEffectStrength'); if(rng){ rng.value = v; rng.style.setProperty('--p', v + '%'); }
    updateTextFloat({ effectStrength: v });
  });
  on('txEffectColors', 'click', e => {
    const b = e.target.closest('button[data-slot]');
    const ref = currentTextRef(); if(!b || !ref) return;
    const cfg = effectCfg(ref.d.text); if(!cfg) return;
    const idx = +b.dataset.slot;
    openColorDialog(cfg.colors[idx], hex => {
      const r = currentTextRef(); if(!r) return;
      const c2 = effectCfg(r.d.text); if(!c2) return;
      const next = c2.colors.slice(); next[idx] = hex.toUpperCase();
      updateTextFloat({ effectColors: next });
    }, b);
  });
  on('txColor', 'click', e => {
    const b = e.currentTarget;
    openColorDialog(b.value, hex => updateTextFloat({ color: hex }), b);
  });
  on('txOpacity', 'input', e => {
    const v = parseFloat(e.target.value);
    const num = document.getElementById('txOpacityVal'); if(num) num.value = v;
    const ref = currentTextRef(); if(!ref) return;
    ref.d.opacity = clamp(v / 100, 0, 1);
    syncFloatDecoByFloat(ref.fid, ref.p.id, ref.d);
    render2D(); artChanged();
  });
  on('txOpacityVal', 'change', e => {
    const v = clamp(parseFloat(e.target.value) || 0, 0, 100);
    const rng = document.getElementById('txOpacity'); if(rng) rng.value = v;
    const ref = currentTextRef(); if(!ref) return;
    ref.d.opacity = v / 100;
    syncFloatDecoByFloat(ref.fid, ref.p.id, ref.d);
    render2D(); artChanged();
  });
  on('txProcess', 'click', () => {
    const btn = document.getElementById('txProcess');
    if(!btn || !currentTextRef() || !window.__BXH_OPEN_LAYER_FOR__) return;
    window.__BXH_OPEN_LAYER_FOR__(document.getElementById('elProcessPop'), btn);
  });
  on('txFlip', 'click', () => {
    const btn = document.getElementById('txFlip');
    if(!btn || !currentTextRef() || !window.__BXH_OPEN_LAYER_FOR__) return;
    window.__BXH_OPEN_LAYER_FOR__(document.getElementById('elFlipPop'), btn);
  });
  on('txDelete', 'click', () => { const ref = currentTextRef(); if(ref) deleteFloatById(ref.fid); });
  on('txDuplicate', 'click', () => {
    const c = currentTextRef(); if(!c) return;
    const fid = 'fl_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    const a = curArt(), side = app.art.side, store = ensureFloatStore(a);
    let maxZ = 0;
    store[side].forEach(f => { if(f && typeof f.z === 'number') maxZ = Math.max(maxZ, f.z); });
    const g = decoGeom(c.p, c.d), shift = 14;
    store[side].push(Object.assign({}, c.d, {
      floatId: fid, basePid: c.p.id, created: Date.now(), z: maxZ + 1,
      cx: c.d.cx + shift / Math.max(1e-3, g.bb.w),
      cy: c.d.cy + shift / Math.max(1e-3, g.bb.h),
      text: Object.assign({}, c.d.text),
      processes: Array.isArray(c.d.processes) ? c.d.processes.map(p => ({ type: p.type, variant: p.variant })) : []
    }));
    rebuildPanelDecos(a, side);
    selectFloat(fid); artChanged(); toast('已复制并粘贴文字');
  });
  on('txLock', 'click', () => {
    const c = currentTextRef(); if(!c) return;
    const a = curArt()[app.art.side];
    a.lockedFloats = a.lockedFloats || {};
    a.lockedFloats[c.fid] = !a.lockedFloats[c.fid];
    render2D(); updateTextPanel();
    toast(a.lockedFloats[c.fid] ? '已锁定元素位置' : '已解锁元素位置');
  });
  on('txLayer', 'click', () => {
    const btn = document.getElementById('txLayer');
    if(!btn || !window.__BXH_OPEN_LAYER_FOR__) return;
    window.__BXH_OPEN_LAYER_FOR__(btn);
  });
}

/* ------------------------------ 左侧浮动图层窗口 ------------------------------ */
const LAYER_ICON_SHAPE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M8 2 13 6 8 10 3 6 8 2Z"/><circle cx="11.5" cy="11.5" r="2.2"/></svg>';
const LAYER_ICON_IMAGE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><circle cx="5.6" cy="6" r="1.2"/><path d="M2.5 12 6 8.5l2.5 2.2 2-1.7 3 2.8"/></svg>';
function faceLayerItems(){
  if(app.dxf || !app.model) return [];
  const artMap = curArt()[app.art.side] || {};
  const out = [];
  for(const p of app.model.panels){
    const d = artMap[p.id];
    if(!d) continue;
    const fs = faceSurfaceOf(d);
    const hasTex = fs.mode === 'texture' || fs.mode === 'image';
    const faceColor = (d.color && !d.floatId) ? d.color : '';
    if(!faceColor && !hasTex) continue;
    const texSrc = hasTex ? (SURF ? SURF.surfaceTileSrc(fs) : '') : '';
    out.push({ pid: p.id, name: panelLabel(p), color: faceColor, hasTex, texSrc });
  }
  return out;
}
function renderLayerPanel(){
  const listEl = els.lfList;
  if(!listEl) return;
  const layers = floatLayersOf(app.art.side).slice()
    .sort((a, b) => (b.z || 0) - (a.z || 0) || (b.created || 0) - (a.created || 0) || a.key.localeCompare(b.key));
  const faces = faceLayerItems();
  if(els.lfCount) els.lfCount.textContent = (layers.length + faces.length) + ' 个';
  if(!layers.length && !faces.length){ listEl.innerHTML = '<div class="lf-empty">当前' + (app.art.side === 'front' ? '外侧' : '内侧') + '暂无元素<br>双击右下角区域选择的面可单独上色/纹理</div>'; return; }
  let s = '';
  // 单面颜色 / 纹理也进图层：可点选回到该面编辑，可一键清除
  for(const fc of faces){
    const bg = fc.hasTex && fc.texSrc ? ('url("' + fc.texSrc + '")') : (fc.color || '#efece6');
    const label = '面配色-' + fc.name + (fc.hasTex ? '（纹理）' : '（颜色）');
    s += '<div class="lf-item lf-face' + (app.art.sel === fc.pid ? ' active' : '') + '" data-face="' + escapeHtml(fc.pid) + '" title="' + escapeHtml(label) + ' · 点选编辑该面">'
      + '<span class="lf-ico lf-swatch" style="background:' + bg + '"></span><span class="lf-name">' + escapeHtml(label) + '</span>'
      + '<button type="button" class="lf-del" data-delface="' + escapeHtml(fc.pid) + '" title="清除该面颜色/纹理">×</button></div>';
  }
  for(const L of layers){
    const active = app.art.selFloat === L.key;
    const isText = /^文字/.test(L.name || '');
    const icon = isText ? 'Aa' : (L.isSvg ? LAYER_ICON_SHAPE : LAYER_ICON_IMAGE);
    const prefix = isText ? '' : (L.isSvg ? '图形-' : '图片-');
    const label = prefix + (L.name || L.key.slice(-6));
    s += '<div class="lf-item' + (active ? ' active' : '') + '" data-float="' + escapeHtml(L.key) + '" title="' + escapeHtml(label) + '">'
      + '<span class="lf-ico">' + icon + '</span><span class="lf-name">' + escapeHtml(label) + '</span>'
      + '<button type="button" class="lf-del" data-del="' + escapeHtml(L.key) + '" title="删除元素">×</button></div>';
  }
  listEl.innerHTML = s;
}
function toggleLayerFloat(force){
  const box = els.layerFloat;
  if(!box) return;
  const open = force == null ? box.hidden : !!force;
  box.hidden = !open;
  if(els.btnLayerToggle){
    els.btnLayerToggle.classList.toggle('active', open);
    els.btnLayerToggle.setAttribute('aria-pressed', open ? 'true' : 'false');
  }
  if(open) renderLayerPanel();
  if(config.layerPanel !== open) saveConfig({ layerPanel: open });
}
function bindLayerPanel(){
  if(els.btnLayerToggle) els.btnLayerToggle.addEventListener('click', e => {
    e.stopPropagation();
    toggleLayerFloat();
  });
  if(els.lfClose) els.lfClose.addEventListener('click', e => { e.stopPropagation(); toggleLayerFloat(false); });
  if(els.lfList) els.lfList.addEventListener('click', e => {
    const delFace = e.target.closest && e.target.closest('.lf-del[data-delface]');
    if(delFace){
      e.stopPropagation();
      const pid = delFace.getAttribute('data-delface');
      const d = getDeco(pid);
      if(d){ delete d.color; delete d.surface; dropDecoIfEmpty(pid); }
      if(app.art.sel === pid) renderSwatches();
      artChanged();
      toast('已清除该面的颜色与纹理');
      return;
    }
    const del = e.target.closest && e.target.closest('.lf-del[data-del]');
    if(del){
      e.stopPropagation();
      deleteFloatById(del.getAttribute('data-del'));
      return;
    }
    const faceItem = e.target.closest && e.target.closest('.lf-item[data-face]');
    if(faceItem){
      e.stopPropagation();
      selectFace(faceItem.getAttribute('data-face'));
      toast('已选中「' + panelLabel(app.model.byId[app.art.sel]) + '」编辑单面配色');
      return;
    }
    const item = e.target.closest && e.target.closest('.lf-item[data-float]');
    if(!item) return;
    e.stopPropagation();
    selectFloat(item.getAttribute('data-float'));
  });
}

/* ------------------------------ 矢量元素工艺（仅素材库矢量可用） ------------------------------ */
const PROC_DEFS = {
  foil: {
    label: '烫印', defaultVariant: 'gold',
    options: [
      { key: 'gold', name: '烫金', color: '#f1c453', hi: '#fff6cf' },
      { key: 'silver', name: '烫银', color: '#d9dfe5', hi: '#ffffff' },
      { key: 'rose', name: '玫瑰金', color: '#e5a8a1', hi: '#ffe9e1' },
      { key: 'bronze', name: '古铜', color: '#8c6a46', hi: '#f2dab3' }
    ]
  },
  emboss: {
    label: '凹凸', defaultVariant: 'convex',
    options: [
      { key: 'convex', name: '凸' },
      { key: 'concave', name: '凹' }
    ]
  },
  uv: {
    label: 'UV', defaultVariant: 'gloss',
    options: [{ key: 'gloss', name: '亮光' }]
  }
};
function tintHex(hex, amt){
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
  if(!m) return hex || '#1d1b19';
  const v = parseInt(m[1], 16);
  const ch = [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  const mix = amt >= 0 ? 255 : 0, k = Math.abs(amt);
  return '#' + ch.map(c => Math.round(c + (mix - c) * k).toString(16).padStart(2, '0')).join('');
}
// 刀版图 / 印刷 PDF 中工艺只体现为纯色变化（烫印取对应专色，凹凸/UV 仅微调明度），
// 不叠加金属高光、浮雕、亮光等其它表现形式；真实工艺样式只在 3D 预览实现
function procFlatHex(procs, baseHex){
  let hex = baseHex || '#1d1b19';
  (procs || []).forEach(p => {
    if(!p || !PROC_DEFS[p.type]) return;
    if(p.type === 'foil'){
      const o = PROC_DEFS.foil.options.find(x => x.key === p.variant) || PROC_DEFS.foil.options[0];
      hex = o.color;
    } else if(p.type === 'emboss'){
      hex = tintHex(hex, p.variant === 'concave' ? -0.16 : 0.14);
    } else if(p.type === 'uv'){
      hex = tintHex(hex, 0.22);
    }
  });
  return hex;
}
function svgFlatColor(base, hex, oldHex){
  try{
    let svg = decodeURIComponent(String(base).replace(/^data:image\/svg\+xml(?:;charset=[^,]+)?,/, ''));
    svg = svg.replace(/currentColor/gi, hex);
    const old = oldHex || '#1d1b19';
    if(old.toLowerCase() !== hex.toLowerCase()) svg = svg.split(old).join(hex);
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }catch(_){ return base; }
}
function isVectorFloat(d){
  return !!(d && /^data:image\/svg\+xml/i.test(d.dataSrc || d.src || ''));
}
function curFloatRef(){
  const fid = app.art.selFloat;
  if(!fid || !app.model) return null;
  return getFloatRef(fid, app.model, curArt()[app.art.side]);
}
function pngSizeOfDataUri(uri){
  try{
    const b64 = String(uri || '').replace(/^data:image\/png;base64,/i, '');
    const bytes = Uint8Array.from(atob(b64.slice(0, 48)), c => c.charCodeAt(0));
    if(bytes.length < 24 || String.fromCharCode.apply(null, bytes.slice(1, 4)) !== 'PNG') return null;
    const dv = new DataView(bytes.buffer);
    return { w: dv.getUint32(16), h: dv.getUint32(20) };
  }catch(_){ return null; }
}
function canFloatHaveProcess(d){
  return isVectorFloat(d) || !!(d && d.text);
}
// 只改颜色：矢量 SVG 替换 currentColor，文字 PNG 按最终纯色重绘
function renderFlatProcessSrc(baseSrc, procs, baseHex, textObj){
  if(!procs || !procs.length) return baseSrc;
  const hex = procFlatHex(procs, baseHex);
  if(/^data:image\/svg\+xml/i.test(baseSrc || '')) return svgFlatColor(baseSrc, hex, baseHex);
  if(textObj && /^data:image\/png/i.test(baseSrc || '')){
    const sz = pngSizeOfDataUri(baseSrc);
    const boxPx = (sz && sz.w > 0) ? sz.w
      : Math.max(24, Math.round((+textObj.boxW || 40) * Math.max(0.2, +textObj.pxPerMm || 3.2)));
    try{ return renderTextCanvas(Object.assign({}, textObj, { color: hex }), boxPx).src; }catch(_){}
  }
  return baseSrc;
}
function refreshFloatProcessSrc(d){
  if(!d) return;
  const base = d.dataSrc || d.src;
  if(!canFloatHaveProcess({ dataSrc: base, src: base, text: d.text })){ delete d.processes; d.src = base; return; }
  const procs = Array.isArray(d.processes) ? d.processes.filter(p => p && PROC_DEFS[p.type]) : [];
  d.processes = procs;
  d.src = procs.length ? renderFlatProcessSrc(base, procs, d.svgColor || (d.text && d.text.color), d.text) : base;
}
function setFloatProcesses(procs){
  const ref = curFloatRef(); if(!ref) return;
  const d = ref.d;
  if(!canFloatHaveProcess(d)){ toast('仅素材里的矢量图形与文字可添加工艺'); return; }
  d.processes = (procs || []).map(p => ({ type: p.type, variant: p.variant }));
  refreshFloatProcessSrc(d);
  if(d.src !== d.dataSrc) artImgs[d.src] = getArtImage(d.src);
  syncFloatDecoByFloat(app.art.selFloat, ref.p.id, d);
  artChanged();
  renderProcessUI();
}
function renderProcessList(list, procs){
  if(!list) return;
  list.innerHTML = '';
  procs.forEach((p, i) => {
    const def = PROC_DEFS[p.type]; if(!def) return;
    const opt = def.options.find(o => o.key === p.variant) || def.options[0];
    const item = document.createElement('div'); item.className = 'proc-item';
    const head = document.createElement('div'); head.className = 'proc-item-head';
    const name = document.createElement('span'); name.className = 'pn';
    name.textContent = '工艺' + (i + 1) + '：' + def.label + '-' + opt.name;
    const mini = document.createElement('span'); mini.className = 'proc-mini proc-mini-' + p.type;
    mini.textContent = '盒子工坊';
    const del = document.createElement('button'); del.type = 'button'; del.className = 'pd';
    del.title = '移除此工艺'; del.textContent = '×';
    del.addEventListener('click', e => { e.stopPropagation(); setFloatProcesses(procs.filter((_, j) => j !== i)); });
    head.append(name, mini, del);
    item.appendChild(head);
    const opts = document.createElement('div'); opts.className = 'proc-opts';
    def.options.forEach(o => {
      const b = document.createElement('button'); b.type = 'button';
      b.className = 'proc-opt' + (o.key === opt.key ? ' active' : '');
      b.title = o.name;
      if(p.type === 'foil') b.innerHTML = '<span class="proc-swatch" style="background:' + o.color + '"></span>';
      else if(p.type === 'emboss'){
        b.className += ' proc-opt-emboss' + (o.key === 'concave' ? ' concave' : '');
        b.innerHTML = '<b>' + o.name + '</b>';
      } else b.innerHTML = '<b>' + o.name + '</b>';
      b.addEventListener('click', e => {
        e.stopPropagation();
        const next = procs.slice();
        next[i] = Object.assign({}, p, { variant: o.key });
        setFloatProcesses(next);
      });
      opts.appendChild(b);
    });
    item.appendChild(opts);
    list.appendChild(item);
  });
}
function renderProcessUI(){
  const ref = curFloatRef();
  const d = ref && ref.d;
  const isText = !!(d && d.text);
  const isVec = isVectorFloat(d);
  const canProc = canFloatHaveProcess(d);
  const procs = (canProc && d && Array.isArray(d.processes)) ? d.processes : [];
  const btn = document.getElementById('elProcess');
  const tip = document.getElementById('elProcessTip');
  if(btn){ btn.disabled = !isVec; }
  if(tip) tip.hidden = isVec;
  // 位图不支持改色 / 工艺：整块（含标题和分隔线）隐藏，不显示禁用态与提示
  const colorSec = document.getElementById('elColorSection');
  if(colorSec) colorSec.hidden = !isVec;
  const procWrap = document.getElementById('elProcessWrap');
  if(procWrap) procWrap.hidden = !isVec;
  const txBtn = document.getElementById('txProcess');
  const txWrap = document.getElementById('txProcessWrap');
  if(txBtn) txBtn.disabled = !isText;
  if(txWrap) txWrap.hidden = !isText;
  renderProcessList(document.getElementById('elProcessList'), isVec ? procs : []);
  renderProcessList(document.getElementById('txProcessList'), isText ? procs : []);
  const pop = document.getElementById('elProcessPop');
  if(pop){
    pop.querySelectorAll('[data-process]').forEach(b => {
      const t = b.getAttribute('data-process');
      b.classList.toggle('selected', t !== 'clear' && procs.some(p => p.type === t));
    });
  }
}

/* ------------------------------ 元素属性面板（选中刀版图片后出现） ------------------------------ */
function updateElementPanel(){
  const set = (id, v) => { const e = document.getElementById(id); if(e) e.value = v; };
  const fid = app.art.selFloat;
  if(!fid || !app.model) return;
  const ref = getFloatRef(fid, app.model, curArt()[app.art.side]);
  if(!ref) return;
  const g = decoGeom(ref.p, ref.d);
  set('elWidth', Math.round(g.dw * 10) / 10);
  set('elHeight', Math.round(g.dh * 10) / 10);
  const op = Math.round((ref.d.opacity != null ? ref.d.opacity : 1) * 100);
  set('elOpacity', op); set('elOpacityVal', op);
  const isSvg = isVectorFloat(ref.d);
  setColorTrigger('elColor', ref.d.svgColor || '#1d1b19');
  const colorEl = document.getElementById('elColor');
  if(colorEl) colorEl.disabled = !isSvg;
  const tip = document.getElementById('elColorTip');
  if(tip) tip.textContent = isSvg ? '矢量图形可改颜色' : '位图不支持改色';
  const lockEl = document.getElementById('elLock');
  if(lockEl) lockEl.classList.toggle('active', !!app.art.elLock);
  const lockPos = document.getElementById('elToolLock');
  const a = curArt()[app.art.side];
  if(lockPos) lockPos.classList.toggle('active', !!(a.lockedFloats && a.lockedFloats[fid]));
  renderProcessUI();
}
function bindElementPanel(){
  const el = id => document.getElementById(id);
  const cur = () => {
    const fid = app.art.selFloat;
    if(!fid || !app.model) return null;
    const ref = getFloatRef(fid, app.model, curArt()[app.art.side]);
    return ref ? { fid, p: ref.p, d: ref.d, g: decoGeom(ref.p, ref.d) } : null;
  };
  const commit = (c, updater) => {
    if(!c) return;
    updater(c.d, c.g);
    syncFloatDecoByFloat(c.fid, c.p.id, c.d);
    artChanged();
    updateElementPanel();
  };
  const on = (id, evt, fn) => {
    const node = el(id);
    if(node && !node.dataset.bound){ node.dataset.bound = '1'; node.addEventListener(evt, fn); }
  };
  on('elWidth', 'change', e => {
    const c = cur(), v = parseFloat(e.target.value);
    if(!c || !(v > 0)) return;
    commit(c, (d, g) => {
      if(app.art.elLock) d.wFrac = v / Math.max(1e-3, g.bb.w);
      else { d.aspect = (g.dw) / Math.max(1e-3, g.dh); d.wFrac = v / Math.max(1e-3, g.bb.w); }
    });
  });
  on('elHeight', 'change', e => {
    const c = cur(), v = parseFloat(e.target.value);
    if(!c || !(v > 0)) return;
    commit(c, (d, g) => {
      const h = g.dh;
      if(app.art.elLock) d.wFrac = (v * (d.aspect || 1)) / Math.max(1e-3, g.bb.w);
      else d.aspect = (g.dw) / Math.max(1e-3, v);
    });
  });
  on('elLock', 'click', () => { app.art.elLock = !app.art.elLock; updateElementPanel(); });
  const setOpacity = v => {
    const c = cur(); if(!c) return;
    commit(c, d => { d.opacity = clamp(v / 100, 0, 1); });
  };
  on('elOpacity', 'input', e => { if(el('elOpacityVal')) el('elOpacityVal').value = e.target.value; setOpacity(parseFloat(e.target.value)); });
  on('elOpacityVal', 'change', e => { if(el('elOpacity')) el('elOpacity').value = e.target.value; setOpacity(parseFloat(e.target.value)); });
  const applySvgFloatColor = hex => {
    const c = cur(); if(!c) return;
    if(!isVectorFloat(c.d)){ toast('位图不支持改色'); return; }
    const src = c.d.dataSrc || c.d.src;
    let svg = decodeURIComponent(String(src).split(',').slice(1).join(','));
    const old = c.d.svgColor || '#1d1b19';
    svg = svg.replace(/currentColor/gi, hex);
    if(old && old.toLowerCase() !== hex.toLowerCase()) svg = svg.split(old).join(hex);
    const uri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    artImgs[uri] = getArtImage(uri);
    commit(c, d => { d.dataSrc = uri; d.svgColor = hex; refreshFloatProcessSrc(d); });
  };
  on('elColor', 'click', e => {
    const b = e.currentTarget;
    if(b.disabled) return;
    openColorDialog(b.value, applySvgFloatColor, b);
  });
  // 层级 / 翻转 / 工艺弹窗：fixed 定位在按钮上方，避免被右侧面板滚动区裁切
  const pops = [el('elLayerPop'), el('elFlipPop'), el('elProcessPop')].filter(Boolean);
  const closePops = () => {
    pops.forEach(p => { p.hidden = true; });
    ['elToolLayer', 'elFlipBtn', 'elProcess', 'txLayer', 'txFlip', 'txProcess'].forEach(id => { const b = el(id); if(b) b.classList.remove('open'); });
  };
  const openPop = (pop, btn) => {
    const wasOpen = !pop.hidden;
    closePops();
    if(wasOpen || !pop || !btn) return;
    const r = btn.getBoundingClientRect();
    pop.hidden = false;
    const w = pop.offsetWidth, h = pop.offsetHeight, cx = r.left + r.width / 2;
    const left = clamp(cx - w / 2, 8, Math.max(8, window.innerWidth - w - 8));
    let bottom = window.innerHeight - r.top + 9;
    if(r.top > window.innerHeight - 8) bottom = 8;                 // 按钮滚出视口时弹窗贴底
    else if(bottom < Math.min(h + 8, window.innerHeight - 8)) bottom = Math.min(h + 8, window.innerHeight - 8);
    pop.style.left = left + 'px';
    pop.style.bottom = bottom + 'px';
    pop.style.setProperty('--pop-arrow', (cx - left) + 'px');
    btn.classList.add('open');
  };
  document.addEventListener('pointerdown', e => {
    const t = e.target && e.target.closest ? e.target : null;
    if(pops.some(p => !p.hidden) && !(t && (t.closest('.el-pop') || t.closest('#elToolLayer') || t.closest('#elFlipBtn') || t.closest('#elProcess') || t.closest('#txLayer') || t.closest('#txFlip') || t.closest('#txProcess')))) closePops();
  }, true);
  window.addEventListener('keydown', e => { if(e.key === 'Escape') closePops(); });
  window.__BXH_CLOSE_EL_POPS__ = closePops;
  window.__BXH_OPEN_LAYER_FOR__ = openPop;

  on('elDuplicate', 'click', () => {
    const c = cur(); if(!c) return;
    const fid = 'fl_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    const a = curArt(), side = app.art.side, store = ensureFloatStore(a);
    let maxZ = 0;
    store[side].forEach(f => { if(f && typeof f.z === 'number') maxZ = Math.max(maxZ, f.z); });
    const g = decoGeom(c.p, c.d), shift = 14;
    store[side].push(Object.assign({}, c.d, {
      floatId: fid, basePid: c.p.id,
      cx: c.d.cx + shift / Math.max(1e-3, g.bb.w),
      cy: c.d.cy + shift / Math.max(1e-3, g.bb.h),
      opacity: c.d.opacity, flipH: c.d.flipH, flipV: c.d.flipV, rot: c.d.rot, svgColor: c.d.svgColor,
      processes: Array.isArray(c.d.processes) ? c.d.processes.map(p => ({ type: p.type, variant: p.variant })) : [],
      created: Date.now(), z: maxZ + 1
    }));
    rebuildPanelDecos(a, side);
    selectFloat(fid);
    artChanged();
    toast('已复制并粘贴元素');
  });
  on('elToolDelete', 'click', () => { const c = cur(); if(c) deleteFloatById(c.fid); });
  on('elToolLock', 'click', () => {
    const c = cur(); if(!c) return;
    const a = curArt()[app.art.side];
    a.lockedFloats = a.lockedFloats || {};
    a.lockedFloats[c.fid] = !a.lockedFloats[c.fid];
    render2D(); updateElementPanel();
    toast(a.lockedFloats[c.fid] ? '已锁定元素位置' : '已解锁元素位置');
  });
  on('elToolLayer', 'click', () => { if(cur()) openPop(el('elLayerPop'), el('elToolLayer')); });
  on('elFlipBtn', 'click', () => { if(cur()) openPop(el('elFlipPop'), el('elFlipBtn')); });
  if(el('elLayerPop')) el('elLayerPop').addEventListener('click', e => {
    const b = e.target.closest('[data-layer]'); if(!b) return;
    const act = b.getAttribute('data-layer'), c = cur();
    closePops();
    if(!c) return;
    const a = curArt(), side = app.art.side, store = ensureFloatStore(a);
    const ordered = store[side].slice().sort((x, y) => (x.z || 0) - (y.z || 0) || (x.created || 0) - (y.created || 0));
    const idx = ordered.findIndex(f => f && f.floatId === c.fid);
    if(idx < 0) return;
    let ni = idx;
    if(act === 'top') ni = ordered.length - 1;
    else if(act === 'up') ni = Math.min(ordered.length - 1, idx + 1);
    else if(act === 'down') ni = Math.max(0, idx - 1);
    else if(act === 'bottom') ni = 0;
    if(ni === idx){ toast('已在' + (act === 'top' || act === 'up' ? '顶层' : '底层')); return; }
    const [item] = ordered.splice(idx, 1);
    ordered.splice(ni, 0, item);
    ordered.forEach((f, i) => { f.z = i + 1; });
    store[side] = ordered;
    rebuildPanelDecos(a, side);
    artChanged();
    toast(b.textContent.trim());
  });
  if(el('elFlipPop')) el('elFlipPop').addEventListener('click', e => {
    const b = e.target.closest('[data-flip]'); if(!b) return;
    const act = b.getAttribute('data-flip');
    closePops();
    commit(cur(), d => { if(act === 'h') d.flipH = !d.flipH; else d.flipV = !d.flipV; });
  });
  on('elProcess', 'click', () => {
    const c = cur();
    if(!c) return;
    if(!canFloatHaveProcess(c.d)){ toast('仅素材里的矢量图形与文字可添加工艺'); return; }
    openPop(el('elProcessPop'), el('elProcess'));
  });
  if(el('elProcessPop')) el('elProcessPop').addEventListener('click', e => {
    const b = e.target.closest('[data-process]'); if(!b) return;
    const c = cur();
    if(!c || !canFloatHaveProcess(c.d)){ toast('仅素材里的矢量图形与文字可添加工艺'); closePops(); return; }
    const t = b.getAttribute('data-process');
    const old = Array.isArray(c.d.processes) ? c.d.processes : [];
    if(t === 'clear'){
      closePops();
      if(!old.length){ toast('当前没有工艺'); return; }
      setFloatProcesses([]);
      toast('已清除工艺');
      return;
    }
    const def = PROC_DEFS[t]; if(!def) return;
    const next = old.some(p => p.type === t)
      ? old.filter(p => p.type !== t)
      : old.concat([{ type: t, variant: def.defaultVariant }]);
    setFloatProcesses(next);
  });
}

/* ------------------------------ 指定盒型（由设计稿驱动，无 UI 切换） ------------------------------ */
function selectDef(id){
  if(!BOX_BY_ID[id]) return;
  app.defId = id;
  app.art.sel = null;
  app.art.hoverPid = null;
  app.foldP = 1;
  els.foldRange.value = 100; els.foldVal.textContent = '100%';
  // 旧草稿可能把 N瓦 / F瓦 等短楞型误判成白卡，按当前材质校正结构纸张再刷新卡片
  const _mat = curMat();
  if(_mat && _mat.t > 0) app.paperId = paperIdOfMaterial(_mat, curVals().t);
  renderParamInputs();
  setDirty(false);
  requestModel({ fit: true });
  if(app.hooks3D.setFold) app.hooks3D.setFold(1);
}

/* ------------------------------ 折叠进度 ------------------------------ */
app.setFold = function(p, fromHook){
  p = clamp(p, 0, 1);
  app.foldP = p;
  els.foldRange.value = Math.round(p * 100);
  els.foldVal.textContent = Math.round(p * 100) + '%';
  if(!fromHook && app.hooks3D.setFold) app.hooks3D.setFold(p);
};

/* ------------------------------ 导出 ------------------------------ */
function download(name, text, type){
  const blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 600);
  toast('已导出 ' + name);
}
let toastTimer = null;
function toast(msg){
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 1900);
}
function fileBase(){
  const v = curVals(), def = curDef();
  return def.name + '_' + v.L + 'x' + v.W + 'x' + v.H;
}

/* 导入包装设计 DXF 的纯结构 SVG：切线 + 压痕线，无纸色、无文字 */
function buildStructDxfSvg(){
  const m = app.dxf, bb = m.bbox, pad = 3;
  const vx = bb.x0 - pad, vy = bb.y0 - pad, vw = bb.w + pad * 2, vh = bb.h + pad * 2;
  const f = n => (+n).toFixed(2);
  let s = '<?xml version="1.0" encoding="UTF-8"?>\n';
  s += '<svg xmlns="http://www.w3.org/2000/svg" width="' + f(vw) + 'mm" height="' + f(vh) + 'mm" viewBox="' + f(vx) + ' ' + f(vy) + ' ' + f(vw) + ' ' + f(vh) + '">\n';
  s += '<title>' + escapeHtml('包装设计刀版 ' + Math.round(m.bbox.w) + '×' + Math.round(m.bbox.h) + ' mm（结构）') + '</title>\n';
  s += '<g id="cut" fill="none" stroke="#d32f2f" stroke-width="0.35" stroke-linecap="round" stroke-linejoin="round">\n';
  s += '<path d="' + m.cutPath + '"/>\n</g>\n';
  if(m.foldPath) s += '<g id="crease" fill="none" stroke="#1976d2" stroke-width="0.35" stroke-dasharray="2.6 1.8" stroke-linecap="round">\n<path d="' + m.foldPath + '"/>\n</g>\n';
  s += '</svg>\n';
  return s;
}

/* 纯结构 SVG：切线 + 压痕线 + 挖孔轮廓，无纸色、无文字 */
function buildStructSvg(m){
  const bb = m.bbox, pad = 3;
  const vx = bb.x0 - pad, vy = bb.y0 - pad, vw = bb.w + pad * 2, vh = bb.h + pad * 2;
  const f = n => (+n).toFixed(2);
  let s = '<?xml version="1.0" encoding="UTF-8"?>\n';
  s += '<svg xmlns="http://www.w3.org/2000/svg" width="' + f(vw) + 'mm" height="' + f(vh) + 'mm" viewBox="' + f(vx) + ' ' + f(vy) + ' ' + f(vw) + ' ' + f(vh) + '">\n';
  s += '<title>' + escapeHtml(curDef().name + ' 结构刀版（单位 mm）') + '</title>\n';
  s += '<g id="cut" fill="none" stroke="#d32f2f" stroke-width="0.35" stroke-linecap="round" stroke-linejoin="round">\n';
  s += '<path d="' + segPath(m.cutSegs) + '"/>\n';
  for(const h of m.holes) s += '<polygon points="' + ptsStr(h.pts) + '"/>\n';
  s += '</g>\n';
  s += '<g id="crease" fill="none" stroke="#1976d2" stroke-width="0.35" stroke-dasharray="2.6 1.8" stroke-linecap="round">\n';
  s += '<path d="' + segPath(m.creaseSegs) + '"/>\n</g>\n</svg>\n';
  return s;
}

/* 刀版 DXF：只输出外侧面刀版信息（出血 / 切割 / 压痕 + 底部信息栏），单位 mm
   图层与颜色对齐参考稿：cuts 蓝(5) / bleeds 绿(3) / folds 红(1)，y 向上，信息栏在底部 */
function buildStructDxf(m){
  const def = curDef(), v = curVals(), base = basePaper(), bb = m.bbox, bl = app.bleed || 0;
  const F = refPageFrame(m, bl, null, false);
  const ox = F.X0(0) / F.K, oy = F.H - F.Y(0) / F.K;
  const r = n => (+n).toFixed(3);
  const dx = x => x + ox, dy = y => y + oy;
  // 内部 DXF 实体生成器（AC1024 规范：实体带句柄、所属块与 100 子类标记）；
  // 实际导出由 buildStructDxfR12 复用其实体段并转成 AC1009(R12)，规避 Illustrator [2067]
  const SK = window.__BXH_DXF_SKELETON__;
  let hnd = SK ? SK.handSeed : 0x35;
  const nextH = () => (hnd++).toString(16).toUpperCase();
  const ms = SK ? SK.modelSpace : '17';
  const lines = [];
  const ln = (x1, y1, x2, y2, layer, color) => {
    lines.push('  0\nLINE\n  5\n' + nextH() + '\n330\n' + ms
      + '\n100\nAcDbEntity\n  8\n' + layer
      + (color ? '\n 62\n' + color : '')
      + '\n100\nAcDbLine\n 10\n' + r(x1) + '\n 20\n' + r(y1) + '\n 30\n0.0\n 11\n' + r(x2) + '\n 21\n' + r(y2) + '\n 31\n0.0');
  };
  // 单行 TEXT：Illustrator 对 MTEXT 的对齐/多行格式兼容差（会出现斜排、重叠），统一用 TEXT 实体。
  // R2010 规范要求对齐字段前再写一段 100 AcDbText 子类标记，否则 Autodesk 严格校验库报 [2067]
  const mt = (x, y, h, text, color) => {
    const s = String(text == null ? '' : text).replace(/[\r\n]+/g, ' ').replace(/[\\{}]/g, '');
    if(!s) return;
    lines.push('  0\nTEXT\n  5\n' + nextH() + '\n330\n' + ms
      + '\n100\nAcDbEntity\n  8\n0'
      + (color ? '\n 62\n' + color : '')
      + '\n100\nAcDbText'
      + '\n 10\n' + r(x) + '\n 20\n' + r(y) + '\n 30\n0.0'
      + '\n 40\n' + r(h) + '\n  1\n' + s
      + '\n  7\nStandard\n100\nAcDbText\n 72\n0\n 73\n0');
  };
  // 填充矩形（SOLID 四点按 DXF 对角顺序输出，供品牌橙色方块使用）
  const sol = (x1, y1, x2, y2, color) => {
    lines.push('  0\nSOLID\n  5\n' + nextH() + '\n330\n' + ms
      + '\n100\nAcDbEntity\n  8\n0\n 62\n' + color
      + '\n100\nAcDbTrace'
      + '\n 10\n' + r(x1) + '\n 20\n' + r(y1) + '\n 30\n0.0'
      + '\n 11\n' + r(x2) + '\n 21\n' + r(y1) + '\n 31\n0.0'
      + '\n 12\n' + r(x1) + '\n 22\n' + r(y2) + '\n 32\n0.0'
      + '\n 13\n' + r(x2) + '\n 23\n' + r(y2) + '\n 33\n0.0');
  };
  for(const e of m.cutSegs) ln(dx(e[0]), dy(e[1]), dx(e[2]), dy(e[3]), 'cuts');
  for(const h of m.holes){
    const p = h.pts;
    for(let i = 0; i < p.length; i++){
      const a = p[i], b = p[(i + 1) % p.length];
      ln(dx(a[0]), dy(a[1]), dx(b[0]), dy(b[1]), 'cuts');
    }
  }
  for(const pts of bleedOutlineContours(m, bl)){
    for(let i = 0; i < pts.length; i++){
      const a = pts[i], b = pts[(i + 1) % pts.length];
      ln(dx(a[0]), dy(a[1]), dx(b[0]), dy(b[1]), 'bleeds');
    }
  }
  for(const e of m.creaseSegs) ln(dx(e[0]), dy(e[1]), dx(e[2]), dy(e[3]), 'folds');
  // 底部信息栏：与印刷 PDF 顶部 refHeaderOps 完全同源的版式/文案/坐标，
  // 以 y = 54.3 - mmY 垂直镜像落到页面底部 52.5mm 信息带（阅读顺序与 PDF 顶部一致）
  const colA = 56, valA = 110, colB = 171, valB = 215;
  const Yb = mmY => 54.3 - mmY;
  const fsLabel = 7.6 / PDF_K, fsVal = 8.2 / PDF_K, fsBrand = 15 / PDF_K;
  const ty = (mmY, pt) => Yb(mmY) - 0.22 * (pt / PDF_K);
  const cur = curMat();
  const basis = (m && m._v2sizeBasis) || null;
  const il = basis && isFinite(+basis.inless) ? +basis.inless
    : (cur && isFinite(+cur.inless) ? +cur.inless : (+v.t || 0) / 2);
  const ol = basis && isFinite(+basis.outless) ? +basis.outless
    : (cur && isFinite(+cur.outless) ? +cur.outless : (+v.t || 0) / 2);
  const dimLine = delta => {
    const a = ['L', 'W', 'H'].map(k => {
      const n = +v[k]; return isFinite(n) ? +Math.abs(n + delta).toFixed(2) : '0';
    });
    return a[0] + '(L)X' + a[1] + '(W)X' + a[2] + '(H) mm';
  };
  const doc = window.__BXH_DATA__ && window.__BXH_DATA__.design || {};
  // 顶部/底部细分隔线（与 refHeaderOps 的 1.8mm / 52.5mm 对齐）
  ln(10, Yb(1.8), F.W - 10, Yb(1.8), '0', 8);
  ln(colA, Yb(52.5), F.W - 12, Yb(52.5), '0', 8);
  // 盒子工坊标识：橙色填充方块 + 立方体轮廓，与「盒子工坊」同轴居中于 x=30.3mm 品牌区；
  // DXF 的 Standard 字体比 PDF 内嵌方圆体宽，按视觉尺寸等比缩小，避免覆盖 x=56 起的尺寸/材质列
  const bs = 11, bx = 30.3 - bs / 2, by = Yb(27);
  sol(bx, by, bx + bs, by + bs, 30);
  const cubeSeg = (x1, y1, x2, y2) => ln(
    bx + (x1 / 24) * bs, by + bs - (y1 / 24) * bs,
    bx + (x2 / 24) * bs, by + bs - (y2 / 24) * bs, '0', 7);
  [[12,2.5,21,7],[21,7,21,17],[21,17,12,21.5],[12,21.5,3,17],[3,17,3,7],[3,7,12,2.5],
   [3,7,12,11.5],[12,11.5,21,7],[12,11.5,12,21.5]].forEach(sg => cubeSeg.apply(null, sg));
  mt(30.3 - 2 * fsBrand, ty(36.5, 15), fsBrand, '盒子工坊');
  const rowsA = [
    ['内尺寸(Inside dimensions)', dimLine(-2 * il)],
    ['外尺寸(Outside dimension)', dimLine(2 * ol)],
    ['制造尺寸(Manufacture dimensions)', dimLine(0)],
    ['材质(Material)', base.name + '(' + (+v.t).toFixed(1) + 'mm)'],
    ['厚度(Thickness)', (+v.t).toFixed(1) + 'mm']
  ];
  rowsA.forEach((rw, i) => {
    const yy = 11 + i * 7.4;
    mt(colA, ty(yy, 7.6), fsLabel, rw[0], 8);
    mt(valA, ty(yy, 8.2), fsVal, rw[1]);
  });
  const rowsB = [
    ['备注(Remark)', ''],
    ['盒形代码(Box No.)', String(def.code || (doc.meta && doc.meta.box_code) || def.id || '')],
    ['展开面积(Design Area)', Math.round(bb.w) + 'mm X ' + Math.round(bb.h) + 'mm']
  ];
  rowsB.forEach((rw, i) => {
    const yy = 11 + i * 7.4;
    mt(colB, ty(yy, 7.6), fsLabel, rw[0], 8);
    if(rw[1]) mt(valB, ty(yy, 8.2), fsVal, rw[1]);
  });
  [['出血线', 3], ['切割线', 5], ['折叠线', 1]].forEach((it, i) => {
    const lx = colA + i * 26, yy = ty(48.2, 7.6);
    mt(lx, yy, fsLabel, it[0], 8);
    // 线与文字间隔 1 个字宽（3 字 + 1 字间距），并相对字高垂直居中
    const sx = lx + 4.2 * fsLabel, sy = yy + 0.45 * fsLabel;
    ln(sx, sy, sx + 9, sy, '0', it[1]);
  });
  const entities = '  0\nSECTION\n  2\nENTITIES\n' + lines.join('\n') + '\n  0\nENDSEC\n';
  if(SK){
    const head = SK.head
      .replace(/(\$HANDSEED\n\s+5\n)[0-9A-Fa-f]+/, '$1' + hnd.toString(16).toUpperCase())
      .replace(/(\$LIMMAX\n\s+10\n)[\d.eE+-]+(\n\s+20\n)[\d.eE+-]+/, '$1' + r(F.W) + '$2' + r(F.H))
      .replace(/(\$EXTMIN\n\s+10\n)[\d.eE+-]+(\n\s+20\n)[\d.eE+-]+(\n\s+30\n)[\d.eE+-]+/, (_, a, b, c) => a + '0.0' + b + '0.0' + c + '0.0')
      .replace(/(\$EXTMAX\n\s+10\n)[\d.eE+-]+(\n\s+20\n)[\d.eE+-]+(\n\s+30\n)[\d.eE+-]+/, (_, a, b, c) => a + r(F.W) + b + r(F.H) + c + '0.0');
    return head + entities + SK.tail;
  }
  return '0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n'
    + '0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n70\n5\n'
    + '0\nLAYER\n2\n0\n70\n0\n62\n7\n6\nCONTINUOUS\n'
    + '0\nLAYER\n2\nDefpoints\n70\n0\n62\n7\n6\nCONTINUOUS\n'
    + '0\nLAYER\n2\ncuts\n70\n0\n62\n5\n6\nCONTINUOUS\n'
    + '0\nLAYER\n2\nbleeds\n70\n0\n62\n3\n6\nCONTINUOUS\n'
    + '0\nLAYER\n2\nfolds\n70\n0\n62\n1\n6\nCONTINUOUS\n'
    + '0\nENDTAB\n0\nENDSEC\n' + entities + '0\nEOF\n';
}
// 浏览器 TextEncoder('gbk') 实际仍输出 UTF-8，这里用 TextDecoder('gbk') 反查建立 GBK 码表，
// 为 R12(AC1009) DXF 输出真正的 GBK 字节（$DWGCODEPAGE ANSI_936），否则 AI 打开中文变方框
let _gbkRev = null;
function gbkBytes(str){
  if(!_gbkRev){
    _gbkRev = Object.create(null);
    const dec = new TextDecoder('gbk'), buf = new Uint8Array(2);
    for(let a = 0x81; a <= 0xFE; a++) for(let c = 0x40; c <= 0xFE; c++){
      if(c === 0x7F) continue;
      buf[0] = a; buf[1] = c;
      const ch = dec.decode(buf);
      if(ch && ch.length === 1 && !_gbkRev[ch]) _gbkRev[ch] = [a, c];
    }
  }
  const out = [];
  for(const ch of str){
    const cp = ch.codePointAt(0);
    if(cp < 0x80) out.push(cp);
    else if(_gbkRev[ch]) out.push(_gbkRev[ch][0], _gbkRev[ch][1]);
    else out.push(63);
  }
  return new Uint8Array(out);
}
// 刀版 DXF 唯一出口（AC1009/R12）：与内部生成器完全同源的几何/信息栏，
// 去掉句柄/子类标记，中文按 GBK(ANSI_936) 输出，可稳定在 Illustrator 打开。
function buildStructDxfR12(m){
  const src = buildStructDxf(m);
  const ent = src.split('  2\nENTITIES\n')[1].split('  0\nENDSEC')[0];
  const ls = ent.split('\n'), out = [];
  for(let i = 0; i < ls.length - 1; i += 2){
    const c = ls[i];
    if(c === '  5' || c === '330' || c === '100') continue;
    out.push(c, ls[i + 1]);
  }
  const F = refPageFrame(m, app.bleed || 0, null, false);
  const head = '  0\nSECTION\n  2\nHEADER\n'
    + '  9\n$ACADVER\n  1\nAC1009\n'
    + '  9\n$DWGCODEPAGE\n  3\nANSI_936\n'
    + '  9\n$LIMMIN\n 10\n0.0\n 20\n0.0\n'
    + '  9\n$LIMMAX\n 10\n' + (+F.W).toFixed(3) + '\n 20\n' + (+F.H).toFixed(3) + '\n'
    + '  0\nENDSEC\n'
    + '  0\nSECTION\n  2\nTABLES\n'
    + '  0\nTABLE\n  2\nLTYPE\n 70\n1\n'
    + '  0\nLTYPE\n  2\nCONTINUOUS\n 70\n0\n  3\nSolid line\n 72\n65\n 73\n0\n 40\n0.0\n'
    + '  0\nENDTAB\n'
    + '  0\nTABLE\n  2\nLAYER\n 70\n4\n'
    + '  0\nLAYER\n  2\n0\n 70\n0\n 62\n7\n  6\nCONTINUOUS\n'
    + '  0\nLAYER\n  2\ncuts\n 70\n0\n 62\n5\n  6\nCONTINUOUS\n'
    + '  0\nLAYER\n  2\nbleeds\n 70\n0\n 62\n3\n  6\nCONTINUOUS\n'
    + '  0\nLAYER\n  2\nfolds\n 70\n0\n 62\n1\n  6\nCONTINUOUS\n'
    + '  0\nENDTAB\n'
    + '  0\nTABLE\n  2\nSTYLE\n 70\n1\n'
    + '  0\nSTYLE\n  2\nSTANDARD\n 70\n0\n 40\n0.0\n 41\n1.0\n 50\n0.0\n 71\n0\n 42\n2.5\n  3\ntxt\n  4\n\n'
    + '  0\nENDTAB\n  0\nENDSEC\n'
    + '  0\nSECTION\n  2\nBLOCKS\n  0\nENDSEC\n';
  const txt = head + '  0\nSECTION\n  2\nENTITIES\n' + out.join('\n') + '\n  0\nENDSEC\n  0\nEOF\n';
  const chunks = txt.split('\n').map(gbkBytes);
  const bytes = new Uint8Array(chunks.reduce((n, b) => n + b.length + 1, 0));
  let off = 0;
  for(const b of chunks){ bytes.set(b, off); off += b.length; bytes[off++] = 10; }
  return bytes;
}

/* ------------------------------ 导出：PDF / AI（自写矢量 PDF 生成器，带图层） ------------------------------ */
const PDF_K = 72 / 25.4;
function hexToRgb01(hex){
  const mm = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if(!mm) return null;
  const n = parseInt(mm[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
function pdfStr(s){
  const str = String(s == null ? '' : s);
  if(/^[\x20-\x7e]*$/.test(str)) return '(' + str.replace(/[\\()]/g, m => '\\' + m) + ')';
  let hex = 'FEFF';
  for(let i = 0; i < str.length; i++) hex += str.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return '<' + hex + '>';
}
function pdfTextWidth(str, size){
  let w = 0;
  for(const ch of String(str)){
    const c = ch.codePointAt(0);
    if(c > 0x2e80) w += size;
    else if(/[ilI1.,:;'|!\[\] ]/.test(ch)) w += size * 0.3;
    else if(/[A-Z@#%&mwMW]/.test(ch)) w += size * 0.72;
    else w += size * 0.56;
  }
  return w;
}
// 一段文字：纯英文用 Helvetica，含中文用 PDF 标准中文字体 STSong-Light（UniGB-UCS2-H）
function pdfTextCmd(x, y, size, str, rgb, center){
  const s = String(str == null ? '' : str);
  const ascii = /^[\x20-\x7e]*$/.test(s);
  const font = ascii ? 'F1' : 'F2';
  const tx = center ? (x - pdfTextWidth(s, size) / 2) : x;
  const col = (rgb || [0.35, 0.32, 0.29]).map(v => (+v).toFixed(3)).join(' ');
  return 'BT ' + col + ' rg /' + font + ' ' + size.toFixed(2) + ' Tf 1 0 0 1 ' + tx.toFixed(2) + ' ' + y.toFixed(2) + ' Tm ' + pdfStr(s) + ' Tj ET';
}
// base64 TTF → ASCIIHexDecode 流（保持整份 PDF 纯 ASCII，避免字符串转 Blob 时 UTF-8 改写字节）
function pdfBase64ToHex(b64){
  const bin = atob(b64);
  let hex = '';
  for(let i = 0; i < bin.length; i++) hex += bin.charCodeAt(i).toString(16).padStart(2, '0');
  return hex + '>';
}
// CIDFontType2 的 /W 宽度数组：相同宽度的连续 GID 合并成 [first last w]，其余按 [gid w] 输出
function pdfFontWidthArr(widths){
  const out = [];
  let i = 0;
  while(i < widths.length){
    const w = widths[i];
    let j = i + 1;
    while(j < widths.length && widths[j] === w) j++;
    if(j - i >= 3) out.push(i + ' ' + (j - 1) + ' ' + w);
    else for(let k = i; k < j; k++) out.push(k + ' [' + widths[k] + ']');
    i = j;
  }
  return out.join(' ');
}
// ToUnicode CMap：让内嵌方圆体文字在 PDF 中仍可正确选中/复制
function pdfFontToUnicode(f){
  const inv = Array(f.widths.length).fill(0);
  for(const [ch, gid] of Object.entries(f.chars)) if(gid < inv.length && !inv[gid]) inv[gid] = ch.codePointAt(0);
  // 按每 100 条切分 beginbfrange 块
  let out = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
    + '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n'
    + '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
  const lines = [];
  for(let gid = 0; gid < inv.length; gid++) if(inv[gid]) lines.push(gid);
  for(let i = 0; i < lines.length; i += 100){
    out += Math.min(100, lines.length - i) + ' beginbfrange\n';
    for(let k = i; k < Math.min(i + 100, lines.length); k++){
      const gid = lines[k];
      out += '<' + gid.toString(16).padStart(4, '0').toUpperCase() + '> <'
        + gid.toString(16).padStart(4, '0').toUpperCase() + '> <'
        + inv[gid].toString(16).padStart(4, '0').toUpperCase() + '>\n';
    }
    out += 'endbfrange\n';
  }
  return out + 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';
}
// 内嵌字体子集外的字符：不依赖阅读器是否装了标准 CJK 字体，
// 直接用浏览器可用字体（已下载方圆体优先，否则系统中文无衬线/宋体）离屏渲染为透明图像 XObject 嵌入 PDF，
// 保证任意文案都不缺字；同步返回图像描述供字宽计算与内容流引用。
let pdfGlyphImgs = null;
const pdfGlyphCache = new Map();
function pdfFallbackGlyphData(ch, size, rgb, bold){
  const c = rgb || [0.35, 0.32, 0.29];
  const cacheKey = ch + '|' + size.toFixed(2) + '|' + c.map(v => (+v).toFixed(3)).join(',') + '|' + (bold ? 1 : 0);
  if(pdfGlyphCache.has(cacheKey)) return pdfGlyphCache.get(cacheKey);
  const S = 4;
  const family = (document.fonts && Array.from(document.fonts).some(f => f.status === 'loaded' && f.family.replace(/^["']|["']$/g, '') === 'BXH-fangyuan'))
    ? '"BXH-fangyuan"' : '"Noto Sans SC","Microsoft YaHei","SimSun",sans-serif';
  const cv = document.createElement('canvas');
  cv.width = Math.max(8, Math.ceil(size * S * 1.8));
  cv.height = Math.max(8, Math.ceil(size * S * 1.6));
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.font = (bold ? '700 ' : '400 ') + (size * S).toFixed(2) + 'px ' + family + ',sans-serif';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = 'rgb(' + c.map(v => Math.round(Math.max(0, Math.min(1, +v)) * 255)).join(',') + ')';
  const baseline = size * S * 1.18;
  const advPx = ctx.measureText(ch).width;
  ctx.fillText(ch, 1, baseline);
  const data = ctx.getImageData(0, 0, cv.width, cv.height).data;
  let rgbHex = '', aHex = '';
  const r = Math.round(Math.max(0, Math.min(1, +c[0])) * 255);
  const g = Math.round(Math.max(0, Math.min(1, +c[1])) * 255);
  const b = Math.round(Math.max(0, Math.min(1, +c[2])) * 255);
  for(let i = 0; i < data.length; i += 4){
    const a = data[i + 3];
    rgbHex += ((a ? r : 255) << 16 | (a ? g : 255) << 8 | (a ? b : 255)).toString(16).padStart(6, '0');
    aHex += a.toString(16).padStart(2, '0');
  }
  const out = {
    w: cv.width / S, h: cv.height / S, baseline: baseline / S, adv: advPx / S,
    img: { w: cv.width, h: cv.height, hex: rgbHex + '>', filters: '/ASCIIHexDecode', smask: { w: cv.width, h: cv.height, hex: aHex + '>' } },
    imgList: null, idx: 0
  };
  pdfGlyphCache.set(cacheKey, out);
  return out;
}
function pdfFallbackGlyph(ch, size, rgb, bold){
  const d = pdfFallbackGlyphData(ch, size, rgb, bold);
  if(pdfGlyphImgs && d.imgList !== pdfGlyphImgs){
    d.idx = pdfGlyphImgs.length;
    pdfGlyphImgs.push(d.img);
    d.imgList = pdfGlyphImgs;
  }
  return d;
}
// 富文本：优先用内嵌方圆体（F3 常规 / F4 粗体，Identity-H 精确字宽）；
// 子集外非 ASCII 字符改用 pdfFallbackGlyph 渲染的透明图像，彻底消除「导出缺字体」；按真实宽度排布
function pdfRichTextOps(x, y, size, str, rgb, center, bold, F){
  const s = String(str == null ? '' : str);
  if(!s) return '';
  if(!F || !F.regular || !F.regular.chars) return pdfTextCmd(x, y, size, s, rgb, center);
  const col = (rgb || [0.35, 0.32, 0.29]).map(v => (+v).toFixed(3)).join(' ');
  const fd = bold ? F.bold : F.regular;
  const runs = [];
  for(const ch of s){
    let key;
    if(Object.prototype.hasOwnProperty.call(fd.chars, ch)) key = bold ? 'F4' : 'F3';
    else if(/^[\x20-\x7e]$/.test(ch)) key = 'F1';
    else key = 'IM';
    const last = runs[runs.length - 1];
    if(last && last.key === key && key !== 'IM') last.s += ch;
    else if(last && last.key === 'IM') last.glyphs.push(ch);
    else runs.push(key === 'IM' ? { key, glyphs: [ch] } : { key, s: ch });
  }
  const widthOf = (key, ch) => {
    if(key === 'F3' || key === 'F4'){
      const f = key === 'F3' ? F.regular : F.bold;
      return ((f.widths[f.chars[ch]] || f.upm) * size) / f.upm;
    }
    if(key === 'IM') return pdfFallbackGlyph(ch, size, rgb, bold).adv;
    return pdfTextWidth(ch, size);
  };
  let total = 0;
  for(const r of runs){
    if(r.key === 'IM') for(const ch of r.glyphs) total += widthOf('IM', ch);
    else for(const ch of r.s) total += widthOf(r.key, ch);
  }
  let cx = center ? x - total / 2 : x;
  let ops = '';
  for(const r of runs){
    if(r.key === 'IM'){
      for(const ch of r.glyphs){
        const im = pdfFallbackGlyph(ch, size, rgb, bold);
        ops += 'q ' + im.w.toFixed(3) + ' 0 0 ' + im.h.toFixed(3) + ' ' + cx.toFixed(2) + ' '
          + (y - im.baseline).toFixed(2) + ' cm /Im' + im.idx + ' Do Q\n';
        cx += im.adv;
      }
      continue;
    }
    let rw = 0;
    for(const ch of r.s) rw += widthOf(r.key, ch);
    let payload;
    if(r.key === 'F3' || r.key === 'F4'){
      const f = r.key === 'F3' ? F.regular : F.bold;
      payload = '<' + Array.from(r.s).map(ch => f.chars[ch].toString(16).padStart(4, '0').toUpperCase()).join('') + '>';
    } else {
      payload = '(' + r.s.replace(/[\\()]/g, m => '\\' + m) + ')';
    }
    ops += 'BT ' + col + ' rg /' + r.key + ' ' + size.toFixed(2) + ' Tf 1 0 0 1 '
      + cx.toFixed(2) + ' ' + y.toFixed(2) + ' Tm ' + payload + ' Tj ET\n';
    cx += rw;
  }
  return ops;
}
// RGB → CMYK（简单 UCR，DeviceCMYK 输出；不含 ICC 配置文件）
function rgbToCmyk(r, g, b){
  const k = 1 - Math.max(r, g, b);
  if(k >= 0.9999) return [0, 0, 0, 1];
  return [(1 - r - k) / (1 - k), (1 - g - k) / (1 - k), (1 - b - k) / (1 - k), k];
}
function rgbOpsToCmyk(ops){
  return String(ops).replace(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(rg|RG)/g,
    (_, r, g, b, op) => rgbToCmyk(+r, +g, +b).map(v => v.toFixed(3)).join(' ') + ' ' + (op === 'rg' ? 'k' : 'K'));
}
// 组装多页 PDF：每层用可选内容组（OCG）包起来，Acrobat / Illustrator 里可按图层开关；images 为共享图像 XObject（ASCIIHex 编码，保持整份 PDF 为纯文本）
// pages: [{ w, h, layers:[{ name, ops }] }]；cmyk=true 时图像以 DeviceCMYK 原始字节（可选 Flate 压缩）嵌入
function assemblePdfPages(pages, useFonts, images, cmyk, gsList, embedFonts){
  const imgs = images || [], gs = gsList || [];
  const objs = [];
  const addObj = s => { objs.push(s); return objs.length; };
  const catNo = addObj(null), pagesNo = addObj(null);
  const firstFontNo = objs.length + 1;
  let f3No = 0, f4No = 0;
  if(useFonts){
    addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    addObj('<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [' + (firstFontNo + 2) + ' 0 R] >>');
    addObj('<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /FontDescriptor ' + (firstFontNo + 3) + ' 0 R /DW 1000 >>');
    addObj('<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>');
    // 内嵌阿里妈妈方圆体子集（常规 F3 / 粗体 F4）：矢量文字、精确字宽，无需收件方安装字体
    if(embedFonts && embedFonts.regular && embedFonts.bold){
      for(const [fd, key] of [[embedFonts.regular, 'F3'], [embedFonts.bold, 'F4']]){
        const hex = pdfBase64ToHex(fd.b64);
        const fileNo = addObj('<< /Length ' + hex.length + ' /Filter /ASCIIHexDecode /Length1 ' + fd.bytes + ' >>\nstream\n' + hex + '\nendstream');
        const descNo = addObj('<< /Type /FontDescriptor /FontName /' + fd.name + ' /Flags 4 /FontBBox ['
          + fd.bbox.join(' ') + '] /ItalicAngle ' + fd.italicAngle + ' /Ascent ' + fd.ascent
          + ' /Descent ' + fd.descent + ' /CapHeight ' + fd.capHeight + ' /StemV 80 /FontFile2 '
          + fileNo + ' 0 R >>');
        const cidNo = addObj('<< /Type /Font /Subtype /CIDFontType2 /BaseFont /' + fd.name
          + ' /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor '
          + descNo + ' 0 R /DW 1000 /CIDToGIDMap /Identity /W [' + pdfFontWidthArr(fd.widths) + '] >>');
        const cmap = pdfFontToUnicode(fd);
        const tuNo = addObj('<< /Length ' + cmap.length + ' >>\nstream\n' + cmap + '\nendstream');
        const type0No = addObj('<< /Type /Font /Subtype /Type0 /BaseFont /' + fd.name
          + ' /Encoding /Identity-H /DescendantFonts [' + cidNo + ' 0 R] /ToUnicode ' + tuNo + ' 0 R >>');
        if(key === 'F3') f3No = type0No; else f4No = type0No;
      }
    }
  }
  const firstGsNo = objs.length + 1;
  for(const a of gs) addObj('<< /Type /ExtGState /ca ' + (+a).toFixed(3) + ' /CA ' + (+a).toFixed(3) + ' >>');
  // 软蒙版对象全部先写入，保证彩色图像 XObject 从 firstImgNo 起连续编号（/Im0../ImN-1）
  const smaskNos = imgs.map(im => {
    if(!im.smask) return 0;
    const s = im.smask;
    return addObj('<< /Type /XObject /Subtype /Image /Width ' + s.w + ' /Height ' + s.h
      + ' /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter [' + (s.filters || '/ASCIIHexDecode')
      + '] /Length ' + s.hex.length + ' >>\nstream\n' + s.hex + '\nendstream');
  });
  const firstImgNo = objs.length + 1;
  imgs.forEach((im, i) => {
    const smaskRef = smaskNos[i] ? ' /SMask ' + smaskNos[i] + ' 0 R' : '';
    const cs = im.cmyk ? '/DeviceCMYK' : '/DeviceRGB';
    const filter = im.cmyk ? (im.filters || '/ASCIIHexDecode') : (im.filters || '/ASCIIHexDecode /DCTDecode');
    addObj('<< /Type /XObject /Subtype /Image /Width ' + im.w + ' /Height ' + im.h + ' /ColorSpace ' + cs + ' /BitsPerComponent 8 /Filter [' + filter + ']' + smaskRef + ' /Length ' + im.hex.length + ' >>\nstream\n' + im.hex + '\nendstream');
  });
  const fontRes = useFonts ? ('/F1 ' + firstFontNo + ' 0 R /F2 ' + (firstFontNo + 1) + ' 0 R'
    + (f3No ? ' /F3 ' + f3No + ' 0 R /F4 ' + f4No + ' 0 R' : '')) : '';
  const sharedRes = (useFonts ? '/Font << ' + fontRes + ' >> ' : '')
    + (gs.length ? '/ExtGState << ' + gs.map((_, i) => '/GS' + i + ' ' + (firstGsNo + i) + ' 0 R').join(' ') + ' >> ' : '')
    + (imgs.length ? '/XObject << ' + imgs.map((_, i) => '/Im' + i + ' ' + (firstImgNo + i) + ' 0 R').join(' ') + ' >> ' : '');
  const pageNos = [], allOcgNos = [];
  for(const pg of pages){
    const layers = pg.layers || [];
    const content = layers.map((ly, i) => '/OC /MC' + i + ' BDC\n' + (cmyk ? rgbOpsToCmyk(ly.ops) : ly.ops) + '\nEMC').join('\n');
    const contentNo = addObj('<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream');
    const ocgNos = layers.map(ly => addObj('<< /Type /OCG /Name ' + pdfStr(ly.name) + ' >>'));
    allOcgNos.push(...ocgNos);
    const props = layers.map((_, i) => '/MC' + i + ' ' + ocgNos[i] + ' 0 R').join(' ');
    const res = '/ProcSet [/PDF /Text /ImageC] ' + (layers.length ? '/Properties << ' + props + ' >> ' : '') + sharedRes;
    const group = cmyk ? ' /Group << /CS /DeviceCMYK /S /Transparency >>' : '';
    pageNos.push(addObj('<< /Type /Page /Parent ' + pagesNo + ' 0 R /MediaBox [0 0 ' + pg.w.toFixed(3) + ' ' + pg.h.toFixed(3) + ']' + group + ' /Resources << ' + res + ' >> /Contents ' + contentNo + ' 0 R >>'));
  }
  let catalog = '<< /Type /Catalog /Pages ' + pagesNo + ' 0 R';
  if(allOcgNos.length){
    const refs = allOcgNos.map(n => n + ' 0 R').join(' ');
    catalog += ' /OCProperties << /OCGs [' + refs + '] /D << /Order [' + refs + '] /ON [' + refs + '] >> >>';
  }
  objs[catNo - 1] = catalog + ' >>';
  objs[pagesNo - 1] = '<< /Type /Pages /Kids [' + pageNos.map(n => n + ' 0 R').join(' ') + '] /Count ' + pageNos.length + ' >>';
  let pdf = '%PDF-1.5\n%----\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(pdf.length); pdf += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
  const xref = pdf.length;
  pdf += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n';
  for(const off of offs) pdf += String(off).padStart(10, '0') + ' 00000 n \n';
  pdf += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return pdf;
}
function assemblePdf(pageW, pageH, layers, useFonts, images, cmyk){
  return assemblePdfPages([{ w: pageW, h: pageH, layers }], useFonts, images, cmyk);
}

// 刀版 PDF：只输出外侧面刀版信息（出血线绿 / 切割线蓝 / 折叠线红 + 顶部信息栏），
// 无纸色、无图片与文字工艺、无内侧面；1:1 毫米坐标，与印刷 PDF 共用版式与线色
function buildStructPdf(m){
  const def = curDef(), v = curVals(), base = basePaper(), bb = m.bbox, bl = app.bleed || 0;
  const F = refPageFrame(m, bl, null, false);
  const fonts = window.__BXH_PDF_FONTS__ || null;
  const imgList = []; pdfGlyphImgs = imgList;
  const lw = (0.20 * F.K).toFixed(2);
  // 出血线取与 DXF 共用的合并外轮廓（bleedOutlineContours）：只在外侧面外缘一圈，
  // 平滑跨过锁扣窄缝，不会在内部折痕/面边界处出现绿线。
  // 印刷 PDF 用双层粗描边是因为其「纸面 ART」层会盖住内部边界；刀版 PDF 无纸面层，不能照搬。
  let bleedOps = '';
  for(const pts of bleedOutlineContours(m, bl)) bleedOps += F.pathPts(pts) + ' h S\n';
  bleedOps = refRgb(PRINT_REF.bleed) + ' RG\n' + lw + ' w\n1 J 1 j\n[] 0 d\n' + bleedOps;
  let cutOps = refRgb(PRINT_REF.cut) + ' RG\n' + lw + ' w\n1 J 1 j\n[] 0 d\n';
  for(const e of m.cutSegs) cutOps += F.segLine(e) + '\n';
  for(const h of m.holes) cutOps += F.pathPts(h.pts) + ' h S\n';
  let creaseOps = refRgb(PRINT_REF.crease) + ' RG\n' + lw + ' w\n1 J 1 j\n[] 0 d\n';
  for(const e of m.creaseSegs) creaseOps += F.segLine(e) + '\n';
  const infoOps = refHeaderOps(F, def, v, base, bb, bl, 'front', F.PX, F.PY, F.f3, fonts)
    + refCornerOps(F.W, F.H, F.PX, F.PY, F.f3)
    + refTitleOps(F.W, F.H, def.name || '刀版图', F.PX, F.PY, 12.5, fonts);
  const pdf = assemblePdfPages([{ w: F.W * F.K, h: F.H * F.K, layers: [
    { name: '出血线 BLEED', ops: bleedOps },
    { name: '切割线 CUT', ops: cutOps },
    { name: '压痕线 CREASE', ops: creaseOps },
    { name: '标注 INFO', ops: infoOps }
  ]}], true, imgList, false, [], fonts);
  pdfGlyphImgs = null;
  return pdf;
}

// 图片转 JPEG：导出 PDF 用原图（不降采样、不设 1600px 上限），透明处用面板底色垫底
function loadImgEl(src){
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('图片读取失败'));
    im.src = src;
  });
}
async function decoToJpeg(d, bgHex){
  const src = d.src || d.dataSrc; if(!src) return null;
  const orig = window.BoxWebImage && window.BoxWebImage.origSrc ? await window.BoxWebImage.origSrc(src) : src;
  const im = await loadImgEl(orig);
  const cw = im.naturalWidth || 1, ch = im.naturalHeight || 1;
  const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
  const ctx = cv.getContext('2d');
  const bg = hexToRgb01(bgHex) || [1, 1, 1];
  ctx.fillStyle = 'rgb(' + Math.round(bg[0] * 255) + ',' + Math.round(bg[1] * 255) + ',' + Math.round(bg[2] * 255) + ')';
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(im, 0, 0, cw, ch);
  const dataUrl = cv.toDataURL('image/jpeg', 0.95);
  const b64 = dataUrl.split(',')[1] || '';
  const bin = atob(b64);
  let hex = '';
  for(let i = 0; i < bin.length; i++) hex += (bin.charCodeAt(i) & 255).toString(16).padStart(2, '0').toUpperCase();
  return { w: cw, h: ch, hex: hex + '>' };
}
// 带透明通道的 PDF 图像：彩色 JPEG + 灰度 SMask（软蒙版），透明处保留下层内容而不是垫白底
async function decoToPdfImage(d){
  const src = d.src || d.dataSrc; if(!src) return null;
  const orig = window.BoxWebImage && window.BoxWebImage.origSrc ? await window.BoxWebImage.origSrc(src) : src;
  const im = await loadImgEl(orig);
  const cw = im.naturalWidth || 1, ch = im.naturalHeight || 1;
  const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, cw, ch);
  ctx.drawImage(im, 0, 0, cw, ch);
  const rgba = ctx.getImageData(0, 0, cw, ch).data;
  let hasAlpha = false;
  for(let i = 3; i < rgba.length; i += 4) if(rgba[i] < 250){ hasAlpha = true; break; }
  if(!hasAlpha) return decoToJpeg(d, '#ffffff');
  const color = document.createElement('canvas'); color.width = cw; color.height = ch;
  const cctx = color.getContext('2d');
  const cd = cctx.createImageData(cw, ch);
  const gray = new Uint8Array(cw * ch);
  for(let i = 0, p = 0; i < rgba.length; i += 4, p++){
    const a = rgba[i + 3];
    cd.data[i]     = a ? rgba[i] : 255;
    cd.data[i + 1] = a ? rgba[i + 1] : 255;
    cd.data[i + 2] = a ? rgba[i + 2] : 255;
    cd.data[i + 3] = 255;
    gray[p] = a;
  }
  cctx.putImageData(cd, 0, 0);
  const b64 = color.toDataURL('image/jpeg', 0.95).split(',')[1] || '';
  const bin = atob(b64);
  let hex = '';
  for(let i = 0; i < bin.length; i++) hex += (bin.charCodeAt(i) & 255).toString(16).padStart(2, '0').toUpperCase();
  let mbytes = gray, mfilters = '/ASCIIHexDecode';
  if(window.CompressionStream){
    try {
      const cs = new CompressionStream('deflate');
      const w = cs.writable.getWriter(); w.write(gray); w.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      if(buf.byteLength < gray.length){ mbytes = new Uint8Array(buf); mfilters = '/ASCIIHexDecode /FlateDecode'; }
    } catch(_){}
  }
  let mhex = '';
  for(let i = 0; i < mbytes.length; i++) mhex += (mbytes[i] & 255).toString(16).padStart(2, '0').toUpperCase();
  return {
    w: cw, h: ch, hex: hex + '>', filters: '/ASCIIHexDecode /DCTDecode',
    smask: { w: cw, h: ch, hex: mhex + '>', filters: mfilters }
  };
}
// 工艺表专用：把元素转成纯黑剪影（原透明通道直接作蒙版；白底不透明图按离白程度生成剪影）
async function decoToBlackPdfImage(d, cmyk){
  if(cmyk) return await decoToCmykPdfImage(d, true);
  const src = d.src || d.dataSrc; if(!src) return null;
  const orig = window.BoxWebImage && window.BoxWebImage.origSrc ? await window.BoxWebImage.origSrc(src) : src;
  const im = await loadImgEl(orig);
  const cw = im.naturalWidth || 1, ch = im.naturalHeight || 1;
  const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, cw, ch); ctx.drawImage(im, 0, 0, cw, ch);
  const rgba = ctx.getImageData(0, 0, cw, ch).data;
  let hasAlpha = false;
  for(let i = 3; i < rgba.length; i += 4) if(rgba[i] < 250){ hasAlpha = true; break; }
  const gray = new Uint8Array(cw * ch);
  for(let i = 0, p = 0; i < rgba.length; i += 4, p++){
    gray[p] = hasAlpha ? rgba[i + 3] : Math.min(255, Math.round((255 - Math.min(rgba[i], rgba[i + 1], rgba[i + 2])) * 1.15));
  }
  const color = document.createElement('canvas'); color.width = cw; color.height = ch;
  const cctx = color.getContext('2d');
  cctx.fillStyle = '#000'; cctx.fillRect(0, 0, cw, ch);
  const b64 = color.toDataURL('image/jpeg', 0.5).split(',')[1] || '';
  const bin = atob(b64);
  let hex = '';
  for(let i = 0; i < bin.length; i++) hex += (bin.charCodeAt(i) & 255).toString(16).padStart(2, '0').toUpperCase();
  let mbytes = gray, mfilters = '/ASCIIHexDecode';
  if(window.CompressionStream){
    try {
      const cs = new CompressionStream('deflate');
      const w = cs.writable.getWriter(); w.write(gray); w.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      if(buf.byteLength < gray.length){ mbytes = new Uint8Array(buf); mfilters = '/ASCIIHexDecode /FlateDecode'; }
    } catch(_){}
  }
  let mhex = '';
  for(let i = 0; i < mbytes.length; i++) mhex += (mbytes[i] & 255).toString(16).padStart(2, '0').toUpperCase();
  return {
    w: cw, h: ch, hex: hex + '>', filters: '/ASCIIHexDecode /DCTDecode',
    smask: { w: cw, h: ch, hex: mhex + '>', filters: mfilters }
  };
}
// 原始字节 → ASCIIHex（可先 Flate 压缩）编码为 PDF 流
async function rawToPdfHex(bytes, compress){
  let use = bytes, filters = '/ASCIIHexDecode';
  if(compress && window.CompressionStream){
    try {
      const cs = new CompressionStream('deflate');
      const w = cs.writable.getWriter(); w.write(bytes); w.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      if(buf.byteLength < bytes.length){ use = new Uint8Array(buf); filters = '/ASCIIHexDecode /FlateDecode'; }
    } catch(_){}
  }
  let hex = '';
  for(let i = 0; i < use.length; i++) hex += (use[i] & 255).toString(16).padStart(2, '0').toUpperCase();
  return { hex: hex + '>', filters };
}
// CMYK 带透明通道的 PDF 图像：DeviceCMYK 原始字节 + DeviceGray SMask；black=true 时输出纯黑剪影（工艺表用）
async function decoToCmykPdfImage(d, black){
  const src = d.src || d.dataSrc; if(!src) return null;
  const orig = window.BoxWebImage && window.BoxWebImage.origSrc ? await window.BoxWebImage.origSrc(src) : src;
  const im = await loadImgEl(orig);
  const cw = im.naturalWidth || 1, ch = im.naturalHeight || 1;
  const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, cw, ch); ctx.drawImage(im, 0, 0, cw, ch);
  const rgba = ctx.getImageData(0, 0, cw, ch).data;
  let hasAlpha = false;
  for(let i = 3; i < rgba.length; i += 4) if(rgba[i] < 250){ hasAlpha = true; break; }
  const raw = new Uint8Array(cw * ch * 4), gray = new Uint8Array(cw * ch);
  for(let i = 0, j = 0, p = 0; i < rgba.length; i += 4, j += 4, p++){
    const a = rgba[i + 3];
    gray[p] = hasAlpha ? a : 255;
    if(black){
      raw[j] = 0; raw[j + 1] = 0; raw[j + 2] = 0; raw[j + 3] = 255;  // K=1 纯黑，剪影形状由 SMask 控制
      if(!hasAlpha) gray[p] = Math.min(255, Math.round((255 - Math.min(rgba[i], rgba[i + 1], rgba[i + 2])) * 1.15));
    } else {
      const c = rgbToCmyk(rgba[i] / 255, rgba[i + 1] / 255, rgba[i + 2] / 255);
      raw[j] = Math.round(c[0] * 255); raw[j + 1] = Math.round(c[1] * 255);
      raw[j + 2] = Math.round(c[2] * 255); raw[j + 3] = Math.round(c[3] * 255);
    }
  }
  const enc = await rawToPdfHex(raw, true);
  const out = { w: cw, h: ch, hex: enc.hex, cmyk: true, filters: enc.filters };
  if(hasAlpha || (black && gray.some(v => v < 255))){
    const m = await rawToPdfHex(gray, true);
    out.smask = { w: cw, h: ch, hex: m.hex, filters: m.filters };
  }
  return out;
}
// CMYK 模式图像：Canvas 解码原图 → RGB 转 CMYK 原始字节 → 优先 Flate 压缩 → ASCIIHex 编码嵌入 DeviceCMYK XObject
async function decoToCmykImage(d, bgHex){
  const src = d.src || d.dataSrc; if(!src) return null;
  const orig = window.BoxWebImage && window.BoxWebImage.origSrc ? await window.BoxWebImage.origSrc(src) : src;
  const im = await loadImgEl(orig);
  const cw = im.naturalWidth || 1, ch = im.naturalHeight || 1;
  const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const bg = hexToRgb01(bgHex) || [1, 1, 1];
  ctx.fillStyle = 'rgb(' + Math.round(bg[0] * 255) + ',' + Math.round(bg[1] * 255) + ',' + Math.round(bg[2] * 255) + ')';
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(im, 0, 0, cw, ch);
  const rgba = ctx.getImageData(0, 0, cw, ch).data;
  const raw = new Uint8Array(cw * ch * 4);
  for(let i = 0, j = 0; i < rgba.length; i += 4, j += 4){
    const c = rgbToCmyk(rgba[i] / 255, rgba[i + 1] / 255, rgba[i + 2] / 255);
    raw[j] = Math.round(c[0] * 255); raw[j + 1] = Math.round(c[1] * 255);
    raw[j + 2] = Math.round(c[2] * 255); raw[j + 3] = Math.round(c[3] * 255);
  }
  let bytes = raw, filters = '/ASCIIHexDecode';
  if(window.CompressionStream){
    try {
      const cs = new CompressionStream('deflate');
      const w = cs.writable.getWriter(); w.write(raw); w.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      if(buf.byteLength < raw.length){ bytes = new Uint8Array(buf); filters = '/ASCIIHexDecode /FlateDecode'; }
    } catch(_){}
  }
  let hex = '';
  for(let i = 0; i < bytes.length; i++) hex += (bytes[i] & 255).toString(16).padStart(2, '0').toUpperCase();
  return { w: cw, h: ch, hex: hex + '>', cmyk: true, filters };
}

// 印刷 PDF：1:1 打印参考图 —— 带当前正面 / 背面（外表面 / 内表面）的纸色、底色、图片图案、挖空、切线 / 压痕线、面板名和顶部信息
// cmyk=true 时整页颜色与图像均以 DeviceCMYK 输出
async function buildPrintPdf(m, side, cmyk){
  const def = curDef(), v = curVals();
  const useSide = side || app.art.side;
  const paper = curPaper(useSide);
  const artMap = curArt()[useSide] || {};
  const sideName = ART_SIDE_NAME[useSide] || '正面（外表面）';
  const bb = m.bbox, pad = 14, topPad = 18;
  const vx = bb.x0 - pad, vy = bb.y0 - pad - topPad;
  const vw = bb.w + pad * 2, vh = bb.h + pad * 2 + topPad;
  const K = PDF_K;
  const X = x => (x - vx) * K;
  const Y = y => (vy + vh - y) * K;
  const f3 = n => (+n).toFixed(3);
  const pathPts = pts => {
    let s = f3(X(pts[0][0])) + ' ' + f3(Y(pts[0][1])) + ' m';
    for(let i = 1; i < pts.length; i++) s += ' ' + f3(X(pts[i][0])) + ' ' + f3(Y(pts[i][1])) + ' l';
    return s;
  };
  const segLine = e => f3(X(e[0])) + ' ' + f3(Y(e[1])) + ' m ' + f3(X(e[2])) + ' ' + f3(Y(e[3])) + ' l S';

  // 1) 纸面：纸色面板 + 面板自定义底色 + 图片图案 + 挖空
  const paperRgb = hexToRgb01(paper.fill) || [0.965, 0.918, 0.839];
  let paperOps = paperRgb.map(x => f3(x)).join(' ') + ' rg\n';
  for(const p of m.panels) paperOps += pathPts(p.pts) + ' h f\n';
  for(const p of m.panels){
    const d = artMap[p.id];
    const rgb = (d && d.color && !d.floatId) ? hexToRgb01(d.color) : null;
    if(rgb) paperOps += rgb.map(x => f3(x)).join(' ') + ' rg\n' + pathPts(p.pts) + ' h f\n';
  }
  const imgList = [], imgKey = {};
  // 纸面图片（AI纹理 / 上传纹理）：用原图按 150mm 平铺，与 Web 纸面一致
  const sf = curSurface(useSide);
  const cachedTex = sf && sf.texture && window.__TEXDATA ? window.__TEXDATA['surface_' + sf.texture] : null;
  const tileSrc = sf && (sf.mode === 'image' || sf.mode === 'texture')
    ? (sf.dataSrc || cachedTex || (SURF && sf.texture ? SURF.textureUri(sf.texture) : null)) : null;
  if(tileSrc){
    try {
      const jpg = cmyk ? await decoToCmykImage({ src: tileSrc }, paper.fill) : await decoToJpeg({ src: tileSrc }, paper.fill);
      if(jpg){
        const sidx = imgList.length; imgList.push(jpg);
        const tile = 150, K2 = K;
        const clip = m.panels.map(p => pathPts(p.pts) + ' h').join(' ');
        paperOps += 'q\n' + clip + ' W n\n';
        for(let tx = Math.floor(vx / tile) * tile; tx < vx + vw; tx += tile){
          for(let ty = Math.floor(vy / tile) * tile; ty < vy + vh; ty += tile){
            const ex = (tx - vx) * K2, ey = (vy + vh - (ty + tile)) * K2;
            paperOps += 'q\n' + [tile * K2, 0, 0, tile * K2, ex, ey].map(f3).join(' ') + ' cm\n/Im' + sidx + ' Do\nQ\n';
          }
        }
        paperOps += 'Q\n';
      }
    } catch(_){}
  }
  for(const p of m.panels){
    const d = artMap[p.id];
    if(!d || !(d.src || d.dataSrc)) continue;
    const bgHex = (d.color && hexToRgb01(d.color)) ? d.color : paper.fill;
    const key = String(d.src || d.dataSrc) + '|' + bgHex;
    let idx = imgKey[key];
    if(idx == null){
      try {
        const jpg = cmyk ? await decoToCmykImage(d, bgHex) : await decoToJpeg(d, bgHex);
        if(jpg){ idx = imgList.length; imgList.push(jpg); imgKey[key] = idx; }
      } catch(_){ idx = undefined; }
    }
    if(idx == null) continue;
    const g = decoGeom(p, d);
    const rad = (g.rot || 0) * Math.PI / 180;
    const cs = Math.cos(rad), sn = Math.sin(rad);
    // 图片局部坐标 (s,t) ∈ [0,1]² → 刀版坐标（y 向下，与页面 SVG 一致）→ PDF 坐标（y 向上）
    const A = cs * g.dw * K, B = -sn * g.dw * K;
    const C = sn * g.dh * K, D = cs * g.dh * K;
    const ex = (g.cx - vx - (g.dw / 2) * cs - (g.dh / 2) * sn) * K;
    const ey = (vy + vh - g.cy + (g.dw / 2) * sn - (g.dh / 2) * cs) * K;
    paperOps += 'q\n' + pathPts(p.pts) + ' h W n\n' + [A, B, C, D, ex, ey].map(f3).join(' ') + ' cm\n/Im' + idx + ' Do\nQ\n';
  }
  paperOps += '1 1 1 rg\n';
  for(const h of m.holes) paperOps += pathPts(h.pts) + ' h f\n';

  // 2) 切线
  const lw = (0.35 * K).toFixed(2);
  let cutOps = '0.827 0.184 0.184 RG\n' + lw + ' w\n1 J 1 j\n[] 0 d\n';
  for(const e of m.cutSegs) cutOps += segLine(e) + '\n';
  for(const h of m.holes) cutOps += pathPts(h.pts) + ' h S\n';

  // 3) 压痕线
  let creaseOps = '0.098 0.463 0.824 RG\n' + lw + ' w\n1 J 1 j\n[' + (2.6 * K).toFixed(2) + ' ' + (1.8 * K).toFixed(2) + '] 0 d\n';
  for(const e of m.creaseSegs) creaseOps += segLine(e) + '\n';
  creaseOps += '[] 0 d\n';

  // 4) 标注（面板名 + 顶部信息行）
  let annoOps = '';
  for(const l of m.labels){
    const sz = Math.max(4.5, l.size * K);
    const px = X(l.x), py = Y(l.y) - sz * 0.35;
    annoOps += pdfTextCmd(px, py, sz, l.text, [0.3, 0.27, 0.24], true) + '\n';
  }
  const info1 = def.name + '  |  ' + v.L + ' × ' + v.W + ' × ' + v.H + ' mm  |  纸厚 ' + (+v.t).toFixed(1) + ' mm  |  ' + paper.name + '  |  展开 ' + Math.round(bb.w) + ' × ' + Math.round(bb.h) + ' mm  |  1:1  |  印刷面：' + sideName;
  const info2 = '红实线 = 切线    蓝虚线 = 压痕线    单位 mm    ' + (cmyk ? 'CMYK 模式' : 'RGB 模式') + '印刷参考图（仅作外观 / 对位参考，裁切以结构文件为准）';
  annoOps += pdfTextCmd(X(vx + 4), Y(vy + 6.2), 10, info1, [0.23, 0.2, 0.17], false) + '\n';
  annoOps += pdfTextCmd(X(vx + 4), Y(vy + 12.2), 8, info2, [0.45, 0.42, 0.38], false) + '\n';

  const layers = [
    { name: '纸面', ops: paperOps },
    { name: '切线 CUT', ops: cutOps },
    { name: '压痕线 CREASE', ops: creaseOps },
    { name: '标注', ops: annoOps }
  ];
  if(cmyk) layers.forEach(ly => { ly.ops = rgbOpsToCmyk(ly.ops); });
  return assemblePdf(vw * K, vh * K, layers, true, imgList, !!cmyk);
}

/* ---------------- 印刷 PDF RGB：按参考版式的多页输出（盒子工坊品牌） ---------------- */
// 参考线色：出血线绿、切割线蓝、折叠线红（与画布视图相反，与印刷参考稿一致）
const PRINT_REF = {
  bleed:  [0.396, 0.769, 0.184],  // #65C42F
  cut:    [0.000, 0.004, 0.502],  // #000180
  crease: [0.996, 0.027, 0.024],  // #FE0706
  ink:    [0.157, 0.176, 0.216],  // #282D37
  gray:   [0.420, 0.420, 0.420],
  rule:   [0.620, 0.620, 0.620]
};
function refRgb(c){ return c.map(x => (+x).toFixed(3)).join(' '); }
function procDisplayName(p){
  const t = (p && p.type) || '', v = (p && p.variant) || '';
  if(t === 'foil'){
    const o = (PROC_DEFS.foil.options.find(x => x.key === v) || PROC_DEFS.foil.options[0]);
    return o.name;
  }
  if(t === 'emboss') return v === 'concave' ? '压凹' : '击凸';
  if(t === 'uv') return 'UV';
  return PROC_DEFS[t] ? PROC_DEFS[t].label : String(t);
}
// SVG 出血轮廓（bleedToPath 的 M/L/A/Z）→ PDF 路径操作；A 圆弧按 SVG 端点参数化求圆心后细分折线逼近（与画布圆角一致）
function pdfBleedPath(dStr, X, Y, f3){
  const tok = String(dStr || '').match(/[MLAZ]|-?\d+(?:\.\d+)?/g) || [];
  let i = 0, cmd = '', out = '', px = 0, py = 0;
  while(i < tok.length){
    if(/^[MLAZ]$/.test(tok[i])) cmd = tok[i++];
    if(cmd === 'M' || cmd === 'L'){
      const x = +tok[i++], y = +tok[i++];
      if(!isFinite(x) || !isFinite(y)) break;
      out += ' ' + f3(X(x)) + ' ' + f3(Y(y)) + ' ' + (cmd === 'M' ? 'm' : 'l');
      px = x; py = y;
    } else if(cmd === 'A'){
      const rxArg = +tok[i++], ryArg = +tok[i++], rot = +tok[i++], large = +tok[i++], sweep = +tok[i++];
      const ex = +tok[i++], ey = +tok[i++];
      if(!isFinite(ex) || !isFinite(ey)) break;
      // SVG 1.1 F.6.5：端点参数化转圆心参数化，再按角度细分成折线（圆角平滑，不再出现斜切角）
      const phi = (rot || 0) * Math.PI / 180, cp = Math.cos(phi), sp = Math.sin(phi);
      const dx2 = (px - ex) / 2, dy2 = (py - ey) / 2;
      const x1p = cp * dx2 + sp * dy2, y1p = -sp * dx2 + cp * dy2;
      let rx = Math.abs(rxArg), ry = Math.abs(ryArg);
      if(rx < 1e-6 || ry < 1e-6){ out += ' ' + f3(X(ex)) + ' ' + f3(Y(ey)) + ' l'; px = ex; py = ey; continue; }
      const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
      if(lam > 1){ const sc = Math.sqrt(lam); rx *= sc; ry *= sc; }
      const num = Math.max(0, rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p);
      const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
      const coef = den > 1e-12 ? (large === sweep ? -1 : 1) * Math.sqrt(num / den) : 0;
      const cxp = coef * (rx * y1p / ry), cyp = coef * (-ry * x1p / rx);
      const cx = cp * cxp - sp * cyp + (px + ex) / 2;
      const cy = sp * cxp + cp * cyp + (py + ey) / 2;
      const vecAngle = (ux, uy, vx, vy) => {
        const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
        let a = Math.acos(Math.max(-1, Math.min(1, len ? (ux * vx + uy * vy) / len : 1)));
        if(ux * vy - uy * vx < 0) a = -a;
        return a;
      };
      const ax = (x1p - cxp) / rx, ay = (y1p - cyp) / ry;
      const bx = (-x1p - cxp) / rx, by = (-y1p - cyp) / ry;
      const t1 = vecAngle(1, 0, ax, ay);
      let dt = vecAngle(ax, ay, bx, by);
      if(!sweep && dt > 0) dt -= 2 * Math.PI;
      else if(sweep && dt < 0) dt += 2 * Math.PI;
      if(!large && Math.abs(dt) > Math.PI) dt += dt > 0 ? -2 * Math.PI : 2 * Math.PI;
      else if(large && Math.abs(dt) < Math.PI) dt += dt > 0 ? 2 * Math.PI : -2 * Math.PI;
      const steps = Math.max(2, Math.ceil(Math.abs(dt) / (Math.PI / 24)));
      for(let s = 1; s <= steps; s++){
        const th = t1 + dt * s / steps;
        const qx = cx + cp * rx * Math.cos(th) - sp * ry * Math.sin(th);
        const qy = cy + sp * rx * Math.cos(th) + cp * ry * Math.sin(th);
        out += ' ' + f3(X(qx)) + ' ' + f3(Y(qy)) + ' l';
      }
      px = ex; py = ey;
    } else if(cmd === 'Z'){
      out += ' h'; cmd = '';
    } else break;
  }
  return out;
}
// SVG 路径（M/L/A/Z）细分为闭合轮廓点列；圆弧按 SVG 端点参数化求圆心后细分，与画布圆角一致
function svgPathToContours(dStr){
  const tok = String(dStr || '').match(/[MLAZ]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g) || [];
  const contours = [];
  let i = 0, cmd = '', pts = [], px = 0, py = 0;
  const flush = () => {
    if(pts.length > 2){
      const clean = [pts[0]];
      for(let k = 1; k < pts.length; k++){
        if(Math.hypot(pts[k][0] - clean[clean.length - 1][0], pts[k][1] - clean[clean.length - 1][1]) > 0.01) clean.push(pts[k]);
      }
      if(clean.length > 2 && Math.hypot(clean[0][0] - clean[clean.length - 1][0], clean[0][1] - clean[clean.length - 1][1]) < 0.01) clean.pop();
      if(clean.length > 2) contours.push(clean);
    }
    pts = [];
  };
  const vecAngle = (ux, uy, vx, vy) => {
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    let a = Math.acos(Math.max(-1, Math.min(1, len ? (ux * vx + uy * vy) / len : 1)));
    if(ux * vy - uy * vx < 0) a = -a;
    return a;
  };
  while(i < tok.length){
    if(/^[MLAZ]$/.test(tok[i])) cmd = tok[i++];
    if(cmd === 'M'){
      flush();
      const x = +tok[i++], y = +tok[i++];
      if(!isFinite(x) || !isFinite(y)) break;
      pts = [[x, y]]; px = x; py = y; cmd = 'L';
    } else if(cmd === 'L'){
      const x = +tok[i++], y = +tok[i++];
      if(!isFinite(x) || !isFinite(y)) break;
      pts.push([x, y]); px = x; py = y;
    } else if(cmd === 'A'){
      const rxArg = +tok[i++], ryArg = +tok[i++], rot = +tok[i++], large = +tok[i++], sweep = +tok[i++];
      const ex = +tok[i++], ey = +tok[i++];
      if(!isFinite(ex) || !isFinite(ey)) break;
      const phi = (rot || 0) * Math.PI / 180, cp = Math.cos(phi), sp = Math.sin(phi);
      const dx2 = (px - ex) / 2, dy2 = (py - ey) / 2;
      const x1p = cp * dx2 + sp * dy2, y1p = -sp * dx2 + cp * dy2;
      let rx = Math.abs(rxArg), ry = Math.abs(ryArg);
      if(rx < 1e-6 || ry < 1e-6){ pts.push([ex, ey]); px = ex; py = ey; continue; }
      const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
      if(lam > 1){ const sc = Math.sqrt(lam); rx *= sc; ry *= sc; }
      const num = Math.max(0, rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p);
      const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
      const coef = den > 1e-12 ? (large === sweep ? -1 : 1) * Math.sqrt(num / den) : 0;
      const cxp = coef * (rx * y1p / ry), cyp = coef * (-ry * x1p / rx);
      const cx = cp * cxp - sp * cyp + (px + ex) / 2;
      const cy = sp * cxp + cp * cyp + (py + ey) / 2;
      const ax = (x1p - cxp) / rx, ay = (y1p - cyp) / ry;
      const bx = (-x1p - cxp) / rx, by = (-y1p - cyp) / ry;
      const t1 = vecAngle(1, 0, ax, ay);
      let dt = vecAngle(ax, ay, bx, by);
      if(!sweep && dt > 0) dt -= 2 * Math.PI;
      else if(sweep && dt < 0) dt += 2 * Math.PI;
      if(!large && Math.abs(dt) > Math.PI) dt += dt > 0 ? -2 * Math.PI : 2 * Math.PI;
      else if(large && Math.abs(dt) < Math.PI) dt += dt > 0 ? 2 * Math.PI : -2 * Math.PI;
      const steps = Math.max(2, Math.ceil(Math.abs(dt) / (Math.PI / 24)));
      for(let s = 1; s <= steps; s++){
        const th = t1 + dt * s / steps;
        pts.push([cx + cp * rx * Math.cos(th) - sp * ry * Math.sin(th),
                  cy + sp * rx * Math.cos(th) + cp * ry * Math.sin(th)]);
      }
      px = ex; py = ey;
    } else if(cmd === 'Z'){
      flush(); cmd = '';
    } else break;
  }
  flush();
  return contours;
}
// 闭合轮廓沿外法线等距外扩 dist mm（miter 交点，尖角限幅避免飞线）
function offsetContourOutward(pts, dist){
  const n = pts.length;
  if(n < 3 || !(dist > 0)) return pts;
  let area = 0;
  for(let i = 0; i < n; i++){ const a = pts[i], b = pts[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; }
  const side = area > 0 ? 1 : -1;   // SVG y 向下：面积为正即顺时针，外法线取右法线
  const offs = [];
  for(let i = 0; i < n; i++){
    const a = pts[i], b = pts[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    const ux = side * dy / L * dist, uy = side * -dx / L * dist;
    offs.push([[a[0] + ux, a[1] + uy], [b[0] + ux, b[1] + uy]]);
  }
  const out = [], lim = dist * 2.5;
  for(let i = 0; i < n; i++){
    const prev = offs[(i - 1 + n) % n], cur = offs[i];
    const p1 = prev[0], p2 = prev[1], p3 = cur[0], p4 = cur[1];
    const d1x = p2[0] - p1[0], d1y = p2[1] - p1[1];
    const d2x = p4[0] - p3[0], d2y = p4[1] - p3[1];
    const den = d1x * d2y - d1y * d2x;
    let q;
    if(Math.abs(den) < 1e-9) q = cur[0];
    else {
      const t = ((p3[0] - p1[0]) * d2y - (p3[1] - p1[1]) * d2x) / den;
      q = [p1[0] + d1x * t, p1[1] + d1y * t];
      if(Math.hypot(q[0] - cur[0][0], q[1] - cur[0][1]) > lim) q = cur[0];
    }
    out.push(q);
  }
  return out;
}
// 出血轮廓与 2D / 印刷 PDF 的 bleedSvg 完全同源：取印刷面（排除粘口 HK）路径按
// 2*bl 圆角粗描边的「带外缘」并矢量化为闭合轮廓。粗描边会自然填平宽度 < 2*bl 的
// 锁扣窄缝与小台阶，避免等距外扩在窄缝内自交、穿插产生尖刺与交叉。
// 刀版 PDF / DXF 共用并缓存； marched squares + RDP 简化，精度约 0.25mm。
function bleedOutlineContours(m, bl){
  if(!(bl > 0) || !m) return [];
  const faces = m._bleedFaces || m.faces;
  if(!Array.isArray(faces) || !faces.length) return [];
  if(m._bleedOutlineFor === faces && m._bleedOutlineBl === bl) return m._bleedOutline || [];
  const hasGlue = faces.some(f => f.name === 'HK');
  const dPrint = faces.filter(f => !hasGlue || f.name !== 'HK')
    .map(f => bleedToPath(f.dlist, f.x, f.y)).join(' ');
  const out = [];
  if(dPrint){
    const bb = m.bbox || { x0: 0, y0: 0, w: 100, h: 100 };
    const S = 4, pad = 8;                    // 0.25mm/px，四周留白 8mm
    const W = Math.ceil((bb.w + pad * 2) * S), H = Math.ceil((bb.h + pad * 2) * S);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.translate((pad - bb.x0) * S, (pad - bb.y0) * S);
    ctx.scale(S, S);
    const p2d = new Path2D(dPrint);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * bl;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.stroke(p2d);
    const data = ctx.getImageData(0, 0, W, H).data;
    const gw = W + 2, gh = H + 2, g = new Uint8Array(gw * gh);
    for(let y = 0; y < H; y++){
      const row = (y + 1) * gw;
      for(let x = 0; x < W; x++) g[row + x + 1] = data[(y * W + x) * 4 + 3] > 127 ? 1 : 0;
    }
    // marching squares：等值 0.5 的线段
    const MS = {
      1:[['L','T']], 2:[['T','R']], 3:[['L','R']], 4:[['R','B']], 5:[['L','T'],['R','B']],
      6:[['T','B']], 7:[['L','B']], 8:[['B','L']], 9:[['T','B']], 10:[['T','R'],['B','L']],
      11:[['R','B']], 12:[['R','L']], 13:[['T','R']], 14:[['L','T']]
    };
    const edgePt = (s, x, y, a, b, c, d) => {
      if(s === 'T') return [x + (0.5 - a) / (b - a), y];
      if(s === 'B') return [x + (0.5 - d) / (c - d), y + 1];
      if(s === 'L') return [x, y + (0.5 - a) / (d - a)];
      return [x + 1, y + (0.5 - b) / (c - b)];
    };
    const key = p => Math.round(p[0] * 1000) + ',' + Math.round(p[1] * 1000);
    const segs = [], by = new Map();
    for(let y = 0; y < H + 1; y++){
      const r0 = y * gw, r1 = (y + 1) * gw;
      for(let x = 0; x < W + 1; x++){
        const a = g[r0 + x], b = g[r0 + x + 1], c = g[r1 + x + 1], d = g[r1 + x];
        const idx = a + b * 2 + c * 4 + d * 8;
        const cases = MS[idx];
        if(!cases) continue;
        for(const [s1, s2] of cases){
          const i = segs.length;
          segs.push([edgePt(s1, x, y, a, b, c, d), edgePt(s2, x, y, a, b, c, d)]);
          for(const p of segs[i]){
            const k = key(p);
            if(!by.has(k)) by.set(k, []);
            by.get(k).push(i);
          }
        }
      }
    }
    const used = new Uint8Array(segs.length), rings = [];
    for(let i0 = 0; i0 < segs.length; i0++){
      if(used[i0]) continue;
      used[i0] = 1;
      let cur = segs[i0][1];
      const ring = [segs[i0][0], cur];
      for(let guard = 0; guard < segs.length + 2; guard++){
        if(key(cur) === key(ring[0])){ ring.pop(); break; }
        const cand = (by.get(key(cur)) || []).find(j => !used[j]);
        if(cand === undefined) break;
        used[cand] = 1;
        const s = segs[cand];
        cur = key(s[0]) === key(cur) ? s[1] : s[0];
        ring.push(cur);
      }
      if(ring.length > 6) rings.push(ring);
    }
    if(rings.length){
      const areaOf = p => {
        let a = 0;
        for(let i = 0; i < p.length; i++){
          const q = p[(i + 1) % p.length];
          a += p[i][0] * q[1] - q[0] * p[i][1];
        }
        return Math.abs(a);
      };
      let main = rings[0];
      for(const r of rings) if(areaOf(r) > areaOf(main)) main = r;
      // 转回毫米坐标
      const mm = main.map(p => [(p[0] - 1) / S - pad + bb.x0, (p[1] - 1) / S - pad + bb.y0]);
      // RDP 简化：从距起点最远处切开成开环，双侧递归
      const distSeg = (p, a, b) => {
        const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
        return L > 1e-9 ? Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / L : Math.hypot(p[0] - a[0], p[1] - a[1]);
      };
      const rdp = (pts, eps) => {
        if(pts.length <= 2) return pts;
        let far = 0, fd = -1;
        for(let i = 1; i < pts.length - 1; i++){
          const d = distSeg(pts[i], pts[0], pts[pts.length - 1]);
          if(d > fd){ fd = d; far = i; }
        }
        if(fd <= eps) return [pts[0], pts[pts.length - 1]];
        const l = rdp(pts.slice(0, far + 1), eps), r = rdp(pts.slice(far), eps);
        return l.slice(0, -1).concat(r);
      };
      let cut = 0, cd = -1;
      for(let i = 1; i < mm.length; i++){
        const d = Math.hypot(mm[i][0] - mm[0][0], mm[i][1] - mm[0][1]);
        if(d > cd){ cd = d; cut = i; }
      }
      const loop = mm.slice(cut).concat(mm.slice(0, cut + 1));
      const simp = rdp(loop, 0.18);
      if(simp.length > 3){ simp.pop(); out.push(simp); }
    }
  }
  m._bleedOutlineFor = faces; m._bleedOutlineBl = bl; m._bleedOutline = out;
  return out;
}
// 兼容诊断入口：返回合并后的外轮廓（即出血轮廓）
function mergedOuterRings(m){ return bleedOutlineContours(m, app.bleed || 3); }

// 某面是否有实际设计内容（用于判定「仅外侧」还是「内外侧」模板）
function printSideHasDesign(side, paper){
  const a = curArt(), map = a[side] || {}, floats = (a.floats || {})[side] || [];
  const sf = (app.surfaces || {})[side];
  if(sf && sf.mode && sf.mode !== 'none') return true;
  if(floats.length) return true;
  for(const pid of Object.keys(map)){
    const d = map[pid];
    if(!d) continue;
    if(d.src || d.dataSrc) return true;
    if(d.color && (!paper || d.color !== paper.fill)) return true;
  }
  return false;
}
function printSideProcs(side, m){
  const floats = (curArt().floats || {})[side] || [];
  const out = [];
  for(const f of floats){
    if(!Array.isArray(f.processes) || !f.processes.length) continue;
    const p = m.byId[f.basePid];
    if(!p) continue;
    const g = decoGeom(p, f);
    for(const proc of f.processes){
      if(!proc || !PROC_DEFS[proc.type]) continue;
      out.push({ d: f, proc, geom: g, name: procDisplayName(proc), w: g.dw, h: g.dh });
    }
  }
  return out;
}
// 盒子工坊标识：橙色圆角方块 + 白色立方体图标（对应 .logo svg 的 24×24 路径）
function refBrandOps(lx, ly, ls, f3){
  const r = ls * 0.25, k = 0.5523;
  let ops = refRgb([0.831, 0.471, 0.196]) + ' rg\n';
  ops += f3(lx + r) + ' ' + f3(ly) + ' m '
       + f3(lx + ls - r) + ' ' + f3(ly) + ' l '
       + f3(lx + ls - r + k * r) + ' ' + f3(ly) + ' ' + f3(lx + ls) + ' ' + f3(ly + r - k * r) + ' ' + f3(lx + ls) + ' ' + f3(ly + r) + ' c '
       + f3(lx + ls) + ' ' + f3(ly + ls - r) + ' l '
       + f3(lx + ls) + ' ' + f3(ly + ls - r + k * r) + ' ' + f3(lx + ls - r + k * r) + ' ' + f3(ly + ls) + ' ' + f3(lx + ls - r) + ' ' + f3(ly + ls) + ' c '
       + f3(lx + r) + ' ' + f3(ly + ls) + ' l '
       + f3(lx + r - k * r) + ' ' + f3(ly + ls) + ' ' + f3(lx) + ' ' + f3(ly + ls - r + k * r) + ' ' + f3(lx) + ' ' + f3(ly + ls - r) + ' c '
       + f3(lx) + ' ' + f3(ly + r) + ' l '
       + f3(lx) + ' ' + f3(ly + r - k * r) + ' ' + f3(lx + r - k * r) + ' ' + f3(ly) + ' ' + f3(lx + r) + ' ' + f3(ly) + ' c h f\n';
  const P = (x, y) => [f3(lx + (x / 24) * ls), f3(ly + ls - (y / 24) * ls)];
  const M = (x, y) => P(x, y).join(' ') + ' m', L = (x, y) => P(x, y).join(' ') + ' l';
  ops += '1 1 1 RG\n' + ((1.8 / 24) * ls).toFixed(2) + ' w\n1 J 1 j\n';
  ops += M(12, 2.5) + ' ' + L(21, 7) + ' ' + L(21, 17) + ' ' + L(12, 21.5) + ' ' + L(3, 17) + ' ' + L(3, 7) + ' h S\n';
  ops += M(3, 7) + ' ' + L(12, 11.5) + ' ' + L(21, 7) + ' S\n';
  ops += M(12, 11.5) + ' ' + L(12, 21.5) + ' S\n';
  return ops;
}
// 顶部信息栏：对齐参考版式（左侧堆叠品牌 + 两栏尺寸/材质/线色，内嵌阿里妈妈方圆体，精确字距）
// 沿用尺寸编辑弹窗的内/外/制造尺寸口径；mmY 为距页面顶部的毫米数
function refHeaderOps(M, def, v, paper, bb, bl, side, X, Y, f3, F){
  let ops = '';
  const txt = (mmX, mmY, size, str, rgb, center, bold) =>
    ops += pdfRichTextOps(X(mmX), Y(mmY) - size * 0.22, size, str, rgb || PRINT_REF.ink, !!center, !!bold, F);
  const doc = window.__BXH_DATA__ && window.__BXH_DATA__.design || {};
  const basis = (M.model && M.model._v2sizeBasis) || null;
  const cur = curMat();
  const il = basis && isFinite(+basis.inless) ? +basis.inless
    : (cur && isFinite(+cur.inless) ? +cur.inless : (+v.t || 0) / 2);
  const ol = basis && isFinite(+basis.outless) ? +basis.outless
    : (cur && isFinite(+cur.outless) ? +cur.outless : (+v.t || 0) / 2);
  const dimLine = delta => {
    const a = ['L', 'W', 'H'].map(k => {
      const n = +v[k]; return isFinite(n) ? +Math.abs(n + delta).toFixed(2) : '0';
    });
    return a[0] + '(L)X' + a[1] + '(W)X' + a[2] + '(H) mm';
  };
  // 顶部细分隔线
  ops += '0.78 0.82 0.86 RG\n' + (0.35 * PDF_K).toFixed(2) + ' w\n'
     + f3(X(10)) + ' ' + f3(Y(1.8)) + ' m ' + f3(X(M.W - 10)) + ' ' + f3(Y(1.8)) + ' l S\n';
  // 盒子工坊品牌：橙色圆角方块 + 白色立方体水平居中于粗体「盒子工坊」上方
  ops += refBrandOps(X(21.3), Y(27), 18 * PDF_K, f3);
  txt(12, 36.5, 26, '盒子工坊', [0.09, 0.10, 0.12], false, true);
  const swatch = (mmX, mmY, rgb) => {
    ops += refRgb(rgb) + ' RG\n' + (1.2 * PDF_K).toFixed(2) + ' w\n'
       + f3(X(mmX)) + ' ' + f3(Y(mmY)) + ' m ' + f3(X(mmX + 9)) + ' ' + f3(Y(mmY)) + ' l S\n';
  };
  // 左栏：尺寸 / 材质 / 厚度（空隙再缩小一半）
  const colA = 56, valA = 110;
  const rowsA = [
    ['内尺寸(Inside dimensions)', dimLine(-2 * il)],
    ['外尺寸(Outside dimension)', dimLine(2 * ol)],
    ['制造尺寸(Manufacture dimensions)', dimLine(0)],
    ['材质(Material)', paper.name + '(' + (+v.t).toFixed(1) + 'mm)'],
    ['厚度(Thickness)', (+v.t).toFixed(1) + 'mm']
  ];
  rowsA.forEach((r, i) => {
    const yy = 11 + i * 7.4;
    txt(colA, yy, 7.6, r[0], PRINT_REF.gray, false, false);
    txt(valA, yy, 8.2, r[1], PRINT_REF.ink, false, true);
  });
  // 右栏：备注 / 盒形代码 / 展开面积（空隙同样再缩小一半）
  const colB = 171, valB = 215;
  const boxNo = def.code || (doc.meta && doc.meta.box_code) || def.id || '';
  const rowsB = [
    ['备注(Remark)', ''],
    ['盒形代码(Box No.)', String(boxNo)],
    ['展开面积(Design Area)', Math.round(bb.w) + 'mm X ' + Math.round(bb.h) + 'mm']
  ];
  rowsB.forEach((r, i) => {
    const yy = 11 + i * 7.4;
    txt(colB, yy, 7.6, r[0], PRINT_REF.gray, false, false);
    if(r[1]) txt(valB, yy, 8.2, r[1], PRINT_REF.ink, false, true);
  });
  // 三种参考线色标统一放在同一行、紧挨在一起
  const legend = [
    ['出血线', PRINT_REF.bleed],
    ['切割线', PRINT_REF.cut],
    ['折叠线', PRINT_REF.crease]
  ];
  legend.forEach((it, i) => {
    const lx = colA + i * 26, size = 7.6;
    txt(lx, 48.2, size, it[0], PRINT_REF.gray, false, false);
    // 线与「出血线/切割线/折叠线」间隔 1 个字宽（3 字 + 1 字间距），并相对字高垂直居中
    swatch(lx + 4.2 * size / PDF_K, 48.2 - (0.45 - 0.22) * size / PDF_K, it[1]);
  });
  ops += '0.78 0.82 0.86 RG\n' + (0.35 * PDF_K).toFixed(2) + ' w\n';
  ops += f3(X(colA)) + ' ' + f3(Y(52.5)) + ' m ' + f3(X(M.W - 12)) + ' ' + f3(Y(52.5)) + ' l S\n';
  return ops;
}
function refCornerOps(W, H, X, Y, f3){
  const x0 = 16, x1 = W - 16, y0 = 66, y1 = H - 25, len = 5.5;
  let ops = refRgb(PRINT_REF.rule) + ' RG\n' + (0.45 * PDF_K).toFixed(2) + ' w\n';
  const Ls = [
    [x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]
  ];
  for(const [x, y, dx, dy] of Ls){
    ops += f3(X(x + dx * len)) + ' ' + f3(Y(y)) + ' m ' + f3(X(x)) + ' ' + f3(Y(y)) + ' l '
         + f3(X(x)) + ' ' + f3(Y(y + dy * len)) + ' l S\n';
  }
  return ops;
}
function refTitleOps(W, H, title, X, Y, sizePt, F){
  return pdfRichTextOps(X(W / 2), Y(H - 13) - sizePt * 0.22, sizePt, title, PRINT_REF.ink, true, true, F);
}
// 主面 / 工艺面共用的页面定位与刀版层；mirror=true 时整张刀版左右镜像（与工作台「内侧」视角一致）
function refPageFrame(M, bl, wantPaper, mirror){
  const bb = M.bbox;
  const cw = bb.w + bl * 2, ch = bb.h + bl * 2;
  const W = Math.max(400, Math.ceil(cw + 48));
  const topBand = 72;   // 信息栏底部分隔线在 52.5mm，留出近两行字高的空白再放刀版
  const H = Math.max(318, Math.ceil(ch + topBand + 26));
  const ox = (W - cw) / 2 - (bb.x0 - bl);
  const oy = topBand + ((H - 26 - topBand) - ch) / 2 - (bb.y0 - bl);
  const K = PDF_K, f3 = n => (+n).toFixed(3);
  const mx = mirror ? x => (bb.x0 + bb.x1 - x) : x => x;
  const X0 = x => (x + ox) * K;      // 原始模型坐标 → PDF
  const X = x => X0(mx(x));          // 视图坐标（内侧镜像）→ PDF
  const Y = y => (H - (y + oy)) * K;
  const PX = mm => mm * K;            // 页面绝对 mm 坐标（信息栏 / 角标 / 表格 / 标题）
  const PY = mm => (H - mm) * K;
  const pathPts = pts => {
    let s = f3(X(pts[0][0])) + ' ' + f3(Y(pts[0][1])) + ' m';
    for(let i = 1; i < pts.length; i++) s += ' ' + f3(X(pts[i][0])) + ' ' + f3(Y(pts[i][1])) + ' l';
    return s;
  };
  const segLine = e => f3(X(e[0])) + ' ' + f3(Y(e[1])) + ' m ' + f3(X(e[2])) + ' ' + f3(Y(e[3])) + ' l S';
  const lw = (0.30 * K).toFixed(2);
  const faces = M._bleedFaces || M.faces;
  const hasGlue = Array.isArray(faces) && faces.some(f => f.name === 'HK');
  const bleedD = Array.isArray(faces)
    ? faces.filter(f => !hasGlue || f.name !== 'HK').map(f => bleedToPath(f.dlist, f.x, f.y)).join(' ')
    : '';
  let bleedOps = '';
  if(bl > 0 && bleedD){
    const path = pdfBleedPath(bleedD, X, Y, f3);
    const paperRgb = refRgb(wantPaper ? (hexToRgb01(wantPaper.fill) || [1, 1, 1]) : [1, 1, 1]);
    bleedOps = refRgb(PRINT_REF.bleed) + ' RG\n' + (2 * bl * K).toFixed(2) + ' w\n1 J 1 j\n' + path + ' S\n';
    bleedOps += paperRgb + ' RG\n' + Math.max(0.1, (2 * bl - 0.30) * K).toFixed(2) + ' w\n' + path + ' S\n';
  }
  let cutOps = refRgb(PRINT_REF.cut) + ' RG\n' + lw + ' w\n1 J 1 j\n[] 0 d\n';
  for(const e of M.cutSegs) cutOps += segLine(e) + '\n';
  for(const h of M.holes) cutOps += pathPts(h.pts) + ' h S\n';
  let creaseOps = refRgb(PRINT_REF.crease) + ' RG\n' + lw + ' w\n1 J 1 j\n[' + (2.6 * K).toFixed(2) + ' ' + (1.8 * K).toFixed(2) + '] 0 d\n';
  for(const e of M.creaseSegs) creaseOps += segLine(e) + '\n';
  creaseOps += '[] 0 d\n';
  return { W, H, X, X0, Y, PX, PY, f3, K, mx, mirror: !!mirror, pathPts, segLine, bleedOps, cutOps, creaseOps };
}
// 纸面纹理平铺（与 2D #bxhSurfacePattern / 3D 贴图同源）：内置纹理按 texture id 取 __TEXDATA 缓存或 BoxSurfaces.textureUri，
// 自定义图片纹理取 dataSrc；按 150mm 一格铺满刀版，内侧镜像视图同步对齐
async function refSurfaceTileOps(M, side, F, imgList, baseHex, cmyk, onlyPanel, sfOverride){
  const sf = sfOverride || curSurface(side) || {};
  let tileSrc = '';
  if(sf.mode === 'image' || sf.mode === 'texture'){
    tileSrc = (SURF && SURF.surfaceTileSrc) ? SURF.surfaceTileSrc(sf)
      : (sf.dataSrc || (sf.texture && window.__TEXDATA ? window.__TEXDATA['surface_' + sf.texture] : null));
  } else if(!sfOverride){
    // 纸张本色：结构材质自带纹理（瓦楞 / 牛皮）时，PDF 与 2D / 3D 同步铺纸纹
    const pk = curPaper(side).texKey;
    tileSrc = pk && window.__TEXDATA ? window.__TEXDATA[pk] : null;
  }
  if(!tileSrc) return '';
  try {
    const cache = imgList._tileCache || (imgList._tileCache = Object.create(null));
    const st = String(tileSrc);
    const ckey = st.length + ':' + st.slice(0, 128) + ':' + st.slice(-64) + '|' + (baseHex || '');
    let sidx = cache[ckey];
    if(sidx == null){
      const jpg = cmyk ? await decoToCmykImage({ src: tileSrc }, baseHex || '#ffffff')
        : await decoToJpeg({ src: tileSrc }, baseHex || '#ffffff');
      if(!jpg) return '';
      sidx = imgList.length; imgList.push(jpg); cache[ckey] = sidx;
    }
    const tile = 150;
    const bb = onlyPanel ? panelBBox(onlyPanel.pts) : M.bbox;
    const clip = onlyPanel ? (F.pathPts(onlyPanel.pts) + ' h') : M.panels.map(p => F.pathPts(p.pts) + ' h').join(' ');
    let ops = 'q\n' + clip + ' W n\n';
    for(let tx = Math.floor((bb.x0 - 10) / tile) * tile; tx < bb.x1 + tile; tx += tile){
      for(let ty = Math.floor((bb.y0 - 10) / tile) * tile; ty < bb.y1 + tile; ty += tile){
        const ex = F.mirror ? F.X(tx + tile) : F.X(tx);
        ops += 'q\n' + [tile * F.K, 0, 0, tile * F.K, ex, F.Y(ty + tile)].map(F.f3).join(' ') + ' cm\n/Im' + sidx + ' Do\nQ\n';
      }
    }
    return ops + 'Q\n';
  } catch(_){ return ''; }
}
// 把一侧的纸面 + 底色 + 图片 + 挖空写成 PDF 操作；图片坐标与画布 floatLayersOf 完全一致（绝对坐标、不裁单面、支持翻转与透明度）
async function refPaperOps(M, side, F, imgList, gsList, cmyk){
  const paper = curPaper(side);
  const artMap = (curArt()[side] || {});
  const sf = curSurface(side);
  const baseFill = (sf.mode === 'color' && sf.color) ? hexToRgb01(sf.color) : (hexToRgb01(paper.fill) || [1, 1, 1]);
  const baseHex = rgbToHex(baseFill);
  let ops = refRgb(baseFill) + ' rg\n';
  for(const p of M.panels) ops += F.pathPts(p.pts) + ' h f\n';
  for(const p of M.panels){
    const d = artMap[p.id];
    const rgb = (d && d.color && !d.floatId) ? hexToRgb01(d.color) : null;
    if(rgb) ops += refRgb(rgb) + ' rg\n' + F.pathPts(p.pts) + ' h f\n';
  }
  ops += await refSurfaceTileOps(M, side, F, imgList, baseHex, cmyk);
  // 单面独立纹理：按面裁切后 150mm 平铺，与 2D 面 pattern / 3D 贴图同源
  for(const p of M.panels){
    const d = artMap[p.id], fs = faceSurfaceOf(d);
    if(fs.mode === 'texture' || fs.mode === 'image'){
      ops += await refSurfaceTileOps(M, side, F, imgList, (d && d.color && !d.floatId) ? d.color : baseHex, cmyk, p, fs);
    }
  }
  // PDF 图像空间：单位方形 (0,0)~(1,1)，首行像素在 y=1；q=1-t 映射后 ey 为图像底边在 PDF 中的位置
  // 内侧视图与画布一致：中心 X 镜像、旋转取反、水平缩放取反
  const placeImage = async (src, g, op, sx, sy, clipPts, isText) => {
    if(!src) return;
    let idx;
    try {
      const jpg = cmyk ? await decoToCmykPdfImage({ src }) : await decoToPdfImage({ src });
      if(!jpg) return;
      idx = imgList.length; imgList.push(jpg);
    } catch(_){ return; }
    // 与工作台「内侧」一致：刀版镜像，但文字保持正向可读
    const mirror = side === 'back' && !isText;
    const cx = F.mx(g.cx);
    const rot = mirror ? -(g.rot || 0) : (g.rot || 0);
    const sx2 = mirror ? -sx : sx;
    const rad = rot * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad);
    const A = sx2 * g.dw * cs * F.K, B = -sx2 * g.dw * sn * F.K;
    const C = sy * g.dh * sn * F.K, D = sy * g.dh * cs * F.K;
    const ex = F.X0(cx - (sx2 * g.dw / 2) * cs - (sy * g.dh / 2) * sn);
    const ey = F.Y(g.cy - (sx2 * g.dw / 2) * sn + (sy * g.dh / 2) * cs);
    let gsCmd = '';
    if(op < 0.999 && gsList){ const gi = gsList.length; gsList.push(Math.max(0, Math.min(1, op))); gsCmd = '/GS' + gi + ' gs\n'; }
    ops += 'q\n' + (clipPts ? clipPts + ' W n\n' : '') + gsCmd
         + [A, B, C, D, ex, ey].map(F.f3).join(' ') + ' cm\n/Im' + idx + ' Do\nQ\n';
  };
  const floats = typeof floatLayersOf === 'function' ? floatLayersOf(side) : [];
  for(const it of floats){
    await placeImage(it.src || it.dataSrc, it, it.opacity != null ? +it.opacity : 1, it.flipH ? -1 : 1, it.flipV ? -1 : 1, null, !!it.isText);
  }
  // 旧单槽 deco 兼容（无浮层时）
  if(!floats.length){
    for(const p of M.panels){
      const d = artMap[p.id];
      if(d && (d.src || d.dataSrc)) await placeImage(d.src || d.dataSrc, decoGeom(p, d), 1, 1, 1, F.pathPts(p.pts) + ' h', !!(d.text || d.isText));
    }
  }
  ops += '1 1 1 rg\n';
  for(const h of M.holes) ops += F.pathPts(h.pts) + ' h f\n';
  return ops;
}
function rgbToHex(c){
  return '#' + c.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');
}
// 工艺面：顶部「内容/图片 · 工艺 · 面积/尺寸(mm)」转置表 + 带工艺元素位置示意
async function refProcessPage(M, side, F, imgList, title, fonts, cmyk){
  const procs = printSideProcs(side, M);
  if(!procs.length) return null;   // 无工艺（含文字工艺）则整个工艺面都不生成
  const paper = curPaper(side);
  const colW = 38, labelW = 38, y0 = 24, rowH = 9;
  const cols = Math.max(1, Math.min(8, procs.length));
  const tableW = labelW + cols * colW;
  const x0 = 40;   // 工艺表靠左对齐（左上角标内侧）
  let tableOps = '1 1 1 rg\n' + F.f3(F.PX(x0)) + ' ' + F.f3(F.PY(y0 + rowH * 3))
    + ' ' + F.f3(tableW * F.K) + ' ' + F.f3(rowH * 3 * F.K) + ' re f\n';
  tableOps += '0 0 0 RG\n' + (0.35 * F.K).toFixed(2) + ' w\n';
  for(let c = 0; c <= cols + 1; c++){
    const xx = x0 + (c === 0 ? 0 : labelW + (c - 1) * colW);
    tableOps += F.f3(F.PX(xx)) + ' ' + F.f3(F.PY(y0)) + ' m ' + F.f3(F.PX(xx)) + ' ' + F.f3(F.PY(y0 + rowH * 3)) + ' l S\n';
  }
  for(let r = 0; r <= 3; r++){
    const yy = y0 + r * rowH;
    tableOps += F.f3(F.PX(x0)) + ' ' + F.f3(F.PY(yy)) + ' m ' + F.f3(F.PX(x0 + tableW)) + ' ' + F.f3(F.PY(yy)) + ' l S\n';
  }
  // 参考版式：文字左对齐、行内垂直居中；仅「内容/图片」一行的元素图居中
  const tTxt = (mmX, mmY, size, str, center, bold) =>
    tableOps += pdfRichTextOps(F.PX(mmX), F.PY(mmY) - size * 0.22, size, str, PRINT_REF.ink, !!center, !!bold, fonts);
  const pad = 1.4, fs = 11.2, top = (rowH - fs * 0.3528) / 2;
  tTxt(x0 + pad, y0 + top, fs, '内容/图片', false);
  tTxt(x0 + pad, y0 + rowH + top, fs, '工艺', false);
  tTxt(x0 + pad, y0 + rowH * 2 + top, fs, '面积/尺寸(mm)', false);
  const artImgIdx = [];
  for(let c = 0; c < cols; c++){
    const pr = procs[c], colX = x0 + labelW + c * colW, cx = colX + colW / 2;
    if(pr){
      const src = pr.d.src || pr.d.dataSrc;
      let idx = null;
      if(src){
        try {
          const jpg = await decoToBlackPdfImage({ src }, cmyk);   // 表格中只用黑色剪影
          if(jpg){ idx = imgList.length; imgList.push(jpg); }
        } catch(_){}
        try {
          const color = cmyk ? await decoToCmykPdfImage({ src }) : await decoToPdfImage({ src });  // 示意区保留原色
          if(color){ artImgIdx[c] = imgList.length; imgList.push(color); }
        } catch(_){}
      }
      if(idx == null){
        tTxt(cx, y0 + top, fs, '—', true);
      } else {
        const mw = 28 * F.K, mh = 6.6 * F.K;
        const img = imgList[idx];
        const scale = Math.min(mw / img.w, mh / img.h);
        const dw = img.w * scale, dh = img.h * scale;
        tableOps += 'q\n' + [dw, 0, 0, dh, F.PX(cx) - dw / 2, F.PY(y0 + rowH / 2) - dh / 2].map(F.f3).join(' ') + ' cm\n/Im' + idx + ' Do\nQ\n';
      }
      tTxt(colX + pad, y0 + rowH + top, fs, pr.name, false);
      tTxt(colX + pad, y0 + rowH * 2 + top, fs, pr.w.toFixed(1) + '*' + pr.h.toFixed(1), false);
    } else {
      tTxt(colX + pad, y0 + rowH + top, fs, '无', false);
    }
  }
  // 示意区域：纸色 + 刀版线 + 工艺元素按实际位置摆放
  let artOps = refRgb(hexToRgb01(paper.fill) || [1, 1, 1]) + ' rg\n';
  for(const p of M.panels) artOps += F.pathPts(p.pts) + ' h f\n';
  artOps += await refSurfaceTileOps(M, side, F, imgList, paper.fill, cmyk);
  for(let c = 0; c < Math.min(cols, procs.length); c++){
    const idx = artImgIdx[c];
    if(idx == null) continue;
    const pr = procs[c], g = pr.geom, mirror = side === 'back' && !(pr.d.text || pr.d.isText);
    const cx = F.mx(g.cx), rot = mirror ? -(g.rot || 0) : (g.rot || 0);
    const rad = rot * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad);
    const A = cs * g.dw * F.K, B = -sn * g.dw * F.K, C = sn * g.dh * F.K, D = cs * g.dh * F.K;
    // 与纸面浮层一致，不按单个面板裁切，避免跨面文字被截断
    const ex = F.X0(cx - (g.dw / 2) * cs - (g.dh / 2) * sn);
    const ey = F.Y(g.cy - (g.dw / 2) * sn + (g.dh / 2) * cs);
    artOps += 'q\n' + [A, B, C, D, ex, ey].map(F.f3).join(' ') + ' cm\n/Im' + idx + ' Do\nQ\n';
  }
  artOps += '1 1 1 rg\n';
  for(const h of M.holes) artOps += F.pathPts(h.pts) + ' h f\n';
  return [
    { name: '工艺清单', ops: tableOps },
    { name: '出血线 BLEED', ops: F.bleedOps },
    { name: '工艺示意', ops: artOps },
    { name: '切割线 CUT', ops: F.cutOps },
    { name: '压痕线 CREASE', ops: F.creaseOps },
    { name: '标注', ops: refCornerOps(F.W, F.H, F.PX, F.PY, F.f3) + refTitleOps(F.W, F.H, title, F.PX, F.PY, 12.5, fonts) }
  ];
}
// 印刷参考 PDF（RGB / CMYK 共用同一套版式与页序）：无报价/下单页；
// 外侧面 → 外侧面_工艺（有才出） → 内侧面 → 内侧面_工艺（有才出）；cmyk=true 时矢量色与图像均转 DeviceCMYK
async function buildPrintPdfRef(m, cmyk){
  const def = curDef(), base = basePaper(), v = curVals(), bb = m.bbox, bl = app.bleed || 0;
  const paperFront = curPaper('front'), paperBack = curPaper('back');
  const frontHas = printSideHasDesign('front', paperFront);
  const backHas = printSideHasDesign('back', paperBack);
  const both = backHas || !frontHas;   // 仅内侧、内外侧都有、或都为空时统一按「内外侧」模板（第 1 页外侧面留白）
  const F = refPageFrame(m, bl, paperFront, false);
  const Fm = refPageFrame(m, bl, paperBack, true);   // 内侧左右镜像，与工作台「内侧」视图完全一致
  const fonts = window.__BXH_PDF_FONTS__ || null;
  const imgList = [], gsList = []; pdfGlyphImgs = imgList;
  const pages = [];
  const addSide = async (side, title, blank) => {
    const P = side === 'back' ? Fm : F;
    const paper = side === 'back' ? paperBack : paperFront;
    const paperOps = blank ? (refRgb(hexToRgb01(paper.fill) || [1, 1, 1]) + ' rg\n'
      + m.panels.map(p => P.pathPts(p.pts) + ' h f\n').join('')
      + await refSurfaceTileOps(m, side, P, imgList, paper.fill, cmyk)
      + '1 1 1 rg\n'
      + m.holes.map(h => P.pathPts(h.pts) + ' h f\n').join(''))
      : await refPaperOps(m, side, P, imgList, gsList, cmyk);
    // 顶部信息栏只出现在第 1 页（外侧面），其它页面仅保留角标与页名
    const headerOps = pages.length === 0
      ? refHeaderOps(P, def, v, base, bb, bl, side, P.PX, P.PY, P.f3, fonts) : '';
    const infoOps = headerOps
      + refCornerOps(P.W, P.H, P.PX, P.PY, P.f3)
      + refTitleOps(P.W, P.H, title, P.PX, P.PY, 12.5, fonts);
    pages.push({ w: P.W * P.K, h: P.H * P.K, layers: [
      { name: '出血线 BLEED', ops: P.bleedOps },
      { name: '纸面 ART', ops: paperOps },
      { name: '切割线 CUT', ops: P.cutOps },
      { name: '压痕线 CREASE', ops: P.creaseOps },
      { name: '标注 INFO', ops: infoOps }
    ]});
    // 顺序：外侧面 → 外侧面_工艺（有才出） → 内侧面 → 内侧面_工艺（有才出）
    const procLayers = await refProcessPage(m, side, P, imgList, title + '_工艺', fonts, cmyk);
    if(procLayers) pages.push({ w: P.W * P.K, h: P.H * P.K, layers: procLayers });
  };
  if(!both){
    await addSide('front', '外侧面', false);
  } else {
    await addSide('front', '外侧面', !frontHas);
    await addSide('back', '内侧面', !backHas);
  }
  const pdf = assemblePdfPages(pages, true, imgList, !!cmyk, gsList, fonts);
  pdfGlyphImgs = null;
  return pdf;
}

// 预览 PNG：把当前展开画布（纸色 / 纹理 / 图片 / 浮层 / 切线压痕）导出为干净的 PNG，不含控制点与参考线
async function buildPreviewPng(m){
  const bb = m.bbox, pad = 16;
  const vx = bb.x0 - pad, vy = bb.y0 - pad, vw = bb.w + pad * 2, vh = bb.h + pad * 2;
  // 预览 PNG 不受单面聚焦的 10% 淡化影响
  const prevSel = app.art.sel;
  let clone;
  try{
    if(prevSel){ app.art.sel = null; render2D(); }
    clone = els.stage.cloneNode(true);
  } finally {
    if(prevSel){ app.art.sel = prevSel; render2D(); }
  }
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('viewBox', [vx, vy, vw, vh].map(n => n.toFixed(3)).join(' '));
  clone.removeAttribute('width'); clone.removeAttribute('height');
  clone.querySelectorAll('#floatSel,#artSel,#guideLayer').forEach(n => n.remove());
  const panelFill = paperPanelFill(curPaper(), curSurface());
  clone.querySelectorAll('polygon[data-pid]').forEach(n => { if(n.getAttribute('fill') === '#f6c39a') n.setAttribute('fill', panelFill); });
  for(const im of Array.from(clone.querySelectorAll('image'))){
    const href = im.getAttribute('href') || im.getAttribute('xlink:href') || '';
    if(href && !/^data:|^https?:/i.test(href)){
      const data = window.BoxWebImage && window.BoxWebImage.loadUrlData ? await window.BoxWebImage.loadUrlData(href.split('?')[0]) : '';
      if(data){ im.setAttribute('href', data); im.removeAttribute('xlink:href'); }
    }
  }
  const svg = new XMLSerializer().serializeToString(clone);
  const scale = Math.min(3, Math.max(1.5, 2400 / Math.max(vw, vh)));
  const pw = Math.min(4096, Math.round(vw * scale)), ph = Math.min(4096, Math.round(vh * scale));
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const im = await loadImgEl(url);
    const cv = document.createElement('canvas'); cv.width = pw; cv.height = ph;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, pw, ph);
    ctx.drawImage(im, 0, 0, pw, ph);
    const blob = await new Promise(res => cv.toBlob(res, 'image/png'));
    if(!blob) throw new Error('PNG 编码失败');
    return { name: fileBase() + '_预览.png', blob };
  } finally { URL.revokeObjectURL(url); }
}
function downloadBlob(name, blob){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 600);
  toast('已导出 ' + name);
}

// 统一出口：按类型生成导出文件
//   svg              纯结构（切线 + 压痕线 + 挖孔）
//   dxf              刀版 DXF（只外侧面：出血 / 切割 / 压痕 + 信息栏，AC1009/R12，单位 mm）
//   ai               纯结构 .ai（PDF 兼容，切线 / 压痕线分层，Illustrator 可直接打开继续设计）
//   pdf-struct       刀版 PDF（只外侧面：出血 / 切割 / 压痕 + 信息栏，无纸色与设计元素）
//   pdf-print-cmyk   印刷 PDF（CMYK 模式，DeviceCMYK 输出）
//   pdf-print-rgb    印刷 PDF（RGB 模式，保留原始 RGB 色彩）
//   png-preview      预览 PNG（当前展开设计图）
async function buildExportFor(kind){
  if(app.dxf){
    if(kind !== 'svg') return null;
    const bb = app.dxf.bbox;
    return { name: '包装设计刀版_' + Math.round(bb.w) + 'x' + Math.round(bb.h) + '_结构.svg', mime: 'image/svg+xml;charset=utf-8', content: buildStructDxfSvg() };
  }
  const m = app.model; if(!m) return null;
  const base = fileBase(), defName = curDef().name;
  if(kind === 'svg')        return { name: base + '_结构.svg', mime: 'image/svg+xml;charset=utf-8', content: buildStructSvg(m) };
  if(kind === 'dxf')        return { name: defName + '-刀版.dxf', mime: 'application/dxf', content: buildStructDxfR12(m) };
  if(kind === 'ai')         return { name: base + '_结构.ai', mime: 'application/illustrator', content: buildStructPdf(m) };
  if(kind === 'pdf-struct') return { name: defName + '-刀版.pdf', mime: 'application/pdf', content: buildStructPdf(m) };
  if(kind === 'pdf-print-rgb'){
    const pdf = await buildPrintPdfRef(m, false);
    return { name: curDef().name + '-RGB.pdf', mime: 'application/pdf', content: pdf };
  }
  if(kind === 'pdf-print-cmyk' || kind === 'pdf-print'){
    const pdf = await buildPrintPdfRef(m, true);
    return { name: curDef().name + '-CMYK.pdf', mime: 'application/pdf', content: pdf };
  }
  if(kind === 'png-preview') return await buildPreviewPng(m);
  return null;
}
// 导出前检测内嵌字体子集未覆盖的中文：这类字符会由 pdfFallbackGlyph 按可用字体
// 渲染为透明图像嵌入 PDF（保证不缺字，但不可作为文字选中/复制），这里主动告知
function pdfMissingChars(){
  const F = window.__BXH_PDF_FONTS__;
  if(!F || !F.regular || !F.regular.chars) return [];
  const have = F.regular.chars;
  const texts = [];
  const design = (window.__BXH_DATA__ && window.__BXH_DATA__.design) || {};
  Object.keys(design.copy || {}).forEach(k => texts.push(String(design.copy[k] == null ? '' : design.copy[k])));
  const art = app.art && app.art.byDef && app.art.byDef[app.defId];
  if(art && art.floats) for(const side of ['front', 'back'])
    (art.floats[side] || []).forEach(f => { if(f && f.text && f.text.content) texts.push(String(f.text.content)); });
  const missing = new Set();
  for(const ch of texts.join('')){
    if(ch.codePointAt(0) > 0x2e80 && !Object.prototype.hasOwnProperty.call(have, ch)) missing.add(ch);
  }
  return Array.from(missing);
}
async function exportKind(kind){
  if(app.dxf && kind !== 'svg' && kind !== 'png-preview'){ toast('导入的 DXF 刀版是固定图，仅支持导出 SVG 结构图与预览 PNG'); return; }
  if(!app.model){ toast('还没有生成刀版'); return; }
  if(kind === 'pdf-print-cmyk' || kind === 'pdf-print-rgb' || kind === 'pdf-print'){
    const missing = pdfMissingChars();
    if(missing.length) toast(missing.length + ' 个字符（' + missing.slice(0, 8).join('') + (missing.length > 8 ? '…' : '') + '）超出内嵌字库，已按图像补齐，不会缺字');
    toast('正在生成印刷 PDF…');
  }
  if(kind === 'png-preview') toast('正在生成预览 PNG…');
  try {
    const out = await buildExportFor(kind);
    if(!out){ toast('导出失败'); return; }
    if(out.blob) downloadBlob(out.name, out.blob);
    else download(out.name, out.content, out.mime);
  } catch(err){
    toast('导出失败：' + (err && err.message ? err.message : err));
  }
}
window.__BOX_EXPORT__ = { buildExportFor, exportKind, mergedOuterRings, bleedOutlineContours };

/* ------------------------------ 事件绑定与初始化 ------------------------------ */
function homeUrl(){
  return 'https://box.qianqianquege.com/';
}
function bindUI(){
  const homeLink = document.getElementById('brandHome');
  if(homeLink) homeLink.href = homeUrl();
  let drag = null, tf = null, gtf = null, blankPt = null, spaceDown = false, guideDrag = null, floatClick = null;
  let dragRaf = 0;
  const scheduleDragScene = () => { if(!dragRaf) dragRaf = requestAnimationFrame(() => { dragRaf = 0; updateDragScene(); }); };
  // 平移只改变 viewBox 与标尺，按帧合并高频 pointermove，避免重建整张 SVG / 重复解码纹理
  let viewRaf = 0;
  const flushView = () => { viewRaf = 0; syncViewTransform(); drawRulers(); };
  const scheduleView = () => { if(!viewRaf) viewRaf = requestAnimationFrame(flushView); };
  let sceneRaf = 0, sceneCb = null;
  const flushScene = () => { if(sceneRaf){ cancelAnimationFrame(sceneRaf); sceneRaf = 0; } if(sceneCb){ const f = sceneCb; sceneCb = null; f(); } };
  const scheduleScene = cb => { sceneCb = cb; if(!sceneRaf) sceneRaf = requestAnimationFrame(() => { sceneRaf = 0; const f = sceneCb; sceneCb = null; if(f) f(); }); };
  // 拖拽期间只更新被拖节点的几何属性，不重建数 MB 的整张 SVG（松手后再做一次全量重绘）
  const f3 = n => Number(n).toFixed(3);
  const updateDragScene = () => {
    const m = app.model; if(!m) return;
    if(app.marqueeRect){ paintMarqueeBox(); return; }
    const k = app.view.w / Math.max(50, app.Wpx);
    const mirror = app.art.side === 'back';
    const bb = m.bbox;
    const mx = x => mirror ? (bb.x0 + bb.x1 - x) : x;
    if(guideDrag){
      const gl = els.stage.querySelector('#guideLayer');
      if(gl){
        const ax = guideDrag.axis, key = ax + ':' + guideDrag.idx;
        const v = ax === 'h' ? app.guides.h[guideDrag.idx] : app.guides.v[guideDrag.idx];
        // 可见线与命中透明线必须同步跟随，否则拖拽时只能松手后才刷新
        gl.querySelectorAll('[data-guide="' + key + '"], [data-guide-vis="' + key + '"]').forEach(line => {
          if(ax === 'h'){ line.setAttribute('y1', f3(v)); line.setAttribute('y2', f3(v)); }
          else { line.setAttribute('x1', f3(v)); line.setAttribute('x2', f3(v)); }
        });
        let tip = gl.querySelector('.guide-tip');
        if(!tip){
          tip = document.createElementNS('http://www.w3.org/2000/svg', 'g');
          tip.setAttribute('class', 'guide-tip');
          tip.setAttribute('pointer-events', 'none');
          tip.innerHTML = '<rect rx="4" fill="#1c1c1c" opacity="0.92"/>'
            + '<text fill="#fff" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif"></text>';
          gl.appendChild(tip);
        }
        const g = viewGeom(), kk = Math.max(0.5, g.k);
        tip.setAttribute('transform', ax === 'h'
          ? 'translate(' + f3(g.vx + g.vw/2) + ' ' + f3(v) + ')'
          : 'translate(' + f3(v) + ' ' + f3(g.vy + g.vh/2) + ')');
        const rect = tip.querySelector('rect'), txt = tip.querySelector('text');
        if(rect){
          rect.setAttribute('x', f3(-24 * kk)); rect.setAttribute('y', f3(-9 * kk));
          rect.setAttribute('width', f3(48 * kk)); rect.setAttribute('height', f3(18 * kk));
        }
        if(txt){
          txt.setAttribute('y', f3(0.5 * kk)); txt.setAttribute('font-size', f3(10.5 * kk));
          txt.textContent = (ax === 'h' ? 'Y: ' : 'X: ') + v.toFixed(1);
        }
      }
      return;
    }
    if(gtf && app.art.selGroup){
      const artMap = curArt()[app.art.side];
      const g = nodeGeom(app.art.selGroup, m, artMap);
      if(!g) return;
      const mirror = app.art.side === 'back';
      const mx = x => mirror ? (bb.x0 + bb.x1 - x) : x;
      for(const it of gtf.snap){
        const node = els.stage.querySelector('[data-float="' + CSS.escape(it.id) + '"]');
        if(!node) continue;
        const lg = leafGeomOf(it.id, m, artMap);
        if(!lg) continue;
        const isTextFloat = !!(it.d.text || it.d.isText);
        const fmirror = mirror && !isTextFloat;
        const icx = mx(lg.cx), irot = fmirror ? -(lg.d.rot || 0) : (lg.d.rot || 0);
        const fx = (fmirror ? -1 : 1) * (it.d.flipH ? -1 : 1), fy = it.d.flipV ? -1 : 1;
        node.setAttribute('transform', 'translate(' + f3(icx) + ' ' + f3(lg.cy) + ') rotate(' + f3(irot) + ') scale(' + fx + ' ' + fy + ')');
        node.setAttribute('x', f3(-lg.dw / 2)); node.setAttribute('y', f3(-lg.dh / 2));
        node.setAttribute('width', f3(lg.dw)); node.setAttribute('height', f3(lg.dh));
      }
      const selG = els.stage.querySelector('#groupSel');
      if(selG){
        const X0 = Math.min(mx(g.x0), mx(g.x1)), X1 = Math.max(mx(g.x0), mx(g.x1));
        const cx = (X0 + X1) / 2, cy = (g.y0 + g.y1) / 2, hw = (X1 - X0) / 2, hh = (g.y1 - g.y0) / 2;
        const rS = 4.5 * k, ry = g.y1 + 20 * k;
        const mr = selG.querySelector('[data-act="gmove"]');
        if(mr){ mr.setAttribute('x', f3(X0)); mr.setAttribute('y', f3(g.y0)); mr.setAttribute('width', f3(X1 - X0)); mr.setAttribute('height', f3(g.y1 - g.y0)); }
        const hs = [['nw', -hw, -hh], ['n', 0, -hh], ['ne', hw, -hh], ['e', hw, 0],
                    ['se', hw, hh], ['s', 0, hh], ['sw', -hw, hh], ['w', -hw, 0]];
        hs.forEach(([h, x, y]) => {
          const box = selG.querySelector('[data-handle="' + h + '"]');
          if(box){ box.setAttribute('x', f3(cx + x - rS)); box.setAttribute('y', f3(cy + y - rS)); }
        });
        const ln = selG.querySelector('line'), ci = selG.querySelector('circle'), tx = selG.querySelector('text');
        if(ln){ ln.setAttribute('x1', f3(cx)); ln.setAttribute('x2', f3(cx)); ln.setAttribute('y1', f3(g.y1)); ln.setAttribute('y2', f3(ry - 8 * k)); }
        if(ci){ ci.setAttribute('cx', f3(cx)); ci.setAttribute('cy', f3(ry)); }
        if(tx){ tx.setAttribute('x', f3(cx)); tx.setAttribute('y', f3(ry + 3.4 * k)); }
        const tagW = 28 * k, tagH = 15 * k, tagX = X1 + 6 * k, tagY = g.y0 - tagH;
        const tagR = selG.querySelector('[data-gp-tag="rect"]'), tagT = selG.querySelector('[data-gp-tag="text"]');
        if(tagR){ tagR.setAttribute('x', f3(tagX)); tagR.setAttribute('y', f3(tagY)); }
        if(tagT){ tagT.setAttribute('x', f3(tagX + tagW / 2)); tagT.setAttribute('y', f3(tagY + tagH * 0.72)); }
      }
      return;
    }
    if(!tf) return;
    if(app.art.selFloat){
      const ref = getFloatRef(app.art.selFloat, m, curArt()[app.art.side]);
      if(!ref) return;
      const d = ref.d, g = decoGeom(ref.p, d);
      const isTextFloat = !!(d.text || d.isText);
      const fmirror = mirror && !isTextFloat;
      const icx = mx(g.cx), irot = fmirror ? -(d.rot || 0) : (d.rot || 0);
      const fx = (fmirror ? -1 : 1) * (d.flipH ? -1 : 1), fy = d.flipV ? -1 : 1;
      const node = els.stage.querySelector('[data-float="' + CSS.escape(app.art.selFloat) + '"]');
      if(node){
        node.setAttribute('transform', 'translate(' + f3(icx) + ' ' + f3(g.cy) + ') rotate(' + f3(irot) + ') scale(' + fx + ' ' + fy + ')');
        node.setAttribute('x', f3(-g.dw / 2)); node.setAttribute('y', f3(-g.dh / 2));
        node.setAttribute('width', f3(g.dw)); node.setAttribute('height', f3(g.dh));
      }
      const selG = els.stage.querySelector('#floatSel');
      if(selG){
        const hw = g.dw / 2, hh = g.dh / 2, rS = 4.2 * k;
        selG.setAttribute('transform', 'translate(' + f3(icx) + ' ' + f3(g.cy) + ') rotate(' + f3(irot) + ')' + (fmirror ? ' scale(-1 1)' : ''));
        const mr = selG.querySelector('[data-act="fmove"]');
        if(mr){ mr.setAttribute('x', f3(-hw)); mr.setAttribute('y', f3(-hh)); mr.setAttribute('width', f3(g.dw)); mr.setAttribute('height', f3(g.dh)); }
        const hs = isTextFloat
          ? [['tw', -hw, -hh], ['bw', -hw, hh], ['te', hw, -hh], ['be', hw, hh]]
          : [['nw', -hw, -hh], ['n', 0, -hh], ['ne', hw, -hh], ['e', hw, 0], ['se', hw, hh], ['s', 0, hh], ['sw', -hw, hh], ['w', -hw, 0]];
        hs.forEach(([h, x, y]) => {
          const box = selG.querySelector('[data-handle="' + h + '"]');
          if(box){ box.setAttribute('x', f3(x - rS)); box.setAttribute('y', f3(y - rS)); }
        });
        const ry = hh + 20 * k;
        const ln = selG.querySelector('line'), ci = selG.querySelector('circle'), tx = selG.querySelector('text');
        if(ln){ ln.setAttribute('y1', f3(hh)); ln.setAttribute('y2', f3(ry - 8 * k)); }
        if(ci){ ci.setAttribute('cx', '0'); ci.setAttribute('cy', f3(ry)); }
        if(tx){ tx.setAttribute('x', '0'); tx.setAttribute('y', f3(ry + 3.4 * k)); }
      }
    } else {
      const selG = els.stage.querySelector('#artSel');
      const p = m.byId[tf.pid], d = p && getDeco(tf.pid);
      if(selG && p && d){
        const g = decoGeom(p, d);
        const icx = mx(g.cx), irot = mirror ? -(d.rot || 0) : (d.rot || 0);
        const lwS = 1.8 * k, rS = 7 * k;
        selG.setAttribute('transform', 'translate(' + f3(icx) + ' ' + f3(g.cy) + ') rotate(' + f3(irot) + ')' + (mirror ? ' scale(-1 1)' : ''));
        const mr = selG.querySelector('[data-act="move"]');
        if(mr){ mr.setAttribute('x', f3(-g.dw / 2)); mr.setAttribute('y', f3(-g.dh / 2)); mr.setAttribute('width', f3(g.dw)); mr.setAttribute('height', f3(g.dh)); }
        const ln = selG.querySelector('line'), ci = selG.querySelector('circle'), sc = selG.querySelector('[data-act="scale"]');
        if(ln){ ln.setAttribute('y1', f3(-g.dh / 2)); ln.setAttribute('y2', f3(-g.dh / 2 - 16 * k)); }
        if(ci){ ci.setAttribute('cx', '0'); ci.setAttribute('cy', f3(-g.dh / 2 - 16 * k)); }
        if(sc){ sc.setAttribute('x', f3(g.dw / 2 - rS)); sc.setAttribute('y', f3(g.dh / 2 - rS)); }
      }
    }
  };
  const toModel = e => {
    const pt = els.stage.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
    const ctm = els.stage.getScreenCTM(); if(!ctm) return [0, 0];
    const q = pt.matrixTransform(ctm.inverse());
    return [q.x, q.y];
  };
  // 内侧视图水平镜像显示：把指针的画布坐标换算回展开图模型坐标，
  // 这样拖拽/缩放/旋转的方向与鼠标一致（往右拖元素就往右走）
  const toFloatModel = e => {
    const q = toModel(e);
    if(app.art.side === 'back' && app.model && app.model.bbox){
      const bb = app.model.bbox;
      return [bb.x0 + bb.x1 - q[0], q[1]];
    }
    return q;
  };
  // 把模型坐标换算到元素选中框的局部坐标（含内侧镜像与元素旋转），供单边拖拽计算宽/高
  const localOf = (q, g, mirror, irot) => {
    const bb = app.model.bbox;
    const X = x => mirror ? (bb.x0 + bb.x1 - x) : x;
    const dx = X(q[0]) - X(g.cx), dy = q[1] - g.cy;
    const rad = -(irot || 0) * Math.PI / 180;
    let lx = dx * Math.cos(rad) - dy * Math.sin(rad);
    const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
    if(mirror) lx = -lx;
    return [lx, ly];
  };
  const findPanelEl = t => (t && t.closest) ? t.closest('[data-pid]') : null;
  els.stage.addEventListener('pointerdown', e => {
    const t = e.target;
    const gEl = t && t.closest ? t.closest('[data-guide]') : null;
    if(gEl && e.button === 0 && app.showGuide){
      const parts = String(gEl.getAttribute('data-guide')).split(':');
      guideDrag = { axis: parts[0], idx: parseInt(parts[1], 10) };
      app.guideDrag = guideDrag;
      if(app.art.selFloat) blankPt = { x: e.clientX, y: e.clientY };
      try{ els.stage.setPointerCapture(e.pointerId); }catch(_){}
      e.preventDefault(); return;
    }
    const actEl = t && t.closest ? t.closest('[data-act]') : null;
    const panelEl = findPanelEl(t);
    if(e.button === 0 && !app.dxf && app.model){
      // 组控制点：整组移动 / 缩放 / 旋转（递归施加到所有后代叶子）
      const grpAct = actEl && actEl.getAttribute('data-group') ? actEl : null;
      if(grpAct && !spaceDown){
        const gid = grpAct.getAttribute('data-group');
        if(app.art.selGroup === gid && isGroupNode(findFloatNode(gid))){
          const snap = leafSnapshot(gid), bb0 = snapshotGroupBBox(snap);
          const q = toFloatModel(e), act = grpAct.getAttribute('data-act');
          if(bb0 && snap.length){
            if(act === 'gmove') gtf = { mode: 'move', gid, snap, bb0, sx: q[0], sy: q[1] };
            else if(act === 'gscale') gtf = { mode: 'scale', gid, snap, bb0, r0: Math.max(1e-3, hyp(q[0] - bb0.cx, q[1] - bb0.cy)) };
            else if(act === 'grotate') gtf = { mode: 'rotate', gid, snap, bb0, a0: Math.atan2(q[1] - bb0.cy, q[0] - bb0.cx) * 180 / Math.PI };
            if(gtf){
              try{ els.stage.setPointerCapture(e.pointerId); }catch(_){}
              e.preventDefault(); return;
            }
          }
        }
      }
      // 浮层元素控制点：移动 / 缩放 / 旋转
      const fid = actEl && actEl.getAttribute('data-float');
      if(fid){
        const ref = getFloatRef(fid, app.model, curArt()[app.art.side]);
        if(ref && ref.d){
          const p = ref.p, d = ref.d;
          if(d.text) ensureTextBoxMeta(d, p);
          const g = decoGeom(p, d), q = toFloatModel(e), act = actEl.getAttribute('data-act');
          const handle = actEl.getAttribute('data-handle') || 'se';
          const isTextFloat = !!(d.text || d.isText);
          const mirror = app.art.side === 'back' && !isTextFloat;
          const irot = mirror ? -(d.rot || 0) : (d.rot || 0);
          const lp0 = localOf(q, g, mirror, irot);
          if(act === 'fmove') tf = { mode: 'move', pid: p.id, floatId: fid, d, g, sx: q[0], sy: q[1], ocx: d.cx, ocy: d.cy, ax: g.cx, ay: g.cy };
          else if(act === 'fscale'){
            const mode = isTextFloat ? 'textbox-w' : (handle.length === 2 ? 'scale' : (handle === 'e' || handle === 'w' ? 'scale-w' : 'scale-h'));
            tf = { mode, pid: p.id, floatId: fid, d, g, handle, mirror, irot, lp0,
                   r0: Math.max(1e-3, hyp(q[0] - g.cx, q[1] - g.cy)), ow: d.wFrac, oaspect: d.aspect || 1,
                   odw: g.dw, odh: g.dh, ocx: d.cx != null ? d.cx : 0.5, ocy: d.cy != null ? d.cy : 0.5 };
          }
          else if(act === 'frotate') tf = { mode: 'rotate', pid: p.id, floatId: fid, d, g, a0: Math.atan2(q[1] - g.cy, q[0] - g.cx) * 180 / Math.PI, orot: d.rot || 0 };
          if(tf){
            try{ els.stage.setPointerCapture(e.pointerId); }catch(_){}
            e.preventDefault(); return;
          }
        }
      }
      // 点击刀版上的图片/文字元素 → 按几何命中选中（z 高、面积小优先，透明大图不再吞掉小元素）
      const floatEl = t && t.closest ? t.closest('[data-float]') : null;
      const hitFid = floatEl ? floatEl.getAttribute('data-float')
        : (!spaceDown && !actEl && app.model ? hitFloatAtModel.apply(null, toModel(e)) : null);
      if(hitFid && !spaceDown && !actEl){
        floatClick = { floatId: hitFid, x: e.clientX, y: e.clientY };
        try{ els.stage.setPointerCapture(e.pointerId); }catch(_){}
        e.preventDefault(); return;
      }
      const pid = (actEl && (actEl.getAttribute('data-pid') || app.art.sel)) || (panelEl && panelEl.getAttribute('data-pid')) || '';
      if(actEl && pid && app.art.sel === pid){
        const p = app.model.byId[pid], d = getDeco(pid);
        if(p && d && d.src){
          const g = decoGeom(p, d), q = toFloatModel(e), act = actEl.getAttribute('data-act');
          if(act === 'move') tf = { mode: 'move', pid, d, g, sx: q[0], sy: q[1], ocx: d.cx, ocy: d.cy };
          else if(act === 'scale') tf = { mode: 'scale', pid, d, g, r0: Math.max(1e-3, hyp(q[0] - g.cx, q[1] - g.cy)), ow: d.wFrac };
          else if(act === 'rotate') tf = { mode: 'rotate', pid, d, g, a0: Math.atan2(q[1] - g.cy, q[0] - g.cx) * 180 / Math.PI, orot: d.rot || 0 };
          if(tf){
            try{ els.stage.setPointerCapture(e.pointerId); }catch(_){}
            e.preventDefault();
            return;
          }
        }
      }
      // 主画布不再响应点面选面；选面只走右下角区域选择
      // 空白处拖拽拉出选框，命中框内元素；未拖动的纯点击在抬起时取消选中
      blankPt = { x: e.clientX, y: e.clientY };
      if(!spaceDown){
        if(app.art.selGroup || (app.art.marqueeSel && app.art.marqueeSel.length)){
          app.art.selGroup = null; app.art.marqueeSel = [];
          render2D(); updateGroupPanel();
        }
        const q = toFloatModel(e);
        app.marqueeRect = { x0: q[0], y0: q[1], x1: q[0], y1: q[1] };
        paintMarqueeBox();
        try{ els.stage.setPointerCapture(e.pointerId); }catch(_){}
        e.preventDefault(); return;
      }
    }
    if(spaceDown){  // 按住空格键才允许拖拽平移，光标切换为手势
      drag = { x: e.clientX, y: e.clientY };
      blankPt = null;  // 平移模式不触发"空白点击取消选中"
      els.stage.classList.add('dragging');
    }
    try{ els.stage.setPointerCapture(e.pointerId); }catch(_){}
  });
  els.stage.addEventListener('pointermove', e => {
    if(guideDrag){
      if(blankPt && Math.abs(e.clientX - blankPt.x) + Math.abs(e.clientY - blankPt.y) > 6) blankPt = null;
      const q = toModel(e);
      if(guideDrag.axis === 'h') app.guides.h[guideDrag.idx] = q[1];
      else app.guides.v[guideDrag.idx] = q[0];
      scheduleDragScene(); return;
    }
    if(app.marqueeRect){
      if(blankPt && Math.abs(e.clientX - blankPt.x) + Math.abs(e.clientY - blankPt.y) > 6) blankPt = null;
      const q = toFloatModel(e), r = app.marqueeRect;
      r.x1 = q[0]; r.y1 = q[1];
      paintMarqueeBox();
      return;
    }
    if(gtf){
      const q = toFloatModel(e), snap = gtf.snap, bb0 = gtf.bb0;
      if(gtf.mode === 'move'){
        // 基于按下时的起点累计位移，不能每帧重置 sx/sy（否则只加单帧增量，出现弹回与抖动）
        const dx = q[0] - gtf.sx, dy = q[1] - gtf.sy;
        applyGroupSnapshot(snap, it => ({ cx: it.cx + dx, cy: it.cy + dy }), false);
      } else if(gtf.mode === 'scale'){
        const r = Math.max(1e-3, hyp(q[0] - bb0.cx, q[1] - bb0.cy));
        const s = clamp(r / gtf.r0, 0.05, 20);
        applyGroupSnapshot(snap, it => ({
          cx: bb0.cx + (it.cx - bb0.cx) * s,
          cy: bb0.cy + (it.cy - bb0.cy) * s,
          dw: it.dw * s, dh: it.dh * s,
          textSize: it.textSize ? it.textSize * s : null
        }), false);
      } else if(gtf.mode === 'rotate'){
        const ang = Math.atan2(q[1] - bb0.cy, q[0] - bb0.cx) * 180 / Math.PI;
        const dRot = ang - gtf.a0, rad = dRot * Math.PI / 180;
        applyGroupSnapshot(snap, it => {
          const dx = it.cx - bb0.cx, dy = it.cy - bb0.cy;
          return { cx: bb0.cx + dx * Math.cos(rad) - dy * Math.sin(rad),
                   cy: bb0.cy + dx * Math.sin(rad) + dy * Math.cos(rad),
                   rot: it.rot + dRot };
        }, false);
      }
      rebuildPanelDecos(curArt(), app.art.side);
      scheduleDragScene();
      return;
    }
    if(tf){
      const q = toFloatModel(e), d = tf.d;
      if(tf.mode === 'move'){
        if(tf.floatId){
          // 浮层跨多面：按整张展开图绝对坐标移动，不受代表面板尺寸钳制
          const mb = app.model.bbox;
          const X = clamp(tf.ax + (q[0] - tf.sx), mb.x0 - mb.w * 0.6, mb.x1 + mb.w * 0.6);
          const Y = clamp(tf.ay + (q[1] - tf.sy), mb.y0 - mb.h * 0.6, mb.y1 + mb.h * 0.6);
          d.cx = (X - tf.g.bb.x0) / Math.max(1e-3, tf.g.bb.w);
          d.cy = (Y - tf.g.bb.y0) / Math.max(1e-3, tf.g.bb.h);
        } else {
          d.cx = clamp(tf.ocx + (q[0] - tf.sx) / tf.g.bb.w, -0.5, 1.5);
          d.cy = clamp(tf.ocy + (q[1] - tf.sy) / tf.g.bb.h, -0.5, 1.5);
        }
      } else if(tf.mode === 'scale'){
        const r = Math.max(1e-3, hyp(q[0] - tf.g.cx, q[1] - tf.g.cy));
        d.wFrac = clamp(tf.ow * r / tf.r0, 0.03, 20);
      } else if(tf.mode === 'textbox-w'){
        // textbox 模式：左右控制点只改变不可见文本框宽度，字号与字形大小恒定，文字按新框宽自动重排
        const lp = localOf(q, tf.g, tf.mirror, tf.irot);
        const isRight = tf.handle === 'te' || tf.handle === 'be';
        const sign = isRight ? 1 : -1;
        const delta = lp[0] - tf.lp0[0];
        const boxW = clamp(tf.odw + sign * delta, 12, 1600);
        const bb = tf.g.bb, rad = (tf.irot || 0) * Math.PI / 180, ms = tf.mirror ? -1 : 1;
        const half = sign * (boxW - tf.odw) / 2;
        const vx = half * Math.cos(rad), vy = ms * half * Math.sin(rad);
        d.text.boxW = boxW;
        d.cx = tf.ocx + vx / Math.max(1e-3, bb.w);
        d.cy = tf.ocy + vy / Math.max(1e-3, bb.h);
        renderTextBox(d, bb);
      } else if(tf.mode === 'scale-w' || tf.mode === 'scale-h'){
        const lp = localOf(q, tf.g, tf.mirror, tf.irot);
        const isW = tf.mode === 'scale-w';
        const sign = tf.handle === 'e' || tf.handle === 's' ? 1 : -1;
        const delta = isW ? lp[0] - tf.lp0[0] : lp[1] - tf.lp0[1];
        const dim = Math.max(2, (isW ? tf.odw : tf.odh) + sign * delta);
        const bb = tf.g.bb, rad = (tf.irot || 0) * Math.PI / 180, ms = tf.mirror ? -1 : 1;
        // 对边固定：中心沿局部轴移动半个增量，使被拖边始终跟手（含旋转与内侧镜像）
        const half = sign * (dim - (isW ? tf.odw : tf.odh)) / 2;
        const hlx = isW ? half : 0, hly = isW ? 0 : half;
        const vx = hlx * Math.cos(rad) - ms * hly * Math.sin(rad);
        const vy = ms * hlx * Math.sin(rad) + hly * Math.cos(rad);
        if(isW){
          d.wFrac = clamp(dim / Math.max(1e-3, bb.w), 0.03, 20);
          d.aspect = (d.wFrac * bb.w) / Math.max(2, tf.odh);  // 只改宽，高保持不变
        } else {
          d.aspect = tf.odw / dim;  // 只改高，宽保持不变
        }
        d.cx = tf.ocx + vx / Math.max(1e-3, bb.w);
        d.cy = tf.ocy + vy / Math.max(1e-3, bb.h);
      } else if(tf.mode === 'rotate'){
        const ang = Math.atan2(q[1] - tf.g.cy, q[0] - tf.g.cx) * 180 / Math.PI;
        d.rot = tf.orot + (ang - tf.a0);
      }
      if(tf.floatId) syncFloatDecoByFloat(tf.floatId, tf.pid, d);
      scheduleDragScene();
      return;
    }
    if(!drag) return;
    if(blankPt && Math.abs(e.clientX - blankPt.x) + Math.abs(e.clientY - blankPt.y) > 6) blankPt = null;  // 真的拖动了就不算空白点击
    const k = app.view.w / Math.max(50, app.Wpx);
    app.view.cx -= (e.clientX - drag.x) * k;
    app.view.cy -= (e.clientY - drag.y) * k;
    drag = { x: e.clientX, y: e.clientY };
    app.fitted = false;
    scheduleView();
  });
  const endDrag = () => {
    if(viewRaf){ cancelAnimationFrame(viewRaf); flushView(); }
    if(dragRaf){ cancelAnimationFrame(dragRaf); dragRaf = 0; }
    flushScene();
    if(guideDrag){
      guideDrag = null; app.guideDrag = null;
      if(blankPt && app.art.sel){ clearSelection(); }
      if(blankPt && app.art.selFloat) selectFloat(null);
      blankPt = null; drag = null;
      render2D(); scheduleSave(); return;
    }
    if(app.marqueeRect){
      const r = app.marqueeRect, k = app.view.w / Math.max(50, app.Wpx);
      app.marqueeRect = null;
      const dragged = Math.abs(r.x1 - r.x0) > 3 * k || Math.abs(r.y1 - r.y0) > 3 * k;
      if(dragged){
        const hit = pickNodesInRect(r);
        if(hit.length) setMarqueeSelection(hit);
        else { clearGroupSelection(); render2D(); updateGroupPanel(); }
      } else if(blankPt){
        if(app.art.selFloat) selectFloat(null);
        else { clearGroupSelection(); render2D(); updateGroupPanel(); }
      }
      blankPt = null; drag = null; els.stage.classList.remove('dragging');
      return;
    }
    if(gtf){
      gtf = null;
      render2D(); updateGroupPanel();
      if(app.hooks3D.refreshArt) app.hooks3D.refreshArt();
      updateArtUI();
      scheduleSave();
      return;
    }
    if(tf){
      tf = null;
      render2D();          // 松手后一次性同步完整 SVG（含文字 PNG 重绘与选框）
      if(app.art.selFloat) updateElementPanel();
      if(app.hooks3D.refreshArt) app.hooks3D.refreshArt();
      updateArtUI();
      scheduleSave();   // 贴图拖动/缩放/旋转后的位置
    }
    if(floatClick){
      const fc = floatClick; floatClick = null;
      selectFloat(fc.floatId);
      return;
    }
    if(blankPt && app.art.sel){ clearSelection(); }  // 空白处纯点击（未拖动）→ 取消选中
    if(blankPt && app.art.selFloat) selectFloat(null);
    blankPt = null;
    drag = null; els.stage.classList.remove('dragging');
  };
  els.stage.addEventListener('pointerup', endDrag);
  els.stage.addEventListener('pointercancel', endDrag);
  const isTextInput = t => !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  window.addEventListener('keydown', e => {
    if((e.key === 'Delete' || e.key === 'Backspace') && !isTextInput(e.target)){
      if(app.art.selGroup){ e.preventDefault(); deleteGroupById(app.art.selGroup); return; }
      if(app.art.marqueeSel && app.art.marqueeSel.length){
        e.preventDefault();
        const kill = new Set();
        for(const id of app.art.marqueeSel) collectNodeIds(id).forEach(x => kill.add(x));
        const side = app.art.side, a = curArt(), st = groupStore(side);
        clearDecoByFloatIds(a, side, kill);
        if(!app.art.deletedIds) app.art.deletedIds = new Set();
        kill.forEach(id => app.art.deletedIds.add(id));
        a.floats[side] = st.filter(x => !x || !kill.has(x.floatId));
        if(a[side] && a[side].lockedFloats) kill.forEach(id => delete a[side].lockedFloats[id]);
        app.art.selGroup = null; app.art.marqueeSel = [];
        if(window.__BXH_TABS__) window.__BXH_TABS__.hideGroup();
        artChanged(); toast('已删除 ' + kill.size + ' 项');
        return;
      }
      if(app.art.selFloat){ e.preventDefault(); deleteFloatById(app.art.selFloat); return; }
    }
    if(e.key === 'Escape' && (app.art.selGroup || (app.art.marqueeSel || []).length)){
      clearGroupSelection(); render2D(); updateGroupPanel(); return;
    }
    if(e.key === 'Escape' && app.art.sel){ selectFace(null); return; }
    if((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g' && !isTextInput(e.target)){
      e.preventDefault();
      if(e.shiftKey && app.art.selGroup) ungroupSelection();
      else if(!e.shiftKey && (app.art.marqueeSel || []).length >= 2) combineSelection();
      return;
    }
    if(e.code !== 'Space' || isTextInput(e.target)) return;
    if(!spaceDown){ spaceDown = true; els.stage.classList.add('space-pan'); }
    e.preventDefault();  // 阻止空格滚动页面
  });
  window.addEventListener('keyup', e => {
    if(e.code !== 'Space' || !spaceDown) return;
    spaceDown = false; els.stage.classList.remove('space-pan');
    drag = null; els.stage.classList.remove('dragging');
  });
  window.addEventListener('blur', () => {
    spaceDown = false; els.stage.classList.remove('space-pan', 'dragging'); drag = null;
    if(app.marqueeRect){ app.marqueeRect = null; paintMarqueeBox(); }
  });
  let wheelRaf = 0, wheelEv = null;
  els.stage.addEventListener('wheel', e => {
    e.preventDefault();
    wheelEv = e;
    if(wheelRaf) return;
    wheelRaf = requestAnimationFrame(() => {
      wheelRaf = 0;
      const ev = wheelEv; wheelEv = null;
      if(ev) zoomAt(ev.clientX, ev.clientY, Math.exp(-ev.deltaY * 0.0014));
    });
  }, { passive: false });
  els.stage.addEventListener('dblclick', e => {
    if(e.target && e.target.closest && e.target.closest('[data-group]')){ e.preventDefault(); return; }
    const hit = e.target && e.target.closest ? e.target.closest('[data-float]') : null;
    const fid = hit ? hit.getAttribute('data-float') : app.art.selFloat;
    const ref = fid && app.model ? getFloatRef(fid, app.model, curArt()[app.art.side]) : null;
    if(ref && ref.d && ref.d.text){ e.preventDefault(); e.stopPropagation(); openTextInlineEditor(); return; }
    fitView();
  });

  if(els.btnFit) els.btnFit.addEventListener('click', () => { app.fitted = true; fitView(); });
  els.btnZoomIn.addEventListener('click', () => {
    const r = els.stage.getBoundingClientRect();
    zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.3);
  });
  els.btnZoomOut.addEventListener('click', () => {
    const r = els.stage.getBoundingClientRect();
    zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1 / 1.3);
  });
  if(els.btnZoomActual) els.btnZoomActual.addEventListener('click', () => {
    const bb = curBBox(), r = els.stage.getBoundingClientRect();
    app.view.cx = (bb.x0 + bb.x1) / 2;
    app.view.cy = (bb.y0 + bb.y1) / 2;
    app.view.w = app.Wpx / (96 / 25.4);  // 1mm 对应 96/25.4 CSS px（浏览器标准物理单位），实际大小 = 100%
    app.fitted = false; render2D();
  });
  if(els.btnZoomFit) els.btnZoomFit.addEventListener('click', () => { app.fitted = true; fitView(); });
  els.chkAnno.addEventListener('change', () => { app.showAnno = els.chkAnno.checked; saveConfig({ showAnno: app.showAnno }); render2D(); scheduleSave(); });
  if(els.viewDock){
    const setOpen = on => els.viewDock.classList.toggle('open', on);
    els.viewDock.addEventListener('mouseenter', () => setOpen(true));
    els.viewDock.addEventListener('mouseleave', () => setOpen(false));
    if(els.btnViewToggle) els.btnViewToggle.addEventListener('click', e => {
      e.stopPropagation(); setOpen(true);
    });
    if(els.viewMenu) els.viewMenu.addEventListener('click', () => setOpen(false));
  }
  if(els.btnGuideH) els.btnGuideH.addEventListener('click', () => {
    const g = viewGeom(); app.guides.h.push(g.vy + g.vh/2); render2D(); scheduleSave();
  });
  if(els.btnGuideV) els.btnGuideV.addEventListener('click', () => {
    const g = viewGeom(); app.guides.v.push(g.vx + g.vw/2); render2D(); scheduleSave();
  });
  if(els.btnGuideClear) els.btnGuideClear.addEventListener('click', () => {
    app.guides.h = []; app.guides.v = []; render2D(); scheduleSave(); toast('已清除参考线');
  });
  if(els.chkGuide) els.chkGuide.addEventListener('change', () => {
    app.showGuide = els.chkGuide.checked;
    saveConfig({ showGuide: app.showGuide });
    document.body.classList.toggle('no-guide', !app.showGuide);
    render2D(); scheduleSave();
  });
  if(els.chkRuler) els.chkRuler.addEventListener('change', () => {
    app.showRuler = els.chkRuler.checked;
    saveConfig({ showRuler: app.showRuler });
    document.body.classList.toggle('no-ruler', !app.showRuler);
    drawRulers(); scheduleSave();
  });

  els.tRange.addEventListener('input', () => {
    const v = curVals(); if(!v) return;
    const val = parseFloat(els.tRange.value); if(!isFinite(val)) return;
    v.t = val;
    els.tVal.textContent = val.toFixed(1) + ' mm';
    const mat = MATERIALS.find(m => m.t > 0 && Math.abs(m.t - val) < 0.005);
    els.matSel.value = mat ? String(MATERIALS.indexOf(mat)) : String(MATERIALS.length - 1);
    setPaperId(paperIdOfMaterial(mat, val));
    setDirty(true);
  });
  els.matSel.addEventListener('change', () => {
    const mt = MATERIALS[+els.matSel.value], v = curVals();
    if(!mt || !v) return;
    if(mt.t > 0){
      v.t = mt.t;
      els.tRange.value = mt.t;
      els.tVal.textContent = mt.t.toFixed(1) + ' mm';
      setPaperId(paperIdOfMaterial(mt, mt.t));
      setDirty(true);
    } else {
      els.tVal.textContent = (+v.t).toFixed(1) + ' mm';
    }
  });
  if(els.btnApply) els.btnApply.addEventListener('click', applyDraft);
  if(els.btnSaveDesign) els.btnSaveDesign.addEventListener('click', () => { saveDraft(); exportDesignFile(); });
  els.btnReset.addEventListener('click', () => {
    if(!curDef()) return;
    app.params[app.defId] = defaultParams(curDef());
    renderParamInputs();
    setDirty(false);
    requestModel({ fit: false });
    toast('已恢复默认参数');
  });

  els.foldRange.addEventListener('input', () => app.setFold(parseFloat(els.foldRange.value) / 100));

  els.btnPdfPrintCmyk.addEventListener('click', () => exportKind('pdf-print-cmyk'));
  els.btnPdfPrintRgb.addEventListener('click', () => exportKind('pdf-print-rgb'));
  els.btnPdfStruct.addEventListener('click', () => exportKind('pdf-struct'));
  els.btnDxf.addEventListener('click', () => exportKind('dxf'));
  els.btnPngPreview.addEventListener('click', () => exportKind('png-preview'));

  // 导出下拉菜单：开合 + 点外部/菜单项自动收起
  const exportWrap = document.getElementById('exportWrap');
  const btnExport = document.getElementById('btnExport');
  const exportMenu = document.getElementById('exportMenu');
  if(btnExport && exportWrap && exportMenu){
    const closeExport = () => { exportWrap.classList.remove('open'); btnExport.setAttribute('aria-expanded','false'); };
    btnExport.addEventListener('click', e => {
      e.stopPropagation();
      const willOpen = !exportWrap.classList.contains('open');
      exportWrap.classList.toggle('open', willOpen);
      btnExport.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });
    exportMenu.addEventListener('click', e => { if(e.target.closest('button')) closeExport(); });
    // 捕获阶段监听：画布框选等会 stopPropagation，冒泡到不了 document，故用 capture
    const outside = e => { if(!exportWrap.contains(e.target)) closeExport(); };
    document.addEventListener('click', outside, true);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', e => { if(e.key === 'Escape') closeExport(); });
  }

  // 2D 图案 / 颜色编辑器
  const setArtSide = side => {
    if(app.art.side === side) return;
    // 切换内外侧时同步取消元素与组选中，避免选框仍按旧侧坐标显示而错位
    if(app.art.selFloat){ app.art.selFloat = null; if(window.__BXH_TABS__) window.__BXH_TABS__.hideElement(); }
    clearGroupSelection();
    app.art.sel = null;   // 单面选区属于当前侧，切换到另一面时回到整侧模式
    app.art.hoverPid = null;
    app.art.side = side;
    renderSwatches();   // 颜色/纹理高亮随内外侧各自状态刷新
    render2D(); updateArtUI(); scheduleSave();
  };
  // 区域选择显隐切换（右下角按钮）
  if(els.btnRegionToggle) els.btnRegionToggle.addEventListener('click', () => {
    const hide = !document.body.classList.contains('no-minimap');
    document.body.classList.toggle('no-minimap', hide);
    els.btnRegionToggle.classList.toggle('active', !hide);
  });
  // 内外侧切换
  if(els.mmOuter) els.mmOuter.addEventListener('click', () => setArtSide('front'));
  if(els.mmInner) els.mmInner.addEventListener('click', () => setArtSide('back'));
  // 区域选择（右下角迷你盒型）：滑过高亮对应面；双击选中该面单独设置颜色 / 纹理
  if(els.miniStage){
    els.miniStage.addEventListener('pointerover', e => {
      const t = e.target.closest && e.target.closest('[data-pid]');
      setHoverPanel(t ? t.getAttribute('data-pid') : null);
    });
    els.miniStage.addEventListener('pointerleave', () => setHoverPanel(null));
    els.miniStage.addEventListener('dblclick', e => {
      const t = e.target.closest && e.target.closest('[data-pid]');
      if(!t) return;
      e.stopPropagation();
      const pid = t.getAttribute('data-pid');
      const p = app.model && app.model.byId && app.model.byId[pid];
      if(!p) return;
      selectFace(pid);
      toast('已选中「' + panelLabel(p) + '」：右侧颜色/纹理只作用于这一面');
    });
  }
  if(els.artGroup){
  els.artFront.addEventListener('click', () => setArtSide('front'));
  els.artBack.addEventListener('click', () => setArtSide('back'));
  const selPanel = () => (app.model && app.art.sel) ? app.model.byId[app.art.sel] : null;
  const applyArtColor = hex => {
    const p = selPanel(); if(!p || app.dxf) return;
    const d = ensureDeco(p.id); d.color = hex; artChanged();
  };
  els.artColor.addEventListener('input', () => {
    const p = selPanel(); if(!p || app.dxf) return;
    const d = ensureDeco(p.id); d.color = els.artColor.value;
    render2D(); updateArtUI();
  });
  els.artColor.addEventListener('change', () => { if(app.hooks3D.refreshArt) app.hooks3D.refreshArt(); });
  els.btnArtClearColor.addEventListener('click', () => {
    const p = selPanel(); if(!p || app.dxf) return;
    const d = getDeco(p.id); if(!d) return;
    d.color = ''; dropDecoIfEmpty(p.id); artChanged();
  });
  ['#f5e6c8', '#e8b06b', '#e07a5f', '#79a88a', '#5b7db1', '#3a332c'].forEach(c => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'art-preset'; b.style.background = c; b.title = '使用这个底色';
    b.addEventListener('click', () => applyArtColor(c));
    els.artPresets.appendChild(b);
  });
  els.btnArtUpload.addEventListener('click', () => {
    if(app.dxf || !selPanel()){ toast('先点一下右下角区域选择里的面'); return; }
    els.fileArt.click();
  });
  els.fileArt.addEventListener('change', () => {
    const f = els.fileArt.files && els.fileArt.files[0];
    els.fileArt.value = '';
    if(!f) return;
    const err = checkUploadImage(f);
    if(err){ toast(err); return; }
    const p0 = selPanel();
    if(!p0 || app.dxf){ toast('先点一下右下角区域选择里的面'); return; }
    const pid = p0.id, side = app.art.side, defId = app.defId;
    const url = URL.createObjectURL(f);
    const rd = new FileReader();
    rd.onload = () => {
      const dataUrl = String(rd.result || '');
      const im = new Image();
      im.onload = () => {
        if(app.defId !== defId || !app.model || !app.model.byId[pid]){ try{ URL.revokeObjectURL(url); }catch(_){} return; }
        const p = app.model.byId[pid];
        const nw = im.naturalWidth || 1, nh = im.naturalHeight || 1;
        const floatId = 'fl_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
        const count = assignFloatDeco(url, f.name || '', nw, nh, p, floatId, dataUrl);
        artImgs[url] = im;
        artChanged();
        uploadGlobalAsset({ name: (f.name || '位图').replace(/\.[^.]+$/, ''), dataSrc: dataUrl, kind: 'bitmap' });
        toast('图片已放到「' + panelLabel(p) + '」等 ' + count + ' 个面的' + (side === 'front' ? '正面' : '背面'));
      };
      im.onerror = () => { toast('图片读取失败，请换一张试试'); try{ URL.revokeObjectURL(url); }catch(_){} };
      im.src = url;
    };
    rd.onerror = () => { toast('图片读取失败，请重试'); try{ URL.revokeObjectURL(url); }catch(_){} };
    rd.readAsDataURL(f);
  });
  els.btnArtClearImg.addEventListener('click', () => {
    const p = selPanel(); if(!p || app.dxf) return;
    const d = getDeco(p.id); if(!d) return;
    if(d.floatId){ deleteFloatById(d.floatId); return; }
    const a = curArt(), side = app.art.side, store = ensureFloatStore(a);
    store[side] = store[side].filter(f => !f || f.floatId !== ('p:' + p.id));
    const dd = a[side] && a[side][p.id];
    if(dd){ dd.src = ''; dd.dataSrc = ''; dd.origName = ''; dd.floatId = ''; dropDecoIfEmpty(p.id); }
    rebuildPanelDecos(a, side);
    artChanged();
  });
  }

  /* 预览成品台：iframe 内嵌当前设计的 preview.html（与「我的设计」弹窗一致） */
  function currentDesignId(){
    const d = (window.__BXH_DATA__ && window.__BXH_DATA__.design) || {};
    return String((d.meta && d.meta.design_id) || '').trim();
  }
  function currentDesignTitle(){
    const d = (window.__BXH_DATA__ && window.__BXH_DATA__.design) || {};
    return String((d.meta && d.meta.title) || '').trim();
  }
  function closePv(){ if(els.pvMask) els.pvMask.classList.remove('show'); if(els.pvFrame) els.pvFrame.src='about:blank'; }
  // 成品台是构建时快照，不认识工作台草稿；iframe 加载后把当前 surface 和
  // 当前设计的浮层元素一起同步进去，这样颜色/纹理/上传图片/素材在弹窗预览里都能立刻看到。
  function syncPvSurface(){
    const w = els.pvFrame && els.pvFrame.contentWindow;
    if(!w) return;
    const id = currentDesignId();
    const art = (app.art.byDef && (app.art.byDef[app.defId] || (id && app.art.byDef[id]))) || null;
    try{ w.postMessage({
      type: 'bxh:surface', surface: app.surfaces, art, finish: app.finish,
      staticTextMigrated: !!window.__BXH_STATIC_TEXT_MIGRATED__
    }, '*'); }catch(_){}
  }
  if(els.pvFrame) els.pvFrame.addEventListener('load', syncPvSurface);
  window.addEventListener('bxh:finish', syncPvSurface);
  if(els.btnPreview) els.btnPreview.addEventListener('click', () => {
    const id = currentDesignId();
    if(!id){ toast('未找到当前设计 id，无法预览'); return; }
    const url = 'designs/' + encodeURIComponent(id) + '/preview.html';
    if(els.pvName) els.pvName.textContent = '盒子工坊-' + (currentDesignTitle() || id);
    if(els.pvFrame){
      els.pvFrame.src = 'about:blank';           // 先清掉旧文档，保证 load 事件一定重新触发
      setTimeout(() => { els.pvFrame.src = url; syncPvSurface(); }, 0);
    }
    if(els.pvOpen) els.pvOpen.href = url;
    if(els.pvMask) els.pvMask.classList.add('show');
  });
  if(els.pvClose) els.pvClose.addEventListener('click', closePv);
  if(els.pvMask) els.pvMask.addEventListener('click', e => { if(e.target === els.pvMask) closePv(); });
  window.addEventListener('keydown', e => { if(e.key === 'Escape' && els.pvMask && els.pvMask.classList.contains('show')) closePv(); });

  /* 发布在线预览分享：提示语自动带上当前设计 id + 标题，避免定位歧义 */
  function sharePrompt(){
    const d = (window.__BXH_DATA__ && window.__BXH_DATA__.design) || {};
    const m = d.meta || {};
    const id = String(m.design_id || '').trim();
    const title = String(m.title || '').trim();
    const who = id ? ('设计 id：' + id + (title ? '（' + title + '）' : '')) : (title ? ('设计：' + title) : '');
    return '帮我生成在线成品台预览页面' + (who ? '，' + who : '') + '，并返回分享链接地址和二维码';
  }
  /* 尺寸/材质编辑弹窗：iframe 独立编辑页，基础参数可改、高级参数纯文本只读 */
  let sizeEditTpl = null, sizeEditSeq = 0;
  const closeSizeEdit = () => { if(els.sizeMatMask) els.sizeMatMask.hidden = true; };
  function sizeEditSend(msg){
    try{ if(els.sizeEditFrame && els.sizeEditFrame.contentWindow) els.sizeEditFrame.contentWindow.postMessage(msg, '*'); }catch(_){}
  }
  function sizeEditModel(){
    const m = app.model;
    if(!m) return null;
    return { panels:m.panels, cutSegs:m.cutSegs, creaseSegs:m.creaseSegs, holes:m.holes, bbox:m.bbox };
  }
  const sizeEditMaterials = () => {
    const def = curDef();
    return (def && Array.isArray(def.materials) && def.materials.length) ? def.materials : MATERIALS;
  };
  function sizeEditInit(){
    const def = curDef(), v = curVals();
    if(!def || !v) return;
    const mats = sizeEditMaterials();
    const hi = tierMaxOf(def, v);
    const gmin = Number(def.params && def.params.t && def.params.t.min) || 0.2;
    const avail = m => {
      const mx = Number(m.tMax != null ? m.tMax : m.t);
      return mx <= hi + 1e-9 && mx >= gmin - 1e-9;
    };
    const inBand = m => {
      const lo = Math.max(gmin, Number(m.tMin != null ? m.tMin : m.t));
      const mx = Math.min(hi, Number(m.tMax != null ? m.tMax : m.t));
      return mx >= lo - 1e-9 && v.t >= lo - 1e-9 && v.t <= mx + 1e-9;
    };
    const bands = mats.filter(m => avail(m) && inBand(m));
    const cur = bands.find(m => Math.abs(Number(m.t) - v.t) < 0.005) || bands.find(m => m.code === 'card350') || bands[0];
    const mi = cur ? mats.indexOf(cur) : 0;
    sizeEditSend({
      type:'bxh:size-edit-init',
      boxName:def.name || '',
      values:{ L:v.L, W:v.W, H:v.H, t:v.t },
      materialIndex:Math.max(0, mi),
      limits:def.params || {},
      wRule:(def.limits && def.limits.wRule) || 0,
      materials:mats,
      model:sizeEditModel(),
      advMeta:def.advParams || [],
      advValues:(app.model && app.model._v2params) || {},
      sizeBasis:(app.model && app.model._v2sizeBasis) || null,
      bleed:app.bleed,
      bleedFaces:(app.model && app.model._bleedFaces) || null
    });
  }
  async function sizeEditPreview(values, materialIndex, bleed, bleedFaces){
    const def = curDef(), cv = curVals();
    if(!def || !cv) return;
    const merged = Object.assign({}, cv, values || {});
    const seq = ++sizeEditSeq;
    const mcur = sizeEditMaterials()[materialIndex] || curMat();
    // 后台 v2 接口是极限值权威判断：越界返回 422（PARAM_OUT_OF_RANGE），不允许绘制刀版
    let adv = null, sizeBasis = null;
    try{
      const v2 = await apiRequest('/api/v2/dieline', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ id:def.id, L:merged.L, W:merged.W, H:merged.H, t:merged.t, materialCode:mcur && mcur.code, bleed:Number.isFinite(+bleed) ? +bleed : app.bleed })
      });
      if(seq !== sizeEditSeq) return;
      if(v2 && v2.params) adv = v2.params;
      if(v2 && v2.sizeBasis) sizeBasis = v2.sizeBasis;
      if(v2 && Array.isArray(v2.faces)) bleedFaces = v2.faces;
    }catch(err){
      if(seq !== sizeEditSeq) return;
      const wr = Number(def.limits && def.limits.wRule) || 2.5;
      const raw = String((err && err.message) || '参数超出允许范围');
      const msg = (err && err.code === 'PARAM_OUT_OF_RANGE' && /wRule/i.test(raw))
        ? ('宽 W 不能超过长的 ' + wr + ' 倍（长 ' + fmtNum(merged.L) + ' → 宽最大 ' + fmtNum(Math.floor(wr * merged.L * 100) / 100) + ' mm）')
        : raw;
      sizeEditSend({ type:'bxh:size-edit-preview', error:msg, invalid:/W\/L/i.test(raw) ? ['W'] : [] });
      return;
    }
    const payload = clampSizeParams(def, merged).params;
    try{
      const data = await apiRequest('/api/dieline', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ box:def.id, params:payload })
      });
      if(seq !== sizeEditSeq) return;
      sizeEditSend({
        type:'bxh:size-edit-preview', values:payload, model:data,
        advValues:adv || {}, sizeBasis:sizeBasis, bleedFaces:bleedFaces || null,
        warning:(data.warnings && data.warnings.length) ? data.warnings[0].message : ''
      });
    }catch(err){
      if(seq !== sizeEditSeq) return;
      sizeEditSend({ type:'bxh:size-edit-preview', error:'刀版计算失败：' + (err.message || err) });
    }
  }
  function sizeEditApply(values, materialIndex, bleed){
    if(Number.isFinite(+bleed)){
      const bl = Math.max(0, Math.min(10, +bleed));
      app.bleed = bl;
    }
    const def = curDef(), v = curVals();
    if(!def || !v) return;
    const cr = clampSizeParams(def, Object.assign({}, v, values || {}));
    for(const k of ['L','W','H','t']) if(cr.params[k] != null) v[k] = cr.params[k];
    const mt = sizeEditMaterials()[materialIndex];
    if(mt && mt.t > 0){
      const lo = Number(mt.tMin != null ? mt.tMin : mt.t), hi = Number(mt.tMax != null ? mt.tMax : mt.t);
      const inVal = values && Number.isFinite(+values.t) ? +values.t : null;
      const tv = inVal != null ? Math.min(hi, Math.max(lo, inVal)) : mt.t;
      v.t = +Math.max(Number(def.params.t.min) || 0.2, tv).toFixed(2);
      if(els.tRange) els.tRange.value = v.t;
      if(els.tVal) els.tVal.textContent = fmtNum(v.t) + ' mm';
      setPaperId(paperIdOfMaterial(mt, v.t));
    }
    renderParamInputs();
    closeSizeEdit();
    requestModel({ fit:true });
    toast('已应用尺寸/材质');
  }
  window.addEventListener('message', e => {
    const d = e.data || {};
    if(!d.__sizeEdit || !els.sizeEditFrame || e.source !== els.sizeEditFrame.contentWindow) return;
    if(d.type === 'bxh:size-edit-ready') sizeEditInit();
    else if(d.type === 'bxh:size-edit-preview') sizeEditPreview(d.values, d.materialIndex, d.bleed, d.bleedFaces);
    else if(d.type === 'bxh:size-edit-apply') sizeEditApply(d.values, d.materialIndex, d.bleed);
    else if(d.type === 'bxh:size-edit-cancel') closeSizeEdit();
    else if(d.type === 'bxh:size-edit-3d'){
      const snap = app.hooks3D && app.hooks3D.snapshot;
      if(snap) sizeEditSend({ type:'bxh:size-edit-3d', dataUrl:snap() });
    }
  });
  if(els.btnEditSizeMat) els.btnEditSizeMat.addEventListener('click', () => {
    const tpl = document.getElementById('sizeEditTpl');
    if(els.sizeEditFrame && tpl && !sizeEditTpl){
      sizeEditTpl = tpl.innerHTML;
      els.sizeEditFrame.srcdoc = sizeEditTpl;
    }
    if(els.sizeMatMask) els.sizeMatMask.hidden = false;
    sizeEditInit();
  });
  if(els.sizeMatMask) els.sizeMatMask.addEventListener('click', e => { if(e.target === els.sizeMatMask) closeSizeEdit(); });
  document.addEventListener('keydown', e => { if(e.key === 'Escape' && els.sizeMatMask && !els.sizeMatMask.hidden) closeSizeEdit(); });

  if(els.shareTip) els.shareTip.textContent = sharePrompt();
  const closeShare = () => { if(els.shareMask) els.shareMask.classList.remove('show'); };
  if(els.btnShare) els.btnShare.addEventListener('click', () => els.shareMask.classList.add('show'));
  if(els.btnShareClose) els.btnShareClose.addEventListener('click', closeShare);
  if(els.btnShareCopy) els.btnShareCopy.addEventListener('click', async () => {
    const text = sharePrompt();
    try {
      await navigator.clipboard.writeText(text);
      toast('已复制，粘贴给 WorkBuddy 即可');
    } catch(_) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast('已复制，粘贴给 WorkBuddy 即可'); }
      catch(__) { toast('复制失败，请手动选中文字复制'); }
      document.body.removeChild(ta);
    }
  });
  if(els.btnCopyBoxId) els.btnCopyBoxId.addEventListener('click', async () => {
    const text = currentDesignId();
    if(!text || text === '—'){ toast('当前设计稿 ID 不可用'); return; }
    try {
      await navigator.clipboard.writeText(text);
      toast('已复制设计稿 ID：' + text);
    } catch(_) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast('已复制设计稿 ID：' + text); }
      catch(__) { toast('复制失败，请手动选中 ID 复制'); }
      document.body.removeChild(ta);
    }
  });

  // v1.1.0 派生同系列：以当前设计为母版，继承版式/主色/组合结构，仅替换款式变量
  const closeDerive = () => {
    if(els.deriveMask) els.deriveMask.hidden = true;
    if(els.deriveErr){ els.deriveErr.hidden = true; els.deriveErr.textContent = ''; }
    if(els.deriveOK){ els.deriveOK.disabled = false; els.deriveOK.textContent = '派生并打开'; }
  };
  if(els.deriveAccentPick && els.deriveAccent){
    els.deriveAccentPick.addEventListener('input', () => { els.deriveAccent.value = els.deriveAccentPick.value.toUpperCase(); });
    els.deriveAccent.addEventListener('input', () => {
      if(/^#[0-9a-fA-F]{6}$/.test(els.deriveAccent.value.trim())) els.deriveAccentPick.value = els.deriveAccent.value.trim();
    });
  }
  if(els.btnDerive){
    els.btnDerive.addEventListener('click', () => {
      const d = (window.__BXH_DATA__ && window.__BXH_DATA__.design) || {};
      if(els.deriveMaster) els.deriveMaster.textContent = '母版：' + (currentDesignTitle() || (d.meta && d.meta.title) || currentDesignId());
      if(els.deriveVariant) els.deriveVariant.value = '';
      if(els.deriveAccent){ els.deriveAccent.value = ''; }
      if(els.deriveAccentPick) els.deriveAccentPick.value = (d.style && d.style.palette && d.style.palette.accent) || '#2E5B39';
      if(els.deriveTitle) els.deriveTitle.value = '';
      closeDerive();
      if(els.deriveMask) els.deriveMask.hidden = false;
      if(els.deriveVariant) els.deriveVariant.focus();
    });
  }
  if(els.deriveCancel) els.deriveCancel.addEventListener('click', closeDerive);
  if(els.deriveClose) els.deriveClose.addEventListener('click', closeDerive);
  if(els.deriveMask) els.deriveMask.addEventListener('click', e => { if(e.target === els.deriveMask) closeDerive(); });
  if(els.deriveOK) els.deriveOK.addEventListener('click', async () => {
    const variant = String((els.deriveVariant && els.deriveVariant.value) || '').trim();
    const accent = String((els.deriveAccent && els.deriveAccent.value) || '').trim();
    const title = String((els.deriveTitle && els.deriveTitle.value) || '').trim();
    const err = (msg) => { if(els.deriveErr){ els.deriveErr.textContent = msg; els.deriveErr.hidden = false; } else toast(msg); };
    if(!variant){ err('请填写款式 / 口味名'); if(els.deriveVariant) els.deriveVariant.focus(); return; }
    if(accent && !/^#[0-9a-fA-F]{6}$/.test(accent)){ err('辅助色需为 #RRGGBB 格式，或留空'); return; }
    const id = currentDesignId();
    if(!id || id === '—'){ err('当前设计稿 ID 不可用'); return; }
    els.deriveOK.disabled = true; els.deriveOK.textContent = '派生中…';
    if(els.deriveErr) els.deriveErr.hidden = true;
    try {
      const r = await fetch('/api/design/derive', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, variant, accent, title })
      });
      const j = await r.json().catch(() => ({}));
      if(!r.ok || j.ok === false || !j.id) throw new Error(j.error || ('请求失败 ' + r.status));
      location.href = j.href || ('workbench.html?id=' + encodeURIComponent(j.id));
    } catch(e) {
      err('派生失败：' + (e.message || '本地库服务未启动，请先启动 7107 服务') );
      els.deriveOK.disabled = false; els.deriveOK.textContent = '派生并打开';
    }
  });

  const measure = () => {
    app.Wpx = Math.max(50, els.stage.clientWidth);
    app.Hpx = Math.max(50, els.stage.clientHeight);
    _miniKey = '';
    drawRulers();
  };
  if(SURF && SURF.setBitmapReadyHook) SURF.setBitmapReadyHook(() => {
    _stageDefsMarkup = '';
    if(app.model || app.dxf) render2D();
  });
  measure();
  new ResizeObserver(() => {
    measure();
    if(app.fitted) fitView(); else render2D();
    drawRulers();
  }).observe(els.stage);
}

function defaultParams(def){
  const o = {};
  const src = def.defaults || {};
  // 默认值由服务端随盒型元数据一起下发（含随纸厚联动的参数）；__nxManual 记录用户是否手动改过 NX
  for(const k in def.params){
    const pd = def.params[k];
    o[k] = (src[k] != null) ? src[k] : pd.def;
  }
  o.__nxManual = false;
  return o;
}

/* ------------------------------ 启动 ------------------------------ */
async function initApp(){
  syncHeadIds((window.__BXH_DATA__ && window.__BXH_DATA__.design && window.__BXH_DATA__.design.box && window.__BXH_DATA__.design.box.id) || '—');
  updatePageTitle();
  if(window.__BXH_BAKED_SURFACE__) toast('背景 SVG 内写死了文字/元素，已忽略以避免与可编辑元素重影；请改用可编辑浮层');
  els.c3dFallback.textContent = '正在加载 3D 引擎…';
  app._baseSig = designSig();          // 设计稿指纹：写回更新后旧草稿自动作废
  bindUI();
  syncViewToggles();
  bindElementPanel();
  bindGroupPanel();
  bindLayerPanel();
  toggleLayerFloat(!!config.layerPanel);
  await Promise.all([loadAssetLibrary(), loadTextureLibrary(), loadAILibraries()]);
  bindAssetPanel();
  bindFontPanel();
  bindTextPanel();
  renderSwatches();
  startAILibraryWatch();
  setBusy(true);
  showBanner('loading', '正在连接盒型计算服务…');
  try {
    const meta = await apiRequest('/api/boxes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const baked = (window.__BXH_DATA__ && window.__BXH_DATA__.boxes)
      || (window.__BXH_LIB_META__ && window.__BXH_LIB_META__.boxes) || [];
    if(!Array.isArray(meta.boxes) || meta.boxes.length < 50){
      const got = Array.isArray(meta.boxes) ? meta.boxes : [];
      const base = baked.length ? baked : got;
      const byId = new Map(base.filter(b => b && b.id).map(b => [b.id, b]));
      // 抽样项的 sampleSize 是随机值，只允许补入全量清单里没有的 id，不得覆盖
      for(const b of got) if(b && b.id && !byId.has(b.id)) byId.set(b.id, b);
      meta.boxes = [...byId.values()];
    }
    const mats = (meta.materials && meta.materials.length)
      ? meta.materials : ((window.__BXH_LIB_META__ && window.__BXH_LIB_META__.materials) || []);
    MATERIALS = mats.filter(m => !(m.group === '自定义' || /自定义/.test(String(m.name || ''))));
    BOX_META = (meta.boxes || []).slice();
    for(const d of BOX_META){ BOX_BY_ID[d.id] = d; app.params[d.id] = defaultParams(d); }
    // 草稿恢复必须在默认参数初始化之后、生成刀版之前（恢复的贴图由 _pumpedDefs 保护不被垫片覆盖）
    const restored = await restoreDraft();
    if(restored){
      renderSwatches();
      if(els.headMeta) { /* 顶部信息由 updateInfo 维护，这里不覆盖 */ }
    }
    showBanner(null);
    setBusy(false);
    // 盒型由设计稿指定（垫片把目标盒型排到首位），不再有用户切换入口
    const target = (window.__BXH_DATA__ && window.__BXH_DATA__.design && window.__BXH_DATA__.design.box && window.__BXH_DATA__.design.box.id) || (BOX_META[0] && BOX_META[0].id);
    if(BOX_BY_ID[target]) selectDef(target);
    else {
      const near = nearestDefId(target, BOX_META);
      if(near){
        toast('盒型 ID 已自动修正：' + target + ' → ' + near.id + '（' + (near.name || '盒型') + '）');
        selectDef(near.id);
      } else if(BOX_META[0]){
        const hint = target
          ? ('设计稿盒型 ID「' + target + '」不在服务端清单（格式应为 bk- 加 8 位十六进制），已临时回退到 ' + BOX_META[0].id + '（' + (BOX_META[0].name || '') + '）')
          : '';
        if(hint){ toast(hint); showBanner('error', hint, true); }
        selectDef(BOX_META[0].id);
      }
    }
    if(restored) setTimeout(syncThumb, 600);   // 已有改稿草稿时补齐截图
  } catch(err){
    setBusy(false);
    const msg = (err && err.message) ? err.message : String(err);
    if(els.headMeta) els.headMeta.textContent = '盒型加载失败：' + msg;
    showBanner('error', '盒型数据加载失败：' + msg, true);
    els.c3dFallback.textContent = '等待盒型数据…';
  }
}
initApp();

// 给 3D 模块的接口
window.__BOX3D = {
  app, computeMatrices, foldProgressFor, foldStageAt, PAPERS, curPaper, surfacePaper: curPaper, basePaper, curSurface, lineInk: (side) => curPaper(side).cut, defaultParams, importDxfText, parseBaoxiaoheDxf,
  getDeco, getArtImage, panelBBox, floatLayersOf, selectFloat, selectGroup, deselectFloat: () => { selectFloat(null); clearGroupSelection(); render2D(); },
  PROC_DEFS,
  get MATERIALS(){ return MATERIALS; },
  get BOX_META(){ return BOX_META; }
};

})();


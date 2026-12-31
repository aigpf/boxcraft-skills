/* =====================================================================
 *  盒型预览 · 只读页面逻辑（原生 JS，无第三方框架）
 *  用法：preview.html?box=feiji&L=300&W=200&H=100&t=2&paper=white&view=2d
 *    box   盒型 id（默认 fanxiang，可用 id 见 box-calc-engine 的 /api/boxes）
 *    L/W/H/t/NX/SX...  可选，按盒型参数名传（大小写不敏感），不传用默认值
 *    paper 纸色：white(白卡，默认) / wlz(瓦楞) / qsnpz(浅牛皮) / ssnpz(深牛皮)
 *    view  初始视图：2d（默认）/ 3d
 *  接口地址：统一走 https://box.qianqianquege.com（本地双击与线上一致）；
 *           可用 window.__BOX_CALC_API__ 覆盖
 *  3D 渲染见 src/preview3d.js；折叠矩阵数学由本文件提供
 * ===================================================================== */
(function(){
'use strict';

const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function escapeHtml(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}

/* ------------------------------ 纸张配色（与盒型工坊一致） ------------------------------ */
const PAPERS = [
  { id: 'white', name: '白卡纸', fill: '#ffffff', cut: '#4b453d', crease: '#c17a34', roughness: 0.80 },
  { id: 'wlz', name: '瓦楞纸', fill: '#c9a87f', cut: '#5a3f24', crease: '#fff7e8', chipKey: 'wlz100', texKey: 'wlz500', edgeKey: 'wlz1', roughness: 0.94 },
  { id: 'qsnpz', name: '浅色牛皮纸', fill: '#e6c48b', cut: '#6a4a28', crease: '#fff7e8', chipKey: 'qsnpz100', texKey: 'qsnpz500', roughness: 0.94 },
  { id: 'ssnpz', name: '深色牛皮纸', fill: '#c99a63', cut: '#5a3b1f', crease: '#fff7e8', chipKey: 'ssnpz100', texKey: 'ssnpz500', roughness: 0.94 }
];

/* ------------------------------ 服务端接口客户端 ------------------------------ */
const API_BASE = (typeof window.__BOX_CALC_API__ === 'string' && window.__BOX_CALC_API__)
  ? window.__BOX_CALC_API__.replace(/\/+$/, '')
  : 'https://box.qianqianquege.com';

async function apiRequest(path, opts){
  let res;
  try {
    res = await fetch(API_BASE + path, opts);
  } catch(err){
    if(err && err.name === 'AbortError') throw err;
    throw new Error('连接不上盒型计算服务（' + (API_BASE || location.origin) + path + '）');
  }
  let json = null;
  try { json = await res.json(); } catch(_){ /* ignore */ }
  if(!res.ok || !json || json.ok === false){
    const rawErr = json && json.error;
    const info = (rawErr && typeof rawErr === 'object')
      ? rawErr
      : { code: 'HTTP_' + res.status, message: (typeof rawErr === 'string' && rawErr) || res.statusText || ('请求失败（' + res.status + '）') };
    const e = new Error(info.message || '请求失败');
    e.code = info.code; e.status = res.status;
    throw e;
  }
  return json.data;
}

/* ------------------------------ 折叠进度数学（与盒型工坊同一套算法） ------------------------------ */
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
  const active = plan.stages.filter(st => p >= st.from - 1e-6 && p <= st.to + 1e-6);
  const st = active.length ? active.reduce((a, b) => (b.from > a.from ? b : a))
                           : plan.stages.find(s => p < s.to) || plan.stages[plan.stages.length - 1];
  return { index: st.index, total, name: st.name, key: st.key };
}
function computeMatrices(model, p, THREE){
  const M4 = THREE.Matrix4, V3 = THREE.Vector3;
  const out = {};
  const rootMat = {};

  if(model.roots.includes('lidTop') && model.roots.includes('baseBottom')){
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
  } else if(model.roots.includes('sBottom')){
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

  if(model.roots.includes('tFront')){
    const W = model.vals.W, th = clamp(model.vals.H, 1, 2 * W * 0.95);
    const beta = Math.asin(clamp(th / (2 * W), 0.001, 0.95));
    const rot = -Math.PI / 2 - beta;
    const A = new V3(0, -W, 0);
    const G = new M4().makeTranslation(0, 0, W * Math.cos(beta))
      .multiply(new M4().makeTranslation(A.x, A.y, A.z))
      .multiply(new M4().makeRotationX(rot))
      .multiply(new M4().makeTranslation(-A.x, -A.y, -A.z));
    for(const k in out){ if(out[k]) out[k] = new M4().multiplyMatrices(G, out[k]); }
  }

  if(model.roots.includes('r0')){
    const G = new M4().makeTranslation(0, 0, model.vals.H).multiply(new M4().makeRotationX(-Math.PI / 2));
    for(const k in out){ if(out[k]) out[k] = new M4().multiplyMatrices(G, out[k]); }
  }
  return out;
}

/* ------------------------------ 页面状态 ------------------------------ */
const state = {
  config: null, meta: null, model: null,
  paper: PAPERS[0], view: '2d',
  externalSurface: null,    // 工作台弹窗同步进来的 surface（来自 postMessage）
  finish: ['none', 'gloss', 'matte', 'varnish'].indexOf(window.__BXH_FINISH__) >= 0 ? window.__BXH_FINISH__ : 'none',  // 表面处理：无效果 / 光膜 / 哑膜 / 光油
  apiBoxes: null,
  showAnno: true,
  side: 'front',          // 2D 显示面：front 正面（外表面）/ back 背面（内表面，整张水平翻转）
  // 2D 视图：cx/cy 为画面中心（mm），w 为视窗宽度（mm），fitW 为「适应窗口」时的宽度，用于算缩放百分比
  view2d: { cx: 0, cy: 0, w: 500, fitW: 500, fitted: true, lastW: 900, lastH: 700 }
};
let foldP = 1;
let foldAnim = null, foldRaf = 0;

const els = {};
['pvTitle','pvSub','pvSpec','tab2d','tab3d','pvMeta','view2d','view3d','stage','cv3d','c3dFallback',
 'pvLoading','pvError','foldRange','foldVal','btnFoldPlay','btnFoldPause','btnPvFit','btnPvZoomOut','btnPvZoomIn','chkPvAnno',
 'btnPvSideFront','btnPvSideBack'].forEach(id => { els[id] = document.getElementById(id); });

function surfaceOfSide(side){
  const cfg = window.__BXH_SURFACES__ || window.__BXH_SURFACE__;
  return window.BoxSurfaces ? window.BoxSurfaces.surfaceOf(cfg, side || state.side) : ((cfg && cfg[side || 'front']) || { mode: 'none' });
}
function paperBase(){
  return PAPERS.find(x => x.id === (state.config ? state.config.paperId : 'white')) || PAPERS[0];
}
function paperOf(id, side){
  const p = PAPERS.find(x => x.id === id) || PAPERS[0];
  return window.BoxSurfaces ? window.BoxSurfaces.patchPaper(p, surfaceOfSide(side)) : p;
}

/* ------------------------------ URL 参数解析 ------------------------------ */
function editDist(a, b){
  const s = String(a || ''), t = String(b || '');
  const dp = Array.from({ length: s.length + 1 }, (_, i) => [i].concat(new Array(t.length).fill(0)));
  for (let j = 0; j <= t.length; j++) dp[0][j] = j;
  for (let i = 1; i <= s.length; i++) for (let j = 1; j <= t.length; j++)
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
  return dp[s.length][t.length];
}
function nearestBoxDef(want, boxes){
  const w = String(want || '').toLowerCase();
  if (w.length < 6) return null;
  let best = null, bd = 99;
  for (const b of boxes || []){
    const d = editDist(w, String(b.id || '').toLowerCase());
    if (d < bd){ bd = d; best = b; }
  }
  return bd <= 2 ? best : null;
}
function pvNotice(text){
  let el = document.getElementById('pvNotice');
  if(!el){
    el = document.createElement('div');
    el.id = 'pvNotice';
    el.style.cssText = 'position:fixed;left:50%;top:72px;transform:translateX(-50%);z-index:99;' +
      'background:#fff6e9;border:1px solid #e9cba8;color:#8c4a1e;padding:8px 14px;border-radius:8px;' +
      'font-size:12px;box-shadow:0 4px 14px rgba(0,0,0,.08);max-width:90vw;';
    document.body.appendChild(el);
  }
  el.textContent = text;
  clearTimeout(el._t);
  el._t = setTimeout(() => { if(el.parentNode) el.parentNode.removeChild(el); }, 15000);
}
function readUrlConfig(){
  const q = new URLSearchParams(location.search);
  const getCI = name => {
    for(const k of q.keys()){ if(k.toLowerCase() === name) { const v = q.get(k); if(v != null && v.trim() !== '') return v.trim(); } }
    return '';
  };
  const box = getCI('box') || '';
  const paperId = (getCI('paper') || 'white').toLowerCase();
  const view = getCI('view').toLowerCase() === '3d' ? '3d' : '2d';
  return { box, paperId, view, query: q };
}
// URL 里除保留字段外，按盒型参数名（大小写不敏感）收集覆写值；只读页面不接受非法数字
function collectParams(query, def){
  const reserved = { box: 1, paper: 1, view: 1 };
  const out = {};
  for(const k of new Set(query.keys())){
    const lk = k.toLowerCase();
    if(reserved[lk]) continue;
    let real = null;
    if(def.params[k]) real = k;
    else { for(const pk in def.params){ if(pk.toLowerCase() === lk){ real = pk; break; } } }
    if(!real) continue;
    const raw = query.get(k);
    if(raw == null || raw.trim() === '') continue;
    const num = Number(raw);
    if(Number.isFinite(num)) out[real] = num;
  }
  return out;
}

/* ------------------------------ 2D 刀版渲染（纯 SVG，支持自由缩放 / 拖动） ------------------------------ */
function ptsStr(pts){ let s = ''; for(const q of pts) s += q[0].toFixed(2) + ',' + q[1].toFixed(2) + ' '; return s; }
function segPath(segs){ let d = ''; for(const e of segs) d += 'M' + e[0].toFixed(2) + ' ' + e[1].toFixed(2) + 'L' + e[2].toFixed(2) + ' ' + e[3].toFixed(2); return d; }
// 折线端点吸附 + 显式定长虚线，避免拐角碎线与抗锯齿灰边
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
// 剔除与折线共线重叠的切线实线（含部分重叠、含折线微倾 / 端点吸附偏差），虚线空隙不再透出灰底细线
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

function measure2D(){
  const r = els.stage.getBoundingClientRect();
  const v = state.view2d;
  let W = r.width, H = r.height;
  if(W > 2 && H > 2){ v.lastW = W; v.lastH = H; }
  else { W = v.lastW; H = v.lastH; }
  return { W: Math.max(50, W), H: Math.max(50, H) };
}

// 平移只改变 viewBox：所有几何与纹理都在模型坐标系里，无需重建 SVG
function applyViewBox(){
  const { W, H } = measure2D();
  const v = state.view2d;
  const k = v.w / W, vh = k * H;
  const vx = v.cx - v.w / 2, vy = v.cy - vh / 2;
  els.stage.setAttribute('viewBox', [vx, vy, v.w, vh].map(n => (+n.toFixed(3))).join(' '));
}
function render2D(){
  const m = state.model; if(!m) return;
  const paper = state.paper;
  const { W, H } = measure2D();
  const v = state.view2d;
  const k = v.w / W;                       // mm / px：线宽、字号都按屏幕像素换算，缩放时视觉粗细不变
  const svg = els.stage;
  applyViewBox();
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  const f = n => (+n).toFixed(2);
  const fill = paper.fill, cut = paper.cut, cre = paper.crease, holeBg = '#edeae3';
  const pvLegend = document.querySelector('.pv-legend');
  if(pvLegend){
    pvLegend.style.setProperty('--ink-line', '#000000');
    pvLegend.classList.remove('ink-white');
  }
  const SU = window.BoxSurfaces, SF = surfaceOfSide(state.side);
  // texture / image 两种纸面都要用平铺 pattern 填充，不能只判断 texture
  // （否则上传的图片纹理会生成 pattern 却用纯色填充，弹窗 2D 看不到贴图）
  const panelFill = (SU && SF && (SF.mode === 'texture' || SF.mode === 'image'))
    ? 'url(#bxhSurfacePattern)' : fill;
  const patternDef = SU ? SU.patternSvg(SF) : '';
  const off = 17 * k, fs = 11.5 * k, lw = 0.6 * k;
  const bb = m.bbox;
  const back = state.side === 'back';
  const sx = bb.x0 + bb.x1;                // 看背面：整张纸绕竖直中线水平翻转（x' = sx - x）
  // 几何部分（面板 / 挖空 / 切线 / 压痕线）
  let geo = '';
  geo += '<g stroke-linejoin="round">';
  for(const p of m.panels){
    geo += '<polygon points="' + ptsStr(p.pts) + '" fill="' + panelFill + '" stroke="' + fill + '" stroke-width="' + f(0.6 * k) + '"/>';
  }
  geo += '</g>';
  for(const h of m.holes){
    geo += '<polygon points="' + ptsStr(h.pts) + '" fill="' + holeBg + '" stroke="' + cut + '" stroke-width="' + f(0.6 * k) + '" stroke-linejoin="round"/>';
  }
  geo += '<path d="' + segPath(m.cutSegs) + '" fill="none" stroke="' + cut + '" stroke-width="' + f(0.6 * k) + '" stroke-linecap="butt" stroke-linejoin="round"/>';
  const creaseBase = (SU && SF && (SF.mode === 'texture' || SF.mode === 'image')) ? '' : fill;
  const crSegs = snapCreaseSegs(m.creaseSegs);
  if(creaseBase) geo += '<path d="' + segPath(crSegs) + '" fill="none" stroke="' + creaseBase + '" stroke-width="' + f(2 * k) + '" stroke-linecap="butt"/>';
  geo += '<path d="' + segPath(creaseDashSegs(crSegs, 8 * k, 6 * k)) + '" fill="none" stroke="' + cre + '" stroke-width="' + f(1 * k) + '" stroke-linecap="butt" opacity="0.95"/>';
  let out = patternDef + (back ? ('<g transform="translate(' + f(sx) + ' 0) scale(-1 1)">' + geo + '</g>') : geo);
  // 标注（面板名 + 展开尺寸），文字保持正向可读；背面时面板名位置跟着面板翻转
  if(state.showAnno){
    out += '<g font-family="\'Noto Sans SC\',\'PingFang SC\',\'Microsoft YaHei\',sans-serif" fill="' + cut + '" opacity="0.68">';
    /* 画布不显示各面名称（面名标签已隐藏，展开尺寸标注保留） */
    const yT = bb.y0 - off, xm = (bb.x0 + bb.x1) / 2;
    out += '<path d="M' + f(bb.x0) + ' ' + f(yT) + 'H' + f(bb.x1) + 'M' + f(bb.x0) + ' ' + f(yT - 4 * k) + 'V' + f(yT + 4 * k) + 'M' + f(bb.x1) + ' ' + f(yT - 4 * k) + 'V' + f(yT + 4 * k) + '" stroke="' + cut + '" stroke-width="' + f(lw) + '" fill="none" opacity="0.55"/>';
    out += '<text x="' + f(xm) + '" y="' + f(yT - 9 * k) + '" font-size="' + f(fs) + '" font-weight="600" fill="#5a5147" text-anchor="middle" paint-order="stroke" stroke="#edeae3" stroke-width="' + f(4 * k) + '" stroke-linejoin="round">展开宽 ' + Math.round(bb.w) + ' mm</text>';
    const xL = bb.x0 - off, ym = (bb.y0 + bb.y1) / 2;
    out += '<path d="M' + f(xL) + ' ' + f(bb.y0) + 'V' + f(bb.y1) + 'M' + f(xL - 4 * k) + ' ' + f(bb.y0) + 'H' + f(xL + 4 * k) + 'M' + f(xL - 4 * k) + ' ' + f(bb.y1) + 'H' + f(xL + 4 * k) + '" stroke="' + cut + '" stroke-width="' + f(lw) + '" fill="none" opacity="0.55"/>';
    out += '<text x="' + f(xL - 9 * k) + '" y="' + f(ym) + '" font-size="' + f(fs) + '" font-weight="600" fill="#5a5147" text-anchor="middle" transform="rotate(-90 ' + f(xL - 9 * k) + ' ' + f(ym) + ')" paint-order="stroke" stroke="#edeae3" stroke-width="' + f(4 * k) + '" stroke-linejoin="round">展开高 ' + Math.round(bb.h) + ' mm</text>';
    out += '</g>';
  }
  svg.innerHTML = out;
  updateZoomUI();
}

/* ------------------------------ 2D 缩放 / 拖动 ------------------------------ */
function updateZoomUI(){
  const v = state.view2d;
  const val = document.getElementById('pvZoomVal');
  if(!val) return;
  const pct = v.w > 0 ? Math.round(v.fitW / v.w * 100) : 100;
  val.textContent = pct + '%';
}
function syncZoomChip(){
  const f = document.getElementById('pvZoomFloat');
  if(f) f.style.display = (state.view === '3d') ? 'none' : '';
  updateZoomUI();
}
function setSide(side){
  state.side = (side === 'back') ? 'back' : 'front';
  if(els.btnPvSideFront){
    const isFront = state.side === 'front';
    els.btnPvSideFront.classList.toggle('active', isFront);
    els.btnPvSideBack.classList.toggle('active', !isFront);
    els.btnPvSideFront.setAttribute('aria-pressed', String(isFront));
    els.btnPvSideBack.setAttribute('aria-pressed', String(!isFront));
  }
  if(state.config) state.paper = paperOf(state.config.paperId);
  render2D();
  window.dispatchEvent(new CustomEvent('pv:surface', { detail: { surface: surfaceOfSide(state.side), paper: paperBase(), side: state.side, finish: state.finish } }));
}
function fitView(){
  const m = state.model; if(!m) return;
  const bb = m.bbox, v = state.view2d;
  const { W, H } = measure2D();
  v.cx = (bb.x0 + bb.x1) / 2;
  v.cy = (bb.y0 + bb.y1) / 2;
  // 四周留白约 110mm，并按画布宽高比补足需要看到的宽度
  const needW = Math.max((bb.w + 110) * 1.1, (bb.h + 110) * 1.1 * W / H);
  v.w = needW;
  v.fitW = needW;
  v.fitted = true;
  render2D();
}
function zoomAt(clientX, clientY, factor, skipRender){
  const m = state.model; if(!m) return;
  const r = els.stage.getBoundingClientRect();
  if(r.width < 2 || r.height < 2) return;
  const W = r.width, H = r.height;
  const v = state.view2d;
  const px = clientX - r.left, py = clientY - r.top;
  const k = v.w / W;
  const mx = v.cx + (px - W / 2) * k;       // 鼠标指向的模型坐标，缩放后保持不动
  const my = v.cy + (py - H / 2) * k;
  const minW = 45, maxW = Math.max(6000, m.bbox.w * 4 + 400);
  const nw = clamp(v.w / factor, minW, maxW);
  const k2 = nw / W;
  v.cx = mx - (px - W / 2) * k2;
  v.cy = my - (py - H / 2) * k2;
  v.w = nw;
  v.fitted = false;
  if(!skipRender) render2D();
}

/* ------------------------------ 顶部信息 ------------------------------ */
function renderMeta(){
  const m = state.model; if(!m) return;
  const v = m.params, p = state.paper;
  if(els.pvSpec) els.pvSpec.textContent =
    '展开 ' + Math.round(m.bbox.w) + ' × ' + Math.round(m.bbox.h) + ' mm · ' +
    '成型 ' + v.L + ' × ' + v.W + ' × ' + v.H + ' mm · ' +
    (+v.t).toFixed(1) + ' mm · ' + p.name;
  syncZoomChip();
}

/* ------------------------------ 导出（仅 PC 端显示按钮） ------------------------------ */
function download(name, text, type){
  const blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 600);
}
function fileBase(){
  const v = state.params || {}, def = state.meta;
  return (def ? def.name : '盒型') + '_' + v.L + 'x' + v.W + 'x' + v.H;
}
function hexToRgb01(hex){
  const mm = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if(!mm) return null;
  const n = parseInt(mm[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
/* ------------------------------ 导出：SVG / DXF（纯结构） ------------------------------ */
// 纯结构 SVG：只有切线、压痕线、挖孔轮廓，矢量无纸色、无文字
function buildSvgText(){
  const m = state.model, def = state.meta;
  if(!m) return '';
  const bb = m.bbox, pad = 3;
  const vx = bb.x0 - pad, vy = bb.y0 - pad, vw = bb.w + pad * 2, vh = bb.h + pad * 2;
  const f = n => (+n).toFixed(2);
  let s = '<?xml version="1.0" encoding="UTF-8"?>\n';
  s += '<svg xmlns="http://www.w3.org/2000/svg" width="' + f(vw) + 'mm" height="' + f(vh) + 'mm" viewBox="' + f(vx) + ' ' + f(vy) + ' ' + f(vw) + ' ' + f(vh) + '">\n';
  s += '<title>' + escapeHtml((def ? def.name : '盒型') + ' 结构刀版（单位 mm）') + '</title>\n';
  s += '<g id="cut" fill="none" stroke="#d32f2f" stroke-width="0.35" stroke-linecap="round" stroke-linejoin="round">\n';
  s += '<path d="' + segPath(m.cutSegs) + '"/>\n';
  for(const h of m.holes) s += '<polygon points="' + ptsStr(h.pts) + '"/>\n';
  s += '</g>\n';
  s += '<g id="crease" fill="none" stroke="#1976d2" stroke-width="0.35" stroke-dasharray="2.6 1.8" stroke-linecap="round">\n';
  s += '<path d="' + segPath(m.creaseSegs) + '"/>\n</g>\n</svg>\n';
  return s;
}
// 纯结构 DXF：CUT / CREASE 两个图层，单位 mm
function buildDxfText(){
  const m = state.model; if(!m) return '';
  const bb = m.bbox, r = n => (+n).toFixed(3);
  const fy = y => bb.y1 - y;
  const lines = [];
  const ln = (x1, y1, x2, y2, layer) => {
    lines.push('0\nLINE\n8\n' + layer + '\n10\n' + r(x1) + '\n20\n' + r(fy(y1)) + '\n30\n0.0\n11\n' + r(x2) + '\n21\n' + r(fy(y2)) + '\n31\n0.0');
  };
  for(const e of m.cutSegs) ln(e[0], e[1], e[2], e[3], 'CUT');
  for(const h of m.holes){ const p = h.pts; for(let i = 0; i < p.length; i++){ const a = p[i], b = p[(i + 1) % p.length]; ln(a[0], a[1], b[0], b[1], 'CUT'); } }
  for(const e of m.creaseSegs) ln(e[0], e[1], e[2], e[3], 'CREASE');
  const dxf =
    '0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n' +
    '0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n70\n2\n' +
    '0\nLAYER\n2\nCUT\n70\n0\n62\n1\n6\nCONTINUOUS\n' +
    '0\nLAYER\n2\nCREASE\n70\n0\n62\n5\n6\nCONTINUOUS\n' +
    '0\nENDTAB\n0\nENDSEC\n' +
    '0\nSECTION\n2\nENTITIES\n' + lines.join('\n') + '\n0\nENDSEC\n0\nEOF\n';
  return dxf;
}

/* ------------------------------ 导出：PDF / AI（自写矢量 PDF 生成器，带图层） ------------------------------ */
const PDF_K = 72 / 25.4;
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
// 组装 PDF：每层用可选内容组（OCG）包起来，Acrobat / Illustrator 里可按图层开关
function assemblePdf(pageW, pageH, layers, useFonts){
  const L = layers.length;
  const ocgIds = layers.map((_, i) => 5 + i);
  const firstFontId = 5 + L;
  const content = layers.map((ly, i) => '/OC /MC' + i + ' BDC\n' + ly.ops + '\nEMC').join('\n');
  let catalog = '<< /Type /Catalog /Pages 2 0 R';
  if(L){
    const refs = ocgIds.map(n => n + ' 0 R').join(' ');
    catalog += ' /OCProperties << /OCGs [' + refs + '] /D << /Order [' + refs + '] /ON [' + refs + '] >> >>';
  }
  catalog += ' >>';
  let res = '/ProcSet [/PDF /Text] ';
  if(L) res += '/Properties << ' + layers.map((_, i) => '/MC' + i + ' ' + (5 + i) + ' 0 R').join(' ') + ' >> ';
  if(useFonts) res += '/Font << /F1 ' + firstFontId + ' 0 R /F2 ' + (firstFontId + 1) + ' 0 R >> ';
  const pw = pageW.toFixed(3), ph = pageH.toFixed(3);
  const objs = [
    catalog,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pw + ' ' + ph + '] /Resources << ' + res + '>> /Contents 4 0 R >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream'
  ];
  for(let i = 0; i < L; i++){
    objs.push('<< /Type /OCG /Name ' + pdfStr(layers[i].name) + ' >>');
  }
  if(useFonts){
    objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    objs.push('<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [' + (firstFontId + 2) + ' 0 R] >>');
    objs.push('<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /FontDescriptor ' + (firstFontId + 3) + ' 0 R /DW 1000 >>');
    objs.push('<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>');
  }
  let pdf = '%PDF-1.5\n%----\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(pdf.length); pdf += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
  const xref = pdf.length;
  pdf += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n';
  for(const off of offs) pdf += String(off).padStart(10, '0') + ' 00000 n \n';
  pdf += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return pdf;
}

// 结构 PDF / AI 共用：只有切线 + 压痕线（+ 挖孔轮廓），两条 OCG 图层，1:1 毫米坐标
function buildStructPdf(m){
  const bb = m.bbox, pad = 5;
  const vx = bb.x0 - pad, vy = bb.y0 - pad, vw = bb.w + pad * 2, vh = bb.h + pad * 2;
  const K = PDF_K;
  const X = x => ((x - vx) * K).toFixed(3);
  const Y = y => ((vy + vh - y) * K).toFixed(3);
  const lw = (0.35 * K).toFixed(2);
  const line = e => X(e[0]) + ' ' + Y(e[1]) + ' m ' + X(e[2]) + ' ' + Y(e[3]) + ' l S';
  const poly = pts => {
    let s = X(pts[0][0]) + ' ' + Y(pts[0][1]) + ' m';
    for(let i = 1; i < pts.length; i++) s += ' ' + X(pts[i][0]) + ' ' + Y(pts[i][1]) + ' l';
    return s + ' h S';
  };
  let cut = '0.827 0.184 0.184 RG\n' + lw + ' w\n1 J 1 j\n[] 0 d\n';
  for(const e of m.cutSegs) cut += line(e) + '\n';
  for(const h of m.holes) cut += poly(h.pts) + '\n';
  let crease = '0.098 0.463 0.824 RG\n' + lw + ' w\n1 J 1 j\n[' + (2.6 * K).toFixed(2) + ' ' + (1.8 * K).toFixed(2) + '] 0 d\n';
  for(const e of m.creaseSegs) crease += line(e) + '\n';
  const layers = [
    { name: '切线 CUT', ops: cut },
    { name: '压痕线 CREASE', ops: crease }
  ];
  return assemblePdf(vw * K, vh * K, layers, false);
}
// 印刷 PDF：1:1 打印参考图 —— 纸色面板 + 挖空 + 切线 / 压痕线 + 面板名 + 顶部尺寸信息
function buildPrintPdf(m){
  const def = state.meta || {}, paper = state.paper;
  const v = m.params || state.params || {};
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

  // 1) 纸面底色（含挖空白）
  const paperRgb = hexToRgb01(paper.fill) || [0.965, 0.918, 0.839];
  let paperOps = paperRgb.map(x => f3(x)).join(' ') + ' rg\n';
  for(const p of m.panels) paperOps += pathPts(p.pts) + ' h f\n';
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
  const info1 = def.name + '  |  ' + v.L + ' × ' + v.W + ' × ' + v.H + ' mm  |  纸厚 ' + (+v.t).toFixed(1) + ' mm  |  ' + paper.name + '  |  展开 ' + Math.round(bb.w) + ' × ' + Math.round(bb.h) + ' mm  |  1:1';
  const info2 = '红实线 = 切线    蓝虚线 = 压痕线    单位 mm    印刷参考图（仅作外观 / 对位参考，裁切以结构文件为准）';
  annoOps += pdfTextCmd(X(vx + 4), Y(vy + 6.2), 10, info1, [0.23, 0.2, 0.17], false) + '\n';
  annoOps += pdfTextCmd(X(vx + 4), Y(vy + 12.2), 8, info2, [0.45, 0.42, 0.38], false) + '\n';

  const layers = [
    { name: '纸面', ops: paperOps },
    { name: '切线 CUT', ops: cutOps },
    { name: '压痕线 CREASE', ops: creaseOps },
    { name: '标注', ops: annoOps }
  ];
  return assemblePdf(vw * K, vh * K, layers, true);
}
// 统一出口：按类型生成导出文件内容
//   svg / dxf        纯结构（切线 + 压痕线 + 挖孔）
//   ai               纯结构 .ai（PDF 兼容，切线 / 压痕线分层，Illustrator 可直接打开继续设计）
//   pdf-struct       纯结构 PDF（无纸色、无文字）
//   pdf-print        印刷 PDF（1:1 打印参考图：纸色面板 + 切线压痕 + 面板名 + 尺寸信息）
function buildExport(kind){
  const m = state.model; if(!m) return null;
  const base = fileBase();
  if(kind === 'svg')        return { name: base + '_结构.svg', mime: 'image/svg+xml;charset=utf-8', content: buildSvgText() };
  if(kind === 'dxf')        return { name: base + '_结构.dxf', mime: 'application/dxf', content: buildDxfText() };
  if(kind === 'ai')         return { name: base + '_结构.ai', mime: 'application/illustrator', content: buildStructPdf(m) };
  if(kind === 'pdf-struct') return { name: base + '_结构.pdf', mime: 'application/pdf', content: buildStructPdf(m) };
  if(kind === 'pdf-print')  return { name: base + '_印刷.pdf', mime: 'application/pdf', content: buildPrintPdf(m) };
  return null;
}

/* ------------------------------ 视图切换 / 设备判断 ------------------------------ */
function setFoldP(p, silent){
  foldP = clamp(p, 0, 1);
  els.foldRange.value = Math.round(foldP * 100);
  els.foldVal.textContent = Math.round(foldP * 100) + '%';
  if(!silent) window.dispatchEvent(new CustomEvent('pv:folding', { detail: { p: foldP } }));
}
function syncFoldButtons(){
  const playing = !!foldAnim;
  if(els.btnFoldPlay) els.btnFoldPlay.disabled = playing || !state.model;
  if(els.btnFoldPause) els.btnFoldPause.disabled = !playing;
}
function stopFoldAnim(){
  foldAnim = null;
  if(foldRaf){ cancelAnimationFrame(foldRaf); foldRaf = 0; }
  syncFoldButtons();
}
function stepFoldAnim(now){
  foldRaf = 0;
  if(!foldAnim) return;
  const u = clamp((now - foldAnim.t0) / foldAnim.dur, 0, 1);
  // 总进度按时间线性推进；每个折叠步骤的起止时间已在折痕计划里单独排好
  setFoldP(foldAnim.from + (foldAnim.to - foldAnim.from) * u);
  if(u >= 1){ foldAnim = null; syncFoldButtons(); return; }
  foldRaf = requestAnimationFrame(stepFoldAnim);
}
// 默认合拢展示；播放统一为「从合拢(1)往展开(0)」打开
function playFoldAnim(){
  if(!state.model || foldAnim) return;
  setFoldP(1);
  const fp = state.model.foldPlan;
  const dur = (fp && fp.durationMs > 0) ? fp.durationMs
    : Math.min(9000, Math.max(3000, 1800 + ((fp && fp.stages && fp.stages.length) || 3) * 850));
  foldAnim = { from: 1, to: 0, t0: performance.now(), dur };
  syncFoldButtons();
  if(!foldRaf) foldRaf = requestAnimationFrame(stepFoldAnim);
}
function setView(v, silent){
  state.view = (v === '3d') ? '3d' : '2d';
  const is3d = state.view === '3d';
  if(!is3d) stopFoldAnim();
  els.tab2d.classList.toggle('active', !is3d);
  els.tab3d.classList.toggle('active', is3d);
  els.tab2d.setAttribute('aria-selected', String(!is3d));
  els.tab3d.setAttribute('aria-selected', String(is3d));
  els.view2d.classList.toggle('active', !is3d);
  els.view3d.classList.toggle('active', is3d);
  els.view2d.setAttribute('aria-hidden', String(is3d));
  els.view3d.setAttribute('aria-hidden', String(!is3d));
  syncZoomChip();
  if(!is3d && state.model && !silent){
    // 切回 2D：隐藏时画布量不到真实尺寸，显示后按当前缩放状态重画一次（适应状态则重新适应）
    if(state.view2d.fitted) fitView(); else render2D();
  }
  if(!silent){
    try {
      const u = new URL(location.href);
      if(is3d) u.searchParams.set('view', '3d'); else u.searchParams.delete('view');
      history.replaceState(null, '', u.toString());
    } catch(_){ /* file:// 下个别浏览器不允许改地址，忽略 */ }
    window.dispatchEvent(new CustomEvent('pv:view', { detail: { view: state.view } }));
  }
}
const pcQuery = window.matchMedia('(min-width: 1025px) and (hover: hover) and (pointer: fine)');
function applyDeviceClass(){
  const ua = navigator.userAgent || '';
  const padOrPhone = /iPad|iPhone|iPod|Android|Mobile|Tablet/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  document.body.classList.toggle('is-pc', pcQuery.matches && !padOrPhone);
}

/* ------------------------------ 启动加载 ------------------------------ */
function homeUrl(){
  return 'https://box.qianqianquege.com/';
}
const homeLink = document.getElementById('brandHome');
if(homeLink) homeLink.href = homeUrl();
async function load(){
  stopFoldAnim();
  state.config = readUrlConfig();
  state.paper = paperOf(state.config.paperId);
  // 工作台弹窗可能已提前传入 surface（message 早于 load 完成）：此时重新套用，保证 2D/3D 一致
  if(state.externalSurface){
    window.__BXH_SURFACES__ = state.externalSurface;
    window.__BXH_SURFACE__ = state.externalSurface.front;
    state.paper = paperOf(state.config.paperId);
  }
  setView(state.config.view, true);
  applyDeviceClass();
  els.pvLoading.hidden = false;
  els.pvError.hidden = true;
  try {
    let meta = await apiRequest('/api/boxes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    // 服务端受限环境下可能只返回少量抽样、甚至缺 boxes 字段；用构建期内联清单兜底并合并
    const baked = (window.__BXH_DATA__ && window.__BXH_DATA__.boxes)
      || (window.__BXH_LIB_META__ && window.__BXH_LIB_META__.boxes) || [];
    if(!meta || !Array.isArray(meta.boxes) || meta.boxes.length < 50){
      const got = (meta && Array.isArray(meta.boxes)) ? meta.boxes : [];
      const base = baked.length ? baked : got;
      const byId = new Map(base.filter(b => b && b.id).map(b => [b.id, b]));
      // 抽样项的 sampleSize 是随机值，只允许补入全量清单里没有的 id，不得覆盖
      for(const b of got) if(b && b.id && !byId.has(b.id)) byId.set(b.id, b);
      meta = Object.assign({}, meta || {}, { boxes: [...byId.values()] });
    }
    state.apiBoxes = meta;
    const wantId = state.config.box.toLowerCase();
    let def = meta.boxes.find(b => b.id && b.id.toLowerCase() === wantId);
    if(!def){
      // 容错：链接 / design.json 中盒型 id 漏字（如 bk-9ab70b5 → bk-b9ab70b5）时自动就近纠正并提示
      const near = nearestBoxDef(wantId, meta.boxes);
      if(near){
        def = near;
        pvNotice('盒型 ID 已自动修正：' + state.config.box + ' → ' + def.id + '（' + (def.name || '盒型') + '）');
      }
    }
    if(!def){
      throw new Error('没有找到盒型「' + state.config.box + '」。box 参数须为 bk- 加 8 位十六进制；可用参数：' + meta.boxes.map(b => b.id).join('、'));
    }
    const overrides = collectParams(state.config.query, def);
    const data = await apiRequest('/api/dieline', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ box: def.id, params: overrides })
    });
    const byId = {};
    for(const p of data.panels) byId[p.id] = p;
    data.byId = byId;
    // 轻量对齐 v2 生产数据的真实折角与阶段时序（失败时沿用 v1 默认 90°）
    try {
      const sp = data.params || {};
      const v2 = await apiRequest('/api/v2/dieline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: def.id, L: sp.L, W: sp.W, H: sp.H, t: sp.t })
      });
      if(v2 && v2.fold && window.__BXH__ && window.__BXH__.attachFoldAnim){
        window.__BXH__.attachFoldAnim(data, v2.fold);
      }
    } catch(_){}
    stripCreaseCuts(data);
    data.def = def;
    state.meta = def;
    state.model = data;
    state.params = data.params || {};
    document.title = '盒子工坊-' + def.name + ' · 盒型预览';
    els.pvTitle.textContent = '盒子工坊-' + def.name;
    if(els.pvSub){ els.pvSub.textContent = ''; els.pvSub.hidden = true; }
    const subDot = document.querySelector('.pv-subline .pv-sep-dot');
    if(subDot) subDot.hidden = true;
    renderMeta();
    fitView();
    els.pvLoading.hidden = true;
    setFoldP(foldP, true);
    syncFoldButtons();
    window.dispatchEvent(new CustomEvent('pv:model', { detail: { model: data } }));
  } catch(err){
    els.pvLoading.hidden = true;
    els.pvError.hidden = false;
    const msg = (err && err.message) ? err.message : String(err);
    els.pvError.innerHTML = '<div class="pv-error-card"><h2>无法显示这个盒型</h2><p>' + escapeHtml(msg) + '</p>' +
      '<p class="pv-error-tip">请检查链接里的参数是否正确；同时确认网络连接正常（刀版由 box.qianqianquege.com 计算）。</p></div>';
    if(els.pvSub){ els.pvSub.textContent = '加载失败'; els.pvSub.hidden = false; }
    const subDotErr = document.querySelector('.pv-subline .pv-sep-dot');
    if(subDotErr) subDotErr.hidden = true;
  }
}

/* ------------------------------ 事件绑定 ------------------------------ */
els.tab2d.addEventListener('click', () => setView('2d'));
els.tab3d.addEventListener('click', () => setView('3d'));
els.foldRange.addEventListener('input', () => {
  stopFoldAnim();
  setFoldP(parseFloat(els.foldRange.value) / 100);
});
els.btnFoldPlay.addEventListener('click', playFoldAnim);
els.btnFoldPause.addEventListener('click', stopFoldAnim);

/* 2D 画布：拖动平移 / 滚轮缩放 / 双指缩放 / 双击适应 / 工具栏按钮 */
const pointers2D = new Map();
let panState = null, pinchState = null;
const hyp = (a, b) => Math.sqrt(a * a + b * b);
function panBy(dxPx, dyPx){
  const r = els.stage.getBoundingClientRect();
  if(r.width < 2) return;
  const v = state.view2d;
  const k = v.w / r.width;
  v.cx -= dxPx * k;
  v.cy -= dyPx * k;
  v.fitted = false;
}
function twoPointers2D(){
  const arr = [...pointers2D.values()];
  return [arr[0], arr[1]];
}
els.stage.addEventListener('pointerdown', e => {
  if(e.pointerType === 'mouse' && e.button !== 0) return;
  pointers2D.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { els.stage.setPointerCapture(e.pointerId); } catch(_){}
  if(pointers2D.size === 1){
    panState = { x: e.clientX, y: e.clientY };
    pinchState = null;
    els.stage.classList.add('dragging');
  } else if(pointers2D.size === 2){
    const [a, b] = twoPointers2D();
    pinchState = { dist: Math.max(1, hyp(b.x - a.x, b.y - a.y)), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    panState = null;
  }
});
let viewRaf = 0, viewNeedsFull = false;
const flushView = () => {
  viewRaf = 0;
  if(viewNeedsFull){ viewNeedsFull = false; render2D(); }
  else applyViewBox();
};
const scheduleView = full => {
  viewNeedsFull = viewNeedsFull || !!full;
  if(!viewRaf) viewRaf = requestAnimationFrame(flushView);
};
els.stage.addEventListener('pointermove', e => {
  if(!pointers2D.has(e.pointerId)) return;
  pointers2D.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if(pointers2D.size >= 2 && pinchState){
    const [a, b] = twoPointers2D();
    const dist = Math.max(1, hyp(b.x - a.x, b.y - a.y));
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    const ratio = dist / pinchState.dist;
    if(Math.abs(ratio - 1) > 1e-4 || Math.abs(cx - pinchState.cx) > 0.5 || Math.abs(cy - pinchState.cy) > 0.5){
      if(Math.abs(ratio - 1) > 1e-4) zoomAt(cx, cy, ratio, true);
      panBy(cx - pinchState.cx, cy - pinchState.cy);
      pinchState = { dist, cx, cy };
      scheduleView(Math.abs(ratio - 1) > 1e-4);
    }
    return;
  }
  if(!panState) return;
  const dx = e.clientX - panState.x, dy = e.clientY - panState.y;
  if(dx === 0 && dy === 0) return;
  panState = { x: e.clientX, y: e.clientY };
  panBy(dx, dy);
  scheduleView(false);
});
function endPointer2D(e){
  if(viewRaf){ cancelAnimationFrame(viewRaf); flushView(); }
  if(!pointers2D.has(e.pointerId)) return;
  pointers2D.delete(e.pointerId);
  if(pointers2D.size === 1){
    const p = [...pointers2D.values()][0];
    panState = { x: p.x, y: p.y };
    pinchState = null;
  } else if(pointers2D.size === 0){
    panState = null; pinchState = null;
    els.stage.classList.remove('dragging');
  }
}
els.stage.addEventListener('pointerup', endPointer2D);
els.stage.addEventListener('pointercancel', endPointer2D);
els.stage.addEventListener('wheel', e => {
  e.preventDefault();
  zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0014));
}, { passive: false });
els.stage.addEventListener('dblclick', () => fitView());
els.btnPvFit.addEventListener('click', () => fitView());
els.btnPvZoomIn.addEventListener('click', () => {
  const r = els.stage.getBoundingClientRect();
  zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.3);
});
els.btnPvZoomOut.addEventListener('click', () => {
  const r = els.stage.getBoundingClientRect();
  zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1 / 1.3);
});
els.chkPvAnno.addEventListener('change', () => { state.showAnno = els.chkPvAnno.checked; render2D(); });
els.btnPvSideFront.addEventListener('click', () => setSide('front'));
els.btnPvSideBack.addEventListener('click', () => setSide('back'));
if(typeof ResizeObserver !== 'undefined'){
  let lastW = 0, lastH = 0;
  new ResizeObserver(() => {
    if(!state.model || state.view !== '2d') return;
    const r = els.stage.getBoundingClientRect();
    if(r.width < 2 || r.height < 2) return;
    if(Math.abs(r.width - lastW) < 0.5 && Math.abs(r.height - lastH) < 0.5) return;
    lastW = r.width; lastH = r.height;
    if(state.view2d.fitted) fitView(); else render2D();
  }).observe(els.stage);
}

if(pcQuery.addEventListener) pcQuery.addEventListener('change', applyDeviceClass);
else if(pcQuery.addListener) pcQuery.addListener(applyDeviceClass);

/* ------------------------------ 工作台预览弹窗：同步当前草稿的表面样式 ------------------------------ */
// 成品台是静态页，surface 在构建时写死；工作台点「预览」时把当前颜色/纹理/上传图片
// 通过 postMessage 传进来，这里覆盖 __BXH_SURFACE__ 与 state.paper，再重绘 + 通知 3D 换材质。
function applyExternalSurface(sf, finish){
  if(['none', 'gloss', 'matte', 'varnish'].indexOf(finish) >= 0){
    state.finish = finish;
    window.__BXH_FINISH__ = finish;   // 3D 模块若晚于 postMessage 加载，仍能读到最新工艺
  }
  if(sf && typeof sf === 'object'){
    if(window.BoxSurfaces){
      sf = (sf.front || sf.back) ? window.BoxSurfaces.normalizePair(sf)
        : { front: window.BoxSurfaces.normalize(sf), back: window.BoxSurfaces.normalize(sf) };
    }
    state.externalSurface = sf;
    window.__BXH_SURFACES__ = sf;
    window.__BXH_SURFACE__ = sf.front;
  }
  if(!state.config) return;                      // 还没初始化，load() 里会再应用一次
  state.paper = paperOf(state.config.paperId);
  if(state.model) render2D();
  window.dispatchEvent(new CustomEvent('pv:surface', { detail: { surface: surfaceOfSide(state.side), paper: paperBase(), side: state.side, finish: state.finish } }));
}
window.addEventListener('message', e => {
  const d = e && e.data;
  if(!d || d.type !== 'bxh:surface') return;
  applyExternalSurface(d.surface, d.finish);
});
if(window.BoxSurfaces && window.BoxSurfaces.setBitmapReadyHook){
  window.BoxSurfaces.setBitmapReadyHook(() => { if(state.model) render2D(); });
}

/* ------------------------------ 给 3D 模块的接口 ------------------------------ */
window.__BOX_PREVIEW__ = {
  PAPERS, computeMatrices, foldProgressFor, foldStageAt, buildExport,
  get model(){ return state.model; },
  get paper(){ return state.paper; },
  get side(){ return state.side; },
  paperBase, surfaceOfSide,
  get foldProgress(){ return foldP; },
  get view(){ return state.view; }
};

load();

})();
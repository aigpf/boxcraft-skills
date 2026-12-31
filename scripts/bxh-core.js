'use strict';
/* 包装设计合成核心（零第三方依赖）：bridge 握手签名、校验、模板内联、取数。
 * 与线上 https://box.qianqianquege.com 的 /bridge.js 签名算法逐字一致。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const IMG = require('./img_service');

const HERE = __dirname;
const ROOT = path.resolve(HERE, '..');
const TPL = path.join(ROOT, 'templates');
const LIB_DIR = path.join(os.homedir(), '.workbuddy', 'baoxiaohe-library');
const REGISTRY = path.join(LIB_DIR, 'registry.json');
const DEFAULT_LIB = path.resolve(ROOT, '..', '_bxh-data', '_library');
const DEFAULT_API = process.env.BXH_API || 'https://box.qianqianquege.com';

const sha = (s) => crypto.createHash('sha256').update(s || '', 'utf8').digest('hex');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, 'utf8'); };
const writeJson = (p, o) => write(p, JSON.stringify(o, null, 2));
const readJson = (p, def) => { try { return JSON.parse(read(p)); } catch (_) { return def; } };
const nowStr = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

/** 技能名只留在 SKILL.md；所有产出数据统一换成通用称谓。 */
function scrub(obj) {
  if (typeof obj === 'string') return obj.replace(/\u5305\u5c0f\u76d2/g, '包装设计').replace(/BaoXiaoHe/g, 'Packaging Box Designer');
  if (Array.isArray(obj)) return obj.map(scrub);
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = scrub(v);
    return out;
  }
  return obj;
}
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** 从 /bridge.js 提取会话凭证，用与前端一致的 sha256 签名访问计算接口。 */
class Bridge {
  constructor(api, sid, secret, token) {
    this.api = (api || DEFAULT_API).replace(/\/+$/, '');
    this.sid = sid; this.secret = secret; this.token = token;
  }
  static async create(api) {
    const base = (api || DEFAULT_API).replace(/\/+$/, '');
    const r = await fetch(base + '/bridge.js', { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`GET /bridge.js HTTP ${r.status}`);
    const js = await r.text();
    const sid = /var SID="([0-9a-f]+)"/.exec(js);
    const secret = /SECRET="([0-9a-f]+)"/.exec(js);
    const token = /TOKEN="([0-9a-f]+)"/.exec(js);
    if (!sid || !secret || !token) throw new Error('bridge.js 未能提取会话凭证');
    return new Bridge(base, sid[1], secret[1], token[1]);
  }
  headers(method, path, payload) {
    const body = payload === undefined ? '' : JSON.stringify(payload);
    const ts = String(Date.now()), nonce = crypto.randomBytes(8).toString('hex');
    const bh = sha(body);
    const sig = sha([this.secret, method, path, ts, nonce, bh].join('\n'));
    return {
      'Content-Type': 'application/json',
      'Accept': '*/*', 'Accept-Language': 'zh-CN,zh;q=0.9',
      'Origin': this.api, 'Referer': this.api + '/',
      'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'same-origin',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'X-Bxh-Sid': this.sid, 'X-Bxh-Token': this.token,
      'X-Bxh-Ts': ts, 'X-Bxh-Nonce': nonce, 'X-Bxh-Bodyhash': bh, 'X-Bxh-Sig': sig,
    };
  }
  async call(path, payload, method = 'POST') {
    const body = payload === undefined ? undefined : JSON.stringify(payload);
    const r = await fetch(this.api + path, {
      method, headers: this.headers(method, path, payload), body,
      signal: AbortSignal.timeout(15000),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.ok === false) throw new Error(`${method} ${path} 失败：${JSON.stringify(j && j.error || j || r.status).slice(0, 300)}`);
    return j;
  }
}
// ---------- 校验 ----------
const CSS_COLOR = /^(#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})|rgba?\(|hsla?\(|[a-zA-Z]+$)/;
const SURFACE_TEXTURES = new Set(['botanical', 'kraft', 'meadow', 'herring', 'dots', 'geo']);
const UPLOAD_MAX_BYTES = 3 * 1024 * 1024;
const UPLOAD_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DATA_IMAGE_RE = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i;

function checkImageDataUri(ds, label, errs) {
  const m = typeof ds === 'string' ? DATA_IMAGE_RE.exec(ds) : null;
  if (!m) { errs.push(`${label} 不是合法的 data:image base64`); return false; }
  const mime = m[1].toLowerCase();
  if (!UPLOAD_IMAGE_MIMES.has(mime)) {
    errs.push(`${label} 的图片格式 ${mime} 不受支持，只允许 JPG / PNG / WebP`);
    return false;
  }
  let raw;
  try { raw = Buffer.from(m[2].replace(/\s/g, ''), 'base64'); }
  catch (_) { errs.push(`${label} 的 base64 解码失败`); return false; }
  if (raw.length > UPLOAD_MAX_BYTES) {
    errs.push(`${label} 的图片超过 3MB（当前 ${(raw.length / 1024 / 1024).toFixed(2)}MB）`);
    return false;
  }
  if (!raw.length) { errs.push(`${label} 的图片内容为空`); return false; }
  return true;
}

/** 编辑距离：给近似盒型 id 给出可执行的纠正建议（如漏掉前缀字符 bk-b9ab70b5 → bk-9ab70b5） */
function editDist(a, b) {
  const s = String(a || ''), t = String(b || '');
  const dp = Array.from({ length: s.length + 1 }, (_, i) => [i].concat(new Array(t.length).fill(0)));
  for (let j = 0; j <= t.length; j++) dp[0][j] = j;
  for (let i = 1; i <= s.length; i++) for (let j = 1; j <= t.length; j++)
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
  return dp[s.length][t.length];
}
function closestBoxId(want, ids) {
  const w = String(want || '').toLowerCase();
  if (w.length < 6) return null;
  let best = null, bd = 99;
  for (const id of ids || []) {
    const d = editDist(w, String(id).toLowerCase());
    if (d < bd) { bd = d; best = id; }
  }
  return bd <= 2 ? best : null;
}
function validate(d, panelIds, boxIds) {
  const errs = [];
  if (![undefined, null, 'design/v1'].includes(d.meta && d.meta.schema)) errs.push('meta.schema 必须是 design/v1');
  const box = d.box || {};
  if (!box.id) errs.push('box.id 缺失');
  else if (boxIds && !boxIds.includes(box.id)) {
    const fmt = /^bk-[0-9a-f]{8}$/.test(box.id) ? '' : '（格式应为 bk- 加 8 位十六进制）';
    const near = closestBoxId(box.id, boxIds);
    errs.push(`box.id「${box.id}」不在服务端盒型清单${fmt}${near ? '；是否指 ' + near + '？' : ''}`);
  }
  const params = box.params || {};
  for (const k of ['L', 'W', 'H']) if (!(k in params)) errs.push(`box.params 缺少 ${k}`);
  const copy = d.copy || {}, copyKeys = new Set(Object.keys(copy));
  if (copy.extra && typeof copy.extra === 'object') for (const k of Object.keys(copy.extra)) copyKeys.add(k);
  const faces = d.faces || {}, seen = new Set();
  for (const [key, fc] of Object.entries(faces)) {
    const i = key.indexOf('@');
    const pid = i < 0 ? key : key.slice(0, i);
    const side = i < 0 ? 'front' : (key.slice(i + 1) || 'front');
    if (!['front', 'back'].includes(side)) errs.push(`faces 键「${key}」的 side 非法: ${side}`);
    if (seen.has(pid + '\u0000' + side)) errs.push(`faces 键「${key}」与已有 (面板,面) 重复`);
    seen.add(pid + '\u0000' + side);
    if (panelIds && !panelIds.includes(pid)) errs.push(`面板 id「${pid}」不在当前刀版 panels 中`);
    const ds = (fc && fc.art && fc.art.dataSrc) || '';
    if (ds) checkImageDataUri(ds, `面板「${key}」的 art.dataSrc`, errs);
    for (const t of (fc && fc.text) || []) {
      if (!copyKeys.has(t && t.key)) errs.push(`面板「${key}」引用了不存在的文案 key「${t && t.key}」`);
    }
  }
  const style = d.style || {};
  for (const [k, v] of Object.entries(style.palette || {})) {
    if (k === 'paper') continue;
    if (typeof v === 'string' && !CSS_COLOR.test(v)) errs.push(`palette.${k} 不是合法颜色: ${v}`);
  }
  const checkSurface = (surface, prefix) => {
    const sf = surface || {}, smode = sf.mode || 'none';
    if (!['none', 'color', 'texture', 'image'].includes(smode)) errs.push(`${prefix}.mode 非法: ${smode}`);
    else if (smode === 'color') {
      if (typeof sf.color !== 'string' || !CSS_COLOR.test(sf.color)) errs.push(`${prefix}.color 不是合法颜色: ${sf.color}`);
    } else if (smode === 'texture') {
      if (!SURFACE_TEXTURES.has(sf.texture)) errs.push(`${prefix}.texture 不是内置纹理 id: ${sf.texture}`);
    } else if (smode === 'image') checkImageDataUri(sf.dataSrc, `${prefix}.dataSrc`, errs);
  };
  const styleSurface = style.surface || {};
  if (styleSurface.front || styleSurface.back) {
    checkSurface(styleSurface.front, 'style.surface.front');
    checkSurface(styleSurface.back, 'style.surface.back');
  } else checkSurface(styleSurface, 'style.surface');
  if (style.finish != null && !['none', 'gloss', 'matte', 'varnish'].includes(style.finish)) {
    errs.push(`style.finish 非法: ${style.finish}`);
  }
  return errs;
}

// ---------- 取数 ----------
async function getDieline(boxId, params, bridge, snapshot) {
  if (snapshot) {
    const j = typeof snapshot === 'string' ? JSON.parse(read(snapshot)) : snapshot;
    return j.data || j;
  }
  const res = await bridge.call('/api/dieline', {
    id: boxId, L: params.L, W: params.W, H: params.H, t: params.t == null ? 1.5 : params.t,
  });
  if (res.ok && res.data) return res.data;
  throw new Error('服务端返回失败: ' + JSON.stringify(res.error || res).slice(0, 300));
}
async function getMeta(bridge, metaSnapshot) {
  if (metaSnapshot) return scrub(typeof metaSnapshot === 'string' ? JSON.parse(read(metaSnapshot)) : metaSnapshot);
  const res = await bridge.call('/api/v2/boxes', {});
  return scrub(res.data || { boxes: [], materials: [] });
}
/**
 * 拉取服务端全量盒型清单。
 * 服务端对非浏览器同源特征的请求只返回抽样小批次（3~12 款，data.count 等于批次数），
 * 对带完整同源请求头（Origin / Referer / Sec-Fetch 系列 / UA）的签名请求才返回全量清单。
 * Bridge.headers() 已补齐这些头；这里再做少量重试与合并兜底，避免偶发限流导致漏判。
 */
async function getFullMeta(bridge, opts) {
  const maxTries = (opts && opts.maxTries) || 4;
  const fullThreshold = (opts && opts.fullThreshold) || 100;
  const byId = new Map();
  let best = { count: 0, boxes: [], materials: [] };
  let tries = 0;
  for (let i = 0; i < maxTries; i++) {
    tries++;
    let d = null;
    try { d = (await bridge.call('/api/v2/boxes', {})).data; }
    catch (e) {
      if (/FORBIDDEN|429|Too Many/i.test(String(e && e.message))) break;  // 被限流时不再追加请求
      continue;
    }
    if (!d) continue;
    const boxes = d.boxes || [];
    for (const b of boxes) if (b && b.id) byId.set(b.id, b);
    if ((d.count || boxes.length) > (best.count || 0)) best = d;
    if ((d.count || boxes.length) >= fullThreshold) { best = d; break; }
  }
  const full = (best.count || 0) >= fullThreshold;
  const boxes = full ? (best.boxes || []) : [...byId.values()];
  return scrub({
    boxes,
    materials: (best.materials && best.materials.length) ? best.materials : [],
    _sync: {
      full, tries,
      total: boxes.length,
      ready: boxes.filter(b => b.status === 'ready').length,
      at: new Date().toISOString(),
    },
  });
}
/** 精简盒型元数据：去掉每款重复的 materials（全局单独保留），避免库页 JS 过大 */
function compactMeta(meta) {
  const keep = ['id', 'name', 'status', 'priority', 'score', 'module', 'sampleSize', 'limits', 'wRule', 'paramMeta', 'note'];
  const boxes = (meta && meta.boxes || []).map(b => {
    const o = {};
    for (const k of keep) if (b[k] !== undefined) o[k] = b[k];
    return o;
  });
  return { boxes, materials: (meta && meta.materials) || [], _sync: (meta && meta._sync) || null };
}

// ---------- Web 限尺（≤1920×1080）与内联原图映射 ----------
/**
 * 把 design.json 中内联的位图等比压到 ≤1920×1080 供网页使用；
 * 原图写入 <dir>/orig/<hash>.<ext> 并返回 byHash 映射供 PDF / 本地文件导出还原。
 * 库图片 URL 走参数化图片服务：去掉查询参数即为原图，无需 byUrl 映射。
 */
function webifyDesign(design, dir) {
  const out = JSON.parse(JSON.stringify(design || {}));
  const byHash = {};
  const origDir = path.join(dir, 'orig');
  const h16 = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
  let compressed = 0;
  const convStr = (s) => {
    if (typeof s !== 'string') return s;
    if (/^data:image\//i.test(s)) {
      const p = IMG.parseDataUri(s);
      if (!p || p.isSvg) return s;
      const info = IMG.webImage(p.raw, p.ext);
      if (!info.changed) return s;
      const webUri = IMG.toDataUri(info.raw, info.ext);
      const oh = h16(p.raw), wh = h16(webUri);   // 与浏览器 BoxWebImage.sha16(dataSrc) 对齐
      fs.mkdirSync(origDir, { recursive: true });
      const origFile = oh + '.' + p.ext;
      const origPath = path.join(origDir, origFile);
      if (!fs.existsSync(origPath)) fs.writeFileSync(origPath, p.raw);
      byHash[wh] = {
        file: 'orig/' + origFile, w: info.origW, h: info.origH,
        webW: info.w, webH: info.h, origBytes: p.raw.length
      };
      compressed++;
      return webUri;
    }
    return s;
  };
  const walk = (v) => {
    if (typeof v === 'string') return convStr(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = {};
      for (const [k, val] of Object.entries(v)) o[k] = walk(val);
      return o;
    }
    return v;
  };
  return {
    design: walk(out),
    origMap: { v: 2, webMax: [IMG.WEB_MAX_W, IMG.WEB_MAX_H], compressed, byHash }
  };
}

// ---------- 内联替换 ----------
function inlineHtml(tplPath, repl) {
  let s = read(tplPath);
  for (const [oldStr, newStr] of Object.entries(repl)) {
    if (!s.includes(oldStr)) console.error(`[警告] 模板中未找到替换点: ${oldStr.slice(0, 50)}`);
    s = s.split(oldStr).join(newStr);
  }
  return s;
}
const jsTag = (code) => '<script>\n' + code.replace(/<\/script>/gi, '<\\/script>') + '\n</script>';
const safeJson = (o) => JSON.stringify(o).replace(/<\//g, '<\\/');
// 字体缩略图拍平存放于 templates/ 并内联为 data URI，保证工作台骨架与成品台均无外部静态依赖
const fontThumbUri = (name) => {
  const p = path.join(TPL, name + '.png');
  return fs.existsSync(p) ? 'data:image/png;base64,' + fs.readFileSync(p).toString('base64') : '';
};

function dataScript(design, meta, isPreview, dieline, panelView) {
  // 始终内联构建期盒型清单与精确尺寸刀版快照：
  // 服务端对 file://（Origin: null）等受限环境会返回随机抽样的盒型清单与随机尺寸刀版（HTTP 200），
  // 内联快照由 inject-common.js 在检测到尺寸不符时启用，保证 2D 刀版与右侧尺寸严格一致。
  const payload = { design, meta: { materials: (meta || {}).materials || [] }, isPreview };
  if (dieline && Array.isArray(dieline.panels) && dieline.panels.length) payload.dieline = dieline;
  payload.boxes = (meta || {}).boxes || [];
  return '<script id="bxh-data">window.__BXH_DATA__=' + safeJson(payload) + ';</script>';
}
function bridgeScript() {
  return '<script id="bxh-bridge-loader">document.write(\'<script src="https://box.qianqianquege.com/bridge.js"><\\/script>\');</script>';
}
function injectAfterImportmap(html, inject) {
  // 必须插在 <meta charset="UTF-8"> 之后、且保留 <!DOCTYPE html> 在文件最前：
  // 否则大体积内联 __BXH_DATA__ 会把 charset 挤到前 1024 字节之外，浏览器按 GBK 解码导致中文乱码。
  const im = html.indexOf('<script type="importmap">');
  if (im >= 0) {
    const end = html.indexOf('</script>', im);
    if (end >= 0) {
      const pos = end + '</script>'.length;
      return html.slice(0, pos) + '\n' + inject + html.slice(pos);
    }
  }
  const h = html.indexOf('<head>');
  if (h >= 0) {
    const pos = h + '<head>'.length;
    return html.slice(0, pos) + '\n' + inject + html.slice(pos);
  }
  return inject + '\n' + html;
}
function buildWorkbench(design, meta, dieline, panelView = false) {
  let html = inlineHtml(path.join(TPL, 'workbench.html'), {
    '<link rel="stylesheet" href="src/styles.css">': '<style>\n' + read(path.join(TPL, 'styles.css')) + '\n</style>',
    '<script src="src/textures.js"></script>': jsTag(read(path.join(TPL, 'textures.js'))),
    '<script src="src/surfaces.js"></script>': jsTag(read(path.join(TPL, 'surfaces.js'))),
    '<script src="src/app.js"></script>': [
      jsTag(read(path.join(TPL, 'inject-common.js'))),
      jsTag(read(path.join(TPL, 'pdf-fonts.js'))),
      jsTag(read(path.join(TPL, 'dxf-skeleton.js'))),
      jsTag(read(path.join(TPL, 'app.js'))),
      jsTag(read(path.join(TPL, 'quote.js'))),
      jsTag(read(path.join(TPL, 'inject-workbench.js'))),
    ].join('\n'),
    '<script src="src/content3d.js"></script>': jsTag(read(path.join(TPL, 'content3d.js'))),
    '<!-- __FONT_CATALOG__ -->': '<script>window.__BXH_FONT_CATALOG__=' + read(path.join(TPL, 'font-catalog.json')).trim() + ';</script>',
    '{{FONT_THUMB_DAOLI}}': fontThumbUri('daoli'),
    '{{FONT_THUMB_FANGYUAN}}': fontThumbUri('fangyuan'),
    '{{FONT_THUMB_LINGDONG}}': fontThumbUri('lingdong'),
    '{{FONT_THUMB_DAKAI}}': fontThumbUri('dakai'),
    '{{FONT_THUMB_SHUHEI}}': fontThumbUri('shuhei'),
    '<!-- __SIZE_EDIT_TPL__ -->': '<template id="sizeEditTpl">\n' + read(path.join(TPL, 'size-edit.html')) + '\n</template>',
  });
  return injectAfterImportmap(html, bridgeScript() + '\n' + dataScript(design, meta, false, dieline, panelView));
}
function buildPreview(design, meta, dieline, panelView = false) {
  let html = inlineHtml(path.join(TPL, 'preview.html'), {
    '<link rel="stylesheet" href="src/preview.css">': '<style>\n' + read(path.join(TPL, 'preview.css')) + '\n</style>',
    '<script src="src/textures.js"></script>': jsTag(read(path.join(TPL, 'textures.js'))),
    '<script src="src/surfaces.js"></script>': jsTag(read(path.join(TPL, 'surfaces.js'))),
    '<script src="src/preview.js"></script>': [
      jsTag(read(path.join(TPL, 'inject-common.js'))),
      jsTag(read(path.join(TPL, 'preview.js'))),
      jsTag(read(path.join(TPL, 'inject-preview.js'))),
    ].join('\n'),
    '<script src="src/content3d.js"></script>': jsTag(read(path.join(TPL, 'content3d.js'))),
    '<script src="src/preview3d.js"></script>': jsTag(read(path.join(TPL, 'preview3d.js'))),
  });
  return injectAfterImportmap(html, bridgeScript() + '\n' + dataScript(design, meta, true, dieline, panelView));
}

// ---------- 注册表与卡片页 ----------
const loadRegistry = () => readJson(REGISTRY, []);
const saveRegistry = (items) => writeJson(REGISTRY, items);
function boxThumb(designPath) {
  const p = path.join(path.dirname(path.resolve(designPath)), 'thumb.png');
  try { return 'data:image/png;base64,' + fs.readFileSync(p).toString('base64'); }
  catch (_) { return ''; }
}
/** 盒型默认缩略图：与官网首页同一套刀版画法（浅色面板 + 红切线 + 橙虚线压痕）。 */
function boxThumbSvg(dieline) {
  const bb = dieline && dieline.bbox;
  if (!bb || !bb.w || !bb.h) return '';
  const size = Math.max(bb.w, bb.h), pad = size * 0.045;
  const sw = Math.max(0.5, size / 300), f = n => (+n).toFixed(2);
  const pts = ps => (ps || []).map(q => f(q[0]) + ',' + f(q[1])).join(' ');
  const segPath = segs => (segs || []).map(e => 'M' + f(e[0]) + ' ' + f(e[1]) + 'L' + f(e[2]) + ' ' + f(e[3])).join('');
  const fills = ['#fbf1e6', '#fdf8f0', '#f7ead9', '#fcf5ea'];
  let panels = '';
  (dieline.panels || []).forEach((p, i) => {
    panels += `<polygon points="${pts(p.pts)}" fill="${fills[i % fills.length]}" stroke="rgba(160,130,95,.16)" stroke-width="${f(sw * 0.5)}"/>`;
  });
  let holes = '';
  (dieline.holes || []).forEach(h => {
    holes += `<polygon points="${pts(h.pts)}" fill="#ffffff" stroke="#c04a3a" stroke-width="${f(sw)}"/>`;
  });
  // 压痕边同在 cutSegs 中，剔除重合段，避免压痕虚线被切线实线盖成双色
  const ptKey = (x, y) => Math.round(x * 10) + ',' + Math.round(y * 10);
  const segKey = e => { const a = ptKey(e[0], e[1]), b = ptKey(e[2], e[3]); return a < b ? a + '|' + b : b + '|' + a; };
  const creases = new Set((dieline.creaseSegs || []).map(segKey));
  const cutSegs = (dieline.cutSegs || []).filter(e => !creases.has(segKey(e)));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f(bb.x0 - pad)} ${f(bb.y0 - pad)} ${f(bb.w + pad * 2)} ${f(bb.h + pad * 2)}" preserveAspectRatio="xMidYMid meet">`
    + panels
    + `<path d="${segPath(dieline.creaseSegs)}" fill="none" stroke="#c58a45" stroke-width="${f(sw)}" stroke-dasharray="${f(sw * 3.6)} ${f(sw * 2.6)}" stroke-linecap="round"/>`
    + `<path d="${segPath(cutSegs)}" fill="none" stroke="#c04a3a" stroke-width="${f(sw)}" stroke-linecap="round" stroke-linejoin="round"/>`
    + holes + '</svg>';
}
function renderGallery(outDir, itemsInput) {
  const items = (itemsInput || loadRegistry()).slice().sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')));
  const wbLocal = path.join(outDir, 'workbench.html');
  let hasSkeleton = false;
  try { hasSkeleton = read(wbLocal).includes('bxh-id-loader'); } catch (_) {}
  const wbHref = (did) => {
    if (hasSkeleton) return `workbench.html?id=${encodeURIComponent(did)}`;
    if (fs.existsSync(path.join(outDir, 'designs', did, 'workbench.html'))) return `designs/${did}/workbench.html`;
    return '../_library/workbench.html?id=' + encodeURIComponent(did);
  };
  const cards = items.map((it) => {
    const did = String(it.id || '');
    // 改过设计稿 → 用设计稿截图 thumb.png；否则用盒型默认缩略图 thumb-box.svg
    const dir = path.join(outDir, 'designs', did);
    const fileStamp = fp => { try { return '?t=' + fs.statSync(fp).mtimeMs; } catch (_) { return ''; } };
    let thumbSrc = '';
    const shot = path.join(dir, 'thumb.png'), boxThumbFile = path.join(dir, 'thumb-box.svg');
    if (fs.existsSync(shot)) thumbSrc = `designs/${did}/thumb.png${fileStamp(shot)}`;
    else if (fs.existsSync(boxThumbFile)) thumbSrc = `designs/${did}/thumb-box.svg${fileStamp(boxThumbFile)}`;
    else if (it.thumb && /^data:image\//.test(it.thumb)) thumbSrc = it.thumb;
    const thumbHtml = thumbSrc ? `<img src="${esc(thumbSrc)}" alt="">` : '<div class="noimg">暂无盒型截图</div>';
    const pvRel = `designs/${did}/preview.html`;
    const pvDest = path.join(outDir, 'designs', did, 'preview.html');
    const pvSrc = it.preview || '';
    fs.mkdirSync(path.dirname(pvDest), { recursive: true });
    if (pvSrc && path.resolve(pvSrc) !== path.resolve(pvDest) && !fs.existsSync(pvDest) && fs.existsSync(pvSrc)) {
      try { fs.copyFileSync(pvSrc, pvDest); }
      catch (ex) { console.error(`[警告] 复制成品台到面板目录失败 ${did}: ${ex.message}`); }
    }
    const pvTitle = esc(it.title || did);
    let seriesBadge = '';
    try {
      const dj = JSON.parse(read(path.join(dir, 'design.json')));
      if (dj && dj.series && dj.series.masterId) {
        const sv = esc(String(dj.series.variant || '同系列'));
        seriesBadge = `<span class="series-badge" title="派生自 ${esc(String(dj.series.masterId))}">同系列 · ${sv}</span>`;
      }
    } catch (_) {}
    return `<article class="card" data-id="${esc(did)}">
  <button class="del" type="button" data-del="${esc(did)}" title="删除这份设计" aria-label="删除">×</button>
  <div class="thumb">${thumbHtml}</div>
  <div class="body">
    <div class="name">${esc(it.title || '')}${seriesBadge}</div>
    <div class="meta"><span class="tag">${esc(it.pageName || '')}</span><code>${esc(did)}</code></div>
    <div class="updated">更新于 ${esc(it.updated || '')}</div>
    <div class="acts">
      <a class="btn wb" href="${esc(wbHref(did))}">预览工作台</a>
      <button type="button" class="btn pv" data-pv="${esc(pvRel)}" data-title="${pvTitle}"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v13.72a1 1 0 0 0 1.54.84l10.29-6.86a1 1 0 0 0 0-1.68L9.54 4.3A1 1 0 0 0 8 5.14Z"/></svg>预览成品台</button>
    </div>
    <button type="button" class="btn share" data-share="${esc(did)}" data-title="${pvTitle}" title="生成可分享的在线成品台预览页"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7"/><path d="M12 15V3"/><path d="m7 8 5-5 5 5"/></svg>发布在线预览分享</button>
  </div>
</article>`;
  }).join('');
  const empty = cards ? '' : '<div class="empty">还没有设计稿。生成一份包装设计后会自动出现在这里。</div>';
  const html = read(path.join(TPL, 'gallery.html'))
    .replace('{{COUNT}}', String(items.length))
    .replace('{{CARDS}}', cards)
    .replace('{{EMPTY}}', empty)
    .replace('{{EXTRA}}', read(path.join(TPL, 'gallery-extra.html')));
  const out = path.join(outDir, '我的设计.html');
  write(out, html);
  return { path: out, count: items.length };
}
function gallerySync(designPath, outDir) {
  const d = scrub(readJson(designPath, {}));
  const did = scrub(String((d.meta || {}).design_id || '')) || path.basename(designPath, path.extname(designPath));
  const entry = {
    id: did, title: scrub(String((d.meta || {}).title || did)),
    pageName: scrub(String((d.box || {}).name || '包装盒')), boxId: String((d.box || {}).id || ''),
    thumb: boxThumb(designPath),
    workbench: path.join(path.resolve(outDir), 'workbench.html').replace(/\\/g, '/'),
    preview: path.join(path.resolve(outDir), 'preview.html').replace(/\\/g, '/'),
    design: path.resolve(designPath).replace(/\\/g, '/'),
    updated: nowStr(),
  };
  const items = loadRegistry().filter((x) => x.id !== entry.id);
  items.push(entry);
  saveRegistry(items);
  return renderGallery(outDir, items);
}

module.exports = {
  HERE, ROOT, TPL, LIB_DIR, REGISTRY, DEFAULT_LIB, DEFAULT_API,
  sha, read, write, readJson, writeJson, nowStr, scrub, esc,
  Bridge, validate, checkImageDataUri, getDieline, getMeta, getFullMeta, compactMeta,
  safeJson, jsTag, inlineHtml, dataScript, bridgeScript, buildWorkbench, buildPreview, webifyDesign,
  loadRegistry, saveRegistry, boxThumb, boxThumbSvg, renderGallery, gallerySync,
};

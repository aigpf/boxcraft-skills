#!/usr/bin/env node
'use strict';
/**
 * 参数化图片服务（OSS 图片处理模式，本地版）。
 *
 * 硬规则：
 *   1. 每个图片只存一份原图：<dir>/<file>，不再另存 Web 压缩副本或 orig/ 目录。
 *   2. 所有 Web 展示通过同一地址 + 查询参数按需取不同规格：
 *        ?w=1920&h=1080&fit=limit      等比限尺（不拉伸、不放大，Web 默认）
 *        ?w=240&h=240&fit=cover        居中裁切缩略图
 *        ?format=webp&q=85             格式与质量转换
 *        无参数 / ?raw=1               原图字节（PDF / 本地文件导出）
 *   3. 处理结果按「原图 mtime+size + 参数签名」缓存到 <lib>/_imgcache/，命中纯静态读取。
 *
 * 依赖本机 Python + Pillow；不可用时仅返回原图，不中断服务。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const WEB_MAX_W = 1920;
const WEB_MAX_H = 1080;
const WEB_MAX_BYTES = 3 * 1024 * 1024;
const ORIG_MAX_BYTES = 24 * 1024 * 1024;
const MAX_DIM = 8192;
const WEB_PARAMS = { w: WEB_MAX_W, h: WEB_MAX_H, fit: 'limit' };
const THUMB_PARAMS = { w: 240, h: 240, fit: 'cover' };

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml'
};
const normExt = ext => {
  const e = String(ext || '').replace(/^\./, '').toLowerCase();
  return e === 'jpeg' ? 'jpg' : e;
};
const toDataUri = (raw, ext) => 'data:' + (MIME[normExt(ext)] || 'image/png') + ';base64,' + Buffer.from(raw).toString('base64');
function parseDataUri(s) {
  const m = /^data:image\/(png|jpe?g|webp|gif|svg\+xml)(?:;charset=[^;,]+)?(;base64)?,([^]*)$/i.exec(String(s || ''));
  if (!m) return null;
  let raw;
  try { raw = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8'); }
  catch (_) { return null; }
  if (!raw.length) return null;
  return { mime: m[1].toLowerCase(), ext: normExt(m[1]), raw, isSvg: m[1].toLowerCase() === 'svg+xml' };
}

/** 参数化 URL 构造：所有入口共用同一套参数语义 */
function imgUrl(base, params) {
  const s = String(base || '');
  const q = [];
  for (const [k, v] of Object.entries(params || {})) {
    if (v == null || v === '') continue;
    q.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
  }
  return q.length ? s.split('?')[0] + '?' + q.join('&') : s;
}
const webUrl = base => imgUrl(base, WEB_PARAMS);
const thumbUrl = base => imgUrl(base, THUMB_PARAMS);
const origOf = base => String(base || '').split('?')[0];

/** 白名单解析查询参数；非法参数返回 {error} */
function parseParams(sp) {
  const out = { w: 0, h: 0, fit: 'limit', q: 88, format: 'src', raw: false };
  const get = k => sp && typeof sp.get === 'function' ? sp.get(k) : (sp || {})[k];
  for (const k of ['w', 'h']) {
    const v = get(k);
    if (v == null || v === '') continue;
    if (!/^\d+$/.test(String(v))) return { error: 'invalid ' + k };
    const n = parseInt(v, 10);
    if (n < 1 || n > MAX_DIM) return { error: k + ' out of range (1..' + MAX_DIM + ')' };
    out[k] = n;
  }
  const fit = get('fit');
  if (fit != null && fit !== '') {
    if (fit !== 'limit' && fit !== 'cover') return { error: 'invalid fit' };
    out.fit = fit;
  }
  const q = get('q');
  if (q != null && q !== '') {
    if (!/^\d+$/.test(String(q))) return { error: 'invalid q' };
    const n = parseInt(q, 10);
    if (n < 1 || n > 100) return { error: 'q out of range (1..100)' };
    out.q = n;
  }
  const format = get('format');
  if (format != null && format !== '') {
    if (!['src', 'png', 'jpg', 'webp'].includes(String(format))) return { error: 'invalid format' };
    out.format = String(format);
  }
  const raw = get('raw');
  if (raw === '1' || raw === 'true') out.raw = true;
  out.needsProcess = !out.raw && !!(out.w || out.h || out.format !== 'src');
  return out;
}

const PY_CODE = [
  'import sys, json, base64, io',
  'from PIL import Image',
  'Image.MAX_IMAGE_PIXELS = None',
  'ext = sys.argv[1].lower()',
  'p = json.loads(sys.argv[2])',
  'raw = base64.b64decode(sys.stdin.read().strip())',
  'im = Image.open(io.BytesIO(raw))',
  'ow, oh = im.size',
  'w, h = int(p.get("w") or 0), int(p.get("h") or 0)',
  'fit = p.get("fit") or "limit"',
  'fmt = p.get("format") or "src"',
  'q = int(p.get("q") or 88)',
  'oext = ext if fmt == "src" else ("jpg" if fmt == "jpeg" else fmt)',
  'if oext not in ("png", "jpg", "webp"): oext = ext if ext in ("png", "jpg", "webp") else "png"',
  'changed = False',
  'if w or h:',
  '    if fit == "cover":',
  '        sc = min(1.0, max(w / float(ow), h / float(oh)))',
  '        nw, nh = max(1, int(round(ow * sc))), max(1, int(round(oh * sc)))',
  '        im = im.resize((nw, nh), Image.LANCZOS)',
  '        cw, ch = min(w, nw), min(h, nh)',
  '        x0, y0 = (nw - cw) // 2, (nh - ch) // 2',
  '        im = im.crop((x0, y0, x0 + cw, y0 + ch))',
  '        changed = (cw != ow or ch != oh)',
  '    else:',
  '        sc = min(1.0, w / float(ow) if w else 1.0, h / float(oh) if h else 1.0)',
  '        nw, nh = max(1, int(round(ow * sc))), max(1, int(round(oh * sc)))',
  '        changed = (nw != ow or nh != oh)',
  '        if changed: im = im.resize((nw, nh), Image.LANCZOS)',
  'if oext != ext or changed:',
  '    out = io.BytesIO()',
  '    if oext == "jpg":',
  '        rgb = im.convert("RGBA") if ("A" in im.getbands() or im.mode == "P") else im.convert("RGB")',
  '        if rgb.mode == "RGBA":',
  '            bg = Image.new("RGB", rgb.size, (255, 255, 255))',
  '            bg.paste(rgb, mask=rgb.split()[3])',
  '            rgb = bg',
  '        rgb.save(out, "JPEG", quality=q, optimize=True)',
  '    elif oext == "webp":',
  '        im.save(out, "WEBP", quality=q, method=4)',
  '    else:',
  '        if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):',
  '            im.convert("RGBA").save(out, "PNG", optimize=True)',
  '        else:',
  '            im.convert("RGB").save(out, "PNG", optimize=True)',
  '    buf = out.getvalue()',
  '    if oext == "png" and len(buf) > ' + WEB_MAX_BYTES + ':',
  '        has_a = ("A" in im.getbands()) or im.mode in ("RGBA", "LA")',
  '        qim = (im.convert("RGBA").quantize(colors=128, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE) if has_a',
  '               else im.convert("RGB").quantize(colors=160, method=Image.Quantize.MEDIANCUT))',
  '        o2 = io.BytesIO(); qim.save(o2, "PNG", optimize=True); buf = o2.getvalue()',
  'else: buf = raw',
  'print(json.dumps({"w": im.size[0], "h": im.size[1], "ow": ow, "oh": oh, "changed": changed, "ext": oext, "b64": base64.b64encode(buf).decode("ascii")}))'
].join('\n');

let _pyCmd = null;
function pythonCmd() {
  if (_pyCmd !== null) return _pyCmd;
  for (const c of [process.env.BXH_PYTHON || 'python', 'python3']) {
    try { execFileSync(c, ['-c', 'import PIL'], { stdio: 'ignore' }); _pyCmd = c; return c; }
    catch (_) {}
  }
  _pyCmd = '';
  return '';
}

/** 返回 {raw, ext, w, h, origW, origH, changed}；不支持的格式或环境回退原图 */
function processImage(raw, ext, params) {
  const e = normExt(ext);
  const py = pythonCmd();
  if (!py || e === 'svg' || e === 'gif') {
    return { raw, ext: e, w: 0, h: 0, origW: 0, origH: 0, changed: false };
  }
  try {
    const out = execFileSync(py, ['-c', PY_CODE, e, JSON.stringify(params || {})], {
      input: Buffer.from(raw).toString('base64') + '\n',
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 30000
    });
    const j = JSON.parse(out.trim().split('\n').pop());
    return {
      raw: Buffer.from(j.b64, 'base64'), ext: j.ext,
      w: j.w, h: j.h, origW: j.ow, origH: j.oh, changed: !!j.changed
    };
  } catch (err) {
    console.error('[警告] 图片处理失败，回退原图: ' + err.message);
    return { raw, ext: e, w: 0, h: 0, origW: 0, origH: 0, changed: false };
  }
}

/** 构建期 Web 限尺（≤1920×1080）的便捷封装 */
function webImage(raw, ext) {
  return processImage(raw, ext, WEB_PARAMS);
}

// ---------- 参数化服务与磁盘缓存 ----------
let CACHE_DIR = '';
function setCacheDir(dir) { CACHE_DIR = dir; }
const h16 = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16);

function cachePath(srcPath, params) {
  if (!CACHE_DIR) return '';
  let st;
  try { st = fs.statSync(srcPath); } catch (_) { return ''; }
  const key = h16(srcPath + '|' + st.mtimeMs + '|' + st.size + '|' + JSON.stringify(params));
  const outExt = params.format === 'src' ? normExt(path.extname(srcPath)) : params.format;
  return path.join(CACHE_DIR, h16(srcPath), key + '.' + outExt);
}

/** 按参数读取图片：无参直出原图，有参走缓存/按需处理。返回 {code, raw, type, error} */
function renderImage(srcPath, searchParams) {
  const params = parseParams(searchParams);
  if (params.error) return { code: 400, error: params.error };
  let st;
  try { st = fs.statSync(srcPath); } catch (_) { return { code: 404, error: 'not found' }; }
  const srcExt = normExt(path.extname(srcPath));
  const mime = MIME[srcExt] || 'application/octet-stream';
  if (!params.needsProcess || srcExt === 'svg' || srcExt === 'gif') {
    return { code: 200, raw: fs.readFileSync(srcPath), type: mime };
  }
  const cf = cachePath(srcPath, params);
  if (cf && fs.existsSync(cf)) {
    return { code: 200, raw: fs.readFileSync(cf), type: MIME[normExt(path.extname(cf))] || mime };
  }
  const info = processImage(fs.readFileSync(srcPath), srcExt, params);
  const outType = MIME[info.ext] || mime;
  if (cf) {
    try {
      fs.mkdirSync(path.dirname(cf), { recursive: true });
      const tmp = cf + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, info.raw);
      fs.renameSync(tmp, cf);
    } catch (e) { console.error('[警告] 图片缓存写入失败: ' + e.message); }
  }
  return { code: 200, raw: info.raw, type: outType };
}

/** 删除某张原图对应的全部派生缓存 */
function purgeCacheFor(srcPath) {
  if (!CACHE_DIR) return;
  try { fs.rmSync(path.join(CACHE_DIR, h16(srcPath)), { recursive: true, force: true }); } catch (_) {}
}

/** 启动时清理过期/失效缓存（超过 30 天未访问） */
function pruneCache(maxAgeMs) {
  if (!CACHE_DIR || !fs.existsSync(CACHE_DIR)) return 0;
  const cutoff = Date.now() - (maxAgeMs || 30 * 24 * 3600 * 1000);
  let removed = 0;
  const walk = d => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else {
        try {
          const st = fs.statSync(f);
          if (st.atimeMs < cutoff || st.mtimeMs < cutoff) { fs.unlinkSync(f); removed++; }
        } catch (_) {}
      }
    }
  };
  walk(CACHE_DIR);
  return removed;
}

module.exports = {
  WEB_MAX_W, WEB_MAX_H, WEB_MAX_BYTES, ORIG_MAX_BYTES, MAX_DIM, WEB_PARAMS, THUMB_PARAMS,
  MIME, normExt, toDataUri, parseDataUri,
  imgUrl, webUrl, thumbUrl, origOf, parseParams, processImage, webImage,
  setCacheDir, renderImage, pruneCache, purgeCacheFor
};

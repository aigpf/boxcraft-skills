#!/usr/bin/env node
/**
 * 本地设计库服务 —— 零依赖，Node 原生 http 实现（仅监听 127.0.0.1）。
 *
 * 页面由本服务静态托管，页面与 API 同源（http://127.0.0.1:7107），
 * 不再走 WorkBuddy 的静态预览服务。
 *
 * 目录（默认 <工作区>/_bxh-data/_library，可用 --lib 覆盖）：
 *   workbench.html / 我的设计.html / designs/<id>/{design.json,data.js,preview.html,thumb-box.svg,thumb.png}
 *   thumb-box.svg 盒型默认缩略图；thumb.png 改稿后的设计稿截图（存在时优先）
 *   designs/<id>/draft.json   草稿落盘（agent 固化直接读它）
 *   assets/<file>             用户上传的全局共享素材文件（所有盒型可见）
 *   assets/index.json         全局素材库清单（含类型/名称/哈希，SVG 文本内联）
 *
 * 接口：
 *   GET    /health                     健康检查
 *   GET    /api/designs                列出注册表
 *   POST   /api/design/delete  {id}    删目录 + 同步注册表 + 重建列表页
 *   POST   /api/design/patch   {id,patch} 改 design.json 顶层字段
 *   POST   /api/design/derive  {id,variant,accent,title} 以当前设计为母版派生同系列新设计
 *   GET    /api/draft?id=<id>          读草稿（不存在返回 {draft:null}）
 *   POST   /api/draft           {id,draft} 写草稿（落盘到 designs/<id>/draft.json）
 *   DELETE /api/draft?id=<id>          删草稿
 *   POST   /api/thumb          {id,png} 存设计稿截图；{id,clear:true} 恢复盒型默认缩略图
 *   GET    /api/assets                 列出全局共享素材（位图/矢量）
 *   POST   /api/asset          {name,dataSrc,kind} 存一张素材到全局库（内容去重）
 *   DELETE /api/asset?id=<id>          从全局库删除素材
 *   GET    /assets/<file>?w=&h=&fit=&q=&format=   读素材文件（参数化图片处理）
 *   GET    /api/textures               列出全局共享纹理（与素材库分开存储）
 *   POST   /api/texture        {name,dataSrc} 存一张纹理到纹理库（内容去重）
 *   DELETE /api/texture?id=<id>        从纹理库删除纹理
 *   GET    /textures/<file>?...         读纹理文件
 *   GET    /api/ai-textures            列出在线 AI 生成的纹理（「AI纹理」页签）
 *   POST   /api/ai-texture     {name,dataSrc} 存一张 AI 纹理（内容去重）
 *   DELETE /api/ai-texture?id=<id>     从 AI 纹理库删除
 *   GET    /ai-textures/<file>?...     读 AI 纹理文件
 *   GET    /api/ai-assets              列出在线 AI 生成的图片 / 矢量（「AI生图」页签）
 *   POST   /api/ai-asset       {name,kind,dataSrc} 存一张 AI 图片或 SVG 矢量（内容去重）
 *   DELETE /api/ai-asset?id=<id>       从 AI 生图库删除
 *   GET    /ai-assets/<file>?...       读 AI 生图文件
 *   POST   /api/ai-save        {type,name,dataSrc} 统一入库：texture→AI纹理；bitmap/vector→AI生图
 *   GET    /api/fonts                 查询内置 5 款阿里妈妈字体与自定义导入字体的状态与进度
 *   POST   /api/font-download  {key} 按需从 OSS 下载字体到 <lib>/fonts/（校验 wOF2 魔数）
 *   POST   /api/font-import    {fontData,fontName,thumbData,name} 导入用户自定义字体（仅字体文件必填，落盘并写入 fonts/custom.json）
 *   DELETE /api/font-delete?key=  删除自定义字体（仅 custom.json 中的条目，同时清理字体文件与缩略图）
 *   GET    /fonts/<file>              读取已下载字体（font/woff2、woff、ttf、otf）与自定义缩略图
 *   GET    /api/quote-config           读取全局报价配置（不存在返回 config:null）
 *   POST   /api/quote-config  {config} 校验并写入全局报价配置，工作台刷新后字段直接生效
 *
 * 参数化图片（OSS 模式）：每个图片只存一份原图 <dir>/<file>，不加参数即原图（PDF / 导出用）；
 *   ?w=1920&h=1080&fit=limit 等比限尺（Web 默认）；?w=240&h=240&fit=cover 居中裁切缩略图；
 *   ?format=webp&q=85 格式与质量。派生结果按「原图 mtime+size + 参数」缓存到 <lib>/_imgcache/。
 *
 * 安全：只绑 127.0.0.1；id 白名单；静态路径穿越防护；参数白名单；body 上限 30MB。
 * 删除后直接调用 Node 版 bxh-core.renderGallery 重建列表页，零子进程、零 Python 依赖。
 *
 * 启动：node scripts/library_server.js [--port 7107] [--lib <dir>]
 */
'use strict';

const http = require('http');
const https = require('https');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const CORE = require('./bxh-core');
const IMG = require('./img_service');

const HERE = __dirname;
const SKILL_ROOT = path.resolve(HERE, '..');
const DEFAULT_LIB = path.resolve(SKILL_ROOT, '..', '_bxh-data', '_library');
const PANEL_VIEW = path.resolve(SKILL_ROOT, '..', '_panel_view');
const REGISTRY = path.join(os.homedir(), '.workbuddy', 'baoxiaohe-library', 'registry.json');
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_\-]{0,127}$/;
const MAX_BODY = 30 * 1024 * 1024;
const draftWriteChains = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8'
};

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const PORT = parseInt(arg('--port', '7107'), 10);
const LIB = path.resolve(arg('--lib', DEFAULT_LIB));
const ASSETS = path.join(LIB, 'assets');
const ASSET_INDEX = path.join(ASSETS, 'index.json');
const TEXTURES = path.join(LIB, 'textures');
const TEXTURE_INDEX = path.join(TEXTURES, 'index.json');
// 在线 AI 生图双库：纹理存 ai_textures/，图片 / 矢量存 ai_assets/；与用户手动上传库完全分离
const AI_TEXTURES = path.join(LIB, 'ai_textures');
const AI_TEXTURE_INDEX = path.join(AI_TEXTURES, 'index.json');
const AI_ASSETS = path.join(LIB, 'ai_assets');
const AI_ASSET_INDEX = path.join(AI_ASSETS, 'index.json');
// 单原图上限；派生图缓存与图片服务共用
const MAX_ORIG = IMG.ORIG_MAX_BYTES;
const CACHE_DIR = path.join(LIB, '_imgcache');
IMG.setCacheDir(CACHE_DIR);
// 字体库：按需从 OSS 下载到 <lib>/fonts/，工作台用角标显示「未下载 / 已下载」与进度
const FONTS = path.join(LIB, 'fonts');
const FONT_DEFS = JSON.parse(fs.readFileSync(path.join(SKILL_ROOT, 'templates', 'font-catalog.json'), 'utf8'));
const FONT_MAP = new Map(FONT_DEFS.map(f => [f.key, f]));
const CUSTOM_FONT_INDEX = path.join(FONTS, 'custom.json');
const FONT_TASKS = new Map();
const FONT_ERRORS = new Map();
function loadCustomFontDefs(){
  try {
    const arr = JSON.parse(fs.readFileSync(CUSTOM_FONT_INDEX, 'utf8'));
    if(!Array.isArray(arr)) return [];
    return arr.filter(x => x && typeof x.key === 'string' && typeof x.file === 'string')
      .map(x => ({ key: x.key, name: x.name || x.origName || '自定义字体', file: x.file,
                   custom: true, thumbUrl: x.thumbUrl || null, origName: x.origName || '', created: x.created || 0 }));
  } catch(_){ return []; }
}
function allFontDefs(){
  return FONT_DEFS.concat(loadCustomFontDefs());
}
function saveCustomFontDef(def){
  const list = loadCustomFontDefs().filter(x => x.key !== def.key);
  list.push(def);
  fs.mkdirSync(FONTS, { recursive: true });
  const tmp = CUSTOM_FONT_INDEX + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
  fs.renameSync(tmp, CUSTOM_FONT_INDEX);
}
function parseDataUri(s){
  const m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(String(s || ''));
  if(!m) return null;
  try { return { mime: (m[1] || '').toLowerCase(), buf: Buffer.from(m[3], m[2] ? 'base64' : 'utf8') }; }
  catch(_){ return null; }
}
function fontExtByMagic(buf){
  if(buf.length < 4) return null;
  const sig = buf.slice(0, 4);
  if(sig.toString('ascii') === 'wOF2') return '.woff2';
  if(sig.toString('ascii') === 'wOFF') return '.woff';
  if(sig.toString('ascii') === 'OTTO') return '.otf';
  if(sig[0] === 0 && sig[1] === 1 && sig[2] === 0 && sig[3] === 0) return '.ttf';
  if(sig.toString('ascii') === 'true' || sig.toString('ascii') === 'typ1') return '.ttf';
  return null;
}
function importCustomFont(body){
  const fontPart = parseDataUri(body && body.fontData);
  if(!fontPart) return { error: '请选择有效的字体文件（woff2 / woff / ttf / otf）', code: 400 };
  if(fontPart.buf.length < 1024 || fontPart.buf.length > 20 * 1024 * 1024)
    return { error: '字体文件大小需在 1KB ~ 20MB 之间', code: 400 };
  const ext = fontExtByMagic(fontPart.buf);
  if(!ext) return { error: '无法识别字体格式，仅支持 woff2 / woff / ttf / otf', code: 400 };
  let thumbUrl = null;
  if(body && body.thumbData){
    const th = parseDataUri(body.thumbData);
    if(!th || !/^image\//.test(th.mime)) return { error: '缩略图格式无效', code: 400 };
    if(th.buf.length > 2 * 1024 * 1024) return { error: '缩略图不能超过 2MB', code: 400 };
    const mimeExt = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/svg+xml': '.svg' }[th.mime];
    if(!mimeExt) return { error: '缩略图仅支持 PNG / JPG / WebP / SVG', code: 400 };
    const thumbKey = 'custom_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    const thumbFile = thumbKey + '.thumb' + mimeExt;
    fs.mkdirSync(FONTS, { recursive: true });
    fs.writeFileSync(path.join(FONTS, thumbFile), th.buf);
    thumbUrl = '/fonts/' + encodeURIComponent(thumbFile);
  }
  const key = 'custom_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  const file = key + ext;
  fs.mkdirSync(FONTS, { recursive: true });
  fs.writeFileSync(path.join(FONTS, file), fontPart.buf);
  const origName = String((body && body.fontName) || '').replace(/\.[^.]+$/, '').trim();
  const name = String((body && body.name) || '').trim() || origName || '自定义字体';
  const def = { key, name, file, custom: true, thumbUrl, origName, created: Date.now() };
  saveCustomFontDef(def);
  return { font: fontStatusOf(def) };
}
function deleteCustomFont(key){
  const k = String(key || '');
  if(!/^[A-Za-z0-9_\-.]{1,120}$/.test(k)) return { error: 'invalid font key', code: 400 };
  const list = loadCustomFontDefs();
  const def = list.find(x => x.key === k);
  if(!def) return { error: '自定义字体不存在', code: 404 };
  const files = [def.file];
  if(def.thumbUrl){
    const tf = decodeURIComponent(String(def.thumbUrl).replace(/^\/fonts\//, ''));
    if(tf) files.push(tf);
  }
  for(const f of files){
    const full = path.resolve(FONTS, f);
    if(full.startsWith(FONTS + path.sep)){
      try { fs.unlinkSync(full); } catch(_){}
    }
  }
  const rest = list.filter(x => x.key !== k);
  const tmp = CUSTOM_FONT_INDEX + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(rest, null, 2), 'utf8');
  fs.renameSync(tmp, CUSTOM_FONT_INDEX);
  return { deleted: k, remaining: rest.length };
}

// ---------- 基础工具 ----------
function send(res, code, obj, type) {
  const body = type === 'raw' ? obj : Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, {
    'Content-Type': type || 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(body);
}
const ok = (res, o) => send(res, 200, Object.assign({ ok: true }, o));
const fail = (res, code, msg) => send(res, code, { ok: false, error: msg });

function readBody(req) {
  return new Promise(resolve => {
    const chunks = []; let n = 0;
    req.on('data', c => {
      n += c.length;
      if (n > MAX_BODY) { resolve(null); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (_) { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}

function readJson(file, def) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (_) { return def; }
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');
}
function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
function loadRegistry() { const v = readJson(REGISTRY, []); return Array.isArray(v) ? v : []; }
function saveRegistry(items) { writeJson(REGISTRY, items); }
function designDir(id) { return path.join(LIB, 'designs', id); }
/** 工作台标签完整标题（与前端 updatePageTitle 同口径；优先草稿里的当前尺寸） */
function workbenchTitle(id) {
  const d = readJson(path.join(designDir(id), 'design.json'), null);
  if (!d || typeof d !== 'object') return null;
  const boxName = (d.box && d.box.name) || '包装盒';
  const designName = String((d.meta && d.meta.title) || boxName || '未命名设计').trim();
  const typePart = boxName && boxName !== designName && !designName.includes(boxName) ? '（' + boxName + '）' : '';
  let p = (d.box && d.box.params) || {};
  try {
    const dr = readJson(path.join(designDir(id), 'draft.json'), null);
    const dp = dr && dr.draft && dr.draft.params;
    if (dp && (dp.L || dp.W || dp.H)) p = dp;
  } catch (_) {}
  const fmt = v => Number(v) > 0 ? String(Number(Number(v).toFixed(1))) : '';
  const dims = ['L', 'W', 'H'].map(k => fmt(p[k]));
  const size = dims.every(Boolean) ? dims.join('×') + ' mm' : '';
  const parts = ['盒子工坊-' + designName + typePart];
  if (size) parts.push(size);
  if (id) parts.push(id);
  return parts.join(' · ');
}

/** 全局共享素材库：清单落盘在 assets/index.json；兼容旧目录直接扫文件。 */
function loadAssetIndex() {
  try {
    const idx = readJson(ASSET_INDEX, null);
    if (idx && Array.isArray(idx.items)) return idx.items;
  } catch (_) {}
  let files = [];
  try { files = fs.readdirSync(ASSETS).filter(f => /\.(png|jpe?g|webp|gif|svg)$/i.test(f)); }
  catch (_) {}
  return files.map(f => {
    const isSvg = /\.svg$/i.test(f);
    const item = {
      id: f, file: f, kind: isSvg ? 'vector' : 'bitmap',
      name: path.basename(f, path.extname(f)), hash: '', created: 0,
      url: '/assets/' + encodeURIComponent(f)
    };
    if (isSvg) {
      try { item.svg = fs.readFileSync(path.join(ASSETS, f), 'utf8'); } catch (_) {}
    }
    return item;
  });
}
function saveAssetIndex(items) { writeJson(ASSET_INDEX, { v: 2, items }); }

/** 统一视图：URL 带 Web 默认参数；去掉参数即原图。旧双分辨率字段全部移除 */
const LEGACY_FIELDS = ['origUrl', 'origBytes', 'origWidth', 'origHeight', 'width', 'height', 'compressed'];
function viewItem(x, route) {
  const o = Object.assign({}, x);
  for (const k of LEGACY_FIELDS) delete o[k];
  o.url = IMG.webUrl(route + encodeURIComponent(x.file));
  return o;
}
function assetView(x) { return viewItem(x, '/assets/'); }

/** 全局共享纹理库：与素材库位图分开存到 textures/，互不干扰。 */
function loadTextureIndex() {
  try {
    const idx = readJson(TEXTURE_INDEX, null);
    if (idx && Array.isArray(idx.items)) return idx.items;
  } catch (_) {}
  return [];
}
function saveTextureIndex(items) { writeJson(TEXTURE_INDEX, { v: 2, items }); }
function textureView(x) { return viewItem(x, '/textures/'); }

/** 在线 AI 生图双库：纹理 → ai_textures/，图片 / 矢量 → ai_assets/ */
function loadListIndex(indexFile) {
  const idx = readJson(indexFile, null);
  return idx && Array.isArray(idx.items) ? idx.items : [];
}
function saveListIndex(indexFile, items) { writeJson(indexFile, { v: 2, items }); }
function aiTextureView(x) { return viewItem(x, '/ai-textures/'); }
function aiAssetView(x) { return viewItem(x, '/ai-assets/'); }
function parseImageDataSrc(dataSrc, allowSvg) {
  const re = allowSvg
    ? /^data:image\/(png|jpe?g|webp|gif|svg\+xml)(?:;charset=[^;,]+)?(;base64)?,([^]*)$/i
    : /^data:image\/(png|jpe?g|webp)(?:;charset=[^;,]+)?(;base64)?,([^]*)$/i;
  const m = re.exec(String(dataSrc || ''));
  if (!m) return null;
  const mime = m[1].toLowerCase();
  let raw;
  try { raw = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8'); }
  catch (_) { return null; }
  if (!raw.length || raw.length > MAX_ORIG) return null;
  return { mime, raw, isSvg: mime === 'svg+xml' };
}
/** 统一入库；返回 {item, duplicate} 或 {error, code} */
function addAiLibraryItem(kind, name, dataSrc) {
  const isTex = kind === 'texture';
  const dir = isTex ? AI_TEXTURES : AI_ASSETS;
  const indexFile = isTex ? AI_TEXTURE_INDEX : AI_ASSET_INDEX;
  const view = isTex ? aiTextureView : aiAssetView;
  const parsed = parseImageDataSrc(dataSrc, !isTex);
  if (!parsed) return { error: 'invalid image dataSrc (JPG/PNG/WebP ≤3MB' + (isTex ? '' : ' or SVG') + ')', code: 400 };
  const { mime, raw, isSvg } = parsed;
  const finalKind = isTex ? 'texture' : (isSvg || kind === 'vector' ? 'vector' : 'bitmap');
  if ((finalKind === 'vector') !== isSvg) return { error: 'vector must be svg; bitmap must not be svg', code: 400 };
  let svgText = '';
  if (isSvg) {
    svgText = raw.toString('utf8');
    if (!/<svg[\s>]/i.test(svgText) || /<script|<\/script|<foreignobject|\son[a-z]+\s*=/i.test(svgText))
      return { error: 'unsafe svg', code: 400 };
  }
  const ext = mime === 'jpeg' ? 'jpg' : (isSvg ? 'svg' : mime);
  const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
  const items = loadListIndex(indexFile);
  const dup = items.find(x => x.hash === hash);
  if (dup) return { item: view(dup), duplicate: true };
  const stem = hash + '-' + Date.now().toString(36);
  const fallbackName = isTex ? 'AI纹理' : 'AI生图';
  const cleanName = String(name || '').trim().slice(0, 80) || fallbackName;
  const file = stem + '.' + ext;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), raw);
  const item = {
    id: file, file, kind: finalKind, name: cleanName, hash,
    created: Date.now(), bytes: raw.length, origin: 'ai'
  };
  if (isSvg) item.svg = svgText;
  items.push(item);
  saveListIndex(indexFile, items);
  return { item: view(item), duplicate: false };
}
/** 一次性收敛旧双文件库：orig/ 原图覆盖 Web 副本，删除 orig/ 与旧索引字段 */
function upgradeLibraryToSingleSource() {
  const dirs = [
    [ASSETS, ASSET_INDEX], [TEXTURES, TEXTURE_INDEX],
    [AI_TEXTURES, AI_TEXTURE_INDEX], [AI_ASSETS, AI_ASSET_INDEX]
  ];
  for (const [dir, indexFile] of dirs) {
    const origDir = path.join(dir, 'orig');
    if (fs.existsSync(origDir)) {
      let files = [];
      try { files = fs.readdirSync(origDir); } catch (_) {}
      for (const f of files) {
        const o = path.join(origDir, f);
        try { if (fs.statSync(o).isFile()) fs.copyFileSync(o, path.join(dir, f)); } catch (_) {}
      }
      try { fs.rmSync(origDir, { recursive: true, force: true }); } catch (_) {}
    }
    const items = loadListIndex(indexFile);
    let dirty = false;
    for (const item of items) {
      if (!item || !item.file) continue;
      for (const k of LEGACY_FIELDS) if (k in item) { delete item[k]; dirty = true; }
      let bytes = 0;
      try { bytes = fs.statSync(path.join(dir, item.file)).size; } catch (_) {}
      if (bytes && item.bytes !== bytes) { item.bytes = bytes; dirty = true; }
    }
    if (dirty) saveListIndex(indexFile, items);
  }
}

function deleteAiLibraryItem(isTex, id) {
  const dir = isTex ? AI_TEXTURES : AI_ASSETS;
  const indexFile = isTex ? AI_TEXTURE_INDEX : AI_ASSET_INDEX;
  const items = loadListIndex(indexFile);
  const idx = items.findIndex(x => x.id === id || x.file === id);
  if (idx < 0) return null;
  const item = items[idx];
  const f = path.join(dir, item.file);
  try { fs.unlinkSync(f); } catch (_) {}
  IMG.purgeCacheFor(f);
  items.splice(idx, 1);
  saveListIndex(indexFile, items);
  return item;
}

/** 静态路径穿越防护：解析后必须仍在 root 内。 */
function safeJoin(root, rel) {
  const target = path.resolve(root, '.' + path.sep + decodeURIComponent(rel));
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  return target;
}

/** 删除设计后重建「我的设计.html」，避免已删卡片幽灵复活。 */
function rebuildListPages(done) {
  try {
    CORE.renderGallery(LIB);
    if (fs.existsSync(PANEL_VIEW)) CORE.renderGallery(PANEL_VIEW);
  } catch (err) {
    console.error('[警告] 重建列表页失败: ' + err.message);
  }
  if (done) done();
}

/** 读取 <lib>/library-meta.js 内联的盒型/材质元数据（派生页离线可用）。 */
function loadLibMeta() {
  try {
    const txt = fs.readFileSync(path.join(LIB, 'library-meta.js'), 'utf8');
    const i = txt.indexOf('=');
    if (i < 0) return { materials: [] };
    return JSON.parse(txt.slice(i + 1).replace(/;\s*$/, ''));
  } catch (_) { return { materials: [] }; }
}

/** 从母版 data.js 读取构建期刀版快照（同盒型同尺寸，派生复用，无需联网）。 */
function readBundledDieline(dir) {
  try {
    const txt = fs.readFileSync(path.join(dir, 'data.js'), 'utf8');
    const key = 'window.__BXH_DATA__=';
    const a = txt.indexOf(key), b = txt.indexOf(';window.__BXH_ORIG_MAP__=', a);
    if (a < 0 || b < a) return null;
    return JSON.parse(txt.slice(a + key.length, b)).dieline || null;
  } catch (_) { return null; }
}

/** v1.1.0 轻量「派生同系列」：以母版当前效果（设计稿 + 草稿）为底，继承版式/主色/组合结构，仅替换款式变量。 */
function deriveSeriesDesign(masterId, variant, accent, titleIn) {
  const srcDir = designDir(masterId);
  const dp = path.join(srcDir, 'design.json');
  if (!fs.existsSync(dp)) return { error: '母版设计不存在', code: 404 };
  const d = JSON.parse(fs.readFileSync(dp, 'utf8'));
  const dr = readJson(path.join(srcDir, 'draft.json'), null);
  const aid = String((d.box || {}).id || '');
  // 与发布固化同口径：以用户在工作台看到的草稿状态为母版
  if (dr && dr.surface && d.style) d.style.surface = dr.surface;
  if (dr && dr.finish && d.style) d.style.finish = dr.finish;
  if (dr && dr.paperId && d.style && d.style.palette) d.style.palette.paper = dr.paperId;
  if (dr && dr.params && dr.params[aid] && d.box) d.box.params = Object.assign({}, d.box.params, dr.params[aid]);
  const mFloats = dr && dr.artByDef && dr.artByDef[aid] && dr.artByDef[aid].floats;
  if (mFloats) d.floats = JSON.parse(JSON.stringify(mFloats));

  const base = masterId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96);
  let newId = base + '-s' + crypto.randomBytes(3).toString('hex');
  while (fs.existsSync(designDir(newId))) newId = base + '-s' + crypto.randomBytes(3).toString('hex');
  const today = CORE.nowStr().slice(0, 10);
  const masterTitle = String((d.meta || {}).title || masterId);
  const newTitle = String(titleIn || '').trim() || (masterTitle + ' · ' + variant);
  d.meta = Object.assign({}, d.meta, {
    design_id: newId, title: newTitle, created_at: today, updated_at: today, revision: 0
  });
  d.series = { masterId, variant };
  delete d.feedback;
  if (accent) {
    d.style = d.style || {};
    d.style.palette = Object.assign({}, d.style.palette, { accent });
    const surf = d.style.surface;
    if (surf) {
      if (surf.mode === 'color') surf.color = accent;
      else if (surf.front && surf.front.mode === 'color') surf.front.color = accent;
    }
  }

  const dir = designDir(newId);
  fs.mkdirSync(dir, { recursive: true });
  CORE.writeJson(path.join(dir, 'design.json'), d);
  const wd = CORE.webifyDesign(d, dir);
  CORE.writeJson(path.join(dir, 'orig-map.json'), wd.origMap);
  const dieline = readBundledDieline(srcDir);
  const meta = loadLibMeta();
  const payload = { design: wd.design, meta: { materials: meta.materials || [] }, isPreview: false };
  if (dieline) payload.dieline = dieline;
  fs.writeFileSync(path.join(dir, 'data.js'),
    'window.__BXH_DATA__=' + CORE.safeJson(payload) + ';window.__BXH_ORIG_MAP__=' + CORE.safeJson(wd.origMap) + ';', 'utf8');
  const origTag = '<script id="bxh-orig-map">window.__BXH_ORIG_MAP__=' + CORE.safeJson(wd.origMap) + ';</script>';
  fs.writeFileSync(path.join(dir, 'preview.html'),
    CORE.buildPreview(wd.design, meta, dieline, true).replace('</head>', origTag + '\n</head>'), 'utf8');
  const boxSvg = dieline ? CORE.boxThumbSvg(dieline) : '';
  if (boxSvg) fs.writeFileSync(path.join(dir, 'thumb-box.svg'), boxSvg, 'utf8');
  else {
    const srcThumb = path.join(srcDir, 'thumb-box.svg');
    if (fs.existsSync(srcThumb)) fs.copyFileSync(srcThumb, path.join(dir, 'thumb-box.svg'));
  }

  const reg = loadRegistry();
  const masterItem = reg.find(x => String(x.id) === masterId) || {};
  const entry = Object.assign({}, masterItem, {
    id: newId, title: newTitle, pageName: String((d.box || {}).name || masterItem.pageName || '包装盒'),
    boxId: aid, thumb: `designs/${newId}/thumb-box.svg`,
    workbench: path.join(LIB, 'workbench.html').replace(/\\/g, '/') + '?id=' + newId,
    preview: path.join(dir, 'preview.html').replace(/\\/g, '/'),
    design: path.join(dir, 'design.json').replace(/\\/g, '/'),
    updated: CORE.nowStr(), series: d.series
  });
  CORE.saveRegistry([...reg.filter(x => String(x.id) !== newId), entry]);
  rebuildListPages();
  return { id: newId, title: newTitle, href: 'workbench.html?id=' + encodeURIComponent(newId), series: d.series };
}

// ---------- 静态托管 ----------
function serveStatic(req, res, pathname, rootOverride, prefix) {
  let root = rootOverride || LIB;
  let rel = rootOverride && prefix ? pathname.slice(prefix.length) : pathname;
  if (!rootOverride && (rel === '/' || rel === '')) rel = '/我的设计.html';
  if (!rel.startsWith('/')) rel = '/' + rel;
  const file = safeJoin(root, rel);
  if (!file) return fail(res, 403, 'forbidden');
  let st;
  try { st = fs.statSync(file); }
  catch (_) { return fail(res, 404, 'not found'); }
  if (st.isDirectory()) return serveStatic(req, res, path.posix.join(rel, 'index.html'), root, '');
  const ext = path.extname(file).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    // 工作台可能由 file:// 或内置预览面板（非 7107 源）打开：
    // 静态库图被 fetch() 读取转 data URI 时需带 CORS，否则 AI 生图/纹理点击无反应
    'Access-Control-Allow-Origin': '*'
  };
  // 字体文件按文件内容时间生成 ETag，避免每次刷新工作台都重复传输 2MB+ 的 woff2
  if (ext === '.woff2' || ext === '.woff' || ext === '.ttf' || ext === '.otf') {
    const etag = '"' + st.size.toString(16) + '-' + Math.floor(st.mtimeMs).toString(16) + '"';
    headers['ETag'] = etag;
    headers['Cache-Control'] = 'public, max-age=3600';
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': headers['Cache-Control'], 'Access-Control-Allow-Origin': '*' });
      return res.end();
    }
  }
  // 用户 SVG 以图片方式隔离，禁止脚本执行
  if (ext === '.svg') headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  // 工作台：首帧 HTML 直接注入完整设计标题（设计名 + 当前尺寸 + 设计稿 ID）
  if (!rootOverride && pathname === '/workbench.html') {
    let id = '';
    try { id = String(new URL(req.url, 'http://127.0.0.1').searchParams.get('id') || '').trim(); } catch (_) {}
    const title = SAFE_ID.test(id) ? workbenchTitle(id) : null;
    if (title) {
      const safe = title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const html = fs.readFileSync(file, 'utf8').replace(/<title>[\s\S]*?<\/title>/, '<title>' + safe + '</title>');
      const buf = Buffer.from(html, 'utf8');
      res.writeHead(200, Object.assign({}, headers, { 'Content-Length': buf.length }));
      res.end(buf);
      return;
    }
  }
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}

/** 参数化图片路由：同一地址按查询参数返回缩略图 / Web 限尺图 / 原图 */
function serveImageRoute(req, res, pathname, root, prefix) {
  const rel = pathname.slice(prefix.length);
  if (!rel || rel.includes('/orig/')) return fail(res, 404, 'not found');
  const file = safeJoin(root, rel);
  if (!file || path.basename(file) === 'index.json') return fail(res, 403, 'forbidden');
  const u = new URL(req.url, 'http://127.0.0.1');
  const out = IMG.renderImage(file, u.searchParams);
  if (out.code !== 200) return fail(res, out.code, out.error || 'error');
  const headers = {
    'Content-Type': out.type,
    'Content-Length': out.raw.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*'
  };
  if (/\.svg$/i.test(file)) headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  res.writeHead(200, headers);
  res.end(out.raw);
}

// ---------- 按需字体下载 ----------
// 通过 HTTPS_PROXY（若配置）做 CONNECT 隧道；OSS 桶启用了 Referer 策略，请求头需带 Referer
function openFontStream(targetUrl, onResponse, onError) {
  let u;
  try { u = new URL(targetUrl); } catch (e) { return onError(e); }
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  const noProxy = String(process.env.NO_PROXY || '').split(',').map(s => s.trim()).filter(Boolean);
  const bypass = noProxy.some(r => r === '*' || r === u.hostname || (r.startsWith('.') && u.hostname.endsWith(r)));
  const headers = {
    'Referer': 'http://127.0.0.1:' + PORT + '/',
    'User-Agent': 'Mozilla/5.0'
  };
  const startRequest = (createConnection) => {
    const req = https.request({
      host: u.hostname, path: u.pathname + u.search, method: 'GET',
      agent: false, timeout: 30000, headers,
      ...(createConnection ? { createConnection } : {})
    }, onResponse);
    req.on('timeout', () => req.destroy(new Error('字体下载超时')));
    req.on('error', onError);
    req.end();
  };
  if (!proxy || bypass || u.protocol !== 'https:') return startRequest(null);
  let pu;
  try { pu = new URL(proxy); } catch (e) { return startRequest(null); }
  const conn = http.request({
    host: pu.hostname, port: pu.port || 80, method: 'CONNECT',
    path: u.hostname + ':443', timeout: 15000
  });
  conn.on('connect', (r, socket) => {
    if (r.statusCode !== 200) { socket.destroy(); return onError(new Error('代理连接失败 HTTP ' + r.statusCode)); }
    const tlsSock = tls.connect({ socket, servername: u.hostname });
    tlsSock.on('error', onError);
    startRequest(() => tlsSock);
  });
  conn.on('timeout', () => conn.destroy(new Error('代理连接超时')));
  conn.on('error', onError);
  conn.end();
}
// 方圆体 OSS 原版为可变 woff2（2408604 B），当前 Chromium 可直接加载；
// 技能包受解压体积限制不再内置静态修复版。若个别旧内核 OTS 拒绝 VF 的 STAT 表，
// 可在运行目录 fonts/ 手动放一份静态实例化修复版 AlimamaFangYuanTiVF-Thin.fixed.woff2，
// 下载后会自动替换已知坏版。
function applyBundledFontFix(f, dest) {
  if (f.key !== 'fangyuan') return false;
  try {
    const fix = path.join(FONTS, 'AlimamaFangYuanTiVF-Thin.fixed.woff2');
    if (!fs.existsSync(fix)) return false;
    if (fs.statSync(dest).size !== 2408604) return false;   // 只替换已知坏版
    fs.copyFileSync(fix, dest);
    return true;
  } catch (_) { return false; }
}
function fontStatusOf(f) {
  const dest = path.join(FONTS, f.file);
  const part = dest + '.part';
  const sizeFile = dest + '.size';
  const task = FONT_TASKS.get(f.key);
  let downloaded = false, bytes = 0;
  try {
    let st = fs.statSync(dest);
    if (st.size > 1024) { if (applyBundledFontFix(f, dest)) st = fs.statSync(dest); downloaded = true; bytes = st.size; }
  } catch (_) {}
  let progress = null;
  if (!downloaded && (task || fs.existsSync(part))) {
    let done = (task && task.done) || 0, total = (task && task.total) || 0;
    try { done = fs.statSync(part).size; } catch (_) {}
    if (!total) { try { total = parseInt(fs.readFileSync(sizeFile, 'utf8'), 10) || 0; } catch (_) {} }
    progress = total > 0 ? Math.min(0.99, done / total) : null;
  }
  return {
    key: f.key, name: f.name, file: f.file,
    url: '/fonts/' + encodeURIComponent(f.file),
    custom: !!f.custom, thumbUrl: f.thumbUrl || null, origName: f.origName || '',
    downloaded, bytes, downloading: !downloaded && (!!task || fs.existsSync(part)),
    progress, error: FONT_ERRORS.get(f.key) || null
  };
}
function startFontDownload(key) {
  const f = FONT_MAP.get(key);
  if (!f) return { error: '未知字体', code: 400 };
  const dest = path.join(FONTS, f.file);
  const part = dest + '.part';
  const sizeFile = dest + '.size';
  try { const st = fs.statSync(dest); if (st.size > 1024) { FONT_ERRORS.delete(key); return { downloaded: true, bytes: st.size, cached: true }; } } catch (_) {}
  if (FONT_TASKS.has(key) || fs.existsSync(part)) return { started: true, downloading: true };
  fs.mkdirSync(FONTS, { recursive: true });
  FONT_ERRORS.delete(key);
  const task = { total: 0, done: 0, error: null };
  FONT_TASKS.set(key, task);
  const cleanup = () => { try { fs.unlinkSync(part); } catch (_) {} try { fs.unlinkSync(sizeFile); } catch (_) {} };
  const finish = (err) => {
    if (task.done > 0 && !err && !task.error) return;
    if (err) { FONT_ERRORS.set(key, err.message || String(err)); task.error = FONT_ERRORS.get(key); cleanup(); }
    FONT_TASKS.delete(key);
  };
  openFontStream(f.url, (up) => {
    if (up.statusCode !== 200) { up.resume(); return finish(new Error('上游 HTTP ' + up.statusCode)); }
    task.total = parseInt(up.headers['content-length'], 10) || 0;
    if (task.total) { try { fs.writeFileSync(sizeFile, String(task.total)); } catch (_) {} }
    const out = fs.createWriteStream(part);
    up.on('data', d => { task.done += d.length; });
    up.pipe(out);
    out.on('finish', () => {
      let sz = 0;
      try { sz = fs.statSync(part).size; } catch (_) {}
      let magic = '';
      try { const fd = fs.openSync(part, 'r'); const b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd); magic = b.toString('ascii'); } catch (_) {}
      if (sz > 1024 && magic === 'wOF2' && (!task.total || sz === task.total)) {
        try { fs.renameSync(part, dest); applyBundledFontFix(f, dest); cleanup(); task.done = sz; }
        catch (e) { finish(e); }
      } else {
        finish(new Error('字体文件校验失败'));
      }
      FONT_TASKS.delete(key);
    });
    out.on('error', finish);
    up.on('error', finish);
  }, finish);
  return { started: true, downloading: true };
}

// ---------- 全局报价配置（供 AI 联网查价后直接改字段，无需导入导出 JSON） ----------
const QUOTE_FILE = path.join(LIB, 'quote-config.json');
const QUOTE_PRINT = {
  digitalRate: [0, 1000], proPlate: [0, 100000], proSetup: [0, 100000],
  proRate: [0, 1000], proMin: [0, 100000], shareRate: [0, 1000], shareMin: [0, 100000]
};
const QUOTE_SURFACES = {
  none: ['rate', 'setup'], gloss: ['rate', 'setup'], matte: ['rate', 'setup'],
  varnish: ['rate', 'setup'], tactile: ['rate', 'setup']
};
const QUOTE_CRAFTS = {
  gilding: ['unit', 'setup'], emboss: ['unit', 'setup'],
  deboss: ['unit', 'setup'], uv: ['unit', 'setup']
};
const QUOTE_FORMINGS = ['glue', 'nail', 'stick', 'none'];
function quoteNum(v, min, max) {
  if (v === '' || v == null || typeof v === 'boolean') return false;
  const n = Number(v);
  return isFinite(n) && n >= min && n <= max;
}
function validateQuoteConfig(cfg) {
  const errs = [];
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return ['配置格式无效'];
  if (!Array.isArray(cfg.papers) || cfg.papers.length < 1 || cfg.papers.length > 30)
    errs.push('papers 必须是 1~30 行的数组');
  else {
    const seen = new Set();
    cfg.papers.forEach((p, i) => {
      const tag = 'papers[' + i + ']';
      if (!p || typeof p !== 'object') { errs.push(tag + ' 不是对象'); return; }
      const nm = String(p.name == null ? '' : p.name).trim();
      if (!nm || nm.length > 40) errs.push(tag + '.name 不能为空且不超过 40 字');
      else if (seen.has(nm)) errs.push(tag + '.name「' + nm + '」重复');
      seen.add(nm);
      if (!quoteNum(p.gsm, 1, 1200)) errs.push(tag + '.gsm 需在 1~1200');
      if (!quoteNum(p.price, 0.01, 1000)) errs.push(tag + '.price 需在 0.01~1000（元/斤）');
      if (!quoteNum(p.waste, 0, 0.8)) errs.push(tag + '.waste 需在 0~0.8（损耗率小数）');
    });
  }
  if (!cfg.print || typeof cfg.print !== 'object') errs.push('缺少 print');
  else Object.keys(QUOTE_PRINT).forEach(k => {
    const [lo, hi] = QUOTE_PRINT[k];
    if (!quoteNum(cfg.print[k], lo, hi)) errs.push('print.' + k + ' 需在 ' + lo + '~' + hi);
  });
  [['surfaces', QUOTE_SURFACES, 1000, 100000, 'rate', 'setup'],
   ['crafts', QUOTE_CRAFTS, 10000, 100000, 'unit', 'setup']].forEach(([sec, spec, aMax, sMax, aKey, sKey]) => {
    const obj = cfg[sec];
    if (!obj || typeof obj !== 'object') { errs.push('缺少 ' + sec); return; }
    Object.keys(spec).forEach(k => {
      const it = obj[k];
      if (!it || typeof it !== 'object') { errs.push(sec + '.' + k + ' 缺失'); return; }
      if (!quoteNum(it[aKey], 0, aMax)) errs.push(sec + '.' + k + '.' + aKey + ' 无效');
      if (!quoteNum(it[sKey], 0, sMax)) errs.push(sec + '.' + k + '.' + sKey + ' 无效');
    });
  });
  const fm = cfg.formings;
  if (!fm || typeof fm !== 'object') errs.push('缺少 formings');
  else QUOTE_FORMINGS.forEach(k => {
    if (!fm[k] || !quoteNum(fm[k].rate, 0, 1000)) errs.push('formings.' + k + '.rate 无效');
  });
  [['dieFee', 0, 100000], ['minOrder', 0, 10000000], ['profitPct', 0, 100], ['taxPct', 0, 100]]
    .forEach(([k, lo, hi]) => { if (!quoteNum(cfg[k], lo, hi)) errs.push(k + ' 需在 ' + lo + '~' + hi); });
  if (!Array.isArray(cfg.tiers) || cfg.tiers.length < 1 || cfg.tiers.length > 20 ||
      cfg.tiers.some(x => !/^\d+$/.test(String(x)) || Number(x) < 1 || Number(x) > 1000000) ||
      new Set(cfg.tiers.map(Number)).size !== cfg.tiers.length ||
      cfg.tiers.map(Number).some((v, i, a) => i && v <= a[i - 1]))
    errs.push('tiers 需为 1~20 个严格递增的正整数');
  return errs;
}

// ---------- 路由 ----------
async function handle(req, res) {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;
  const method = req.method || 'GET';

  if (method === 'OPTIONS') return send(res, 204, '');

  if (p === '/health') return ok(res, { service: 'bxh-library-node' });

  // 全局报价配置：AI 查价后直接调用本接口改字段，工作台刷新即生效
  if (p === '/api/quote-config') {
    if (method === 'GET') {
      const cfg = readJson(QUOTE_FILE, null);
      const st = cfg ? fs.statSync(QUOTE_FILE) : null;
      return ok(res, { config: cfg, updated: st ? st.mtime.toISOString() : null, file: 'quote-config.json' });
    }
    if (method === 'POST') {
      const body = await readBody(req);
      const cfg = body && body.config ? body.config : body;
      const errs = validateQuoteConfig(cfg);
      if (errs.length) return fail(res, 400, errs.slice(0, 5).join('；'));
      const tmp = QUOTE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
      fs.renameSync(tmp, QUOTE_FILE);
      return ok(res, { saved: true, config: cfg, updated: new Date().toISOString() });
    }
  }

  if (p === '/api/designs' && method === 'GET') {
    const items = loadRegistry();
    return ok(res, { designs: items.map(x => ({
      id: x.id, title: x.title, updated: x.updated
    })) });
  }

  if (p === '/api/design/delete' && method === 'POST') {
    const body = await readBody(req);
    const id = body && String(body.id || '');
    if (!SAFE_ID.test(id)) return fail(res, 400, 'invalid id');
    const dir = designDir(id);
    if (!fs.existsSync(path.join(dir, 'design.json'))) return fail(res, 404, 'design not found on disk');
    try { fs.rmSync(dir, { recursive: true, force: true }); }
    catch (e) { return fail(res, 500, 'delete failed: ' + e.message); }
    saveRegistry(loadRegistry().filter(x => String(x.id) !== id));
    rebuildListPages();
    return ok(res, { deleted: id, remaining: loadRegistry().length });
  }

  if (p === '/api/design/patch' && method === 'POST') {
    const body = await readBody(req);
    const id = body && String(body.id || '');
    const patch = body && body.patch;
    if (!SAFE_ID.test(id) || !patch || typeof patch !== 'object' || Array.isArray(patch))
      return fail(res, 400, 'invalid id or patch');
    const dp = path.join(designDir(id), 'design.json');
    if (!fs.existsSync(dp)) return fail(res, 404, 'design.json not found');
    const design = readJson(dp, {});
    writeJson(dp, Object.assign(design, patch));
    return ok(res, { patched: id, fields: Object.keys(patch).sort() });
  }

  if (p === '/api/design/derive' && method === 'POST') {
    const body = await readBody(req);
    const id = body && String(body.id || '');
    const variant = body && String(body.variant || '').trim();
    const accent = body && String(body.accent || '').trim();
    const titleIn = body && String(body.title || '').trim();
    if (!SAFE_ID.test(id) || !variant || variant.length > 40)
      return fail(res, 400, 'invalid id or variant');
    if (accent && !/^#[0-9a-fA-F]{6}$/.test(accent))
      return fail(res, 400, 'invalid accent color');
    if (titleIn.length > 80) return fail(res, 400, 'title too long');
    try {
      const out = deriveSeriesDesign(id, variant, accent, titleIn);
      if (out.error) return fail(res, out.code || 400, out.error);
      return ok(res, out);
    } catch (e) { return fail(res, 500, 'derive failed: ' + e.message); }
  }

  // 草稿：落盘到 designs/<id>/draft.json，agent 固化直接读它
  if (p === '/api/draft') {
    if (method === 'GET') {
      const id = String(u.searchParams.get('id') || '');
      if (!SAFE_ID.test(id)) return fail(res, 400, 'invalid id');
      const draft = readJson(path.join(designDir(id), 'draft.json'), null);
      return ok(res, { draft });
    }
    if (method === 'POST') {
      const body = await readBody(req);
      const id = body && String(body.id || '');
      if (!SAFE_ID.test(id) || !body || !body.draft || typeof body.draft !== 'object')
        return fail(res, 400, 'invalid id or draft');
      if (!fs.existsSync(designDir(id))) return fail(res, 404, 'design not found');
      // 同一设计串行 + 原子写：避免重复大草稿并发 POST 互相踩踏 / 写出半截文件
      const target = path.join(designDir(id), 'draft.json');
      const prev = draftWriteChains.get(id) || Promise.resolve();
      const cur = prev.then(() => writeJsonAtomic(target, body.draft));
      draftWriteChains.set(id, cur);
      cur.catch(() => {}).finally(() => { if (draftWriteChains.get(id) === cur) draftWriteChains.delete(id); });
      try { await cur; } catch(e) { return fail(res, 500, 'draft write failed: ' + e.message); }
      return ok(res, { saved: id, bytes: JSON.stringify(body.draft).length });
    }
    if (method === 'DELETE') {
      const id = String(u.searchParams.get('id') || '');
      if (!SAFE_ID.test(id)) return fail(res, 400, 'invalid id');
      const f = path.join(designDir(id), 'draft.json');
      if (fs.existsSync(f)) fs.unlinkSync(f);
      return ok(res, { deleted: id });
    }
  }

  // 设计稿截图：改过稿子的设计存 thumb.png，列表页优先于盒型默认 thumb-box.svg
  if (p === '/api/thumb' && method === 'POST') {
    const body = await readBody(req);
    const id = body && String(body.id || '');
    if (!SAFE_ID.test(id)) return fail(res, 400, 'invalid id');
    const dir = designDir(id);
    const f = path.join(dir, 'thumb.png');
    if (body && body.clear === true) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
      rebuildListPages();
      return ok(res, { cleared: id });
    }
    const png = String((body && body.png) || '');
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/i.exec(png);
    if (!m) return fail(res, 400, 'invalid png');
    const raw = Buffer.from(m[1], 'base64');
    if (raw.length > MAX_ORIG) return fail(res, 413, 'thumb too large (max 24MB)');
    if (!fs.existsSync(dir)) return fail(res, 404, 'design not found');
    fs.writeFileSync(f, raw);
    IMG.purgeCacheFor(f);
    rebuildListPages();
    return ok(res, { saved: id, bytes: raw.length });
  }

  if (p === '/api/assets' && method === 'GET') {
    return ok(res, { assets: loadAssetIndex().map(assetView) });
  }

  // 全局共享素材：所有盒型共用同一份上传库（位图 / 纹理 / SVG 矢量）
  if (p === '/api/asset' && method === 'POST') {
    const body = await readBody(req);
    const name = String((body && body.name) || '素材').trim().slice(0, 80);
    const dataSrc = String((body && body.dataSrc) || '');
    const kind = body && body.kind === 'vector' ? 'vector' : 'bitmap';
    const m = /^data:image\/(png|jpe?g|webp|gif|svg\+xml)(?:;charset=[^;,]+)?(;base64)?,([^]*)$/i.exec(dataSrc);
    if (!m) return fail(res, 400, 'invalid image dataSrc');
    const mime = m[1].toLowerCase();
    const isSvg = mime === 'svg+xml';
    if (kind === 'vector' && !isSvg) return fail(res, 400, 'vector asset must be svg');
    let raw;
    try {
      raw = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
    } catch (_) { return fail(res, 400, 'invalid image encoding'); }
    if (!raw.length) return fail(res, 400, 'empty image');
    if (raw.length > MAX_ORIG) return fail(res, 413, 'image too large (max 24MB)');

    let svgText = '';
    if (isSvg) {
      svgText = raw.toString('utf8');
      if (!/<svg[\s>]/i.test(svgText) || /<script|<\/script|<foreignobject|\son[a-z]+\s*=/i.test(svgText))
        return fail(res, 400, 'unsafe svg');
    }
    const ext = mime === 'jpeg' ? 'jpg' : (isSvg ? 'svg' : mime);
    const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
    const items = loadAssetIndex();
    const dup = items.find(x => x.hash === hash);
    if (dup) return ok(res, { asset: assetView(dup), name: dup.name, url: dup.url, duplicate: true });

    const file = hash + '-' + Date.now().toString(36) + '.' + ext;
    fs.mkdirSync(ASSETS, { recursive: true });
    fs.writeFileSync(path.join(ASSETS, file), raw);
    const item = {
      id: file, file, kind: isSvg ? 'vector' : kind, name: name || '素材', hash,
      created: Date.now(), bytes: raw.length
    };
    if (isSvg) item.svg = svgText;
    items.push(item);
    saveAssetIndex(items);
    return ok(res, { asset: assetView(item), name: item.name, url: item.url, bytes: item.bytes });
  }

  if (p === '/api/asset' && method === 'DELETE') {
    const id = String(u.searchParams.get('id') || '');
    if (!/^[A-Za-z0-9_\-.]{1,120}$/.test(id)) return fail(res, 400, 'invalid id');
    const items = loadAssetIndex();
    const idx = items.findIndex(x => x.id === id || x.file === id);
    if (idx < 0) return fail(res, 404, 'asset not found');
    const item = items[idx];
    const f = path.join(ASSETS, item.file);
    try { fs.unlinkSync(f); } catch (_) {}
    IMG.purgeCacheFor(f);
    items.splice(idx, 1);
    saveAssetIndex(items);
    return ok(res, { deleted: item.id, remaining: items.length });
  }

  // 全局共享纹理库：与素材位图分开存储，上传/删除均不影响素材库
  if (p === '/api/textures' && method === 'GET') {
    return ok(res, { textures: loadTextureIndex().map(textureView) });
  }
  if (p === '/api/texture' && method === 'POST') {
    const body = await readBody(req);
    const name = String((body && body.name) || '纹理').trim().slice(0, 80);
    const dataSrc = String((body && body.dataSrc) || '');
    const m = /^data:image\/(png|jpe?g|webp)(?:;charset=[^;,]+)?(;base64)?,([^]*)$/i.exec(dataSrc);
    if (!m) return fail(res, 400, 'invalid texture dataSrc');
    const mime = m[1].toLowerCase();
    let raw;
    try {
      raw = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
    } catch (_) { return fail(res, 400, 'invalid image encoding'); }
    if (!raw.length) return fail(res, 400, 'empty image');
    if (raw.length > MAX_ORIG) return fail(res, 413, 'image too large (max 24MB)');
    const ext = mime === 'jpeg' ? 'jpg' : mime;
    const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
    const items = loadTextureIndex();
    const dup = items.find(x => x.hash === hash);
    if (dup) return ok(res, { texture: textureView(dup), name: dup.name, url: dup.url, duplicate: true });
    const file = hash + '-' + Date.now().toString(36) + '.' + ext;
    fs.mkdirSync(TEXTURES, { recursive: true });
    fs.writeFileSync(path.join(TEXTURES, file), raw);
    items.push({
      id: file, file, name: name || '纹理', hash,
      created: Date.now(), bytes: raw.length
    });
    saveTextureIndex(items);
    return ok(res, { texture: textureView(item), name: item.name, url: item.url, bytes: item.bytes });
  }
  if (p === '/api/texture' && method === 'DELETE') {
    const id = String(u.searchParams.get('id') || '');
    if (!/^[A-Za-z0-9_\-.]{1,120}$/.test(id)) return fail(res, 400, 'invalid id');
    const items = loadTextureIndex();
    const idx = items.findIndex(x => x.id === id || x.file === id);
    if (idx < 0) return fail(res, 404, 'texture not found');
    const item = items[idx];
    const f = path.join(TEXTURES, item.file);
    try { fs.unlinkSync(f); } catch (_) {}
    IMG.purgeCacheFor(f);
    items.splice(idx, 1);
    saveTextureIndex(items);
    return ok(res, { deleted: item.id, remaining: items.length });
  }

  /* ---- 在线 AI 生图双库：AI纹理 / AI生图 ---- */
  if (p === '/api/ai-textures' && method === 'GET') {
    return ok(res, { textures: loadListIndex(AI_TEXTURE_INDEX).map(aiTextureView) });
  }
  if (p === '/api/ai-texture' && method === 'POST') {
    const body = await readBody(req);
    const out = addAiLibraryItem('texture', body && body.name, body && body.dataSrc);
    if (out.error) return fail(res, out.code, out.error);
    return ok(res, { texture: out.item, name: out.item.name, url: out.item.url, duplicate: out.duplicate, bytes: out.item.bytes });
  }
  if (p === '/api/ai-texture' && method === 'DELETE') {
    const id = String(u.searchParams.get('id') || '');
    if (!/^[A-Za-z0-9_\-.]{1,120}$/.test(id)) return fail(res, 400, 'invalid id');
    const item = deleteAiLibraryItem(true, id);
    if (!item) return fail(res, 404, 'ai texture not found');
    return ok(res, { deleted: item.id, remaining: loadListIndex(AI_TEXTURE_INDEX).length });
  }

  if (p === '/api/ai-assets' && method === 'GET') {
    return ok(res, { assets: loadListIndex(AI_ASSET_INDEX).map(aiAssetView) });
  }
  if (p === '/api/ai-asset' && method === 'POST') {
    const body = await readBody(req);
    const kind = body && body.kind === 'vector' ? 'vector' : 'bitmap';
    const out = addAiLibraryItem(kind, body && body.name, body && body.dataSrc);
    if (out.error) return fail(res, out.code, out.error);
    return ok(res, { asset: out.item, name: out.item.name, url: out.item.url, duplicate: out.duplicate, bytes: out.item.bytes });
  }
  if (p === '/api/ai-asset' && method === 'DELETE') {
    const id = String(u.searchParams.get('id') || '');
    if (!/^[A-Za-z0-9_\-.]{1,120}$/.test(id)) return fail(res, 400, 'invalid id');
    const item = deleteAiLibraryItem(false, id);
    if (!item) return fail(res, 404, 'ai asset not found');
    return ok(res, { deleted: item.id, remaining: loadListIndex(AI_ASSET_INDEX).length });
  }

  // 统一 AI 生图入库：纹理 → ai_textures（AI纹理），图片 / 矢量 → ai_assets（AI生图）
  if (p === '/api/ai-save' && method === 'POST') {
    const body = await readBody(req);
    const rawType = String((body && body.type) || 'bitmap').toLowerCase();
    const kind = /texture|纹理/.test(rawType) ? 'texture' : (/vector|svg|矢量/.test(rawType) ? 'vector' : 'bitmap');
    const out = addAiLibraryItem(kind, body && body.name, body && body.dataSrc);
    if (out.error) return fail(res, out.code, out.error);
    return ok(res, {
      library: kind === 'texture' ? 'ai_textures' : 'ai_assets',
      tab: kind === 'texture' ? 'AI纹理' : 'AI生图',
      type: out.item.kind, item: out.item, name: out.item.name,
      url: out.item.url, duplicate: out.duplicate, bytes: out.item.bytes
    });
  }

  // 字体库状态、按需下载与自定义字体导入（服务端落盘到 <lib>/fonts/）
  if (p === '/api/fonts' && method === 'GET') {
    return ok(res, { fonts: allFontDefs().map(fontStatusOf) });
  }
  if (p === '/api/font-download' && method === 'POST') {
    const body = await readBody(req);
    const out = startFontDownload(String((body && body.key) || ''));
    if (out.error) return fail(res, out.code || 400, out.error);
    return ok(res, out);
  }
  if (p === '/api/font-import' && method === 'POST') {
    const body = await readBody(req);
    const out = importCustomFont(body || {});
    if (out.error) return fail(res, out.code || 400, out.error);
    return ok(res, out);
  }
  if (p === '/api/font-delete' && (method === 'DELETE' || method === 'POST')) {
    let key = u.searchParams.get('key') || '';
    if(!key && method === 'POST'){
      const body = await readBody(req);
      key = String((body && body.key) || '');
    }
    const out = deleteCustomFont(key);
    if (out.error) return fail(res, out.code || 400, out.error);
    return ok(res, out);
  }
  if (p.startsWith('/fonts/')) return serveStatic(req, res, p, FONTS, '/fonts');

  // 参数化图片路由：同一路径按查询参数返回不同规格，无参即原图
  if (p.startsWith('/assets/')) return serveImageRoute(req, res, p, ASSETS, '/assets');
  if (p.startsWith('/textures/')) return serveImageRoute(req, res, p, TEXTURES, '/textures');
  if (p.startsWith('/ai-textures/')) return serveImageRoute(req, res, p, AI_TEXTURES, '/ai-textures');
  if (p.startsWith('/ai-assets/')) return serveImageRoute(req, res, p, AI_ASSETS, '/ai-assets');

  // 静态页面兜底
  return serveStatic(req, res, p);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(e => {
    console.error('[错误]', e);
    if (!res.headersSent) fail(res, 500, 'internal error');
  });
});

fs.mkdirSync(path.join(LIB, 'designs'), { recursive: true });
upgradeLibraryToSingleSource();
const purged = IMG.pruneCache();
server.listen(PORT, '127.0.0.1', () => {
  console.log('[启动] 本地设计库服务(参数化图片) http://127.0.0.1:' + PORT + '  lib=' + LIB + (purged ? '  清理过期缓存 ' + purged : ''));
});

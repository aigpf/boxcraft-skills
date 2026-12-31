#!/usr/bin/env node
'use strict';
/**
 * 在线 AI 生图统一入库工具：生图后按类型归档到工作台的 AI 双库。
 *
 *   node scripts/ai_save.js --type texture --file <图片路径> [--name 名称]
 *   node scripts/ai_save.js --type bitmap  --file <图片路径> [--name 名称]
 *   node scripts/ai_save.js --type vector  --file <svg路径>   [--name 名称]
 *
 * 归类规则（硬规则）：
 *   texture        → _library/ai_textures/  → 工作台「颜色 / 背景 → AI纹理」
 *   bitmap / vector→ _library/ai_assets/    → 工作台「素材 → AI生图」
 *
 * 优先走本地设计库服务 POST http://127.0.0.1:7107/api/ai-save（内容去重、实时可被工作台轮询到）；
 * 服务未启动时自动直接落盘到同级 _bxh-data/_library，保证不丢图。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const IMG = require('./img_service');

const HERE = __dirname;
const ROOT = path.resolve(HERE, '..');
const DEFAULT_LIB = path.resolve(ROOT, '..', '_bxh-data', '_library');

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const file = arg('--file', '');
const rawType = String(arg('--type', 'bitmap')).toLowerCase();
const name = arg('--name', '');
const port = parseInt(arg('--port', '7107'), 10);
const lib = path.resolve(arg('--lib', DEFAULT_LIB));

if (!file) {
  console.error('用法: node scripts/ai_save.js --type texture|bitmap|vector --file <图片路径> [--name 名称]');
  process.exit(1);
}
const abs = path.resolve(file);
if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
  console.error('文件不存在: ' + abs);
  process.exit(1);
}
const ext = path.extname(abs).toLowerCase().replace('.', '');
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml' };
const mime = MIME[ext];
if (!mime) {
  console.error('仅支持 PNG / JPG / JPEG / WebP / SVG，当前: ' + ext);
  process.exit(1);
}
const isVector = /vector|svg|矢量/.test(rawType);
const isTexture = /texture|纹理/.test(rawType);
if (isVector && ext !== 'svg') {
  console.error('vector 类型只接受 SVG 文件');
  process.exit(1);
}
const kind = isTexture ? 'texture' : (isVector || ext === 'svg' ? 'vector' : 'bitmap');
const raw = fs.readFileSync(abs);
if (!raw.length || raw.length > IMG.ORIG_MAX_BYTES) {
  console.error('图片须非空且不超过 24MB（当前 ' + raw.length + ' 字节）');
  process.exit(1);
}
const label = name || path.basename(abs, path.extname(abs)).slice(0, 80);
const dataSrc = 'data:' + mime + ';base64,' + raw.toString('base64');

function directWrite() {
  const isTex = kind === 'texture';
  const dir = path.join(lib, isTex ? 'ai_textures' : 'ai_assets');
  const idxFile = path.join(dir, 'index.json');
  let items = [];
  try { const v = JSON.parse(fs.readFileSync(idxFile, 'utf8')); if (v && Array.isArray(v.items)) items = v.items; } catch (_) {}
  const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
  const dup = items.find(x => x.hash === hash);
  if (dup) return { library: isTex ? 'ai_textures' : 'ai_assets', tab: isTex ? 'AI纹理' : 'AI生图', type: dup.kind, item: dup, duplicate: true };
  const route = isTex ? '/ai-textures/' : '/ai-assets/';
  const outFile = hash + '-' + Date.now().toString(36) + '.' + ext;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, outFile), raw);
  const item = {
    id: outFile, file: outFile, kind: kind === 'vector' ? 'vector' : kind, name: label, hash,
    created: Date.now(), bytes: raw.length, origin: 'ai',
    url: IMG.webUrl(route + encodeURIComponent(outFile))
  };
  if (kind === 'vector') item.svg = raw.toString('utf8');
  items.push(item);
  fs.writeFileSync(idxFile, JSON.stringify({ v: 1, items }, null, 2), 'utf8');
  return { library: isTex ? 'ai_textures' : 'ai_assets', tab: isTex ? 'AI纹理' : 'AI生图', type: kind, item, duplicate: false };
}

async function main() {
  const payload = JSON.stringify({ type: kind, name: label, dataSrc });
  const url = 'http://127.0.0.1:' + port + '/api/ai-save';
  try {
    const res = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload
    });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + (await res.text()).slice(0, 200));
    const out = await res.json();
    if (!out.ok) throw new Error(out.error || 'save failed');
    console.log(JSON.stringify({ ok: true, via: 'api', library: out.library, tab: out.tab, type: out.type, name: out.name, url: out.url, duplicate: out.duplicate }));
  } catch (err) {
    const out = directWrite();
    console.log(JSON.stringify({ ok: true, via: 'direct', warning: '服务未启动，已直接落盘: ' + err.message, library: out.library, tab: out.tab, type: out.type, name: out.item.name, url: out.item.url, duplicate: out.duplicate }));
  }
}
main();

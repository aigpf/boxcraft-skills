#!/usr/bin/env node
'use strict';
/* 包装设计合成引擎：design.json -> 工作态 + 成品态两个联网 HTML。
 * 用法：node scripts/build.js design.json --out <输出目录> [--api ...] [--dieline 快照] [--meta 快照] [--panel-view]
 */
const fs = require('fs');
const path = require('path');
const C = require('./bxh-core');
const { gallerySync } = C;

function parseArgs(argv) {
  const a = { design: '', out: '', api: C.DEFAULT_API, dieline: '', meta: '', panelView: false };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--out') a.out = argv[++i];
    else if (x === '--api') a.api = argv[++i];
    else if (x === '--dieline') a.dieline = argv[++i];
    else if (x === '--meta') a.meta = argv[++i];
    else if (x === '--panel-view') a.panelView = true;
    else if (x === '--no-optimize' || x === '--image-quality') { if (x === '--image-quality') i++; /* 兼容旧参数，图片已在上传端限 3MB */ }
    else if (!x.startsWith('--') && !a.design) a.design = x;
    else throw new Error('未知参数: ' + x);
  }
  if (!a.design || !a.out) throw new Error('用法：node scripts/build.js <design.json> --out <输出目录>');
  return a;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const design = C.scrub(C.readJson(path.resolve(a.design), null));
  if (!design) throw new Error('读不到 design.json: ' + a.design);
  const offline = Boolean(a.dieline && a.meta);
  let bridge = null;
  if (!offline) {
    try { bridge = await C.Bridge.create(a.api); }
    catch (e) { console.error(`[错误] 连不上计算服务或拿不到 bridge 会话（${a.api}）: ${e.message}\n  离线构建请同时传 --dieline 与 --meta 快照`); process.exit(1); }
  }
  let meta = { boxes: [], materials: [] };
  if (a.meta) meta = C.scrub(C.readJson(path.resolve(a.meta), meta));
  else if (bridge) {
    try { meta = await C.getFullMeta(bridge); }
    catch (e) { console.error('[警告] 拿不到盒型元数据，盒型 id 校验将跳过（不影响页面联网渲染）：' + e.message); }
  }
  const boxIds = meta.boxes && meta.boxes.length ? meta.boxes.map((b) => b.id) : null;
  const box = design.box || {};
  const dieline = await C.getDieline(box.id, box.params || {}, bridge, a.dieline ? path.resolve(a.dieline) : null);
  const panelIds = (dieline.panels || []).map((p) => p.id);

  const errs = C.validate(design, panelIds, boxIds);
  if (errs.length) {
    console.error('[校验失败]');
    for (const e of errs) console.error('  - ' + e);
    process.exit(2);
  }
  console.log(`[校验通过] 盒型=${box.id} 面板=${panelIds.length}`);

  const out = path.resolve(a.out);
  fs.mkdirSync(out, { recursive: true });
  const wb = C.buildWorkbench(design, meta, dieline, a.panelView);
  const pv = C.buildPreview(design, meta, dieline, a.panelView);
  C.write(path.join(out, 'workbench.html'), wb);
  C.write(path.join(out, 'preview.html'), pv);
  C.writeJson(path.join(out, 'design.json'), design);
  C.write(path.join(out, 'index.html'), C.read(path.join(C.TPL, 'index.html')));

  try { gallerySync(path.resolve(a.design), out); }
  catch (e) { console.error('[警告] 我的设计索引页生成失败：' + e.message); }

  console.log(`[完成] 输出目录: ${out}`);
  console.log(`  workbench.html  ${(Buffer.byteLength(wb) / 1024).toFixed(0)} KB`);
  console.log(`  preview.html    ${(Buffer.byteLength(pv) / 1024).toFixed(0)} KB`);
  console.log('  design.json     agent 读此文件改稿');
  console.log('  我的设计.html    设计卡片索引页');
}

main().catch((e) => { console.error('[错误] ' + e.message); process.exit(1); });

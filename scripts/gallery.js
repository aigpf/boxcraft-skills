#!/usr/bin/env node
'use strict';
/* 「我的设计」卡片索引页生成器。
 * 用法：node scripts/gallery.js render <输出目录> | sync <design.json> <输出目录> | scan <根目录>
 */
const fs = require('fs');
const path = require('path');
const C = require('./bxh-core');

function makeEntry(designPath, outDir) {
  const d = C.scrub(C.readJson(designPath, {}));
  const meta = d.meta || {}, box = d.box || {};
  const did = C.scrub(String(meta.design_id || '')) || path.basename(designPath, path.extname(designPath));
  const outAbs = path.resolve(outDir);
  return {
    id: did, title: C.scrub(String(meta.title || did)),
    pageName: C.scrub(String(box.name || '包装盒')), boxId: String(box.id || ''),
    thumb: C.boxThumb(designPath),
    workbench: path.join(outAbs, 'workbench.html').replace(/\\/g, '/'),
    preview: path.join(outAbs, 'preview.html').replace(/\\/g, '/'),
    design: path.resolve(designPath).replace(/\\/g, '/'),
    updated: C.nowStr(),
  };
}
function scan(root) {
  const byId = new Map(C.loadRegistry().map((x) => [x.id, x]));
  let n = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === 'design.json' && fs.existsSync(path.join(dir, 'workbench.html')) && fs.existsSync(path.join(dir, 'preview.html'))) {
        try { const entry = makeEntry(p, dir); byId.set(entry.id, entry); n++; }
        catch (ex) { console.error(`[跳过] ${p}: ${ex.message}`); }
      }
    }
  };
  walk(path.resolve(root));
  C.saveRegistry([...byId.values()]);
  console.log(`[登记] 扫描到 ${n} 份设计稿，注册表共 ${byId.size} 份`);
}

function main() {
  const [cmd, a1, a2] = process.argv.slice(2);
  if (cmd === 'render' && a1) {
    const r = C.renderGallery(path.resolve(a1));
    console.log(`[完成] ${r.path}  （${r.count} 份设计稿）`);
  } else if (cmd === 'sync' && a1 && a2) {
    const r = C.gallerySync(path.resolve(a1), path.resolve(a2));
    console.log(`[完成] ${r.path}  （${r.count} 份设计稿）`);
  } else if (cmd === 'scan' && a1) {
    scan(a1);
  } else if (cmd === 'delete') {
    console.error('[提示] delete 已废弃：请点「我的设计」卡片的 × 按钮，或由 agent 直接改 registry.json 与设计目录。');
    process.exit(2);
  } else {
    console.error('用法：node scripts/gallery.js render <输出目录> | sync <design.json> <输出目录> | scan <根目录>');
    process.exit(1);
  }
}
main();

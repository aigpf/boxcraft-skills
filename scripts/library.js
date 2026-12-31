#!/usr/bin/env node
'use strict';
/* 本地设计库：一套骨架工作台 + 按 id 切换的设计数据。
 * 用法：node scripts/library.js [sync|add|render] [design.json] [--lib <目录>] [--api <地址>]
 */
const fs = require('fs');
const path = require('path');
const C = require('./bxh-core');
const { renderGallery } = C;

const ID_LOADER = String.raw`<script id="bxh-id-loader">
(function(){
  var m=location.search.match(/[?&]id=([^&]+)/);
  if(!m){ location.replace('我的设计.html'); return; }
  var id=decodeURIComponent(m[1]);
  document.write('<script src="designs/' + encodeURIComponent(id) + '/data.js" onerror="location.replace(\'我的设计.html\')"><\/script>');
})();
</script>
<script id="bxh-id-guard">
if(!window.__BXH_DATA__ || !window.__BXH_DATA__.design || !window.__BXH_DATA__.design.box){
  location.replace('我的设计.html');
}
</script>`;
const META_LOADER = String.raw`<script id="bxh-meta-loader">document.write('<script src="library-meta.js"><\/script>');</script>`;

const diskIds = (lib) => {
  const root = path.join(lib, 'designs');
  if (!fs.existsSync(root)) return new Set();
  return new Set(fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, 'design.json'))));
};
function reconcile(items, lib) {
  const disk = diskIds(lib), kept = [], removed = [];
  for (const it of items) {
    const did = String(it.id || '');
    if (did && !disk.has(did)) removed.push(did);
    else kept.push(it);
  }
  return { items: kept, removed };
}
function dataJs(design, meta, dieline, origMap) {
  const payload = { design, meta: { materials: (meta || {}).materials || [] }, isPreview: false };
  if (dieline) payload.dieline = dieline;
  return 'window.__BXH_DATA__=' + C.safeJson(payload) + ';'
    + 'window.__BXH_ORIG_MAP__=' + C.safeJson(origMap || { v: 2, byHash: {} }) + ';';
}
function buildSkeleton(meta) {
  let html = C.buildWorkbench({}, meta, { panels: [] }, false);
  html = html.replace(/<script id="bxh-data">[\s\S]*?<\/script>/, META_LOADER + '\n' + ID_LOADER);
  if (!html.includes('data-bxh-logo="bxh-mark-2026"')) html = html.replace('<body>', '<body data-bxh-logo="bxh-mark-2026">');
  return html;
}
async function syncOne(designPath, lib, meta, bridge) {
  const d = C.scrub(C.readJson(designPath, {}));
  const did = C.scrub(String((d.meta || {}).design_id || '')) || path.basename(designPath, path.extname(designPath));
  const ddir = path.join(lib, 'designs', did);
  fs.mkdirSync(ddir, { recursive: true });
  C.writeJson(path.join(ddir, 'design.json'), d);
  // Web 页面一律用 ≤1920×1080 的等比压缩图；原图留在 design.json 与 orig/，导出时还原
  const wd = C.webifyDesign(d, ddir);
  C.writeJson(path.join(ddir, 'orig-map.json'), wd.origMap);
  let dieline = null;
  try { dieline = await C.getDieline((d.box || {}).id, (d.box || {}).params || {}, bridge, null); }
  catch (e) { console.error(`[警告] ${did}: 构建期取刀版失败，跳过快照（页面运行时联网取数）：${e.message}`); }
  C.write(path.join(ddir, 'data.js'), dataJs(wd.design, meta, dieline, wd.origMap));
  const origTag = '<script id="bxh-orig-map">window.__BXH_ORIG_MAP__=' + C.safeJson(wd.origMap) + ';</script>';
  C.write(path.join(ddir, 'preview.html'), C.buildPreview(wd.design, meta, dieline, true)
    .replace('</head>', origTag + '\n</head>'));
  const boxSvg = dieline ? C.boxThumbSvg(dieline) : '';
  if (boxSvg) C.write(path.join(ddir, 'thumb-box.svg'), boxSvg);
  return {
    id: did, title: C.scrub(String((d.meta || {}).title || did)),
    pageName: C.scrub(String((d.box || {}).name || '包装盒')), boxId: String((d.box || {}).id || ''),
    thumb: boxSvg ? `designs/${did}/thumb-box.svg` : C.boxThumb(designPath),
    workbench: path.join(lib, 'workbench.html').replace(/\\/g, '/') + '?id=' + did,
    preview: path.join(ddir, 'preview.html').replace(/\\/g, '/'),
    design: path.join(ddir, 'design.json').replace(/\\/g, '/'),
    updated: C.nowStr(),
  };
}

function parseArgs(argv) {
  const a = { cmd: 'sync', design: '', lib: C.DEFAULT_LIB, api: C.DEFAULT_API, refreshBoxes: false };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--lib') a.lib = argv[++i];
    else if (x === '--api') a.api = argv[++i];
    else if (x === '--refresh-boxes') a.refreshBoxes = true;
    else if (!x.startsWith('--') && a.cmd === 'sync' && !['sync', 'add', 'render'].includes(x)) a.design = x;
    else if (['sync', 'add', 'render'].includes(x) && !a._cmdSet) { a.cmd = x; a._cmdSet = true; }
    else throw new Error('未知参数: ' + x);
  }
  return a;
}
/** 盒型元数据缓存：仅复用命中全量的结果，12 小时内有效；--refresh-boxes 强制重拉 */
function loadBoxMetaCache(lib, bridge, force) {
  const fp = path.join(lib, 'box-meta-cache.json');
  if (!force) {
    try {
      const o = JSON.parse(fs.readFileSync(fp, 'utf8'));
      const age = Date.now() - Date.parse((o._sync && o._sync.at) || '');
      if (o._sync && o._sync.full && age >= 0 && age < 12 * 3600 * 1000) {
        console.log(`[盒型] 命中全量缓存：${o._sync.total} 款（ready ${o._sync.ready}），如需刷新加 --refresh-boxes`);
        return Promise.resolve(o);
      }
    } catch (_) {}
  }
  return C.getFullMeta(bridge).then((m) => {
    fs.writeFileSync(fp, JSON.stringify(m), 'utf8');
    console.log(`[盒型] ${m._sync.full ? '全量同步成功' : '未命中全量，已合并' }：${m._sync.total} 款（ready ${m._sync.ready}），尝试 ${m._sync.tries} 次`);
    return m;
  }).catch((e) => {
    console.error('[警告] 盒型全量同步失败：' + e.message);
    return { boxes: [], materials: [], _sync: { full: false, tries: 0, total: 0, ready: 0 } };
  });
}
async function main() {
  const a = parseArgs(process.argv.slice(2));
  const lib = path.resolve(a.lib);
  fs.mkdirSync(path.join(lib, 'designs'), { recursive: true });
  const rec = reconcile(C.loadRegistry(), lib);
  let items = rec.items;
  if (rec.removed.length) console.log('[对账] 检测到本地已删除的设计，已从列表移除：' + rec.removed.join(', '));
  const byId = new Map(items.map((x) => [x.id, x]));
  for (const did of diskIds(lib)) {
    if (!byId.has(did)) {
      console.log(`[对账] 检测到本地新增设计，已补登记：${did}`);
      byId.set(did, { id: did, design: path.join(lib, 'designs', did, 'design.json').replace(/\\/g, '/') });
    }
  }
  let bridge = null;
  try { bridge = await C.Bridge.create(a.api); }
  catch (e) { console.error('[警告] 连不上计算服务，构建期快照将跳过（页面运行时联网取数）：' + e.message); }
  let meta = { boxes: [], materials: [], _sync: { full: false, tries: 0, total: 0, ready: 0 } };
  if (bridge) meta = await loadBoxMetaCache(lib, bridge, a.refreshBoxes);
  if (['sync', 'add'].includes(a.cmd) && a.design) {
    const e = await syncOne(path.resolve(a.design), lib, meta, bridge);
    byId.set(e.id, e);
  }
  for (const [did, it] of [...byId.entries()]) {
    const dp = path.join(lib, 'designs', did, 'design.json');
    if (!fs.existsSync(dp)) {
      const src = it.design || '';
      if (src && fs.existsSync(src)) { fs.mkdirSync(path.dirname(dp), { recursive: true }); fs.copyFileSync(src, dp); }
      else { console.error(`[跳过] ${did}: 找不到 design.json 源文件`); continue; }
    }
    const e = await syncOne(dp, lib, meta, bridge);
    byId.set(did, Object.assign({}, byId.get(did) || {}, e));
  }
  items = [...byId.values()];
  C.saveRegistry(items);
  C.write(path.join(lib, 'library-meta.js'), 'window.__BXH_LIB_META__=' + C.safeJson(C.compactMeta(meta)) + ';');
  C.write(path.join(lib, 'workbench.html'), buildSkeleton(meta));
  const r = renderGallery(lib, items);
  console.log(`[完成] 设计库: ${lib}`);
  console.log('  workbench.html  骨架（?id= 切换）');
  console.log(`  我的设计.html    ${r.count} 份设计`);
  for (const it of items) console.log('    - ' + it.id);
}
main().catch((e) => { console.error('[错误] ' + e.message); process.exit(1); });

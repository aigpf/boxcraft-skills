#!/usr/bin/env node
'use strict';
/* 设定一致性自检 — 防止开发/升级过程中关键设定散落分叉。
 * 用法：node scripts/check_config.js
 * 只读、不改任何文件；退出码 0 = 一致，1 = 有漂移。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const META_EXPECT = { name: 'boxcraft', display_name: '盒子工坊', display_name_en: 'BoxCraft' };
const BANNED = {
  ['包小盒']: '旧中文名（有商标混淆风险，已弃用）',
  ['127.0.0.1:' + '7007']: '旧本地刀版端口（已改为纯联网）',
  ['盒型工坊' + '.html']: '旧产物文件名',
  ['盒型预览' + '.html']: '旧产物文件名',
  ['baoxiaohe' + '/_library']: '旧技能目录下的库路径',
  ['baoxiaohe' + '/_panel_view']: '旧技能目录下的面板路径',
  ['发布为' + '应用']: '曾触发平台审核驳回的内置技能引用写法，改用纯描述',
  ['library_server' + '.py']: '旧 Python 本地服务（已改为 Node 版）',
  ['build' + '.py']: '旧 Python 合成脚本（已改为 Node 版）',
  ['gallery' + '.py']: '旧 Python 卡片页脚本（已改为 Node 版）',
  ['library' + '.py']: '旧 Python 本地库脚本（已改为 Node 版）',
};
const OKS = [], WARNS = [], FAILS = [];
const ok = (m) => OKS.push(m), warn = (m) => WARNS.push(m), fail = (m) => FAILS.push(m);

function scanFiles() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === '__pycache__') continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(ROOT, full).replace(/\\/g, '/');
      if (e.isDirectory()) walk(full);
      else if (rel === 'scripts/check_config.js' || rel === 'references/CHANGELOG.md') continue;
      else if (/\.(md|js|html|json|txt)$/i.test(e.name)) {
        try { out.push([rel, fs.readFileSync(full, 'utf8')]); } catch (_) {}
      }
    }
  };
  walk(ROOT);
  return out;
}
function checkFrontmatter(files) {
  const text = (files.find(([n]) => n === 'SKILL.md') || [null, ''])[1];
  if (!text.startsWith('---')) { fail('SKILL.md 缺少 frontmatter'); return; }
  const fm = text.split('---')[1] || '';
  for (const [k, expect] of Object.entries(META_EXPECT)) {
    const m = new RegExp('^' + k + ':\\s*"?([^"\\n]+)"?', 'm').exec(fm);
    const got = m ? m[1].trim().replace(/^"|"$/g, '') : '(缺失)';
    got === expect ? ok(`frontmatter ${k} = ${expect}`) : fail(`frontmatter ${k} 漂移：期望 ${expect}，实际 ${got}`);
  }
}
function uniqueValue(files, re, label, expected) {
  const seen = new Map();
  for (const [rel, text] of files) {
    let m;
    const rx = new RegExp(re.source, 'g');
    while ((m = rx.exec(text))) {
      if (!seen.has(m[1])) seen.set(m[1], new Set());
      seen.get(m[1]).add(rel);
    }
  }
  if (!seen.size) { warn(`${label}：包内未出现（可能已移除该功能，确认是否符合预期）`); return; }
  let bad = 0;
  for (const [v, ns] of seen) {
    if (v !== expected) { fail(`${label} 漂移：出现 ${v}（${[...ns].slice(0, 3).join(', ')}），应为 ${expected}`); bad++; }
  }
  if (!bad) ok(`${label} 全包一致（${expected}，${[...seen.values()].reduce((a, s) => a + s.size, 0)} 处）`);
}
function checkBanned(files) {
  const hits = new Map();
  for (const [rel, text] of files) {
    for (const val of Object.keys(BANNED)) {
      if (text.includes(val)) { if (!hits.has(val)) hits.set(val, new Set()); hits.get(val).add(rel); }
    }
  }
  if (hits.size) {
    for (const [val, rels] of hits) fail(`发现废弃值 ${val}（${BANNED[val]}）：${[...rels].slice(0, 3).join(', ')}`);
  } else ok('无废弃旧值残留');
}
function main() {
  if (!fs.existsSync(path.join(ROOT, 'SKILL.md'))) { fail('找不到 SKILL.md，请用 skill 根目录执行本脚本'); }
  const files = scanFiles();
  checkFrontmatter(files);
  uniqueValue(files, /https?:\/\/(box\.[a-zA-Z0-9.-]+)/, 'API 域名', 'box.qianqianquege.com');
  uniqueValue(files, /127\.0\.0\.1:(\d+)/, '本地服务端口', '7107');
  uniqueValue(files, /(bxh-mark-\d+)/, '徽标标记', 'bxh-mark-2026');
  uniqueValue(files, /\.workbuddy\/([a-z0-9-]+)\/registry\.json/, '注册表目录', 'baoxiaohe-library');
  checkBanned(files);
  const name = path.basename(ROOT);
  name === META_EXPECT.name ? ok(`目录名 = name = ${name}`) : fail(`目录名 ${name} 与 name ${META_EXPECT.name} 不一致`);
  console.log('\n设定一致性自检：' + name);
  console.log('-'.repeat(56));
  for (const m of OKS) console.log('[通过] ' + m);
  for (const m of WARNS) console.log('[警告] ' + m);
  for (const m of FAILS) console.log('[失败] ' + m);
  console.log('-'.repeat(56));
  console.log(FAILS.length ? `结论：${FAILS.length} 项漂移 —— 修完再发布。` : `结论：一致（${WARNS.length} 项提示）。`);
  process.exitCode = FAILS.length ? 1 : 0;
}
main();

/* ============================================================
 * 盒子工坊 · 报价模块（参考「盒型报价计算器-开发交接说明.md」）
 * 纯前端轻量估算：全局价格配置 config + 盒型参数 boxParams + 数量 → 明细 / 单价 / 阶梯报价
 * 规则：价格全部来自 config；盒型只提供尺寸与展开数据；报价口径留快照在此配置版本。
 * ============================================================ */
(function(){
  'use strict';

  const CFG_KEY = 'boxQuoteConfigV1';
  const PARAM_KEY = 'bxhQuoteParamsV1';
  const QUOTE_CFG_API = '/api/quote-config';

  // 报价模块独立提示（主界面 toast 封装在 IIFE 内，全局 window.toast 是 #toast 元素）
  let qToastTimer = null;
  function qToast(msg){
    const el = document.getElementById('toast');
    if(!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(qToastTimer);
    qToastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // 默认价目：2026-12-24 联网查价结果（详见 产物/报价查价_2026-12-24/联网查价报告_2026-12-24.md）
  const DEFAULT_CONFIG = {
    papers: [
      { name: '350g白卡',   gsm: 350, price: 4.65, waste: 0.08 },
      { name: '300g白卡',   gsm: 300, price: 4.50, waste: 0.08 },
      { name: '250g白卡',   gsm: 250, price: 4.35, waste: 0.08 },
      { name: '300g灰底白', gsm: 300, price: 4.20, waste: 0.08 },
      { name: 'E瓦(高强)',  gsm: 400, price: 3.60, waste: 0.06 },
      { name: 'B瓦(高强)',  gsm: 520, price: 3.30, waste: 0.06 }
    ],
    print: {
      digitalRate: 15, proPlate: 65, proSetup: 450, proRate: 1.50,
      proMin: 600, shareRate: 1.00, shareMin: 150
    },
    surfaces: {
      none:    { name: '无',     rate: 0,    setup: 0 },
      gloss:   { name: '光膜',   rate: 0.60, setup: 250 },
      matte:   { name: '哑膜',   rate: 0.75, setup: 250 },
      varnish: { name: '光油',   rate: 0.50, setup: 150 },
      tactile: { name: '触感膜', rate: 1.50, setup: 300 }
    },
    crafts: {
      gilding: { name: '烫金', unit: 0.20, setup: 300 },
      emboss:  { name: '击凸', unit: 0.25, setup: 400 },
      deboss:  { name: '压凹', unit: 0.25, setup: 400 },
      uv:      { name: 'UV',   unit: 0.25, setup: 200 }
    },
    formings: {
      glue:  { name: '糊盒',   rate: 0.05 },
      nail:  { name: '打钉',   rate: 0.04 },
      stick: { name: '粘胶',   rate: 0.03 },
      none:  { name: '不糊盒', rate: 0 }
    },
    dieFee: 380, minOrder: 0, profitPct: 12, taxPct: 13,
    tiers: [1, 10, 500, 1000, 2000, 5000, 10000, 20000]
  };

  const BOX_TYPES = {
    tuck:   { code: '100010', name: '反向插锁盒', pieces: 1, w: (L,W) => 2*(L+W)+15,       h: (L,W,H) => H+2*W+8 },
    snap:   { code: '100020', name: '自动扣底盒', pieces: 1, w: (L,W) => 2*(L+W)+15,       h: (L,W,H) => H+W+25 },
    lid:    { code: '100030', name: '天地盖',     pieces: 2, w: (L,W,H) => L+2*H+20,       h: (L,W,H) => W+2*H+20 },
    drawer: { code: '100040', name: '抽屉盒',     pieces: 2, w: (L,W) => 2*(L+W)+20,       h: (L,W,H) => H+20 },
    mailer: { code: '100050', name: '飞机盒',     pieces: 1, w: (L,W,H) => L+2*H+40,       h: (L,W,H) => 2*W+2*H+30 },
    bag:    { code: '100060', name: '手提袋',     pieces: 1, w: (L,W) => 2*(L+W/2)+30,     h: (L,W,H) => H+W/2+30 }
  };
  const COLOR_DEFS = {
    none: { label: '不印刷', count: 0, factor: 0 },
    '4c': { label: '四色',   count: 4, factor: 1 },
    '4c1':{ label: '四色+1专', count: 5, factor: 1.28 },
    '4c2':{ label: '四色+2专', count: 6, factor: 1.55 }
  };
  const METHOD_LABELS = { auto: '自动比价', digital: '数码喷墨', pro: '胶印专版', share: '胶印合版', none: '不印刷' };

  // 常用候选值（datalist：既可直接下拉选，也允许手动改）
  const PRESETS = {
    paperNames: ['350g白卡','300g白卡','250g白卡','400g白卡','300g灰底白','250g灰底白','E瓦(高强)','B瓦(高强)','A瓦(高强)','E瓦','B瓦','牛皮纸','特种纸'],
    gsm: [180,200,250,300,350,400,450,500,520,600],
    wastePct: [0,3,5,6,8,10,12,15],
    profitPct: [0,5,8,10,12,15,20],
    taxPct: [0,3,6,9,13],
    tiers: [
      { name: '默认',   vals: [1,10,500,1000,2000,5000,10000,20000] },
      { name: '小批量', vals: [1,10,50,100,200,500,1000] },
      { name: '大批量', vals: [100,500,1000,3000,5000,10000,30000,50000] }
    ]
  };

  // 字段规范（与交接说明 2.2 / 2.3 对齐；所有数值 >= 0，waste 0~80%，tiers 正整数去重升序）
  const LIMITS = {
    'print.digitalRate': { min:0, max:1000,   label:'数码喷墨 元/㎡' },
    'print.proPlate':    { min:0, max:100000, label:'专版版费 元/色' },
    'print.proSetup':    { min:0, max:100000, label:'专版开机 元/单' },
    'print.proRate':     { min:0, max:1000,   label:'专版印工 元/㎡' },
    'print.proMin':      { min:0, max:100000, label:'专版最低 元/单' },
    'print.shareRate':   { min:0, max:1000,   label:'合版印工 元/㎡' },
    'print.shareMin':    { min:0, max:100000, label:'合版起印 元/单' },
    'dieFee':            { min:0, max:100000, label:'刀模费 元/单' },
    'minOrder':          { min:0, max:10000000, label:'整单保底 元' },
    'profitPct':         { min:0, max:100,    label:'利润率 %' },
    'taxPct':            { min:0, max:100,    label:'税率 %' }
  };
  function ruleOf(path){
    if(LIMITS[path]) return LIMITS[path];
    if(path.startsWith('surfaces.') && path.endsWith('.rate')) return { min:0, max:1000, label:'表面工艺 元/㎡' };
    if(path.startsWith('surfaces.') && path.endsWith('.setup')) return { min:0, max:100000, label:'表面工艺开机费' };
    if(path.startsWith('crafts.') && path.endsWith('.unit')) return { min:0, max:10000, label:'特殊工艺 元/处' };
    if(path.startsWith('crafts.') && path.endsWith('.setup')) return { min:0, max:100000, label:'特殊工艺版费' };
    if(path.startsWith('formings.') && path.endsWith('.rate')) return { min:0, max:1000, label:'成型 元/个' };
    return { min:0, max:1000000, label:'数值' };
  }
  function checkConfigNum(v, rule){
    const s = String(v == null ? '' : v).trim();
    if(s === '') return '不能为空';
    const n = Number(s);
    if(!isFinite(n)) return '必须是有效数字';
    if(rule.integer && Math.floor(n) !== n) return '必须是整数';
    if(rule.min != null && n < rule.min) return '不能小于 ' + rule.min;
    if(rule.max != null && n > rule.max) return '不能大于 ' + rule.max;
    return '';
  }
  function parseTiersInput(str){
    const parts = String(str == null ? '' : str).split(/[,，\s]+/).filter(Boolean);
    if(!parts.length) return { error:'数量档位不能为空' };
    const nums = [];
    for(const p of parts){
      if(!/^\d+$/.test(p)) return { error:'数量档位只能填正整数，逗号分隔（如 1,10,500,1000）' };
      const n = Number(p);
      if(n < 1 || n > 1000000) return { error:'数量档位需在 1 ~ 1,000,000 之间' };
      nums.push(n);
    }
    const unique = Array.from(new Set(nums)).sort((a,b) => a-b);
    if(unique.length > 20) return { error:'数量档位最多 20 档' };
    return { tiers: unique };
  }
  // 对象级全量校验（导入 JSON / 保存前兜底）
  function validateConfigObject(cfg){
    const errs = [];
    const add = (msg, key) => errs.push({ key, msg });
    if(!cfg || typeof cfg !== 'object') return [{ key:'', msg:'配置格式无效' }];
    if(!Array.isArray(cfg.papers) || cfg.papers.length < 1) add('纸张价目表至少保留 1 行', 'papers');
    else if(cfg.papers.length > 30) add('纸张价目表最多 30 行', 'papers');
    else {
      const seen = new Set();
      cfg.papers.forEach((p, i) => {
        const nm = String(p.name == null ? '' : p.name).trim();
        if(!nm) add('第 ' + (i+1) + ' 行纸张名称不能为空', 'papers[' + i + '].name');
        else if(nm.length > 40) add('第 ' + (i+1) + ' 行纸张名称不能超过 40 字', 'papers[' + i + '].name');
        let e = checkConfigNum(p.gsm, { min:1, max:1200, label:'克重' }); if(e) add('第 ' + (i+1) + ' 行克重' + e, 'papers[' + i + '].gsm');
        e = checkConfigNum(p.price, { min:0.01, max:1000, label:'单价' }); if(e) add('第 ' + (i+1) + ' 行元/斤' + e, 'papers[' + i + '].price');
        e = checkConfigNum(round(num(p.waste, 0) * 100, 1), { min:0, max:80, label:'损耗%' }); if(e) add('第 ' + (i+1) + ' 行损耗%' + e, 'papers[' + i + '].waste');
        const sig = nm;
        if(nm && seen.has(sig)) add('第 ' + (i+1) + ' 行「' + nm + '」与上方纸张名称重复', 'papers[' + i + '].name');
        seen.add(sig);
      });
    }
    Object.keys(LIMITS).forEach(k => {
      const val = k.split('.').reduce((o, seg) => o == null ? undefined : o[seg], cfg);
      const e = checkConfigNum(val, LIMITS[k]);
      if(e) add(LIMITS[k].label + e, k);
    });
    ['surfaces','crafts','formings'].forEach(sec => {
      if(!cfg[sec] || typeof cfg[sec] !== 'object'){ add('缺少 ' + sec + ' 配置', sec); return; }
      Object.keys(cfg[sec]).forEach(k => {
        const item = cfg[sec][k];
        const fields = sec === 'formings' ? ['rate'] : (sec === 'crafts' ? ['unit','setup'] : ['rate','setup']);
        fields.forEach(f => {
          const e = checkConfigNum(item && item[f], ruleOf(sec + '.' + k + '.' + f));
          if(e) add((item && item.name || k) + ' ' + f + e, sec + '.' + k + '.' + f);
        });
      });
    });
    const tr = parseTiersInput(Array.isArray(cfg.tiers) ? cfg.tiers.join(',') : cfg.tiers);
    if(tr.error) add(tr.error, 'tiers');
    return errs;
  }

  // ---------- 工具 ----------
  const clone = o => JSON.parse(JSON.stringify(o));
  const num = (v, f) => { const n = parseFloat(v); return isFinite(n) ? n : (f || 0); };
  const round = (n, d) => { const p = Math.pow(10, d || 0); return Math.round((n + Number.EPSILON) * p) / p; };
  function fmt(n, d){
    if(d === undefined) d = 2;
    return Number(isFinite(n) ? n : 0).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  const fmtUnit = u => fmt(u, u < 0.1 ? 3 : 2);
  function esc(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
      ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  }
  function mergeConfig(base, src){
    const out = clone(base);
    if(!src || typeof src !== 'object') return out;
    if(Array.isArray(src.papers) && src.papers.length){
      out.papers = src.papers.map(p => ({
        name: String(p.name || '纸张'),
        gsm: Math.max(0, num(p.gsm, 300)),
        price: Math.max(0, num(p.price, 0)),
        waste: Math.min(0.8, Math.max(0, num(p.waste, 0.05)))
      }));
    }
    if(src.print && typeof src.print === 'object'){
      Object.keys(out.print).forEach(k => { if(src.print[k] != null) out.print[k] = Math.max(0, num(src.print[k], out.print[k])); });
    }
    ['surfaces','crafts','formings'].forEach(sec => {
      if(!src[sec] || typeof src[sec] !== 'object') return;
      Object.keys(out[sec]).forEach(k => {
        const s = src[sec][k]; if(!s) return;
        if(s.name != null) out[sec][k].name = String(s.name);
        if(sec === 'formings') out[sec][k].rate = Math.max(0, num(s.rate, out[sec][k].rate));
        else {
          const key = sec === 'crafts' ? 'unit' : 'rate';
          out[sec][k][key] = Math.max(0, num(s[key], out[sec][k][key]));
          out[sec][k].setup = Math.max(0, num(s.setup, out[sec][k].setup));
        }
      });
    });
    ['dieFee','minOrder','profitPct','taxPct'].forEach(k => {
      if(src[k] != null) out[k] = Math.max(0, num(src[k], out[k]));
    });
    if(Array.isArray(src.tiers)){
      const ts = src.tiers.map(t => Math.floor(num(t, 0))).filter(t => t > 0);
      if(ts.length) out.tiers = Array.from(new Set(ts)).sort((a,b) => a-b);
    }
    return out;
  }
  function loadConfig(){
    try { const raw = localStorage.getItem(CFG_KEY); if(raw) return mergeConfig(DEFAULT_CONFIG, JSON.parse(raw)); } catch(_){}
    return clone(DEFAULT_CONFIG);
  }
  function saveConfig(){
    try { localStorage.setItem(CFG_KEY, JSON.stringify(config)); } catch(_){}
    pushServerConfig(config);
  }
  // 与本地服务同步：agent 联网查价后直接 POST /api/quote-config，页面加载时拉取并落到字段里
  function pushServerConfig(cfg){
    try {
      fetch(QUOTE_CFG_API, {
        method:'POST', headers:{ 'Content-Type':'application/json' },
        body: JSON.stringify({ config: cfg })
      }).catch(()=>{});
    } catch(_){}
  }
  function syncServerConfig(){
    try {
      fetch(QUOTE_CFG_API).then(r => r.ok ? r.json() : null).then(d => {
        if(!d || !d.config) return;
        const cand = mergeConfig(DEFAULT_CONFIG, d.config);
        if(validateConfigObject(cand).length) return;
        config = cand;
        savedConfigSnapshot = clone(cand);
        try { localStorage.setItem(CFG_KEY, JSON.stringify(cand)); } catch(_){}
        renderConfigForm(); renderAll();
      }).catch(()=>{});
    } catch(_){}
  }

  // ---------- 算价核心（与交接说明 4.1~4.8 逐条对齐） ----------
  // 按当前盒型公式 + 当前刀版校准偏移，随 L / W / H 自动重算展开尺寸
  function bestBoxType(L, W, H, bw, bh){
    let best = BOX_TYPES.tuck, score = Infinity;
    Object.keys(BOX_TYPES).forEach(k => {
      const t = BOX_TYPES[k];
      const s = Math.abs(t.w(L,W,H) - bw) + Math.abs(t.h(L,W,H) - bh);
      if(s < score){ score = s; best = t; }
    });
    return best;
  }
  function getBlank(b){
    const t = BOX_TYPES[b.type] || BOX_TYPES.tuck;
    const L = num(b.L,1), W = num(b.W,1), H = num(b.H,1);
    const ofsW = b.offsetW != null ? num(b.offsetW, 0) : 0;
    const ofsH = b.offsetH != null ? num(b.offsetH, 0) : 0;
    return {
      w: round(Math.max(1, t.w(L,W,H) + ofsW), 1),
      h: round(Math.max(1, t.h(L,W,H) + ofsH), 1),
      pieces: t.pieces, manual: false
    };
  }
  function printCost(cfg, area, b, q, method){
    if(b.colors === 'none' || method === 'none') return { total: 0, method: 'none', label: '不印刷' };
    const p = cfg.print, c = COLOR_DEFS[b.colors] || COLOR_DEFS['4c'];
    if(method === 'digital') return { total: area * p.digitalRate * q, method: 'digital', label: '数码喷墨' };
    if(method === 'pro') return { total: Math.max(area * p.proRate * c.factor * q + p.proPlate * c.count + p.proSetup, p.proMin), method: 'pro', label: '胶印专版' };
    if(method === 'share') return { total: Math.max(area * p.shareRate * c.factor * q, p.shareMin), method: 'share', label: '胶印合版' };
    return { total: 0, method: 'none', label: '不印刷' };
  }
  function pickPrint(cfg, area, b, q){
    if(b.colors === 'none') return { total: 0, method: 'none', label: '不印刷' };
    let methods;
    if(b.method !== 'auto') methods = [b.method];
    else {
      methods = ['pro','share'];
      if(b.colors === '4c' && b.faces === 1) methods.unshift('digital');
      if(b.colors !== '4c') methods = ['pro'];
    }
    methods = methods.filter(m => !((m === 'digital' || m === 'share') && b.colors !== '4c'));
    if(!methods.length) methods = ['pro'];
    let best = null;
    methods.forEach(m => { const r = printCost(cfg, area, b, q, m); if(!best || r.total < best.total) best = r; });
    return best;
  }
  function calcQuote(cfg, b, q){
    q = Math.max(1, Math.floor(num(q, 1)));
    const blank = getBlank(b);
    const blankArea = blank.w * blank.h * blank.pieces / 1e6;
    const bleedArea = blankArea * 1.02;
    const printArea = blankArea * (b.faces === 2 ? 2 : 1);
    const paper = cfg.papers[b.paperIdx] || { name: '—', gsm: 0, price: 0, waste: 0 };
    const paperTotal = bleedArea * paper.gsm * (paper.price / 500) / (1 - paper.waste) * q;
    let wave = null, waveTotal = 0;
    if(b.waveOn){ wave = cfg.papers[b.waveIdx] || null; if(wave) waveTotal = bleedArea * wave.gsm * (wave.price/500) / (1-wave.waste) * q; }
    const materialTotal = paperTotal + waveTotal;
    const pr = pickPrint(cfg, printArea, b, q);
    const sf = cfg.surfaces[b.surface] || cfg.surfaces.none;
    const surfaceTotal = (sf.rate > 0 || sf.setup > 0) ? (sf.setup + printArea * sf.rate * q) : 0;
    let craftsTotal = 0; const craftParts = [];
    Object.keys(cfg.crafts).forEach(k => {
      const n = Math.max(0, Math.floor(num(b.crafts && b.crafts[k], 0)));
      if(n > 0){ const def = cfg.crafts[k], t = def.setup + n * def.unit * q; craftsTotal += t; craftParts.push({ key:k, name:def.name, count:n, total:t }); }
    });
    const fm = cfg.formings[b.forming] || cfg.formings.none;
    const formingTotal = fm.rate * q;
    const dieTotal = cfg.dieFee || 0;
    const baseTotal = materialTotal + pr.total + surfaceTotal + craftsTotal + formingTotal + dieTotal;
    const profit = baseTotal * (cfg.profitPct / 100);
    const tax = (baseTotal + profit) * (cfg.taxPct / 100);
    let total = baseTotal + profit + tax;
    if(cfg.minOrder > 0) total = Math.max(total, cfg.minOrder);
    return {
      q, blank, blankArea, bleedArea, printArea, paper, wave,
      paperTotal, waveTotal, materialTotal, printTotal: pr.total, printLabel: pr.label, printMethod: pr.method,
      surfaceTotal, surfaceName: sf.name, craftsTotal, craftParts, formingTotal, formingName: fm.name,
      dieTotal, baseTotal, profit, tax, total, unit: total / q
    };
  }
  function calcTiers(cfg, b){ return cfg.tiers.map(q => calcQuote(cfg, b, q)); }

  // ---------- 工作台当前盒型 → 报价参数 ----------
  function workbenchDefaults(){
    const host = window.__BOX3D || {};
    const app = host.app || {};
    const m = app.dxf || app.model;
    const bb = m && m.bbox || { w: 375.9, h: 285.3 };
    const bw0 = round(num(bb.w, 375.9), 1), bh0 = round(num(bb.h, 285.3), 1);
    const v = (app.params && app.params[app.defId]) || { L: 120, W: 60, H: 162 };
    const L = num(v.L, 120), W = num(v.W, 60), H = num(v.H, 160);
    const mat = typeof curMat === 'function' ? curMat() : null;
    const def = (typeof curDef === 'function' ? curDef() : null) || {};
    const name = mat ? String(mat.name || '') : '';
    let paperIdx = config.papers.findIndex(p => p.name === name);
    if(paperIdx < 0) paperIdx = 0;
    const t = bestBoxType(L, W, H, bw0, bh0);
    // 表面工艺与特殊工艺处数：直接从当前设计的工艺设置读取
    const finish = app.finish || window.__BXH_FINISH__ || 'none';
    const crafts = { gilding: 0, emboss: 0, deboss: 0, uv: 0 };
    const a = app.art && app.art.byDef && app.art.byDef[app.defId];
    const store = typeof ensureFloatStore === 'function' ? ensureFloatStore(a) : null;
    if(store){
      ['front','back'].forEach(side => {
        (store[side] || []).forEach(f => {
          (f && Array.isArray(f.processes) ? f.processes : []).forEach(p => {
            if(p.type === 'foil') crafts.gilding++;
            else if(p.type === 'emboss') crafts[p.variant === 'concave' ? 'deboss' : 'emboss']++;
            else if(p.type === 'uv') crafts.uv++;
          });
        });
      });
    }
    // 印刷面：正反面都有实际图文 / 浮层时自动识别为双面
    const sideHasArt = side => {
      if(store && (store[side] || []).length) return true;
      const map = a && a[side];
      if(!map) return false;
      return Object.keys(map).some(k => {
        const d = map[k];
        return d && ((d.mode === 'image' && d.src) || (d.mode === 'color' && d.color));
      });
    };
    const faces = (sideHasArt('front') && sideHasArt('back')) ? 2 : 1;
    const waveOn = /瓦/.test(name);
    const waveIdx = config.papers.findIndex((p, i) => i !== paperIdx && /瓦/.test(p.name));
    return {
      type: t.code, L, W, H,
      manual: false, blankW: bw0, blankH: bh0,
      offsetW: round(bw0 - t.w(L, W, H), 1), offsetH: round(bh0 - t.h(L, W, H), 1),
      faces, colors: '4c', method: 'auto',
      paperIdx, waveOn, waveIdx: waveIdx >= 0 ? waveIdx : 0,
      surface: config.surfaces[finish] ? finish : 'none',
      crafts, forming: 'glue', qty: 1000,
      boxName: def.name || '当前盒型'
    };
  }
  function loadParams(){
    const base = workbenchDefaults();
    try {
      const saved = JSON.parse(localStorage.getItem(PARAM_KEY) || 'null');
      if(saved && typeof saved === 'object'){
        // 尺寸/展开/材质/面数/表面工艺/特殊工艺始终按当前设计自动读取；仅保留用户上次的价格选项与数量
        ['colors','method','forming','qty'].forEach(k => {
          if(saved[k] != null) base[k] = saved[k];
        });
      }
    } catch(_){}
    return base;
  }
  function saveParams(){ try { localStorage.setItem(PARAM_KEY, JSON.stringify(bp)); } catch(_){} }

  let config = loadConfig();
  let bp = loadParams();
  let savedSnapshot = clone(bp);
  let savedConfigSnapshot = clone(config);

  // ---------- 右侧报价摘要 ----------
  function renderSummary(){
    const card = document.getElementById('quoteSummaryCard');
    if(!card) return;
    const r = calcQuote(config, bp, bp.qty);
    const pieces = r.blank.pieces > 1 ? (r.blank.pieces + '片') : '单片';
    card.innerHTML =
      '<div class="qc-label">当前默认报价</div>' +
      '<div class="qc-price"><small>¥</small>' + fmtUnit(r.unit) + '<em>/ 个</em></div>' +
      '<div class="qc-desc">默认 <b>' + fmt(bp.qty, 0) + '</b> 个 · 合计 <b>¥' + fmt(r.total, 2) + '</b> · ' +
      esc(r.printLabel) + ' · 按当前刀版展开尺寸 ' + fmt(r.blank.w, 1) + '×' + fmt(r.blank.h, 1) + ' mm（' + pieces + '）</div>';
  }

  // ---------- 报价配置弹窗：表单 ----------
  function pillRow(key, options, current, disabledFn){
    return '<div class="qd-pills">' + options.map(o => {
      const val = typeof o === 'string' ? o : o[0], label = typeof o === 'string' ? o : o[1];
      const dis = disabledFn && disabledFn(val);
      return '<button type="button" class="qd-pill' + (current === val ? ' active' : '') + '" data-qpill="' + key + '" data-val="' + esc(val) + '"' + (dis ? ' disabled' : '') + '>' + esc(label) + '</button>';
    }).join('') + '</div>';
  }
  function paperOptions(sel){ return config.papers.map((p,i) => '<option value="' + i + '"' + (+sel === i ? ' selected' : '') + '>' + esc(p.name) + '（' + p.gsm + 'g）</option>').join(''); }
  function statTile(k, v, unit, wide){
    return '<div class="qb-tile' + (wide ? ' wide' : '') + '"><span class="qb-tile-k">' + esc(k) + '</span>' +
      '<span class="qb-tile-v">' + esc(v) + '<em>' + esc(unit) + '</em></span></div>';
  }
  function qbRow(label, inner, tag){
    return '<div class="qb-row"><span class="qb-row-k">' + esc(label) + '</span><div class="qb-row-c">' + inner + '</div>' +
      (tag ? '<span class="qb-row-tag">' + esc(tag) + '</span>' : '') + '</div>';
  }
  function qbSection(idx, title, tag, ro, inner){
    return '<section class="qb-card">' +
      '<div class="qb-card-h"><span class="qb-idx">' + idx + '</span><b>' + esc(title) + '</b>' +
      '<span class="qb-tag' + (ro ? ' ro' : '') + '">' + esc(tag) + '</span></div>' +
      inner + '</section>';
  }
  function renderForm(){
    const form = document.getElementById('qdForm'); if(!form) return;
    const b = getBlank(bp);
    const area = b.w * b.h * b.pieces / 1e6;
    const bleed = area * 1.02;
    const pieceTxt = b.pieces > 1 ? (b.pieces + ' 片') : '单片';
    const disableNon4c = v => bp.colors !== '4c' && (v === 'digital' || v === 'share');
    const disableDigital = v => v === 'digital' && bp.faces === 2;

    let h = '<div class="qb-wrap">';

    // ① 尺寸与展开：全部为当前盒型自动读取的只读文本
    let s1 = '<div class="qb-stats3">' +
      statTile('长 L', fmt(bp.L,1), 'mm') +
      statTile('宽 W', fmt(bp.W,1), 'mm') +
      statTile('高 H', fmt(bp.H,1), 'mm') + '</div>';
    s1 += '<div class="qb-stats2">' +
      statTile('展开宽', fmt(b.w,1), 'mm') +
      statTile('展开高', fmt(b.h,1), 'mm') + '</div>';
    s1 += '<div class="qb-note"><span>展开尺寸 <b>' + fmt(b.w,1) + ' × ' + fmt(b.h,1) + ' mm</b>（当前盒型 · ' + pieceTxt + '）</span>' +
      '<span>展开面积 <b>' + fmt(area,4) + ' ㎡</b> · 含出血（×1.02）<b>' + fmt(bleed,4) + ' ㎡</b></span></div>';
    h += qbSection('①','尺寸与展开','自动读取 · 不可修改',true,s1);

    // ② 材质与印刷：报价可调项
    let s2 = '<div class="qb-grid2">' +
      '<label class="qb-field"><span>面纸</span><select data-qsel="paperIdx">' + paperOptions(bp.paperIdx) + '</select></label>' +
      '<label class="qb-field"><span>瓦楞内纸</span><select data-qsel="waveIdx"' + (bp.waveOn ? '' : ' disabled') + '>' + paperOptions(bp.waveIdx) + '</select></label></div>';
    s2 += '<label class="qb-chk"><input type="checkbox" data-qchk="waveOn"' + (bp.waveOn ? ' checked' : '') + '> 加瓦楞内纸（面纸 + 瓦楞分别计材料费）</label>';
    s2 += '<div class="qb-rows">' +
      qbRow('印刷面', pillRow('faces', [['1','单面'],['2','双面']], String(bp.faces))) +
      qbRow('印色', pillRow('colors', [['none','不印刷'],['4c','四色'],['4c1','四色+1专'],['4c2','四色+2专']], bp.colors)) +
      qbRow('印刷方式', pillRow('method', [['auto','自动比价'],['digital','数码喷墨'],['pro','胶印专版'],['share','胶印合版']], bp.method, v => disableNon4c(v) || disableDigital(v))) +
      '</div>';
    s2 += '<p class="qd-hint">专色（+1专 / +2专）只能胶印专版；双面印刷不能用数码喷墨。选「自动比价」时会在可用方式里取总额最低的。</p>';
    h += qbSection('②','材质与印刷','报价可调整',false,s2);

    // ③ 表面工艺、特殊工艺与成型：前两项按当前设计自动读取，仅纯文本展示
    const surfaceName = config.surfaces[bp.surface] ? config.surfaces[bp.surface].name : '无';
    let s3 = '<div class="qb-rows">' +
      qbRow('表面工艺', '<span class="qb-read-val' + (bp.surface && bp.surface !== 'none' ? ' on' : '') + '">' + esc(surfaceName) + '</span>', '自动读取') +
      qbRow('特殊工艺', '<div class="qb-craft-read">' + Object.keys(config.crafts).map(k => {
        const n = num(bp.crafts && bp.crafts[k], 0);
        return '<span class="qb-craft-chip' + (n > 0 ? ' on' : '') + '">' + esc(config.crafts[k].name) + '<b>' + fmt(n,0) + '</b>处</span>';
      }).join('') + '</div>', '自动读取') +
      qbRow('成型方式', pillRow('forming', Object.keys(config.formings).map(k => [k, config.formings[k].name]), bp.forming)) +
      '</div>';
    h += qbSection('③','表面工艺、特殊工艺与成型','工艺按当前设计自动读取',true,s3);

    // ④ 数量与阶梯报价
    let s4 = '<div class="qb-qty"><span class="qb-row-k">数量（个）</span>' +
      '<input type="number" min="1" step="1" data-qnum="qty" value="' + bp.qty + '">' +
      '<div class="qd-pills" style="margin:0">' + config.tiers.map(t =>
        '<button type="button" class="qd-pill' + (+bp.qty === t ? ' active' : '') + '" data-qtier="' + t + '">' + fmt(t,0) + ' 个</button>'
      ).join('') + '</div></div>';
    s4 += '<p class="qd-hint">每一档独立算价，不累进；右边阶梯表行也可以切换数量。</p>';
    h += qbSection('④','数量与阶梯报价','报价可调整',false,s4);

    h += '</div>';
    form.innerHTML = h;
  }

  // ---------- 顶部「报价配置」弹窗：仅全局价格配置内容 ----------
  function renderConfigForm(){
    const form = document.getElementById('qcForm'); if(!form) return;
    let h = '';
    const dl = (id, vals) => '<datalist id="' + id + '">' + vals.map(v => '<option value="' + esc(v) + '"></option>').join('') + '</datalist>';
    h += dl('qdPaperNames', PRESETS.paperNames) + dl('qdGsm', PRESETS.gsm) +
         dl('qdWaste', PRESETS.wastePct) + dl('qdProfit', PRESETS.profitPct) +
         dl('qdTax', PRESETS.taxPct) + dl('qdTiers', PRESETS.tiers.map(t => t.vals.join(',')));
    h += '<div id="qdCfgErrors" class="qd-cfg-err" hidden></div>';
    h += '<div class="qd-sec">';
      h += '<div class="qd-label">纸张价目表（名称 / 克重 g㎡ / 元每斤 / 损耗 %）<span class="qd-label-tip">名称、克重、损耗可下拉选，也可手改</span></div><table class="qd-table"><thead><tr><th>名称</th><th>克重(g㎡)</th><th>元/斤</th><th>损耗(%)</th><th></th></tr></thead><tbody>' +
        config.papers.map((p,i) => '<tr>' +
          '<td><input type="text" list="qdPaperNames" maxlength="40" title="纸张名称，同时用于面纸 / 瓦楞下拉" data-cfgpaper="' + i + '" data-field="name" value="' + esc(p.name) + '"></td>' +
          '<td><input type="number" list="qdGsm" min="1" max="1200" step="10" title="克重 g/㎡（1 ~ 1200）" data-cfgpaper="' + i + '" data-field="gsm" value="' + p.gsm + '"></td>' +
          '<td><input type="number" min="0.01" max="1000" step="0.01" inputmode="decimal" title="单价 元/斤（1 斤 = 500g，0.01 ~ 1000）" data-cfgpaper="' + i + '" data-field="price" value="' + p.price + '"></td>' +
          '<td><input type="number" list="qdWaste" min="0" max="80" step="0.5" title="损耗率 0 ~ 80%，计算时除以 (1 - 损耗)" data-cfgpaper="' + i + '" data-field="wastePct" value="' + round(p.waste*100,1) + '"></td>' +
          '<td><button type="button" class="qd-del" data-qcfg="delpaper" data-i="' + i + '" title="删除该行">×</button></td></tr>').join('') +
        '</tbody></table><button type="button" class="qd-cfg-tools" style="margin-top:6px" data-qcfg="addpaper">+ 添加纸张</button>';
      h += '<div class="qd-label">印刷计费</div><div class="qd-mini">' +
        cf('print.digitalRate','数码 元/㎡') + cf('print.proPlate','专版版费 元/色') + cf('print.proSetup','专版开机 元/单') +
        cf('print.proRate','专版印工 元/㎡') + cf('print.proMin','专版最低 元/单') + cf('print.shareRate','合版印工 元/㎡') +
        cf('print.shareMin','合版起印 元/单') + '</div>';
      h += '<div class="qd-label">表面工艺：元/㎡ / 开机费</div><div class="qd-mini">' +
        Object.keys(config.surfaces).map(k => '<label>' + esc(config.surfaces[k].name) + '<span>' +
          cfgNumInput('surfaces.' + k + '.rate', '元/㎡') + cfgNumInput('surfaces.' + k + '.setup', '开机费') + '</span></label>').join('') + '</div>';
      h += '<div class="qd-label">特殊工艺：元/处 / 版费</div><div class="qd-mini">' +
        Object.keys(config.crafts).map(k => '<label>' + esc(config.crafts[k].name) + '<span>' +
          cfgNumInput('crafts.' + k + '.unit', '元/处') + cfgNumInput('crafts.' + k + '.setup', '版费') + '</span></label>').join('') + '</div>';
      h += '<div class="qd-label">成型 / 经营参数</div><div class="qd-mini">' +
        Object.keys(config.formings).map(k => '<label>' + esc(config.formings[k].name) + cfgNumInput('formings.' + k + '.rate', '元/个') + '</label>').join('') +
        cf('dieFee','刀模费 元/单') + cf('minOrder','整单保底 元') + cf('profitPct','利润率 %','qdProfit') + cf('taxPct','税率 %','qdTax') + '</div>';
      h += '<div class="qd-mini" style="grid-template-columns:minmax(0,1fr)"><label>数量档位<input type="text" list="qdTiers" data-cfgpath="tiers" value="' + esc(config.tiers.join(',')) + '" style="width:auto; flex:1; margin-left:12px" title="正整数、逗号分隔、去重升序，最多 20 档（1 ~ 1,000,000）"></label></div>' +
        '<div class="qd-preset-row"><span>常用档位：</span>' + PRESETS.tiers.map((t,i) => '<button type="button" data-qcfg="tierpreset" data-i="' + i + '">' + t.name + '</button>').join('') + '</div>';
    h += '</div>';
    form.innerHTML = h;
  }
  function cfgNumInput(path, tip){
    const val = path.split('.').reduce((o,k) => o == null ? undefined : o[k], config);
    const r = ruleOf(path);
    return '<input type="number" min="' + r.min + '" max="' + r.max + '" step="any" inputmode="decimal" title="' + esc((tip || r.label) + '（' + r.min + ' ~ ' + r.max + '）') + '" data-cfgpath="' + path + '" value="' + val + '">';
  }
  function cf(path, label, listId){
    const r = ruleOf(path);
    return '<label>' + esc(label) + '<input type="number" min="' + r.min + '" max="' + r.max + '" step="any" inputmode="decimal"' +
      (listId ? ' list="' + listId + '"' : '') + ' title="' + esc(label + '（' + r.min + ' ~ ' + r.max + '）') + '" data-cfgpath="' + path + '" value="' +
      path.split('.').reduce((o,k) => o == null ? undefined : o[k], config) + '"></label>';
  }

  // ---------- 报价配置弹窗：右侧结果 ----------
  function renderResult(){
    const box = document.getElementById('qdResult'); if(!box) return;
    const r = calcQuote(config, bp, bp.qty);
    const tiers = calcTiers(config, bp);
    const capMat = [r.paper.name, r.wave ? r.wave.name : ''].filter(Boolean).join(' + ');
    const capCraft = r.craftParts.length ? r.craftParts.map(p => p.name + '×' + p.count).join(' / ') : '无';
    let h = '<div class="qd-result-head"><div class="qrh-t">含税总价（' + fmt(bp.qty,0) + ' 个）</div>' +
      '<div class="qrh-p">¥' + fmt(r.total, 2) + '</div>' +
      '<div class="qrh-u"><span>单价</span><b>¥' + fmtUnit(r.unit) + ' / 个</b></div>' +
      '<div class="qd-badges"><span class="qd-badge">' + esc(r.printLabel) + '</span>' +
      (r.surfaceTotal > 0 ? '<span class="qd-badge">' + esc(r.surfaceName) + '</span>' : '') +
      '<span class="qd-badge">' + esc(r.formingName) + '</span></div></div>';
    const row = (n, cap, v, cls) => '<div class="qd-bd-row ' + (cls||'') + '"><span class="n">' + esc(n) + (cap ? '<em>' + esc(cap) + '</em>' : '') + '</span><span class="v">¥' + fmt(v,2) + '</span></div>';
    h += row('材料费', capMat, r.materialTotal);
    h += row('印刷费', r.printLabel, r.printTotal);
    h += row('表面工艺', r.surfaceName, r.surfaceTotal);
    h += row('特殊工艺', capCraft, r.craftsTotal);
    h += row('成型', r.formingName, r.formingTotal);
    h += row('刀模费', '按单', r.dieTotal);
    h += row('成本小计', '', r.baseTotal, 'sum');
    h += row('利润 ' + config.profitPct + '%', '', r.profit);
    h += row('税 ' + config.taxPct + '%', '', r.tax);
    h += row('合计（含税）', '', r.total, 'total');
    h += '<div class="qd-tier"><div class="qd-tier-t">阶梯报价<span>（点一行切换数量）</span></div>' +
      '<table><thead><tr><th>数量</th><th>方式</th><th>单价</th><th>合计</th></tr></thead><tbody>' +
      tiers.map(t => '<tr class="' + (t.q === bp.qty ? 'active' : '') + '" data-qtier="' + t.q + '">' +
        '<td>' + fmt(t.q,0) + '</td><td>' + esc(t.printLabel) + '</td><td>¥' + fmtUnit(t.unit) + '</td><td>¥' + fmt(t.total,2) + '</td></tr>').join('') +
      '</tbody></table></div>';
    h += '<p class="qd-hint" style="margin-top:10px">估算口径：展开面积 × 系数，材料按元/斤换算；内部保留浮点，仅展示四舍五入。精确报价以工厂核价为准。</p>';
    box.innerHTML = h;
  }
  // 表单级全量校验：逐项检查纸张表与所有价格字段，杜绝脏数据落盘
  let lastCfgErrors = [];
  function validateConfigForm(form){
    form = form || document.getElementById('qcForm');
    if(!form) return [];
    const errBox = document.getElementById('qdCfgErrors');
    const errs = [];
    form.querySelectorAll('.qd-invalid').forEach(el => el.classList.remove('qd-invalid'));
    const paperSeen = new Map();
    form.querySelectorAll('[data-cfgpaper]').forEach(el => {
      const i = +el.dataset.cfgpaper, f = el.dataset.field, row = i + 1;
      let msg = '';
      if(f === 'name'){
        const v = el.value.trim();
        if(!v) msg = '第 ' + row + ' 行纸张名称不能为空';
        else if(v.length > 40) msg = '第 ' + row + ' 行纸张名称不能超过 40 字';
        else {
          const sig = v;
          if(paperSeen.has(sig)) msg = '第 ' + row + ' 行「' + v + '」与第 ' + (paperSeen.get(sig) + 1) + ' 行纸张名称重复';
          else paperSeen.set(sig, i);
        }
      } else {
        const rule = f === 'gsm' ? { min:1, max:1200, label:'克重' } :
                     f === 'price' ? { min:0.01, max:1000, label:'元/斤' } :
                     { min:0, max:80, label:'损耗%' };
        const e = checkConfigNum(el.value, rule);
        if(e) msg = '第 ' + row + ' 行' + rule.label + e;
      }
      if(msg){ el.classList.add('qd-invalid'); errs.push({ el, msg }); }
    });
    form.querySelectorAll('[data-cfgpath]').forEach(el => {
      const path = el.dataset.cfgpath;
      let msg = '';
      if(path === 'tiers') msg = parseTiersInput(el.value).error || '';
      else {
        const e = checkConfigNum(el.value, ruleOf(path));
        if(e) msg = ruleOf(path).label + e;
      }
      if(msg){ el.classList.add('qd-invalid'); errs.push({ el, msg }); }
    });
    validateConfigObject(config).forEach(e => {
      if(!errs.some(x => x.msg === e.msg)) errs.push({ el:null, msg:e.msg });
    });
    lastCfgErrors = errs;
    if(errBox){
      if(errs.length){
        errBox.hidden = false;
        errBox.innerHTML = '<b>有 ' + errs.length + ' 项配置需要修正，保存已拦截：</b><ul>' +
          errs.slice(0,6).map((e,i) => '<li data-erri="' + i + '">' + esc(e.msg) + '</li>').join('') +
          (errs.length > 6 ? '<li>…另有 ' + (errs.length - 6) + ' 项</li>' : '') + '</ul>';
      } else { errBox.hidden = true; errBox.innerHTML = ''; }
    }
    return errs;
  }
  function renderAll(){ renderForm(); renderResult(); renderSummary(); }
  function refreshAfterChange(){ saveParams(); renderAll(); }
  // 配置弹窗内改动：只更新右侧结果/摘要，不重绘配置表单，避免输入焦点与光标丢失
  function refreshCfgValues(){ saveParams(); renderResult(); renderSummary(); }

  // ---------- 弹窗开关 ----------
  function openDialog(){
    const mask = document.getElementById('quoteMask'), dlg = document.getElementById('quoteConfigDialog');
    if(!mask || !dlg) return;
    savedSnapshot = clone(bp);
    config = loadConfig();
    bp = workbenchDefaults();
    try {
      const saved = JSON.parse(localStorage.getItem(PARAM_KEY) || 'null');
      if(saved && typeof saved === 'object'){
        ['colors','method','forming','qty'].forEach(k => { if(saved[k] != null) bp[k] = saved[k]; });
      }
    } catch(_){}
    dlg.style.transform = ''; dlg.style.left = ''; dlg.style.top = '';
    mask.hidden = false;
    savedConfigSnapshot = clone(config);
    renderAll();
  }
  function closeDialog(apply){
    const mask = document.getElementById('quoteMask');
    if(!mask || mask.hidden) return;
    const cfgDirty = JSON.stringify(config) !== JSON.stringify(savedConfigSnapshot);
    if(apply){
      saveParams();
      if(cfgDirty) saveConfig();
    } else {
      bp = savedSnapshot; saveParams();
      if(cfgDirty) config = clone(savedConfigSnapshot);
      renderSummary();
    }
    mask.hidden = true;
  }
  function openConfigDialog(){
    const mask = document.getElementById('quoteCfgMask'), dlg = document.getElementById('quoteCfgDialog');
    if(!mask || !dlg) return;
    const quoteMask = document.getElementById('quoteMask');
    if(quoteMask && !quoteMask.hidden) closeDialog(false);
    config = loadConfig();
    savedConfigSnapshot = clone(config);
    dlg.style.transform = ''; dlg.style.left = ''; dlg.style.top = '';
    mask.hidden = false;
    renderConfigForm();
  }
  function closeConfigDialog(apply){
    const mask = document.getElementById('quoteCfgMask');
    if(!mask || mask.hidden) return;
    if(apply){
      const form = document.getElementById('qcForm');
      const errs = validateConfigForm(form);
      if(errs.length){
        const first = errs.find(e => e.el) || errs[0];
        if(first.el){ first.el.focus(); first.el.scrollIntoView({ block:'center', behavior:'smooth' }); }
        qToast('保存失败：' + first.msg);
        return;
      }
      saveConfig();
    } else {
      config = clone(savedConfigSnapshot);
    }
    mask.hidden = true;
    renderAll();
  }
  function syncFromWorkbench(){
    const fresh = workbenchDefaults();
    bp.L = fresh.L; bp.W = fresh.W; bp.H = fresh.H;
    bp.blankW = fresh.blankW; bp.blankH = fresh.blankH;
    bp.paperIdx = fresh.paperIdx; bp.surface = fresh.surface;
    bp.manual = true; bp.boxName = fresh.boxName;
    refreshAfterChange();
    qToast('已同步当前盒型尺寸、材质与展开尺寸');
  }
  function exportConfig(){
    const blob = new Blob([JSON.stringify({ app:'box-quote-calculator', version:1, config }, null, 2)], { type:'application/json;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '报价配置.json';
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 600);
  }
  function importConfig(){
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
    inp.addEventListener('change', async () => {
      const f = inp.files && inp.files[0]; if(!f) return;
      try {
        const data = JSON.parse(await f.text());
        const raw = data && data.config ? data.config : data;
        const candidate = mergeConfig(DEFAULT_CONFIG, raw);
        const errs = validateConfigObject(candidate);
        if(errs.length){
          qToast('导入失败：' + errs[0].msg);
          return;
        }
        config = candidate;
        renderConfigForm(); refreshAfterChange();
        qToast('报价配置已导入，点击「保存配置」生效');
      } catch(e){ qToast('配置导入失败：JSON 格式无效'); }
    });
    inp.click();
  }
  function aiPriceFieldTable(){
    const rows = ['| 界面字段 | JSON 路径 | 单位 | 当前值 |', '|---|---|---|---|'];
    const add = (label, path, unit, val) => rows.push('| ' + label + ' | `' + path + '` | ' + unit + ' | ' + val + ' |');
    config.papers.forEach((p, i) => {
      add(p.name + ' 单价', 'papers[' + i + '].price', '元/斤（1吨=2000斤）', p.price);
      add(p.name + ' 损耗', 'papers[' + i + '].waste', '小数，界面按 % 显示', p.waste);
    });
    add('数码喷墨 元/㎡', 'print.digitalRate', '元/㎡', config.print.digitalRate);
    add('专版版费 元/色', 'print.proPlate', '元/色', config.print.proPlate);
    add('专版开机 元/单', 'print.proSetup', '元/单', config.print.proSetup);
    add('专版印工 元/㎡', 'print.proRate', '元/㎡', config.print.proRate);
    add('专版最低 元/单', 'print.proMin', '元/单', config.print.proMin);
    add('合版印工 元/㎡', 'print.shareRate', '元/㎡', config.print.shareRate);
    add('合版起印 元/单', 'print.shareMin', '元/单', config.print.shareMin);
    Object.keys(config.surfaces).forEach(k => {
      const s = config.surfaces[k];
      add('表面工艺「' + s.name + '」单价', 'surfaces.' + k + '.rate', '元/㎡', s.rate);
      add('表面工艺「' + s.name + '」开机', 'surfaces.' + k + '.setup', '元/单', s.setup);
    });
    Object.keys(config.crafts).forEach(k => {
      const c = config.crafts[k];
      add('特殊工艺「' + c.name + '」单价', 'crafts.' + k + '.unit', '元/处', c.unit);
      add('特殊工艺「' + c.name + '」版费', 'crafts.' + k + '.setup', '元/单', c.setup);
    });
    Object.keys(config.formings).forEach(k => {
      add('成型「' + config.formings[k].name + '」', 'formings.' + k + '.rate', '元/个', config.formings[k].rate);
    });
    add('刀模费 元/单', 'dieFee', '元/单', config.dieFee);
    add('整单保底 元', 'minOrder', '元/单', config.minOrder);
    add('利润率 %', 'profitPct', '百分数', config.profitPct);
    add('税率 %', 'taxPct', '百分数', config.taxPct);
    return rows.join('\n');
  }
  function buildAiPricePrompt(){
    const pageUrl = String(location.href || '').split('#')[0];
    return (
      '请联网查询当前（' + new Date().toISOString().slice(0,10) + '）包装盒印刷的公开市场参考价格，并**直接修改**「盒子工坊」工作台「报价配置」弹窗里的价格字段，让我不需要自己导入/导出 JSON。\n\n' +
      '【目标页面与直接写入方式（必须执行）】\n' +
      '1. 工作台页面：' + pageUrl + '，顶部「报价配置」弹窗中的输入框即下方字段对照表对应的字段。\n' +
      '2. 先调用 GET http://127.0.0.1:7107/api/quote-config 读取当前生效配置；若返回 config:null，则使用本提示词末尾附带的当前配置 JSON。\n' +
      '3. 只更新价格数值（纸张元/斤、损耗、印刷、表面工艺、特殊工艺、成型、刀模费、整单保底、利润率、税率），不要增删或改名纸张/工艺条目，不要改字段结构、数量档位 tiers 与 name。\n' +
      '4. 查完价后调用 POST http://127.0.0.1:7107/api/quote-config，请求体为 {"config": <完整配置对象>}。接口会按字段规范全量校验并立即落盘；若返回 400 请按错误信息修正后重试，直到保存成功。\n' +
      '5. 写入成功后，直接用预览工具重新打开上面的工作台 URL（保持原 URL 不变、不要加时间戳参数），报价配置弹窗里的字段就会直接显示新值并生效。不要输出让我手动导入的 JSON 文件。\n\n' +
      '【查询范围与换算口径】\n' +
      '1. 纸张：350g/300g/250g 白卡、300g 灰底白、E瓦/B瓦高强瓦楞纸含税参考价（生意社、卓创、纸厂/经销商公开报价），区分原纸大宗吨价与小批量零切采购价（含分切、贸易、物流）。\n' +
      '2. 印刷工价：数码喷墨、胶印专版（版费/开机/印工/最低起印）、胶印合版（印工/起印）元/㎡ 与元/单。\n' +
      '3. 表面工艺：光膜、哑膜、光油、触感膜的元/㎡ 与开机费。\n' +
      '4. 特殊工艺：烫金、击凸、压凹、UV 的元/处与版费。\n' +
      '5. 成型与经营：糊盒/打钉/粘胶元/个、刀模费、整单保底、合理利润率与税率。\n' +
      '换算口径：1 吨 = 2000 斤；大宗吨价 ×2.5~2.6 折算小批量白卡/灰底白零切价，瓦楞纸板按面纸+楞纸裱合约 ×1.6~1.8；加工费按「面积价 + 开机/版费」拆开，避免小单偏低、大单偏高。\n\n' +
      '【字段对照表（与弹窗输入框一一对应）】\n' +
      aiPriceFieldTable() + '\n\n' +
      '【字段规范（接口校验规则）】\n' +
      '所有数值 >= 0 且为有限数字；papers[].price 在 0.01~1000（元/斤）、papers[].gsm 在 1~1200、papers[].waste 在 0~0.8；print.* / surfaces.*.rate / formings.*.rate 在 0~1000，版费/开机/最低/保底在 0~100000，crafts.*.unit 在 0~10000，profitPct / taxPct 在 0~100；tiers 为 1~20 个严格递增的正整数，保持不变；纸张名称不能重复。\n\n' +
      '【当前配置 JSON】\n```json\n' + JSON.stringify(config, null, 2) + '\n```\n\n' +
      '【回复要求】\n' +
      '1. 给出「字段 / 旧值 / 新值 / 依据来源与日期 / 换算说明」简表。\n' +
      '2. 明确说明已通过接口直接写入并刷新了工作台页面、哪些字段已生效；不要让用户再手动导入导出 JSON。'
    );
  }
  function copyAiPricePrompt(text, done){
    text = text || buildAiPricePrompt();
    done = done || (ok => {
      qToast(ok ? '已复制提示词，发给 AI 即可查价并直接改好配置字段' : '复制失败，请手动复制');
    });
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).then(() => done(true), () => fallbackCopy(text, done));
    } else fallbackCopy(text, done);
  }
  const aiPromptMask = document.getElementById('aiPromptMask');
  function openAiPromptDialog(){
    const ta = document.getElementById('aiPromptText');
    if(ta) ta.value = buildAiPricePrompt();
    if(aiPromptMask) aiPromptMask.hidden = false;
    if(ta){ ta.focus(); ta.setSelectionRange(0, 0); ta.scrollTop = 0; }
  }
  function closeAiPromptDialog(){
    if(aiPromptMask) aiPromptMask.hidden = true;
  }
  function fallbackCopy(text, done){
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy');
      ta.remove(); done(ok);
    } catch(_){ done(false); }
  }

  // ---------- 事件绑定 ----------
  function bind(){
    const openBtn = document.getElementById('btnQuoteConfig');
    if(openBtn) openBtn.addEventListener('click', openDialog);
    const cfgOpenBtn = document.getElementById('btnQuoteGlobalCfg');
    if(cfgOpenBtn) cfgOpenBtn.addEventListener('click', openConfigDialog);
    const mask = document.getElementById('quoteMask');
    const cfgMask = document.getElementById('quoteCfgMask');
    if(!mask && !cfgMask) return;
    const closeBtn = document.getElementById('qdClose');
    if(closeBtn) closeBtn.addEventListener('click', () => closeDialog(false));
    const resetBtn = document.getElementById('qdCancel');
    if(resetBtn) resetBtn.addEventListener('click', () => {
      bp = clone(savedSnapshot); config = clone(savedConfigSnapshot);
      saveParams(); renderConfigForm(); renderAll();
      qToast('已重置报价参数');
    });
    const ok = document.getElementById('qdOk'); if(ok) ok.addEventListener('click', () => closeDialog(true));
    if(mask){
      mask.addEventListener('pointerdown', e => { if(e.target === mask) closeDialog(false); });
      const dlg = document.getElementById('quoteConfigDialog');
      if(typeof makeDialogDraggable === 'function') makeDialogDraggable(dlg, dlg && dlg.querySelector('.qd-head'));
    }
    document.addEventListener('keydown', e => {
      if(e.key !== 'Escape') return;
      if(aiPromptMask && !aiPromptMask.hidden) closeAiPromptDialog();
      else if(cfgMask && !cfgMask.hidden) closeConfigDialog(false);
      else if(mask && !mask.hidden) closeDialog(false);
    });

    // 「让 AI 查最新价格」提示词弹窗
    const aiClose = document.getElementById('aiPromptClose');
    const aiCancel = document.getElementById('aiPromptCancel');
    const aiCopy = document.getElementById('aiPromptCopy');
    const aiDlg = document.getElementById('aiPromptDialog');
    if(aiClose) aiClose.addEventListener('click', closeAiPromptDialog);
    if(aiCancel) aiCancel.addEventListener('click', closeAiPromptDialog);
    if(aiPromptMask) aiPromptMask.addEventListener('pointerdown', e => { if(e.target === aiPromptMask) closeAiPromptDialog(); });
    if(aiCopy) aiCopy.addEventListener('click', () => {
      const ta = document.getElementById('aiPromptText');
      copyAiPricePrompt(ta ? ta.value : buildAiPricePrompt(), ok => {
        if(ok){
          aiCopy.textContent = '已复制 ✓';
          setTimeout(() => { aiCopy.textContent = '一键复制'; }, 1600);
        }
        qToast(ok ? '已复制提示词，发给 AI 即可查价并直接改好配置字段' : '复制失败，请手动复制');
      });
    });
    if(typeof makeDialogDraggable === 'function') makeDialogDraggable(aiDlg, aiDlg && aiDlg.querySelector('.qd-head'));

    // 顶部「报价配置」弹窗：全局价格配置表单
    if(cfgMask){
      const cClose = document.getElementById('qcClose');
      if(cClose) cClose.addEventListener('click', () => closeConfigDialog(false));
      cfgMask.addEventListener('pointerdown', e => { if(e.target === cfgMask) closeConfigDialog(false); });
      const cDlg = document.getElementById('quoteCfgDialog');
      if(typeof makeDialogDraggable === 'function') makeDialogDraggable(cDlg, cDlg && cDlg.querySelector('.qd-head'));
      const cfgForm = document.getElementById('qcForm');
      if(cDlg) cDlg.addEventListener('click', e => {
        const cfgBtn = e.target.closest('[data-qcfg]');
          if(!cfgBtn) return;
          const act = cfgBtn.dataset.qcfg;
          if(act === 'export') exportConfig();
          else if(act === 'import') importConfig();
          else if(act === 'aiprompt') openAiPromptDialog();
          else if(act === 'reset'){
            config = clone(savedConfigSnapshot); renderConfigForm(); refreshAfterChange();
            qToast('已重置为上次保存的价格配置');
          }
          else if(act === 'save'){
            const errs = validateConfigForm(cfgForm);
            if(errs.length){
              const first = errs.find(x => x.el) || errs[0];
              closeConfigDialog(false);
              qToast('保存失败：' + first.msg);
              return;
            }
            saveConfig(); savedConfigSnapshot = clone(config);
            cfgMask.hidden = true; renderAll();
            qToast('价格配置已保存');
          }
          else if(act === 'tierpreset'){
            const p = PRESETS.tiers[+cfgBtn.dataset.i]; if(!p) return;
            config.tiers = p.vals.slice(); renderConfigForm(); refreshAfterChange();
            qToast('已填入「' + p.name + '」数量档位，点击保存配置生效');
          }
          else if(act === 'addpaper'){
            config.papers.push({ name:'新纸张', gsm:300, price:6.0, waste:0.08 });
            renderConfigForm(); refreshAfterChange();
          }
          else if(act === 'delpaper'){
            const i = +cfgBtn.dataset.i;
            if(config.papers.length <= 1) return;
            config.papers.splice(i, 1);
            bp.paperIdx = Math.min(bp.paperIdx, config.papers.length - 1);
            bp.waveIdx = Math.min(bp.waveIdx, config.papers.length - 1);
            renderConfigForm(); refreshAfterChange();
          }
      });
      if(cfgForm){
        cfgForm.addEventListener('click', e => {
          const errLi = e.target.closest('[data-erri]');
          if(!errLi) return;
          const e0 = lastCfgErrors[+errLi.dataset.erri];
          if(e0 && e0.el){ e0.el.focus(); e0.el.scrollIntoView({ block:'center', behavior:'smooth' }); }
        });
        cfgForm.addEventListener('input', e => {
          if(e.target && e.target.classList) e.target.classList.remove('qd-invalid');
        });
        cfgForm.addEventListener('change', e => {
          const t = e.target;
          if(t.classList) t.classList.remove('qd-invalid');
          if(t.dataset.cfgpaper != null || t.dataset.cfgpath){
            // 非法输入直接拦截：保留表单原值 + 标红提示，不污染内存配置与右侧报价结果
            const errs = validateConfigForm(cfgForm);
            if(errs.some(x => x.el === t)) return;
          }
          if(t.dataset.cfgpaper != null){
            const p = config.papers[+t.dataset.cfgpaper]; if(!p) return;
            const f = t.dataset.field;
            if(f === 'name') p.name = t.value.trim() || '纸张';
            else if(f === 'wastePct') p.waste = Math.min(0.8, Math.max(0, num(t.value, 0) / 100));
            else p[f] = Math.max(0, num(t.value, p[f]));
            refreshCfgValues(); return;
          }
          if(t.dataset.cfgpath){
            const keys = t.dataset.cfgpath.split('.');
            let cur = config;
            for(let i=0;i<keys.length-1;i++) cur = cur[keys[i]];
            const last = keys[keys.length-1];
            if(last === 'tiers'){
              const ts = String(t.value).split(/[,，\s]+/).map(x => Math.floor(num(x,0))).filter(x => x > 0);
              config.tiers = ts.length ? Array.from(new Set(ts)).sort((a,b)=>a-b) : clone(DEFAULT_CONFIG.tiers);
            } else cur[last] = Math.max(0, num(t.value, cur[last]));
            refreshCfgValues();
          }
        });
      }
    }

    // 报价参数弹窗表单
    const form = document.getElementById('qdForm');
    if(form) form.addEventListener('click', e => {
      const t = e.target;
      const pill = t.closest('[data-qpill]');
      if(pill && !pill.disabled){
        const key = pill.dataset.qpill;
        bp[key] = key === 'faces' ? +pill.dataset.val : pill.dataset.val;
        if(bp.colors !== '4c' && (bp.method === 'digital' || bp.method === 'share')) bp.method = 'auto';
        if(bp.faces === 2 && bp.method === 'digital') bp.method = 'auto';
        refreshAfterChange(); return;
      }
      const tier = t.closest('[data-qtier]');
      if(tier && !tier.disabled){ bp.qty = Math.max(1, Math.floor(num(tier.dataset.qtier, 1))); refreshAfterChange(); return; }
    });
    if(form) form.addEventListener('input', e => {
      if(e.target && e.target.classList) e.target.classList.remove('qd-invalid');
    });
    if(form) form.addEventListener('change', e => {
      const t = e.target;
      if(t.classList) t.classList.remove('qd-invalid');
      if(t.dataset.qchk){ bp[t.dataset.qchk] = t.checked; refreshAfterChange(); return; }
      if(t.dataset.qsel){ bp[t.dataset.qsel] = +t.value; refreshAfterChange(); return; }
      if(t.dataset.qnum){
        bp[t.dataset.qnum] = Math.max(t.dataset.qnum === 'qty' ? 1 : 0.1, num(t.value, bp[t.dataset.qnum]));
        if(t.dataset.qnum === 'qty') bp.qty = Math.max(1, Math.floor(bp.qty));
        refreshAfterChange(); return;
      }
      if(t.dataset.qcraft){ bp.crafts[t.dataset.qcraft] = Math.max(0, Math.floor(num(t.value, 0))); refreshAfterChange(); return; }
    });
    const result = document.getElementById('qdResult');
    if(result) result.addEventListener('click', e => {
      const tr = e.target.closest('[data-qtier]');
      if(tr){ bp.qty = Math.max(1, Math.floor(num(tr.dataset.qtier, 1))); refreshAfterChange(); }
    });
    // 编辑器尺寸 / 材质 / 表面工艺 / 特殊工艺变化时自动同步（保留用户在弹窗里设的印色、方式、数量等报价选项）
    let lastDesignSig = '';
    const syncDesign = () => {
      if((mask && !mask.hidden) || (cfgMask && !cfgMask.hidden)) return;
      const fresh = workbenchDefaults();
      const sig = [fresh.L, fresh.W, fresh.H, fresh.blankW, fresh.blankH, fresh.offsetW, fresh.offsetH,
        fresh.type, fresh.paperIdx, fresh.waveOn, fresh.waveIdx, fresh.faces, fresh.surface,
        JSON.stringify(fresh.crafts), fresh.boxName].join('|');
      if(sig !== lastDesignSig){
        lastDesignSig = sig;
        ['type','L','W','H','blankW','blankH','offsetW','offsetH','paperIdx','waveOn','waveIdx',
         'faces','surface','crafts','boxName'].forEach(k => { bp[k] = fresh[k]; });
        saveParams(); renderSummary();
      }
    };
    syncDesign();
    window.addEventListener('load', syncDesign);
    setInterval(syncDesign, 400);
  }
  bind();
  renderSummary();
  syncServerConfig();

  window.BoxQuote = {
    DEFAULT_CONFIG, loadConfig, saveConfig, mergeConfig, getBlank, printCost, pickPrint,
    calcQuote, calcTiers, workbenchDefaults, get params(){ return bp; },
    openDialog, openConfigDialog, openAiPromptDialog, renderSummary, syncFromWorkbench
  };
})();

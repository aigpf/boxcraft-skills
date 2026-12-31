/* ============================================================
 * 包装设计 · 注入垫片（公共层）
 * 在 app.js / preview.js 之前加载。完全联网模式：
 *   1. 计算数据（/api/boxes、/api/dieline）由服务端下发的 bridge.js
 *      包装 fetch 并签名；本层做 v2 契约适配（请求体转换、目录投影）
 *      以及响应后处理（参数覆盖、art 注入）
 *   2. 设计稿本身（design / art base64 / copy）仍内联在 __BXH_DATA__
 *   3. 暴露 window.__BXH__ 工具（design 解析、文案渲染）
 * 不改 app.js / preview.js 任何一行。
 * ============================================================ */
(function(){
  'use strict';

  // 内联数据由 build.js 注入成 window.__BXH_DATA__
  // 完全联网后不再内联 dieline / 盒型清单，只保留设计稿 + 少量静态材质表。
  const D = window.__BXH_DATA__ || {};
  const design = D.design || {};
  const meta = D.meta || { materials: [] };   // 仅静态材质表（厚度→名称），非计算数据
  const isPreview = !!D.isPreview;
  // 工作台预览弹窗实时同步进来的草稿浮层元素（覆盖构建时设计稿快照）
  let externalArt = null;
  // 纸面颜色 / 纹理：设计稿里的 style.surface 是唯一来源，支持 {front,back} 内外侧独立；
  // 兼容旧的单对象（视为内外侧共用）。
  const surfaceCfg = (design.style && design.style.surface) || null;
  window.__BXH_SURFACES__ = window.BoxSurfaces ? window.BoxSurfaces.normalizePair(surfaceCfg) : { front: surfaceCfg, back: surfaceCfg };
  window.__BXH_SURFACE__ = window.__BXH_SURFACES__.front;
  // 表面处理（覆膜与光油）：none 无效果 / gloss 光膜 / matte 哑膜 / varnish 光油，仅作用于 3D 材质表现
  const finishCfg = design.style && design.style.finish;
  window.__BXH_FINISH__ = ['none', 'gloss', 'matte', 'varnish'].indexOf(finishCfg) >= 0 ? finishCfg : 'none';

  // ---- 1. fetch 后处理垫片 ----
  // realFetch 是 bridge.js 已包装过的 fetch（负责 logo 校验 + 签名）。
  // 若 bridge.js 未加载（服务不可用），请求会裸发并被服务端 401 拒绝。
  const realFetch = window.fetch.bind(window);
  const jsonResp = obj => new Response(JSON.stringify(obj), {
    status: 200, headers: { 'Content-Type': 'application/json' }
  });
  // 兜底数据：仅当线上取数被 CSP 拦截/离线时启用。
  // 默认 build.js 产物不含这些 → 强制在线；library 骨架注入 __BXH_LIB_META__ → 面板可查看。
  const libMeta = window.__BXH_LIB_META__ || {};
  const fbDieline = (D.dieline && Array.isArray(D.dieline.panels) && D.dieline.panels.length) ? D.dieline : null;
  const fbBoxes = (meta && meta.boxes) ? meta.boxes : (D.boxes || libMeta.boxes || []);
  const fbMaterials = (meta && meta.materials) ? meta.materials : (libMeta.materials || []);
  const dataResp = data => jsonResp({ ok: true, data });

  // 把设计稿的尺寸写进目标盒型的默认值，使右侧参数面板与设计稿一致。
  // 服务端返回的是真实盒型清单，这里只覆盖当前设计稿那一个盒型的 defaults。
  function patchBoxMeta(j){
    const wrapped = !!(j && j.data && j.data.boxes);
    const src = wrapped ? j.data : j;
    const targetId = design.box && design.box.id;
    const boxes = (src.boxes || []).map(b => {
      const c = Object.assign({}, b);
      if (c.id === targetId && design.box && design.box.params) {
        c.defaults = Object.assign({}, c.defaults || {}, design.box.params);
      }
      return c;
    });
    const m = Object.assign({}, src, { boxes });
    return wrapped ? Object.assign({}, j, { data: m }) : m;
  }

  // 在刀版响应返回前把设计稿 art 灌进 app —— 这样首次 render2D 就带贴图与底色
  function pumpArtIntoApp(){
    const app = window.__BOX3D && window.__BOX3D.app;
    if(!app) return;
    const key = app.defId || (design.box && design.box.id);
    // 只在首次灌入设计稿 art：之后用户改过的贴图/草稿恢复的值不能被后续刀版请求覆盖。
    app._pumpedDefs = app._pumpedDefs || {};
    if(!app._pumpedDefs[key]){
      app.art.byDef[key] = designFacesBySide();
      app._pumpedDefs[key] = true;
    }
    const pid = resolvePaperId();
    if(pid && !app._paperTouched) app.paperId = pid;
  }

  // ---- 1a. v2 契约适配层 ----
  // 服务端只维护 v2 唯一 id 公式（/api/v2/* 与 /api/dieline 的 v1 输出投影）；
  // UI 维持原样，这里把新契约投影成现有 app.js / preview.js 期望的元数据与请求体。
  const V2_BASIC = ['L', 'W', 'H', 't'];
  const BASIC_LABELS = { L: '长', W: '宽', H: '高', t: '纸厚' };
  function v2BoxToLegacy(item){
    const lim = item.limits || {};
    const sample = item.sampleSize || {};
    const params = {};
    for(const k of V2_BASIC){
      const range = Array.isArray(lim[k]) ? lim[k] : [1, 2000];
      params[k] = {
        label: BASIC_LABELS[k], basic: true,
        min: range[0], max: range[1],
        step: k === 't' ? 0.05 : 1,
        def: sample[k]
      };
    }
    return Object.assign({}, item, {
      tag: '参数化盒型',
      defaults: Object.assign({}, sample),
      params,
      // 高级参数由服务端自动推导；普通计算接口不接受覆盖，故不生成可编辑输入
      advParams: (item.paramMeta || []).filter(pm => pm.driven)
    });
  }
  function adaptBoxesResponse(j){
    if(!j || !j.data || !Array.isArray(j.data.boxes)) return j;
    const all = j.data.boxes;
    const ready = all.filter(b => b.status === 'ready');
    const out = Object.assign({}, j.data, {
      boxes: ready.map(v2BoxToLegacy),
      totalCount: all.length,
      materials: (j.data.materials || []).map(m => ({
        code: m.code, name: m.name, group: m.group,
        t: m.t, tMin: m.tMin, tMax: m.tMax
      }))
    });
    return Object.assign({}, j, { data: out });
  }
  function v2DielineInit(init){
    let body = null;
    try { body = JSON.parse(String((init && init.body) || '{}')); } catch(_){}
    if(!body || typeof body !== 'object') return init;
    const src = body.params || body;
    const out = { id: body.id || body.box };
    for(const k of V2_BASIC){
      if(src[k] != null && src[k] !== '') out[k] = Number(src[k]);
    }
    if(body.materialCode) out.materialCode = body.materialCode;
    if(body.bleed != null) out.bleed = body.bleed;
    return Object.assign({}, init, { body: JSON.stringify(out) });
  }

  window.fetch = function(input, init){
    let url = (typeof input === 'string') ? input : (input && input.url) || '';
    if(url.indexOf('/api/boxes') !== -1 && !url.includes('/api/boxes/')){
      const bakedResp = () => jsonResp(patchBoxMeta(
        adaptBoxesResponse({ data: { boxes: fbBoxes, materials: fbMaterials } })
      ));
      return realFetch(input, init).then(res => {
        if(!res.ok) return fbBoxes.length ? bakedResp() : res;
        return res.clone().json().then(j => {
          if(!j || !j.data || !Array.isArray(j.data.boxes)){
            return fbBoxes.length ? bakedResp() : jsonResp(j);
          }
          const got = j.data.boxes;
          // 服务端对 file://（Origin: null）等受限来源只返回 3~12 款随机抽样（HTTP 200），
          // 且抽样项的 sampleSize / defaults 也是随机的：绝不能让它覆盖构建期全量清单，
          // 否则默认尺寸与刀版都会变成随机值（表现即「刀版错位」）。
          // 构建期全量清单是真相：同 id 项一律以内置 sampleSize/defaults 为准，
          // 仅把服务端新增 id 补进来，防止受限来源随机 defaults 污染默认尺寸
          if(fbBoxes.length){
            const byId = new Map(fbBoxes.map(b => [b.id, b]));
            for(const b of got) if(b && b.id && !byId.has(b.id)) byId.set(b.id, b);
            const merged = Object.assign({}, j.data, {
              boxes: [...byId.values()],
              materials: (j.data.materials && j.data.materials.length) ? j.data.materials : fbMaterials
            });
            return jsonResp(patchBoxMeta(adaptBoxesResponse({ data: merged })));
          }
          return jsonResp(patchBoxMeta(adaptBoxesResponse(j)));
        }).catch(() => res);
      }).catch(() => fbBoxes.length ? bakedResp() : Promise.reject(new Error('连接不上盒型计算服务')));
    }
    if(url.indexOf('/api/dieline') !== -1){
      const nextInit = v2DielineInit(init);
      let req = {}; try { req = JSON.parse(String((nextInit && nextInit.body) || '{}')); } catch(_){}
      const rp = req.params || req;
      const near = (a, b, tol) => a == null || b == null || Math.abs(Number(a) - Number(b)) < tol;
      const reqId = req.id || req.box || (design.box && design.box.id) || '';
      const expectId = (design.box && design.box.id) || reqId;
      const panelSig = m => Array.isArray(m && m.panels) ? m.panels.map(p => p.id).sort().join(',') : '';
      // 兜底快照只在「盒型 + 尺寸」都与本次请求一致时启用：
      // 避免改尺寸 / 换盒型后误用旧刀版，造成刀线、面板填色与标注错位
      const fbDielineMatch = () => {
        if(!fbDieline || !expectId || reqId !== expectId) return false;
        if(fbDieline.box && fbDieline.box.id && fbDieline.box.id !== expectId) return false;
        const fp = fbDieline.params || {};
        return ['L','W','H','t'].every(k => near(rp[k], fp[k], 0.01));
      };
      const useBaked = () => {
        window.__BXH_DIELINE_FALLBACK__ = 'exact-snapshot';
        if(!isPreview) pumpArtIntoApp();
        return dataResp(fbDieline);
      };
      // 受限来源（file://、Origin: null）可能返回 HTTP 200 的抽样刀版：
      // 尺寸不符、盒型不符或面板集合不符都判为错版，改用构建期精确刀版快照
      const isWrongDieline = j => {
        if(!j || j.ok === false || !j.data || !Array.isArray(j.data.panels) || !j.data.panels.length) return true;
        const d = j.data;
        const gotId = (d.box && d.box.id) || d.id || d.boxId || d.def || '';
        // 请求自带盒型 id 时只认请求值；仅无 id 的旧式调用才回退当前设计稿盒型
        const wantId = req.id || req.box || expectId;
        if(gotId && wantId && gotId !== wantId) return true;
        const gp = d.params || {};
        if(['L','W','H','t'].some(k => rp[k] != null && gp[k] != null && !near(rp[k], gp[k], 0.05))) return true;
        // 面板集合快照只用于校验「原设计稿精确参数」这一次查询；
        // 尺寸/材质弹窗改参数后面板集合或展开尺寸会合理变化，绝不能拿旧快照否定新结果
        if(fbDielineMatch() && panelSig(d) && panelSig(d) !== panelSig(fbDieline)) return true;
        return false;
      };
      return realFetch(input, nextInit).then(res => {
        if(!res.ok) return fbDielineMatch() ? useBaked() : res;
        return res.clone().json().then(j => {
          if(isWrongDieline(j) && fbDielineMatch()) return useBaked();
          if(!isPreview) pumpArtIntoApp();
          return res;
        }).catch(() => {
          if(!isPreview) pumpArtIntoApp();
          return res;
        });
      }).catch(() => fbDielineMatch() ? useBaked() : Promise.reject(new Error('连接不上盒型计算服务')));
    }
    if(url.indexOf('/api/v2/dieline') !== -1){
      // /api/v2/dieline 用于出血轮廓(_bleedFaces)与 3D 折叠动画(_v2fold)。
      // 受限来源（file://、Origin: null）同样会返回 HTTP 200 的随机抽样 v2：
      // id / 尺寸 / 展开尺寸 / 面板集合任一不符即为错版，必须拦截，
      // 否则会把别款盒型的出血线画在正确刀版上（视觉即「刀版错位」）。
      const nextInit = v2DielineInit(init);
      let req = {}; try { req = JSON.parse(String((nextInit && nextInit.body) || '{}')); } catch(_){}
      const rp = req;
      const expectId = req.id || (design.box && design.box.id) || '';
      const near = (a, b, tol) => a == null || b == null || Math.abs(Number(a) - Number(b)) < tol;
      const faceSig = list => Array.isArray(list) ? list.map(f => f.name || f.id).sort().join(',') : '';
      const panelSig = m => Array.isArray(m && m.panels) ? m.panels.map(p => p.id).sort().join(',') : '';
      const exactV2 = () => {
        if(!fbDieline || !expectId) return null;
        const fp = fbDieline.params || {};
        if(!['L','W','H','t'].every(k => near(rp[k], fp[k], 0.01))) return null;
        const bb = fbDieline.bbox || {};
        // 直接由已校验的 v1 面板轮廓合成等价 faces，出血线与面板严格重合；
        // 不注入 fold，避免抽样动画污染 3D
        const faces = (fbDieline.panels || []).map(p => ({
          name: p.id, x: 0, y: 0,
          dlist: (p.pts || []).map((q, i) => ({ m: i ? 'L' : 'M', x: q[0], y: q[1] })).concat([{ m: 'Z' }])
        }));
        window.__BXH_V2_DIELINE_FALLBACK__ = 'exact-snapshot';
        return dataResp({
          id: expectId, name: (design.box && design.box.name) || '',
          size: { L: fp.L, W: fp.W, H: fp.H, t: fp.t },
          totalX: bb.w || bb.x1 || 0, totalY: bb.h || bb.y1 || 0,
          params: {}, faces, folds: [], holes: [], fold: null, warnings: []
        });
      };
      const isWrongV2 = j => {
        if(!j || j.ok === false || !j.data || !Array.isArray(j.data.faces) || !j.data.faces.length) return true;
        const d = j.data;
        if(expectId && d.id && d.id !== expectId) return true;
        const sz = d.size || {};
        if(['L','W','H','t'].some(k => rp[k] != null && sz[k] != null && !near(rp[k], sz[k], 0.05))) return true;
        // 展开宽高与面板集合快照只校验「原设计稿精确参数」这一次查询；
        // 改尺寸后 totalX/totalY 必然变化，不能拿旧快照把合法的新刀版判成错版
        if(fbDielineMatch()){
          const bb = fbDieline.bbox || {};
          if(bb.w && d.totalX && !near(bb.w, d.totalX, 0.5)) return true;
          if(bb.h && d.totalY && !near(bb.h, d.totalY, 0.5)) return true;
          const want = panelSig(fbDieline), got = faceSig(d.faces);
          if(want && got && want !== got) return true;
        }
        return false;
      };
      const rejectV2 = () => jsonResp({ ok: false, error: {
        code: 'V2_DIELINE_MISMATCH',
        message: '当前打开方式无法计算新尺寸；请通过本地服务 http://127.0.0.1:7107 打开工作台，并确认可访问 box.qianqianquege.com'
      } });
      return realFetch(input, nextInit).then(res => {
        if(!res.ok){ const ex = exactV2(); return ex || res; }
        return res.clone().json().then(j => {
          if(isWrongV2(j)) return exactV2() || rejectV2();
          return res;
        }).catch(() => res);
      }).catch(() => exactV2() || rejectV2());
    }
    if(url.indexOf('/api/thumbs') !== -1){
      // 盒型切换已移除，缩略图接口在本应用里没用到，本地空响应即可
      return Promise.resolve(jsonResp({ ok: true, data: { boxes: [] } }));
    }
    return realFetch(input, init);
  };

  // ---- 1b. 成品态：把 design 的盒型/纸色写进 URL 参数 ----
  // preview.js 的 readUrlConfig() 默认盒型与联网取回的刀版可能不符
  if(isPreview && design.box && design.box.id){
    try{
      const u = new URL(location.href);
      u.searchParams.set('box', design.box.id);
      // 纸色以结构材质为准（三层瓦楞=牛皮瓦楞纸），与工作台保持一致；
      // resolvePaperId 会忽略 palette.paper 里的色值（那是印刷主色，不是纸材）。
      u.searchParams.set('paper', resolvePaperId());
      // 设计稿尺寸写进 URL（不覆盖显式传参），保证纯分享链接打开也能取到正确刀版
      const dp = design.box.params || {};
      for(const k of ['L', 'W', 'H', 't']){
        if(dp[k] != null && dp[k] !== '' && !u.searchParams.has(k)) u.searchParams.set(k, String(dp[k]));
      }
      if(design.render && design.render.view) u.searchParams.set('view', design.render.view);
      history.replaceState(null, '', u.href);
    }catch(_){}
  }

  // ---- 2. 工具对象 ----
  function parseFaceKey(key){
    // 'lid' -> {panelId:'lid', side:'front'}
    // 'lid@back' -> {panelId:'lid', side:'back'}
    const i = key.indexOf('@');
    if(i < 0) return { panelId: key, side: 'front' };
    return { panelId: key.slice(0, i), side: key.slice(i + 1) || 'front' };
  }
  function designFacesBySide(){
    // 工作台预览弹窗实时同步的草稿优先：与工作台 2D/3D 严格同源
    if(externalArt){
      const out = { front: {}, back: {} };
      for(const side of ['front', 'back']){
        const s = externalArt[side] || {};
        for(const pid of Object.keys(s)){
          const d = Object.assign({}, s[pid]);
          d.src = d.src || d.dataSrc || '';
          d.dataSrc = d.dataSrc || d.src;
          out[side][pid] = d;
        }
      }
      if(externalArt.floats) out.floats = JSON.parse(JSON.stringify(externalArt.floats));
      return out;
    }
    // 还原前端 art.byDef[defId] = {front:{}, back:{}} 结构
    const out = { front: {}, back: {} };
    const faces = design.faces || {};
    for(const key of Object.keys(faces)){
      const f = faces[key];
      const { panelId, side } = parseFaceKey(key);
      const d = Object.assign({}, f);
      if(!d.side) d.side = side;
      // src 优先（含工艺滤镜的渲染版），dataSrc 为原图兜底
      d.src = (d.art && (d.art.src || d.art.dataSrc)) || d.src || '';
      d.dataSrc = (d.art && (d.art.dataSrc || d.art.src)) || d.dataSrc || '';
      if(d.art){
        d.aspect  = d.art.aspect  != null ? d.art.aspect  : 1;
        d.cx      = d.art.cx      != null ? d.art.cx      : 0.5;
        d.cy      = d.art.cy      != null ? d.art.cy      : 0.5;
        d.wFrac   = d.art.wFrac   != null ? d.art.wFrac   : 0.8;
        d.rot     = d.art.rot     != null ? d.art.rot     : 0;
        d.origName= d.art.origName || d.origName || '';
        d.floatId = d.art.floatId || '';
        d.opacity = d.art.opacity != null ? d.art.opacity : 1;
        d.flipH   = !!d.art.flipH;
        d.flipV   = !!d.art.flipV;
        d.z       = d.art.z || 0;
        d.svgColor= d.art.svgColor || '';
      }
      out[side][panelId] = d;
    }
    if(design.floats) out.floats = JSON.parse(JSON.stringify(design.floats));
    return out;
  }

  // 面板 bbox（mm 坐标）
  function panelBBox(pts){
    let x0=1e9,y0=1e9,x1=-1e9,y1=-1e9;
    for(const q of pts){ if(q[0]<x0)x0=q[0]; if(q[0]>x1)x1=q[0]; if(q[1]<y0)y0=q[1]; if(q[1]>y1)y1=q[1]; }
    return { x0, y0, x1, y1, w:x1-x0, h:y1-y0 };
  }
  // 文本位置：cx/cy 归一化 → mm 坐标
  function textXY(panelPts, t){
    const bb = panelBBox(panelPts);
    return { x: bb.x0 + (t.cx != null ? t.cx : 0.5) * bb.w,
             y: bb.y0 + (t.cy != null ? t.cy : 0.5) * bb.h };
  }
  function esc(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
      ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function copyText(key){
    const c = design.copy || {};
    return c[key] != null ? c[key] : '';
  }

  // 生成文案层 SVG（每个 text 带 data-element-id 供框选命中）
  function buildTextLayer(model, side, k){
    const faces = design.faces || {};
    const copy = design.copy || {};
    const byId = model.byId || {};
    const font = "'Noto Sans SC','PingFang SC','Microsoft YaHei',sans-serif";
    let s = '';
    for(const key of Object.keys(faces)){
      const parsed = parseFaceKey(key), f = faces[key];
      if(parsed.side !== side) continue;
      const p = byId[parsed.panelId];
      if(!p || !f.text || !f.text.length) continue;
      const cid = String(p.id).replace(/[^a-zA-Z0-9_-]/g,'_');
      s += '<g clip-path="url(#pclip-' + cid + ')">';
      for(const t of f.text){
        const txt = copy[t.key];
        if(txt == null || txt === '') continue;
        const xy = textXY(p.pts, t);
        const size = (t.size || 12) * (k || 1);
        const color = t.color || '#3E2723';
        const anchor = t.anchor || 'middle';
        const rot = t.rot || 0;
        const eid = parsed.panelId + '@' + parsed.side + ':text:' + t.key;
        const tr = rot ? ' transform="rotate(' + rot + ' ' + xy.x.toFixed(2) + ' ' + xy.y.toFixed(2) + ')"' : '';
        s += '<text data-element-id="' + esc(eid) + '" data-element-type="text" ' +
             'x="' + xy.x.toFixed(2) + '" y="' + xy.y.toFixed(2) + '" ' +
             'font-family="' + font + '" font-size="' + size.toFixed(2) + '" ' +
             'font-weight="600" fill="' + esc(color) + '" text-anchor="' + anchor + '" ' +
             'dominant-baseline="central" paint-order="stroke" stroke="' + esc((f.color||'#ffffff')) +
             '" stroke-width="' + (size*0.16).toFixed(2) + '" stroke-linejoin="round"' + tr + '>' +
             esc(txt) + '</text>';
      }
      s += '</g>';
    }
    return s;
  }

  // 纸张 paperId：以盒型结构材质为准，保证「选了瓦楞纸，2D/3D/两态都用瓦楞纸」。
  // 依据 design.box.params.t 在静态材质表里反查材质名：
  //   名字含「瓦楞」→ wlz；含「白卡」→ white；含「灰板/裱纸/礼盒」→ qsnpz；其余按厚度兜底。
  // design.palette.paper 只接受预设名（white/wlz/牛皮…）作为显式覆盖；色值（#RRGGBB）
  // 是印刷主色，不是纸材，一律忽略。
  function resolvePaperId(){
    const t = design.box && design.box.params && +design.box.params.t;
    const mats = (meta && meta.materials) || (meta && meta.data && meta.data.materials) || [];
    const mat = isFinite(t) ? mats.find(m => m.t > 0 && Math.abs(m.t - t) < 0.05) : null;
    const name = mat ? String(mat.name || '') : '';
    // 显式预设名覆盖（仅当 palette.paper 是纸材预设名，不是色值）
    const pal = (design.style && design.style.palette && design.style.palette.paper) || '';
    const preset = (typeof pal === 'string' && !/^[#hslrgb]|^[0-9]/i.test(pal)) ? pal : '';
    if(/^(kraft|wlz|牛皮)$/.test(preset)) return 'wlz';
    if(/^(ssnpz|深牛皮)$/.test(preset)) return 'ssnpz';
    if(/^(qsnpz|浅牛皮)$/.test(preset)) return 'qsnpz';
    if(/^(white|白卡)$/.test(preset)) return 'white';
    // 按结构材质名推断
    if(/瓦楞/.test(name)) return 'wlz';
    if(/白卡/.test(name)) return 'white';
    if(/灰板|裱纸|礼盒/.test(name)) return 'qsnpz';
    // 兜底：厚纸板按瓦楞牛皮，薄卡按白卡
    if(isFinite(t)) return t >= 1.2 ? 'wlz' : 'white';
    return 'white';
  }

  // 轻量对齐 v2 生产数据：把真实折角与阶段时序投影到 v1 折叠树（几何与折向仍沿用 v1）
  // fold.anim 中同名折痕可能分步来回折（如 120° 再 -29.8°），净旋转和即最终折角。
  function attachFoldAnim(model, fold){
    if(!model || !fold) return false;
    const stages = Array.isArray(fold.stages) && fold.stages.length ? fold.stages : null;
    if(stages && model.foldPlan){
      const byChild = Object.create(null);
      stages.forEach((st, i) => {
        const item = Object.assign({}, st, { index: i });
        for(const id of (st.ids || [])) byChild[id] = item;
      });
      model.foldPlan = Object.assign({}, model.foldPlan, {
        stages, byChild, durationMs: fold.durationMs || model.foldPlan.durationMs
      });
    }
    const angleByName = Object.create(null);
    for(const a of (fold.anim || [])){
      if(a.action && a.action !== 'rotate') continue;
      const rot = Number(a.rotate);
      if(!isFinite(rot) || !a.name) continue;
      angleByName[a.name] = (angleByName[a.name] || 0) + rot;
    }
    const byId = model.byId || (model.byId = Object.create(null));
    if(!Object.keys(byId).length && Array.isArray(model.panels)){
      for(const pn of model.panels) byId[pn.id] = pn;
    }
    let applied = 0;
    for(const par of Object.keys(model.children || {})){
      for(const cid of model.children[par]){
        const h = byId[cid] && byId[cid].hinge;
        if(!h) continue;
        let sum = angleByName[par + '_' + cid];
        if(sum == null) sum = angleByName[cid + '_' + par];
        if(sum == null) continue;
        const mag = Math.abs(sum);
        if(isFinite(mag) && mag <= 180){ h.deg = mag; applied++; }
      }
    }
    model.foldAnim = fold.anim || null;
    return applied > 0;
  }

  // ---- 参数化图片：库图 URL 带 ?w=1920&h=1080&fit=limit，去参数即原图；内联图构建期限尺并用 orig-map 还原原图 ----
  const WEB_MAX_W = 1920, WEB_MAX_H = 1080;
  const _webOut = Object.create(null), _urlData = Object.create(null);
  async function sha16(s){
    if(window.crypto && window.crypto.subtle){
      try {
        const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s));
        return Array.from(new Uint8Array(buf)).slice(0, 8).map(x => x.toString(16).padStart(2, '0')).join('');
      } catch(_){}
    }
    let h = 2166136261;
    for(let i = 0; i < s.length; i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ('00000000' + (h >>> 0).toString(16)).slice(-8);
  }
  function ensure(src){
    return new Promise(resolve => {
      if(typeof src !== 'string' || !/^data:image\/(png|jpe?g|webp)/i.test(src)) return resolve(src);
      if(_webOut[src]) return resolve(_webOut[src]);
      const im = new Image();
      im.onload = () => {
        const w = im.naturalWidth || 0, h = im.naturalHeight || 0;
        if(w <= WEB_MAX_W && h <= WEB_MAX_H){ _webOut[src] = src; return resolve(src); }
        const sc = Math.min(1, WEB_MAX_W / w, WEB_MAX_H / h);
        const cw = Math.max(1, Math.round(w * sc)), ch = Math.max(1, Math.round(h * sc));
        const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
        const ctx = cv.getContext('2d');
        const isPng = /^data:image\/png/i.test(src);
        if(!isPng){ ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cw, ch); }
        ctx.drawImage(im, 0, 0, cw, ch);
        const out = cv.toDataURL(isPng ? 'image/png' : 'image/jpeg', isPng ? undefined : 0.88);
        _webOut[src] = out; resolve(out);
      };
      im.onerror = () => resolve(src);
      im.src = src;
    });
  }
  // 工作台可能由内置预览面板或 file:// 打开，此时相对 /ai-... 不指向 7107 服务；
  // 统一把库图路径改写到本地设计库服务，保证 AI 双库缩略图与选图始终可用。
  const LIB_ORIGIN = (location.protocol === 'file:' || location.port !== '7107')
    ? 'http://127.0.0.1:7107' : '';
  const LIB_IMG_RE = /^(?:https?:\/\/127\.0\.0\.1:7107)?\/(assets|textures|ai-assets|ai-textures|fonts)\//i;
  const absLibUrl = src => (LIB_ORIGIN && typeof src === 'string' && LIB_IMG_RE.test(src) && !/^https?:/i.test(src))
    ? LIB_ORIGIN + src : src;
  function loadUrlData(url){
    url = absLibUrl(url);
    if(!url) return Promise.resolve('');
    if(_urlData[url]) return Promise.resolve(_urlData[url]);
    return fetch(url).then(r => {
      if(!r.ok) throw new Error('HTTP ' + r.status);
      return r.blob();
    }).then(blob => new Promise((res, rej) => {
      const rd = new FileReader();
      rd.onload = () => res(String(rd.result || ''));
      rd.onerror = rej;
      rd.readAsDataURL(blob);
    })).then(s => { _urlData[url] = s; return s; }).catch(() => '');
  }
  function withParams(src, params){
    if(typeof src !== 'string' || !LIB_IMG_RE.test(src)) return src;
    const qs = Object.keys(params).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&');
    return absLibUrl(src.split('?')[0]) + '?' + qs;
  }
  const webUrl = src => withParams(src, { w: WEB_MAX_W, h: WEB_MAX_H, fit: 'limit' });
  const thumbUrl = src => withParams(src, { w: 240, h: 240, fit: 'cover' });
  const origUrl = src => (typeof src === 'string' && LIB_IMG_RE.test(src)) ? absLibUrl(src).split('?')[0] : src;
  async function origSrc(src){
    src = absLibUrl(src);
    if(typeof src !== 'string' || !src || /^data:image\/svg\+xml/i.test(src)) return src;
    if(LIB_IMG_RE.test(src)){
      const s = await loadUrlData(origUrl(src));
      if(s) return s;
      return src;
    }
    const map = window.__BXH_ORIG_MAP__;
    if(map && map.byHash && /^data:image\//i.test(src)){
      const hash = await sha16(src);
      const e = map.byHash[hash];
      if(e && e.file){
        const did = new URLSearchParams(location.search).get('id') || (design.meta && design.meta.design_id) || '';
        const s = await loadUrlData((did ? 'designs/' + encodeURIComponent(did) + '/' : '') + e.file);
        if(s) return s;
      }
    }
    return src;
  }
  window.BoxWebImage = { MAX_W: WEB_MAX_W, MAX_H: WEB_MAX_H, webUrl, thumbUrl, origUrl, ensure, origSrc, loadUrlData, absLibUrl };

  window.__BXH__ = {
    data: D, design, meta, dieline: null, isPreview,
    parseFaceKey, designFacesBySide, panelBBox, textXY,
    faceSurface: d => window.BoxSurfaces ? window.BoxSurfaces.faceSurface(d) : { mode: 'none' },
    surfaceTileSrc: sf => window.BoxSurfaces ? window.BoxSurfaces.surfaceTileSrc(sf) : (sf && (sf.dataSrc || '')),
    buildTextLayer, resolvePaperId, esc, copyText, attachFoldAnim,
    setExternalArt: a => { externalArt = a || null; },
    hasExternalArt: () => !!externalArt,
    hasMigratedStaticText: () => staticTextMigrated
  };

  // 工作台预览弹窗通过 bxh:surface 一并送来当前草稿的 art（member: art）；
  // 收到后让 2D 设计层与 3D 材质按最新草稿重绘。
  let staticTextMigrated = false;
  window.addEventListener('message', e => {
    const d = e && e.data;
    if(!d || d.type !== 'bxh:surface' || !d.art) return;
    externalArt = d.art;
    if(d.staticTextMigrated) staticTextMigrated = true;
    window.dispatchEvent(new CustomEvent('pv:art', { detail: { art: externalArt } }));
  });
})();

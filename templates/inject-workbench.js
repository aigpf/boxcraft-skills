/* ============================================================
 * 包装设计 · 工作台注入层（在 app.js 之后加载）
 *   art/color 已由 inject-common 在 fetch 垫片里灌入
 *   本层负责：① 文案层追加（可命中元素）② 元素命中与反馈接口
 * 不改 app.js / preview3d.js 任何一行。
 * ============================================================ */
(function(){
  'use strict';
  const B = window.__BXH__;
  if(!B || B.isPreview) return;
  const design = B.design;
  const stage = document.getElementById('stage');
  if(!stage) return;

  const app = () => (window.__BOX3D && window.__BOX3D.app) || null;

  // ---- 1. 文案层 ----
  let lastSig = '', suppressStatic = false;
  function decorate(){
    const a = app(); if(!a || !a.model) return;
    const side = a.art.side || 'front';
    const k = a.view.w / Math.max(50, a.Wpx);
    // 签名含面板数/面/视宽/foldP，变化才重画，避免 observer 自触发死循环
    const sig = [Object.keys(a.model.byId||{}).length, side, a.view.w|0, a.foldP].join('|');
    if(sig === lastSig && stage.querySelector('[data-bxh-text]')) return;
    lastSig = sig;

    let layer = stage.querySelector('g[data-bxh-text]');
    if(!layer){
      layer = document.createElementNS('http://www.w3.org/2000/svg','g');
      layer.setAttribute('data-bxh-text','1');
      layer.setAttribute('pointer-events','none');
    }
    // 工作台已把静态文案升级为可编辑 floats：永久禁用旧 SVG 静态文案层，杜绝双重叠影
    layer.innerHTML = suppressStatic ? '' : B.buildTextLayer(a.model, side, k);
    if(!layer.parentNode) stage.appendChild(layer);

    // 面板兜底命中属性
    stage.querySelectorAll('polygon[data-pid]').forEach(p => {
      if(!p.getAttribute('data-element-id')){
        p.setAttribute('data-element-type','panel');
        p.setAttribute('data-element-id', p.getAttribute('data-pid')+'@'+side);
      }
    });
  }
  const obs = new MutationObserver(() => setTimeout(decorate, 0));
  obs.observe(stage, { childList:true });
  document.addEventListener('bxh:sidechange', decorate);
  // 旧式 faces[pid].text 升级成可编辑 floats 后，强制重画静态文案层（此时应为空）
  window.addEventListener('bxh:statictextmigrated', () => { suppressStatic=true; lastSig=''; decorate(); });

  // ---- 2. 元素命中（供反馈接口调用） ----
  const hit=(el,r)=>{ try{const b=el.getBoundingClientRect();return !(b.right<r.l||b.left>r.r||b.bottom<r.t||b.top>r.b);}catch(_){return false;} };

  function target(r){
    const texts=stage.querySelectorAll('text[data-element-type="text"]');
    for(const t of texts) if(hit(t,r)) return {id:t.getAttribute('data-element-id'),type:'text'};
    const a=app();
    for(const im of stage.querySelectorAll('image[href]')){
      if(hit(im,r)){
        const g=im.closest('g[data-pid]');
        const pid=g?g.getAttribute('data-pid'):(a&&a.art.sel||'');
        const side=(a&&a.art.side)||'front';
        return {id:pid+'@'+side+':art',type:'art'};
      }
    }
    for(const p of stage.querySelectorAll('polygon[data-element-type="panel"]')){
      if(hit(p,r)) return {id:p.getAttribute('data-element-id'),type:'panel'};
    }
    return null;
  }

  // ---- 3. 反馈浮层 ----
  const screenshot=()=>{
    try{ return 'data:image/svg+xml;base64,'+btoa(unescape(encodeURIComponent(new XMLSerializer().serializeToString(stage)))); }
    catch(_){return '';}
  };
  const payload=(t,r,note)=>{
    const parts=t.id.split('@'), pid=parts[0], side=(parts[1]||'front').split(':')[0];
    return {
      id:'fb-'+Date.now(), at:new Date().toISOString(),
      designId:(design.meta&&design.meta.design_id)||'',
      revision:(design.meta&&design.meta.revision)||0,
      target:{panelId:pid,side,elementId:t.id,elementType:t.type},
      bbox:{x:Math.round(r.l),y:Math.round(r.t),w:Math.round(r.r-r.l),h:Math.round(r.b-r.t)},
      note:note||'', screenshot:screenshot()
    };
  };
  const copyText=p=>'【包装设计·改稿反馈】\n命中：'+p.target.elementId+'\n类型：'+p.target.elementType+
    '\n要求：'+(p.note||'（未填写）')+'\n版本：r'+p.revision+'\n截图：[见工作台页面框选区域]';
  function doCopy(txt){
    try{ if(navigator.clipboard&&navigator.clipboard.writeText) navigator.clipboard.writeText(txt);
      else{const ta=document.createElement('textarea');ta.value=txt;document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();}
    }catch(_){}
  }
  function openFb(t,r){
    let box=document.getElementById('bxhFb');
    if(!box){
      box=document.createElement('div');box.id='bxhFb';
      box.style.cssText='position:fixed;right:20px;bottom:20px;width:340px;background:#fff;border:1px solid #e8e2d8;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.18);padding:16px;z-index:10000;font:14px/1.6 "Noto Sans SC","Microsoft YaHei",sans-serif;color:#3a342c';
      document.body.appendChild(box);
    }
    box.innerHTML='<div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:15px">框选反馈</b><button id="fbc" style="border:0;background:none;font-size:20px;cursor:pointer">×</button></div>'+
      '<div style="background:#f6f3ee;border-radius:8px;padding:10px;margin:8px 0;font-size:13px">命中：<code>'+B.esc(t.id)+'</code><br>类型：'+({text:'文字',art:'图案',panel:'面板'}[t.type]||t.type)+'</div>'+
      '<textarea id="fbn" placeholder="输入修改要求，如：标题换成更粗的字体" style="width:100%;height:70px;border:1px solid #ddd;border-radius:8px;padding:8px;box-sizing:border-box"></textarea>'+
      '<div style="display:flex;gap:8px;margin-top:10px"><button id="fbs" style="flex:1;background:#ff6a3d;color:#fff;border:0;border-radius:8px;padding:9px;cursor:pointer;font-weight:600">导出反馈给 AI</button>'+
      '<button id="fbcopy" style="background:#eee;border:0;border-radius:8px;padding:9px;cursor:pointer">复制文本</button></div>'+
      '<div id="fbst" style="margin-top:8px;font-size:12px;color:#888"></div>';
    box.querySelector('#fbc').onclick=()=>box.remove();
    const note=box.querySelector('#fbn'), st=box.querySelector('#fbst');
    box.querySelector('#fbs').onclick=()=>{
      const p=payload(t,r,note.value);
      const txt=JSON.stringify(p,null,2);
      const blob=new Blob([txt],{type:'application/json;charset=utf-8'});
      const url=URL.createObjectURL(blob);
      const a=document.createElement('a');
      a.href=url; a.download='改稿反馈.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1500);
      st.textContent='✓ 已导出「改稿反馈.json」，拖回 WorkBuddy 对话让 AI 改稿即可。';
    };
    box.querySelector('#fbcopy').onclick=()=>{doCopy(copyText(payload(t,r,note.value)));st.textContent='✓ 已复制，粘贴回 WorkBuddy 对话即可。';};
  }

  // ---- 4. 顶部标识：h1 统一「盒子工坊-{盒型名}」，浏览器标签首帧即显示完整设计标题 ----
  const boxName=(design.box&&design.box.name)||'包装盒';
  const fullTitle='盒子工坊-'+boxName;
  const hDesignName=String((design.meta&&design.meta.title)||boxName||'未命名设计').trim();
  const hTypePart=boxName&&boxName!==hDesignName&&!hDesignName.includes(boxName)?'（'+boxName+'）':'';
  const hParams=(design.box&&design.box.params)||{};
  const hFmt=v=>Number(v)>0?String(Number(Number(v).toFixed(1))):'';
  const hDims=['L','W','H'].map(k=>hFmt(hParams[k]));
  const hSize=hDims.every(Boolean)?hDims.join('×')+' mm':'';
  let hId='';
  try{ hId=decodeURIComponent(new URLSearchParams(location.search).get('id')||'').trim(); }catch(_){}
  hId=hId||String((design.meta&&design.meta.design_id)||'').trim();
  const hParts=['盒子工坊-'+hDesignName+hTypePart];
  if(hSize) hParts.push(hSize);
  if(hId) hParts.push(hId);
  document.title=hParts.join(' · ');
  const h1=document.querySelector('header h1');if(h1)h1.textContent=fullTitle;
  const sub=document.querySelector('header .brand p');if(sub){ sub.textContent=''; sub.hidden=true; }
  const brand=document.getElementById('brandHome');if(brand)brand.title=fullTitle;

  window.__BXH_WORKBENCH__={decorate,target,openFb};
})();

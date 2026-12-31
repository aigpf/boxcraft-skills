/* ============================================================
 * 包装设计 · 平台注入层（在 preview.js 之后加载）
 *   预览页 2D 只画纸色/刀版、不画贴图，且 state 只读。
 *   本层在每次 render2D 后追加一个「设计层」：面板底色 + 贴图 + 文案。
 *   3D 贴图由 preview3d.js 处理（若未生效，至少 2D 完整）。
 * 不改 preview.js / preview3d.js。
 * ============================================================ */
(function(){
  'use strict';
  const B=window.__BXH__;
  if(!B||!B.isPreview) return;
  const design=B.design;
  const stage=document.getElementById('stage');
  if(!stage) return;

  const PV=()=>window.__BOX_PREVIEW__||null;
  let lastSig='';

  // 顶部标识：统一「盒子工坊-{盒型名}」，副标题只保留参数（由 #pvSpec 显示）
  function retitle(){
    const boxName=(design.box&&design.box.name)||'包装盒';
    const fullTitle='盒子工坊-'+boxName;
    document.title=fullTitle+' · 平台';
    const h1=document.getElementById('pvTitle');
    if(h1)h1.textContent=fullTitle;
    const sub=document.getElementById('pvSub');
    if(sub){ sub.textContent=''; sub.hidden=true; }
    const dot=document.querySelector('.pv-subline .pv-sep-dot');
    if(dot)dot.hidden=true;
    const brand=document.getElementById('brandHome');if(brand)brand.title=fullTitle;
  }

  // 工作台预览弹窗实时同步草稿时，用 __BXH__.designFacesBySide() 覆盖构建时快照
  function activeFaces(){
    if(!B.hasExternalArt || !B.hasExternalArt()) return design.faces||{};
    const bySide=B.designFacesBySide(), stat=design.faces||{}, out={};
    for(const side of ['front','back']){
      for(const pid of Object.keys(bySide[side]||{})){
        const key=side==='front'?pid:pid+'@back';
        const d=bySide[side][pid];
        const merged=Object.assign({},stat[key],d);
        if(d.color===undefined) merged.color='';
        if(d.surface===undefined) merged.surface=null;
        // 旧式静态 text 已在工作台升级为可编辑 floats：这里抹掉构建快照的静态文案，避免双重叠影
        if(B.hasMigratedStaticText && B.hasMigratedStaticText()) merged.text=[];
        out[key]=merged;
      }
    }
    return out;
  }

  function buildDesignLayer(m, side){
    const faces=activeFaces(), copy=design.copy||{}, byId=m.byId||{};
    const font="'Noto Sans SC','PingFang SC','Microsoft YaHei',sans-serif";
    const bb=m.bbox, sx=bb.x0+bb.x1, back=side==='back';
    const f=n=>(+n).toFixed(2);
    let s='<defs>';
    for(const p of m.panels){
      const cid=String(p.id).replace(/[^a-zA-Z0-9_-]/g,'_');
      s+='<clipPath id="bxh-clip-'+cid+'"><polygon points="'+p.pts.map(q=>q[0].toFixed(2)+','+q[1].toFixed(2)).join(' ')+'"/></clipPath>';
    }
    // 单面独立纹理 pattern（与工作台 2D / 3D / PDF 同源）
    if(window.BoxSurfaces){
      for(const key of Object.keys(faces)){
        const pk=B.parseFaceKey(key), fc=faces[key];
        if(pk.side!==side || !fc || !fc.surface) continue;
        const fs=window.BoxSurfaces.faceSurface(fc.surface);
        if(fs.mode!=='texture' && fs.mode!=='image') continue;
        const uri=window.BoxSurfaces.surfaceTileSrc(fs);
        if(!uri) continue;
        const cid=String(pk.panelId).replace(/[^a-zA-Z0-9_-]/g,'_');
        s+='<pattern id="bxh-face-pat-'+cid+'" patternUnits="userSpaceOnUse" width="150" height="150"><image href="'+B.esc(uri)+'" x="0" y="0" width="150" height="150" preserveAspectRatio="none"/></pattern>';
      }
    }
    s+='</defs>';
    // 背面整张水平翻转，和 preview.js 一致
    s+='<g'+(back?' transform="translate('+f(sx)+' 0) scale(-1 1)"':'')+'>';
    for(const key of Object.keys(faces)){
      const pkey=B.parseFaceKey(key), fc=faces[key];
      if(pkey.side!==side) continue;
      const p=byId[pkey.panelId]; if(!p) continue;
      const pts=p.pts.map(q=>q[0].toFixed(2)+','+q[1].toFixed(2)).join(' ');
      // 面板底色
      if(fc.color){
        s+='<polygon points="'+pts+'" fill="'+B.esc(fc.color)+'" stroke="none"/>';
      }
      // 单面纹理（叠在面板底色之上）
      if(fc.surface && window.BoxSurfaces){
        const fs=window.BoxSurfaces.faceSurface(fc.surface);
        if(fs.mode==='texture' || fs.mode==='image'){
          const cid=String(pkey.panelId).replace(/[^a-zA-Z0-9_-]/g,'_');
          s+='<polygon points="'+pts+'" fill="url(#bxh-face-pat-'+cid+')" stroke="none"/>';
        }
      }
      // 文案
      if(fc.text&&fc.text.length){
        for(const t of fc.text){
          const txt=copy[t.key]; if(txt==null||txt==='') continue;
          const xy=B.textXY(p.pts,t);
          s+='<text x="'+f(xy.x)+'" y="'+f(xy.y)+'" font-family="'+font+'" font-size="'+f(t.size||12)+'" font-weight="600" fill="'+B.esc(t.color||'#3E2723')+'" text-anchor="'+(t.anchor||'middle')+'" dominant-baseline="central" paint-order="stroke" stroke="'+B.esc(fc.color||'#ffffff')+'" stroke-width="'+f((t.size||12)*0.16)+'" stroke-linejoin="round"'+(t.rot?' transform="rotate('+t.rot+' '+f(xy.x)+' '+f(xy.y)+')"':'')+'>'+B.esc(txt)+'</text>';
        }
      }
    }
    s+='</g>';
    // 图片素材浮于所有面之上，以展开图全局坐标绘制（与工作台 2D 一致），不套单面 clip
    s+='<g data-bxh-floats="1">';
    const drawn=Object.create(null), floats=[];
    const bySide=B.designFacesBySide?B.designFacesBySide():null;
    const fl=bySide&&bySide.floats&&bySide.floats[side];
    if(Array.isArray(fl)&&fl.length){
      for(const f of fl){
        if(!f||!f.src) continue;
        const p=byId[f.basePid]||m.panels[0]; if(!p) continue;
        const fid=f.floatId||('p:'+p.id);
        if(drawn[fid]) continue;
        drawn[fid]=true;
        floats.push({p,d:Object.assign({},f,{src:f.src||f.dataSrc}),z:f.z||0});
      }
    } else {
      for(const key of Object.keys(faces)){
        const pkey=B.parseFaceKey(key), fc=faces[key];
        if(pkey.side!==side) continue;
        const p=byId[pkey.panelId]; if(!p) continue;
        const art=fc.art||{};
        const src=art.src||art.dataSrc||fc.src||fc.dataSrc;
        if(!src) continue;
        const fid=art.floatId||fc.floatId||('p:'+p.id);
        if(drawn[fid]) continue;
        drawn[fid]=true;
        floats.push({p,d:Object.assign({},fc,art,{src}),z:art.z||fc.z||0});
      }
    }
    floats.sort((a,b)=>a.z-b.z);
    for(const it of floats){
      const g=decoGeom(it.p,it.d), d=it.d;
      const icx=back?(sx-g.cx):g.cx, irot=back?-(d.rot||0):(d.rot||0);
      const fx=(d.flipH?-1:1), fy=d.flipV?-1:1;
      const op=d.opacity!=null?d.opacity:1;
      s+='<image href="'+B.esc(d.src)+'" opacity="'+f(op)+'" x="'+f(-g.dw/2)+'" y="'+f(-g.dh/2)+'" width="'+f(g.dw)+'" height="'+f(g.dh)+'" preserveAspectRatio="none" transform="translate('+f(icx)+' '+f(g.cy)+') rotate('+f(irot)+') scale('+fx+' '+fy+')"/>';
    }
    s+='</g>';
    return s;
  }
  function decoGeom(p,d){
    const bb=B.panelBBox(p.pts);
    const cx=bb.x0+(d.cx!=null?d.cx:0.5)*bb.w;
    const cy=bb.y0+(d.cy!=null?d.cy:0.5)*bb.h;
    const dw=Math.max(2,(d.wFrac!=null?d.wFrac:0.8)*bb.w);
    const dh=dw/Math.max(0.001,d.aspect||1);
    return {cx,cy,dw,dh};
  }

  function decorate(){
    const pv=PV(); if(!pv||!pv.model) return;
    const m=pv.model;
    const side=(window.__BXH_SIDE__||'front');
    const af=activeFaces(), js=JSON.stringify(af); let h=0;
    for(let i=0;i<js.length;i++) h=((h*31+js.charCodeAt(i))|0);
    const sig=[m.panels.length,side,m.bbox.w|0,B.hasExternalArt&&B.hasExternalArt()?'ext':'stat',h].join('|');
    let layer=stage.querySelector('g[data-bxh-design]');
    if(sig===lastSig&&layer) return;
    lastSig=sig;
    if(!layer){
      layer=document.createElementNS('http://www.w3.org/2000/svg','g');
      layer.setAttribute('data-bxh-design','1');
      layer.setAttribute('pointer-events','none');
    }
    layer.innerHTML=buildDesignLayer(m,side);
    if(!layer.parentNode) stage.appendChild(layer);
  }
  const obs=new MutationObserver(()=>setTimeout(decorate,0));
  obs.observe(stage,{childList:true});

  // preview.js 加载完 dispatch pv:model；此时它已覆盖标题，我们在其后统一成盒型名
  window.addEventListener('pv:model', () => { decorate(); retitle(); });
  // 工作台预览弹窗实时同步草稿元素后强制重绘 2D 设计层
  window.addEventListener('pv:art', () => { lastSig=''; decorate(); });

  // 正反面按钮：preview.js 切 side 会重渲染，这里同步标记
  const bf=document.getElementById('btnPvSideFront'), bb=document.getElementById('btnPvSideBack');
  if(bf)bf.addEventListener('click',()=>{window.__BXH_SIDE__='front';setTimeout(decorate,0);});
  if(bb)bb.addEventListener('click',()=>{window.__BXH_SIDE__='back';setTimeout(decorate,0);});

  window.__BXH_PREVIEW__={decorate};
})();

/* =====================================================================
 *  盒型预览 · 3D 折叠模块（普通脚本，内部用动态 import 加载 Three.js + OrbitControls）
 *  用普通脚本而不是 ES module，是为了让页面直接双击打开（file://）时也能运行
 *  依赖 window.__BOX_PREVIEW__（src/preview.js 提供）：
 *    model / paper / foldProgress / computeMatrices / foldProgressFor
 *  事件：pv:model（新刀版数据） / pv:folding（折叠进度变化） / pv:view（切换 2D/3D）
 * ===================================================================== */
(async function(){
let THREE = null, OrbitControls = null;
try { THREE = await import('three'); } catch (e) {}
if (!THREE) {
  try { THREE = await import('https://cdnjs.cloudflare.com/ajax/libs/three.js/0.160.0/three.module.min.js'); } catch (e) {}
}
if (THREE) {
  for (const u of ['three/addons/controls/OrbitControls.js', 'https://unpkg.com/three@0.160.0/examples/jsm/controls/OrbitControls.js']) {
    try { const mod = await import(u); if (mod && mod.OrbitControls) { OrbitControls = mod.OrbitControls; break; } } catch (e) {}
  }
}

const fb = document.getElementById('c3dFallback');
if (!THREE || !OrbitControls) {
  fb.classList.add('show');
  fb.textContent = THREE
    ? '3D 轨道控制器加载失败：请联网后刷新页面（2D 刀版与导出不受影响）。'
    : '3D 引擎加载失败：请联网后刷新页面（需要访问 jsDelivr 或 cdnjs）。';
} else {
  boot3D(THREE, OrbitControls);
}

function boot3D(THREE, OrbitControls){
  const B = window.__BOX_PREVIEW__;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  // iOS WebKit 对 SVG->canvas->WebGL、NPOT sRGB mipmap 与 half-float PMREM 均有黑材质案例，
  // 统一在 iOS 上走位图光栅化 + POT 无 mipmap + 关闭程序化环境贴图的稳妥路径
  const IS_IOS = /iPad|iPhone|iPod/i.test(navigator.userAgent || '')
    || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
  const canvas = document.getElementById('cv3d');
  const viewEl = document.getElementById('view3d');
  fb.classList.remove('show');
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch (e) {
    fb.classList.add('show'); fb.textContent = '当前环境不支持 WebGL，无法显示 3D 预览（2D 刀版与导出不受影响）。';
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0xbababa, 1);
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    fb.classList.add('show');
    fb.textContent = '3D 渲染上下文已丢失（多见于移动设备内存紧张），请刷新页面重试（2D 刀版不受影响）。';
  }, false);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.5, 50000);
  camera.up.set(0, 0, 1);

  // 轨道控制器：拖动旋转、双指/滚轮缩放、右键平移；触屏支持单指旋转、双指缩放平移
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.rotateSpeed = 0.85;
  controls.zoomSpeed = 0.9;
  controls.panSpeed = 0.85;
  controls.screenSpacePanning = true;
  controls.zoomToCursor = true;
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

  // 按需渲染：只在相机、折叠、材质或视图切换时绘制，避免预览弹窗常驻占用 GPU
  let canvasVisible = viewEl.classList.contains('active');
  let renderRaf = 0;
  function requestRender(){
    if(!canvasVisible || !model || renderRaf) return;
    renderRaf = requestAnimationFrame(() => {
      renderRaf = 0;
      if(canvasVisible && model){
        controls.update();
        renderer.render(scene, camera);
      }
    });
  }
  controls.addEventListener('change', requestRender);

  // 参考产品图布光：中性灰背景 + 明确定向主光 + 弱补光，白卡纸各面明暗分明
  scene.add(new THREE.HemisphereLight(0xffffff, 0x707070, 0.9));
  const sun = new THREE.DirectionalLight(0xffffff, 3.4); sun.position.set(1000, -200, 750); scene.add(sun);
  const fill = new THREE.DirectionalLight(0xffffff, 0.22); fill.position.set(-620, 380, 260); scene.add(fill);

  // 表面处理：点光源模拟柔光高光，随「光膜 / 哑膜 / 光油」调节强度
  const accentLight = new THREE.PointLight(0xffffff, 0, 0, 0); scene.add(accentLight);
  const FINISH = {
    none:    { metalness: 0,    roughness: null, envIntensity: 0,    point: 0 },
    gloss:   { metalness: 0.18, roughness: 0.26, envIntensity: 0.8,  point: 0.8 },
    matte:   { metalness: 0.02, roughness: 0.95, envIntensity: 0.15, point: 0.15 },
    varnish: { metalness: 0.06, roughness: 0.14, envIntensity: 1.15, point: 1.25 }
  };
  let finish = ['none', 'gloss', 'matte', 'varnish'].indexOf(window.__BXH_FINISH__) >= 0 ? window.__BXH_FINISH__ : 'none';
  const curFinish = () => FINISH[finish] || FINISH.none;
  // 程序化摄影棚环境贴图（渐变 + 柔光箱亮带，PMREM 预滤波，离线可用）
  // iOS Safari 的 half-float PMREM FBO 兼容性不稳，关闭 envMap，用定向光/半球光保证材质不黑
  let envMap = null;
  try { if (IS_IOS) throw new Error('skip PMREM on iOS');
    const ec = document.createElement('canvas'); ec.width = 512; ec.height = 256;
    const eg = ec.getContext('2d');
    const sky = eg.createLinearGradient(0, 0, 0, 256);
    sky.addColorStop(0, '#ffffff'); sky.addColorStop(0.42, '#e6e6e6');
    sky.addColorStop(0.54, '#b8b8b8'); sky.addColorStop(1, '#8a8a8a');
    eg.fillStyle = sky; eg.fillRect(0, 0, 512, 256);
    const softbox = (x, y, w, h, alpha) => {
      const rg = eg.createRadialGradient(x, y, 2, x, y, Math.max(w, h));
      rg.addColorStop(0, 'rgba(255,255,255,' + alpha + ')');
      rg.addColorStop(0.45, 'rgba(255,255,255,' + (alpha * 0.6) + ')');
      rg.addColorStop(1, 'rgba(255,255,255,0)');
      eg.fillStyle = rg; eg.fillRect(x - w, y - h, w * 2, h * 2);
    };
    softbox(130, 58, 105, 68, 1);
    softbox(370, 72, 82, 56, 0.85);
    softbox(255, 28, 60, 30, 0.7);
    const eqTex = new THREE.CanvasTexture(ec);
    eqTex.mapping = THREE.EquirectangularReflectionMapping;
    eqTex.colorSpace = THREE.SRGBColorSpace;
    const pmrem = new THREE.PMREMGenerator(renderer);
    envMap = pmrem.fromEquirectangular(eqTex).texture;
    eqTex.dispose(); pmrem.dispose();
  } catch(e) { envMap = null; }
  function applyFinishToMat(mat){
    if(!mat || mat._procOverlay) return;
    const f = curFinish();
    const baseR = mat._paperRoughness != null ? mat._paperRoughness : 0.9;
    mat.roughness = f.roughness != null ? f.roughness : baseR;
    mat.metalness = f.metalness;
    mat.envMap = f.envIntensity > 0 ? envMap : null;
    mat.envMapIntensity = f.envIntensity;
    mat.needsUpdate = true;
  }
  function applyFinish(){
    const f = curFinish();
    applyFinishToMat(faceMat);
    for(const m of extraMats) applyFinishToMat(m);
    for(const m of jointArtMats.values()) applyFinishToMat(m);
    accentLight.intensity = f.point;
  }
  function placeAccentLight(){
    const r = Math.max(80, frame.foldR || 300);
    accentLight.position.set(r * 1.1, -r * 1.3, r * 1.2);
  }

  // 纸面贴图（textures.js 内嵌的 data URL，file:// 下也能用）
  // 注意：__TEXDATA 会被运行时注册（工作台预览弹窗传来的上传图片纹理），
  // 必须每次动态读取 window.__TEXDATA，不能在模块加载时快照引用，否则新纹理拿不到。
  const texData = () => window.__TEXDATA || {};
  const texLoader = new THREE.TextureLoader();
  const texCache = {};
  const TILE_MM = 150;
  let faceMat = null, edgeMat = null, curLayerT = 2;

  function getTex(key, rx, ry){
    const src = key ? texData()[key] : null;
    if (!key || !src) return null;
    // 缓存键带上贴图内容指纹：换一张上传图片时 key 仍是 surface_custom，
    // 但内容变了必须重新生成纹理，否则 3D 一直显示上一次的图。
    const id = key + '|' + rx.toFixed(4) + '|' + ry.toFixed(4) + '|' + src.length + '|' + src.slice(0, 48) + '|' + src.slice(-48);
    if (texCache[id]) return texCache[id];
    const t = texLoader.load(src, () => { requestRender(); });
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = IS_IOS ? 1 : Math.min(8, renderer.capabilities.getMaxAnisotropy());
    if (IS_IOS){ t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; }
    t.repeat.set(rx, ry);
    t.needsUpdate = true;
    texCache[id] = t;
    return t;
  }
  function applyPaperToMat(mat, paper, isEdge, thick, rows){
    mat._paperRoughness = (paper.roughness != null) ? paper.roughness : 0.9;
    mat.roughness = mat._paperRoughness;
    mat.metalness = 0;
    mat.envMap = null;
    mat.envMapIntensity = 0;
    if (!paper.texKey) {
      mat.map = null;
      mat.color.set(paper.fill || '#ffffff');
    } else {
      mat.color.set('#ffffff');
      if (isEdge && paper.edgeKey) {
        const n = Math.max(1, Math.round(rows || 1));
        const per = Math.max(0.5, thick / n);
        mat.map = getTex(paper.edgeKey, 1 / Math.max(2.4, per * 1.75), n / Math.max(0.5, thick));
      } else {
        mat.map = getTex(paper.texKey, 1 / TILE_MM, 1 / TILE_MM);
      }
    }
    // 切口侧边不覆膜，仅内外表面应用表面处理
    if (!isEdge) applyFinishToMat(mat);
    mat.needsUpdate = true;
  }
  function fluteRowsOf(t){ return t >= 8 ? 3 : t >= 4.5 ? 2 : 1; }

  // ---- 设计稿贴图：按面板生成独立材质（与工作台 makeArtMaterial 同款逻辑） ----
  // 数据源：注入垫片 window.__BXH__.designFacesBySide() 还原的 {front,back}[panelId] = deco
  const BXH = window.__BXH__ || {};
  let facesBySide = (BXH.designFacesBySide ? BXH.designFacesBySide() : null) || { front: {}, back: {} };
  function getDeco(panelId, side){
    const s = facesBySide[side || 'front'] || {};
    return s[panelId] || null;
  }
  function floatLayersOf(side){
    const s = side || 'front';
    const a = facesBySide[s] || {};
    const list = [], seen = Object.create(null);
    const panels = (model && model.panels) || [];
    const fl = facesBySide.floats && facesBySide.floats[s];
    if (Array.isArray(fl) && fl.length) {
      for (const f of fl) {
        if (!f || !f.src) continue;
        const bp = (model && model.byId && model.byId[f.basePid]) || panels.find(p => p.id === f.basePid) || panels[0];
        if (!bp) continue;
        const key = f.floatId || ('p:' + bp.id);
        if (seen[key]) continue;
        seen[key] = true;
        const bb = panelBBox(bp.pts);
        const cx = bb.x0 + (f.cx != null ? f.cx : 0.5) * bb.w;
        const cy = bb.y0 + (f.cy != null ? f.cy : 0.5) * bb.h;
        const dw = Math.max(2, (f.wFrac != null ? f.wFrac : 0.8) * bb.w);
        list.push({
          key, panelId: bp.id, src: f.src || f.dataSrc, baseSrc: f.dataSrc || f.src,
          processes: Array.isArray(f.processes) ? f.processes.map(p => ({ type: p.type, variant: p.variant })) : [],
          cx, cy, dw, dh: dw / Math.max(0.001, f.aspect || 1),
          isText: !!(f.text || f.isText),
          rot: f.rot || 0, flipH: !!f.flipH, flipV: !!f.flipV,
          opacity: f.opacity != null ? f.opacity : 1, z: f.z || 0
        });
      }
    } else {
      for (const p of panels){
        const d = a[p.id];
        if (!d || !d.src) continue;
        const key = d.floatId || ('p:' + p.id);
        if (seen[key]) continue;
        seen[key] = true;
        const bb = panelBBox(p.pts);
        const cx = bb.x0 + (d.cx != null ? d.cx : 0.5) * bb.w;
        const cy = bb.y0 + (d.cy != null ? d.cy : 0.5) * bb.h;
        const dw = Math.max(2, (d.wFrac != null ? d.wFrac : 0.8) * bb.w);
        list.push({
          key, panelId: p.id, src: d.src || d.dataSrc, baseSrc: d.dataSrc || d.src,
          processes: Array.isArray(d.processes) ? d.processes.map(p => ({ type: p.type, variant: p.variant })) : [],
          cx, cy, dw, dh: dw / Math.max(0.001, d.aspect || 1),
          isText: !!(d.text || d.isText),
          rot: d.rot || 0, flipH: !!d.flipH, flipV: !!d.flipV,
          opacity: d.opacity != null ? d.opacity : 1, z: d.z || 0
        });
      }
    }
    list.sort((x, y) => x.z - y.z);
    return list;
  }
  function basePaper(){ return B.paperBase ? B.paperBase() : (B.paper || (B.PAPERS && B.PAPERS[0]) || { fill: '#ffffff', roughness: 0.9 }); }
  function curPaper(side){
    const base = basePaper();
    if (window.BoxSurfaces && window.BoxSurfaces.surfaceOf){
      return window.BoxSurfaces.patchPaper(base, window.BoxSurfaces.surfaceOf(window.__BXH_SURFACES__ || window.__BXH_SURFACE__, side || (B.side || 'front')));
    }
    return base;
  }
  const panelBBox = BXH.panelBBox || function(pts){
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const q of pts){ if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
    return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
  };
  const artImgs = {};
  function getArtImage(src){
    if (!src) return null;
    let im = artImgs[src];
    if (!im){ im = new Image(); im.src = src; artImgs[src] = im; }
    return im;
  }
  function safeCanvasTex(cv, srgb){
    const t = new THREE.CanvasTexture(cv);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = IS_IOS ? 1 : Math.min(8, renderer.capabilities.getMaxAnisotropy());
    if (IS_IOS){ t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter; }
    return t;
  }
  // iOS Safari 直接把 SVG data URL 的 <img> 画进 WebGL 纹理 canvas 时，
  // 可能出现只绘出局部路径或污染 canvas 导致整张贴图变黑。
  // 先在独立小 canvas 上光栅化为 PNG 位图，成功后再交给主贴图 canvas；失败则跳过该元素，保住纸底不黑。
  const svgPngCache = Object.create(null);
  function safeImg(src){
    const im = getArtImage(src);
    if (!IS_IOS || !im || !/^data:image\/svg\+xml/i.test(String(src || ''))) return im;
    if (svgPngCache[src]){
      const cached = svgPngCache[src];
      return cached === 'FAIL' ? null : (cached.complete && cached.naturalWidth ? cached : null);
    }
    if (!im.complete || !im.naturalWidth){
      if (!im.__artPending){
        im.__artPending = true;
        im.addEventListener('load', () => { im.__artPending = false; applyArt(); }, { once: true });
      }
      return null;
    }
    try {
      const w = Math.min(1024, Math.max(16, im.naturalWidth || 240));
      const h = Math.min(1024, Math.max(16, im.naturalHeight || 240));
      const tc = document.createElement('canvas'); tc.width = w; tc.height = h;
      const tg = tc.getContext('2d');
      tg.drawImage(im, 0, 0, w, h);
      const png = tc.toDataURL('image/png');
      const out = new Image();
      svgPngCache[src] = out;
      out.onload = () => applyArt();
      out.onerror = () => { svgPngCache[src] = 'FAIL'; };
      out.src = png;
    } catch (e) { svgPngCache[src] = 'FAIL'; }
    return null;
  }
  const FOIL3D = {
    gold: { color: '#f1c453' },
    silver: { color: '#d9dfe5' },
    rose: { color: '#e5a8a1' },
    bronze: { color: '#8c6a46' }
  };
  const extraMats = [];
  const jointArtMats = new Map();
  let procOverlays = [];
  function clearArtMats(){
    for (const m of extraMats){
      for (const k of ['map', 'bumpMap', 'metalnessMap', 'roughnessMap', 'clearcoatMap']){
        if (m[k]) m[k].dispose();
      }
      m.dispose();
    }
    extraMats.length = 0;
    for (const m of jointArtMats.values()) m.dispose();
    jointArtMats.clear();
    clearProcOverlays();
  }
  function clearProcOverlays(){
    for (const ov of procOverlays){
      group.remove(ov.mesh);
      ov.mesh.geometry.dispose();
    }
    procOverlays = [];
  }
  function avgArtColor(src){
    if (!src) return '';
    const im = safeImg(src);
    if (!im || !im.complete || !im.naturalWidth) return '';
    try {
      const c = document.createElement('canvas'); c.width = c.height = 1;
      const g = c.getContext('2d'); g.drawImage(im, 0, 0, 1, 1);
      const d = g.getImageData(0, 0, 1, 1).data;
      return '#' + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join('');
    } catch (e) { return ''; }
  }
  function frontArtColor(panelId){
    if (!panelId) return '';
    const d = getDeco(panelId, 'front');
    if (!d) return '';
    if (d.color) return d.color;
    if (d.src) return avgArtColor(d.src);
    return '';
  }
  function jointColorMat(hex){
    const paper = curPaper();
    const rough = paper.roughness != null ? paper.roughness : 0.9;
    const key = hex + '|' + rough;
    let m = jointArtMats.get(key);
    if (!m){
      m = new THREE.MeshStandardMaterial({ color: new THREE.Color(hex), roughness: rough, metalness: 0, side: THREE.DoubleSide });
      m._paperRoughness = rough;
      applyFinishToMat(m);
      jointArtMats.set(key, m);
    }
    return m;
  }
  // 整张展开图共用一张全局材质：纸底 + 纸纹 + 底色 + 浮层元素。
  // 所有面板与折痕圆角共用同一张贴图，UV 按毫米坐标采样，角部裁剪与 2D 严格一致。
  function makeGlobalArtMaterial(side){
    if (!model || !model.bbox) return null;
    const layers = floatLayersOf(side);
    const faceMap = facesBySide[side] || {};
    let hasColor = false;
    for (const pid in faceMap){
      const d = faceMap[pid];
      if (d && (d.color || (d.surface && d.surface.mode && d.surface.mode !== 'none'))){ hasColor = true; break; }
    }
    const sf = (B.surfaceOfSide ? B.surfaceOfSide(side) : { mode: 'none' });
    const hasSurface = !!(sf && sf.mode && sf.mode !== 'none');
    if (!layers.length && !hasColor && !hasSurface) return null;
    const paper = curPaper(side);
    const bb = model.bbox;
    const ppm = clamp(2400 / Math.max(bb.w, bb.h), 2, 5);
    const cw = Math.max(16, Math.round(bb.w * ppm)), ch = Math.max(16, Math.round(bb.h * ppm));
    const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
    const g = cv.getContext('2d');
    g.fillStyle = paper.fill || '#ffffff'; g.fillRect(0, 0, cw, ch);
    const texSrc = paper.texKey ? (window.__TEXDATA || {})[paper.texKey] : null;
    if (texSrc){
      const tim = safeImg(texSrc);
      if (tim && tim.complete && tim.naturalWidth){
        const tile = 150 * ppm;
        const pat = g.createPattern(tim, 'repeat');
        if (pat){
          const sx = tile / tim.naturalWidth, sy = tile / tim.naturalHeight;
          g.save(); g.scale(sx, sy); g.fillStyle = pat;
          g.fillRect(0, 0, cw / sx, ch / sy);
          g.restore();
        }
      } else if (tim && !tim.__artPending){
        tim.__artPending = true;
        tim.addEventListener('load', () => { tim.__artPending = false; applyArt(); }, { once: true });
      }
    }
    // 全局贴图直接按展开图毫米坐标绘制，元素与面板共用同一套坐标，
    // 从任意角度观看 3D 时素材都固定在所贴的面板上，不会相对面板镜像错位
    const X = x => (x - bb.x0) * ppm;
    const Y = y => (y - bb.y0) * ppm;
    for (const p of model.panels){
      const d = faceMap[p.id];
      if (!d || (!d.color && !(d.surface && d.surface.mode && d.surface.mode !== 'none'))) continue;
      g.save();
      g.beginPath();
      p.pts.forEach((q, i) => { const x = X(q[0]), y = Y(q[1]); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.closePath();
      if (d.color){ g.fillStyle = d.color; g.fill(); }
      const fs = d.surface;
      if (fs && (fs.mode === 'texture' || fs.mode === 'image')){
        g.clip();
        const tsrc = (BXH.surfaceTileSrc ? BXH.surfaceTileSrc(fs) : (fs.dataSrc || (window.__TEXDATA || {})['surface_' + fs.texture]));
        const tim = tsrc ? safeImg(tsrc) : null;
        if (tim && tim.complete && tim.naturalWidth){
          const tile = 150 * ppm;
          const pat = g.createPattern(tim, 'repeat');
          if (pat){
            g.save(); g.scale(tile / tim.naturalWidth, tile / tim.naturalHeight);
            g.fillStyle = pat;
            g.fillRect(0, 0, cw * tim.naturalWidth / tile + tile, ch * tim.naturalHeight / tile + tile);
            g.restore();
          }
        } else if (tim && !tim.__artPending){
          tim.__artPending = true;
          tim.addEventListener('load', () => { tim.__artPending = false; applyArt(); }, { once: true });
        }
      }
      g.restore();
    }
    for (const L of layers){
      if (!L.src) continue;
      const im = safeImg(L.src);
      if (im && im.complete && im.naturalWidth){
        g.save();
        g.globalAlpha = L.opacity != null ? L.opacity : 1;
        g.translate(X(L.cx), Y(L.cy));
        // 与工作台 3D 一致：内表面贴图从背面观察会左右镜像一次，文字预翻转抵消
        const textComp = side === 'back' && L.isText;
        g.rotate(((textComp ? -(L.rot || 0) : (L.rot || 0)) * Math.PI) / 180);
        const fx = (L.flipH ? -1 : 1) * (textComp ? -1 : 1);
        g.scale(fx, L.flipV ? -1 : 1);
        g.drawImage(im, -L.dw * ppm / 2, -L.dh * ppm / 2, L.dw * ppm, L.dh * ppm);
        g.restore();
      } else if (im && !im.__artPending){
        im.__artPending = true;
        im.addEventListener('load', () => { im.__artPending = false; applyArt(); }, { once: true });
      }
    }
    const tex = safeCanvasTex(cv, true);
    tex.anisotropy = IS_IOS ? 1 : Math.min(8, renderer.capabilities.getMaxAnisotropy());
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    // 内外表面 UV 均按展开图全局毫米坐标直接采样，贴图与 2D 刀版坐标一致
    tex.repeat.set(1 / bb.w, 1 / bb.h);
    tex.offset.set(-bb.x0 / bb.w, bb.y1 / bb.h);
    tex.needsUpdate = true;
    const mat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, map: tex, roughness: paper.roughness != null ? paper.roughness : 0.9, metalness: 0 });
    mat._paperRoughness = paper.roughness != null ? paper.roughness : 0.9;
    applyFinishToMat(mat);
    extraMats.push(mat);
    return mat;
  }
  // 工艺覆盖层：与底层纸面贴图共用全局展开图坐标与 UV 变换，逐面板裁剪后叠加真实 PBR 材质
  function drawArtFloat3d(g, L, im, ppm, bb, side){
    const X = x => (x - bb.x0) * ppm, Y = y => (y - bb.y0) * ppm;
    const textComp = side === 'back' && L.isText;
    g.save();
    g.globalAlpha = L.opacity != null ? L.opacity : 1;
    g.translate(X(L.cx), Y(L.cy));
    g.rotate(((textComp ? -(L.rot || 0) : (L.rot || 0)) * Math.PI) / 180);
    const fx = (L.flipH ? -1 : 1) * (textComp ? -1 : 1);
    g.scale(fx, L.flipV ? -1 : 1);
    g.drawImage(im, -L.dw * ppm / 2, -L.dh * ppm / 2, L.dw * ppm, L.dh * ppm);
    g.restore();
  }
  function procSilhouette(im, w, h, fill){
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d');
    x.drawImage(im, 0, 0, w, h);
    x.globalCompositeOperation = 'source-in';
    x.fillStyle = fill; x.fillRect(0, 0, w, h);
    return c;
  }
  function procClipPanel(g, p, holes, ppm, bb){
    const X = x => (x - bb.x0) * ppm, Y = y => (y - bb.y0) * ppm;
    g.save();
    g.globalCompositeOperation = 'destination-in';
    g.beginPath();
    p.pts.forEach((q, i) => { const x = X(q[0]), y = Y(q[1]); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.closePath();
    for (const h of (holes || [])){
      h.pts.forEach((q, i) => { const x = X(q[0]), y = Y(q[1]); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.closePath();
    }
    g.fillStyle = '#ffffff';
    g.fill('evenodd');
    g.restore();
  }
  function procPanelFaceGeo(p, holes, z){
    const cArr = p.pts3.map(q => new THREE.Vector2(q[0], q[1]));
    if (THREE.ShapeUtils.isClockWise(cArr)) cArr.reverse();
    const hArr = (holes || []).map(hv => {
      const a = hv.pts.map(q => new THREE.Vector2(q[0], -q[1]));
      if (!THREE.ShapeUtils.isClockWise(a)) a.reverse();
      return a;
    });
    const tris = THREE.ShapeUtils.triangulateShape(cArr, hArr);
    const allV = cArr.slice(); hArr.forEach(h => h.forEach(v => allV.push(v)));
    let sgn = 0;
    for (const t of tris){ const A = allV[t[0]], Bq = allV[t[1]], Cc = allV[t[2]]; sgn += (Bq.x - A.x) * (Cc.y - A.y) - (Cc.x - A.x) * (Bq.y - A.y); }
    const pos = [], uvs = [];
    const put = (A, Bq, Cc) => {
      pos.push(A.x, A.y, z, Bq.x, Bq.y, z, Cc.x, Cc.y, z);
      uvs.push(A.x, A.y, Bq.x, Bq.y, Cc.x, Cc.y);
    };
    for (const t of tris){
      if (sgn >= 0) put(allV[t[0]], allV[t[1]], allV[t[2]]);
      else put(allV[t[0]], allV[t[2]], allV[t[1]]);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.computeVertexNormals();
    return geo;
  }
  function makeProcOverlays(){
    clearProcOverlays();
    if (!model || !model.bbox || !floatLayersOf) return;
    const bb = model.bbox;
    const basePpm = clamp(2400 / Math.max(bb.w, bb.h), 2, 5);
    const ppm = Math.min(basePpm, 1600 / Math.max(bb.w, bb.h));
    const cw = Math.max(16, Math.round(bb.w * ppm)), ch = Math.max(16, Math.round(bb.h * ppm));
    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const holeOf = (p) => (model.holes || []).filter(h => {
      for (const q of h.pts){ if (!pointInPoly(q[0], -q[1], p.pts3)) return false; }
      return true;
    });
    const mkCanvas = (bg) => {
      const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
      const g = cv.getContext('2d');
      if (bg){ g.fillStyle = bg; g.fillRect(0, 0, cw, ch); }
      return [cv, g];
    };
    const mkTex = (cv, srgb) => {
      const t = safeCanvasTex(cv, srgb);
      t.anisotropy = IS_IOS ? 1 : maxAniso;
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
      t.repeat.set(1 / bb.w, 1 / bb.h);
      t.offset.set(-bb.x0 / bb.w, bb.y1 / bb.h);
      return t;
    };
    for (const side of ['front', 'back']){
      const all = floatLayersOf(side) || [];
      const procLayers = [];
      for (const L of all){
        if (!L.processes || !L.processes.length || !L.src) continue;
        const im = safeImg(L.src);
        if (!im || !im.complete || !im.naturalWidth){
          if (im && !im.__artPending){
            im.__artPending = true;
            im.addEventListener('load', () => { im.__artPending = false; applyArt(); }, { once: true });
          }
          continue;
        }
        procLayers.push({ L, im });
      }
      if (!procLayers.length) continue;
      const paper = curPaper(side);
      const baseR = paper.roughness != null ? paper.roughness : 0.9;
      const rv = Math.max(0, Math.min(255, Math.round(baseR * 255)));
      for (let pIdx = 0; pIdx < model.panels.length; pIdx++){
        const p = model.panels[pIdx];
        const holes = holeOf(p);
        const [albedo, ag] = mkCanvas(null);
        const [metal, mg] = mkCanvas('#000000');
        const [rough, rg] = mkCanvas('rgb(' + rv + ',' + rv + ',' + rv + ')');
        const [bump, bg] = mkCanvas('#808080');
        const [coat, cg] = mkCanvas('#000000');
        let any = false;
        for (const { L, im } of procLayers){
          if (!pointInPoly(L.cx, -L.cy, p.pts3)) continue;
          any = true;
          drawArtFloat3d(ag, L, im, ppm, bb, side);
          for (const pr of L.processes){
            if (!pr) continue;
            if (pr.type === 'foil'){
              drawArtFloat3d(mg, L, procSilhouette(im, im.naturalWidth, im.naturalHeight, '#ffffff'), ppm, bb, side);
              drawArtFloat3d(rg, L, procSilhouette(im, im.naturalWidth, im.naturalHeight, '#262626'), ppm, bb, side);
              drawArtFloat3d(cg, L, procSilhouette(im, im.naturalWidth, im.naturalHeight, '#595959'), ppm, bb, side);
            } else if (pr.type === 'uv'){
              drawArtFloat3d(rg, L, procSilhouette(im, im.naturalWidth, im.naturalHeight, '#141414'), ppm, bb, side);
              drawArtFloat3d(cg, L, procSilhouette(im, im.naturalWidth, im.naturalHeight, '#ffffff'), ppm, bb, side);
            } else if (pr.type === 'emboss'){
              const convex = pr.variant !== 'concave';
              bg.save();
              bg.filter = 'blur(' + Math.max(1, Math.min(4, Math.round(Math.max(cw, ch) * 0.002))) + 'px)';
              drawArtFloat3d(bg, L, procSilhouette(im, im.naturalWidth, im.naturalHeight, convex ? '#ffffff' : '#000000'), ppm, bb, side);
              bg.restore();
            }
          }
        }
        if (!any) continue;
        for (const g of [ag, mg, rg, bg, cg]) procClipPanel(g, p, holes, ppm, bb, side);
        const mat = new THREE.MeshPhysicalMaterial({
          map: mkTex(albedo, true),
          metalnessMap: mkTex(metal, false), metalness: 0.86,
          roughnessMap: mkTex(rough, false), roughness: 1,
          bumpMap: mkTex(bump, false), bumpScale: 0.9,
          clearcoatMap: mkTex(coat, false), clearcoat: 1, clearcoatRoughness: 0.05,
          transparent: true, alphaTest: 0.02, depthWrite: false, side: THREE.DoubleSide,
          polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
        });
        mat.envMap = envMap;
        mat.envMapIntensity = 1.2;
        mat._procOverlay = true;
        extraMats.push(mat);
        const panelOffset = -(pIdx - (model.panels.length - 1) / 2) * 0.012;
        const lift = 0.04;
        const z = side === 'front' ? (-curLayerT + panelOffset - lift) : (panelOffset + lift);
        const mesh = new THREE.Mesh(procPanelFaceGeo(p, holes, z), mat);
        mesh.renderOrder = 3;
        mesh.matrixAutoUpdate = false; mesh.frustumCulled = false;
        group.add(mesh);
        procOverlays.push({ mesh, panelId: p.id });
      }
    }
    const mats = B.computeMatrices(model, B.foldProgress != null ? B.foldProgress : 1, THREE);
    for (const ov of procOverlays){
      const M = mats[ov.panelId];
      if (M){ ov.mesh.matrix.copy(M); ov.mesh.matrixWorldNeedsUpdate = true; }
    }
  }

  // 图片异步加载完成后重贴材质。
  // 每个面板的贴图材质缓存复用：折痕圆角两半直接用父/子面的 front 材质，
  // 圆角 UV 已设成折痕边缘的全局坐标，贴图自然包过折痕、左右各半。
  function applyArt(){
    if (!model) return;
    clearArtMats();
    const artMat = {
      back: makeGlobalArtMaterial('back'),
      front: makeGlobalArtMaterial('front')
    };
    const matsOf = () => artMat;
    for (const it of meshes){
      const v = matsOf(it.id);
      it.mesh.material = [v.back || faceMat, v.front || faceMat, edgeMat];
    }
    for (const jt of joints){
      const pa = matsOf(jt.parent), pb = jt.child ? matsOf(jt.child) : null;
      const ma = pa.front, mb = pb ? pb.front : null;
      if (ma && mb){
        jt.mesh.material = [ma, mb];
      } else if (ma || mb){
        const m = ma || mb;
        jt.mesh.material = [m, m];
      } else {
        // 无贴图：保留按面色的纯色回退（两侧不同色时分半）
        const ca = frontArtColor(jt.parent);
        const cb = jt.child ? frontArtColor(jt.child) : '';
        if (ca && cb && ca.toLowerCase() !== cb.toLowerCase()){
          jt.mesh.material = [jointColorMat(ca), jointColorMat(cb)];
        } else if (ca || cb){
          const m = jointColorMat(ca || cb);
          jt.mesh.material = [m, m];
        } else {
          jt.mesh.material = [faceMat, faceMat];
        }
      }
    }
    makeProcOverlays();
    requestRender();
  }

  const group = new THREE.Group(); scene.add(group);
  let meshes = [];
  let joints = [];
  let model = null;
  const centerOff = { x: 0, y: 0 };
  const frame = { r: 500, foldR: 500, flatR: 500, foldC: new THREE.Vector3(), flatC: new THREE.Vector3() };
  const HOME = { theta: -0.95, phi: 0.42 };
  let userZoom = false;
  const viewDir = new THREE.Vector3();
  const viewTarget = new THREE.Vector3();

  function pointInPoly(x, y, pts){
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  // 折痕外侧圆角扇面（90° 折弯时正好是四分之一圆柱，包住纸板厚度）。
  // UV 用父/子面板折痕边缘的全局展开坐标，让贴图自然包过圆角：
  //   group 0（i<=SEG/2，靠父面）采父面贴图，group 1（靠子面）采子面贴图；
  //   根部偏移 0（贴着折痕线），弧顶偏移 span（向各自面内延展一点，看到图案渐变）。
  const SEG = 16;
  function makeSectorGeo(len, R, A, Bq, dP, dC, span){
    const idx = [];
    for (let i = 0; i < SEG; i++) {
      const a = 2 * i, bq = 2 * i + 1, c2 = 2 * (i + 1), d2 = 2 * (i + 1) + 1;
      idx.push(a, bq, d2, a, d2, c2);
      idx.push(2 * SEG + 2, a, c2);
      idx.push(2 * SEG + 3, d2, bq);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array((2 * SEG + 4) * 3), 3));
    const uv = new Float32Array((2 * SEG + 4) * 2);
    const put = (k, base, dir, t) => {
      uv[k * 2] = base[0] + dir[0] * t;
      uv[k * 2 + 1] = base[1] + dir[1] * t;
    };
    const baseA = [A.x, A.y], baseB = [Bq.x, Bq.y];
    for (let i = 0; i <= SEG; i++) {
      const inParent = i <= SEG / 2;
      const dir = inParent ? dP : dC;
      const t = (inParent ? (i / (SEG / 2)) : ((SEG - i) / (SEG / 2))) * span;
      put(2 * i, baseA, dir, t);
      put(2 * i + 1, baseB, dir, t);
    }
    put(2 * SEG + 2, baseA, dP, 0);
    put(2 * SEG + 3, baseB, dP, 0);
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    const halfStart = (SEG / 2) * 12;
    g.addGroup(0, halfStart, 0);
    g.addGroup(halfStart, idx.length - halfStart, 1);
    return g;
  }
  function updateSector(jt, ang){
    const arr = jt.geo.attributes.position.array;
    const A = jt.A, Bq = jt.Bq, k = jt.axis, R = jt.R;
    const kxr = new THREE.Vector3().crossVectors(k, new THREE.Vector3(0, 0, -1));
    for (let i = 0; i <= SEG; i++) {
      const th = ang * i / SEG;
      const co = Math.cos(th), si = Math.sin(th);
      const rx = kxr.x * si * R;
      const ry = kxr.y * si * R;
      const rz = -co * R;
      const oa = i * 6, ob = oa + 3;
      arr[oa] = A.x + rx; arr[oa + 1] = A.y + ry; arr[oa + 2] = A.z + rz;
      arr[ob] = Bq.x + rx; arr[ob + 1] = Bq.y + ry; arr[ob + 2] = Bq.z + rz;
    }
    const oa = (2 * SEG + 2) * 3, ob = oa + 3;
    arr[oa] = A.x; arr[oa + 1] = A.y; arr[oa + 2] = A.z;
    arr[ob] = Bq.x; arr[ob + 1] = Bq.y; arr[ob + 2] = Bq.z;
    jt.geo.attributes.position.needsUpdate = true;
    jt.geo.computeVertexNormals();
  }

  function slabGeo(contour, holeLists, d){
    const cArr = contour.map(v => new THREE.Vector2(v.x, v.y));
    if (THREE.ShapeUtils.isClockWise(cArr)) cArr.reverse();
    const hArr = holeLists.map(hv => {
      const a = hv.map(v => new THREE.Vector2(v.x, v.y));
      if (!THREE.ShapeUtils.isClockWise(a)) a.reverse();
      return a;
    });
    const tris = THREE.ShapeUtils.triangulateShape(cArr, hArr);
    const allV = cArr.slice(); hArr.forEach(h => h.forEach(v => allV.push(v)));
    let sgn = 0;
    for (const t of tris) { const A = allV[t[0]], Bq = allV[t[1]], Cc = allV[t[2]]; sgn += (Bq.x - A.x) * (Cc.y - A.y) - (Cc.x - A.x) * (Bq.y - A.y); }
    const pos = [], uvs = [];
    const zT = 0, zB = -d;
    const put = (A, Bq, Cc, z) => {
      pos.push(A.x, A.y, z, Bq.x, Bq.y, z, Cc.x, Cc.y, z);
      uvs.push(A.x, A.y, Bq.x, Bq.y, Cc.x, Cc.y);
    };
    for (const t of tris) {
      if (sgn >= 0) put(allV[t[0]], allV[t[1]], allV[t[2]], zT);
      else put(allV[t[0]], allV[t[2]], allV[t[1]], zT);
    }
    const nTop = pos.length / 3;
    for (const t of tris) {
      if (sgn >= 0) put(allV[t[0]], allV[t[2]], allV[t[1]], zB);
      else put(allV[t[0]], allV[t[1]], allV[t[2]], zB);
    }
    const nBottom = pos.length / 3 - nTop;
    const addSide = arr => {
      let s = 0;
      for (let i = 0; i < arr.length; i++) {
        const a = arr[i], b = arr[(i + 1) % arr.length];
        const L = a.distanceTo(b);
        const va = 0, vb = d;
        pos.push(a.x, a.y, zT, a.x, a.y, zB, b.x, b.y, zB,  a.x, a.y, zT, b.x, b.y, zB, b.x, b.y, zT);
        uvs.push(s, va + d, s, va, s + L, va,  s, va + d, s + L, va, s + L, va + d);
        s += L;
      }
    };
    addSide(cArr); hArr.forEach(addSide);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.computeVertexNormals();
    const totalTris = pos.length / 3;
    g.addGroup(0, nTop, 0);
    g.addGroup(nTop, nBottom, 1);
    g.addGroup(nTop + nBottom, totalTris - nTop - nBottom, 2);
    return g;
  }

  function disposeMeshes(){
    clearArtMats();
    for (const it of meshes) { group.remove(it.mesh); it.mesh.geometry.dispose(); }
    for (const jt of joints) { group.remove(jt.mesh); jt.mesh.geometry.dispose(); }
    if (faceMat) faceMat.dispose();
    if (edgeMat) edgeMat.dispose();
    meshes = []; joints = []; faceMat = null; edgeMat = null;
  }

  function rebuild(m){
    model = m;
    disposeMeshes();
    const paper = basePaper();
    // 3D 盒体整体沿 X 镜像，使从外侧(-z)看展开图与 2D「外侧」同向、
    // 从内侧(+z)看与 2D「内侧」同向，素材始终贴在对应面板上
    centerOff.x = (m.bbox.x0 + m.bbox.x1) / 2;
    centerOff.y = (m.bbox.y0 + m.bbox.y1) / 2;
    group.position.set(centerOff.x, centerOff.y, 0);
    group.scale.set(-1, 1, 1);

    const layerT = Math.max(0.05, (m.vals && isFinite(m.vals.t)) ? (+m.vals.t) : 0.5);
    curLayerT = layerT;
    faceMat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
    edgeMat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
    const rows = Math.max(1, fluteRowsOf(+(m.params && m.params.t) || layerT));
    applyPaperToMat(faceMat, paper, false, layerT, rows);
    applyPaperToMat(edgeMat, paper, true, layerT, rows);

    m.panels.forEach((p, idx) => {
      const holeVs = [];
      if (m.holes && m.holes.length) {
        for (const h of m.holes) {
          let allIn = h.pts.length >= 3;
          for (const q of h.pts) { if (!pointInPoly(q[0], -q[1], p.pts3)) { allIn = false; break; } }
          if (!allIn) continue;
          holeVs.push(h.pts.map(q => new THREE.Vector2(q[0], -q[1])));
        }
      }
      const geo = slabGeo(p.pts3.map(q => new THREE.Vector2(q[0], q[1])), holeVs, layerT);
      geo.translate(0, 0, -(idx - (m.panels.length - 1) / 2) * 0.012);
      // 贴图材质统一由 applyArt 生成并缓存复用（折痕圆角也要用同一份）
      const mesh = new THREE.Mesh(geo, [faceMat, faceMat, edgeMat]);
      mesh.matrixAutoUpdate = false; mesh.frustumCulled = false;
      group.add(mesh);
      meshes.push({ id: p.id, mesh });
    });

    const jointR = Math.max(0.5, layerT + 0.1);
    for (const c of m.creases) {
      const ch = m.byId[c.b], h = ch && ch.hinge;
      if (!h) continue;
      const A = new THREE.Vector3(c.x1, -c.y1, 0);
      const Bq = new THREE.Vector3(c.x2, -c.y2, 0);
      const axis = Bq.clone().sub(A);
      const len = axis.length();
      if (len < 1e-3) continue;
      axis.normalize();
      // 折痕线中点（pts3 场景坐标）→ 父/子面中心的单位方向，作为圆角 UV 的采样延展方向
      const mid = { x: (A.x + Bq.x) / 2, y: (A.y + Bq.y) / 2 };
      const panelCenter = (id) => {
        const p = m.byId[id]; if (!p || !p.pts3 || !p.pts3.length) return mid;
        let x = 0, y = 0; for (const q of p.pts3) { x += q[0]; y += q[1]; }
        return { x: x / p.pts3.length, y: y / p.pts3.length };
      };
      const inward = (id) => {
        const ctr = panelCenter(id);
        let dx = ctr.x - mid.x, dy = ctr.y - mid.y;
        const L = Math.hypot(dx, dy) || 1;
        return [dx / L, dy / L];
      };
      const dP = inward(c.a), dC = inward(c.b);
      const span = Math.max(0.8, jointR * 0.5);
      const geo = makeSectorGeo(len, jointR, A, Bq, dP, dC, span);
      const mesh = new THREE.Mesh(geo, [faceMat, faceMat]);
      mesh.matrixAutoUpdate = false; mesh.frustumCulled = false; mesh.visible = false;
      group.add(mesh);
      joints.push({ parent: c.a, child: c.b, mesh, geo, A, Bq, axis, R: jointR, sign: h.sign, deg: h.deg });
    }

    // 合拢状态包围盒（取景用）
    const mats = B.computeMatrices(m, 1, THREE);
    const min = new THREE.Vector3(1e9, 1e9, 1e9), max = new THREE.Vector3(-1e9, -1e9, -1e9);
    const v = new THREE.Vector3();
    for (const p of m.panels) {
      const M = mats[p.id]; if (!M) continue;
      for (const q of p.pts3) { v.set(q[0], q[1], 0).applyMatrix4(M); min.min(v); max.max(v); }
    }
    const c = min.clone().add(max).multiplyScalar(0.5);
    const size = max.clone().sub(min);
    const diag = Math.max(60, Math.sqrt(size.x * size.x + size.y * size.y + size.z * size.z));
    frame.r = diag; frame.foldR = diag;
    const cx = centerOff.x - c.x, cy = c.y + centerOff.y;
    frame.foldC.set(cx, cy, c.z * 0.85);

    // 平铺状态包围盒（展开时自动拉远镜头）
    const mats0 = B.computeMatrices(m, 0, THREE);
    const min0 = new THREE.Vector3(1e9, 1e9, 1e9), max0 = new THREE.Vector3(-1e9, -1e9, -1e9);
    for (const p of m.panels) {
      const M = mats0[p.id]; if (!M) continue;
      for (const q of p.pts3) { v.set(q[0], q[1], 0).applyMatrix4(M); min0.min(v); max0.max(v); }
    }
    const c0 = min0.clone().add(max0).multiplyScalar(0.5);
    const s0 = max0.clone().sub(min0);
    frame.flatR = Math.max(60, Math.sqrt(s0.x * s0.x + s0.y * s0.y + s0.z * s0.z));
    frame.flatC.set(centerOff.x - c0.x, c0.y + centerOff.y, c0.z);
    placeAccentLight();
    applyFinish();

    userZoom = false;
    const p0 = (B.foldProgress != null) ? B.foldProgress : 1;
    applyView(p0, true);
    setFold(p0);
    applyArt();
    requestRender();
  }

  function fitDist(r){
    const fovV = camera.fov * Math.PI / 180;
    const fovH = 2 * Math.atan(Math.tan(fovV / 2) * Math.max(0.25, camera.aspect || 1));
    const half = Math.min(fovV, fovH) / 2;
    return (r * 0.5 / Math.sin(half)) * 1.06;
  }
  function moveCamera(target, dist, resetAngle){
    if (resetAngle) {
      const cp = Math.cos(HOME.phi), sp = Math.sin(HOME.phi);
      camera.position.set(
        target.x + dist * cp * Math.cos(HOME.theta),
        target.y + dist * cp * Math.sin(HOME.theta),
        target.z + dist * sp
      );
    } else {
      viewDir.copy(camera.position).sub(controls.target);
      const len = viewDir.length();
      if (len < 1e-4 || !isFinite(len)) {
        viewDir.set(Math.cos(HOME.phi) * Math.cos(HOME.theta), Math.cos(HOME.phi) * Math.sin(HOME.theta), Math.sin(HOME.phi));
      } else {
        viewDir.multiplyScalar(1 / len);
      }
      camera.position.copy(target).addScaledVector(viewDir, dist);
    }
    controls.target.copy(target);
    camera.lookAt(target);
    controls.update();
  }
  function applyView(p, resetAngle){
    const s = 1 - clamp(p, 0, 1);
    const e = s * s * (3 - 2 * s);
    const dist = fitDist(frame.foldR + (frame.flatR - frame.foldR) * e);
    viewTarget.lerpVectors(frame.foldC, frame.flatC, e);
    controls.minDistance = Math.max(25, frame.r * 0.55);
    controls.maxDistance = Math.max(900, frame.r * 9);
    moveCamera(viewTarget, dist, !!resetAngle);
  }

  function setFold(p){
    if (!model) return;
    const mats = B.computeMatrices(model, p, THREE);
    for (const it of meshes) {
      const M = mats[it.id]; if (!M) continue;
      it.mesh.matrix.copy(M); it.mesh.matrixWorldNeedsUpdate = true;
    }
    for (const jt of joints) {
      const PM = mats[jt.parent]; if (!PM) continue;
      const localP = B.foldProgressFor ? B.foldProgressFor(model, jt.parent, jt.child, p) : (p * p * (3 - 2 * p));
      const ang = jt.sign * jt.deg * Math.PI / 180 * localP;
      jt.mesh.visible = Math.abs(ang) > 0.008;
      if (jt.mesh.visible) updateSector(jt, ang);
      jt.mesh.matrix.copy(PM);
      jt.mesh.matrixWorldNeedsUpdate = true;
    }
    for (const ov of procOverlays) {
      const M = mats[ov.panelId]; if (!M) continue;
      ov.mesh.matrix.copy(M); ov.mesh.matrixWorldNeedsUpdate = true;
    }
    if (window.BoxContent3D && window.BoxContent3D.update) {
      window.BoxContent3D.update(THREE, group, model, B.computeMatrices, p, curLayerT);
    }
    if (!userZoom) applyView(p);
    requestRender();
  }

  function resize(){
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (w < 2 || h < 2) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (model && !userZoom) applyView(B.foldProgress != null ? B.foldProgress : 1);
    requestRender();
  }
  new ResizeObserver(resize).observe(canvas);
  resize();

  canvas.addEventListener('wheel', () => { userZoom = true; }, { passive: true });
  canvas.addEventListener('pointerdown', e => { if (e.button === 1 || e.button === 2) userZoom = true; });
  canvas.addEventListener('touchstart', e => { if (e.touches.length >= 2) userZoom = true; }, { passive: true });
  canvas.addEventListener('dblclick', () => {
    userZoom = false;
    applyView(B.foldProgress != null ? B.foldProgress : 1, true);
    requestRender();
  });

  window.addEventListener('pv:model', e => { if (e && e.detail && e.detail.model) rebuild(e.detail.model); });
  // 工作台预览弹窗同步草稿元素：重新读取设计面并重贴材质
  window.addEventListener('pv:art', () => {
    facesBySide = (BXH.designFacesBySide ? BXH.designFacesBySide() : null) || { front: {}, back: {} };
    applyArt();
    requestRender();
  });
  // 工作台预览弹窗同步颜色/纹理：用新 paper 重刷现有材质，不重建几何。
  window.addEventListener('pv:surface', e => {
    const det = (e && e.detail) || {};
    if (['none', 'gloss', 'matte', 'varnish'].indexOf(det.finish) >= 0) finish = det.finish;
    const paper = det.paper || basePaper();
    if (!faceMat || !edgeMat) { applyFinish(); return; }
    applyPaperToMat(faceMat, paper, false, curLayerT, Math.max(1, fluteRowsOf(+(model && model.params && model.params.t) || curLayerT)));
    applyPaperToMat(edgeMat, paper, true, curLayerT, Math.max(1, fluteRowsOf(+(model && model.params && model.params.t) || curLayerT)));
    applyFinish();
    applyArt();
    requestRender();
  });
  window.__bxhFinish3D = () => ({
    finish, hasEnv: !!envMap, point: accentLight.intensity,
    face: faceMat ? { r: faceMat.roughness, m: faceMat.metalness, ei: faceMat.envMapIntensity, env: !!faceMat.envMap } : null,
    art: extraMats.map(m => ({ r: m.roughness, m: m.metalness, ei: m.envMapIntensity, env: !!m.envMap }))
  });
  window.addEventListener('pv:folding', e => { if (e && e.detail) setFold(clamp(e.detail.p, 0, 1)); });
  window.addEventListener('pv:view', e => {
    if (!e || !e.detail) return;
    canvasVisible = e.detail.view === '3d';
    if (canvasVisible) {
      resize();
      if (model && !userZoom) applyView(B.foldProgress != null ? B.foldProgress : 1);
      requestRender();
    }
  });

  if (B && B.model) rebuild(B.model);
  requestRender();
}
})();
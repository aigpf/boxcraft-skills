/* =====================================================================
 * 盒型工坊 · 可选纸面颜色 / 纹理（纯前端，无第三方依赖）
 * 纹理用可平铺的 SVG data URI 生成：本地 file://、面板预览、WebGL 都能用。
 * 对外暴露 window.BoxSurfaces，工作台与成品台共用同一套定义。
 * ===================================================================== */
(function(){
  'use strict';

  const TILE_MM = 150;
  const COLORS = [
    { id: 'red',    name: '珊瑚红', value: '#e53935' },
    { id: 'blue',   name: '晴空蓝', value: '#42a5f5' },
    { id: 'green',  name: '嫩叶绿', value: '#9ccc65' },
    { id: 'orange', name: '活力橙', value: '#fb8c00' },
    { id: 'yellow', name: '奶油黄', value: '#fdd835' },
    { id: 'black',  name: '墨黑',   value: '#1c1c1c' },
    { id: 'teal',   name: '薄荷绿', value: '#26a69a' },
    { id: 'pink',   name: '樱花粉', value: '#ec407a' },
    { id: 'brown',  name: '摩卡棕', value: '#a1887f' },
    { id: 'slate',  name: '雾蓝灰', value: '#90a4ae' }
  ];

  function rnd(seed){
    let x = Math.sin(seed * 12.9898) * 43758.5453;
    return x - Math.floor(x);
  }
  function tile(bg, body, size){
    const s = size || 240;
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + s + '" height="' + s +
      '" viewBox="0 0 ' + s + ' ' + s + '"><rect width="' + s + '" height="' + s +
      '" fill="' + bg + '"/>' + body + '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  const BUILDERS = {
    botanical: function(){
      let b = '';
      for(let gy = -20; gy < 260; gy += 48){
        for(let gx = -20; gx < 260; gx += 48){
          const jx = (rnd(gx + gy) - 0.5) * 14, jy = (rnd(gx * 2 + gy) - 0.5) * 12;
          const x = gx + jx, y = gy + jy;
          b += '<path d="M' + x + ' ' + (y + 18) + ' Q' + (x + 8) + ' ' + (y + 5) + ' ' + (x + 18) + ' ' + y +
               '" fill="none" stroke="#a9c6b6" stroke-width="1.4"/>';
          b += '<ellipse cx="' + (x + 7) + '" cy="' + (y + 10) + '" rx="7" ry="3.2" transform="rotate(-42 ' + (x + 7) + ' ' + (y + 10) + ')" fill="#9dbfae" opacity="0.92"/>';
          b += '<ellipse cx="' + (x + 15) + '" cy="' + (y + 4) + '" rx="6" ry="2.8" transform="rotate(28 ' + (x + 15) + ' ' + (y + 4) + ')" fill="#b9d2bf" opacity="0.9"/>';
          b += '<circle cx="' + (x + 18) + '" cy="' + y + '" r="2.6" fill="#f0b49c"/>';
          b += '<circle cx="' + (x + 21) + '" cy="' + (y - 3) + '" r="1.8" fill="#f7c9b6"/>';
        }
      }
      return tile('#fbf6ec', b);
    },
    kraft: function(){
      let b = '';
      for(let i = 0; i < 180; i++){
        const x = rnd(i + 3) * 240, y = rnd(i + 91) * 240, a = rnd(i + 17) * 180;
        const len = 4 + rnd(i + 41) * 12;
        b += '<path d="M' + x.toFixed(1) + ' ' + y.toFixed(1) + ' l' +
             (Math.cos(a) * len).toFixed(1) + ' ' + (Math.sin(a) * len).toFixed(1) +
             '" stroke="#c9a66a" stroke-width="0.9" opacity="0.34"/>';
      }
      return tile('#f2dfb8', b);
    },
    meadow: function(){
      let b = '';
      for(let i = 0; i < 140; i++){
        const x = rnd(i + 7) * 240, y = rnd(i + 33) * 240, len = 8 + rnd(i + 61) * 17;
        const col = i % 3 === 0 ? '#6f9b62' : (i % 3 === 1 ? '#92b87d' : '#b9cda2');
        b += '<path d="M' + x.toFixed(1) + ' ' + (y + len).toFixed(1) + ' Q' + (x + 3).toFixed(1) + ' ' + (y + 4).toFixed(1) + ' ' + x.toFixed(1) + ' ' + y.toFixed(1) +
             '" fill="none" stroke="' + col + '" stroke-width="1.5" opacity="0.75"/>';
      }
      return tile('#edf3df', b);
    },
    herring: function(){
      let b = '';
      for(let y = -20; y < 260; y += 30){
        for(let x = -20; x < 260; x += 30){
          b += '<path d="M' + x + ' ' + y + ' q15 -12 30 0 q-15 12 -30 0" fill="none" stroke="#d6a94f" stroke-width="2.2" opacity="0.78"/>';
          b += '<path d="M' + (x + 15) + ' ' + (y + 15) + ' q15 -12 30 0 q-15 12 -30 0" fill="none" stroke="#e9c477" stroke-width="1.7" opacity="0.8"/>';
        }
      }
      return tile('#f9ebc8', b);
    },
    dots: function(){
      const cols = ['#e8a0b4', '#a7c7dc', '#e8cf8b', '#b8d6b2'];
      let b = '';
      for(let y = 12; y < 240; y += 30){
        for(let x = 12; x < 240; x += 30){
          const k = ((x / 30 + y / 30) | 0) % cols.length;
          b += '<circle cx="' + x + '" cy="' + y + '" r="5.2" fill="' + cols[k] + '" opacity="0.82"/>';
        }
      }
      return tile('#fff4f7', b);
    },
    geo: function(){
      let b = '';
      for(let y = 0; y < 240; y += 40){
        for(let x = 0; x < 240; x += 40){
          const k = ((x / 40 + y / 40) | 0) % 3;
          if(k === 0) b += '<circle cx="' + (x + 20) + '" cy="' + (y + 20) + '" r="11" fill="#d99a6c" opacity="0.66"/>';
          else if(k === 1) b += '<rect x="' + (x + 9) + '" y="' + (y + 9) + '" width="22" height="22" transform="rotate(45 ' + (x + 20) + ' ' + (y + 20) + ')" fill="#e7c27c" opacity="0.7"/>';
          else b += '<path d="M' + (x + 20) + ' ' + (y + 8) + ' L' + (x + 34) + ' ' + (y + 34) + ' L' + (x + 6) + ' ' + (y + 34) + ' Z" fill="#a9bcae" opacity="0.7"/>';
        }
      }
      return tile('#f9eee0', b);
    }
  };

  // 只保留可无缝平铺的纹理：周期与 tile 对齐（人字/波点/几何）或随机散点（碎花/纤维/草叶）。
  // 海浪/斜纹/格纹/大理石 在 tile 边界会错位或截断，已移除。
  const TEXTURES = [
    { id: 'botanical', name: '植物碎花', base: '#fbf6ec' },
    { id: 'kraft',     name: '牛皮纤维', base: '#f2dfb8' },
    { id: 'meadow',    name: '草木绿纹', base: '#edf3df' },
    { id: 'herring',   name: '人字织纹', base: '#f9ebc8' },
    { id: 'dots',      name: '彩色波点', base: '#fff4f7' },
    { id: 'geo',       name: '几何拼贴', base: '#f9eee0' }
  ];
  const byTexture = Object.create(null);
  TEXTURES.forEach(t => { byTexture[t.id] = t; });

  // 自定义图片纹理：用户上传的图片作为可平铺纸面，固定 key 存进 __TEXDATA 供 2D pattern 与 3D 材质共用。
  const CUSTOM_IMAGE_KEY = 'surface_custom';
  function registerCustomImage(dataSrc){
    if(typeof dataSrc === 'string' && dataSrc.indexOf('data:image/') === 0){
      if(!window.__TEXDATA) window.__TEXDATA = {};
      window.__TEXDATA[CUSTOM_IMAGE_KEY] = dataSrc;
      // Web 端兜底：任何超过 1920×1080 的内联位图等比压到限尺内再交给 2D / 3D 渲染
      if(window.BoxWebImage && window.BoxWebImage.ensure){
        window.BoxWebImage.ensure(dataSrc).then(web => {
          if(web && web !== dataSrc){
            window.__TEXDATA[CUSTOM_IMAGE_KEY] = web;
            if(bitmapReadyHook) bitmapReadyHook(CUSTOM_IMAGE_KEY);
          }
        }).catch(() => {});
      }
      return true;
    }
    return false;
  }

  const uriCache = Object.create(null);
  function textureUri(id){
    if(uriCache[id]) return uriCache[id];
    const build = BUILDERS[id] || BUILDERS.botanical;
    const uri = build();
    uriCache[id] = uri;
    if(!window.__TEXDATA) window.__TEXDATA = {};
    window.__TEXDATA['surface_' + id] = uri;
    return uri;
  }

  // 检测「把整套设计（含文字）烤进背景 SVG」的旧写法：这种背景会整版平铺，
  // 与可编辑 floats 形成「一份能拖、一份写死在 SVG」的双重叠影，工作台一律忽略。
  function bakedDesignInSvg(uri){
    if(typeof uri !== 'string' || !/^data:image\/svg\+xml/i.test(uri)) return false;
    try{
      const comma = uri.indexOf(',');
      if(comma < 0) return false;
      const raw = uri.slice(comma + 1);
      const svg = /;base64/i.test(uri.slice(0, comma))
        ? new TextDecoder().decode(Uint8Array.from(atob(raw), c => c.charCodeAt(0)))
        : decodeURIComponent(raw);
      return /<text[\s>]|<foreignObject[\s>]/i.test(svg);
    }catch(_){ return false; }
  }
  function normalize(surface){
    if(!surface) return { mode: 'none' };
    const mode = surface.mode || (surface.dataSrc ? 'image' : (surface.texture ? 'texture' : (surface.color ? 'color' : 'none')));
    if(mode === 'color' && /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(String(surface.color || ''))){
      return { mode: 'color', color: String(surface.color) };
    }
    if(mode === 'image' && bakedDesignInSvg(surface.dataSrc)){
      window.__BXH_BAKED_SURFACE__ = true;
      return { mode: 'none' };
    }
    if(mode === 'image' && registerCustomImage(surface.dataSrc)){
      return { mode: 'image', dataSrc: surface.dataSrc };
    }
    if(mode === 'texture' && byTexture[surface.texture]){
      textureUri(surface.texture);
      return { mode: 'texture', texture: surface.texture };
    }
    return { mode: 'none' };
  }

  // 内外侧独立的表面配置：{ front, back }；旧的单对象视为内外侧共用
  function normalizePair(surface){
    if(surface && typeof surface === 'object' && (surface.front || surface.back)){
      return { front: normalize(surface.front), back: normalize(surface.back) };
    }
    const n = normalize(surface);
    return { front: n, back: n };
  }
  function surfaceOf(surface, side){
    if(surface && typeof surface === 'object' && (surface.front || surface.back)){
      return normalize(surface[side === 'back' ? 'back' : 'front']);
    }
    return normalize(surface);
  }

  function patchPaper(paper, surface){
    const p = Object.assign({}, paper || { fill: '#ffffff', cut: '#4b453d', crease: '#c17a34', roughness: 0.9 });
    const s = normalize(surface);
    if(s.mode === 'color'){
      p.fill = s.color;
      p.chip = s.color;
      p.texKey = '';
    } else if(s.mode === 'texture'){
      const t = byTexture[s.texture];
      p.fill = (t && t.base) || '#ffffff';   // PDF / 纯色兜底用纹理底色
      p.texKey = 'surface_' + s.texture;
      p.chipKey = p.texKey;
      p.edgeKey = '';
    } else if(s.mode === 'image'){
      registerCustomImage(s.dataSrc);
      p.fill = '#ffffff';                    // 自定义图片本身就是完整纸面
      p.texKey = CUSTOM_IMAGE_KEY;
      p.chipKey = CUSTOM_IMAGE_KEY;
      p.edgeKey = '';
    }
    const ink = lineInk(p, s);
    p.cut = ink;
    p.crease = ink;
    return p;
  }

  // 切线 / 压痕线统一为黑或白：仅白卡纸且背景为白色时用黑线，其余一律白线（靠实线 / 虚线区分）
  function lineInk(paper, surface){
    const s = normalize(surface);
    const whiteBg = s.mode === 'none' || (s.mode === 'color' && /^#(fff|ffffff)$/i.test(String(s.color || '')));
    return ((!paper || !paper.id || paper.id === 'white') && whiteBg) ? '#000000' : '#ffffff';
  }

  function surfaceFill(surface){
    const s = normalize(surface);
    if(s.mode === 'color') return s.color;
    if(s.mode === 'texture' || s.mode === 'image') return 'url(#bxhSurfacePattern)';
    return '';
  }

  // 预栅格化 SVG 纹理为 PNG 位图：SVG data URI 嵌在 <pattern><image> 中时，
  // 平移/缩放 viewBox 会让浏览器按新缩放反复解析并栅格化上百条路径（实测单帧 150ms+）；
  // 换成等效 PNG 后画面一致，单帧栅格化降到 ~6ms。异步就绪后回调宿主重绘一次。
  const pngCache = Object.create(null), pngPending = Object.create(null);
  let bitmapReadyHook = null;
  function setBitmapReadyHook(fn){ bitmapReadyHook = fn; }
  function bitmapUri(id, svgUri){
    if(pngCache[id]) return pngCache[id];
    if(!pngPending[id] && svgUri && typeof Image !== 'undefined' && typeof document !== 'undefined'){
      pngPending[id] = true;
      const im = new Image();
      im.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = im.naturalWidth || 240;
          c.height = im.naturalHeight || 240;
          c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
          pngCache[id] = c.toDataURL('image/png');
          if(!window.__TEXDATA) window.__TEXDATA = {};
          window.__TEXDATA['surface_' + id] = pngCache[id];
          if(bitmapReadyHook) bitmapReadyHook(id);
        } catch(_) {}
        pngPending[id] = false;
      };
      im.onerror = () => { pngPending[id] = false; };
      im.src = svgUri;
    }
    return svgUri;
  }
  function patternSvg(surface, id){
    const s = normalize(surface);
    if(s.mode !== 'texture' && s.mode !== 'image') return '';
    const uri = s.mode === 'image' ? s.dataSrc : bitmapUri(s.texture, textureUri(s.texture));
    return '<pattern id="' + (id || 'bxhSurfacePattern') + '" patternUnits="userSpaceOnUse" width="' + TILE_MM + '" height="' + TILE_MM +
      '"><image href="' + uri + '" x="0" y="0" width="' + TILE_MM + '" height="' + TILE_MM + '" preserveAspectRatio="none"/></pattern>';
  }
  // 单个面的独立表面：{ mode, color, texture, dataSrc }；空或非法视为无单面覆盖
  function faceSurface(deco){
    if(!deco || typeof deco !== 'object') return { mode: 'none' };
    // 兼容两种入参：面板 deco 对象（含 surface 字段）或已归一化的 surface 对象。
    // 兜底必须要求显式合法 mode：面 deco 同时承载浮层记录（含 src/dataSrc/color），
    // 若仅凭 dataSrc/texture/color 推断就会把可编辑浮层误当成整面平铺纹理。
    const direct = (deco.mode === 'none' || deco.mode === 'color' || deco.mode === 'texture' || deco.mode === 'image')
      ? deco : null;
    const s = Object.prototype.hasOwnProperty.call(deco, 'surface') ? deco.surface : direct;
    return s && typeof s === 'object' ? normalize(s) : { mode: 'none' };
  }
  function surfaceTileSrc(s){
    if(!s) return '';
    if(s.mode === 'image') return s.dataSrc || '';
    if(s.mode === 'texture'){
      const uri = window.__TEXDATA ? (window.__TEXDATA['surface_' + s.texture] || null) : null;
      return uri || textureUri(s.texture);
    }
    return '';
  }

  function hsvToHex(h, s, v){
    h = ((h % 360) + 360) % 360; s = Math.max(0, Math.min(1, s)); v = Math.max(0, Math.min(1, v));
    const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
    let r = 0, g = 0, b = 0;
    if(h < 60){ r = c; g = x; } else if(h < 120){ r = x; g = c; }
    else if(h < 180){ g = c; b = x; } else if(h < 240){ g = x; b = c; }
    else if(h < 300){ r = x; b = c; } else { r = c; b = x; }
    const hex = n => ('0' + Math.round((n + m) * 255).toString(16)).slice(-2);
    return ('#' + hex(r) + hex(g) + hex(b)).toUpperCase();
  }

  function hexToHsv(hex){
    const m = String(hex || '').match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if(!m) return { h: 0, s: 1, v: 1 };
    let h = m[1];
    if(h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const r = parseInt(h.slice(0, 2), 16) / 255, g = parseInt(h.slice(2, 4), 16) / 255, b = parseInt(h.slice(4, 6), 16) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let hue = 0;
    if(d > 0){
      if(max === r) hue = ((g - b) / d) % 6;
      else if(max === g) hue = (b - r) / d + 2;
      else hue = (r - g) / d + 4;
      hue *= 60; if(hue < 0) hue += 360;
    }
    return { h: hue, s: max ? d / max : 0, v: max };
  }

  window.BoxSurfaces = {
    COLORS, TEXTURES, TILE_MM, CUSTOM_IMAGE_KEY,
    byId: id => byTexture[id],
    textureUri, registerCustomImage, normalize, normalizePair, surfaceOf, patchPaper, lineInk, surfaceFill, patternSvg,
    faceSurface, surfaceTileSrc, setBitmapReadyHook, bitmapUri,
    hsvToHex, hexToHsv
  };
})();

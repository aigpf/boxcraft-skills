/* =====================================================================
 *  内容物 3D 示意模型（Three.js 基础几何体，按 design.json 的 content3d 字段驱动）
 *  字段示例：
 *    "content3d": { "enabled": true, "kind": "phone", "L": 138.1, "W": 67, "H": 6.9, "name": "iPhone 6" }
 *    "content3d": { "enabled": true, "kind": "apple", "L": 78, "W": 78, "H": 72, "name": "苹果" }
 *  挂载在 3D 纸盒 group 下，与面板共用同一坐标系；绑定盒底面板矩阵，折叠/展开全程跟随，盒盖保持不透明原材质。
 * ===================================================================== */
(function(){
  function spec(){
    const d = (window.__BXH_DATA__ && window.__BXH_DATA__.design) || {};
    const c = d.content3d;
    if(!c || c.enabled === false) return null;
    const kind = c.kind || 'phone';
    const def = kind === 'apple' ? { L: 78, W: 78, H: 72 } : { L: 138.1, W: 67, H: 6.9 };
    const num = (k) => (isFinite(+c[k]) && +c[k] > 0) ? +c[k] : def[k];
    return { kind, L: num('L'), W: num('W'), H: num('H'), name: c.name || (kind === 'apple' ? '苹果' : '手机') };
  }

  function roundedRectShape(THREE, w, h, r){
    const s = new THREE.Shape();
    const x = -w / 2, y = -h / 2, rr = Math.min(r, w / 2, h / 2);
    s.moveTo(x + rr, y);
    s.lineTo(x + w - rr, y);
    s.quadraticCurveTo(x + w, y, x + w, y + rr);
    s.lineTo(x + w, y + h - rr);
    s.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    s.lineTo(x + rr, y + h);
    s.quadraticCurveTo(x, y + h, x, y + h - rr);
    s.lineTo(x, y + rr);
    s.quadraticCurveTo(x, y, x + rr, y);
    return s;
  }

  function extruded(THREE, shape, depth, bevel){
    const g = new THREE.ExtrudeGeometry(shape, {
      depth, bevelEnabled: !!bevel,
      bevelThickness: bevel ? bevel : 0, bevelSize: bevel ? bevel : 0,
      bevelSegments: bevel ? 2 : 0, curveSegments: 8
    });
    g.translate(0, 0, -depth / 2);
    return g;
  }

  function buildPhone(THREE, s){
    const g = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xc2c9d2, metalness: 0.7, roughness: 0.3, emissive: 0x3a4048, emissiveIntensity: 0.55 });
    const screenMat = new THREE.MeshStandardMaterial({ color: 0x1b2a3d, metalness: 0.18, roughness: 0.12, emissive: 0x102a44, emissiveIntensity: 0.65 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xe6ebf0, metalness: 0.8, roughness: 0.22, emissive: 0x44484e, emissiveIntensity: 0.5 });
    const lensMat = new THREE.MeshStandardMaterial({ color: 0x1b2028, metalness: 0.5, roughness: 0.2 });

    const body = new THREE.Mesh(extruded(THREE, roundedRectShape(THREE,s.L, s.W, 6.5), s.H, 0.35), bodyMat);
    g.add(body);

    // 机身带 0.35mm bevel，实际顶面在 s.H/2+0.35；屏幕与按键必须完全高于该面，避免共面穿插破面
    const bevel = 0.35;
    const faceZ = s.H / 2 + bevel;
    // 屏幕（正面朝 +Z，即朝盒盖方向）
    const scr = new THREE.Mesh(extruded(THREE, roundedRectShape(THREE, s.L - 6, s.W - 9, 4), 0.35, 0), screenMat);
    scr.position.z = faceZ + 0.3;
    g.add(scr);
    const decoZ = scr.position.z + 0.35;

    // Home 键、听筒、前置摄像头
    const home = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 0.5, 24), trimMat);
    home.rotation.x = Math.PI / 2;
    home.position.set(0, -(s.W / 2 - 6.2), decoZ + 0.1);
    g.add(home);
    const ear = new THREE.Mesh(new THREE.BoxGeometry(11, 1.1, 0.4), trimMat);
    ear.position.set(0, s.W / 2 - 5.8, decoZ + 0.1);
    g.add(ear);
    const camFront = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.4, 16), lensMat);
    camFront.rotation.x = Math.PI / 2;
    camFront.position.set(10, s.W / 2 - 5.8, decoZ + 0.1);
    g.add(camFront);

    // 背面主摄与闪光灯（朝盒底 -Z，同样避开 bevel 面）
    const camBack = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 2.5, 0.6, 20), trimMat);
    camBack.rotation.x = Math.PI / 2;
    camBack.position.set(-(s.L / 2 - 9), s.W / 2 - 10, -(faceZ + 0.35));
    g.add(camBack);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 0.7, 16), lensMat);
    lens.rotation.x = Math.PI / 2;
    lens.position.copy(camBack.position);
    lens.position.z -= 0.2;
    g.add(lens);
    const flash = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 0.4, 14), trimMat);
    flash.rotation.x = Math.PI / 2;
    flash.position.set(camBack.position.x + 7, camBack.position.y, -(faceZ + 0.3));
    g.add(flash);
    return g;
  }

  function buildApple(THREE, s){
    const g = new THREE.Group();
    const rx = s.L / 2, ry = s.W / 2, rz = s.H / 2;
    const skin = new THREE.MeshStandardMaterial({ color: 0xc8362c, roughness: 0.42, metalness: 0.02 });
    const stemMat = new THREE.MeshStandardMaterial({ color: 0x6d4b2b, roughness: 0.85 });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x4e8c3a, roughness: 0.6, side: THREE.DoubleSide });

    const fruit = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 20), skin);
    fruit.scale.set(rx, ry, rz);
    g.add(fruit);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(Math.max(0.8, rx * 0.025), Math.max(1.1, rx * 0.035), Math.max(5, rz * 0.28), 8), stemMat);
    stem.position.set(0, 0, rz + Math.max(2, rz * 0.12));
    stem.rotation.y = 0.25;
    g.add(stem);
    const leafShape = new THREE.Shape();
    leafShape.moveTo(0, 0);
    leafShape.quadraticCurveTo(rx * 0.32, ry * 0.22, rx * 0.55, 0);
    leafShape.quadraticCurveTo(rx * 0.3, -ry * 0.16, 0, 0);
    const leaf = new THREE.Mesh(new THREE.ShapeGeometry(leafShape, 10), leafMat);
    leaf.rotation.x = -Math.PI / 2;
    leaf.position.set(0, 0, rz + Math.max(3, rz * 0.2));
    g.add(leaf);
    return g;
  }

  function buildMesh(THREE, s){
    return s.kind === 'apple' ? buildApple(THREE, s) : buildPhone(THREE, s);
  }

  /** 从折起态(p=1)面板矩阵里找水平底面与顶面，得到内容物放置基准 */
  function layoutOf(THREE, model, computeMatrices){
    const mats = computeMatrices(model, 1, THREE);
    const flat = [];
    for(const p of model.panels){
      const M = mats[p.id]; if(!M) continue;
      const pts = (p.pts3 || []).map(q => new THREE.Vector3(q[0], q[1], 0).applyMatrix4(M));
      if(pts.length < 3) continue;
      let area2 = 0, cx = 0, cy = 0;
      for(let i = 0; i < pts.length; i++){
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const cr = a.x * b.y - b.x * a.y;
        area2 += cr; cx += (a.x + b.x) * cr; cy += (a.y + b.y) * cr;
      }
      const area = Math.abs(area2) / 2;
      if(area < 1 || Math.abs(area2) < 1e-6) continue;
      const zs = pts.map(q => q.z);
      if(Math.max.apply(null, zs) - Math.min.apply(null, zs) > 1.5) continue;
      cx /= (3 * area2); cy /= (3 * area2);
      const z = zs.reduce((a, b) => a + b, 0) / zs.length;
      let best = 0, dir = new THREE.Vector2(1, 0);
      for(let i = 0; i < pts.length; i++){
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
        if(len > best){ best = len; dir.set(dx / len, dy / len); }
      }
      // 面板自身局部坐标（pts3）：折叠动画时内容物要挂在该面板的当前矩阵上
      const lp = (p.pts3 || []).map(q => ({ x: q[0], y: q[1] }));
      let lcx = 0, lcy = 0;
      for(const q of lp){ lcx += q.x; lcy += q.y; }
      lcx /= lp.length; lcy /= lp.length;
      let lbest = 0, ldir = new THREE.Vector2(1, 0);
      for(let i = 0; i < lp.length; i++){
        const a = lp[i], b = lp[(i + 1) % lp.length];
        const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
        if(len > lbest){ lbest = len; ldir.set(dx / len, dy / len); }
      }
      flat.push({ id: p.id, area, cx, cy, z, dir, pts, local: { cx: lcx, cy: lcy, ang: Math.atan2(ldir.y, ldir.x), pts: lp } });
    }
    if(!flat.length) return null;
    const maxArea = Math.max.apply(null, flat.map(o => o.area));
    const big = flat.filter(o => o.area >= maxArea * 0.45).sort((a, b) => a.z - b.z);
    const bottom = big[0];
    const top = big[big.length - 1];
    // 底面在长边与垂直方向上的局部净跨度
    const L = bottom.local;
    const ca = Math.cos(L.ang), sa = Math.sin(L.ang);
    let minU = 1e9, maxU = -1e9, minV = 1e9, maxV = -1e9;
    for(const q of L.pts){
      const dx = q.x - L.cx, dy = q.y - L.cy;
      const u = dx * ca + dy * sa;
      const v = -dx * sa + dy * ca;
      minU = Math.min(minU, u); maxU = Math.max(maxU, u);
      minV = Math.min(minV, v); maxV = Math.max(maxV, v);
    }
    return {
      bottom, top,
      spanU: maxU - minU, spanV: maxV - minV,
      innerH: Math.max(0, top.z - bottom.z)
    };
  }

  let curModel = null, curSpecKey = '', curRoot = null, curLayout = null, curFit = 1, curTrayH = 0;

  /** 在 setFold(p) 中调用。内容物始终挂在盒底面板矩阵上，折叠/展开全过程跟随盒底、不消失；
   *  不修改盒盖材质，顶盖始终不透明，合拢时自然遮挡内部、打开时随折页掀开露出内容物。 */
  function update(THREE, group, model, computeMatrices, foldP, layerT){
    const s = spec();
    if(!s || !model){
      if(curRoot){ group.remove(curRoot); disposeTree(curRoot); curRoot = null; }
      curModel = null; curLayout = null;
      window.BoxContent3D.last = null;
      return;
    }
    const key = [s.kind, s.L, s.W, s.H].join(',');
    if(!curRoot || curModel !== model || curSpecKey !== key){
      if(curRoot){ group.remove(curRoot); disposeTree(curRoot); curRoot = null; }
      curLayout = layoutOf(THREE, model, computeMatrices);
      if(!curLayout) return;
      const t = Math.max(0.05, +layerT || 0.5);
      const availH = Math.max(1, curLayout.innerH - 2 * t - 1);
      curFit = Math.max(0.05, Math.min(
        1,
        (curLayout.spanU * 0.92) / s.L,
        (curLayout.spanV * 0.92) / s.W,
        availH / s.H
      ));
      // 盒高远大于内容物时，加一块浅色缓冲内托把内容物抬到便于观察的高度
      const free = (availH / curFit) - s.H;
      curTrayH = s.kind === 'phone' ? Math.max(0, Math.min(20, free - 2)) : 0;
      curRoot = new THREE.Group();
      if(curTrayH > 0){
        const trayMat = new THREE.MeshStandardMaterial({ color: 0xe2dacb, roughness: 0.92, metalness: 0, emissive: 0x4a4438, emissiveIntensity: 0.45 });
        const tray = new THREE.Mesh(new THREE.BoxGeometry(s.L + 10, s.W + 10, curTrayH), trayMat);
        tray.position.z = curTrayH / 2;
        curRoot.add(tray);
      }
      const item = buildMesh(THREE, s);
      item.position.z = curTrayH + s.H / 2 + 0.2;
      curRoot.add(item);
      curRoot.matrixAutoUpdate = false;
      curRoot.frustumCulled = false;
      group.add(curRoot);
      curModel = model; curSpecKey = key;
    }
    if(!curLayout) return;
    const t = Math.max(0.05, +layerT || 0.5);
    const curMats = computeMatrices(model, foldP, THREE);
    const bm = curMats[curLayout.bottom.id];
    if(bm){
      const L = curLayout.bottom.local;
      const local = new THREE.Matrix4()
        .makeTranslation(L.cx, L.cy, t)
        .multiply(new THREE.Matrix4().makeRotationZ(L.ang))
        .multiply(new THREE.Matrix4().makeScale(curFit, curFit, curFit));
      curRoot.matrix.multiplyMatrices(bm, local);
      curRoot.matrixWorldNeedsUpdate = true;
    }
    curRoot.visible = true;
    window.BoxContent3D.last = {
      foldP, visible: curRoot.visible, baseId: curLayout.bottom.id,
      topZ: curLayout.top.z, innerH: curLayout.innerH, spanU: curLayout.spanU, spanV: curLayout.spanV,
      scale: curFit, trayH: curTrayH, ang: curLayout.bottom.local.ang, children: curRoot.children.length
    };
  }

  function disposeTree(root){
    root.traverse(o => {
      if(o.geometry) o.geometry.dispose();
      if(o.material){
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        for(const m of ms) m.dispose();
      }
    });
  }

  window.BoxContent3D = { spec, layoutOf, buildMesh, update };
})();

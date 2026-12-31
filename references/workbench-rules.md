# 工作台与本地库硬规则

> 从 SKILL.md 迁出的实现口径，改工作台 / 本地库 / 面板副本前必读。发布与导出口径另见 `SKILL.md` 与 `export-rules.md`。

---

## 1. 源码与运行数据分离
- 技能目录只含 `SKILL.md` + `references/` + `scripts/` + `templates/`（提交包，打包零排除）。
- 所有本地运行数据在工作区同级的 `_bxh-data/`：`_library/`（设计库真相源）、`_panel_view/`（面板副本）、`_publish/`（发布暂存与二维码）、`_build/`（合成产物）。三个脚本用 `ROOT/../_bxh-data` 自动定位。
- 注册表仍在用户目录 `~/.workbuddy/baoxiaohe-library/registry.json`（跨工作区）。
- 本地设计库服务 `scripts/library_server.js` 默认 `127.0.0.1:7107`：**按需启动、不配开机自启**。触发设计时先探活 `curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:7107/health`，200 则复用，否则后台拉起 `node scripts/library_server.js`。

## 2. 页面分工（本地优先）
- `workbench.html`（工作台）与 `我的设计.html` 留在本地双击打开，**不发布、不对外分享**；只有 `preview.html`（平台）发布到线上给客户看。
- 卡片「预览成品台」永远打开**本地内联快照**，只供自己看稿，**不是**联网成品。要看联网成品，唯一入口是卡片「发布在线预览分享」→ 复制提示词给 agent → 由 agent 发布联网版并返回链接 + 二维码。
- Agent 直接读写本地 `design.json` 与注册表完成改稿，不需要快照 / 删除指令交接。

## 3. 设计库与删除（三种方式，同一套 JSON）
单一骨架 `workbench.html?id=<id>` + `designs/<id>/data.js`，`我的设计.html` 从注册表渲染卡片。`_bxh-data/_library/designs/` 是设计存在的唯一真相源，`registry.json` 只是索引：
1. 卡片右上角 × → 确认弹窗 → `POST /api/design/delete` 真删文件夹、同步注册表，**并重建所有 `我的设计.html` 静态页（本地库 + 面板副本）**；漏掉会让已删卡片“复活”、再删报 `design not found on disk`。面板卡片页由 `scripts/gallery.js` 的 `render()` 生成，`library.js` 也统一调用它，不要再写第二套模板。
2. 手动删 `designs/<id>/` 文件夹 → 下次 `node scripts/library.js sync` 自动对账移除幽灵记录并重建列表。
3. Agent 直接改注册表 / 文件夹。
服务另提供 `POST /api/design/patch`（改 `design.json` 表单属性，预留扩展）。

## 4. 卡片缩略图（硬规则）
默认用盒型缩略图 `designs/<id>/thumb-box.svg`（`library.js sync` 按当前刀版生成：浅色面板 + 红切线 + 橙虚线压痕）；**改过设计稿后**用设计稿截图 `designs/<id>/thumb.png`——工作台保存草稿时自动把当前 2D 刀版渲染成 PNG 并 POST `/api/thumb` 落盘，恢复默认样式时自动清除。`renderGallery` 优先 `thumb.png`、其次 `thumb-box.svg`，都没有才显示「暂无盒型截图」。不要从 3D 成品台或贴图生成缩略图，也不要把缩略图内嵌进注册表。

## 5. 工作台链接与互跳（硬规则）
- 卡片「预览工作台」统一指向 `workbench.html?id=<id>`（面板副本回退 `../_library/workbench.html?id=<id>`），**不用**注册表 `workbench` 字段（历史数据可能指向单设计内联页），也**不加** `target="_blank"`；一律同窗口跳转。
- 工作台「我的设计」按钮用相对 `我的设计.html` 同窗口返回。
- 面板副本 `_panel_view` 与本地库 `_library` 必须同构（根骨架 workbench + 每设计 `data.js` + 内联预览快照），否则列表页链接会指向不存在的路径。

## 6. 草稿与固化（硬规则）
- 颜色、纹理（当前图片以 data URI 内嵌在 `surface`）、贴图、参数、参考线、视图开关、组合结构每次改动自动存本地 7107 服务 `/api/draft`（落盘 `designs/<id>/draft.json`，失败回退 `localStorage` 的 `bxh_draft_<设计id>`，按设计隔离）；显示「草稿已自动保存 / 已恢复上次草稿」。保存前经 `compactDraftImages()` 对 ≥300KB 位图 data URI 去重压缩（最大边 1200、WebP 0.86，保持 data URI schema）、保存串行排队；服务端同 id 串行 + `writeJsonAtomic()` 原子落盘，防止大草稿并发 POST 触发 `ERR_CONNECTION_RESET`。
- 草稿携带设计稿指纹（id + revision + updated_at + box.params + style.surface + faceKeys），设计稿被写回后旧草稿自动作废，不盖住新稿。
- 草稿只解决「本次编辑不丢」，**不写回 design.json**，成品台 / 在线发布仍读旧稿。工作台已移除「生成刀版」「保存设计稿」按钮及提示，页面不再提供导出设计稿入口。
- **固化路径**：用户文字告知改动，或 agent 先读 `GET http://127.0.0.1:7107/api/draft?id=<设计id>`（失败回退 `localStorage` 的 `bxh_draft_<id>`）拿到未固化改动，再直接改 `_library/designs/<id>/design.json` 并 `build.js` 重新合成；`node scripts/library.js sync` 重建库与面板副本。不要再说「点保存设计稿按钮」。

## 7. 共享资源库与 AI 双库（硬规则）
- **用户上传位图 / SVG 矢量** → 全局共享素材库 `_library/assets/`（`index.json`，`/api/assets`、`/api/asset`）；**上传纸面纹理** → `_library/textures/`（`index.json`，`/api/textures`、`/api/texture`、`/textures/<file>`）。两者分开存储、互不显示、所有盒型共用。「颜色 / 背景 → 纹理」只显示内置 6 款 + 纹理库上传图（第一格固定「+」上传入口）；「素材 → 位图」只显示素材库位图。各自右上角 × 只删自己库里的项，刷新自动恢复。
- **在线 AI 生图双库**：工作台「颜色 / 背景 → AI纹理」与「素材 → AI生图」专存在线 AI 生成结果，与手动上传完全分离：`_library/ai_textures/`（清单 `index.json`，`/api/ai-textures`、`/api/ai-texture`、`/ai-textures/<file>`）只存 AI 纹理；`_library/ai_assets/`（`/api/ai-assets`、`/api/ai-asset`、`/ai-assets/<file>`）存 AI 位图（bitmap）与 SVG 矢量（vector）。
- **每次 agent 在线生图（ImageGen）后必须归档**：`node scripts/ai_save.js --type texture|bitmap|vector --file <生成文件> [--name 名称]`（等价 POST `/api/ai-save`）——纹理进「AI纹理」，图片 / 矢量进「AI生图」；内容哈希去重，工作台每 5 秒轮询自动刷新。两个 AI 页签不提供本地上传入口。
- **静态路径硬规则**：`/ai-textures/<file>` → `_library/ai_textures/<file>`、`/ai-assets/<file>` → `_library/ai_assets/<file>`（目录名下划线、URL 连字符），必须在 `library_server.js` 显式传 `rootOverride`，否则 404 缩略图空白。
- **非 7107 托管打开兜底**：工作台由内置预览面板或 `file://` 打开时，`draftFetch` 自动回退 `http://127.0.0.1:7107`，`BoxWebImage` 把 `/assets|/textures|/ai-assets|/ai-textures/...` 改写成带 7107 源的绝对地址；7107 的静态与参数化图片路由均返回 `Access-Control-Allow-Origin: *`，库图 fetch 转 data URI 不被 CORS 拦截（极端情况退回绝对 URL 仍能贴到画布）。两个 AI 页签按钮直接显示数量（如「AI生图 5」），点「AI纹理」卡片即铺为纸面，点「AI生图」卡片即贴到刀版并自动切到「元素」页签；7107 未启动时 AI 双库为空属预期。

## 8. 参数化图片（OSS 模式：Web ≤1920×1080，导出用原图）
- 每个库图片只存一份原图 `<dir>/<file>`，不再存 Web 副本或 `orig/` 目录；统一由 `scripts/img_service.js` 提供同源参数化：`?w=1920&h=1080&fit=limit`（清单 `url` 默认，等比限尺）、`?w=240&h=240&fit=cover`（`BoxWebImage.thumbUrl`）、`?format=webp&q=85`；无参数或 `?raw=1` 返回原图。派生结果按「原图 mtime+size + 参数签名」缓存到 `<lib>/_imgcache/`。
- `library_server.js` 的 `/assets/`、`/textures/`、`/ai-textures/`、`/ai-assets/` 全部走 `serveImageRoute`。
- 构建侧 `bxh-core.js webifyDesign`（`library.js sync`）把 `design.json` 内联位图压成 Web 版写进 `data.js` / `preview.html` / 列表页，内联原图存 `designs/<id>/orig/`，映射写 `orig-map.json` 与 `window.__BXH_ORIG_MAP__`；运行时 `BoxWebImage.ensure` 兜底限尺。
- 导出侧 `BoxWebImage.origSrc`：库图去查询参数取原图，内联图按 `byHash` 还原原图；印刷 PDF（`decoToJpeg` 不设 1600px 上限、含 150mm 平铺纸面图）与导出的 `design.json` 一律用原图，绝不用 Web 压缩版。

## 9. 尺寸 / 材质编辑弹窗（硬规则）
- 右栏「尺寸 / 材质」的「编辑」按钮打开 iframe：`templates/size-edit.html` 由 `bxh-core.js buildWorkbench` 内联成 `<template id="sizeEditTpl">` 注入 `workbench.html`，点击赋给 `#sizeEditFrame.srcdoc`，双方用 `bxh:size-edit-*` postMessage 通信（init / preview / apply / cancel / 3d）。
- 左侧刀版图**只画长(L)、宽(W)、高(H) 三条蓝色尺寸箭头与数值**，不显示任何高级参数标注；右侧不设「基础尺寸」标题，「制造尺寸(mm)」置顶，字段按 长(L) → 宽(W) → 高(H) → 出血线 → 纸板厚度 → 材质 排列。
- 表单只在 `change`、`blur` 或「确认并应用」时调 `/api/dieline` + `/api/v2/dieline` 预览，`input` 过程中不得实时请求；`dataset.committed` 去重；「确认并应用」点击前补提交未失焦输入。
- 「高级参数」按 `def.advParams`（`paramMeta` 中 `driven` 项）与 v2 `params` 计算值**纯文本只读展示，绝不生成 input/select**，带红字「高级参数让AI直接修改」。「确认并应用」才回写参数、纸材并 `requestModel({fit:true})`，「取消」不写回；`requestModel` 把 v2 `params` 存进 `app.model._v2params` 供弹窗首屏读取。
- **L/W/H 尺寸标注线不压线（所有盒型通用）**：提示线本体绝不压任何刀版线（切线 / 折线 / 挖孔 / 面板边，含圆弧离散短线），一律优先落在相邻两条平行刀版线之间的空档中点；先由两侧折线求公共有效区间，确保箭头端点仍落两侧折线上（制造尺寸口径），再按文字/箭头留白评分选最优空档（`size-edit.html` 的 `dimObstacles / dimBoundary / pickDimCoord`），改盒型或改参数后不得回归。
- **纸板厚度 / 材质区间联动**：不提供任何「自定义材质」（素材清单 `m34 精品自定义` / `m35 自定义材质` 由 `MATERIALS` 过滤与 `matGroups()` 双重排除，外栏与弹窗均不可见，也不按厚度自动切换材质）。纸板厚度严格只能在 `[max(limits.t.min, mt.tMin), min(tierMax, limits.t.max, mt.tMax)]` 之间，表单 label 与 min/max 随材质实时更新；超出按 422 口径标橙、提示范围、清空刀版、禁用应用，不压回也不改材质。`sizeEditInit` 按可用材质区间反查初始材质，`sizeEditApply` 保留弹窗内合法厚度。

## 10. 表面颜色 / 纹理与表面处理
- 右栏「颜色 / 背景」提供颜色（12 色 + 自定义 HEX，首格实时显当前非预设色并带选中态，历史色去重）、纹理（纹理网格第一格「+」上传，另有 6 款内置无缝平铺图案 botanical / kraft / meadow / herring / dots / geo；ocean / stripe / plaid / marble 因边界错位已移除，勿再引入）与 AI纹理三类。
- 用户「换颜色 / 加纹理」只改 `design.json` 的 `style.surface`：`{"mode":"color","color":"#E53935"}`、`{"mode":"texture","texture":"botanical"}`、`{"mode":"image","dataSrc":"data:image/png;base64,..."}`；**不改 `palette.paper`、不重生图、不新建设计稿**。
- **上传图片硬限制**：纹理与图案两处上传只允许 JPG / PNG / WebP 场景照片，≤3MB 且通过浏览器解码（有效尺寸）；前端 `checkUploadImage` 拦截，纹理再做解码预检；写回时 `build.js validate` 用 `checkImageDataUri` 校验格式白名单 + base64 ≤3MB + 非空；SVG / GIF / BMP 等拒绝。
- **表面处理 / 覆膜与光油**：「表面处理 → 工艺」下拉：无效果 / 光膜 / 哑膜 / 光油，对应 `style.finish`（`none` / `gloss` / `matte` / `varnish`）。纯 3D 材质表现，不改 2D 刀版与结构纸材：程序化摄影棚环境贴图（PMREM 离线可用）+ 点光源；光膜 `metalness 0.18 / roughness 0.26 / envMapIntensity 0.8 / point 0.8`，哑膜 `0.02 / 0.95 / 0.15 / 0.15`，光油 `0.06 / 0.14 / 1.15 / 1.25`，无效果关闭环境反射与点光源。切口侧边不覆膜。工作台内联 3D 与 `preview3d.js` 共用同一套参数，草稿 `finish` 与 `bxh:surface` 同步到成品台预览弹窗。

## 11. 字体库与文字元素
- 一级页签：画布 / 素材（选中普通元素加「元素」，选中文字元素加「文字」，多选或选中组加「组合」）。「素材」二级：矢量 / 字体 / 位图 / AI生图。
- 「字体」网格无「基础文字」标题，每行 2 个，内置 5 格（方圆体 / 刀隶体 / 东方大楷 / 数黑体 / 灵动体，不含「默认字体」），真实缩略图，右上角「未下载 / 已下载 / 下载中 xx%」角标，灵动体底部浅蓝「英文字体」标识；卡片下方不放字体名、点击不产生高亮，网格下方固定「+ 导入新字体」。
- 内置目录由 `templates/font-catalog.json` 单一维护，构建注入 `window.__BXH_FONT_CATALOG__`；自定义字体持久化在 `_library/fonts/custom.json` 与同目录文件，`/api/fonts` 合并；7107 服务提供 `GET /api/fonts`、`POST /api/font-download`（OSS 下载，兼容 HTTPS_PROXY CONNECT 隧道并带 Referer，校验 `wOF2` 魔数）、`POST /api/font-import`（魔数校验，woff2/woff/ttf/otf ≤20MB）、`GET /fonts/<file>`。方圆体内置去 STAT 修复版。
- 点击卡片先查状态：已下载注册 `FontFace`，未下载显示进度并轮询；随后在画布中间新增「双击修改文字」文字元素并默认选中，右侧切出「文字」页签（字符 / 文字特效 7 格 + 强度滑块与自定义色块 / 文字颜色 / 透明度 / 工艺 4 格弹层 / 复制·层级·翻转·锁定·删除；双击画布文字内联改文案）。未下载字体在下拉中禁用。`float.text` 固化可编辑元数据（内容、字体、字号、样式、对齐、特效、颜色、工艺），文字 Canvas 渲染透明 PNG 走浮层全链路，应用工艺时包成同尺寸 SVG 复用矢量滤镜，2D / 3D / 草稿 / 导出自动同步。
- `registerFontFace` 必须按 `FontFaceSet` 实际列表判断（不可用 `document.fonts.check()`），加载/切换/初始化均 await 字体就绪后重绘文字。

## 11.1 单面独立配色 / 纹理（区域选择双击）
- 右下角 `#miniStage` 滑过高亮对应面，**双击任一面**调用 `selectFace(pid)`：设置 `app.art.sel`，右栏加 `.face-mode` 后**保留整体结构（3D 预览、画布/素材/报价页签、「颜色 / 背景」等全部保留），仅隐藏「尺寸/材质」（`.pane-h` + `.sm-group` + `#sizeMatLegacy`）与「表面处理」（`#finishGroup`）**，并在「颜色 / 背景」上方 `#surfaceGroup` 内显示 `#faceModeBar`（**仅「返回全部面」按钮 `#btnFaceModeExit`，无提示文字**，放在右栏最顶部是错误的）；`setSurface()` 写入 `ensureDeco(pid).color` / `.surface` 而非 `app.surfaces[side]`；`#btnFaceModeExit`（先 `closeColorPop()` 再 `selectFace(null)`）与 Esc 一致恢复整侧模式并还原被隐藏的两块，切换内外侧也重置选面。状态同步集中在 `syncFaceModeUI()`，由 `updateArtUI()` / `renderSwatches()` 调用。
- `faces[pid].surface` 为单面 `{mode, color, texture, dataSrc}`；`BoxSurfaces.faceSurface()` 兼容面板 deco 与已归一化 surface 两种入参，**但无 `surface` 字段时兜底必须要求显式合法 `mode`**（`'none'|'color'|'texture'|'image'`），绝不能仅凭 `dataSrc`/`texture`/`color` 推断——面 deco 同时承载浮层记录（`rebuildPanelDecos()` 会 `Object.assign(d, f)` 带上 `floatId`/`src`/`dataSrc`/`color`），宽泛推断会把可编辑浮层误当整面纹理平铺，拖拽时表现为「背景出现放大副本跟着移动」。`surfaceTileSrc()` 统一取平铺源；`rebuildPanelDecos()` 必须保留 `surface` 且不能把面级 `surface` 扩散进 `a.floats`（否则单面纹理会复制到所有相交面）；`Object.assign(d, f)` 合并浮层到面 deco 后必须 `delete d.floatId` 并恢复面级 `d.color`（面级底色不能被浮层元素自身的 `color` 覆盖），`setSurface()` 选面分支同样先 `delete d.floatId`，否则 `activeSurface()` / `panelFillOf()` 的 `!d.floatId` 判定会让单面颜色改不动（而走 `d.surface` 的纹理仍可改）；读取面底色时统一排除带 `floatId` 的浮层 deco。
- **聚焦态视觉（勿回归）**：`app.art.sel` 非空时 `render2D()` 不得给选中面叠 `#f6c39a` 橙色高光；其余所有内容（出血/其它面/挖孔/刀线/浮层/标注/参考线）统一包在 `#bxhFocusDim`（`opacity="0.1"`），选中面由 `#bxhFocusFace` 置顶满不透明绘制真实颜色/纹理 + `#e06e1b` 细描边；`setHoverPanel()` 同步禁用聚焦态高光，小地图仍展示各面真实底色以便切换。`captureThumbPng()` / `buildPreviewPng()` 克隆前临时退出聚焦态，防止淡化污染导出。
- 图层面板以「面配色-面名」列出所有带 `color` 或 `surface` 的面，点条目选该面、点「×」清除；2D `panelFillOf()` / `#bxhFacePattern_<pid>`、3D `makeGlobalArtMaterial()`（工作台内联与 `preview3d.js` 两处）、预览弹窗 `inject-preview.js` `#bxh-face-pat-<pid>`、印刷 PDF `refPaperOps()` 按面裁切平铺必须四处同源。

## 12. 元素属性面板与预览弹窗同步草稿
- 选中浮层元素出现「元素」tab：「颜色」与「工艺」只对素材库 SVG 矢量生效；选中位图时 `#elColorSection` 与 `#elProcessWrap`（含标题和分隔线）整块隐藏，不显示禁用控件与提示，由 `app.js renderProcessUI()` 按 `isVectorFloat()` 统一切换。
- 两个入口弹出的成品台 iframe 都是构建时静态快照，必须运行时同步：`bxh:surface` 是工作台与列表页共用的消息类型。工作台点「预览」发 `postMessage({type:'bxh:surface',surface:app.surfaces,art:当前art,finish:app.finish,staticTextMigrated:...})`；`inject-common.js` 收到 `art` 后存为 `externalArt` 并派发 `pv:art`，`inject-preview.js` 用 `designFacesBySide()` 覆盖构建快照（迁移旧静态文字后抑制快照静态 `<text>` 防重影），`preview3d.js` 据 `art.floats` 重贴 3D 材质；`preview.js` 走 `applyExternalSurface` 更新 `state.paper` 并派发 `pv:surface`。列表页「预览成品台」由 `gallery.js` 生成脚本从 `/api/draft?id=<id>` 读草稿 surface（失败回退 `localStorage` `bxh_draft_<id>`），iframe `load` 后发同款消息。
- **易错点（勿回归）**：① `preview.js render2D` 的 `panelFill` 必须同时判断 `texture` 与 `image`，否则上传图片生成 pattern 却用纯色填充；② `preview3d.js` 必须动态读 `window.__TEXDATA`（不可模块加载时快照引用），3D 贴图缓存键必须带内容指纹，否则换图后沿用旧纹理。

## 13. 框选、嵌套组合与「组合」标签
- **框选**：画布空白处按住拖拽拉出橙色虚线选框 + 淡橙填充，右上角实时显示「框选 N 个」命中计数；内侧按镜像坐标对齐；拖拽全程只做 DOM 属性增量更新（`marqueeBoxGeom()` / `paintMarqueeBox()`），不重建整张 SVG；空格 + 拖拽仍是平移，轻点空白取消选择。开始新一次框选时清掉旧选区框。光标保持默认，不切换十字 / 移动态。
- **右侧「组合」标签**：多选 ≥2 个元素或选中组时，右侧 tab 行出现独立「组合」标签，取消选择后自动隐藏。
  - 「组合所选」（或 `Ctrl/Cmd+G`）成组；点击组内任意元素选中其最外层组；「拆分组」（或 `Ctrl/Cmd+Shift+G`）逐层解除嵌套，拆分后子项保留为多选。
  - 组可嵌套（与其它元素或其它组再次框选组合）；「组结构」显示嵌套层级，点击可切换选中任意一层组。
  - 整组可直接拖动、等比缩放、旋转，所有后代叶子同步变换；组拖动起点 `gtf.sx/sy` 在按下后固定，每帧用 `q - sx/sy` 计算相对起点的累计位移并施加到按下瞬间快照（**不可每帧重置起点**，否则弹回抖动）。
  - 「对齐方式」6 个按钮仅在多选 ≥2 个未组合元素时显示；**选中组时整块隐藏**（标题 + 按钮 + 分隔线）。
  - `Delete` 删除整组及后代叶子，`Esc` 清除选择。
- **数据与渲染口径**：组是 `a.floats[side]` 中的 `{kind:'group', children:[...]}` 记录，随草稿持久化；组本身不带图形，2D / 3D / PDF / 缩略图仍只渲染叶子元素，不会出现重复图形或错位。

## 14. 派生同系列（v1.1.0 轻量产品能力）
- 工作台顶栏「派生同系列」入口：以当前设计为母版，弹窗填写款式名 / 口味 / 辅助色，生成一份新设计存入本地库。
- 继承母版的正面版式、品牌与核心图形位置、主色比例与 `floats` 组合结构；替换表面辅助色与款式文案 / 主题图案；`design.json` 增可选 `series: { masterId, variant }`（老稿兼容），列表卡片显示轻量「同系列」角标。
- **不做**系列分组 UI 与母版一键同步（留待后续版本，避免与固化 / 发布口径冲突）。

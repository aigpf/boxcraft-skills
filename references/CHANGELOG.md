# 变更记录（boxcraft / 盒子工坊）

> 版本以 `SKILL.md` 的 frontmatter `version` 为准；本文件记录每次改动的原因。
> 开发中版本未发布到市场；发布时以平台通过的版本为准。

## 1.1.16（2026-12-31）
> 版本号递增；功能代码与 v1.1.15 完全一致，无行为变更。
- `SKILL.md` 版本号升至 1.1.16，完整继承 v1.1.15 及此前全部修复与复测闭环。

## 1.1.15（2026-12-31）
> 基于已交付的 v1.1.14 最终包递增版本号，用于技能市场发布与送测；功能代码与 v1.1.14 完全一致，无新增行为变更。
- **版本递增与交付整理**：`SKILL.md` 版本号升至 1.1.15；完整继承 v1.1.14 全部修复（大体积草稿压缩/串行/原子写、iOS Safari 3D 光栅化兜底、三页 favicon 404 消除、框选空指针、单面配色与返回按钮、拖拽背景放大副本、草稿提示死代码清理）与 F1/F2/F3 复测闭环。
- **运行库同步**：本地设计库运行态、草稿、缩略图与字体缓存同步入库；`.gitignore` 排除 30 秒宣传视频操作手册、截图及虚构演示设计，演示素材不进技能仓库。

## 1.1.14（2026-12-30）
> 基于已交付的 v1.1.13 送测包递增版本号；下列为本版相对 v1.1.12 的全部改动。
- **v1.1.14 全量浏览器验收与 iOS 黑屏归因闭环**：另一台电脑用 Playwright Chromium(PC) / iPhone UA / Apple WebKit(iPhone UA) 实测：安装入口、刀版与参数、画布元素、单面模式、导出与字体 5 项通过；第 6 项 iOS 3D 中，**v1.1.14 新发布的在线成品台**在 PC 与 Apple WebKit(iPhone UA) 均正常（彩色像素 13.17%，0 console error），而用户参考的旧部署链接在 WebKit 下仍整盒全黑（彩色 0.33%）。完整错误定位在 `three.module.js` 的 `texSubImage2D` / `texImage2D`：`THREE.WebGLState: SecurityError: The operation is insecure.`——旧构建把受污染的 canvas 直接上传 WebGL 纹理被 WebKit 拒绝；本版 iOS 光栅化兜底已解决，故**旧链接需用 v1.1.14 重新发布覆盖**，非本版代码缺陷。真实 iPhone Safari 仍待实机复核。
- **修复大体积草稿 POST `ERR_CONNECTION_RESET`**：重复添加大体积 AI 元素使 `artByDef` 内多个完整 base64 位图堆叠至 11.4MB，连续全量 POST 导致连接被重置。现 `saveDraft()` 落盘前用 `compactDraftImages()` 对 ≥300KB 的位图 data URI 做一次性去重 + 最大边 1200 / WebP 0.86 压缩（结果缓存，schema 仍为 data URI，agent 读 `draft.json` 无感；暴露 `window.__BXH_DRAFT_COMPACT__` 供自检）；保存串行排队，在途时不并发发新 POST，失败提示明确区分「服务连接中断」而非误报「服务未启动」。服务端 `/api/draft` 增加同 id 串行队列与 `writeJsonAtomic()`（`.tmp` + `renameSync`），避免并发踩踏与半截文件。实测 13.7MB 随机 PNG 压到 3.1MB WebP 且同源去重生效，3×4.2MB 并发 POST 全部 200、草稿完整、无 `.tmp` 残留。
- **v1.1.14 复测闭环与死代码清理**：另一台电脑覆盖安装复测（SHA `43bcb789…`）：F2 连续 4 次添加大体积 AI 位图，POST `/api/draft` 全 200、`ERR_CONNECTION_RESET` 0、草稿 JSON 完整无 `.tmp`、44 处图片 data URI 最大 133,378B 且全部压缩为 webp；F3 三页 `/favicon.ico` 请求 0；F1 用 v1.1.14 重新发布的成品台在 PC Chrome 与 Apple WebKit(iPhone 17.5 UA) 均 0 SecurityError、彩色 21.42%，旧参考链接确认为未重新发布的旧构建（`IS_IOS=0`）。据此清理 `app.js` 中 v1.1.0 删除「草稿已保存」提示后遗留的死代码（`draftTip` / `updateDraftTip()` / `clock()`），功能链路不变；真实 iPhone Safari 仍待实机复核。
- **消除预览页与「我的设计」页 favicon 404**：`preview.html`（含在线成品台构建）与 `gallery.html` 增加 `<link rel="icon" href="data:,">`，与工作台一致；实测工作台与预览页均不再请求 `/favicon.ico`，控制台 0 报错。
- **修复 iOS Safari 打开在线成品台 3D 全黑**：PC 正常、iOS 全黑的根因集中在 WebKit 的 3D 纹理链路（`data:image/svg+xml` 直入 WebGL 贴图 canvas 会局部渲染/污染、NPOT sRGB mipmap 与 half-float PMREM FBO 兼容性差）。`preview3d.js` 增加 `IS_IOS` 稳妥路径：SVG 源先在独立小 canvas 光栅化为 PNG 位图再绘制（失败则跳过该元素，保住纸底不被污染）；CanvasTexture / 纸纹贴图在 iOS 上关闭 mipmap、各向异性降为 1；iOS 不生成 PMREM 环境贴图，改用半球光+定向光；监听 `webglcontextlost` 给出刷新提示。iPhone UA + WebGL1 对照实测渲染正常、0 报错。
- **修复框选初始阶段的空指针**：`render2D()` 在未拖大选框时不输出 `.mb-label`，而 `paintMarqueeBox()` 无条件读 `label.style.display`，会在框选刚起框或参考线拖拽期间抛 `TypeError`。现 `render2D()` 始终输出 `.mb-label`（未拖大时 `display:none`），`paintMarqueeBox()` 同步判空。
- **单面返回按钮位置收敛 + 修复单面颜色改不动**：`#faceModeBar` 从右栏最顶部（含「仅作用于 X面」提示文字）移到 `#surfaceGroup`「颜色 / 背景」标题上方，且只保留「返回全部面」按钮；同时修复上一轮 `!d.floatId` 隔离引入的回归——`rebuildPanelDecos()` 的 `Object.assign(d, f)` 把浮层 `floatId` 与 `color` 写进了面 deco，导致 `activeSurface()` / `panelFillOf()` 的面级颜色判定被挡住（颜色改不动，而走 `d.surface` 的纹理仍可改）。现合并浮层后强制 `delete d.floatId` 并恢复面级 `d.color`，`setSurface()` 选面分支同步清除残留 `floatId`，旧草稿加载时也清理面 deco 上的 `floatId`；`#faceModeBar button` 调为通栏加宽、文字居中显示。
- **修复拖拽元素时背景出现放大副本**：`BoxSurfaces.faceSurface()` 原兜底只要 `deco.mode || deco.texture || deco.dataSrc` 非空就把整个 deco 当作单面 surface；而 `rebuildPanelDecos()` 把浮层记录 `Object.assign` 进相交面 deco 时会带上浮层 `src/dataSrc` 并 `delete d.surface`，于是拖拽重算面装饰时浮层原图被 `normalize()` 误判成 `{mode:'image'}`、以 150mm tile 放大平铺到相交面，表现为「背景里出现更大的同款元素跟着移动」（`currentColor` SVG 变纯黑更明显）。现将兜底收窄为必须显式带合法 `mode`（`'none'|'color'|'texture'|'image'`），面板 deco 只认 `surface` 字段；同时 `activeSurface()`、`panelFillOf()`、小地图、面图层条目与印刷 PDF 的底色读取统一排除 `d.floatId` 的浮层 deco，防止矢量浮层 `color` 污染面底色。实测 `cake-cone-4inch` 拖拽组合期间 `#stage` 面级 pattern 仅保留真实 kraft 纹理 1 个，误铺的浮层 SVG 0 个，4 个浮层正常显示。
- **单面模式隐藏尺寸/材质与表面处理 + 顶部返回按钮**：双击进入单面聚焦后，右栏**保留整体结构**（3D 预览、画布/素材/报价页签、「颜色 / 背景」等不变），只隐藏「尺寸/材质」与「表面处理」两块；「颜色 / 背景」上方 `#surfaceGroup` 内新增 `#faceModeBar`（仅「返回全部面」按钮 `#btnFaceModeExit`，无提示文字）；点击该按钮先关自定义颜色弹窗再 `selectFace(null)`，与 Esc 退出单面完全一致，两块同步恢复。原嵌在「颜色 / 背景」内的 `#faceScope` 提示行移除，状态同步统一收进 `syncFaceModeUI()`。
- **单面聚焦模式体验优化**：双击右下角区域选择进入单面模式后，原先选中面仍被 `#f6c39a` 橙色高光覆盖，导致刚设的颜色/纹理被高光盖住、无法立刻看到真实效果。现 `render2D()` 在 `app.art.sel` 生效时把出血、其它面、挖孔、刀线、浮层、标注、参考线等其余内容统一收进 `#bxhFocusDim`（`opacity="0.1"`），选中面以 `#bxhFocusFace` 置顶满不透明显示真实颜色/纹理，仅保留 `#e06e1b` 细描边指示当前面，不再叠加高光；`setHoverPanel()` 在聚焦模式也不再给任何面加高光，小地图保留可切换性且显示真实面色。`captureThumbPng()` / `buildPreviewPng()` 克隆画布前临时退出聚焦态，确保缩略图与预览 PNG 不被淡化。顺带给工作台加空 favicon 消除 `/favicon.ico` 404 控制台噪声。实测：选中面填充为真实色/纹理、高光元素 0、其余 12 个面与全部刀线/挖孔/浮层均在 0.1 层、预览 PNG 与 PDF 导出正常、退出聚焦后 hover 高光恢复。

## 1.1.12（2026-12-30）
- **新功能：单面独立配色/纹理 + 面级色块进图层与 PDF**：右下角「区域选择」此前只响应 hover，`app.art.sel` 从未被赋值，导致其它 agent 写入 `faces[pid].color` 的面色块无法点选/编辑、也不进图层。现支持双击小地图任一面选中，右侧「颜色 / 背景」的颜色、纹理、AI纹理、上传纹理只作用于该面，并显示「仅作用于 X面 · 返回全部面」提示（Esc / 按钮可返回整侧）；单面外观存为 `faces[pid].color` 与 `faces[pid].surface`，经草稿与 `buildDesignFile()` 持久化，并在左下角图层面板以「面配色-…」条目呈现，可点选回到该面、点「×」清除。2D 画布、3D 预览（工作台内联与成品台 `preview3d.js`）、预览弹窗 2D 与印刷 PDF 全部同源渲染单面纹理；`surfaces.js` 新增 `faceSurface()` / `surfaceTileSrc()` / 可命名 `patternSvg()`，`rebuildPanelDecos()` 保留面级 `surface` 且不再向浮层扩散。顺带移除已失效的 `src/quote.js` 引用（消除 404）。

## 1.1.11（2026-12-30）
- **导出 PDF 彻底不缺字体、字体不重复下载**：在干净运行库（空 `fonts/`、包内无字体源文件）实测 5 款内置字体按需下载各 1 次、重复点击与刷新后 `/api/font-download` 仍仅 1 次、5 款 `FontFace` 全部 `loaded`、0 报错；发现原内嵌 PDF 字库仅 601 字（漏「满甜蛋糕日现烤」等高频字）会静默回退非内嵌 STSong-Light，现将 `collect_chars()` 扩充烘焙/包装高频字并收集已有设计稿文案至 719 字（`pdf-fonts.js` 562,805 B，解压总 2.82MB 仍 <3MB）；更关键的是新增 `pdfFallbackGlyph()`——内嵌字库外的任意字符由浏览器可用字体（已加载方圆体优先，否则 Noto Sans SC/系统中文）离屏渲染为 RGB+SMask 透明图像 XObject 嵌入 PDF，并同步发出「已按图像补齐」告知，不再依赖阅读器是否具备标准 CJK 字体。实测注入「龘靐齉爨」后 PDF 图像对象 +8、`/F2` 仍为 0、xref 完整，pypdfium2 渲染可见全部字形；重复导出图像数不累积。另给 `/fonts/` 静态响应加 `ETag` + `Cache-Control: public, max-age=3600`（命中返回 304），移除 `applyBundledFontFix` 对已出包文件的失效依赖，改为可选运行目录修复版。

## 1.1.10（2026-12-30）
- **技能包解压体积压到 3MB 以内**：平台校验的是解压后总大小（≤3,145,728 B），v1.1.9 解压达 3.45MB 被拒。移除包内 838,236 B 的 `templates/AlimamaFangYuanTiVF-Thin.woff2`——它只是 `scripts/gen_pdf_fonts.py` 生成已内置 `pdf-fonts.js` 的构建原料，运行态字体本就经 `font-catalog.json` 由 7107 `/api/font-download` 从 OSS（`agent-box.oss-cn-beijing.aliyuncs.com/fonts/...`）按需下载并缓存；`gen_pdf_fonts.py` 改为源文件缺失时自动从同一 OSS 取源并缓存到 `_bxh-data/_library/fonts`。实测移除后工作台 0 报错、内置目录 5 款字体完整，格式预检 0 警告、配置自检 0 提示。

## 1.1.9（2026-12-30）
- **修复参考线坐标与标尺刻度错位**：`.ruler-h` / `.ruler-v` 原先带 `left:18px` / `top:18px` 偏移且带 1px border，但 `drawRulers()` 按整个 `#stage` 宽高设置 canvas 内部像素尺寸（CSS `box-sizing:border-box` 又压缩了内容区），导致标尺相对画布右移/下移并被缩放，参考线画在正确模型坐标却与标尺读数对不上。现将标尺原点归零、与 `#stage` 严格同宽同高，border 改 `box-shadow` 避免压缩，标尺底色与刻度只在 18px 标尺带内绘制（左上角仍由 `.ruler-corner` 覆盖）。实测 `rulerH/rulerV` 的 left/top/CSS 尺寸与 `#stage` 完全一致、缓冲像素 1:1；把参考线设为 x=100 / y=100 后，标尺在对应像素处恰好出现主刻度线，像素级偏差 0；参考线拖拽实时跟随回归通过。

## 1.1.8（2026-12-29）
- **修复参考线拖拽不实时跟随鼠标**：`guideSvg()` 可见线与命中透明线分离，而 `updateDragScene()` 的 `guideDrag` 分支只更新了透明命中线 `[data-guide]`，可见线没有对应属性、坐标提示 `<g>` 也没有 `.guide-tip` 类，导致拖拽中画面纹丝不动、松手 `render2D()` 后才跳变。现给可见线加 `data-guide-vis`，拖拽帧同步更新可见线、命中线与坐标气泡（无气泡时即时创建），实测拖拽中可见线 16.891→52.972 实时跟随、气泡 `X: 53.0` 同步、松手值保持、0 报错。
- **受限来源报错文案分流**：`rejectV2()` 改短画布主提示「当前打开方式无法计算新尺寸」，完整指引留在橙色提示条（明确 7107 同源打开并联网），`size-edit.html` 对长错误只取分号前首句作画布标题；`SKILL.md` 铁律 7 补明必须交付 `http://127.0.0.1:7107/workbench.html?id=<id>` 而非本地文件路径。

## 1.1.7（2026-12-29）
- **修复「尺寸/材质弹窗一改参数就报请求失败」**：`inject-common.js` 的 `/api/v2/dieline` 与 `/api/dieline` 错版校验误把当前设计稿的构建期快照当作所有参数的真值——改尺寸后 `totalX/totalY` 与面板集合必然变化，导致合法的签名响应被判为错版，回退 `exactV2()` 又因尺寸不符失效，最终返回字符串 `v2 dieline mismatch`，`apiRequest` 显示成无信息的「请求失败」。现改为：快照的展开宽高 / 面板集合只在请求与原设计稿精确参数一致时参与校验，新参数只校验响应盒型 id、尺寸与请求一致；`rejectV2()` 与 `apiRequest` 对字符串 `error` 给出可读提示（引导通过 7107 同源打开并联网）。实测飞机盒 465×180×90 / 出血 3 / F瓦 2mm 的 `/api/v2/dieline`、`/api/dieline` 均返回 `ok:true` 精确结果，尺寸弹窗刀版正常绘制、可应用、0 报错。`SKILL.md` 铁律 1 同步明确快照校验边界。

## 1.1.6（2026-12-29）
- **彻底消除「一份可编辑 + 一份写死在 SVG」双份元素**：针对其他电脑 agent 生成的 `carrot-mailer-6pcs` 工作台截图（所有元素在画布出现两份，一份可拖拽、另一份静态烤死），封死工作台全部三条静态副本通道：① `migrateStaticTextFloats()` 改为按文案内容与固定 floatId 双重去重，只要已有同文案浮层就只清静态层、不新建；清空全部 `faces[].text` 并立即清掉已渲染的 `g[data-bxh-text]`，`inject-workbench.js` 收到 `bxh:statictextmigrated` 后永久禁用静态 SVG 文案层；② `ensureFloatStore` 单槽 deco 迁移按同源 `src` 去重（不再要求 `floatId` 缺失），避免 `faces[].art` 与 `floats` 同源时多迁一份；③ `surfaces.js` 新增 `bakedDesignInSvg()` 检测 `style.surface.dataSrc` 内 `<text>`/`<foreignObject>`（把整套设计与文字烤进平铺背景 SVG 的旧写法），命中即降级为 `mode:none` 并 toast 提醒。实测同文案静态 `text` + 同源单槽 `art` + 烤字背景 SVG 同时存在时，画布只剩 2 个标准浮层、静态文案 0、背景 pattern 0、0 报错。`SKILL.md` 铁律 8 与 `design-schema.md` 同步补禁烤字背景与 `faces[].art` 双写。

## 1.1.5（2026-12-29）
- **兼容旧式静态文字排版（解决「AI 设计的图片/文字选不中、属性栏找不到、3D 看不到」）**：部分 agent 按旧版 `design-schema.md` 把文案写进 `faces[pid].text + copy`（只读静态 SVG 排版），该层既不在 `floats` 里也不进 3D 贴图，导致工作台点不中、右侧元素/文字面板找不到、预览与 3D 均不可见。`app.js` 新增 `migrateStaticTextFloats()`：首次打开工作台时按原面板、坐标、字号、颜色、对齐与旋转把静态文字升级成带固定 `floatId` 的标准可编辑文字 `floats`，随后清空静态 `text` 数组避免重影并持久化草稿；同步派发 `bxh:statictextmigrated` 让注入层刷新文案层，工作台「预览」通过 `bxh:surface` 把 `art` 与迁移标记送入 iframe，`inject-preview.js` 抑制构建快照的静态 `<text>`，`preview3d.js` 据 `art.floats` 重贴 3D 材质。实测旧式文案自动转成 3 个可点选 / 可删除的文字浮层，预览 2D 无重影、3D 生成对应贴图材质。`SKILL.md` 铁律 8 与 `design-schema.md` 同步声明 `faces[].text` 为旧只读层、新稿必须用工作台添加 `floats`。

## 1.1.4（2026-12-29）
- **修复「元素删不掉 / 文字点不中」**：`ensureFloatStore` 迁移旧单槽 deco 时把已删除元素复活回权威数组（toast 显示「已删除元素」但元素仍在），已在单/组/框选三条删除路径加 `deletedIds` 墓碑并先清单槽残留；手写 `floats` 缺 `floatId` 自动补唯一 id 且同源单槽不再重复迁移；浮层 `<image>` 改 `pointer-events="none"`，新增 `hitFloatAtModel` 按面积最小优先做几何命中，解决大透明 PNG 矩形盖住小图片 / 文字导致点不中；画布左下角图层面板每行增「×」快捷删除。
- **非 7107 托管下字体链路打通**：`loadFontStatus` / `ensureFontDownloaded` / `ensureTextFontReady` / 字体导入与删除统一改走 `draftFetch`（同源失败回退 7107），`registerFontFace` 与 `BoxWebImage.absLibUrl` 支持 `/fonts/` 绝对化，`file://` / 内置预览面板下也能添加与显示文字。
- **硬规则补充（铁律 8）**：文字与图片只能经工作台页签添加，禁止手写 `floats` 或把文字烤进生图，并写明删除入口。

## 1.1.3（2026-12-29）
- **修复 AI 双库「看得见、点不动」**：7107 的 `serveStatic` 与 `serveImageRoute` 补齐 `Access-Control-Allow-Origin: *`（此前仅 `/api/*` 有 CORS 头），解决内置预览面板 / `file://` 打开工作台时 `fetch(url).blob()` 转 data URI 被 CORS 拦截、点击「AI纹理」「AI生图」卡片无反应的问题。`app.js` 统一 `libImageSrc()` 供四条图片加载链路使用，受限来源失败时退回绝对 URL 并给出 toast 提示；AI 页签直接显示条目数量（`AI纹理 1`、`AI生图 5`），「AI生图」点击贴到刀版后自动切到右侧「元素」页签；`references/workbench-rules.md` 同步更正非 7107 托管下的 CORS 与双库口径。

## 1.1.2（2026-12-29）
- **修复 `/api/v2/dieline` 抽样导致的出血错版**：受限来源（`file://`、`Origin: null`）对该接口也返回 HTTP 200 的随机别款盒型抽样，其 `faces`（出血轮廓）与 `fold`（3D 折角）被写入 `_bleedFaces` / `_v2fold`，造成主刀版与填色正确但外侧多出一圈错位轮廓。`inject-common.js` 新增该接口拦截，校验盒型 id / 尺寸 / 展开宽高 / 面集合，命中抽样即改由已校验的精确面板轮廓合成同源 `faces` 且不注入抽样折角；`SKILL.md` 铁律 1 同步补明三个计算接口的抽样校验口径。

## 1.1.1（2026-12-29）
- **交付口径收敛（铁律 7）**：设计完成 / 改稿 / 重建后默认只交付 `workbench.html`，结果呈现只传这一个 HTML，不再同时给出 `design.json`、`preview.html`、图片或脚本；`preview.html` 仅在明确发布联网成品台时用于静态站点发布。
- **错版兜底加固**：`inject-common.js` 对 `/api/dieline` 从只校验 L/W/H/t 扩展为同时校验盒型 id 与面板 id 集合，命中同尺寸错盒型抽样即切换构建期精确快照；`/api/boxes` 改为始终以构建期全量清单覆盖同 id 的 `sampleSize/defaults`，仅补充服务端新增 id。
- **AI 双库可见可选与分层归档**：`draftFetch` 在非 7107 托管打开时自动回退 `http://127.0.0.1:7107`，`BoxWebImage` 把 `/assets|/textures|/ai-assets|/ai-textures/...` 改写成带 7107 源的绝对地址（含 localStorage 旧缓存规范化），`file://` 与内置预览面板下也能读到并点选 AI 纹理 / AI 生图；生图硬规则补「底纹 / 主体插画 / 装饰纹样分层生成并逐层 `ai_save.js` 归档、回复列明层名与所在页签」。

## 1.1.0（2026-12-28）
- **技能包文档重构**：`SKILL.md` 从 36KB / 165 行瘦身至约 90 行，仅保留定位、前置、六条铁律、路由、生成 / 改稿 / 发布主线与硬口径索引；硬规则按主题迁出为 `references/workbench-rules.md`（工作台与本地库）与 `references/export-rules.md`（五项导出定稿口径），新增 `references/design-playbook.md`（产品理解、5 类契合品类策略、主包装母版、各面分工、系列延展、原文保真）。
- **描述与口径对齐现网**：盒型数量由「15 种」更新为服务端全量 ready 115 款（1427 已登记），补全锥形方盒、`bk-90013715`、设计稿 ID 体系、框选与可嵌套组合、导出五项与发布二维码口径；`design-schema.md` 补 `floats` 组结构与可选 `series` 字段，`workflow.md` 同步品类策略与发布闭环。
- **轻量「派生同系列」产品能力**：工作台顶栏新增派生入口，以当前设计为母版继承版式 / 主色 / 组合结构，仅替换款式变量；`design.json` 增可选 `series: { masterId, variant }`，列表卡片显示「同系列」角标；不做系列分组 UI 与母版同步。
- **此前开发中累积改动**（按时间倒序归并如下，均属 1.1.0）：
- 选中组隐藏「对齐方式」：组合标签内选中组时整块隐藏对齐区块，框选 ≥2 个未组合元素时仍显示。修复组合拖动左右抖动（组移动起点改为按下后固定、按累计位移施加快照），光标保持默认不切换。框选拖拽新增实时动态橙色虚线选框与「框选 N 个」计数，开始新框选时清理旧选区框，仅增量更新 DOM 不重绘整张 SVG。
- 画布框选与可嵌套组合：空白处拖拽框选进入多选，右侧新增独立「组合」标签；支持组合 / 拆分组（逐层）、二层及多层嵌套、整组拖动 / 等比缩放 / 旋转 / 删除、组内点击选最外层组、组结构层级切换；组以 `{kind:'group',children}` 随草稿持久化，2D / 3D / PDF / 缩略图仍只渲染叶子元素。
- 自定义颜色首格显色与选中态、展开尺寸标注文字禁止选中（`.anno-dim`）。
- 盒型全量同步：`Bridge.headers()` 补齐浏览器同源头、`getFullMeta()` 拉全量并少量重试、12h 缓存 `box-meta-cache.json`；修复误判「锥形方盒不存在」，新增 `cake-cone-4inch` 设计。
- 顶栏设计稿 ID 体系与首帧标题：主显示设计稿 ID + 次显示盒型 ID、一键复制纯设计稿 ID；浏览器标签与首帧服务端注入完整标题；「我的设计」新增「使用AI新建设计」与「查看支持盒型」；素材 / 字体支持按住拖到画布指定位置并加提示文案。
- 导出口径定稿：无报价页；印刷 PDF RGB / CMYK 四页页序（外侧面 → 外侧面_工艺 → 内侧面 → 内侧面_工艺），仅第 1 页顶部信息栏，默认 `盒型名称-RGB.pdf` / `-CMYK.pdf`；工艺 2D / 刀版 / PDF 只改纯色，3D 用真实覆盖层 + PBR；刀版 PDF / DXF 只导外侧出血 / 切割 / 折叠，出血外轮廓与印刷同源，DXF 合并单一「刀版DXF」、R12 / AC1009 + GBK、盒子工坊 logo。
- P0 性能修复（2D 平移 / 播放、rAF 节流、缓存出血路径与小地图）与刀版 PDF / DXF 多轮视觉纠偏。
- 字体库去标题 + 自定义导入：去掉「素材 → 字体」的「基础文字」标题，网格下方新增「+ 导入新字体」按钮；点击弹窗提供字体文件（必填，woff2/woff/ttf/otf ≤20MB）、缩略图（选填，未提供时用该字体渲染 4 字预览）、字体名称（选填，默认用文件名）；7107 服务新增 `POST /api/font-import`，按文件魔数校验并落盘 `_library/fonts/`、索引写入 `fonts/custom.json`，`/api/fonts` 合并返回；导入后卡片、FontFace 注册与「文字」页签字体下拉即时可用。
- 文字页签「工艺」与操作菜单与矢量完全统一：工艺区改用与元素页签相同的分隔线 / 标题 / 工艺列表 /「+ 添加工艺」按钮，点击弹出同一套 4 格工艺弹层（清除工艺 / 烫印 / 凹凸 / UV），支持叠加、变体切换与逐条移除；文字 Canvas PNG 在应用工艺时自动包成同尺寸 SVG 复用矢量 SVG 滤镜，重绘文字保留工艺。快捷操作栏把「保存」改为与矢量一致的「翻转」，复制时一并复制工艺列表。
- 「文字」页签字体下拉限制：未下载的字体在下拉中标记为「（未下载）」并置为 `disabled` 不可选中；字体状态刷新（`/api/fonts` 轮询、下载完成）自动同步可选项，若强行通过脚本选中未下载字体则回退到当前已下载字体并提示前往「素材 → 字体」下载。
- 文字特效体系（自研配色）：「文字」页签特效改为「文字特效」下拉 + 7 格选择弹层（无 + 描边投影 / 空心描边 / 粗体描边 / 立体投影 / 渐变描边 / 双色分层），缩略图由 Canvas 按真实算法实时生成；选中后显示强度 0–100% 橙色滑块 + 数值框，以及每款 2–4 个可点击色块（复用「确认 / 取消」颜色弹窗，点确认才生效）。配色独立设计为品牌暖橙 / 墨黑 / 科技蓝 / 薄荷青 / 珊瑚色板；`float.text` 增补 `effectStrength` / `effectColors`，Canvas 栅格化后 2D / 3D / 草稿 / 导出同步。
- 修复「设置字体不生效」：原 `registerFontFace` 用 `document.fonts.check()` 判断已加载，但浏览器对未注册字体族也返回 `true`，导致 `FontFace` 从未注册；改为按 `FontFaceSet` 实际列表判断并返回加载 Promise，按需下载/切换/页面初始化均 await 字体就绪后重绘文字，草稿已有文字自动按真实字体重绘；「文字」页签字体下拉移除「默认字体」选项。另修复方圆体原 woff2 的 STAT 表越界 AxisIndex 被 Chromium OTS 拒绝的问题（内置静态实例化、全 7017 字形、去 STAT/fvar/gvar 的 819 KB 修复版拍平于 `templates/`，服务端下载后自动替换 2408604 字节坏版；相比原 2.3 MB 修复版体积降约 65%，不改字形覆盖与常规字重显示）。
- 文字元素与「文字」属性页签：点击字体卡片（按需下载完成后）在画布中间新增「双击修改文字」文字元素并默认选中，右侧自动切出「文字」一级页签（字符：字体下拉 / 字号 / B·I·U·删除线 / 对齐 / 字距行距，特效：无 / 投影 / 描边，颜色、透明度、工艺占位与底部复制 / 层级 / 保存 / 锁定 / 删除（后已统一为矢量同款工艺与操作栏）），画布双击文字弹出内联输入框改文案；文字用 Canvas 渲染透明 PNG 走浮层全链路，`float.text` 固化可编辑元数据，2D / 3D / 草稿同步。
- 字体库按需下载与角标：新增 `templates/font-catalog.json`（5 款阿里妈妈 woff2 地址，其中「阿里妈妈数黑体」）与 7107 服务 `/api/fonts`、`/api/font-download`、`/fonts/<file>`；服务端经代理隧道带 OSS 所需 Referer 下载到 `_library/fonts/`，校验 `wOF2` 魔数与长度；工作台字体卡片右上角显示「未下载 / 已下载 / 下载中 xx%」，点击未下载字体出现进度条并轮询至完成，已下载则注册 `FontFace`；点击仍不产生高亮、不写入设计稿。
- 「字体」页签位于「素材」下二级页签「矢量」之后（仅 UI + 按需下载）：一级页签为 画布 / 素材（选中元素时再加「元素」），「素材」二级页签为 矢量 / 字体 / 位图 / AI生图；「基础文字」网格每行 2 个、共 5 格，卡片下方不放字体名标题，去掉「默认字体」卡片，5 格用真实缩略图（`templates/*.png`，拍平于模板根目录、构建时内联为 data URI）：阿里妈妈方圆体 / 刀隶体 / 东方大楷 / 数黑体 / 灵动体；点选不产生高亮，不写入设计稿、不改变刀版或 3D。
- 表面工艺新增「光油」（`style.finish = 'varnish'`）：工艺下拉补齐「无效果 / 光膜 / 哑膜 / 光油」，同步扩展工作台与成品台 3D 的 `FINISH` 材质参数（光油 `metalness 0.06 / roughness 0.14 / envMapIntensity 1.15 / point 1.25`，透明亮油高光比光膜更锐利、金属感更低），并统一 `bxh-core.js` 校验、`app.js`/`preview.js`/`preview3d.js`/`inject-common.js` 白名单与技能文档。
- 图片服务全量改为单原图 + 参数化（不兼容旧版）：删除 `img_web.js`、`origUrl` 双文件与 `/orig/` 路由，新增 `scripts/img_service.js` 与 `scripts/ai_save.js`，由 `/ai-assets/<file>`、`/ai-textures/<file>` 的 `w/h/fit/q/format/raw` 白名单参数返回派生图，缓存于 `_library/_imgcache/`；Web 端默认 `?w=1920&h=1080&fit=limit`、缩略图 `?w=240&h=240&fit=cover`，无参数返回原图用于 PDF/本地导出。`inject-common.js` 提供 `BoxWebImage.ensure/webUrl/thumbUrl/origUrl/origSrc`，`library_server.js` 启动时把旧双文件迁移为单原图。
- AI 双库与生图设计：新增「AI纹理」「AI生图」页签，在线生图按纹理 / 图片归属分别入库；生成二手 Phone6 环保盒与科技感分层素材，并落到 `designs/bk-phone6-preloved`（飞机盒 160×95×30mm，350g 白卡 0.5mm）。
- 3D 内容物与播放方向：新增 `templates/content3d.js`，按 `design.json.content3d` 用 Three.js 基础几何体绘制手机 / 苹果，绑定盒底面板矩阵、折叠与展开全程跟随、不消失；屏幕与按键抬离机身 bevel 面修复破面；工作台与成品台默认折好，播放统一从合拢向展开；盒盖保持不透明原材质（曾加半透明透视副本导致顶部发灰透底，已移除并在规范中禁止）。
- 刀版与编辑体验：2D 平移/播放与成品台改 viewBox + rAF 节流，缓存出血路径与小地图，消除拖拽卡顿；尺寸 L/W/H 提示线按 `dimObstacles/pickDimCoord` 避让所有刀版线；位图隐藏不支持的颜色/工艺块；出血线与纸板厚度换位、删「基础尺寸」、表单改 `change`/`blur`/应用时提交、高级参数加红字提示；去掉自定义材质，纸板厚度严格限制在当前材质区间内。
- 固化发布规则：粘贴「发布在线预览分享」提示词（含设计 id）即视为发布指令，agent 默认先读草稿写回 design.json 固化、重新合成联网版并覆盖替换线上，返回链接 + 二维码，无需用户额外强调；设定中补充"固化"技术含义（素材本就是 base64 存 design.json，build 内联进 HTML；刀版联网取）。
- 修复两个预览弹窗的 2D/3D 不显示上传图片纹理、列表页预览不同步草稿：
  - 根因一：`preview.js` 的 `render2D` 里 `panelFill` 只判断 `mode === 'texture'`，漏了 `image`，
    导致上传图片时 pattern 生成了却被纯色填充覆盖（实测 `hasPattern:true` 但 `faceFill:#ffffff`）。
    改为 texture/image 都用 `url(#bxhSurfacePattern)`。
  - 根因二：`preview3d.js` 在模块加载时快照 `window.__TEXDATA`，而工作台传来的上传图片纹理是
    运行时才 `registerCustomImage` 注册的，快照引用拿不到；改为 `texData()` 动态读取。
    并给 3D 贴图缓存键加内容指纹，避免换图后 key 同为 `surface_custom` 仍用旧纹理。
  - 根因三：列表页「预览成品台」只打开构建时静态快照，读的是设计稿原始样式，工作台里改的
    颜色/纹理/上传图片完全带不过去。`gallery.render` 改为点预览时从 `localStorage` 读该设计
    草稿 surface，iframe `load` 后用与工作台一致的 `bxh:surface` 消息同步进去。
  - 实测：工作台上传图片→弹窗 2D 用 pattern、3D 渲染成对应色；内置纹理正常；列表页预览
    正确同步草稿的绿色 `#9ccc65`。两个入口零报错。
- 修复「我的设计」页「预览工作台」按钮点不开：根因是列表页工作台链接用了本地双击场景的
  `../_library/workbench.html?id=` 回退路径 + `target="_blank"`，面板静态服务只映射库目录、
  且拦新窗口，导致链接出界/无响应。`gallery.render` 的 `wb_href` 改为骨架优先，统一
  `workbench.html?id=<id>`（无 target，同窗口）；面板副本 `_panel_view` 也重建为与本地库同构的
  骨架 + 每设计 `data.js` + 内联预览快照。实测列表→工作台→返回闭环可用，零报错。
- 修复工作台「预览」弹窗不同步草稿颜色/纹理：成品台是构建时静态快照，现改为工作台点预览时
  通过 `postMessage({type:'bxh:surface', surface})` 把当前 surface 发给 iframe；`preview.js` 新增
  `pv:surface` 处理与 `state.externalSurface`（load 完成后再套用一次），重绘 2D；`preview3d.js`
  监听 `pv:surface` 用新 paper 重刷面/边材质，不重建几何。2D pattern 与 3D 颜色均实测同步。
- 修复工作台「我的设计」按钮无效：去掉 `target="_blank"`（面板静态环境拦截新窗口），改为
  同窗口跳转到相对路径 `我的设计.html`，实测点击后跳到列表页（3 张卡片）。
- 纹理上传改为多图网格：第一格固定是「+」上传入口，不再显示已上传图片；每上传一张就在网格里
  新起一格（`app.customSurfaces` data URI 数组），右上角有 × 删除按钮，点格子即选中该张作当前纹理。
  列表随草稿 `customSurfaces` 一起自动保存/恢复，删当前张则回退到第一张或纸张本色；设计稿自带的
  image 表面也会进列表。`.tex-cell/.tex-custom/.tex-del/.tex-hint` 样式配套。
- 图片上传加硬限制（纹理与图案两处）：只允许 JPG / PNG / WebP 场景照片，文件解码后不超过 3MB，
  且必须通过浏览器解码校验（能解析出有效尺寸）。前端 `checkUploadImage` 统一拦截，纹理上传再做
  解码预检，不合格给出明确 toast；`build.py validate` 用 `check_image_data_uri` 校验写回 design.json
  的 `faces.*.art.dataSrc` 与 `style.surface.dataSrc`（格式白名单 + base64 解码后 ≤3MB + 非空）。
  SVG / GIF / BMP 等一律拒绝，避免坏图与超大图进 2D pattern 与 3D 材质。
- 纹理库精简：实测 2×2 平铺后移除有接缝的 ocean / stripe / plaid / marble，只留 6 款可无缝平铺
  （botanical / kraft / meadow / herring / dots / geo）。纹理网格第一格改为「+」上传按钮，可选本地图片
  作为可平铺表面：`style.surface={mode:"image",dataSrc:"data:image/..."}`，走 `__TEXDATA.surface_custom`
  供 2D pattern 与 3D 材质共用；草稿、导出、成品台、构建校验均已支持 image 模式。
- 按用户要求删除画布 tab 的「生成刀版 / 保存设计稿」按钮及下方「已是最新刀版 / 草稿已保存」提示。
  影响：页面不再有参数重算与设计稿导出入口，参数改动只进本地草稿；固化改为用户文字告知
  agent 改 design.json（或 agent 读草稿写回）。SKILL.md / workflow.md 已同步删掉"点保存设计稿按钮"的说法。
- 右栏新增第三个 tab「临时」（画布 / 图形 / 临时）：画布 tab 只保留「参数设置」与
  「颜色 / 背景」，把刀版摘要（展开尺寸等）与「恢复当前盒型默认参数」按钮移入临时 tab。
  摘要/重置的 id 不变，JS 引用与 tab 切换脚本（通用 data-tab/data-pane）均无需改动。
- 画布顶部工具条精简：删除「适应」按钮（缩放栏已有适应画布图标）与「正在编辑：正面」标识；
  「标注」复选框移入左下角眼睛菜单（默认勾选）；「框选反馈」按钮移到右上角图例区，
  反馈模式冻结/退出逻辑不变。app.js 的 btnFit 监听改为空值保护，避免删节点后报错。
- 工作台新增本地草稿：颜色/纹理/贴图/参数/参考线/视图开关改动自动存 localStorage
  （按设计 id 隔离、带设计稿指纹，写回更新后旧草稿自动作废），刷新自动恢复，解决
  "改了颜色一刷新就没了"。草稿只保本次编辑、不写回 design.json。
- 右栏新增「保存设计稿」按钮：导出合并当前颜色/贴图/参数的完整 design.json（revision+1）
  交回 WorkBuddy 写回本地库，使成品台与在线发布同步；SKILL.md / workflow.md 固化此规则。
- inject-common 的 art 灌入改为仅首次执行（`_pumpedDefs`），避免草稿恢复/用户改过的贴图
  被后续刀版请求的设计稿数据覆盖。
- 修复选纯色后 2D 变红但 3D 仍是白/灰：WebGL 材质在无色贴图分支只清空了贴图、
  没有把 `paper.fill` 写进 `mat.color`；工作台与成品台的 `applyPaperToMat` 同步修正。
- 工作台右栏「纸色 / 背景」升级为「颜色 / 背景」：颜色 tab 提供 12 色预设、
  纸张本色、自定义 HEX 取色弹窗（含屏幕取色与本地记住自定义色）；纹理 tab
  提供 10 款内置可平铺 SVG 纹理。2D 面板按纹理图案填充、3D 折叠材质同步换色/换纹。
- 新增 `templates/surfaces.js` 作为工作台与成品台共用的表面定义；
  `design.json` 新增 `style.surface`（color / texture / none），
  构建校验、design-schema、`SKILL.md`、`workflow.md` 同步固化。
- 「我的设计」列表页统一到 gallery 新版模板：恢复底部三个按钮
  （预览工作台 / 预览成品台 / 发布在线预览分享）及预览、发布弹窗；
  `library.py sync/render` 不再用旧两按钮模板覆盖列表页。
- 卡片缩略图改为各设计目录下的 3D 盒型截图 `thumb.png`（内嵌为 data URI），
  不再取面板贴图；registry 的 `thumb` 字段同步改为截图。
- 本地库 `designs/<id>/preview.html` 改用 `--panel-view` 内联刀版快照，
  修复面板无外网时列表页「预览成品台」弹窗报「连接不上盒型计算服务」；
  `library.py sync` 后续生成也保持内联，对外发布仍用默认联网版。
- 固化硬设定：列表页「预览成品台」永远只看本地快照；联网成品只能走
  「发布在线预览分享」复制提示词给 agent → 发布联网版 → 返回链接/二维码。
  已写入 `SKILL.md`、`references/workflow.md` 与用户级长期记忆。
- 修复首张卡片「预览工作台」打不开：旧 registry 的 `workbench` 字段指向面板副本里的
  单设计内联工作台。`gallery.render()` 现在不再用该字段，按当前目录选骨架：
  本地库用 `workbench.html?id=<id>`，面板副本回退 `../_library/workbench.html?id=<id>`。
- 全量审计与清理：`library.py` 删除 163 行旧两按钮模板死代码，`gallery.py` 删除废弃
  `main_thumb` / `link`；`library_server.py` 删除后重建统一走 `gallery.render`；
  注册表三条路径统一回本地库；`SKILL.md` 移除曾触发审核驳回的内置技能引用写法，
  `workflow.md` 去掉 7007 兜底；`check_config.py` 新增该敏感写法检查。
  审计与配置自检均 0 问题，三按钮/弹窗/工作台链接全部实测通过。

## 1.0.3（2026-12-21）
- 建立开发护栏三件套：本地 git 仓库（改动可追溯/可回滚/tag 标记发布点）、
  `scripts/check_config.py`（关键设定全包一致性自检）、本变更记录。
- 改稿流程补第 5 步：改完设计主动重新打开用户当前查看的页面，
  保持 URL 原样、不加时间戳，不让用户手动刷新。
- 关键设定现状（自检基准）：域名 `box.qianqianquege.com`、本地端口 `7107`、
  徽标 `bxh-mark-2026`、标识 `boxcraft` / 盒子工坊 / BoxCraft、
  注册表 `~/.workbuddy/baoxiaohe-library/registry.json`、数据目录工作区同级 `_bxh-data/`。

## 1.0.2
- 修复平台审核驳回：删除 `「发布为应用」skill` 这类被识别为内置技能引用的写法，
  改为纯描述；版本号递增以越过已在平台占号的提交记录。

## 1.0.1
- 修复审核驳回：包内 `SKILL.md` 展示名由「包小盒」改为「盒子工坊」（避开同名网站的混淆风险），
  英文名定为 BoxCraft；技术目录 `baoxiaohe` 改名为 `boxcraft`。

## 1.0.0
- 首个可提交版本：飞机盒等 15 种盒型的刀版计算 + 工作态/成品态双网页 +
  服务端 bridge 签名鉴权（会话 / nonce / 徽标与 logo 链接校验 / IP 限流）。

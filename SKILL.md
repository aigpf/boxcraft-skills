---
name: boxcraft
display_name: "盒子工坊"
display_name_en: "BoxCraft"
description: "用自然语言设计包装盒并生成可预览的网页。用户说『做个装苹果的飞机盒』『设计一款天地盖礼盒』『帮我包装一下这个产品』时使用。调用服务端刀版引擎算精确刀版，按品类策略建立主包装母版，AI 生成平面图案素材，合成工作态（可框选、嵌套组合改稿）与成品态（只读分享）两个网页。支持服务端全量 ready 盒型（115 款），含飞机盒、锥形方盒、对盖盒、手提盒等。"
description_zh: "说一句话设计包装盒，生成可框选组合改稿的工作态网页和可分享的成品预览页。"
description_en: "Design packaging boxes from natural language, generating an editable workbench page with grouping and a shareable read-only preview."
examples_zh:
- "做一个装 5 个苹果的飞机盒，日式极简风格"
- "帮我设计一款天地盖礼盒，放茶叶的，要有中国风"
- "帮我出一张 300×200×100mm 飞机盒的 DXF 刀版图"
examples_en:
- "Design a mailer box for 5 apples in minimalist Japanese style"
- "Create a lid-and-base tea gift box with Chinese style"
- "I need a DXF dieline for a 300x200x100mm mailer box"
version: 1.1.16
author: "千千"
---

# AI 包装设计

## 何时用 / 怎么用 / 前置
用户想设计包装盒（选盒型、定尺寸、做视觉、看 2D/3D、导出刀版、分享成品）时用本技能。**怎么用**：一句话说清装什么 / 盒型 / 尺寸 / 风格，或基于已有设计稿直接改稿。**能交付**：工作态网页（框选、嵌套组合改稿）+ 成品态网页（只读分享链接与二维码）+ 印刷 PDF / 刀版 PDF / DXF 导出。全程维护一个 `design.json`，HTML 是派生物。

- 刀版计算服务：`https://box.qianqianquege.com`（唯一地址，需联网）；Node.js 18+（纯原生、零第三方依赖）
- 本地设计库服务 `scripts/library_server.js`（默认 `127.0.0.1:7107`）：按需启动、不配开机自启；先探活 `curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:7107/health`，200 复用，否则后台 `node scripts/library_server.js`
- 字体不进 skill 包：内置字体经 `font-catalog.json` 的 OSS 地址由 `/api/font-download` 按需下载并缓存到 `_library/fonts`；`pdf-fonts.js` 已是生成好的 PDF 内嵌子集，重建字体子集时 `scripts/gen_pdf_fonts.py` 会从同一 OSS 取源
- 生图能力（ImageGen）出平面图案素材；发布能力只用于把**平台页**发布上线
- 源码与运行数据分离：技能目录只含 `SKILL.md` + `references/` + `scripts/` + `templates/`；运行数据在同级 `_bxh-data/`（`_library/` 真相源、`_panel_view/` 面板副本、`_publish/` 发布暂存与二维码、`_build/` 合成产物）

## 九条铁律（违反必出错）
1. **刀版找服务端**：几何一律经服务端下发的 `bridge.js` 签名调 `POST /api/dieline`，**不自造 SVG 路径、不本地算盒型公式**；裸调接口 401。盒型 id 严格为 `bk-` + **8 位十六进制**（如飞机盒 `bk-b9ab70b5`），必须从服务端清单逐字复制、严禁手打漏位（如误写成 `bk-9ab70b5`）；页面一律由 `build.js` 合成并先过 `validate()` 校验，不手拼 `preview.html?box=...` 链接。服务端对 `file://`（`Origin: null`）等受限来源会在 `/api/boxes`、`/api/dieline`、`/api/v2/dieline` 一律返回随机抽样（HTTP 200，含别款出血轮廓与折角），`build.js` 合成时必须内联完整清单与精确刀版快照供页面对盒型 id、尺寸、面板/出血集合逐项校验兜底；内联快照**只校验与母版设计稿完全一致的参数请求**，改尺寸/材质时必须经同源 `http://127.0.0.1:7107/workbench.html?id=<id>` 让签名桥接拿服务端精确刀版，绝不能拿旧快照去否定新参数结果；**升级 skill 后要对已有设计重跑 `build.js` 重建 HTML**，旧 HTML 内联的是旧代码与旧快照。
2. **design.json 是唯一数据源**：改稿 = 改 JSON + 重新合成，**绝不手写/拼贴 HTML**。
3. **文字不生图且保真**：品牌名、品名、口味、规格、文案全是 JSON 字段，按原文呈现，缺失信息留位；生图只出纯图案（`no text, no letters, no words`），中文让生图画必乱码。
4. **默认延续当前盒型与母版**：没说「新建 / 换盒型 / 另做一个」时，一律在当前盒型、当前 `design.json` 上改，不新建、不切盒型；已有设计稿即母版，系列款式沿用其版式与主色。
5. **标题统一、其余不出现技能名**：顶栏主标题统一「盒子工坊-{标题}」，其余按钮、文件、反馈文本、导出名用「工作台 / 平台」与盒型名；徽标 `data-bxh-logo="bxh-mark-2026"`。
6. **3D 默认合拢、播放为打开**：默认 `foldP=1`；点播放先重置到合拢再往展开(0)播（暂停后续播），盒盖保持不透明原材质。
7. **默认只交付工作台，AI 生图必须归档可选用**：设计完成 / 改稿 / 重建后，给用户的本地页面**只交付 `workbench.html`**（本地库骨架 `workbench.html?id=<id>` 或产物目录 `workbench.html`）；结果呈现**只传这一个 HTML**，不要同时给出 `design.json`、`preview.html`、图片、脚本等其它文件，避免右侧面板出现多标签或误点只读成品台。**打开地址必须是 7107 同源的 `http://127.0.0.1:7107/workbench.html?id=<id>`**（先探活并按需启动 7107），不能把磁盘 `workbench.html` 路径直接双击或丢进内置预览面板；受限来源（`file://` / `Origin: null`）下服务端只返回抽样刀版，改尺寸/材质会报「当前打开方式无法计算新尺寸」。`preview.html` 仅在明确发布联网成品台时作为静态站点发布。每次 ImageGen 生图后先确保 7107 服务在线，再执行 `node scripts/ai_save.js --type texture|bitmap|vector --file <生成文件> [--name 分层名]`：可平铺底纹归「颜色 / 背景 → AI纹理」，图案 / 插画 / 矢量归「素材 → AI生图」；底纹、主体插画、装饰纹样分层生成、逐层归档并在回复中列出每层名称与所在页签。**未归档等于未生图，未告知分层位置等于未交付。**
8. **画布元素与文字走工作台，不手写 floats**：可编辑文字只在「素材 → 字体」点已下载字体卡片添加（双击改文案，选中后右侧「文字」页签改字号/特效/删除），图片 / 矢量只在「素材 → AI生图 / 矢量 / 位图」点卡片贴到刀版；**禁止手写 `design.json` 的 `floats` 数组或把文字烤进 AI 生图**（缺 `floatId` 或烤进位图会导致点不中、删不掉、找不到添加入口）。任一元素均可在画布点选后按 Delete，或从画布左下角图层面板点条目 / 点该行「×」直接删除。旧式 `faces[pid].text` 只是成品台只读静态排版，工作台首次打开会自动升级成可编辑文字 `floats` 并同步 3D，**且永久禁用静态文案层**；**禁止把整套元素/文字烤进背景 SVG（含 `style.surface.dataSrc`）或 `faces[].art`**（工作台会忽略烤字背景并按同源去重，避免出现「一份可编辑、一份写死在 SVG」双份元素），新写设计稿仍禁止依赖 `faces[].text`。

9. **单面配色/纹理走区域选择，不写死 SVG**：右下角「区域选择」里**双击任一已展开面**即进入单面模式，画布自动去掉选中面的橙色高光、把其余部分淡化到 10%，所见即所得；此时右栏**保留整体结构，仅隐藏「尺寸/材质」与「表面处理」**，其「颜色 / 背景」的颜色、纹理、AI纹理、上传纹理都只作用于该面，「颜色 / 背景」上方只显示一个「返回全部面」按钮（无提示文字，点击与按 Esc 一致，恢复整侧并还原被隐藏的两块），单面外观存进 `faces[pid].color` / `faces[pid].surface` 并出现在左下角图层面板「面配色-…」，可点选编辑或点「×」删除；2D、3D、预览弹窗与印刷 PDF 全部同源渲染，缩略图/预览 PNG/PDF 导出不受淡化影响。**禁止把面级色块烤进整版背景 SVG 或只写静态 SVG `<rect>`**，那样图层里找不到、点不中、导出 PDF 也会丢。

## 路由（先看用户属于哪种）
| 用户输入 | 走哪条 |
|---|---|
| 盒型 + 尺寸 + 风格齐全 | 直接走【生成流程】 |
| 只说装什么（"装 5 个苹果的盒"） | 估算内容物尺寸 → 提建议 → 确认 → 生成 |
| 只说"做个包装盒" | 一次问清盒型 / 装什么 / 尺寸或数量 / 风格 / 文案；有合理默认先给方案，别连环追问 |
| 基于已有设计稿改（"logo 放大""标题改红"） | 走【改稿流程】，只改命中字段 |
| 没说新建的加图 / 换色 / 换文案 / 贴本地图片 | **默认在当前 design.json 上改**，走【改稿流程】 |
| 同系列新款式（"再来一个抹茶味"） | 走【派生同系列】或按母版新建设计 |

## 生成流程
1. **理解产品 → 定品类策略**：明确装什么、卖给谁、在哪展示，提炼设计主题；按 `references/design-playbook.md` 判品类（食品点心 / 咖啡与茶 / 节庆礼品 / 美妆护肤外盒 / 零售礼盒），定图形切入点与各面分工。
2. **定盒型**：从全量盒型缓存（`_library/box-meta-cache.json` 或 `getFullMeta()`）取 `status === 'ready'` 清单映射到唯一 id `bk-[0-9a-f]{8}`；模糊时列候选并推荐，不擅自选。详见 `references/box-types.md`。
3. **定尺寸**：用户给制造尺寸直接用；给内容物或内尺寸则估算容积 + 2×内损（默认 ≈ t/2）换算并确认，内/外尺寸以 `/api/v2/dieline` 的 `sizeBasis` 为准。越界 422 须转达用户。
4. **调刀版**：经 bridge 调 `POST /api/dieline`，从 `data.panels[].id` 选主展示面并确认面板合法。
5. **建立母版 → 生图**：定第一眼焦点与品牌 → 品名 → 款式 → 卖点阅读顺序；生图只出平面图案，按目标面板宽高比，带固定 `style.keywords + palette`。底纹 / 主体插画 / 装饰纹样分层生成，`ai_save.js` 逐层归档到双库（`texture` →「AI纹理」，`bitmap` / `vector` →「AI生图」），命名带层名，并告知用户每层去哪个页签选用；归档与写入 `faces` 两者都要做。
6. **写 design.json**：严格按 `references/design-schema.md`（`design/v1`）。
7. **合成**：`node scripts/build.js <design.json> --out <输出目录> --api https://box.qianqianquege.com`（服务端连不上可 `--dieline` 快照离线合成，产物页仍需联网）。
8. **内容物 3D（可选）**：用户明确说了装什么，页面完成并展示后再主动问一句是否加简单内容物 3D 模型（基础几何体拼轮廓，参数固化 `content3d`）；同意才做，默认不加。
9. **本地看稿与刷新**：默认只把 `workbench.html` 作为唯一本地交付页呈现给用户（结果呈现只传这一个文件，不附带 `design.json`、`preview.html`、图片或脚本）；改稿 / 改尺寸 / 加图重新合成后，用预览工具重新打开用户当前查看的工作台 URL，**保持 URL 原样、不加时间戳**。

## 改稿与派生
- **改稿**：agent 直接读写本地 `design.json`（或用户反馈文本），只改命中字段，`meta.revision +1` → 重新合成 → 覆盖线上 → 刷新。工作台改动自动存草稿但**不写回 design.json**，需要未固化改动时读 `GET http://127.0.0.1:7107/api/draft?id=<id>`（失败回退 `localStorage` 的 `bxh_draft_<id>`）。
- **派生同系列（v1.1.0）**：工作台顶栏「派生同系列」以当前设计为母版，继承版式 / 主色 / 组合结构，仅替换款式变量，写 `series: { masterId, variant }`，新设计存入本地库；不做系列分组 UI 与母版同步。

## 发布（用户粘贴发布提示词即视为明确发布指令）
- 提示词形如「帮我生成在线成品台预览页面，设计 id：xxx，并返回分享链接地址和二维码」，含 id 即直接执行、不再反问；说「生成在线成品台预览 / 发布分享链接和二维码」同样视为发布指令。
- **发布前默认完成固化**：读草稿写回 `_library/designs/<id>/design.json`（`style.surface` / `faces` / `box.params` / `floats` 含 `processes`），`build.js` 重新合成联网版，`node scripts/library.js sync` 重建库与面板副本。这样线上版本 = 用户当前效果。
- 工作台与「我的设计」留本地不发布；只把联网版 `preview.html` 发布为静态站点，同一目录重复发布链接不变、覆盖替换；**返回在线链接 + 二维码图片**（二维码存 `_publish/`）。
- **本地预览 ≠ 联网成品（硬设定）**：列表「预览成品台」只打开本地内联快照，不代表客户 / 线上效果；要看联网成品唯一路径是「发布在线预览分享」。

## 硬口径索引（按需只读需要的那一份，不要一次全读）
- `@references/design-playbook.md`：产品理解、5 类品类策略、母版、各面分工、系列延展、原文保真
- `@references/workbench-rules.md`：草稿与固化、设计库与删除、素材/纹理/AI 双库、参数化图片、尺寸弹窗、表面工艺、字体文字、框选嵌套组合、派生同系列
- `@references/export-rules.md`：五项导出、印刷 PDF 页序与命名、刀版 PDF/DXF、工艺 2D vs 3D
- `@references/box-types.md`：全量盒型同步口径、唯一 id 与映射、尺寸约定
- `@references/design-schema.md`：`design/v1` 字段规格、`floats` 组结构、`series`、校验规则
- `@references/workflow.md`：三场景决策、生成 / 改稿 / 生图约束 / 发布闭环 / 失败兜底

## 开发护栏
- 本地 git 可回滚，`git tag vX.Y.Z` 标记发布点；版本在发布时递增并记入 `references/CHANGELOG.md`。
- 关键设定集中：域名 `box.qianqianquege.com`、端口 `7107`、徽标 `bxh-mark-2026`、标识 `boxcraft` / 盒子工坊 / BoxCraft、注册表目录 `baoxiaohe-library`。改任一个都要全包同步，跑 `node scripts/check_config.js` 验证。
- 发布前在工作区根目录跑 `python skill_preflight.py boxcraft`，并在包内跑 `node scripts/check_config.js` 双检；骨架核心（app.js / preview3d.js / textures.js）为锁死层，不要改折叠数学；服务端 `box-calc-engine` 为独立仓库，改服务端逻辑要单独提交并核对本文档。

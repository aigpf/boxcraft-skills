# 盒子工坊（BoxCraft）· AI 包装设计技能

[English](README_EN.md) | 中文

> 版本：`1.1.16` · 入口：`SKILL.md` · 适用对象：具备文件读写、脚本执行与浏览器/网页交付能力的通用 AI Agent
> 官网：[https://box.qianqianquege.com/](https://box.qianqianquege.com/) · 联系作者：[wugemianfei@163.com](mailto:wugemianfei@163.com)

**已支持 115 款盒型（官网「支持盒型」页）**
![支持盒型一览](docs/screenshots/00-supported-box-types.png)

## 1. 这个技能做什么

**一句话**：用户用自然语言说清「装什么、什么盒型、什么尺寸、什么风格」，本技能调用服务端精确刀版引擎算出展开刀版，生成平面图案素材，产出一张可框选、可组合、可单面改色、可 2D/3D 预览并直接导出印刷文件的交互式工作台网页。

### 解决的痛点
| 传统方式 | 本技能 |
|---|---|
| 手画展开刀版，折线 / 出血 / 咬口易错，改一次尺寸重算一次 | 服务端秒级算出精确刀版，改 L/W/H 自动重算，尺寸标注线不压任何刀版线 |
| AI 出图 → 矢量软件排版 → 3D 软件看效果，多软件来回倒 | 刀版、图案、配色、3D、预览在同一工作台同源渲染 |
| AI 生图带错字、图案写死不可改 | 品牌名 / 品名 / 文案走独立可编辑文字浮层（双击改字）；AI 只出纯图案并分层归档 |
| 想只改一个面却覆盖整盒 | 单面聚焦模式，颜色与纹理只作用于选中面，其余淡化 10% |
| 元素多了难移动、难管理 | 框选 + 嵌套组合，左下角图层面板点选 / 一键清除 |
| DXF 分层、CMYK 印刷 PDF、字体缺字门槛高 | 一键导出印刷 PDF（CMYK/RGB）、刀版 PDF、分层 DXF、预览 PNG |

### 适用场景
电商 / 新消费新品打样；食品点心、茶咖、节庆礼盒、美妆护肤外盒；同系列多口味派生；给客户或产线看 2D/3D 与折叠成型；直接导出生产用模切刀版与印刷文件。

- 服务端 ready 盒型：**115 款**（飞机盒、锥形方盒、对盖盒、天地盖、手提盒等）
- 唯一数据源：`design.json`（`design/v1`），HTML 均为派生物

## 2. 何时触发

用户出现以下意图时使用本技能：

- 「做一个装 5 个苹果的飞机盒，日式极简风格」
- 「设计一款天地盖礼盒，放茶叶的，要有中国风」
- 「帮我出一张 300×200×100mm 飞机盒的 DXF 刀版图」
- 「把正面改成抹茶绿、加一行可编辑文字」「只改这一个面的配色」
- 「看一下 3D 折叠效果」「导出 CMYK 印刷 PDF」

用户只说「装什么」而未给盒型 / 尺寸时，先估算内容物尺寸并给出建议，确认后再生成；基于已有设计稿改稿时，**默认延续当前盒型与母版**，不新建、不切盒型。

## 3. 安装与加载

```bash
git clone https://github.com/aigpf/boxcraft-skills.git
```

### 3.1 把 Git 地址交给 Agent 自行安装（推荐）

不用自己敲命令。把下面整段提示词**直接复制粘贴到 Agent 对话输入框**（豆包、WorkBuddy、dsh 等具备文件读写与终端执行能力的 Agent 都适用），它会自动完成克隆、放置、自检与加载：

```text
请帮我安装「盒子工坊（BoxCraft）」技能，仓库地址：https://github.com/aigpf/boxcraft-skills.git

1. 用 git clone 把仓库克隆到临时目录；
2. 把仓库内容完整复制到本机的 Agent 技能目录，目录名必须保持 boxcraft（例如 WorkBuddy 为 ~/.workbuddy/skills/boxcraft；其它 Agent 按各自技能目录约定，若不确定目录先告诉我）；目录中应包含 SKILL.md、references/、scripts/、templates/、README.md、README_EN.md 与 docs/screenshots/；
3. 在技能目录执行 node scripts/check_config.js，确认结果为「一致（0 项提示）」；若报目录名不一致，说明没有放在 boxcraft 目录下，请修正位置后重试；
4. 阅读根目录 SKILL.md，按其中的执行口径加载该技能；
5. 不要修改技能源码，不要配置开机自启；完成后告诉我安装路径、自检结果和可用功能概要。
```

| Agent | 怎么把这段提示词交给它 |
|---|---|
| **豆包** | 新建对话 → 整段粘贴到输入框发送，让它自行克隆并安装到本机技能目录 |
| **WorkBuddy** | 新建对话 → 整段粘贴到输入框发送；默认技能目录 `~/.workbuddy/skills/boxcraft`，完成后它会读取 `SKILL.md` 加载技能 |
| **dsh** | 在 dsh 会话中整段粘贴发送，让它按提示词克隆仓库、放入技能目录并跑自检 |

> 若所用 Agent 无法执行终端命令，可把上面这段发给它，让它只输出逐条安装步骤，再由你在本地手动执行 `git clone` 与 `node scripts/check_config.js`。

- 作为 Agent Skill 使用时，将仓库放到技能目录（例如 `~/.workbuddy/skills/boxcraft`），由 Agent 读取根目录 `SKILL.md` 获取完整执行口径；目录名保持 `boxcraft` 可与 `scripts/check_config.js` 的目录名自检一致。
- 运行 `node scripts/check_config.js` 做设定一致性自检（0 项提示即为一致）。
- 如需使用本地设计库与工作台，按需启动本地服务（不要配开机自启）：

```bash
curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:7107/health
# 非 200 时后台启动：node scripts/library_server.js
```

## 4. 运行环境与依赖

| 项 | 要求 |
|---|---|
| Node.js | 18+（纯原生、零第三方 npm 依赖） |
| 浏览器 | 现代 Chromium / WebKit 内核，支持 WebGL 与 Canvas |
| 联网服务 | 刀版引擎 `https://box.qianqianquege.com`（**唯一地址**，几何计算必须走服务端签名接口 `/api/dieline`、`/api/v2/dieline`） |
| 字体 | 内置字体不随包分发，经 `templates/font-catalog.json` 的 OSS 地址由 `/api/font-download` 按需下载并缓存 |
| 生图 | 由宿主的 ImageGen 能力产出纯平面图案后分层归档 |

## 5. 目录结构

```
SKILL.md                 技能主口径（执行细节、九条铁律、路由与流程）
references/              设计策略、盒型映射、design/v1 schema、工作台规则、导出规则、工作流
scripts/                 刀版/合成/本地库服务/图片与字体工具/一致性自检
templates/               工作台、预览页、3D、尺寸弹窗、导出、注入脚本与样式
```

## 6. Agent 核心工作流

1. **理解产品 → 定品类策略**：明确装什么、卖给谁、在哪展示；按 `references/design-playbook.md` 判品类，定主题与各面分工。
2. **定盒型**：从服务端 ready 清单映射到唯一 id `bk-[0-9a-f]{8}`，必须从清单逐字复制；模糊时列候选并推荐。
3. **定尺寸**：用户给制造尺寸直接用；给内容物或内尺寸则估算容积 + 内损换算并确认；越界 422 须转达用户。
4. **调刀版**：经桥接调用服务端签名接口取精确刀版，确认主展示面与面板集合合法。
5. **建立母版 → 分层生图**：定品牌 → 品名 → 款式 → 卖点阅读顺序；AI 只出纯图案（`no text, no letters, no words`），底纹 / 主体插画 / 装饰纹样分层生成、逐层归档。
6. **写 `design.json`**：严格按 `references/design-schema.md`（`design/v1`）写入，所有文案按原文呈现、缺失留位。
7. **合成页面**：`node scripts/build.js <design.json> --out <输出目录> --api https://box.qianqianquege.com`，产物先过 `validate()` 校验。
8. **看稿与预览**：把工作台页交付给用户看稿；改动存草稿，需要固化时读草稿写回 `design.json` 并重新合成。

## 7. 功能与操作路径速查（与工作台一一对应）

| 功能 | 操作入口 | 关键行为 |
|---|---|---|
| 自然语言下单 | 对话输入盒型 / 尺寸 / 风格 | 默认进入工作台，精确刀版 + 标尺 + 3D + 主图案同步生成 |
| 尺寸 / 材质改参 | 顶栏「尺寸/材质」弹窗 | 改 L/W/H 自动重算刀版；长宽高标注线放在两折线空档中点，不压刀线 |
| 参考线与标尺 | 画布「＋横向 / ＋纵向参考线」 | 拖拽实时跟随，可见线、命中线与坐标气泡同步；标尺 1:1 对齐 |
| 可编辑文字 | 「素材 → 字体」点卡片 | 生成独立文字浮层，双击改字；右侧「文字」页签改字号 / 加粗 / 对齐 / 特效 |
| 素材与 AI 生图 | 「素材 → AI生图 / 矢量 / 位图」 | 点选贴到盒面，支持拖拽 / 缩放 / 旋转，3D 实时同步贴图 |
| 框选与嵌套组合 | 画布拉框 →「组合所选」 | 多个元素成组、支持嵌套，右侧「组合」页签可「拆分组」 |
| 单面聚焦 | 右下角区域选择双击任一面 | 选中面无橙色高光、其余淡化 10%；右栏仅隐藏「尺寸/材质」「表面处理」，上方通栏「返回全部面」（Esc 等价） |
| 单面配色与纹理 | 单面模式下「颜色 / 背景」 | 颜色、纹理、AI纹理、上传纹理只作用于该面，小地图同步高亮 |
| 图层管理 | 左下角图层面板 | 「面配色-…」与各浮层 / 组合并列，点选回面 / 点「×」清除 |
| 2D / 3D / 成品预览 | 顶栏「预览」→ 切「3D 立体」 | 折叠动画条（展开 → 成型），与 2D 刀版同源渲染 |
| 导出 | 顶栏「导出」菜单 | 印刷PDF CMYK / 印刷PDF RGB / 刀版PDF / 刀版DXF（切线/折线/出血分层）/ 预览PNG |

## 8. 界面截图图集

> 以下截图来自一套**完全虚构的演示设计**（抹茶纸杯蛋糕锥形方盒），仅展示操作流程与界面能力，不含任何真实会话、真实客户或真实业务数据。

**1. 自然语言下单 → 工作台**
![01 自然语言下单](docs/screenshots/01-natural-language-order.png)

**2. 尺寸 / 材质弹窗与标注线（不压刀版线）**
![02 尺寸材质弹窗与标注线](docs/screenshots/02-size-material-dialog.png)

**2b. 应用尺寸后的刀版**
![02b 尺寸应用后的刀版](docs/screenshots/02b-dieline-after-resize.png)

**3. 参考线拖拽与标尺 1:1 对齐**
![03 参考线拖拽与标尺对齐](docs/screenshots/03-guides-and-rulers.png)

**4. 添加可编辑文字（双击改字、进图层）**
![04 添加可编辑文字](docs/screenshots/04-editable-text.png)

**5. 素材与 AI 生图拖拽、3D 同步贴图**
![05 素材与AI生图拖拽](docs/screenshots/05-assets-and-ai-image.png)

**6. 框选与嵌套组合**
![06 框选与嵌套组合](docs/screenshots/06-marquee-and-grouping.png)

**7. 单面聚焦模式（其余淡化 10%、无高光）**
![07 单面聚焦模式](docs/screenshots/07-single-face-focus.png)

**8. 单面配色与纹理**
![08 单面配色与纹理](docs/screenshots/08-face-color-and-texture.png)

**9. 图层面板管理**
![09 图层面板管理](docs/screenshots/09-layer-panel.png)

**10. 2D / 3D 与成品预览（折叠动画）**
![10 3D与成品预览](docs/screenshots/10-3d-and-preview.png)

**11. 导出菜单（CMYK / RGB PDF、刀版 PDF / DXF、PNG）**
![11 导出菜单](docs/screenshots/11-export-menu.png)

**12. CMYK 印刷 PDF 导出完成**
![12 印刷PDF导出完成](docs/screenshots/12-cmyk-pdf-exported.png)

## 9. Agent 必须遵守的约束

1. **刀版找服务端**：几何一律经服务端签名接口计算，**不自造 SVG 路径、不本地算盒型公式**；裸调接口返回 401。盒型 id 严格为 `bk-` + 8 位十六进制。
2. **`design.json` 是唯一数据源**：改稿 = 改 JSON + 重新合成，绝不手写 / 拼贴 HTML。
3. **文字不生图且保真**：品牌名、品名、口味、规格、文案全是 JSON 字段按原文呈现；生图只出纯图案，中文交给文字浮层。
4. **默认延续当前盒型与母版**：未明确说「新建 / 换盒型 / 另做一个」时，在当前设计与 `design.json` 上改。
5. **画布元素与文字走工作台**：可编辑文字只在「素材 → 字体」添加，图片 / 矢量只在素材页签贴入；**禁止手写 `floats`、禁止把文字或整套元素烤进背景 SVG**。
6. **单面配色 / 纹理走区域选择**：双击小地图任一面进入单面模式，**禁止把面级色块烤进整版背景 SVG**（否则图层找不到、PDF 会丢）。
7. **3D 默认合拢**：默认 `foldP=1`；点播放先重置到合拢再向展开播，盒盖保持不透明原材质。
8. **2D / 3D / PDF 同源**：单面外观存进 `faces[pid].color` / `faces[pid].surface` 并进图层，保证缩略图、预览 PNG 与印刷 PDF 不受画布淡化影响。

详细规则见 `SKILL.md`「九条铁律」及 `references/` 对应文档。

## 10. 交付物与验收清单

- **设计稿**：`design.json`（真相源）+ 合成后的工作台网页
- **导出件**（按需）：CMYK 印刷 PDF、刀版 PDF / DXF、预览 PNG
- **验收要点**：刀版与尺寸一致、标注线不压刀线、文字可选中双击修改、AI 素材分层可拖拽、单面配色只作用于该面且进图层、2D/3D/预览/PDF 同源、字体不缺字、导出文件可打开

## 11. 官网与联系作者

- 官网（盒型工坊 · 刀版与 3D 预览服务）：[https://box.qianqianquege.com/](https://box.qianqianquege.com/)
- 联系作者：[wugemianfei@163.com](mailto:wugemianfei@163.com)

---

版本历史与修复记录见 `references/CHANGELOG.md`。

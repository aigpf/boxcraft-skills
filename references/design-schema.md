# design.json 规格（唯一数据源）

> 包装设计的核心契约。Skill 只维护这一个文件，前端两个页面（工作态 / 成品态）都从它渲染。
> 「重新设计」= 改这个文件 + 重新合成 HTML，不手写 HTML。
> 版本：`design/v1`

---

## 1. 设计原则

1. **几何不进 design.json**：刀版几何由服务端 `box-calc-engine` 的 `POST /api/dieline` 算，design.json 只存盒型 id + 参数。页面运行时经 `bridge.js` 签名联网取几何；合成时脚本调 API 仅为校验面板 id。这样刀版永远和引擎一致，不重复维护。
2. **贴合前端 art 结构**：面板贴图直接对齐前端 `app.art.byDef[defId][side][panelId]` 的字段（`color / dataSrc / aspect / cx / cy / wFrac / rot`），合成时零转换。
3. **文字不生图**：所有文案是独立字段，渲染成 SVG `<text>`，不进生图。生图只出纯图案素材。
4. **风格可锁定**：`style.keywords` + `style.palette` 是每次生图的固定约束，改稿时带上，防风格漂移。
5. **可回滚**：`meta.revision` 递增，每次改稿留痕。

---

## 2. 顶层结构

```jsonc
{
  "meta": {
    "schema": "design/v1",       // 固定
    "design_id": "apple-mailer-001",
    "title": "苹果邮寄盒",
    "created_at": "2026-12-20",
    "updated_at": "2026-12-20",
    "revision": 0                // 每次改稿 +1
  },

  "box": {
    "id": "bk-b9ab70b5",         // 服务端盒型唯一 id（bk-[0-9a-f]{8}），见 box-types.md
    "name": "飞机盒",             // 人类可读，冗余存便于展示
    "params": {                  // 基本尺寸参数，调 /api/dieline 时展开为顶层 L/W/H/t
      "L": 315, "W": 202, "H": 62, "t": 2
    },
    "dieline": null              // 合成时脚本填入的刀版 JSON 快照（可选，见 §5）
  },

  "style": {
    "keywords": ["极简", "日式", "留白"],  // 生图固定约束，防漂移
    "palette": {
      "primary": "#3E2723",
      "secondary": "#D7CCC8",
      "accent": "#FF7043",
      "paper": "kraft"           // 纸材预设名(white/wlz/kraft/qsnpz/ssnpz)；色值会被忽略
    },
    "surface": {                 // 可选：纸面外观（颜色或纹理），不改变结构纸材
      "mode": "color",           // color | texture | image | none
      "color": "#E53935"         // mode=color 时必填，合法 CSS 颜色
      // mode=texture 时改填 texture: "botanical" 等内置 6 款之一，见 templates/surfaces.js
      // mode=image 时改填 dataSrc: "data:image/png;base64,..."（自定义可平铺纸面）
    },
    "finish": "none",            // 可选：表面处理 none | gloss | matte | varnish（纯 3D 材质）
    "mood": "自然克制"
  },

  "series": {                    // 可选：同系列派生关联（v1.1.0，老稿缺省兼容）
    "masterId": "cake-cone-4inch", // 母版设计 id；母版自身可省略
    "variant": "抹茶味"            // 款式 / 口味标识
  },

  "copy": {                      // 所有文字，独立字段，绝不生图
    "brand": "山与豆",
    "title": "山与豆 · 单一产地",
    "subtitle": "ETHIOPIA",
    "body": "日晒 · 花香与莓果",
    "extra": {}                  // 自定义文字键，供 faces.text 引用
  },

  "faces": {                     // 面板设计，键 = panelId 或 panelId@side（见 §3.2）
    "lid": {                     // 简单键 = 正面（front/外表面），可省略 side 字段
      "side": "front",           // front(正面/外) | back(背面/内)，可省略
      "color": "",               // 面板底色，空则用纸张本色/整侧表面
      "surface": null,           // 可选：单面独立颜色/纹理，双击右下角区域选择的该面设置
                                 // { mode: "texture"|"image"|"color", texture: "botanical"...,
                                 //   dataSrc: "data:image/...", color: "#RRGGBB" }
                                 // 与 color 共存时纹理叠在 color 之上；2D/3D/预览/PDF 同源
      "art": {
        "dataSrc": "data:image/png;base64,...",  // 内联图片（贴图随设计稿内联）
        "src": "",               // 可选：外部 URL，dataSrc 优先
        "aspect": 1.2,           // 图宽/高比
        "cx": 0.5, "cy": 0.5,    // 中心位置（面板 bbox 归一化 0~1）
        "wFrac": 0.8,            // 图宽占面板宽度比例
        "rot": 0,                // 旋转角度
        "origName": "插画.png"    // 原文件名，仅展示
      },
      "text": [                  // 【旧版只读静态排版层】仅成品台 2D SVG 用，不可点选/删除、不进 3D；
                                  // 新稿禁止依赖，可编辑文字必须由工作台「素材 → 字体」添加进 floats。
                                  // 工作台打开旧稿时会自动把本层一次性升级成 floats 并清空本数组（按文案去重，绝不生成第二份）。
                                  // 同理禁止把整套设计/文字烤进 style.surface.dataSrc 或 faces[].art 与 floats 双写。
        { "key": "title", "cx": 0.5, "cy": 0.35, "size": 24,
          "color": "#3E2723", "anchor": "middle", "rot": 0 },
        { "key": "subtitle", "cx": 0.5, "cy": 0.6, "size": 12,
          "color": "#3E2723", "anchor": "middle", "rot": 0 }
      ]
    },
    "front": { "color": "", "art": null,
               "text": [{ "key": "brand", "cx": 0.5, "cy": 0.5, "size": 14, "color": "#3E2723" }] },
    "lid@back": { "side": "back", "color": "", "art": null, "text": [] }
    // 同一面板正反面都要设计时，背面用 panelId@back 复合键（见 §3.2）
    // 只列出有设计的面板；未列出的用纸张本色、无图案无文字
  },

  "render": {
    "view": "2d",                // 打开默认视图 2d | 3d
    "show_dimensions": true,     // 2D 是否显示尺寸标注
    "three_d_open": true         // 是否允许切 3D（CDN 联网）
  },

  "content3d": {                 // 可选：3D 预览中的简单内容物示意模型（Three.js 基础几何体）
    "enabled": true,
    "kind": "phone",             // phone | apple，见 templates/content3d.js
    "name": "iPhone 6",
    "L": 138.1, "W": 67, "H": 6.9 // 实物尺寸 mm，按盒内净尺寸自动等比适配
  },

  "floats": {                    // 可选：画布浮层元素与嵌套组，键 = front | back（与草稿 artByDef[<box.id>].floats 同构）
    "front": [
      { "floatId": "leaf-1", "basePid": "QB", "src": "data:image/png;base64,...", "dataSrc": "data:image/png;base64,...",
        "cx": 0.5, "cy": 0.5, "wFrac": 0.4, "rot": 0, "flipH": false, "flipV": false, "opacity": 1, "z": 1,
        "text": { "content": "双击修改文字", "font": "fangyuan", "size": 24, "effect": "none" }, "processes": [] },
      { "floatId": "group-1", "kind": "group", "children": ["leaf-1", "leaf-2"] }
    ],
    "back": []
  },

  "feedback": []                 // 框选反馈历史，每条见 §4
}
```

> **组结构（v1.1.0）**：`floats[side]` 中 `{kind:"group", children:[...]}` 表示组合，子项可以是叶子元素或另一个组（支持嵌套）。组本身不带图形，2D / 3D / PDF / 缩略图只渲染叶子元素；框选、对齐与右侧「组合」标签规则见 `workbench-rules.md` §13。

---

## 3. 面板 id 与正反面

### 3.1 面板 id 来自服务端，不要自造

调 `POST /api/dieline`（body `{"id":"bk-xxxxxxxx","L":..,"W":..,"H":..,"t":..}`）后，`data.panels[].id` 就是合法面板 id。以飞机盒 (`bk-b9ab70b5`) 为例（19 个面板，以实时返回为准）：

```
QB  ZCY  YCY  SS  SZY  SYY  XS  XZY  XYY  HGP
HGZY  HGYY  ZCE  YCE  ZXE  YXE  ZB  YB  HMB
```

不同盒型面板 id 不同。**Skill 必须先调 API 拿 id 清单，再决定 `faces` 里能填哪些键**，禁止照抄别的盒型。

### 3.2 side 语义（对齐前端）

| side | 含义 | 前端对应 |
|---|---|---|
| `front` | 正面 / 外表面 | `app.art.byDef[id].front` |
| `back` | 背面 / 内表面 | `app.art.byDef[id].back` |

同一个面板 id 可以有 front 和 back 两套设计（即 `faces` 里同一个 id 出现两次是不允许的——见下方约定）。

**约定**：`faces` 的键是 `panelId`，`side` 是它的字段。若同一面板正反面都要设计，用复合键 `panelId@side`（如 `"lid@front"` / `"lid@back"`）：

```jsonc
"faces": {
  "lid@front": { "side": "front", "color": "#C8A882", "art": {...}, "text": [...] },
  "lid@back":  { "side": "back",  "color": "", "art": null, "text": [] }
}
```

- 键不含 `@` → 默认 `side: "front"`
- 含 `@` → 按后缀取 side，字段里的 `side` 可省略

### 3.3 主要可视面速查（常用贴图目标）

| 盒型 | 主展示面（外） | 说明 |
|---|---|---|
| 飞机盒 `bk-b9ab70b5` | `HMB`（后面板）, `QB`（前板） | 按 `area` 取最大外露面 |
| 其他盒型 | 见 API 返回 panels | 每次以 API 为准 |

> 完整盒型清单与参数见 `box-types.md`。

---

## 4. 框选反馈格式（feedback[]）

用户框选后生成一条反馈，**线上 POST 到工作态服务 `/api/feedback`，本地降级为复制文本**。字段：

```jsonc
{
  "id": "fb-3",
  "at": "2026-12-20T20:30:00+08:00",
  "revision": 2,                    // 针对哪一版设计稿
  "target": {
    "panelId": "lid",               // 命中的面板 id
    "side": "front",                // 正反面
    "elementId": "lid@front:text:title",  // 元素级 id，见下
    "elementType": "text"           // text | art | panel
  },
  "bbox": { "x": 120, "y": 80, "w": 200, "h": 60 },  // 框选屏幕坐标
  "note": "标题换成更粗的字体",      // 用户可选填写
  "screenshot": "data:image/png;base64,..."           // 框选区域截图
}
```

### 4.1 元素 id 命名规则（元素级框选）

| 元素 | elementId 格式 | 示例 |
|---|---|---|
| 文字 | `{panelId}@{side}:text:{copyKey}` | `lid@front:text:title` |
| 图案 | `{panelId}@{side}:art` | `lid@front:art` |
| 整块面板 | `{panelId}@{side}` | `lid@front` |

命中优先级：文字 → 图案 → 面板（元素级优先，面板兜底，符合我们的决策）。

---

## 5. 刀版几何（运行时联网取，不内联）

完全联网架构下，页面**不内联刀版几何**。合成时脚本经 bridge 握手调 `POST /api/dieline` 仅用于校验面板 id；HTML 运行时由 `bridge.js` 签名后联网取回刀版与盒型清单再渲染。`design.json` 的 `box.dieline` 允许留空（null）。

**design.json 的 `box.params` 是几何的唯一真相**，几何只是服务端按参数算出的派生产物。离线构建兜底用 `--dieline` 快照，但产物页仍需联网才能显示。

---

## 6. 合成产物契约

Skill 从 design.json 合成三个 HTML；工作台与我的设计留本地，只发布平台页：

| 产物 | 基于 | 特点 | 发布 | 链接 |
|---|---|---|---|---|
| 工作台 | `workbench.html` | 可框选、注入 design.json、框选导出本地反馈 JSON / 复制文本 | 不发布，本地双击 | 自留，不对外 |
| 平台 | `preview.html` | 只读、从 design.json 渲染；顶栏不显示导出与「我的设计」按钮（导出仍在工作台进行） | 静态站点 | 公开分享 |
| 我的设计 | 卡片索引页 | 所有设计稿卡片，agent 直接读写 registry.json | 不发布，本地双击 | 自留，不对外 |

两个页面内联：素材 base64、design.json 本身、静态材质表；刀版几何与盒型清单运行时经 `bridge.js` 签名联网取（裸调被服务端 401）。所有页面统一从 `https://box.qianqianquege.com/bridge.js` 引入桥，本地 `file://` 双击与线上发布连同一服务，不再依赖本机 7007。3D 走 CDN。

---

## 7. 校验规则（脚本必须检查）

1. `meta.schema == "design/v1"`
2. `box.id` 必须能在 `POST /api/boxes` 里找到
3. `faces` 的每个键（去掉 `@side` 后）必须是当前刀版 `panels[].id` 之一
4. `faces[].text[].key` 必须在 `copy` 里存在；`faces` 键按 §3.2 解析（简单键 = 正面，`panelId@side` = 指定面），解析出的 panelId 必须合法、同一 `(panelId, side)` 不得重复
5. `color` 必须是合法 CSS 颜色。`palette.paper` 只接受纸材预设名（white/wlz/kraft/qsnpz/ssnpz）；写色值不会生效，纸材由 `box.params.t` 对应的结构材质决定（三层/五层/七层瓦楞 → 牛皮瓦楞纸，白卡 → 白卡纸）。纸面外观改用 `style.surface`：`mode=color` 时 `color` 必须合法；`mode=texture` 时 `texture` 必须是 `templates/surfaces.js` 内置 id（仅 botanical/kraft/meadow/herring/dots/geo 6 款可平铺）；`mode=image` 时 `dataSrc` 必须是 `data:image/...` 自定义图片（自动平铺）；缺省或 `mode=none` 表示纸张本色
6. `dataSrc` 必须是 `data:image/...;base64,` 开头（贴图随设计稿内联），且只接受 `image/jpeg` / `image/png` / `image/webp` 场景照片，base64 解码后 ≤3MB、内容非空；SVG / GIF / BMP 等格式或超限图片一律构建失败（`scripts/bxh-core.js` 的 `checkImageDataUri`）。工作台上传端用同一限制（`checkUploadImage` + 解码预检）
7. `cx/cy/wFrac` 在合理范围（0~1，wFrac 可 >0 但建议 ≤1）

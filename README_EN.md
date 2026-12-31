# BoxCraft (盒子工坊) · AI Packaging Design Skill

[中文](README.md) | English

> Version: `1.1.16` · Entry point: `SKILL.md` · Audience: general-purpose AI Agents with file I/O, script execution, and browser/page delivery capabilities
> Website: [https://box.qianqianquege.com/](https://box.qianqianquege.com/) · Contact author: [wugemianfei@163.com](mailto:wugemianfei@163.com)

**115 supported box types (from the "Supported Box Types" page on the official website)**
![Supported box types](docs/screenshots/00-supported-box-types.png)

## 1. What this skill does

**In one sentence**: The user describes what the box holds, its style, type, and dimensions in natural language. This skill calls a server-side precision dieline engine to compute the unfolded dieline, generates flat graphic assets, and produces an interactive workbench page where elements can be selected, grouped, recolored per face, previewed in 2D/3D, and exported for print.

### Problems it solves
| Traditional workflow | With BoxCraft |
|---|---|
| Hand-drawing unfolded dielines; fold lines, bleed, and tabs are error-prone; every size change means redrawing | Server computes exact dielines in seconds; changing L/W/H recalculates automatically, and dimension callouts never overlap dieline paths |
| Jumping between image generation, vector layout, and 3D preview tools | Dieline, artwork, colors, 3D, and preview are rendered from one source in a single workbench |
| AI-generated images contain garbled text and baked-in graphics that cannot be edited | Brand names, product names, and copy live in independent editable text layers (double-click to edit); AI generates artwork only, stored in separate layers |
| Recoloring one face overwrites the whole box | Single-face focus mode applies colors and textures only to the selected face, dimming all others to 10% |
| Many elements are hard to move and manage | Marquee selection + nested grouping; a layer panel supports selecting or clearing any entry |
| DXF layering, CMYK print PDFs, and missing font glyphs | One-click export of print PDF (CMYK/RGB), dieline PDF, layered DXF, and preview PNG |

### Typical use cases
E-commerce / new consumer product prototyping; food, tea & coffee, holiday gift, and beauty outer boxes; deriving same-series flavor variants; showing 2D/3D folding previews to clients or production teams; exporting production-ready die-cut and print files.

- **115 ready-made box types** on the server (mailer boxes, tapered square boxes, lid-and-base boxes, handle boxes, etc.)
- **Single source of truth**: `design.json` (`design/v1`); all HTML pages are derived artifacts

## 2. When to trigger

Use this skill when the user asks to:

- "Design a mailer box for 5 apples in minimalist Japanese style"
- "Create a lid-and-base tea gift box with a Chinese style"
- "Give me a DXF dieline for a 300×200×100 mm mailer box"
- "Make the front panel matcha green and add an editable text line" / "Only recolor this one face"
- "Show me the 3D folding preview" / "Export a CMYK print PDF"

If the user only says what the box holds without a box type or dimensions, estimate the content volume, propose a size, and confirm before generating. When editing an existing design, **continue the current box type and master design by default** — do not create a new one or switch box types.

## 3. Installation and loading

```bash
git clone https://github.com/aigpf/boxcraft-skills.git
```

### 3.1 Let the Agent install it for you (recommended)

You do not need to run the commands yourself. Copy the entire prompt below and **paste it into the Agent's chat input** (works with Doubao / 豆包, WorkBuddy, dsh, or any Agent that can read/write files and run terminal commands). It will clone, install, verify, and load the skill automatically:

```text
Please install the "BoxCraft" (盒子工坊) skill for me. Repository: https://github.com/aigpf/boxcraft-skills.git

1. Run git clone into a temporary directory.
2. Copy the full repository contents into my Agent skills directory, keeping the folder name exactly boxcraft (for WorkBuddy: ~/.workbuddy/skills/boxcraft; for other Agents, follow their skills-directory convention, or ask me if unsure). The folder should contain SKILL.md, references/, scripts/, templates/, README.md, README_EN.md, and docs/screenshots/.
3. Run node scripts/check_config.js inside that folder and confirm the result is consistent (0 findings). If it reports a directory-name mismatch, the folder is not named boxcraft — fix the path and retry.
4. Read SKILL.md at the root and load the skill according to its execution rules.
5. Do not modify the skill source code and do not configure auto-start. When done, report the install path, the verification result, and a short summary of available features.
```

| Agent | How to hand it this prompt |
|---|---|
| **Doubao (豆包)** | Start a new chat, paste the whole prompt, and let it clone and install the skill locally |
| **WorkBuddy** | Start a new chat, paste the whole prompt; default skills directory is `~/.workbuddy/skills/boxcraft`, and it loads `SKILL.md` after installation |
| **dsh** | Paste the whole prompt into the dsh session so it clones the repo, places it in the skills directory, and runs the check |

> If your Agent cannot run terminal commands, send it the prompt anyway to get step-by-step instructions, then run `git clone` and `node scripts/check_config.js` manually on your machine.

- To use as an Agent Skill, place the repository in your skills directory (for example `~/.workbuddy/skills/boxcraft`) and let the Agent read `SKILL.md` at the root for full execution rules. Keeping the directory name `boxcraft` ensures `scripts/check_config.js` passes its directory-name check.
- Run `node scripts/check_config.js` to verify configuration consistency (`0` findings expected).
- For the local design library and workbench, start the local server on demand (do not configure it as an auto-start service):

```bash
curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:7107/health
# If not 200, start in background: node scripts/library_server.js
```

## 4. Runtime requirements and dependencies

| Item | Requirement |
|---|---|
| Node.js | 18+ (pure native, zero third-party npm dependencies) |
| Browser | Modern Chromium / WebKit engine with WebGL and Canvas support |
| Online service | Dieline engine `https://box.qianqianquege.com` (**sole endpoint**; all geometry must go through signed `/api/dieline` and `/api/v2/dieline` calls) |
| Fonts | Bundled fonts are not shipped in the package; fetched on demand from the OSS URLs in `templates/font-catalog.json` via `/api/font-download` and cached locally |
| Image generation | Use the host Agent's ImageGen capability to produce flat artwork only, then archive it in layers |

## 5. Repository layout

```
SKILL.md                 Main execution rules (nine iron rules, routing, workflows)
references/              Design playbook, box-type mapping, design/v1 schema, workbench & export rules, workflows
scripts/                 Dieline / build / local library server / image & font utilities / config check
templates/               Workbench, preview page, 3D, size dialog, export, injection scripts and styles
docs/screenshots/        UI screenshots of a fictional demo design (13 images)
```

## 6. Core Agent workflow

1. **Understand the product → pick a category strategy**: clarify contents, audience, and display context; follow `references/design-playbook.md` to set the visual theme and per-face roles.
2. **Pick the box type**: map from the server's ready list to the unique id `bk-[0-9a-f]{8}`, copied verbatim from the list; if ambiguous, present candidates with a recommendation.
3. **Set dimensions**: use manufacturing dimensions directly when given; if given contents or inner dimensions, estimate volume plus material allowance and confirm; relay 422 out-of-range errors to the user.
4. **Fetch the dieline**: call the signed server endpoint through the bridge; confirm the main display face and panel set.
5. **Build the master → layered artwork**: establish the reading order (brand → product → variant → selling points); AI generates flat artwork only (`no text, no letters, no words`), with background / hero illustration / decorative motifs generated and archived in separate layers.
6. **Write `design.json`**: strictly follow `references/design-schema.md` (`design/v1`), preserving all copy verbatim and leaving placeholders for missing information.
7. **Build the page**: `node scripts/build.js <design.json> --out <output-dir> --api https://box.qianqianquege.com`, validated by `validate()` before delivery.
8. **Review and iterate**: deliver the workbench page for review; edits are saved as drafts, and to finalize, read the draft back into `design.json` and rebuild.

## 7. Features and UI paths (matching the workbench)

| Feature | Entry point | Behavior |
|---|---|---|
| Natural-language order | Chat input: box type / size / style | Defaults to the workbench, generating exact dieline + rulers + 3D + hero artwork together |
| Size / material edit | Top bar "尺寸/材质" dialog | Changing L/W/H recalculates the dieline; dimension callouts sit in the gap between parallel fold lines and never overlap dieline paths |
| Guides and rulers | Canvas "+ horizontal / + vertical guide" | Dragging updates the visible line, hit line, and coordinate bubble in real time; rulers align 1:1 with the canvas |
| Editable text | "素材 → 字体" font cards | Adds an independent text layer; double-click to edit; right panel "文字" tab controls size, bold, alignment, and effects |
| Assets and AI images | "素材 → AI生图 / 矢量 / 位图" | Click to place on a panel; supports drag, resize, rotate, with instant 3D texture sync |
| Marquee and nested grouping | Drag-select on canvas → "组合所选" | Groups multiple elements, supports nesting; "组合" tab offers "拆分组" (ungroup) |
| Single-face focus | Double-click any face in the bottom-right mini map | Selected face shows true colors with no orange highlight; others dim to 10%; right panel hides only "尺寸/材质" and "表面处理" and shows a full-width "返回全部面" button above "颜色 / 背景" (Esc equivalent) |
| Single-face color & texture | "颜色 / 背景" in single-face mode | Color, texture, AI texture, and uploaded texture apply only to the selected face, synced in the mini map |
| Layer panel | Bottom-left layer panel | "面配色-…" entries appear alongside floats/groups; click to jump back to a face, click "×" to remove |
| 2D / 3D / finished preview | Top bar "预览" → "3D 立体" | Folding animation bar (unfold → assembled), rendered from the same source as the 2D dieline |
| Export | Top bar "导出" menu | Print PDF CMYK / Print PDF RGB / Dieline PDF / layered Dieline DXF (cut / fold / bleed) / preview PNG |

## 8. Screenshots

> These screenshots show a **fully fictional demo design** (a matcha cupcake tapered square box) to illustrate the workflow and UI capabilities. No real chat history, customer, or business data appears in any image.

**1. Natural-language order → workbench**
![01 Natural-language order](docs/screenshots/01-natural-language-order.png)

**2. Size / material dialog with non-overlapping dimension callouts**
![02 Size and material dialog](docs/screenshots/02-size-material-dialog.png)

**2b. Dieline after applying the new size**
![02b Dieline after resize](docs/screenshots/02b-dieline-after-resize.png)

**3. Guide dragging and 1:1 ruler alignment**
![03 Guides and rulers](docs/screenshots/03-guides-and-rulers.png)

**4. Adding editable text (double-click to edit, listed in layers)**
![04 Editable text](docs/screenshots/04-editable-text.png)

**5. Placing assets and AI-generated artwork, synced to 3D**
![05 Assets and AI image](docs/screenshots/05-assets-and-ai-image.png)

**6. Marquee selection and nested grouping**
![06 Marquee and grouping](docs/screenshots/06-marquee-and-grouping.png)

**7. Single-face focus mode (others dimmed to 10%, no highlight)**
![07 Single-face focus](docs/screenshots/07-single-face-focus.png)

**8. Per-face color and texture**
![08 Face color and texture](docs/screenshots/08-face-color-and-texture.png)

**9. Layer panel management**
![09 Layer panel](docs/screenshots/09-layer-panel.png)

**10. 2D / 3D and finished preview with folding animation**
![10 3D and preview](docs/screenshots/10-3d-and-preview.png)

**11. Export menu (CMYK / RGB PDF, dieline PDF / DXF, PNG)**
![11 Export menu](docs/screenshots/11-export-menu.png)

**12. CMYK print PDF exported successfully**
![12 CMYK PDF exported](docs/screenshots/12-cmyk-pdf-exported.png)

## 9. Hard rules for Agents

1. **Get dielines from the server**: all geometry must go through signed server endpoints — **never hand-write SVG paths or compute box formulas locally**. Unauthenticated calls return 401. Box ids are strictly `bk-` + 8 hex characters.
2. **`design.json` is the single source of truth**: editing means updating JSON and rebuilding; never hand-write or patch HTML.
3. **Never bake text into images**: brand names, product names, flavors, specs, and copy are JSON fields rendered verbatim; AI generates artwork only.
4. **Continue the current box type and master by default**: unless the user explicitly says "new", "switch box type", or "make another one", edit the current `design.json`.
5. **Add canvas elements and text through the workbench**: text only via "素材 → 字体", images/vectors only via asset tabs; **never hand-write the `floats` array or bake text / whole element sets into the background SVG**.
6. **Apply per-face color/texture through single-face mode**: double-click a face in the mini map; **never bake face-level color blocks into the full-page background SVG** (otherwise they are missing from layers and from exported PDFs).
7. **3D starts folded**: default `foldP=1`; pressing play resets to folded before unfolding, and the lid remains opaque.
8. **Keep 2D / 3D / PDF in sync**: store per-face appearance in `faces[pid].color` / `faces[pid].surface` and expose it in layers, so thumbnails, preview PNGs, and print PDFs are unaffected by canvas dimming.

See the "nine iron rules" in `SKILL.md` and the corresponding documents under `references/` for full details.

## 10. Deliverables and acceptance checklist

- **Design**: `design.json` (source of truth) + the built workbench page
- **Exports** (on demand): CMYK print PDF, dieline PDF / DXF, preview PNG
- **Acceptance**: dieline matches dimensions; callouts never overlap dieline paths; text is selectable and double-click editable; AI assets are layered and draggable; per-face colors apply only to that face and appear in layers; 2D / 3D / preview / PDF are from the same source; no missing font glyphs; exported files open cleanly

## 11. Website and Contact

- Official website (BoxCraft · dieline and 3D preview service): [https://box.qianqianquege.com/](https://box.qianqianquege.com/)
- Contact author: [wugemianfei@163.com](mailto:wugemianfei@163.com)

---

Release notes and fix history: `references/CHANGELOG.md`.

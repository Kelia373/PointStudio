PointStudio — [DESIGN.md](http://DESIGN.md) (Desktop AI & CLI Agent Workbench)
1. Visual Philosophy & Anti-AI-Slop Rules
**Product Identity**: PointStudio is a precision desktop workbench (Electron + React, macOS & Windows) for multi-workspace CLI Coding Agents and structured decision mapping (**Points Board**: right-rail outline tree + fullscreen horizontal architecture tree).
**Aesthetic Direction**: Refined engineering craft inspired by OMP Studio, Raycast, and Linear — deep cool-slate matte dark surfaces and crisp porcelain light surfaces, elevated by **1px top inner rim highlights**, soft layered depth, and purposeful optical state lighting.
**Strictly Forbidden**:
No cheap SaaS hero gradients, neon cyberpunk glows, decorative 3D illustrations, or bouncy marketing cards.
No boxed chat bubbles around AI assistant responses (assistant outputs render as clean flat Markdown directly on the canvas).
No mixing file-type/accent hues with execution-status or Git-diff colors.
**Layout Archetype**: **Classic 3-Pane Desktop Workbench** (Left: Workspaces & Sessions → Center: CLI Execution & Chat Stream → Right: Points Board Outline / File Preview, with 1-click expansion to Fullscreen Architecture Tree).
2. Color System (Dual Mode × 3 Accent Palettes)
Theme mode (data-theme="dark" | "light") and accent palette (data-palette="iris" | "cobalt" | "teal") are strictly orthogonal.
2.1 Neutral Surface & Text Ladders (WCAG AA >= 4.5:1 Verified)
**Dark Mode (Default data-theme="dark") — Cool Midnight Slate**
--bg-inset: #0E1013 (Left sidebar, sunken inset rails)
--bg: #121519 (Main reading & conversation canvas)
--surface: #1A1B1F (Cards, tool blocks, composer base)
--surface-2: #222329 (Elevated controls, secondary headers, code blocks)
--surface-3: #2B2C33 (Hover fills, pressed chips, active pill tracks)
--border: rgba(255, 255, 255, 0.07) | --border-strong: rgba(255, 255, 255, 0.13) | --border-float: #46505F
Text Ramp: --text: #E7E8EB | --text-2: #A7ABB4 | --text-3: #8B909A | --text-faint: #7C828C | --glyph-faint: #676B74
**Light Mode (data-theme="light") — Crisp Porcelain**
--bg-inset: #FFFFFF (Left sidebar, clean chrome)
--bg: #FBFBFC (Main reading & conversation canvas)
--surface: #FFFFFF (Cards, tool blocks, composer base)
--surface-2: #F2F2F5 (Code blocks, muted badges)
--surface-3: #E8E8EC (Active tracks, pressed surfaces)
--border: rgba(15, 18, 25, 0.09) | --border-strong: rgba(15, 18, 25, 0.16) | --border-float: #9B958C
Text Ramp: --text: #1D2129 | --text-2: #4E5560 | --text-3: #5C636E | --text-faint: #6D7480 | --glyph-faint: #8B929D
2.2 Three Selectable Accent Palettes (data-palette)
> In Dark Mode, primary accent tones are luminous pastels; primary button foreground (--text-on-accent) MUST invert to dark #121316 for >= 6.5:1 contrast.
| Palette | Role | Dark --accent / Hover / On-Accent | Light --accent / Hover / On-Accent | Soft Fill (--accent-soft) |
| :--- | :--- | :--- | :--- | :--- |
| **iris (Default)** | 靛紫 / 丁香紫（默认主调） | #9E8CFC / #B0A2FF / #121316 | #6E56CF / #5F48C0 / #FFFFFF | Dark 14% / Light 10% |
| **cobalt** | 冰川电光蓝（冷静工程） | #64B5FF / #85C5FF / #0F141C | #2563EB / #1D4ED8 / #FFFFFF | Dark 14% / Light 10% |
| **teal** | 极光翡翠青（架构推演） | #3FD9C4 / #64E5D3 / #0D1615 | #0D9488 / #0F766E / #FFFFFF | Dark 14% / Light 10% |
2.3 Dedicated Semantic Channels (Never Shared with Accent)
**Execution Status**: Success/Running --green (#46B983 dark / #137A52 light) · Waiting/Approval --amber (#E0A23C / #8F5A05) · Error --red (#F06568 / #C0272C) · Info --blue (#5DA9E0 / #1F6BA3) · Full-Access Warning --danger-orange (#FF7A45 / #C2410C with soft glow #FFD9A8).
**Git Diff & Status**: Added #3FB950 · Modified #E3A008 · Deleted #F0616D · Renamed #4A9EFF (subtle tinted diff gutters).
**Points Board Node States**: Active Branch (--accent) · Crystallized Decision (--green check pill) · Open Question / Needs Review (--amber subtle halo) · Archived (--text-faint).
3. Independent Optical Light Layer (data-light — 4 Tiers)
Light is a purely additive layer (light.css) over the flat UI. Turning it off yields a razor-sharp flat desktop interface with zero layout shift.
**off**: Flat surfaces, crisp 1px borders only.
**soft (State Light)**:
Running status dots emit matching subtle glow.
**Composer Running Orbit (.lux-orbit)**: While CLI Agent executes, a smooth 1.5px conic-gradient light beam (--accent → --blue) orbits the composer perimeter (pure GPU masked rotation, zero repaint) paired with soft outer --lux-halo.
**Awaiting Approval Halo**: When waiting for user plan approval or confirmation, composer halo shifts to --amber breathing gently at 1400ms.
**standard (Material Light — Recommended Default)**:
Floating menus, modals, approval cards, and elevated cards gain a 1px top inner rim (inset 0 1px 0 rgba(255,255,255,0.065) dark / rgba(255,255,255,0.9) light) + dual-tier soft elevation shadow + subtle dark accent glow spill.
**vivid (Ambient + Pointer Spotlight)**:
Ultra-subtle slow-drifting radial ambient field (9% dark / 5% light, 18s drift, paused when idle).
Single-node pointer spotlight (260px radial gradient) on sidebar/dashboard cards only — explicitly disabled inside conversation text streams.
4. Motion System & Theme Reveal
**Theme Switch Reveal**: Switching Light ↔ Dark uses document.startViewTransition expanding a radial circle with a 72px feathered rim from the clicked toggle's (x, y) coordinates (or window center on shortcut) over 480ms (cubic-bezier(0.38, 0, 0.08, 1)).
**6-Tier Duration Ladder** (leave is always 1 step faster than arrive):
80ms tactile press · 120ms hover/popover · 180ms toggle/chevron/inline reveal · 250ms panel/card resize · 320ms page/tab arrive · 480ms hero morph & theme reveal.
**Spatial Grammar**:
Depth (modals, drawers, fullscreen Points Board) travels vertically (4px–12px).
Siblings (right-panel tabs, sessions, settings pages) slide horizontally (16px in, 8px out).
Anchored menus/tooltips scale gently (0.97 → 1) from their anchor without travelling.
Animate opacity, translate, scale, rotate only; full prefers-reduced-motion zero-duration fallback.
5. Typography, Radii & Density
**Font Families**: Clean system/open-source sans (Inter / Noto Sans SC / PingFang SC / Segoe UI) + crisp coding mono (JetBrains Mono / Cascadia Code), customizable via Settings with built-in SIL OFL-1.1 open-source fonts.
**Type Scale (~1.17× ladder)**: 11px metadata/timestamps · 12px UI chrome/tree/badges · 14px card headers & body UI · 15–16px conversation prose · 18px panel headings · 22px empty-state greetings.
**Soft Nested Radii**: 6px inline chips & tree rows · 9px buttons & CLI tool cards · 12px panels, approval cards & popovers · 16px composer, modals & command palette · 999px status pills.
**Density Scale (data-density)**: compact (0.85×) · default (1×) · cozy (1.15×) scaling padding/gaps while keeping typography fixed.
6. Classic 3-Pane Layout & Signature Components
Top Window Chrome (42px height, unified single row)
Left: Redesigned PointStudio App Icon + Sidebar toggle + Active Workspace Pill (shows Primary repo name + +N RO attached read-only repos badge).
Center: Current Session Title + Agent Badge (locked model pill) + Branch/CLI status dot.
Right: Token/Context telemetry chip · Light/Dark circular toggle · Palette/Lux quick switcher · Right Panel toggle · Fullscreen Points Board button.
Pane 1 — Left Sidebar (260px, resizable 200–360px, --bg-inset)
Compact top actions: + 新建对话 (primary subtle tint button), Agent 管理, 全局搜索 (⌘K).
**Workspace-Grouped Session Tree**: Grouped by Primary Workspace folder; each session row shows concise title + right-aligned status pill (运行中 green pulse / 待审批 amber / 待确认 accent / timestamp). No built-in "通用助手"; unassigned sessions (if an Agent is deleted) show a clean inline banner to reassign or create an Agent.
Bottom footer: User/Settings gear + CLI runtime connection status indicator.
Pane 2 — Center CLI Execution & Chat Stage (flex: 1, --bg)
**Message Anatomy**:
**User Message**: Clean right-aligned tinted pill/box (soft accent surface in dark/light, no avatar), supporting inline image tags [🖼 图片 #1].
**Assistant Message**: Frameless flat Markdown directly on --bg (max-width: 780px), topped with a single subtle metadata line (Agent avatar + name + locked model badge + timestamp). Thinking/reasoning block renders as a minimal borderless collapsible row.
**CLI Tool & Execution Cards (Core CLI Showcase)**:
**Read / Search Block**: Compact 1px bordered card (--surface), header with icon + file path src/main/ipc.ts:12-48 + line count + chevron, expandable syntax-highlighted snippet.
**Bash / Command Block**: Shows $ command, cwd path, live streaming mono output, exit code badge, and running pill.
**File Edit / Diff Block**: Summary row (3 个文件已更改 +124 -18) with per-file expandable unified diff preview.
**Plan Review / Approval Card**: Distinct amber-accented top bar (Plan Review), structured Markdown steps, and crisp bottom action bar (批准并执行 primary + 请求修改 / 拒绝).
**Floating Step Rail + Composer Dock (Bottom Center)**:
Directly above the composer: slim floating pill bar showing live CLI progress (第 4/7 步 · 正在运行 vitest · 3 文件变更 +86 -12) and queued follow-up drafts.
**Composer (16px radius, --surface)**:
Active running state activates .lux-orbit + .lux-halo.
Top attachment tray: #1 square image thumbnails with corner-crossing × close button, synchronized with [🖼 图片 #1] inline cursor pills (clicking either opens a full-screen dark lightbox).
Bottom toolbar: Attach image/file · @ multi-workspace file mention · / CLI slash commands · Locked Model indicator (read-only badge, clicking explains model is configured in Agent Settings) · Send / Stop button.
Pane 3 — Right Context Panel (320–420px, resizable & collapsible, --bg-inset / --surface)
Segmented Tab Header: **Points Board** (default) | **文件与变更**.
**Points Board Outline View**: Interactive hierarchical tree showing the main task trunk, forked detail sub-points, status icons (Exploring / Crystallized / Pending), and quick actions (派生细节点, 拍板回流主线, 展开全屏架构树 ⤢).
**Fullscreen Points Board Mode**: Smoothly expands over the center+right panes into an infinite horizontal architecture tree canvas with curved connectors, zoom/pan minimap, node crystallization cards, and 1-click return to the 3-pane workbench.
7. Brand Icon Redesign Brief (For Antigravity)
Replace the overly plain flat white P· glyph with a jewel-like modern desktop app icon (matching macOS Sequoia / Raycast / OMP Studio quality):
**Form**: Rounded squircle app tile with subtle dark obsidian glass depth (#151722 → #0E1016 with 1px specular top edge) AND a light porcelain variant.
**Symbol**: Geometric sculptural **P·** monogram where the vertical stem and bowl form a sleek architectural node, paired with a luminous **focal dot (·)** radiating a restrained Iris-to-Cobalt gradient glow (#9E8CFC → #5DA9FF) symbolizing "Point / Crystallized Node".
**Deliverables**:
1024×1024 High-craft App Icon (macOS .icns / Windows .ico / splash).
24×24 Simplified crisp duotone SVG for window titlebar & tray (stays sharp at 16px without muddy glow).

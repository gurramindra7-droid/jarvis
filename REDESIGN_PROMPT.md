# Master prompt — RAG 2.O visual redesign (themes, palette, 3D motion)

You are the lead front-end designer and engineer for **RAG 2.O**, a permission-aware enterprise RAG web app (React 18 + Vite + Three.js frontend in `client/`, Express API in `server/`). Your job is a **complete visual redesign**: a new colour system with **light and dark themes**, a **new 3D cinematic intro**, and **tasteful 3D motion across every page**. The product's **content, information, behaviour and data flow must not change**. Only how it looks and moves.

Work like a senior design engineer: research first, propose before building, build in stages, verify everything visually, and report clearly.

---

## 1. Non-negotiable constraints

1. **Do not change information.** Every visible label, heading, paragraph, button text, table column, empty state, error message, tooltip, route, form field and data shown stays word-for-word the same. You may only *restyle* and *re-layout* it. The single exception: the Settings page text saying the dark theme "is the only theme" becomes a real theme selector (Light / Dark / System).
2. **Do not change behaviour or security.** Leave untouched: API calls (`client/src/api/client.js`), the CSRF header, cookie auth, permissions and role checks, upload flow, citations, routing, polling and SSE streaming. No server/API changes unless strictly needed for saving the theme preference (see §4), and then only a minimal, additive change.
3. **Keep it shippable at every step.** `cd client && npm run build` must pass after each stage. The app is deployed: Vercel auto-deploys `main`. **Work on a branch (`redesign/v3`), never push to `main` without my approval.**
4. **Accessibility is required.** WCAG 2.1 AA contrast for all text and UI in *both* themes, visible focus rings, keyboard navigation intact, and full respect for reduced motion (§5).
5. **Performance budget.** Three.js stays lazy-loaded (never in the initial bundle). At most **one WebGL context alive at a time**. Cap device pixel ratio at 2, pause rendering when the tab is hidden or the canvas is off-screen, target 60 fps on a mid-range laptop and degrade gracefully on low-end/mobile. The initial JS bundle must not grow by more than ~15%.

---

## 2. Know the codebase before touching it

Read and understand these first:
- `client/src/styles.css`: the whole design system (≈670 lines). Colour tokens live in `:root` at the top and are **redefined again around line 450** ("v3 — cinematic graphite"). There are also hard-coded hex colours scattered through the file.
- `client/src/lib/appearance.js`: user appearance preferences (`motion`, `density`), applied as `data-motion` / `data-density` on `<html>`, cached in localStorage, synced to the server via `PATCH /api/settings/preferences`.
- `client/src/intro/CinematicIntro.jsx` + `intro/scene.js`: the current intro (modes: `webgl`, CSS `fallback`, `reduced`; Skip/Esc; shown once via localStorage key `rag2o.intro.v1`).
- `client/src/upload/KnowledgeStage.jsx` + `upload/knowledgeScene.js`: a second Three.js scene on the upload page.
- `client/src/layout/AppShell.jsx`, `components/ui.jsx`: the shell and shared UI primitives.
- `client/src/pages/*`: Login, Assistant, Library, Upload, Access, Insights, Audit, Settings, Vector Explorer.
- Charts / insights use `--series-*` tokens.

Run the app locally, then **screenshot every page and state (before)**: logged out, assistant with an answer and citations, library, upload with files in progress, access & members, insights, audit, settings, empty states, error states and dialogs. Keep these for the before/after report.

---

## 3. Colour direction: "positive", not "AI"

The brief: **a positive, optimistic, trustworthy palette** that does **not** look like generic AI branding.

**Banned (the "AI look"):**
- Purple/violet ↔ blue/cyan gradients, neon cyan + magenta glows, rainbow/mesh gradients, holographic shimmer.
- Glowing outlines on everything, heavy glassmorphism, gradient text on headings.
- More than one "hero" accent hue competing on the same screen.

**Required:**
- **One primary hue** that reads as positive and calm (e.g. fresh green, teal-green, or warm sunrise amber/coral as the hero colour), **one supporting accent**, and **warm or neutral greys** for surfaces. Solid colours first; any gradient must be subtle and use two adjacent hues of the same family.
- Semantic colours (success, warning, danger, info) that are distinct from the brand hue and keep their meaning in both themes.
- A chart palette (`--series-*`) that is colour-blind-safe and readable in both themes.
- Every colour is defined **once** as a CSS custom property. **No hard-coded hex values outside the token block** when you are done.

**Checkpoint 1: stop and ask me.** Present **3 palette options**. For each, give: name and mood, swatches for light and dark (background, surface, text ×3, primary, accent, semantic, chart series), contrast ratios for the key pairs, and one rendered preview screenshot (e.g. the Assistant page). Wait for my choice before continuing.

---

## 4. Light & dark themes

- Build a token system with **semantic names** (`--bg`, `--surface`, `--text`, `--primary`, `--primary-ink`, `--border`, `--focus`, `--chart-1…`) and define them per theme: `:root[data-theme="light"]` and `:root[data-theme="dark"]`. Set `color-scheme` accordingly.
- Merge the two existing `:root` blocks into one clean token section; replace scattered hex values with tokens.
- Theme preference: `light | dark | system` (default `system`, following `prefers-color-scheme` live). Add it to `lib/appearance.js` next to `motion`/`density`, applied as `data-theme` on `<html>`.
- **No flash of the wrong theme:** add a tiny inline script in `client/index.html` that sets `data-theme` from localStorage / system before React loads.
- Persisting to the server: check whether `PATCH /api/settings/preferences` accepts a `theme` key. If it does, sync it like `motion`. If it rejects unknown keys, either keep theme local-only, or make a **minimal additive** server change (allow `theme` with enum validation) and tell me exactly what you changed.
- Settings → Appearance: add the Light / Dark / System selector, matching the existing motion/density controls.
- Images, icons, shadows, focus rings, scrollbars, selection colour, code blocks, markdown in answers, tables, charts, toasts, dialogs and the 3D scenes must all look intentional in **both** themes. Shadows should be softer and lighter in the light theme; in the dark theme, use elevation via lighter surfaces, not glows.

---

## 5. Motion & 3D

**Global rules:**
- Motion should feel **calm, physical and purposeful**: ease-out curves, 150–400 ms for UI, nothing that loops in the user's peripheral vision while they read answers.
- Respect `data-motion="reduce"` and `prefers-reduced-motion`: 3D scenes become static renders or still images; UI transitions become simple fades or nothing.
- All 3D colours come from the active theme tokens (read CSS variables at runtime and update scenes when the theme changes, without reloading).

**A. New cinematic intro** (replace the concept in `intro/scene.js`, keep the behaviour of `CinematicIntro.jsx`):
- A fresh 3D concept that expresses the product idea: *documents becoming organised, secure, searchable knowledge, and only the right people get the right answers.* Examples to consider: pages/sheets drifting in and settling into an ordered structure; a lens or light that reveals only permitted pieces; a living, growing knowledge structure. Avoid sci-fi HUDs, neon particles, robot/brain imagery.
- 6–9 seconds, with clear phases: build-up → reveal of the "RAG 2.O" title → hand-off to the app.
- Light-theme and dark-theme variants (lighting, background and materials adapt).
- Keep: Skip button, Esc key, the CSS fallback mode and the reduced-motion static card. Bump the storage key to `rag2o.intro.v2` so everyone sees the new intro once.
- **Checkpoint 2: stop and ask me.** Before building it, give a short storyboard (5–7 frames, a sentence each, plus colour/lighting notes). Wait for approval.

**B. 3D motion on every page** (subtle, consistent, one shared system):
- One **shared lightweight 3D ambient layer** (a single canvas reused across routes) whose composition changes gently per page: e.g. calm layered sheets on Library, flowing particles that settle into place on Upload (reuse or replace `knowledgeScene.js`), a soft focus/lens motif on Assistant, a structured lattice on Access & Members. It must sit **behind** content at low contrast and never reduce text readability.
- **Depth in the UI:** subtle tilt/parallax on hover for cards and stat tiles (max 4–6°), layered elevation, smooth page transitions (shared-element or fade-and-rise), staggered list/table entrance, satisfying micro-interactions on buttons, toggles, uploads and citation chips.
- The answer stream in the Assistant must stay perfectly readable. No motion behind or inside the reading column while an answer is streaming.

---

## 6. Skills, MCP servers and tools

You are allowed and encouraged to **install whatever skills, MCP servers, CLIs and npm packages genuinely help**, for example:
- frontend/design skills (design systems, typography, colour, accessibility);
- a browser automation MCP (e.g. Playwright or Chrome DevTools MCP) to run the app, take screenshots in both themes, record motion, check the console and measure performance;
- accessibility/contrast checkers (e.g. axe-core), Lighthouse;
- Three.js helpers (e.g. postprocessing, GSAP or a small animation lib) **only if** they fit the performance budget.

Rules for installing:
- Use well-known, actively maintained sources (official registries, the vendor's own repo). Prefer devDependencies for tooling.
- **Ask me first** before anything that needs my accounts, API keys, payment, or access to my files outside this repository.
- Never send my source code, `.env` files or secrets to third-party services.
- Keep a list of everything you installed and why, and include it in the final report.

---

## 7. Work plan

1. **Audit:** read the files above, run the app, capture "before" screenshots, list every hard-coded colour and every animation.
2. **Palette options:** Checkpoint 1 (wait for my choice).
3. **Tokens & themes:** token system, light/dark/system, no-flash script, Settings selector. Build passes; screenshots of all pages in both themes.
4. **Components:** restyle the shell, navigation, cards, tables, forms, dialogs, toasts, citation chips, markdown, charts. No text changes.
5. **Intro storyboard:** Checkpoint 2 (wait for approval), then build the new intro.
6. **Page motion & ambient 3D:** shared canvas, per-page compositions, hover depth, transitions.
7. **QA & polish:** run the checks in §8, fix issues, write the report.

Commit after each stage with a clear message on the `redesign/v3` branch.

---

## 8. Definition of done (verify all of these yourself)

- [ ] No visible text, label or information changed (compare against the "before" screenshots; diff JSX string literals).
- [ ] Every page, dialog, empty and error state looks right in **light** and **dark** (screenshot evidence for both).
- [ ] WCAG AA contrast verified with a tool for both themes, plus visible focus states.
- [ ] Theme follows the system by default, switches live, persists, and causes no flash on reload.
- [ ] Reduced motion (OS setting **and** in-app Settings) disables 3D and heavy motion everywhere.
- [ ] No banned "AI look" patterns from §3; no hard-coded hex outside the token block.
- [ ] One WebGL context at a time; rendering pauses when hidden; no console errors; smooth on a mid-range laptop.
- [ ] Three.js still lazy-loaded; initial bundle growth ≤ ~15%; `npm run build` passes; server tests (`cd server && npm test`) still pass.
- [ ] Login, upload → indexed, ask → streamed answer with citations, access changes and settings all still work end to end.

**Final report:** what changed (by area), before/after screenshots (both themes), palette with contrast table, intro storyboard as built, performance numbers, the list of installed skills/MCPs/packages, any server change made, and anything you were unsure about.

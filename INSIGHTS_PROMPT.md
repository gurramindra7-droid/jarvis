# Master prompt: RAG 2.O "Retrieval Insights" redesign

You are a senior product designer and front-end engineer specialising in data visualisation. Redesign the **Retrieval Insights** page of RAG 2.O (React 18 + Vite, `client/`) into a polished, presentation-quality admin dashboard. It should look good enough to screenshot for a portfolio, while every number on it stays **real and traceable to the API**.

If `REDESIGN_PROMPT.md` has already been implemented, use its colour tokens, light/dark themes and motion rules. If not, build on the CSS variables already in `client/src/styles.css` and make sure the page works in both themes once they exist. Follow the same constraints: work on a branch (`redesign/insights`), never push to `main` without my approval (Vercel deploys `main` automatically).

---

## 1. Constraints

1. **Frontend only.** The data comes from `GET /api/vectors/query-stats?window=7d|30d|90d` (and `all` when no window) and `GET /api/vectors/queries` for the question log. Do not change these endpoints, the auth/CSRF code or permissions (`insights.read`, admins only). If a chart truly needs one more field (for example a previous-period total for "vs last period" deltas), **ask me first** and keep any server change minimal and additive in `server/src/routes/vectors.js`.
2. **No invented numbers.** Never show a delta, trend, target or benchmark the API doesn't provide. Every chart has an honest empty state ("No questions in this period") and a loading skeleton.
3. **Same information, better presentation.** Everything the page shows today must still be there (tiles, questions per day, latency, citations, most-cited documents, access denials, processing failures, the question log). You may add views of data the API already returns but the page doesn't show yet (see §3).
4. **Performance:** prefer hand-built SVG charts (the page already uses SVG). Add a charting library only if it is small, tree-shakeable and lazy-loaded with the page. Lighthouse performance must not drop.
5. **Accessibility:** WCAG AA contrast in both themes, every chart has a text alternative (`role="img"` + `aria-label` summary, or a visually hidden data table), tooltips work with keyboard focus as well as hover, and colours are never the only way to tell series apart (use labels, patterns or position as well).

## 2. Know the code first

- `client/src/pages/InsightsPage.jsx` (~176 lines): `Tile`, the `Volume` SVG chart, the `Bars` component, the period selector state (`win`), the layout.
- `client/src/components/QuestionLog.jsx` (~221 lines): filterable question log under the charts.
- `server/src/routes/vectors.js` → the `query-stats` route: read the exact response shape before designing. It returns:
  - `total`, `answered`, `noMatch`, `llmDeclined`, `answerFailures`
  - `feedback { up, down }`
  - `citations { avgPerAnswer, answersWithCitations, topDocuments[{ path, citations }] }`
  - `avgTopScore`, `threshold` (the minimum similarity, e.g. 0.25)
  - `latency { avgRetrievalMs, avgLlmMs, p50Ms, p95Ms }`
  - `histogram` (20 bins of top retrieval scores, 0–1 in steps of 0.05, `{ from, to, count }`), **returned but not shown on the page today**
  - `daily[{ day, total, answered }]`
  - `users[{ id, name, email, questions, answered }]`, **not visualised today**
  - `accessDenials { total, byAction[{ action, count }], recent[...] }`
  - `ingestion { failed, recentFailures[...] }`
- Run the app with real data (sign in as an admin, ask a mix of answerable and unanswerable questions as different users, give some thumbs up and down) and screenshot the current page in each period as the "before".

## 3. The page to build

A clear hierarchy that reads top to bottom as a story: **how much is it used → how well does it answer → how fast → what does it rely on → is anything wrong.**

1. **Header:** title, one-line description, a segmented period control (7 days · 30 days · 90 days · All time), and "Updated just now" with a refresh button.
2. **KPI band (6 tiles):** Questions, Answer rate, Not found in documents, Failed answers, Helpful feedback ratio, Median response time. Large tabular numbers, small labels, a tiny sparkline from `daily` where it makes sense (questions/day, answer rate/day). Tone colours only for real states (a warning only when failures > 0).
3. **Hero chart, "Questions per day":** answered vs. not answered (`daily.total − daily.answered`) as stacked columns or an area chart, a hover/focus crosshair tooltip with the date and both values, and readable date ticks for 7/30/90 days.
4. **Answer outcomes:** one horizontal 100% stacked bar or a donut with a centre total: answered · no match · LLM declined · failed, with labels and percentages.
5. **Retrieval confidence (signature chart):** the `histogram` as columns, with a vertical **threshold line** at `threshold` labelled "minimum evidence" and a marker for `avgTopScore`. Bars below the threshold in a muted tone ("not enough evidence, so the AI was not called"), above it in the primary colour. This chart explains the product's core idea visually, so make it beautiful.
6. **Speed:** a split bar showing average search time vs. answer generation time, plus p50 and p95 end-to-end markers on one scale.
7. **What answers rely on:** "Most cited documents" as ranked horizontal bars with file-type icons and truncated paths (full path in a tooltip), plus the citation stats (per answer, % with citations).
8. **Who asks:** top users from `users` (name, questions, answer rate as a small inline bar). Show emails only on hover or focus.
9. **Security & health:** access denials (total, by action, recent list with time-ago) and processing failures (count, recent list with error) as two calm cards. Calm and green when empty, clearly highlighted when not.
10. **Question log:** keep all its filters and behaviour; restyle it to match (status pills, feedback icons, score chips, hover rows, sticky header, a responsive layout that stacks into cards at phone width).

Layout: a 12-column responsive grid. KPI band full width, hero chart 8 columns + outcomes 4, confidence 7 + speed 5, documents 6 + users 6, security 6 + health 6, log full width. At tablet width the cards stack in pairs, at phone width in one column. Consistent card padding, 8-px spacing scale, one corner radius.

## 4. Visual style

- Calm, editorial and confident: generous whitespace, strong typographic hierarchy, thin gridlines, no chart borders or 3D charts, no gradients inside charts, no glowing effects, no purple/neon "AI" palette.
- One categorical palette shared by every chart (from the theme tokens: answered = primary, no match = neutral, declined = a soft secondary, failed = the danger colour), colour-blind-safe and tested in light and dark.
- Numbers: tabular figures; thousands separators; times as `850 ms` / `2.4 s`; percentages with at most one decimal.
- Tooltips: small, high-contrast, one per chart, follow the pointer or keyboard focus.

## 5. Motion

- On load or period change: numbers count up (≤ 600 ms), bars grow from the baseline, lines draw in, all staggered by ≤ 40 ms per item. Hover: gentle highlight of the hovered series, others dim.
- A subtle 3D/depth touch is allowed on the KPI tiles (slight tilt or parallax on hover, ≤ 4°) if it matches the rest of the app.
- Respect `data-motion="reduce"` / `prefers-reduced-motion`: no count-ups, no draw-ins, instant updates.
- Changing the period must not reflow the layout: keep chart sizes stable and crossfade the data.

## 6. Skills, MCP servers and tools

You may install skills, MCP servers and packages that genuinely help: a data-visualisation or design skill, a browser automation MCP (Playwright or Chrome DevTools) to screenshot the page in both themes and at 1440/768/390 px widths, an accessibility checker (axe-core), Lighthouse. Use well-known sources, prefer devDependencies, **ask me before anything that needs my accounts, keys or payment**, never send code or `.env` contents to third parties, and list everything you installed in the final report.

## 7. Checkpoint

Before building, **stop and show me** a static mockup or annotated screenshot of the new layout (desktop, light and dark) and the chart palette. Wait for my approval, then implement.

## 8. Definition of done

- [ ] Every number traces to a field in the API response; no invented deltas or targets.
- [ ] All information from the old page is still present; the histogram and users are now visualised.
- [ ] Looks right in light and dark, at 1440, 768 and 390 px (screenshots for each).
- [ ] Loading skeletons, empty states (new company, period with no questions) and error state all designed.
- [ ] Keyboard-accessible tooltips, chart text alternatives, AA contrast verified with a tool.
- [ ] Reduced motion respected; switching periods is smooth and doesn't shift the layout.
- [ ] `npm run build` passes, no console errors, no change to API/auth code (or only the approved additive change).
- [ ] Final report: before/after screenshots, what each chart shows and which field it uses, packages/skills installed.

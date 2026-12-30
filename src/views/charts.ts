/*
 * Pure SVG / HTML chart builders for the workbench dashboard.
 * Every builder derives from snapshot entries; colors come from theme CSS variables.
 */
import type { KbEntry } from "../types";
import { escapeHtml } from "./SessionSidebar";
import { emptyState } from "./icons";

export interface ChartPart {
  label: string;
  value: number;
  color: string;
}

export interface BarItem {
  label: string;
  value: number;
  display?: string;
  color?: string;
  ref?: string;
}

export interface ColumnSeries {
  name: string;
  color: string;
  values: number[];
}

const STATUS_LABEL: Record<string, string> = {
  todo: "待办",
  doing: "进行中",
  blocked: "阻塞",
  done: "已完成",
};

const SWATCH_CLASS: Record<string, string> = {
  "--wb-status-idle": "wb-swatch-idle",
  "--wb-status-doing": "wb-swatch-doing",
  "--wb-status-warn": "wb-swatch-warn",
  "--wb-status-blocked": "wb-swatch-blocked",
  "--wb-status-done": "wb-swatch-done",
  "--wb-accent": "wb-swatch-accent",
  "--wb-cat-1": "wb-swatch-cat-1",
  "--wb-cat-2": "wb-swatch-cat-2",
  "--wb-cat-3": "wb-swatch-cat-3",
  "--wb-cat-4": "wb-swatch-cat-4",
  "--wb-cat-5": "wb-swatch-cat-5",
};

/** Maps a color token to a CSS swatch class (keeps markup free of inline styles). */
export function swatchClass(color: string): string {
  return SWATCH_CLASS[color] ?? SWATCH_CLASS["--wb-accent"];
}

function clampNumber(value: number, max = 100): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(max, value));
}

/** Small progress ring with a real denominator (used for 0-100 project progress). */
export function ring(value: number, max: number, color = "--wb-accent"): string {
  const pct = Math.min(1, Math.max(0, value / Math.max(max, 1)));
  const circumference = 2 * Math.PI * 20;
  const dash = (circumference * pct).toFixed(1);
  return `<svg class="wb-ring" width="46" height="46" viewBox="0 0 48 48" aria-hidden="true">` +
    `<circle cx="24" cy="24" r="20" fill="none" stroke="var(--background-modifier-border)" stroke-width="4"/>` +
    `<circle class="wb-ring-value ${swatchClass(color)}" cx="24" cy="24" r="20" fill="none" stroke-width="4" ` +
    `stroke-linecap="round" stroke-dasharray="${dash} ${circumference.toFixed(1)}" transform="rotate(-90 24 24)"/></svg>`;
}

/** Donut chart with center total and legend rows; segments keep a 2px gap. */
export function donutChart(parts: readonly ChartPart[], label: string): string {
  const total = parts.reduce((sum, part) => sum + Math.max(0, part.value), 0);
  const radius = 48;
  const circumference = 2 * Math.PI * radius;
  const positive = parts.filter((part) => part.value > 0);
  const gap = positive.length > 1 ? 2 : 0;
  let offset = 0;
  const segments = parts.map((part) => {
    if (part.value <= 0) return "";
    const length = (circumference * part.value) / Math.max(total, 1);
    const visible = Math.max(0.5, length - gap);
    const circle = `<circle class="wb-donut-seg ${swatchClass(part.color)}" cx="64" cy="64" r="${radius}" fill="none" ` +
      `stroke-width="14" stroke-dasharray="${visible.toFixed(2)} ${(circumference - visible).toFixed(2)}" ` +
      `stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 64 64)">` +
      `<title>${escapeHtml(part.label)}：${part.value}</title></circle>`;
    offset += length;
    return circle;
  }).join("");
  const legend = parts.map((part) =>
    `<div class="wb-legend-row"><span class="wb-legend-dot ${swatchClass(part.color)}"></span>` +
    `<span class="wb-legend-name">${escapeHtml(part.label)}</span>` +
    `<span class="wb-legend-val">${part.value}</span>` +
    `<span class="wb-legend-pct">${total ? Math.round((part.value / total) * 100) : 0}%</span></div>`,
  ).join("");
  return `<div class="wb-chart-box"><div class="wb-donut-wrap">` +
    `<svg viewBox="0 0 128 128" width="128" height="128" role="img" aria-label="${escapeHtml(label)}">` +
    `<circle cx="64" cy="64" r="${radius}" fill="none" stroke="var(--background-modifier-border)" stroke-width="14"/>` +
    `${segments}</svg>` +
    `<div class="wb-donut-center" aria-hidden="true"><div class="wb-donut-num">${total}</div>` +
    `<div class="wb-donut-label">${escapeHtml(label)}</div></div></div>` +
    `<div class="wb-legend">${legend}</div></div>`;
}

/** Horizontal bar chart; labels may carry data-ref to open a record card. */
export function hBarChart(items: readonly BarItem[], unit = ""): string {
  if (items.length === 0) return emptyState("inbox", "暂无数据", "当前筛选条件下没有可展示的条目");
  const max = Math.max(1, ...items.map((item) => item.value));
  const rows = items.map((item) => {
    const name = item.ref
      ? `<button type="button" class="wb-link" data-ref="${escapeHtml(item.ref)}">${escapeHtml(item.label)}</button>`
      : escapeHtml(item.label);
    const display = escapeHtml(item.display ?? String(item.value));
    const color = item.color ?? "--wb-accent";
    return `<div class="wb-hbar-row"><span class="wb-hbar-name">${name}</span>` +
      `<span class="wb-hbar-track"><progress class="wb-progress ${swatchClass(color)}" max="${max}" ` +
      `value="${Math.max(0, item.value)}" aria-label="${escapeHtml(item.label)}：${display}${escapeHtml(unit)}"></progress></span>` +
      `<span class="wb-hbar-val">${display}${escapeHtml(unit)}</span></div>`;
  }).join("");
  return `<div class="wb-chart-bars">${rows}</div>`;
}

/** SVG stacked segments shared by the compact stacked bar and project rows. */
export function stackedSegmentSvg(parts: readonly ChartPart[], label = "构成分布"): string {
  const total = parts.reduce((sum, part) => sum + Math.max(0, part.value), 0);
  if (total <= 0) return `<svg class="wb-stack-svg" viewBox="0 0 100 12" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(label)}：暂无数据"></svg>`;
  let x = 0;
  const rects = parts.map((part) => {
    const width = (Math.max(0, part.value) / total) * 100;
    const rect = width > 0
      ? `<rect class="wb-stack-rect ${swatchClass(part.color)}" x="${x.toFixed(2)}" y="0" width="${width.toFixed(2)}" height="12" rx="1.5">` +
        `<title>${escapeHtml(part.label)}：${part.value}</title></rect>`
      : "";
    x += width;
    return rect;
  }).join("");
  return `<svg class="wb-stack-svg" viewBox="0 0 100 12" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(label)}">${rects}</svg>`;
}

/** Single stacked bar with inline legend. */
export function stackedBar(parts: readonly ChartPart[]): string {
  const total = parts.reduce((sum, part) => sum + Math.max(0, part.value), 0);
  const legend = parts.map((part) =>
    `<div class="wb-legend-row"><span class="wb-legend-dot ${swatchClass(part.color)}"></span>` +
    `<span class="wb-legend-name">${escapeHtml(part.label)}</span>` +
    `<span class="wb-legend-val">${part.value}</span></div>`,
  ).join("");
  const aria = parts.map((part) => `${part.label} ${part.value}`).join("，");
  return `<div class="wb-chart-bars"><div class="wb-stack">${stackedSegmentSvg(parts, total > 0 ? aria : "暂无数据")}</div>` +
    `<div class="wb-legend wb-legend-inline">${legend}</div></div>`;
}

/** Half-donut WIP gauge (kept for callers that prefer an arc; overview uses a linear meter). */
export function gaugeChart(value: number, max: number, label: string): string {
  const radius = 46;
  const arc = Math.PI * radius;
  const pct = Math.min(1, Math.max(0, value / Math.max(max, 1)));
  const over = value > max;
  const color = over ? "--wb-status-blocked" : "--wb-status-doing";
  return `<div class="wb-chart-box"><svg viewBox="0 0 128 80" width="128" height="80" role="img" aria-label="${escapeHtml(label)}">` +
    `<path d="M 18 64 A 46 46 0 0 1 110 64" fill="none" stroke="var(--background-modifier-border)" stroke-width="12" stroke-linecap="round"/>` +
    `<path class="wb-gauge-value-path ${swatchClass(color)}" d="M 18 64 A 46 46 0 0 1 110 64" fill="none" stroke-width="12" stroke-linecap="round" ` +
    `stroke-dasharray="${(arc * pct).toFixed(1)} ${arc.toFixed(1)}"/>` +
    `<text x="64" y="56" text-anchor="middle" class="wb-gauge-value">${value}/${max}</text>` +
    `<text x="64" y="74" text-anchor="middle" class="wb-chart-axis">${escapeHtml(label)}</text></svg>` +
    `<div class="wb-legend"><div class="wb-legend-row"><span class="wb-legend-dot wb-swatch-doing"></span>` +
    `<span class="wb-legend-name">WIP 警戒线 ${max} 条</span></div>` +
    `<div class="wb-legend-row"><span class="wb-legend-dot wb-swatch-blocked"></span>` +
    `<span class="wb-legend-name">${over ? "已超限，先收尾再开工" : "在容量范围内"}</span></div></div></div>`;
}

/** Grouped column chart for daily creation / completion counts. */
export function columnChart(days: readonly string[], series: readonly ColumnSeries[]): string {
  const W = 320;
  const H = 148;
  const L = 24;
  const R = 8;
  const T = 10;
  const B = 24;
  const plotW = W - L - R;
  const plotH = H - T - B;
  let maxV = 2;
  for (const s of series) for (const v of s.values) if (v > maxV) maxV = v;
  maxV = Math.ceil(maxV / 2) * 2;
  const step = plotW / Math.max(days.length, 1);
  const barW = Math.max(4, Math.min(11, (step - 8) / Math.max(series.length, 1)));
  const grid = [0, 0.5, 1].map((f) => {
    const y = T + plotH * (1 - f);
    return `<line x1="${L}" y1="${y.toFixed(1)}" x2="${W - R}" y2="${y.toFixed(1)}" stroke="var(--background-modifier-border)" stroke-dasharray="2 3"/>` +
      `<text x="${L - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="wb-chart-axis">${Math.round(maxV * f)}</text>`;
  }).join("");
  const bars = days.map((day, i) => {
    const cx = L + step * i + step / 2;
    const groupW = barW * series.length + 2 * (series.length - 1);
    const rects = series.map((s, j) => {
      const v = s.values[i] ?? 0;
      const h = (plotH * v) / maxV;
      const x = cx - groupW / 2 + j * (barW + 2);
      const y = T + plotH - h;
      return `<rect class="wb-column-bar ${swatchClass(s.color)}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" ` +
        `height="${h.toFixed(1)}" rx="2"><title>${escapeHtml(day)} · ${escapeHtml(s.name)}：${v}</title></rect>`;
    }).join("");
    const label = (i % 2 === 0 || days.length <= 7)
      ? `<text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle" class="wb-chart-axis">${escapeHtml(day.slice(5))}</text>`
      : "";
    return rects + label;
  }).join("");
  const legend = '<div class="wb-legend wb-legend-inline">' + series.map((s) =>
    `<div class="wb-legend-row"><span class="wb-legend-dot ${swatchClass(s.color)}"></span>` +
    `<span class="wb-legend-name">${escapeHtml(s.name)}</span></div>`,
  ).join("") + "</div>";
  return `<svg viewBox="0 0 ${W} ${H}" class="wb-column-chart" role="img" aria-label="近 10 日新建与完成">` +
    `${grid}${bars}</svg>${legend}`;
}

/** Dependency graph from blocked_by references; nodes open the linked card. */
export function depGraph(tasks: readonly KbEntry[]): string {
  const byId = new Map<string, KbEntry>();
  for (const task of tasks) byId.set(task.id, task);
  const used = new Set<string>();
  for (const task of tasks) {
    const upstream = String(task.frontmatter.blocked_by ?? "").trim();
    if (upstream && byId.has(upstream)) {
      used.add(task.id);
      used.add(upstream);
    }
  }
  const ids = [...used];
  if (ids.length === 0) {
    return emptyState("check", "当前无阻塞依赖链", "存在 blocked_by 关联的任务时自动生成依赖图");
  }

  const level: Record<string, number> = {};
  for (const id of ids) level[id] = 0;
  for (let pass = 0; pass < ids.length; pass += 1) {
    for (const id of ids) {
      const task = byId.get(id)!;
      const upstream = String(task.frontmatter.blocked_by ?? "").trim();
      if (upstream && level[upstream] != null) {
        level[id] = Math.max(level[id], level[upstream] + 1);
      }
    }
  }
  const maxLevel = Math.max(...ids.map((id) => level[id]));
  const columns = new Map<number, string[]>();
  for (const id of ids) {
    const list = columns.get(level[id]) ?? [];
    list.push(id);
    columns.set(level[id], list);
  }
  const bw = 150;
  const bh = 52;
  const gx = 34;
  const gy = 20;
  let maxRows = 1;
  for (const list of columns.values()) maxRows = Math.max(maxRows, list.length);
  const width = (maxLevel + 1) * (bw + gx) + 10;
  const height = maxRows * (bh + gy) + 10;
  const pos: Record<string, { x: number; y: number }> = {};
  for (const [col, list] of columns.entries()) {
    list.forEach((id, i) => {
      pos[id] = { x: 8 + col * (bw + gx), y: 8 + i * (bh + gy) };
    });
  }
  const upstreamOf = (id: string): string => String(byId.get(id)!.frontmatter.blocked_by ?? "").trim();
  const edges = ids
    .filter((id) => Boolean(upstreamOf(id) && pos[upstreamOf(id)]))
    .map((id) => {
      const upstream = upstreamOf(id);
      const a = pos[upstream];
      const b = pos[id];
      const x1 = a.x + bw;
      const y1 = a.y + bh / 2;
      const x2 = b.x;
      const y2 = b.y + bh / 2;
      return `<path class="wb-dep-edge" d="M ${x1} ${y1} C ${x1 + 14} ${y1}, ${x2 - 14} ${y2}, ${x2} ${y2}" ` +
        `fill="none" stroke-width="1.6" marker-end="url(#wb-arrow)"/>`;
    })
    .join("");
  const boxes = ids.map((id) => {
    const task = byId.get(id)!;
    const p = pos[id];
    const upstream = upstreamOf(id);
    const isRoot = !upstream || !byId.has(upstream);
    const color = task.status === "blocked"
      ? "--wb-status-blocked"
      : task.status === "doing"
        ? "--wb-status-doing"
        : "--wb-status-idle";
    const strokeWidth = isRoot ? 2.4 : task.status === "blocked" ? 1.8 : task.status === "doing" ? 1.5 : 1.2;
    const short = task.title.length > 12 ? `${task.title.slice(0, 12)}…` : task.title;
    const statusText = STATUS_LABEL[task.status] ?? task.status;
    const metaText = `${statusText} · ${task.id.slice(-3)}${isRoot ? " · 根因" : ""}`;
    const label = `${task.title}，${metaText}，查看记录卡`;
    return `<g class="wb-dep-node${isRoot ? " is-root" : ""} ${swatchClass(color)}" data-ref="${escapeHtml(task.ref)}" ` +
      `role="button" tabindex="0" aria-label="${escapeHtml(label)}">` +
      `<title>${escapeHtml(task.title)}</title>` +
      `<rect class="wb-dep-box" x="${p.x}" y="${p.y}" width="${bw}" height="${bh}" rx="6" stroke-width="${strokeWidth}"/>` +
      `<text x="${p.x + 9}" y="${p.y + 19}" class="wb-dep-title">${escapeHtml(short)}</text>` +
      `<text x="${p.x + 9}" y="${p.y + 37}" class="wb-chart-axis">${escapeHtml(metaText)}</text></g>`;
  }).join("");
  const listRows = ids.map((id) => {
    const task = byId.get(id)!;
    const upstream = upstreamOf(id);
    const upTask = upstream ? byId.get(upstream) : undefined;
    const isRoot = !upstream || !upTask;
    const statusText = STATUS_LABEL[task.status] ?? task.status;
    return `<li class="wb-dep-list-item">` +
      `<button type="button" class="wb-link" data-ref="${escapeHtml(task.ref)}">${escapeHtml(task.title)}</button>` +
      `<span class="wb-badge ${escapeHtml(task.status)}">${escapeHtml(statusText)}</span>` +
      `<span class="wb-mono">${isRoot ? "根因" : `上游：${escapeHtml(upTask?.title ?? upstream)}`}</span>` +
      `</li>`;
  }).join("");
  return `<svg viewBox="0 0 ${width} ${height}" width="100%" class="wb-dep-graph" ` +
    `role="group" aria-label="阻塞依赖链"><defs><marker id="wb-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">` +
    `<path class="wb-dep-arrow" d="M0,0 L7,3.5 L0,7 Z"/></marker></defs>${edges}${boxes}</svg>` +
    `<div class="wb-dep-list"><div class="wb-dep-list-title">依赖链任务（可用键盘 Enter / Space 打开记录卡）</div>` +
    `<ul class="wb-dep-items">${listRows}</ul></div>` +
    '<div class="wb-chart-note">箭头：上游任务 → 依赖它的下游任务；粗边框标出链路根因；点击或键盘聚焦节点查看记录卡</div>';
}

/** Returns ISO date strings (YYYY-MM-DD) for the trailing N days ending at today. */
export function trailingDays(count: number, now: Date = new Date()): string[] {
  const days: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const pad = (n: number) => String(n).padStart(2, "0");
    days.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  }
  return days;
}

/** Advances a CSS-variable category color list (categories only, never statuses). */
export function colorAt(index: number): string {
  return ["--wb-cat-1", "--wb-cat-2", "--wb-cat-3", "--wb-cat-4", "--wb-cat-5"][index % 5];
}

export function progressWidth(value: number): number {
  return clampNumber(value, 100);
}

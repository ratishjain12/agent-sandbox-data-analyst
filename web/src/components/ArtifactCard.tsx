import { Download, FileWarning, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Artifact } from "../chat";

export function ArtifactCard({ artifact, focused }: { artifact: Artifact; focused: boolean }) {
  return (
    <article
      id={artifactDomId(artifact.name)}
      className={`rounded-xl border p-3 transition-shadow ${
        focused ? "border-zinc-500 shadow-md dark:border-zinc-400" : "border-zinc-200 dark:border-zinc-800"
      }`}
    >
      <header className="mb-2 flex items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium" title={artifact.name}>
          {artifactTitle(artifact)}
        </h3>
        {artifact.kind === "table" && (
          <button type="button" onClick={() => downloadCsv(artifact)} className="icon-button" title="Download CSV" aria-label="Download CSV">
            <Download className="size-4" />
          </button>
        )}
      </header>
      {artifact.kind === "chart" && <Chart figure={artifact.figure} />}
      {artifact.kind === "table" && <TablePreview csv={artifact.csv} />}
      {artifact.kind === "too_large" && (
        <p className="flex items-center gap-2 text-sm text-amber-700 dark:text-amber-300">
          <FileWarning className="size-4" /> Too large to display (over 2 MB). Ask for aggregated data.
        </p>
      )}
    </article>
  );
}

export const artifactDomId = (name: string) => `artifact-${name}`;

export function artifactTitle(artifact: Artifact): string {
  const title = artifact.kind === "chart" ? artifact.figure.layout?.title : undefined;
  const text = typeof title === "string" ? title : (title as { text?: string } | undefined)?.text;
  return text?.replace(/<[^>]+>/g, "") || artifact.name.replace(/[_-]+/g, " ");
}

type Figure = Extract<Artifact, { kind: "chart" }>["figure"];

function Chart({ figure }: { figure: Figure }) {
  const container = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const dark = usePrefersDark();

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    let cancelled = false;
    let plotly: typeof import("plotly.js-cartesian-dist-min").default | undefined;
    // Loaded on first chart only, so the ~450 KB library never weighs down the initial page.
    import("plotly.js-cartesian-dist-min")
      .then(async ({ default: Plotly }) => {
        if (cancelled) return;
        plotly = Plotly;
        await Plotly.react(el, figure.data as Plotly.Data[], themedLayout(figure.layout, dark), {
          responsive: true,
          displaylogo: false,
          modeBarButtonsToRemove: ["select2d", "lasso2d", "autoScale2d"],
          toImageButtonOptions: { format: "png", scale: 2 },
        });
        if (!cancelled) setState("ready");
      })
      .catch(() => !cancelled && setState("error"));
    return () => {
      cancelled = true;
      plotly?.purge(el);
    };
  }, [figure, dark]);

  return (
    <div className="relative">
      <div ref={container} className="h-72 w-full" />
      {state !== "ready" && (
        <div className="absolute inset-0 flex items-center justify-center text-sm text-zinc-500">
          {state === "loading" ? <LoaderCircle className="size-5 animate-spin" /> : "This chart couldn't be displayed."}
        </div>
      )}
    </div>
  );
}

/** Drops the Python-side template (white background) and matches the app's light or dark theme. */
function themedLayout(layout: Figure["layout"], dark: boolean): Partial<Plotly.Layout> {
  const { template: _template, width: _w, height: _h, ...rest } = (layout ?? {}) as Record<string, unknown>;
  const ink = dark ? "#d4d4d8" : "#3f3f46";
  const grid = dark ? "#27272a" : "#e4e4e7";
  const axis = (key: string) => {
    const { dtick: _dtick, tick0: _tick0, tickmode, ...own } = (rest[key] ?? {}) as Record<string, unknown>;
    const keepMode = tickmode && tickmode !== "linear" ? { tickmode } : {};
    return { gridcolor: grid, zerolinecolor: grid, linecolor: grid, ...own, ...keepMode };
  };
  return {
    ...rest,
    autosize: true,
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: "rgba(0,0,0,0)",
    font: { family: "ui-sans-serif, system-ui, sans-serif", size: 12, color: ink },
    margin: { l: 56, r: 16, t: 16, b: 48 },
    title: undefined, // shown in the card header instead
    colorway: ["#3b82f6", "#f59e0b", "#10b981", "#ef4444", "#8b5cf6", "#06b6d4", "#ec4899", "#84cc16"],
    xaxis: axis("xaxis"),
    yaxis: axis("yaxis"),
  } as Partial<Plotly.Layout>;
}

function usePrefersDark() {
  const query = "(prefers-color-scheme: dark)";
  const [dark, setDark] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setDark(e.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return dark;
}

const PREVIEW_ROWS = 8;

function TablePreview({ csv }: { csv: string }) {
  const [header, ...rows] = parseCsv(csv);
  if (!header) return <p className="text-sm text-zinc-500">Empty table.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead>
          <tr>
            {header.map((h, i) => (
              <th key={i} className="border-b border-zinc-200 px-2 py-1.5 font-medium dark:border-zinc-800">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, PREVIEW_ROWS).map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => (
                <td key={c} className="border-b border-zinc-100 px-2 py-1 tabular-nums dark:border-zinc-900">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > PREVIEW_ROWS && (
        <p className="mt-1.5 text-xs text-zinc-500">
          Showing {PREVIEW_ROWS} of {rows.length} rows. Download for the full table.
        </p>
      )}
    </div>
  );
}

/** Minimal RFC 4180 parsing: quoted fields, escaped quotes and newlines inside quotes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") row.push(field), (field = "");
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field), rows.push(row), (row = []), (field = "");
    } else field += ch;
  }
  if (field || row.length) row.push(field), rows.push(row);
  return rows;
}

function downloadCsv(artifact: Extract<Artifact, { kind: "table" }>) {
  const url = URL.createObjectURL(new Blob([artifact.csv], { type: "text/csv" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: `${artifact.name}.csv` });
  link.click();
  URL.revokeObjectURL(url);
}

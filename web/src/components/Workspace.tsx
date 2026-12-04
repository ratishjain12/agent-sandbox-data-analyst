import { ChartColumn, FileSpreadsheet, LoaderCircle, Trash2, Upload } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import { deleteDataset, uploadDataset, type Dataset } from "../api";
import type { Artifact } from "../chat";
import { ArtifactCard } from "./ArtifactCard";

interface Props {
  datasets: Dataset[] | null;
  artifacts: Artifact[];
  focusedArtifact: string | null;
  onDatasetsChanged: () => Promise<void>;
  onAskAbout: (dataset: string) => void;
  readOnly: boolean;
}

const ACCEPT = ".parquet,.csv,.xlsx";
const MAX_BYTES = 100 * 1024 * 1024;

export function Workspace({ datasets, artifacts, focusedArtifact, onDatasetsChanged, onAskAbout, readOnly }: Props) {
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function upload(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (file.size > MAX_BYTES) return setError("Files can be at most 100 MB.");
    setUploading(file.name);
    try {
      await uploadDataset(file);
      await onDatasetsChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(null);
      if (input.current) input.current.value = "";
    }
  }

  async function remove(name: string) {
    if (!confirm(`Delete ${name}? The agent won't be able to use it anymore.`)) return;
    setError(null);
    try {
      await deleteDataset(name);
      await onDatasetsChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    upload(e.dataTransfer.files[0]);
  }

  return (
    <aside className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4" aria-label="Workspace">
      <section>
        <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-500">Datasets</h2>
        {!readOnly && (
          <button
            type="button"
            onClick={() => input.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            disabled={!!uploading}
            className={`flex w-full flex-col items-center gap-1 rounded-xl border border-dashed px-4 py-5 text-sm transition-colors ${
              dragging
                ? "border-zinc-500 bg-zinc-100 dark:bg-zinc-800"
                : "border-zinc-300 text-zinc-500 hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-900"
            }`}
          >
            {uploading ? <LoaderCircle className="size-5 animate-spin" /> : <Upload className="size-5" />}
            <span>{uploading ? `Uploading ${uploading}…` : "Drop a file or click to upload"}</span>
            <span className="text-xs text-zinc-400">Parquet, CSV or Excel · up to 100 MB</span>
          </button>
        )}
        <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => upload(e.target.files?.[0])} />

        {error && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>}

        <ul className="mt-3 space-y-0.5">
          {datasets === null && <li className="px-2 text-sm text-zinc-500">Loading…</li>}
          {datasets?.length === 0 && <li className="px-2 text-sm text-zinc-500">No datasets yet.</li>}
          {datasets?.map((d) => (
            <li key={d.name} className="group relative">
              <button
                type="button"
                onClick={() => onAskAbout(d.name)}
                title={`Ask about ${d.name}`}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 pr-9 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-900"
              >
                <FileSpreadsheet className="size-4 shrink-0 text-zinc-500" />
                <span className="min-w-0 flex-1 truncate">{d.name}</span>
                <span className="shrink-0 tabular-nums text-xs text-zinc-500">{formatBytes(d.size)}</span>
              </button>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => remove(d.name)}
                  aria-label={`Delete ${d.name}`}
                  className="absolute top-1/2 right-1 -translate-y-1/2 rounded p-1 text-zinc-400 opacity-0 hover:text-red-600 focus:opacity-100 group-hover:opacity-100"
                >
                  <Trash2 className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
        {!!datasets?.length && <p className="mt-1 px-2 text-xs text-zinc-400">Click a dataset to ask about it.</p>}
      </section>

      <section className="flex min-h-48 flex-1 flex-col">
        <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-500">Artifacts</h2>
        {artifacts.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-zinc-200 p-6 text-center text-sm text-zinc-500 dark:border-zinc-800">
            <ChartColumn className="size-6" />
            Artifacts the agent creates will appear here.
          </div>
        ) : (
          <div className="space-y-3">
            {artifacts.map((a) => (
              <ArtifactCard key={a.name} artifact={a} focused={a.name === focusedArtifact} />
            ))}
          </div>
        )}
      </section>
    </aside>
  );
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

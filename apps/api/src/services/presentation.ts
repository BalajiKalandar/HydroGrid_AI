import { promises as fs } from "node:fs";
import path from "node:path";

/**
 * Presentation files (poster, SRS, recorded demo, slides) served read-only from one local folder.
 * The folder is `demo_output/` at the repository root (git-ignored) unless PRESENTATION_DIR says otherwise.
 * Files are added by copying them into that folder; nothing here writes to it.
 */
export type PresentationKind = "image" | "video" | "pdf" | "page" | "document";
export interface PresentationFile { name: string; kind: PresentationKind; content_type: string; size_bytes: number; modified_utc: string }

const TYPES: Record<string, { kind: PresentationKind; type: string }> = {
  ".png": { kind: "image", type: "image/png" },
  ".jpg": { kind: "image", type: "image/jpeg" },
  ".jpeg": { kind: "image", type: "image/jpeg" },
  ".webp": { kind: "image", type: "image/webp" },
  ".webm": { kind: "video", type: "video/webm" },
  ".mp4": { kind: "video", type: "video/mp4" },
  ".pdf": { kind: "pdf", type: "application/pdf" },
  ".html": { kind: "page", type: "text/html; charset=utf-8" },
  ".md": { kind: "document", type: "text/markdown; charset=utf-8" },
  ".txt": { kind: "document", type: "text/plain; charset=utf-8" },
  ".docx": { kind: "document", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  ".pptx": { kind: "document", type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  ".xlsx": { kind: "document", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
};
const SAFE_NAME = /^[\w ().-]{1,200}$/;

export const presentationDir = () => process.env.PRESENTATION_DIR ?? path.resolve(process.cwd(), "../../demo_output");

/** Lists the allowed files directly inside the folder (no subfolders, no hidden files), newest first. */
export async function listPresentation(dir = presentationDir()): Promise<{ enabled: boolean; files: PresentationFile[] }> {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return { enabled: false, files: [] }; }
  const files: PresentationFile[] = [];
  for (const e of entries) {
    const t = TYPES[path.extname(e.name).toLowerCase()];
    if (!e.isFile() || !t || e.name.startsWith(".") || !SAFE_NAME.test(e.name)) continue;
    const st = await fs.stat(path.join(dir, e.name));
    files.push({ name: e.name, kind: t.kind, content_type: t.type, size_bytes: st.size, modified_utc: st.mtime.toISOString() });
  }
  files.sort((a, b) => b.modified_utc.localeCompare(a.modified_utc));
  return { enabled: true, files };
}

/** Resolves a requested name to a listed file, or null. Only names that the listing would show are served. */
export async function findPresentation(name: string, dir = presentationDir()) {
  if (!SAFE_NAME.test(name) || name.startsWith(".")) return null;
  const t = TYPES[path.extname(name).toLowerCase()];
  if (!t) return null;
  const full = path.join(dir, name);
  if (path.dirname(full) !== path.resolve(dir)) return null;
  try { if (!(await fs.stat(full)).isFile()) return null; } catch { return null; }
  return { full, ...t };
}

// Local OCR for scoreboard screenshots (Apple Vision, through the scoreboard-ocr helper).
// No network, no API. The helper source and build script are in tools/scoreboard-ocr.
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';

export interface OcrItem { t: string; c: number; x: number; y: number; w: number; h: number }
export interface Rect { x: number; y: number; w: number; h: number; /** Glyph rectangles only: blobs of the bright green and red pixels instead of the near-white ones. */ tint?: boolean; /** Glyph rectangles only: near-white with this lower cut-off (default cut-off 175), for dim digits. */ low?: number }
/** A crop of the game panel, upscaled by `scale` before it is read. Coordinates are panel pixels (2560x1440). */
export interface OcrJob extends Rect { scale: number; /** 1 = keep only the near-white digits, drawn black on white. */ mode?: number }
export interface Glyph { x: number; y: number; w: number; h: number; bits: number[] }
export interface OcrResult {
  panel: Rect;
  /** Items of each job, in the order of the jobs. With no job, one entry holds the whole panel. */
  jobs: { rect: number[]; items: OcrItem[] }[];
  colors: number[][];
  /** Near-white blobs (digits) of each glyph rectangle, left to right. */
  glyphs?: Glyph[][];
  /** Per tint rectangle: [bright green pixels, bright red pixels, all pixels] (the sign colour of a gain or a loss). */
  tints?: number[][];
}
/** One image, bound to its path. */
export type OcrRun = (jobs?: OcrJob[], colors?: Rect[], glyphs?: Rect[], tints?: Rect[]) => Promise<OcrResult>;
/** `timeoutMs` (optional) shortens the limit of this one call below OCR_TIMEOUT_MS. */
export type OcrEngine = (image: string, jobs: OcrJob[], colors: Rect[], glyphs?: Rect[], tints?: Rect[], timeoutMs?: number) => Promise<OcrResult>;

export const OCR_TIMEOUT_MS = 15_000;
const HERE = __dirname;

/** Where the built helper is. OCR_BIN pins it; else tools/scoreboard-ocr/bin in the repo that holds this file. */
export function ocrBinPath(): string {
  if (process.env.OCR_BIN) return process.env.OCR_BIN;
  return path.resolve(HERE, '../../../../tools/scoreboard-ocr/bin/scoreboard-ocr');
}
export function ocrAvailable(): boolean {
  try { fs.accessSync(ocrBinPath(), fs.constants.X_OK); return process.platform === 'darwin'; } catch { return false; }
}

export const runOcrBinary: OcrEngine = (image, jobs, colors, glyphs = [], tints = [], timeoutMs = OCR_TIMEOUT_MS) => new Promise((resolve, reject) => {
  const args = [image];
  for (const j of jobs) args.push('--job', [j.x, j.y, j.w, j.h, j.scale, j.mode ?? 0].map(n => Math.round(n * 100) / 100).join(','));
  for (const c of colors) args.push('--color', [c.x, c.y, c.w, c.h].map(Math.round).join(','));
  for (const g of glyphs) args.push(g.tint ? '--tglyphs' : g.low ? '--lglyphs' : '--glyphs', [g.x, g.y, g.w, g.h, ...(g.low ? [g.low] : [])].map(Math.round).join(','));
  for (const t of tints) args.push('--tint', [t.x, t.y, t.w, t.h].map(Math.round).join(','));
  execFile(ocrBinPath(), args, { timeout: Math.min(OCR_TIMEOUT_MS, timeoutMs), maxBuffer: 32 * 1024 * 1024, killSignal: 'SIGKILL' }, (err, stdout, stderr) => {
    if (err) return reject(new Error(`ocr helper failed: ${(err as any).killed ? `timed out after ${Math.round(Math.min(OCR_TIMEOUT_MS, timeoutMs) / 100) / 10}s` : (stderr || err.message).trim().slice(0, 200)}`));
    try { resolve(JSON.parse(stdout) as OcrResult); } catch { reject(new Error('ocr helper output is not JSON')); }
  });
});

export function bindRun(image: string, engine: OcrEngine = runOcrBinary): OcrRun {
  return (jobs = [], colors = [], glyphs = [], tints = []) => engine(image, jobs, colors, glyphs, tints);
}

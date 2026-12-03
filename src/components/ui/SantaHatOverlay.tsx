import { useEffect, useState } from "react";
import { SANTA_HAT_OVERLAY_PATH } from "../../lib/constants";

let cachedTransparentHatUrl: string | null = null;
let processingPromise: Promise<string | null> | null = null;

function removeCheckerboardBackground(img: HTMLImageElement): string | null {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) return null;

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  // Check if image already has real alpha transparency
  let hasRealAlpha = false;
  for (let i = 3; i < data.length; i += 4 * 16) {
    if (data[i] < 250) {
      hasRealAlpha = true;
      break;
    }
  }

  if (!hasRealAlpha) {
    // Remove baked 45x45 checkerboard background from borders while preserving white fur & pom-pom
    const N = 45;
    const pureTile = new Uint8Array(N * N);

    for (let ty = 0; ty < N; ty++) {
      for (let tx = 0; tx < N; tx++) {
        const x0 = Math.ceil((tx * w) / N) + 2;
        const x1 = Math.floor(((tx + 1) * w) / N) - 2;
        const y0 = Math.ceil((ty * h) / N) + 2;
        const y1 = Math.floor(((ty + 1) * h) / N) - 2;
        const even = (tx + ty) % 2 === 0;
        let total = 0;
        let match = 0;

        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            total++;
            const idx = (y * w + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const sat = Math.max(r, g, b) - Math.min(r, g, b);
            const avg = (r + g + b) / 3;
            if (sat <= 6 && (even ? avg >= 216 && avg <= 229 : avg >= 248)) {
              match++;
            }
          }
        }
        if (total > 0 && match / total >= 0.9) {
          pureTile[ty * N + tx] = 1;
        }
      }
    }

    // Flood-fill pure background tiles starting from borders
    const bgTile = new Uint8Array(N * N);
    const tq: number[] = [];
    for (let tx = 0; tx < N; tx++) {
      if (pureTile[tx]) {
        bgTile[tx] = 1;
        tq.push(tx);
      }
      const bottom = (N - 1) * N + tx;
      if (pureTile[bottom] && !bgTile[bottom]) {
        bgTile[bottom] = 1;
        tq.push(bottom);
      }
    }
    for (let ty = 0; ty < N; ty++) {
      const left = ty * N;
      if (pureTile[left] && !bgTile[left]) {
        bgTile[left] = 1;
        tq.push(left);
      }
      const right = ty * N + N - 1;
      if (pureTile[right] && !bgTile[right]) {
        bgTile[right] = 1;
        tq.push(right);
      }
    }

    while (tq.length > 0) {
      const cur = tq.shift()!;
      const tx = cur % N;
      const ty = (cur / N) | 0;
      const neighbors = [
        [tx + 1, ty],
        [tx - 1, ty],
        [tx, ty + 1],
        [tx, ty - 1],
      ];
      for (const [nx, ny] of neighbors) {
        if (nx < 0 || nx >= N || ny < 0 || ny >= N) continue;
        const ni = ny * N + nx;
        if (!bgTile[ni] && pureTile[ni]) {
          bgTile[ni] = 1;
          tq.push(ni);
        }
      }
    }

    // Mark 1-tile perimeter adjacent to background tiles
    const adjTile = new Uint8Array(N * N);
    for (let ty = 0; ty < N; ty++) {
      for (let tx = 0; tx < N; tx++) {
        if (bgTile[ty * N + tx]) continue;
        if (
          (tx + 1 < N && bgTile[ty * N + tx + 1]) ||
          (tx > 0 && bgTile[ty * N + tx - 1]) ||
          (ty + 1 < N && bgTile[(ty + 1) * N + tx]) ||
          (ty > 0 && bgTile[(ty - 1) * N + tx])
        ) {
          adjTile[ty * N + tx] = 1;
        }
      }
    }

    const bg = new Uint8Array(w * h);
    const q = new Int32Array(w * h);
    let head = 0;
    let tail = 0;

    for (let y = 0; y < h; y++) {
      const ty = Math.min(N - 1, Math.floor((y * N) / h));
      for (let x = 0; x < w; x++) {
        const tx = Math.min(N - 1, Math.floor((x * N) / w));
        if (bgTile[ty * N + tx]) {
          const i = y * w + x;
          bg[i] = 1;
          q[tail++] = i;
        }
      }
    }

    const matchesEdgeBg = (x: number, y: number): boolean => {
      const tx = Math.min(N - 1, Math.floor((x * N) / w));
      const ty = Math.min(N - 1, Math.floor((y * N) / h));
      if (!adjTile[ty * N + tx]) return false;

      const idx = (y * w + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (sat > 9) return false;

      const avg = (r + g + b) / 3;
      const gx = (x * N) / w;
      const gy = (y * N) / h;
      if (Math.abs(gx - Math.round(gx)) < 0.09 || Math.abs(gy - Math.round(gy)) < 0.09) {
        return avg >= 214;
      }
      return (tx + ty) % 2 === 0 ? avg >= 213 && avg <= 233 : avg >= 247;
    };

    while (head < tail) {
      const cur = q[head++];
      const cx = cur % w;
      const cy = (cur / w) | 0;
      if (cx + 1 < w) {
        const ni = cur + 1;
        if (!bg[ni] && matchesEdgeBg(cx + 1, cy)) {
          bg[ni] = 1;
          q[tail++] = ni;
        }
      }
      if (cx > 0) {
        const ni = cur - 1;
        if (!bg[ni] && matchesEdgeBg(cx - 1, cy)) {
          bg[ni] = 1;
          q[tail++] = ni;
        }
      }
      if (cy + 1 < h) {
        const ni = cur + w;
        if (!bg[ni] && matchesEdgeBg(cx, cy + 1)) {
          bg[ni] = 1;
          q[tail++] = ni;
        }
      }
      if (cy > 0) {
        const ni = cur - w;
        if (!bg[ni] && matchesEdgeBg(cx, cy - 1)) {
          bg[ni] = 1;
          q[tail++] = ni;
        }
      }
    }

    // Clear background alpha and gently feather 1px foreground edge
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const idx = i * 4;
        if (bg[i]) {
          data[idx + 3] = 0;
        } else {
          const touchesBg =
            (x + 1 < w && bg[i + 1]) ||
            (x > 0 && bg[i - 1]) ||
            (y + 1 < h && bg[i + w]) ||
            (y > 0 && bg[i - w]);
          if (touchesBg) {
            data[idx + 3] = 200;
          }
        }
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  // Tightly crop transparent margins so CSS positioning aligns cleanly on logos
  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 10) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX <= minX || maxY <= minY) return null;

  const pad = 2;
  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const sw = Math.min(w - sx, maxX - minX + 1 + pad * 2);
  const sh = Math.min(h - sy, maxY - minY + 1 + pad * 2);

  const outCanvas = document.createElement("canvas");
  outCanvas.width = sw;
  outCanvas.height = sh;
  const outCtx = outCanvas.getContext("2d");
  if (!outCtx) return null;

  outCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return outCanvas.toDataURL("image/png");
}

function getTransparentSantaHatUrl(): Promise<string | null> {
  if (cachedTransparentHatUrl) {
    return Promise.resolve(cachedTransparentHatUrl);
  }
  if (processingPromise) {
    return processingPromise;
  }

  processingPromise = new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const result = removeCheckerboardBackground(img);
        cachedTransparentHatUrl = result;
        resolve(result);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = SANTA_HAT_OVERLAY_PATH;
  });

  return processingPromise;
}

interface SantaHatOverlayProps {
  className?: string;
}

export function SantaHatOverlay({ className }: SantaHatOverlayProps) {
  const [hatSrc, setHatSrc] = useState<string | null>(cachedTransparentHatUrl);

  useEffect(() => {
    let mounted = true;
    if (!hatSrc) {
      getTransparentSantaHatUrl().then((url) => {
        if (mounted && url) setHatSrc(url);
      });
    }
    return () => {
      mounted = false;
    };
  }, [hatSrc]);

  if (!hatSrc) return null;

  return (
    <img
      src={hatSrc}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={className}
    />
  );
}

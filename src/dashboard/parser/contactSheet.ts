/**
 * Canvas utilities for building labeled VLM contact sheets & compressed full-image payloads.
 *
 * A single 5-column numbered contact sheet (#1..#N) works with 100% of OpenAI-compatible
 * vision models (including single-image-per-message endpoints) while keeping token cost minimal.
 */

export interface ContactSheetCellInput {
  cellId: string;
  cropDataUrl: string;
  categoryHint?: string;
}

export interface ContactSheetResult {
  imageDataUrl: string;
  cellsMeta: Array<{
    index: number;
    cellId: string;
    categoryHint?: string;
  }>;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('无法加载缩略图以生成拼图'));
    img.src = src;
  });
}

/**
 * Stitch up to 25 cropped cells into a crisp labeled contact sheet (`#1`, `#2`, ...).
 */
export async function buildCellsContactSheet(
  cells: readonly ContactSheetCellInput[],
): Promise<ContactSheetResult> {
  const limited = cells.slice(0, 25);
  if (limited.length === 0) {
    throw new Error('没有待 AI 补认的格子');
  }

  const cols = Math.min(5, limited.length);
  const rows = Math.ceil(limited.length / cols);
  const tileSize = 128;
  const headerH = 30;
  const pad = 12;
  const gap = 10;

  const canvasW = pad * 2 + cols * tileSize + (cols - 1) * gap;
  const canvasH = pad * 2 + rows * (tileSize + headerH) + (rows - 1) * gap;

  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('浏览器不支持 Canvas 2D 渲染');
  }

  // Dark neutral backdrop so white game labels and glowing orbs stand out clearly
  ctx.fillStyle = '#18181b';
  ctx.fillRect(0, 0, canvasW, canvasH);

  const images = await Promise.all(
    limited.map((c) => loadImage(c.cropDataUrl).catch(() => null)),
  );

  const cellsMeta: ContactSheetResult['cellsMeta'] = [];

  for (let i = 0; i < limited.length; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (tileSize + gap);
    const y = pad + row * (tileSize + headerH + gap);
    const index = i + 1;

    // Header badge bar
    ctx.fillStyle = '#27272a';
    ctx.fillRect(x, y, tileSize, headerH);
    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 18px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`#${index}`, x + tileSize / 2, y + headerH / 2 + 1);

    // Tile frame
    ctx.fillStyle = '#09090b';
    ctx.fillRect(x, y + headerH, tileSize, tileSize);

    const img = images[i];
    if (img) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, x, y + headerH, tileSize, tileSize);
    }

    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 0.75, y + 0.75, tileSize - 1.5, tileSize + headerH - 1.5);

    cellsMeta.push({
      index,
      cellId: limited[i].cellId,
      categoryHint: limited[i].categoryHint,
    });
  }

  return {
    imageDataUrl: canvas.toDataURL('image/png'),
    cellsMeta,
  };
}

/**
 * Resize & JPEG-compress a full screenshot for fast VLM whole-image recognition.
 */
export async function compressImageForVlm(
  sourceDataUrl: string,
  maxWidth = 1600,
  quality = 0.88,
): Promise<string> {
  const img = await loadImage(sourceDataUrl);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const scale = w > maxWidth ? maxWidth / w : 1;
  const dstW = Math.max(1, Math.round(w * scale));
  const dstH = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement('canvas');
  canvas.width = dstW;
  canvas.height = dstH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return sourceDataUrl;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, dstW, dstH);
  return canvas.toDataURL('image/jpeg', quality);
}

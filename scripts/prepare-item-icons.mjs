#!/usr/bin/env node
/**
 * Prepare and optimize the 57 official MHXY static item icons
 * (34 法宝精华 + 23 低级内丹) from `tools/stall-monitor/assets/icon_templates/`
 * into `src/assets/item-icons/{fabao,neidan}/<ascii-slug>.png`.
 *
 * Uses ASCII slugs so Vite builds produce 100% URL-safe hashed assets for both
 * Electron (`file://`) and GitHub Pages (`base: './'`).
 *
 * When Python 3 + Pillow + NumPy are available, applies gentle rim cleanup to
 * remove off-center game-slot bezel artifacts and losslessly optimizes PNGs.
 * Falls back cleanly to direct byte copy if Python/Pillow is unavailable.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const SOURCE_ROOT = path.join(ROOT_DIR, 'tools', 'stall-monitor', 'assets', 'icon_templates');
const OUTPUT_ROOT = path.join(ROOT_DIR, 'src', 'assets', 'item-icons');

export const FABAO_SLUG_ENTRIES = [
  ['碧玉葫芦·精华', 'bi-yu-hu-lu'],
  ['飞剑·精华', 'fei-jian'],
  ['风袋·精华', 'feng-dai'],
  ['附灵玉·精华', 'fu-ling-yu'],
  ['九黎战鼓·精华', 'jiu-li-zhan-gu'],
  ['盘龙壁·精华', 'pan-long-bi'],
  ['神行飞剑·精华', 'shen-xing-fei-jian'],
  ['汇灵盏·精华', 'hui-ling-zhan'],
  ['八阵旗·精华', 'ba-zhen-qi'],
  ['琉璃罩·精华', 'liu-li-zhao'],
  ['九梵清莲·精华', 'jiu-fan-qing-lian'],
  ['金甲仙衣·精华', 'jin-jia-xian-yi'],
  ['无相灵印·精华', 'wu-xiang-ling-yin'],
  ['落雨金钱·精华', 'luo-yu-jin-qian'],
  ['招魂幡·精华', 'zhao-hun-fan'],
  ['醒神笔·精华', 'xing-shen-bi'],
  ['两仪灵鼓·精华', 'liang-yi-ling-gu'],
  ['降魔斗篷·精华', 'xiang-mo-dou-peng'],
  ['七宝玲珑灯·精华', 'qi-bao-ling-long-deng'],
  ['乾坤玄火塔·精华', 'qian-kun-xuan-huo-ta'],
  ['苍白纸人·精华', 'cang-bai-zhi-ren'],
  ['无尘扇·精华', 'wu-chen-shan'],
  ['无魂傀儡·精华', 'wu-hun-kui-lei'],
  ['番天印·精华', 'fan-tian-yin'],
  ['惊魂铃·精华', 'jing-hun-ling'],
  ['混元伞·精华', 'hun-yuan-san'],
  ['捆仙绳·精华', 'kun-xian-sheng'],
  ['暴雨梨花·精华', 'bao-yu-li-hua'],
  ['通灵号·精华', 'tong-ling-hao'],
  ['无量经·精华', 'wu-liang-jing'],
  ['安魂咒·精华', 'an-hun-zhou'],
  ['玄武甲·精华', 'xuan-wu-jia'],
  ['朱雀盾·精华', 'zhu-que-dun'],
  ['清心咒·精华', 'qing-xin-zhou'],
];

export const NEIDAN_SLUG_ENTRIES = [
  ['迅敏', 'xun-min'],
  ['狂怒', 'kuang-nu'],
  ['阴伤', 'yin-shang'],
  ['连环', 'lian-huan'],
  ['勘破', 'kan-po'],
  ['无畏', 'wu-wei'],
  ['愤恨', 'fen-hen'],
  ['奇袭', 'qi-xi'],
  ['焦渴', 'jiao-ke'],
  ['静岳', 'jing-yue'],
  ['擅咒', 'shan-zhou'],
  ['灵光', 'ling-guang'],
  ['灵身', 'ling-shen'],
  ['狙刺', 'ju-ci'],
  ['圣洁', 'sheng-jie'],
  ['顺势', 'shun-shi'],
  ['矫健', 'jiao-jian'],
  ['御法', 'yu-fa'],
  ['坚甲', 'jian-jia'],
  ['慧心', 'hui-xin'],
  ['自然', 'zi-ran'],
  ['护佑', 'hu-you'],
  ['了然', 'liao-ran'],
];

// Explicit trim insets (left, top, right, bottom) for fabao icons cropped near
// the in-game rounded slot frame rim. Keeps all foreground artwork intact.
const FABAO_RIM_TRIMS = {
  '七宝玲珑灯·精华': [4, 11, 4, 2],
  '九梵清莲·精华': [0, 0, 10, 11],
  '乾坤玄火塔·精华': [4, 11, 2, 2],
  '八阵旗·精华': [2, 0, 4, 12],
  '招魂幡·精华': [2, 0, 9, 10],
  '无尘扇·精华': [3, 11, 2, 0],
  '无相灵印·精华': [0, 4, 10, 11],
  '无魂傀儡·精华': [10, 8, 2, 8],
  '琉璃罩·精华': [0, 0, 2, 9],
  '盘龙壁·精华': [3, 11, 3, 2],
  '神行飞剑·精华': [2, 11, 10, 2],
  '落雨金钱·精华': [0, 0, 9, 9],
};

function buildJobManifest() {
  const jobs = [];
  for (const [name, slug] of FABAO_SLUG_ENTRIES) {
    jobs.push({
      kind: 'fabao',
      name,
      slug,
      src: path.join(SOURCE_ROOT, 'fabao', `${name}.png`),
      dest: path.join(OUTPUT_ROOT, 'fabao', `${slug}.png`),
      trim: FABAO_RIM_TRIMS[name] ?? null,
    });
  }
  for (const [name, slug] of NEIDAN_SLUG_ENTRIES) {
    jobs.push({
      kind: 'neidan',
      name,
      slug,
      src: path.join(SOURCE_ROOT, 'neidan', `${name}.png`),
      dest: path.join(OUTPUT_ROOT, 'neidan', `${slug}.png`),
      trim: null,
    });
  }
  return jobs;
}

const PYTHON_POLISH_SCRIPT = `
import json, sys
import numpy as np
from PIL import Image

jobs = json.loads(sys.stdin.read())
BG = np.array([181.0, 141.0, 106.0])

def polish_fabao(im, trim):
    w, h = im.size
    if not trim:
        return im
    l, t, r, b = trim
    crop = im.crop((l, t, w - r, h - b))
    c_arr = np.array(crop, dtype=float)
    ch, cw = c_arr.shape[:2]
    mask_bg = np.linalg.norm(c_arr - BG, axis=-1) < 35.0
    fill_rgb = np.median(c_arr[mask_bg], axis=0) if mask_bg.sum() > 50 else BG
    canvas = np.ones((h, w, 3), dtype=float) * fill_rgb

    scale = min((w - 8.0) / cw, (h - 8.0) / ch)
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    resized = np.array(crop.resize((nw, nh), Image.Resampling.LANCZOS), dtype=float)
    ox = (w - nw) // 2
    oy = (h - nh) // 2

    alpha = np.ones((nh, nw), dtype=float)
    f = 4
    if l > 0:
        for i in range(min(f, nw)):
            alpha[:, i] = np.minimum(alpha[:, i], (i + 1) / (f + 1))
    if r > 0:
        for i in range(min(f, nw)):
            alpha[:, nw - 1 - i] = np.minimum(alpha[:, nw - 1 - i], (i + 1) / (f + 1))
    if t > 0:
        for i in range(min(f, nh)):
            alpha[i, :] = np.minimum(alpha[i, :], (i + 1) / (f + 1))
    if b > 0:
        for i in range(min(f, nh)):
            alpha[nh - 1 - i, :] = np.minimum(alpha[nh - 1 - i, :], (i + 1) / (f + 1))

    region = canvas[oy:oy+nh, ox:ox+nw]
    canvas[oy:oy+nh, ox:ox+nw] = resized * alpha[..., None] + region * (1.0 - alpha[..., None])
    return Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8), mode='RGB')

def polish_neidan(im):
    w, h = im.size
    arr = np.array(im, dtype=float)
    ys, xs = np.mgrid[0:h, 0:w]
    cx, cy = (w - 1) / 2.0, (h - 1) / 2.0
    dist_center = np.hypot(xs - cx, ys - cy)

    # Distance from each image border
    w_top = np.clip((14.0 - ys) / 8.0, 0.0, 1.0)
    w_bot = np.clip((8.0 - (h - 1 - ys)) / 5.0, 0.0, 1.0)
    w_left = np.clip((8.0 - xs) / 5.0, 0.0, 1.0)
    w_right = np.clip((8.0 - (w - 1 - xs)) / 5.0, 0.0, 1.0)
    border_w = np.maximum.reduce([w_top, w_bot, w_left, w_right])

    # Warm tan/cream bevel pixels (R > B) are never part of the blue/violet neidan orb
    is_warm = np.clip(((arr[..., 0] - arr[..., 2]) - 6.0) / 16.0, 0.0, 1.0)
    # Also clean pale neutral tooltip highlight along outer top rim / far corners outside the circular orb
    chroma = np.max(arr, axis=-1) - np.min(arr, axis=-1)
    is_neutral_rim = np.clip((28.0 - chroma) / 16.0, 0.0, 1.0) * np.clip((dist_center - 51.0) / 6.0, 0.0, 1.0)
    # Strong smooth corner blend beyond orb silhouette (corners of 120x120 sit at r=60..84)
    corner_clean = np.clip((dist_center - 58.0) / 6.0, 0.0, 1.0) * (1.0 - np.clip(((arr[..., 2] - arr[..., 0]) - 28.0) / 24.0, 0.0, 1.0))

    blend = np.maximum.reduce([border_w * is_warm, border_w * is_neutral_rim, corner_clean])
    blend = np.clip(blend, 0.0, 1.0)
    out = arr * (1.0 - blend[..., None]) + BG * blend[..., None]
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), mode='RGB')

total_bytes = 0
for job in jobs:
    im = Image.open(job['src']).convert('RGB')
    polished = polish_fabao(im, job['trim']) if job['kind'] == 'fabao' else polish_neidan(im)
    polished.save(job['dest'], format='PNG', optimize=True)
    with open(job['dest'], 'rb') as fp:
        total_bytes += len(fp.read())

print(json.dumps({'ok': True, 'count': len(jobs), 'totalBytes': total_bytes}))
`;

function main() {
  const jobs = buildJobManifest();
  const missing = jobs.filter((job) => !fs.existsSync(job.src));
  if (missing.length > 0) {
    console.error('Missing source icon templates:');
    for (const item of missing) {
      console.error(`  - ${item.kind}/${item.name} (${item.src})`);
    }
    process.exit(1);
  }

  fs.mkdirSync(path.join(OUTPUT_ROOT, 'fabao'), { recursive: true });
  fs.mkdirSync(path.join(OUTPUT_ROOT, 'neidan'), { recursive: true });

  const skipPolish = process.argv.includes('--raw');
  if (!skipPolish) {
    try {
      const stdout = execFileSync('python3', ['-c', PYTHON_POLISH_SCRIPT], {
        input: JSON.stringify(jobs),
        encoding: 'utf8',
      });
      const result = JSON.parse(stdout.trim());
      console.log(
        `[prepare-item-icons] Polished & optimized ${result.count} icons (${(result.totalBytes / 1024).toFixed(1)} KB total).`,
      );
      return;
    } catch (err) {
      console.warn(
        `[prepare-item-icons] Python/Pillow polish unavailable (${err instanceof Error ? err.message : String(err)}); falling back to direct copy.`,
      );
    }
  }

  let totalBytes = 0;
  for (const job of jobs) {
    fs.copyFileSync(job.src, job.dest);
    totalBytes += fs.statSync(job.dest).size;
  }
  console.log(
    `[prepare-item-icons] Copied ${jobs.length} raw icons (${(totalBytes / 1024).toFixed(1)} KB total).`,
  );
}

main();

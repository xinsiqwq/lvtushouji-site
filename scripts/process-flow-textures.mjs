#!/usr/bin/env node
/**
 * process-flow-textures.mjs
 *
 * Google Flow -> 512x512 WebP PBR Texture Pipeline for Sandstorm v4.0.
 *
 * Reads raw Google Flow images (if present) from:
 *   public/sandstorm/assets/textures/raw/<group>/<id>.{png,jpg,jpeg,webp}
 *   (or --raw-dir <dir>)
 * and processes them into seamless 512x512 WebP PBR texture sets:
 *   - Base (8):  steel_stamped, steel_machined, wood_birch, polymer_mil,
 *                grip_checkered, camo_ct, camo_t, glove_tactical
 *   - Skins (11): asiimov, fade, dragon, doppler, printstream, cyber, arctic,
 *                 gold, mars_forge, nebula_carbon, orbital_white
 *   - Outputs: <id>_albedo.webp (sRGB), <id>_normal.webp (Linear OpenGL 3x3 Sobel),
 *              <id>_mr.webp (Linear ORM: R=AO, G=Roughness, B=Metalness),
 *              and <id>_emissive.webp (sRGB) for cyber, mars_forge, orbital_white.
 *   - Manifest: public/sandstorm/assets/textures/manifest.json (budget <= 4.0 MB).
 *
 * For any texture lacking a raw Flow file, synthesizes a seamless, studio-grade
 * procedural 512x512 PBR fallback so the runtime never 404s while Flow assets are
 * sourced and incrementally dropped into raw/.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const TEX_ROOT = path.join(ROOT, 'public', 'sandstorm', 'assets', 'textures');
const DEFAULT_RAW_DIR = process.env.FLOW_RAW_DIR
  ? path.resolve(process.env.FLOW_RAW_DIR)
  : path.join(TEX_ROOT, 'raw');
const BUDGET_BYTES = 4 * 1024 * 1024; // 4.0 MB strict budget

const BASE_IDS = [
  'steel_stamped',
  'steel_machined',
  'wood_birch',
  'polymer_mil',
  'grip_checkered',
  'camo_ct',
  'camo_t',
  'glove_tactical',
];

const SKIN_IDS = [
  'asiimov',
  'fade',
  'dragon',
  'doppler',
  'printstream',
  'cyber',
  'arctic',
  'gold',
  'mars_forge',
  'nebula_carbon',
  'orbital_white',
];

const EMISSIVE_SKINS = new Set(['cyber', 'mars_forge', 'orbital_white']);

function parseArgs(argv) {
  const opts = {
    rawDir: DEFAULT_RAW_DIR,
    only: null,
    size: 512,
    quality: 84,
    contactSheet: null,
    checkOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--raw-dir' && argv[i + 1]) opts.rawDir = path.resolve(argv[++i]);
    else if (a === '--only' && argv[i + 1]) opts.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--size' && argv[i + 1]) opts.size = Math.max(128, parseInt(argv[++i], 10) || 512);
    else if (a === '--quality' && argv[i + 1]) opts.quality = Math.max(50, Math.min(98, parseInt(argv[++i], 10) || 84));
    else if (a === '--contact-sheet' && argv[i + 1]) opts.contactSheet = path.resolve(argv[++i]);
    else if (a === '--check') opts.checkOnly = true;
  }
  return opts;
}

const PYTHON_PIPELINE = String.raw`
import json
import math
import os
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

cfg = json.loads(os.environ["FLOW_TEX_CFG_JSON"])
TEX_ROOT = Path(cfg["texRoot"])
RAW_DIR = Path(cfg["rawDir"])
SIZE = int(cfg["size"])
QUALITY = int(cfg["quality"])
ONLY = set(cfg["only"]) if cfg.get("only") else None
CONTACT_SHEET = Path(cfg["contactSheet"]) if cfg.get("contactSheet") else None
BUDGET_BYTES = int(cfg["budgetBytes"])
BASE_IDS = cfg["baseIds"]
SKIN_IDS = cfg["skinIds"]
EMISSIVE_SKINS = set(cfg["emissiveSkins"])

TWO_PI = math.tau

# ======================================================================
# 1. Vectorized Periodic Noise & Seamless Geometry Utilities
# ======================================================================
def _hash2(ix, iy, seed):
    h = (ix.astype(np.uint32) * np.uint32(374761393)) ^ (
        iy.astype(np.uint32) * np.uint32(668265263)
    ) ^ np.uint32(seed * 1442695041 & 0xFFFFFFFF)
    h = (h ^ (h >> np.uint32(13))) * np.uint32(1274126177)
    h = h ^ (h >> np.uint32(16))
    return (h.astype(np.float32)) / np.float32(4294967296.0)


def vnoise2(u, v, px, py, seed):
    x = u * px
    y = v * py
    xi = np.floor(x).astype(np.int32)
    yi = np.floor(y).astype(np.int32)
    xf = (x - xi).astype(np.float32)
    yf = (y - yi).astype(np.float32)
    x0 = np.mod(xi, px)
    y0 = np.mod(yi, py)
    x1 = np.mod(x0 + 1, px)
    y1 = np.mod(y0 + 1, py)
    a = _hash2(x0, y0, seed)
    b = _hash2(x1, y0, seed)
    c = _hash2(x0, y1, seed)
    d = _hash2(x1, y1, seed)
    sx = xf * xf * (3.0 - 2.0 * xf)
    sy = yf * yf * (3.0 - 2.0 * yf)
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy


def fbm2(u, v, px, py, octaves, seed, persistence=0.5):
    acc = np.zeros_like(u, dtype=np.float32)
    amp = 0.5
    norm = 0.0
    cpx, cpy = int(px), int(py)
    for o in range(octaves):
        acc += amp * vnoise2(u, v, cpx, cpy, seed + o * 37)
        norm += amp
        cpx *= 2
        cpy *= 2
        amp *= persistence
    return acc / np.float32(norm)


def worley_periodic(u, v, px, py, seed):
    """Periodic 2D Voronoi / Worley returning (F1, F2, cell_id, cell_angle, rel_dx, rel_dy)."""
    x = u * px
    y = v * py
    xi = np.floor(x).astype(np.int32)
    yi = np.floor(y).astype(np.int32)
    f1 = np.full_like(x, 1e6, dtype=np.float32)
    f2 = np.full_like(x, 1e6, dtype=np.float32)
    cid = np.zeros_like(x, dtype=np.float32)
    cang = np.zeros_like(x, dtype=np.float32)
    rdx = np.zeros_like(x, dtype=np.float32)
    rdy = np.zeros_like(x, dtype=np.float32)
    for dj in (-1, 0, 1):
        for di in (-1, 0, 1):
            cx = xi + di
            cy = yi + dj
            wx = np.mod(cx, px)
            wy = np.mod(cy, py)
            rx = cx + 0.14 + 0.72 * _hash2(wx, wy, seed)
            ry = cy + 0.14 + 0.72 * _hash2(wx, wy, seed + 13)
            dx = rx - x
            dy = ry - y
            d2 = dx * dx + dy * dy
            m1 = d2 < f1
            m2 = (~m1) & (d2 < f2)
            f2 = np.where(m1, f1, np.where(m2, d2, f2))
            f1 = np.where(m1, d2, f1)
            cid = np.where(m1, _hash2(wx, wy, seed + 29), cid)
            cang = np.where(m1, _hash2(wx, wy, seed + 47) * TWO_PI, cang)
            rdx = np.where(m1, dx, rdx)
            rdy = np.where(m1, dy, rdy)
    return np.sqrt(f1), np.sqrt(f2), cid, cang, rdx, rdy


def smoothstep(e0, e1, x):
    if e0 == e1:
        return (x >= e0).astype(np.float32)
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return (t * t * (3.0 - 2.0 * t)).astype(np.float32)


def lin_to_srgb_u8(rgb_lin):
    c = np.clip(rgb_lin, 0.0, 1.0)
    s = np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(np.maximum(c, 1e-7), 1.0 / 2.4) - 0.055)
    return np.clip(np.rint(s * 255.0), 0, 255).astype(np.uint8)


def srgb_f_to_u8(rgb_srgb):
    return np.clip(np.rint(np.clip(rgb_srgb, 0.0, 1.0) * 255.0), 0, 255).astype(np.uint8)


def hex_rgb(h):
    h = h.lstrip("#")
    return np.array([int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)], dtype=np.float32) / 255.0


def sobel_normal_from_height(hgt, strength=2.0):
    """Periodic 3x3 Sobel OpenGL tangent-space normal map (+X right, +Y up, +Z out)."""
    h = hgt.astype(np.float32)
    tl = np.roll(np.roll(h, 1, axis=0), 1, axis=1)
    tc = np.roll(h, 1, axis=0)
    tr = np.roll(np.roll(h, 1, axis=0), -1, axis=1)
    ml = np.roll(h, 1, axis=1)
    mr = np.roll(h, -1, axis=1)
    bl = np.roll(np.roll(h, -1, axis=0), 1, axis=1)
    bc = np.roll(h, -1, axis=0)
    br = np.roll(np.roll(h, -1, axis=0), -1, axis=1)

    ns = np.float32(strength * 0.25)
    hx = ((tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl)) * ns
    hy = ((bl + 2.0 * bc + br) - (tl + 2.0 * tc + tr)) * ns
    inv_l = 1.0 / np.sqrt(hx * hx + hy * hy + 1.0)
    nx = -hx * inv_l
    ny = hy * inv_l
    nz = inv_l
    out = np.empty((h.shape[0], h.shape[1], 3), dtype=np.uint8)
    out[..., 0] = np.clip(np.rint((nx * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    out[..., 1] = np.clip(np.rint((ny * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    out[..., 2] = np.clip(np.rint((nz * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    return out


def pack_mr(rough, metal, ao=None):
    """glTF 2.0 ORM packing: R=AO, G=Roughness, B=Metalness (Linear)."""
    h, w = rough.shape
    out = np.empty((h, w, 3), dtype=np.uint8)
    if ao is None:
        out[..., 0] = 255
    else:
        out[..., 0] = np.clip(np.rint(np.clip(ao, 0.55, 1.0) * 255.0), 0, 255).astype(np.uint8)
    out[..., 1] = np.clip(np.rint(np.clip(rough, 0.04, 0.99) * 255.0), 0, 255).astype(np.uint8)
    out[..., 2] = np.clip(np.rint(np.clip(metal, 0.0, 1.0) * 255.0), 0, 255).astype(np.uint8)
    return out


def periodic_box_blur(arr, radius):
    """Fast periodic separable box blur via FFT or roll-mean for seamless AO/delight."""
    if radius <= 0:
        return arr
    f = np.fft.rfft2(arr, axes=(0, 1))
    h, w = arr.shape[:2]
    ky = np.fft.fftfreq(h)[:, None]
    kx = np.fft.rfftfreq(w)[None, :]
    sigma = float(radius) / float(h)
    filt = np.exp(-2.0 * (math.pi * sigma) ** 2 * (kx * kx + ky * ky) * (h * h))
    if arr.ndim == 3:
        filt = filt[..., None]
    return np.fft.irfft2(f * filt, s=(h, w), axes=(0, 1)).astype(np.float32)


def make_uv(size):
    lin = (np.arange(size, dtype=np.float32) + 0.5) / float(size)
    u, v = np.meshgrid(lin, lin)
    return u, v


def draw_supersampled(size, fn, mode="RGB", bg=(0, 0, 0), ss=2):
    im = Image.new(mode, (size * ss, size * ss), bg)
    draw = ImageDraw.Draw(im, "RGBA" if mode == "RGB" else mode)
    fn(draw, size * ss, ss)
    if ss > 1:
        im = im.resize((size, size), Image.Resampling.LANCZOS)
    return np.asarray(im, dtype=np.float32) / 255.0


# ======================================================================
# 2. Google Flow Raw Image Processor (Seamless + Delight + PBR Extraction)
# ======================================================================
FLOW_PROFILES = {
    # Base PBR profiles: (normal_strength, r_min, r_max, m_min, m_max, invert_r, delight)
    "steel_stamped":  (1.9, 0.26, 0.62, 0.78, 0.95, True,  0.30),
    "steel_machined": (1.6, 0.22, 0.48, 0.85, 0.96, True,  0.30),
    "wood_birch":     (2.0, 0.28, 0.64, 0.02, 0.05, True,  0.22),
    "polymer_mil":    (1.8, 0.54, 0.78, 0.03, 0.07, True,  0.32),
    "grip_checkered": (3.0, 0.48, 0.84, 0.04, 0.10, True,  0.25),
    "camo_ct":        (2.1, 0.78, 0.95, 0.02, 0.05, False, 0.20),
    "camo_t":         (2.3, 0.80, 0.96, 0.01, 0.04, False, 0.20),
    "glove_tactical": (2.3, 0.48, 0.76, 0.06, 0.18, True,  0.28),
    # Skin PBR profiles
    "asiimov":        (2.2, 0.22, 0.62, 0.12, 0.28, True,  0.18),
    "fade":           (1.2, 0.12, 0.24, 0.90, 0.98, True,  0.10),
    "dragon":         (2.6, 0.18, 0.56, 0.48, 0.88, True,  0.16),
    "doppler":        (1.1, 0.09, 0.22, 0.92, 0.98, True,  0.12),
    "printstream":    (2.1, 0.16, 0.68, 0.12, 0.34, True,  0.15),
    "cyber":          (2.4, 0.14, 0.52, 0.20, 0.72, True,  0.16),
    "arctic":         (1.8, 0.24, 0.66, 0.12, 0.34, True,  0.16),
    "gold":           (2.7, 0.12, 0.52, 0.76, 0.99, True,  0.16),
    "mars_forge":     (3.2, 0.12, 0.84, 0.08, 0.56, True,  0.18),
    "nebula_carbon":  (2.4, 0.16, 0.46, 0.52, 0.92, True,  0.18),
    "orbital_white":  (2.4, 0.14, 0.64, 0.10, 0.84, True,  0.16),
}


def find_raw_image(group, tex_id, suffix=""):
    exts = (".png", ".webp", ".jpg", ".jpeg")
    candidates = [
        RAW_DIR / group / f"{tex_id}{suffix}{ext}" for ext in exts
    ] + [
        RAW_DIR / f"{tex_id}{suffix}{ext}" for ext in exts
    ]
    for p in candidates:
        if p.exists() and p.is_file() and p.stat().st_size > 256:
            return p
    return None


def make_seamless_if_needed(img_f, band=0.12, threshold=2.4):
    """Heal AI boundary seams using half-offset smooth diamond blend only if a real seam is detected."""
    h, w, _ = img_f.shape
    edge_h = np.mean(np.abs(img_f[:, 0, :] - img_f[:, -1, :]))
    edge_v = np.mean(np.abs(img_f[0, :, :] - img_f[-1, :, :]))
    inter_h = np.mean(np.abs(img_f[:, 1:, :] - img_f[:, :-1, :])) + 1e-5
    inter_v = np.mean(np.abs(img_f[1:, :, :] - img_f[:-1, :, :])) + 1e-5
    seam_ratio = max(edge_h / inter_h, edge_v / inter_v)
    if seam_ratio < threshold:
        return img_f

    # Smooth cosine mask: 1.0 in interior, smoothly tapers to 0.0 at outer border
    u, v = make_uv(w)
    dx = np.minimum(u, 1.0 - u)
    dy = np.minimum(v, 1.0 - v)
    wx = 0.5 - 0.5 * np.cos(np.clip(dx / band, 0.0, 1.0) * math.pi)
    wy = 0.5 - 0.5 * np.cos(np.clip(dy / band, 0.0, 1.0) * math.pi)
    mask = (wx * wy)[..., None]

    shifted = np.roll(np.roll(img_f, h // 2, axis=0), w // 2, axis=1)
    # Match local mean to prevent brightness dip at seam
    diff = np.mean(img_f, axis=(0, 1), keepdims=True) - np.mean(shifted, axis=(0, 1), keepdims=True)
    healed = img_f * mask + np.clip(shifted + diff, 0.0, 1.0) * (1.0 - mask)
    return np.clip(healed, 0.0, 1.0).astype(np.float32)


def make_seamless_diagonal_fade(img_f):
    """Convert a non-periodic diagonal anodized gradient into a 100% seamless periodic diagonal
    gradient preserving the exact raw AI color ramp and high-frequency brushed metallic grain."""
    h, w, _ = img_f.shape
    # Sample exact anti-diagonal average along the primary gradient axis (u + v)
    u, v = make_uv(w)
    # Determine whether gradient varies stronger along (u+v) or (u-v)
    c_tl = np.mean(img_f[: h // 6, : w // 6, :], axis=(0, 1))
    c_br = np.mean(img_f[-h // 6 :, -w // 6 :, :], axis=(0, 1))
    c_tr = np.mean(img_f[: h // 6, -w // 6 :, :], axis=(0, 1))
    c_bl = np.mean(img_f[-h // 6 :, : w // 6, :], axis=(0, 1))
    d_main = float(np.linalg.norm(c_br - c_tl))
    d_anti = float(np.linalg.norm(c_bl - c_tr))

    bins = 256
    if d_main >= d_anti:
        diag_coord = (u + v) * 0.5
        phase = (u + v) % 1.0
    else:
        diag_coord = (u + (1.0 - v)) * 0.5
        phase = (u - v) % 1.0

    idx = np.clip((diag_coord * (bins - 1)).astype(np.int32), 0, bins - 1)
    ramp = np.zeros((bins, 3), dtype=np.float32)
    counts = np.bincount(idx.ravel(), minlength=bins).astype(np.float32)
    for c in range(3):
        sums = np.bincount(idx.ravel(), weights=img_f[..., c].ravel(), minlength=bins)
        ramp[:, c] = sums / np.maximum(counts, 1.0)
    # Trim noisy outer 4% endpoints and interpolate smoothly over a continuous cosine wave
    ramp_core = ramp[10 : bins - 10]
    t_core = np.linspace(0.0, 1.0, len(ramp_core), dtype=np.float32)
    wave = 0.5 - 0.5 * np.cos(phase * TWO_PI)
    base_grad = np.empty_like(img_f)
    for c in range(3):
        base_grad[..., c] = np.interp(wave, t_core, ramp_core[:, c])

    # Preserve exact AI high-frequency brushed metal / flake detail via seamless high-pass
    low = np.empty_like(img_f)
    for c in range(3):
        low[..., c] = np.interp(diag_coord, np.linspace(0.0, 1.0, bins, dtype=np.float32), ramp[:, c])
    hp = img_f - low
    hp_seamless = make_seamless_if_needed(np.clip(hp + 0.5, 0.0, 1.0), band=0.10, threshold=1.25) - 0.5
    return np.clip(base_grad + hp_seamless * 0.85, 0.0, 1.0).astype(np.float32)


def rgb_to_hsv(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    df = mx - mn
    h = np.zeros_like(mx)
    nz = df > 1e-5
    m_r = nz & (mx == r)
    m_g = nz & (mx == g) & (~m_r)
    m_b = nz & (~m_r) & (~m_g)
    h = np.where(m_r, ((g - b) / np.where(nz, df, 1.0)) % 6.0, h)
    h = np.where(m_g, ((b - r) / np.where(nz, df, 1.0)) + 2.0, h)
    h = np.where(m_b, ((r - g) / np.where(nz, df, 1.0)) + 4.0, h)
    h = (h / 6.0) % 1.0
    s = np.where(mx > 1e-5, df / np.maximum(mx, 1e-5), 0.0)
    return h, s, mx


def process_flow_raw(group, tex_id, raw_path):
    im = Image.open(raw_path).convert("RGB")
    w0, h0 = im.size
    if w0 != h0:
        side = min(w0, h0)
        left = (w0 - side) // 2
        top = (h0 - side) // 2
        im = im.crop((left, top, left + side, top + side))
    im = im.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    alb = np.asarray(im, dtype=np.float32) / 255.0

    # Gentle low-frequency delighting so tiled PBR has even exposure
    n_str, r_min, r_max, m_min, m_max, inv_r, delight = FLOW_PROFILES[tex_id]
    if tex_id == "fade":
        alb = make_seamless_diagonal_fade(alb)
    else:
        if delight > 0:
            low = periodic_box_blur(alb, SIZE * 0.14)
            mean_col = np.mean(alb, axis=(0, 1), keepdims=True)
            alb = np.clip(alb + (mean_col - low) * delight, 0.0, 1.0)
        alb = make_seamless_if_needed(alb)

    # Check for optional auxiliary raw maps from Flow
    lum = 0.2126 * alb[..., 0] + 0.7152 * alb[..., 1] + 0.0722 * alb[..., 2]
    h_hsv, s_hsv, v_hsv = rgb_to_hsv(alb)

    # Multi-scale height extraction (mid structure + crisp micro detail)
    low_h = periodic_box_blur(lum, SIZE * 0.06)
    mid_h = periodic_box_blur(lum, SIZE * 0.012)
    detail = (lum - mid_h) * 1.45 + (mid_h - low_h) * 0.75
    height = np.clip(0.5 + detail * 1.85 + (lum - np.mean(lum)) * 0.35, 0.0, 1.0)

    # Material-specific height / MR / emissive refinement
    emissive_u8 = None
    if tex_id == "mars_forge":
        # Hot red/orange/yellow lava fissures are recessed & emissive
        warm_hue = (h_hsv < 0.16) | (h_hsv > 0.94)
        lava_mask = smoothstep(0.38, 0.72, s_hsv) * smoothstep(0.28, 0.62, v_hsv) * warm_hue.astype(np.float32)
        height = np.clip(height * (1.0 - 0.55 * lava_mask) - 0.28 * lava_mask, 0.0, 1.0)
        rough = np.clip(0.74 - 0.24 * smoothstep(0.08, 0.34, lum) - 0.62 * lava_mask, 0.09, 0.88)
        metal = np.clip((0.26 + 0.36 * smoothstep(0.10, 0.36, lum)) * (1.0 - lava_mask), 0.04, 0.68)
        glow_rgb = alb * np.clip(lava_mask * 1.45, 0.0, 1.0)[..., None]
        glow_halo = periodic_box_blur(glow_rgb, SIZE * 0.008) * 0.55
        emissive_u8 = srgb_f_to_u8(np.clip(glow_rgb * 1.15 + glow_halo, 0.0, 1.0))
    elif tex_id == "cyber":
        cyan_or_mag = ((h_hsv > 0.43) & (h_hsv < 0.65)) | ((h_hsv > 0.76) & (h_hsv < 0.98))
        neon_mask = smoothstep(0.28, 0.58, s_hsv) * smoothstep(0.24, 0.56, v_hsv) * cyan_or_mag.astype(np.float32)
        height = np.clip(height + 0.24 * neon_mask, 0.0, 1.0)
        rough = np.clip(0.48 - 0.14 * lum - 0.34 * neon_mask, 0.10, 0.68)
        metal = np.clip(0.70 * (1.0 - 0.82 * neon_mask), 0.10, 0.80)
        # Boost glowing neon saturation cleanly while keeping dark hex chassis pure #000
        boosted = np.clip(alb * 1.45, 0.0, 1.0)
        glow_rgb = boosted * np.clip(neon_mask * 1.45, 0.0, 1.0)[..., None]
        glow_halo = periodic_box_blur(glow_rgb, SIZE * 0.006) * 0.55
        emi_final = np.clip(glow_rgb * 1.15 + glow_halo, 0.0, 1.0)
        emi_final = np.where(emi_final < 0.015, 0.0, emi_final)
        emissive_u8 = srgb_f_to_u8(emi_final)
    elif tex_id == "orbital_white":
        cyan_excess = np.minimum(alb[..., 1], alb[..., 2]) - alb[..., 0]
        ice_blue = (h_hsv > 0.45) & (h_hsv < 0.66)
        led_mask = smoothstep(0.055, 0.145, cyan_excess) * smoothstep(0.48, 0.72, v_hsv) * ice_blue.astype(np.float32)
        dark_ti = smoothstep(0.66, 0.34, lum) * (1.0 - led_mask)
        rough = np.clip(0.38 - 0.10 * dark_ti - 0.26 * led_mask + (0.5 - lum) * 0.12, 0.10, 0.74)
        metal = np.clip(0.12 + 0.74 * dark_ti * (1.0 - led_mask), 0.08, 0.88)
        ice_col = np.array([0.24, 0.88, 1.00], dtype=np.float32)
        core_col = np.array([0.75, 0.98, 1.00], dtype=np.float32)
        glow_rgb = ice_col * led_mask[..., None] + (core_col - ice_col) * (led_mask ** 2)[..., None]
        glow_halo = periodic_box_blur(glow_rgb, SIZE * 0.005) * 0.40
        emi_final = np.clip(glow_rgb * 1.10 + glow_halo, 0.0, 1.0)
        emi_final = np.where(emi_final < 0.015, 0.0, emi_final)
        emissive_u8 = srgb_f_to_u8(emi_final)
    elif tex_id == "asiimov":
        is_orange = (h_hsv < 0.12) & (s_hsv > 0.45)
        is_dark = lum < 0.26
        rough = np.where(is_orange, 0.25, np.where(is_dark, 0.60, 0.36)).astype(np.float32)
        rough = np.clip(rough + (0.5 - height) * 0.12, 0.16, 0.82)
        metal = np.where(is_orange, 0.24, np.where(is_dark, 0.14, 0.16)).astype(np.float32)
    elif tex_id == "printstream":
        is_dark = smoothstep(0.42, 0.18, lum)
        rough = np.clip(0.18 + 0.52 * is_dark + (0.5 - height) * 0.10, 0.12, 0.82)
        metal = np.clip(0.30 - 0.18 * is_dark, 0.08, 0.40)
    elif tex_id == "nebula_carbon":
        is_gold = (h_hsv > 0.08) & (h_hsv < 0.18) & (s_hsv > 0.35) & (v_hsv > 0.48)
        rough = np.clip(0.42 - 0.22 * lum - 0.14 * is_gold.astype(np.float32), 0.14, 0.56)
        metal = np.clip(0.54 + 0.26 * s_hsv + 0.35 * is_gold.astype(np.float32), 0.46, 0.96)
    else:
        t = (1.0 - lum) if inv_r else lum
        rough = np.clip(r_min + (r_max - r_min) * np.clip(0.65 * t + 0.35 * (1.0 - height), 0.0, 1.0), 0.06, 0.97)
        metal = np.clip(m_min + (m_max - m_min) * np.clip(0.60 * lum + 0.40 * height, 0.0, 1.0), 0.0, 0.99)

    ao = np.clip(0.76 + 0.24 * smoothstep(0.15, 0.72, height), 0.65, 1.0)
    normal_u8 = sobel_normal_from_height(height, strength=n_str)

    # Override with optional Flow native normal / emissive if supplied
    raw_nrm = find_raw_image(group, tex_id, "_normal")
    if raw_nrm:
        nim = Image.open(raw_nrm).convert("RGB").resize((SIZE, SIZE), Image.Resampling.LANCZOS)
        normal_u8 = np.asarray(nim, dtype=np.uint8)
    if tex_id in EMISSIVE_SKINS:
        raw_emi = find_raw_image(group, tex_id, "_emissive")
        if raw_emi:
            eim = Image.open(raw_emi).convert("RGB").resize((SIZE, SIZE), Image.Resampling.LANCZOS)
            emissive_u8 = np.asarray(eim, dtype=np.uint8)

    return {
        "albedo": srgb_f_to_u8(alb),
        "normal": normal_u8,
        "mr": pack_mr(rough, metal, ao),
        "emissive": emissive_u8,
    }


# ======================================================================
# 3. Studio-Grade Seamless Procedural PBR Fallback Generators (512x512)
# ======================================================================
def synth_base(tex_id):
    u, v = make_uv(SIZE)

    if tex_id == "steel_stamped":
        patina = fbm2(u, v, 6, 6, 4, 101)
        brush = fbm2(u, v, 4, 64, 3, 131)
        grain = vnoise2(u, v, 192, 192, 163)
        fine = vnoise2(u, v, 384, 384, 197)
        scr_h = vnoise2(u, v, 6, 192, 229)
        scr_d = vnoise2((u + v * 0.35) % 1.0, (v - u * 0.15) % 1.0, 12, 160, 251)
        scratch = np.clip((scr_h - 0.87) * 9.0, 0.0, 1.0) + np.clip((scr_d - 0.91) * 10.0, 0.0, 1.0)
        scratch = np.clip(scratch, 0.0, 1.0)
        pit = smoothstep(0.84, 0.94, vnoise2(u, v, 128, 128, 281))
        tone = np.clip(0.22 + 0.12 * patina + 0.06 * brush + 0.03 * grain + 0.02 * fine + 0.18 * scratch - 0.07 * pit, 0.11, 0.68)
        alb = np.stack([tone * 0.93, tone * 0.98, tone * 1.08], axis=-1)
        rough = np.clip(0.46 + 0.16 * (1.0 - patina) + 0.06 * (grain - 0.5) - 0.26 * scratch + 0.18 * pit, 0.16, 0.78)
        metal = np.clip(0.85 + 0.11 * scratch - 0.09 * (1.0 - patina) - 0.12 * pit, 0.68, 0.97)
        hgt = np.clip(0.50 + 0.18 * brush + 0.14 * grain + 0.10 * patina + 0.08 * fine - 0.24 * pit - 0.18 * scratch, 0.02, 1.0)
        ao = np.clip(0.82 + 0.18 * (1.0 - pit), 0.70, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 1.9), "mr": pack_mr(rough, metal, ao)}

    if tex_id == "steel_machined":
        # Precision CNC horizontal milling tracks + dark anodized satin bead-blast
        mill1 = 0.5 + 0.5 * np.sin((v * 128.0 + 0.35 * fbm2(u, v, 8, 8, 2, 307)) * TWO_PI)
        mill2 = vnoise2(u, v, 6, 256, 331)
        anod = fbm2(u, v, 8, 8, 4, 353)
        bead = vnoise2(u, v, 256, 256, 379)
        wear = smoothstep(0.86, 0.96, vnoise2(u, v, 8, 128, 401))
        tone = np.clip(0.18 + 0.09 * anod + 0.05 * mill2 + 0.025 * mill1 + 0.025 * bead + 0.16 * wear, 0.10, 0.58)
        alb = np.stack([tone * 0.95, tone * 0.99, tone * 1.07], axis=-1)
        rough = np.clip(0.34 + 0.11 * (1.0 - anod) + 0.06 * (1.0 - mill2) + 0.04 * (bead - 0.5) - 0.15 * wear, 0.16, 0.60)
        metal = np.clip(0.90 + 0.06 * wear - 0.05 * (1.0 - anod), 0.80, 0.98)
        hgt = np.clip(0.48 + 0.16 * mill1 + 0.18 * mill2 + 0.12 * bead + 0.08 * anod - 0.14 * wear, 0.05, 1.0)
        ao = np.clip(0.86 + 0.14 * mill1, 0.78, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 1.65), "mr": pack_mr(rough, metal, ao)}

    if tex_id == "wood_birch":
        # Russian lacquered laminated birch (warm chestnut-amber rings + ply bands + wood pores)
        warp1 = (fbm2(u, v, 4, 4, 4, 503) - 0.5) * 0.34
        warp2 = (fbm2(u, v, 8, 4, 3, 523) - 0.5) * 0.14
        ring_phase = (v * 10.0 + warp1 * 8.0 + warp2 * 4.0) * TWO_PI
        ring = np.power(0.5 + 0.5 * np.sin(ring_phase), 1.35)
        ply = 0.5 + 0.5 * np.sin((v * 4.0 + warp1 * 1.4) * TWO_PI)
        fiber = vnoise2(u, v, 16, 256, 547)
        pore = smoothstep(0.82, 0.94, vnoise2(u, v, 48, 256, 571))
        stain = fbm2(u, v, 4, 8, 3, 599)
        t = np.clip(0.54 * ring + 0.22 * ply + 0.16 * stain + 0.08 * fiber, 0.0, 1.0)
        r = (0.10 + 0.34 * t) * (0.90 + 0.15 * fiber) * (1.0 - 0.38 * pore)
        g = (0.036 + 0.145 * t) * (0.90 + 0.14 * fiber) * (1.0 - 0.40 * pore)
        b = (0.012 + 0.044 * t) * (0.92 + 0.12 * fiber) * (1.0 - 0.42 * pore)
        alb_u8 = lin_to_srgb_u8(np.stack([r, g, b], axis=-1))
        rough = np.clip(0.28 + 0.24 * (1.0 - t) + 0.24 * pore + 0.05 * (1.0 - fiber), 0.22, 0.78)
        metal = np.full_like(rough, 0.03)
        hgt = np.clip(0.48 + 0.22 * ring + 0.14 * fiber + 0.08 * ply - 0.34 * pore, 0.04, 1.0)
        ao = np.clip(0.84 + 0.16 * (1.0 - pore), 0.70, 1.0)
        return {"albedo": alb_u8, "normal": sobel_normal_from_height(hgt, 2.0), "mr": pack_mr(rough, metal, ao)}

    if tex_id == "polymer_mil":
        # MIL-SPEC glass-filled nylon matte stippled polymer
        cloud = fbm2(u, v, 6, 6, 4, 613)
        st1 = vnoise2(u, v, 128, 128, 631)
        st2 = vnoise2(u, v, 256, 256, 653)
        st3 = vnoise2(u, v, 384, 384, 677)
        stipple = 0.46 * st1 + 0.34 * st2 + 0.20 * st3
        f1, f2, _, _, _, _ = worley_periodic(u, v, 64, 64, 701)
        pebble = smoothstep(0.05, 0.55, f2 - f1)
        fleck = smoothstep(0.92, 0.98, st3) * 0.05
        tone = np.clip(0.155 + 0.055 * cloud + 0.045 * stipple + 0.025 * pebble + fleck, 0.11, 0.32)
        alb = np.stack([tone * 0.96, tone * 0.99, tone * 1.06], axis=-1)
        rough = np.clip(0.60 + 0.14 * (1.0 - pebble) + 0.08 * (1.0 - stipple) + 0.06 * (cloud - 0.5), 0.48, 0.86)
        metal = np.full_like(rough, 0.04)
        hgt = np.clip(0.22 + 0.46 * stipple + 0.24 * pebble + 0.08 * cloud, 0.0, 1.0)
        ao = np.clip(0.80 + 0.20 * pebble, 0.72, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 1.9), "mr": pack_mr(rough, metal, ao)}

    if tex_id == "grip_checkered":
        # 45-degree crisp pyramidal diamond knurling + vulcanized tactical rubber/bakelite swirl
        freq = 32.0
        d1 = np.abs(np.mod((u + v) * freq, 1.0) - 0.5) * 2.0
        d2 = np.abs(np.mod((u - v + 4.0) * freq, 1.0) - 0.5) * 2.0
        pyr = np.clip(1.0 - np.maximum(d1, d2), 0.0, 1.0)
        pyr_crisp = smoothstep(0.04, 0.92, pyr)
        swirl = fbm2(u, v, 8, 8, 4, 733)
        grain = vnoise2(u, v, 256, 256, 757)
        # Warm dark charcoal-bakelite tone compatible with both AK bakelite & modern tactical pistols
        base = 0.12 + 0.10 * pyr_crisp + 0.04 * swirl + 0.02 * grain
        alb = np.stack([base * 1.12, base * 0.95, base * 0.90], axis=-1)
        rough = np.clip(0.82 - 0.28 * pyr_crisp + 0.08 * (1.0 - swirl) + 0.05 * (grain - 0.5), 0.42, 0.92)
        metal = np.clip(0.04 + 0.04 * pyr_crisp, 0.02, 0.10)
        hgt = np.clip(0.08 + 0.82 * pyr_crisp + 0.07 * grain + 0.03 * swirl, 0.0, 1.0)
        ao = np.clip(0.62 + 0.38 * pyr_crisp, 0.58, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 3.3), "mr": pack_mr(rough, metal, ao)}

    if tex_id == "camo_ct":
        # CS2 urban dark navy-slate tactical ripstop digital camo + kevlar twill
        gx1 = np.floor(u * 24.0).astype(np.int32)
        gy1 = np.floor(v * 24.0).astype(np.int32)
        gx2 = np.floor(u * 48.0).astype(np.int32)
        gy2 = np.floor(v * 48.0).astype(np.int32)
        n = fbm2(u, v, 4, 4, 4, 811) + (_hash2(gx1, gy1, 823) - 0.5) * 0.24 + (_hash2(gx2, gy2, 839) - 0.5) * 0.10
        c0 = hex_rgb("#18202c")
        c1 = hex_rgb("#243144")
        c2 = hex_rgb("#37475e")
        c3 = hex_rgb("#4f5f74")
        alb = np.where(n[..., None] < 0.36, c0, np.where(n[..., None] < 0.50, c1, np.where(n[..., None] < 0.65, c2, c3)))
        # Ripstop reinforcement grid + fine cordura diagonal twill
        px = np.arange(SIZE)[None, :]
        py = np.arange(SIZE)[:, None]
        rip = (((px % 10) == 0) | ((py % 10) == 0)).astype(np.float32)
        twill = 0.5 + 0.5 * np.sin((u * 128.0 + v * 128.0) * TWO_PI)
        thread = 0.5 + 0.5 * np.sin((u * 256.0) * TWO_PI) * np.sin((v * 256.0) * TWO_PI)
        fine = vnoise2(u, v, 256, 256, 859)
        weave = 0.45 * twill + 0.30 * rip + 0.25 * thread
        alb = np.clip(alb * (0.86 + 0.18 * weave + 0.05 * fine)[..., None], 0.0, 1.0)
        rough = np.clip(0.84 + 0.10 * (1.0 - rip) + 0.04 * (fine - 0.5), 0.76, 0.96)
        metal = np.full_like(rough, 0.03)
        hgt = np.clip(0.24 + 0.34 * twill + 0.28 * rip + 0.14 * thread + 0.06 * fine, 0.0, 1.0)
        ao = np.clip(0.80 + 0.20 * weave, 0.74, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 2.1), "mr": pack_mr(rough, metal, ao)}

    if tex_id == "camo_t":
        # CS2 arid desert multi-terrain tactical coarse canvas + dusty weave
        w_u = (u + (fbm2(u, v, 4, 4, 3, 907) - 0.5) * 0.18) % 1.0
        w_v = (v + (fbm2(u, v, 4, 4, 3, 929) - 0.5) * 0.18) % 1.0
        n1 = fbm2(w_u, w_v, 4, 4, 4, 947)
        n2 = fbm2(w_u, w_v, 8, 8, 3, 971)
        c_earth = hex_rgb("#59422d")
        c_olive = hex_rgb("#696444")
        c_sand  = hex_rgb("#9a825d")
        c_tan   = hex_rgb("#b59f7a")
        alb = np.where(n1[..., None] < 0.40, c_earth, np.where(n1[..., None] < 0.55, c_sand, np.where(n2[..., None] > 0.54, c_olive, c_tan)))
        # Heavy coarse tactical canvas basket-weave
        wx = 0.5 + 0.5 * np.sin(u * 128.0 * TWO_PI)
        wy = 0.5 + 0.5 * np.sin(v * 128.0 * TWO_PI)
        checker = ((np.floor(u * 128.0).astype(np.int32) + np.floor(v * 128.0).astype(np.int32)) & 1).astype(np.float32)
        basket = np.where(checker > 0.5, wx, wy)
        px = np.arange(SIZE)[None, :]
        py = np.arange(SIZE)[:, None]
        rip = (((px % 12) == 0) | ((py % 12) == 0)).astype(np.float32)
        dust = fbm2(u, v, 16, 16, 3, 991)
        fine = vnoise2(u, v, 256, 256, 1009)
        weave = 0.65 * basket + 0.25 * rip + 0.10 * fine
        alb = np.clip(alb * (0.84 + 0.20 * weave + 0.08 * dust)[..., None], 0.0, 1.0)
        rough = np.clip(0.86 + 0.09 * (1.0 - basket) + 0.04 * dust, 0.78, 0.97)
        metal = np.full_like(rough, 0.02)
        hgt = np.clip(0.18 + 0.50 * basket + 0.22 * rip + 0.10 * fine, 0.0, 1.0)
        ao = np.clip(0.76 + 0.24 * weave, 0.70, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 2.4), "mr": pack_mr(rough, metal, ao)}

    if tex_id == "glove_tactical":
        # Charcoal tactical sheepskin leather + subtle kevlar/carbon knuckle weave texture
        f1, f2, cid, _, _, _ = worley_periodic(u, v, 48, 48, 1103)
        cell_edge = smoothstep(0.02, 0.26, f2 - f1)
        crease = fbm2(u, v, 8, 8, 4, 1129)
        fine = vnoise2(u, v, 256, 256, 1151)
        # Micro carbon-kevlar 2x2 twill undertone
        twill_band = np.mod(np.floor(u * 64.0).astype(np.int32) + np.floor(v * 64.0).astype(np.int32), 4)
        cf_weave = np.where(twill_band < 2, 0.5 + 0.5 * np.sin(u * 64.0 * TWO_PI), 0.5 + 0.5 * np.sin(v * 64.0 * TWO_PI))
        micro = 0.62 * cell_edge + 0.28 * cf_weave + 0.10 * fine
        tone = np.clip(0.105 + 0.065 * micro + 0.035 * crease + 0.02 * cid, 0.06, 0.28)
        alb = np.stack([tone * 0.95, tone * 0.98, tone * 1.06], axis=-1)
        rough = np.clip(0.70 - 0.18 * cell_edge - 0.08 * cf_weave + 0.08 * (1.0 - crease), 0.42, 0.84)
        metal = np.clip(0.08 + 0.09 * cf_weave, 0.04, 0.22)
        hgt = np.clip(0.14 + 0.52 * cell_edge + 0.22 * cf_weave + 0.12 * crease, 0.0, 1.0)
        ao = np.clip(0.72 + 0.28 * cell_edge, 0.65, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 2.5), "mr": pack_mr(rough, metal, ao)}

    raise ValueError(f"Unknown base texture: {tex_id}")


def synth_skin(skin_id):
    u, v = make_uv(SIZE)

    # ---- 1. Asiimov ----
    if skin_id == "asiimov":
        def draw_asiimov(d, s, ss, mode):
            k = s / 512.0
            bg_c = (238, 241, 246) if mode == "alb" else (92, 92, 92) if mode == "rgh" else (148, 148, 148)
            d.rectangle([0, 0, s, s], fill=bg_c)
            # Subtle ceramic tonal bands
            if mode == "alb":
                d.rectangle([0, int(112*k), s, int(218*k)], fill=(229, 234, 242))
            # Safety orange geometric wedges (seamless wrap across X)
            orange_c = (255, 102, 20) if mode == "alb" else (62, 62, 62) if mode == "rgh" else (164, 164, 164)
            orange_hi = (255, 128, 38) if mode == "alb" else (58, 58, 58) if mode == "rgh" else (172, 172, 172)
            d.polygon([(0, 44*k), (296*k, 44*k), (212*k, 192*k), (0, 192*k)], fill=orange_c)
            d.polygon([(0, 44*k), (280*k, 44*k), (264*k, 72*k), (0, 72*k)], fill=orange_hi)
            d.polygon([(328*k, 256*k), (s, 256*k), (s, 396*k), (248*k, 396*k)], fill=orange_c)
            d.rectangle([0, int(14*k), s, int(24*k)], fill=orange_c)
            # Matte carbon-black wedges & lower armor rail
            blk_c = (22, 25, 31) if mode == "alb" else (160, 160, 160) if mode == "rgh" else (112, 112, 112)
            d.polygon([(314*k, 44*k), (452*k, 44*k), (368*k, 192*k), (230*k, 192*k)], fill=blk_c)
            d.rectangle([0, int(418*k), s, s], fill=blk_c)
            d.polygon([(52*k, 256*k), (192*k, 256*k), (156*k, 308*k), (16*k, 308*k)], fill=blk_c)
            # Recessed panel seam grooves
            seam_c = (28, 32, 40) if mode == "alb" else (210, 210, 210) if mode == "rgh" else (32, 32, 32)
            lw = max(2, int(4 * k))
            d.line([(0, 224*k), (s, 224*k)], fill=seam_c, width=lw)
            d.line([(0, 416*k), (s, 416*k)], fill=seam_c, width=lw)
            d.line([(304*k, 44*k), (220*k, 192*k)], fill=seam_c, width=lw)
            d.line([(328*k, 256*k), (248*k, 396*k)], fill=seam_c, width=lw)
            # Sci-fi angled hazard stripes & crosshair stencil
            if mode == "alb":
                for i in range(7):
                    tx = (30 + i * 24) * k
                    d.polygon([(tx, 446*k), (tx + 10*k, 446*k), (tx + 2*k, 480*k), (tx - 8*k, 480*k)], fill=(255, 108, 24))
                # Precision crosshair & tactical stripes
                cx, cy = 436*k, 324*k
                d.line([(cx - 16*k, cy), (cx + 16*k, cy)], fill=(24, 28, 36), width=max(2, int(4*k)))
                d.line([(cx, cy - 16*k), (cx, cy + 16*k)], fill=(24, 28, 36), width=max(2, int(4*k)))
                d.ellipse([cx - 10*k, cy - 10*k, cx + 10*k, cy + 10*k], outline=(24, 28, 36), width=max(1, int(2.5*k)))
                # White tech bars on lower black plate
                for i in range(8):
                    bw = (8 if i % 3 == 0 else 4) * k
                    d.rectangle([288*k + i*18*k, 452*k, 288*k + i*18*k + bw, 474*k], fill=(235, 240, 248))
            # Recessed hex bolts
            for rx, ry in [(48, 356), (470, 112), (388, 464), (112, 118)]:
                r = 6.5 * k
                bc = (58, 64, 74) if mode == "alb" else (84, 84, 84) if mode == "rgh" else (42, 42, 42)
                d.ellipse([rx*k - r, ry*k - r, rx*k + r, ry*k + r], fill=bc)
                if mode == "hgt":
                    d.ellipse([rx*k - r*0.5, ry*k - r*0.5, rx*k + r*0.5, ry*k + r*0.5], fill=(170, 170, 170))

        alb = draw_supersampled(SIZE, lambda d, s, ss: draw_asiimov(d, s, ss, "alb"))
        rgh_im = draw_supersampled(SIZE, lambda d, s, ss: draw_asiimov(d, s, ss, "rgh"))[..., 0]
        hgt_im = draw_supersampled(SIZE, lambda d, s, ss: draw_asiimov(d, s, ss, "hgt"))[..., 0]
        grain = (vnoise2(u, v, 256, 256, 4101) - 0.5) * 0.035
        wear = fbm2(u, v, 12, 12, 3, 4111)
        alb = np.clip(alb + grain[..., None] + (wear[..., None] - 0.5) * 0.03, 0.0, 1.0)
        rough = np.clip(rgh_im + (wear - 0.5) * 0.08 + grain, 0.18, 0.86)
        # Orange slightly metallic satin, white ceramic low-metal, black matte
        is_orange = (alb[..., 0] > 0.75) & (alb[..., 2] < 0.25)
        metal = np.where(is_orange, 0.24, np.where(alb[..., 0] < 0.2, 0.14, 0.16)).astype(np.float32)
        hgt = np.clip(hgt_im + grain * 0.8, 0.0, 1.0)
        ao = np.clip(0.78 + 0.22 * smoothstep(0.15, 0.60, hgt), 0.70, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 2.4), "mr": pack_mr(rough, metal, ao)}

    # ---- 2. Fade ----
    if skin_id == "fade":
        # Seamless periodic diagonal titanium anodized rainbow gradient + fine metallic flakes
        t = (u + v) % 1.0
        stops = np.array([0.00, 0.20, 0.42, 0.64, 0.82, 1.00], dtype=np.float32)
        cols = np.array([
            hex_rgb("#4a1fe8"),
            hex_rgb("#9f20cc"),
            hex_rgb("#e82284"),
            hex_rgb("#ff682c"),
            hex_rgb("#ffda46"),
            hex_rgb("#4a1fe8"),
        ], dtype=np.float32)
        alb = np.empty((SIZE, SIZE, 3), dtype=np.float32)
        for c in range(3):
            alb[..., c] = np.interp(t, stops, cols[:, c])
        brush = vnoise2(u, v, 8, 256, 4201)
        flake = smoothstep(0.86, 0.99, vnoise2(u, v, 384, 384, 4219))
        sheen = fbm2(u, v, 6, 6, 3, 4231)
        alb = np.clip(alb * (0.92 + 0.12 * brush + 0.06 * sheen)[..., None] + flake[..., None] * 0.16, 0.0, 1.0)
        rough = np.clip(0.16 + 0.07 * (1.0 - brush) + 0.04 * (1.0 - sheen) - 0.06 * flake, 0.08, 0.30)
        metal = np.clip(0.93 + 0.05 * flake - 0.03 * (1.0 - brush), 0.86, 0.99)
        hgt = np.clip(0.45 + 0.35 * brush + 0.15 * flake + 0.05 * sheen, 0.0, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 1.25), "mr": pack_mr(rough, metal)}

    # ---- 3. Dragon Lore ----
    if skin_id == "dragon":
        def draw_dragon(d, s, ss, mode):
            k = s / 512.0
            # Vertical periodic antique-gold gradient background
            for y in range(s):
                vy = y / float(s)
                if mode == "alb":
                    w = 0.5 + 0.5 * math.sin((vy * TWO_PI) - 0.6)
                    r = int(118 + 104 * w)
                    g = int(76 + 96 * w)
                    b = int(20 + 48 * w)
                    d.line([(0, y), (s, y)], fill=(r, g, b))
                elif mode == "rgh":
                    d.line([(0, y), (s, y)], fill=(76, 76, 76))
                else:
                    d.line([(0, y), (s, y)], fill=(120, 120, 120))

            # Staggered embossed dragon scales (exact divisor for 4-way seamless tiling)
            sw, sh = 64.0 * k, 32.0 * k
            cols_n, rows_n = int(round(s / sw)), int(round(s / sh))
            for row in range(-1, rows_n + 2):
                shift = sw * 0.5 if (row & 1) else 0.0
                cy = row * sh
                for col in range(-1, cols_n + 2):
                    cx = col * sw + shift
                    rad = sw * 0.49
                    bbox = [cx - rad, cy - rad, cx + rad, cy + rad]
                    if mode == "alb":
                        d.arc(bbox, 0, 180, fill=(44, 20, 6, 165), width=max(2, int(5*k)))
                        r2 = sw * 0.41
                        d.arc([cx - r2, cy - r2 - 2*k, cx + r2, cy + r2 - 2*k], 14, 166, fill=(255, 232, 146, 130), width=max(1, int(2.6*k)))
                    elif mode == "rgh":
                        d.arc(bbox, 0, 180, fill=(158, 158, 158), width=max(2, int(5*k)))
                        r2 = sw * 0.38
                        d.arc([cx - r2, cy - r2 - 2*k, cx + r2, cy + r2 - 2*k], 14, 166, fill=(42, 42, 42), width=max(1, int(3*k)))
                    else:
                        d.arc(bbox, 0, 180, fill=(42, 42, 42), width=max(2, int(5*k)))
                        r2 = sw * 0.39
                        d.arc([cx - r2, cy - r2 - 2*k, cx + r2, cy + r2 - 2*k], 14, 166, fill=(198, 198, 198), width=max(1, int(3.8*k)))

            # Celtic braided antique gold borders (top & bottom seamless)
            for by in (20*k, s - 20*k):
                bc = (58, 28, 8) if mode == "alb" else (140, 140, 140) if mode == "rgh" else (58, 58, 58)
                d.line([(0, by), (s, by)], fill=bc, width=max(3, int(9*k)))
                pts = [(x, by + math.sin((x / s) * TWO_PI * 8.0) * 9.0 * k) for x in range(0, s + 4, max(2, int(6*k)))]
                wc = (248, 212, 114) if mode == "alb" else (48, 48, 48) if mode == "rgh" else (216, 216, 216)
                d.line(pts, fill=wc, width=max(2, int(3.5*k)))

            # Blazing crimson-gold dragon flame ribbon (seamless 3-period wrap across X)
            for ox in (-s, 0, s):
                pts_top = []
                pts_bot = []
                for step in range(33):
                    t = step / 32.0
                    px = ox + t * s
                    w1 = math.sin(t * TWO_PI) * 44.0 * k + math.sin(t * TWO_PI * 2.0 + 0.5) * 14.0 * k
                    w2 = math.sin(t * TWO_PI - 0.35) * 34.0 * k
                    pts_top.append((px, 268.0 * k - w1))
                    pts_bot.append((px, 344.0 * k - w2))
                poly = pts_top + list(reversed(pts_bot))
                if mode == "alb":
                    d.polygon(poly, fill=(214, 44, 16), outline=(255, 224, 118))
                    # Inner hot golden-orange flame lick
                    inner_t = [(p[0], p[1] + 18*k) for p in pts_top]
                    inner_b = [(p[0], p[1] - 18*k) for p in pts_bot]
                    d.polygon(inner_t + list(reversed(inner_b)), fill=(255, 116, 24))
                    d.line(pts_top, fill=(255, 232, 134), width=max(2, int(5*k)))
                    d.line(pts_bot, fill=(255, 218, 108), width=max(2, int(4*k)))
                elif mode == "rgh":
                    d.polygon(poly, fill=(56, 56, 56))
                    d.line(pts_top, fill=(34, 34, 34), width=max(2, int(5*k)))
                else:
                    d.polygon(poly, fill=(198, 198, 198))
                    d.line(pts_top, fill=(242, 242, 242), width=max(2, int(5*k)))

        alb = draw_supersampled(SIZE, lambda d, s, ss: draw_dragon(d, s, ss, "alb"))
        rgh_im = draw_supersampled(SIZE, lambda d, s, ss: draw_dragon(d, s, ss, "rgh"))[..., 0]
        hgt_im = draw_supersampled(SIZE, lambda d, s, ss: draw_dragon(d, s, ss, "hgt"))[..., 0]
        pat = fbm2(u, v, 8, 8, 4, 4301)
        flake = smoothstep(0.88, 0.99, vnoise2(u, v, 256, 256, 4327))
        alb = np.clip(alb * (0.88 + 0.22 * pat)[..., None] + flake[..., None] * np.array([0.16, 0.13, 0.05]), 0.0, 1.0)
        rough = np.clip(rgh_im + (0.5 - pat) * 0.14 - 0.08 * flake, 0.12, 0.72)
        is_red = (alb[..., 0] > 0.65) & (alb[..., 1] < 0.35)
        metal = np.where(is_red, 0.52, np.clip(0.82 - 0.24 * (1.0 - hgt_im), 0.45, 0.94)).astype(np.float32)
        hgt = np.clip(hgt_im + (pat - 0.5) * 0.08, 0.0, 1.0)
        ao = np.clip(0.72 + 0.28 * smoothstep(0.15, 0.65, hgt), 0.65, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 2.8), "mr": pack_mr(rough, metal, ao)}

    # ---- 4. Doppler Sapphire ----
    if skin_id == "doppler":
        w1 = fbm2(u, v, 4, 4, 4, 4409)
        w2 = fbm2(u, v, 8, 8, 3, 4423)
        wu = (u + (w1 - 0.5) * 0.28) % 1.0
        wv = (v + (w2 - 0.5) * 0.28) % 1.0
        swirl = 0.5 + 0.5 * np.sin((wu * 3.0 + wv * 2.0 + w1 * 2.2) * TWO_PI)
        smoke = fbm2(wu, wv, 6, 6, 4, 4447)
        t = np.clip(0.55 * swirl + 0.45 * smoke, 0.0, 1.0)
        stops = np.array([0.00, 0.28, 0.58, 0.82, 1.00], dtype=np.float32)
        cols = np.array([
            hex_rgb("#041038"),
            hex_rgb("#0b3bc4"),
            hex_rgb("#1c84ff"),
            hex_rgb("#66dcff"),
            hex_rgb("#c4f6ff"),
        ], dtype=np.float32)
        alb = np.empty((SIZE, SIZE, 3), dtype=np.float32)
        for c in range(3):
            alb[..., c] = np.interp(t, stops, cols[:, c])
        flake = smoothstep(0.84, 0.99, vnoise2(u, v, 384, 384, 4463))
        alb = np.clip(alb + flake[..., None] * np.array([0.14, 0.22, 0.28]), 0.0, 1.0)
        rough = np.clip(0.10 + 0.12 * (1.0 - t) - 0.04 * flake, 0.06, 0.28)
        metal = np.clip(0.92 + 0.06 * t + 0.02 * flake, 0.88, 0.99)
        hgt = np.clip(0.42 + 0.30 * swirl + 0.18 * smoke + 0.10 * flake, 0.0, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 1.15), "mr": pack_mr(rough, metal)}

    # ---- 5. Printstream ----
    if skin_id == "printstream":
        def draw_print(d, s, ss, mode):
            k = s / 512.0
            if mode == "alb":
                # Pearlescent white base with soft cyan-violet iridescence band
                d.rectangle([0, 0, s, s], fill=(244, 247, 252))
                for y in range(int(184*k), int(218*k)):
                    t = (y - 184*k) / max(1.0, 34*k)
                    a = math.sin(t * math.pi)
                    d.line([(0, y), (s, y)], fill=(int(244 - 50*a), int(247 - 12*a), int(252)))
                for x in range(0, s, max(2, int(4*k))):
                    ph = math.sin((x / s) * TWO_PI)
                    col = (int(228 + 20*ph), int(236 - 10*ph), int(250))
                    d.line([(x, int(192*k)), (x, int(212*k))], fill=col, width=max(2, int(4*k)))
            elif mode == "rgh":
                d.rectangle([0, 0, s, s], fill=(46, 46, 46))
            else:
                d.rectangle([0, 0, s, s], fill=(152, 152, 152))

            # Matte obsidian lower armor panel
            blk_c = (20, 22, 28) if mode == "alb" else (182, 182, 182) if mode == "rgh" else (106, 106, 106)
            d.rectangle([0, int(372*k), s, s], fill=blk_c)

            # Precision panel seam grooves
            seam_c = (32, 36, 44) if mode == "alb" else (210, 210, 210) if mode == "rgh" else (34, 34, 34)
            lw = max(2, int(4*k))
            d.line([(0, 220*k), (s, 220*k)], fill=seam_c, width=lw)
            d.line([(0, 372*k), (s, 372*k)], fill=seam_c, width=lw)

            # Iconic Printstream X X symbols, angled vent louvers & minimalist barcode
            if mode == "alb":
                for cx, cy, sz, col in [(112, 112, 26, (18, 21, 27)), (384, 288, 26, (18, 21, 27)), (436, 440, 18, (238, 242, 250))]:
                    w = max(3, int(8*k))
                    d.line([(cx*k - sz*k, cy*k - sz*k), (cx*k + sz*k, cy*k + sz*k)], fill=col, width=w)
                    d.line([(cx*k + sz*k, cy*k - sz*k), (cx*k - sz*k, cy*k + sz*k)], fill=col, width=w)
                # Minimalist barcode ticks on black lower bar
                for i in range(12):
                    bw = (9 if i % 3 == 0 else 4) * k
                    d.rectangle([38*k + i*18*k, 424*k, 38*k + i*18*k + bw, 462*k], fill=(238, 243, 252))
                # Delicate iridescent dots
                d.ellipse([204*k, 104*k, 220*k, 120*k], fill=(92, 208, 255))
                d.ellipse([300*k, 434*k, 316*k, 450*k], fill=(236, 128, 255))
            # Angled recessed louver slots (albedo + height + roughness)
            for i in range(8):
                bx = (260 + i * 22) * k
                poly = [(bx, 74*k), (bx + 10*k, 74*k), (bx - 6*k, 138*k), (bx - 16*k, 138*k)]
                lc = (22, 24, 30) if mode == "alb" else (196, 196, 196) if mode == "rgh" else (48, 48, 48)
                d.polygon(poly, fill=lc)

        alb = draw_supersampled(SIZE, lambda d, s, ss: draw_print(d, s, ss, "alb"))
        rgh_im = draw_supersampled(SIZE, lambda d, s, ss: draw_print(d, s, ss, "rgh"))[..., 0]
        hgt_im = draw_supersampled(SIZE, lambda d, s, ss: draw_print(d, s, ss, "hgt"))[..., 0]
        # Subtle pearlescent shimmer over white upper region
        pearl = np.sin((u + v * 0.5) * TWO_PI) * 0.03
        micro = (vnoise2(u, v, 256, 256, 4507) - 0.5) * 0.025
        is_white = alb[..., 0] > 0.5
        alb[..., 0] = np.clip(alb[..., 0] + np.where(is_white, pearl, 0.0) + micro, 0.0, 1.0)
        alb[..., 2] = np.clip(alb[..., 2] - np.where(is_white, pearl, 0.0) + micro, 0.0, 1.0)
        rough = np.clip(rgh_im + micro * 1.4, 0.12, 0.86)
        metal = np.where(is_white, 0.30, 0.12).astype(np.float32)
        hgt = np.clip(hgt_im + micro * 0.7, 0.0, 1.0)
        ao = np.clip(0.78 + 0.22 * smoothstep(0.18, 0.60, hgt), 0.70, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 2.2), "mr": pack_mr(rough, metal, ao)}

    # ---- 6. Cyber Neon (+ Emissive) ----
    if skin_id == "cyber":
        def draw_cyber(d, s, ss, mode):
            k = s / 512.0
            bg = (10, 14, 24) if mode == "alb" else (112, 112, 112) if mode == "rgh" else (102, 102, 102) if mode == "hgt" else (0, 0, 0)
            d.rectangle([0, 0, s, s], fill=bg)
            # Seamless carbon hex honeycomb grid
            if mode != "emi":
                cols_n, rows_n = 16, 16
                dx, dy = s / cols_n, s / rows_n
                hc = (36, 70, 104) if mode == "alb" else (62, 62, 62) if mode == "rgh" else (178, 178, 178)
                lw = max(1, int(2.6 * k))
                for r in range(-1, rows_n + 2):
                    shift = dx * 0.5 if (r & 1) else 0.0
                    cy = r * dy
                    for c in range(-1, cols_n + 2):
                        cx = c * dx + shift
                        rad = dx * 0.44
                        pts = [(cx + math.cos(i/6.0*TWO_PI + math.pi/6.0)*rad, cy + math.sin(i/6.0*TWO_PI + math.pi/6.0)*rad*(dy/dx)) for i in range(6)]
                        d.polygon(pts, outline=hc, width=lw)

            # Routed 45-degree dual-tone neon circuit buses (left/right Y strictly matched!)
            buses = [
                ([(0, 128), (144, 128), (216, 200), (360, 200), (432, 128), (512, 128)], (16, 224, 255), (186, 255, 255), 7.5),
                ([(0, 64), (88, 64), (128, 104), (128, 128)], (16, 202, 242), (144, 250, 255), 4.2),
                ([(288, 200), (288, 236), (328, 276), (384, 276)], (16, 202, 242), (144, 250, 255), 4.2),
                ([(448, 64), (512, 64)], (16, 202, 242), (144, 250, 255), 4.2),
                ([(0, 368), (168, 368), (232, 304), (384, 304), (448, 368), (512, 368)], (255, 28, 184), (255, 194, 242), 7.2),
                ([(0, 448), (112, 448), (152, 408), (264, 408), (304, 448), (512, 448)], (232, 28, 168), (255, 152, 228), 4.0),
            ]
            for pts_raw, col, core, w in buses:
                pts = [(x * k, y * k) for x, y in pts_raw]
                if mode == "emi":
                    d.line(pts, fill=col, width=max(3, int(w * 1.9 * k)), joint="curve")
                    d.line(pts, fill=core, width=max(2, int(w * 0.72 * k)), joint="curve")
                elif mode == "alb":
                    d.line(pts, fill=col, width=max(2, int(w * 1.15 * k)), joint="curve")
                    d.line(pts, fill=core, width=max(1, int(w * 0.45 * k)), joint="curve")
                elif mode == "rgh":
                    d.line(pts, fill=(32, 32, 32), width=max(2, int(w * 1.3 * k)), joint="curve")
                else:
                    d.line(pts, fill=(226, 226, 226), width=max(2, int(w * 1.3 * k)), joint="curve")

            # Glowing PCB via nodes
            nodes = [
                (144, 128, (24, 236, 255), (210, 255, 255)), (216, 200, (24, 236, 255), (210, 255, 255)),
                (360, 200, (24, 236, 255), (210, 255, 255)), (384, 276, (24, 236, 255), (186, 255, 255)),
                (168, 368, (255, 36, 192), (255, 206, 246)), (232, 304, (255, 36, 192), (255, 206, 246)),
                (384, 304, (255, 36, 192), (255, 206, 246)), (264, 408, (255, 36, 192), (255, 184, 238)),
            ]
            for nx, ny, col, core in nodes:
                r_out = (10.5 if mode == "emi" else 8.0) * k
                r_in = 4.2 * k
                if mode in ("emi", "alb"):
                    d.ellipse([nx*k - r_out, ny*k - r_out, nx*k + r_out, ny*k + r_out], fill=col)
                    d.ellipse([nx*k - r_in, ny*k - r_in, nx*k + r_in, ny*k + r_in], fill=core)
                elif mode == "rgh":
                    d.ellipse([nx*k - r_out, ny*k - r_out, nx*k + r_out, ny*k + r_out], fill=(28, 28, 28))
                else:
                    d.ellipse([nx*k - r_out, ny*k - r_out, nx*k + r_out, ny*k + r_out], fill=(242, 242, 242))

        alb = draw_supersampled(SIZE, lambda d, s, ss: draw_cyber(d, s, ss, "alb"))
        rgh_im = draw_supersampled(SIZE, lambda d, s, ss: draw_cyber(d, s, ss, "rgh"))[..., 0]
        hgt_im = draw_supersampled(SIZE, lambda d, s, ss: draw_cyber(d, s, ss, "hgt"))[..., 0]
        emi = draw_supersampled(SIZE, lambda d, s, ss: draw_cyber(d, s, ss, "emi"))
        emi = np.clip(emi + periodic_box_blur(emi, SIZE * 0.008) * 0.65, 0.0, 1.0)
        # Keep non-circuit chassis pitch-black in emissive map
        emi = np.where(emi < 0.02, 0.0, emi)
        metal = np.clip(0.72 - 0.56 * np.max(emi, axis=-1), 0.14, 0.78)
        grain = (vnoise2(u, v, 256, 256, 4603) - 0.5) * 0.03
        rough = np.clip(rgh_im + grain, 0.10, 0.64)
        hgt = np.clip(hgt_im + grain, 0.0, 1.0)
        ao = np.clip(0.76 + 0.24 * hgt, 0.70, 1.0)
        return {
            "albedo": srgb_f_to_u8(alb),
            "normal": sobel_normal_from_height(hgt, 2.5),
            "mr": pack_mr(rough, metal, ao),
            "emissive": srgb_f_to_u8(emi),
        }

    # ---- 7. Arctic Frost ----
    if skin_id == "arctic":
        # Voronoi crisp geometric ice-splinter shards + sparkling crystalline frost
        f1, f2, cid, _, _, _ = worley_periodic(u, v, 8, 8, 4703)
        f1b, f2b, cidb, _, _, _ = worley_periodic(u, v, 16, 16, 4729)
        pick = np.where(cid > 0.5, cid, cidb)
        palette = np.array([
            hex_rgb("#f0f7fe"),
            hex_rgb("#c8ddf0"),
            hex_rgb("#8eb1d2"),
            hex_rgb("#4f6c8a"),
            hex_rgb("#2b3f56"),
        ], dtype=np.float32)
        ro_pal = np.array([0.62, 0.34, 0.28, 0.48, 0.58], dtype=np.float32)
        idx = np.clip((pick * 5.0).astype(np.int32), 0, 4)
        alb = palette[idx]
        rough_base = ro_pal[idx]
        seam = smoothstep(0.0, 0.045, f2 - f1)
        frost = fbm2(u, v, 16, 16, 4, 4751)
        sparkle = smoothstep(0.87, 0.99, vnoise2(u, v, 384, 384, 4783))
        alb = np.clip(alb * (0.90 + 0.14 * frost)[..., None] + sparkle[..., None] * np.array([0.16, 0.22, 0.26]), 0.0, 1.0)
        rough = np.clip(rough_base + 0.08 * (1.0 - frost) - 0.18 * sparkle + 0.12 * (1.0 - seam), 0.14, 0.78)
        metal = np.clip(0.18 + 0.16 * (1.0 - rough_base) + 0.14 * sparkle, 0.10, 0.48)
        hgt = np.clip(0.32 + 0.34 * seam + 0.20 * frost + 0.14 * sparkle, 0.0, 1.0)
        ao = np.clip(0.80 + 0.20 * seam, 0.74, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 1.9), "mr": pack_mr(rough, metal, ao)}

    # ---- 8. Souvenir Gold ----
    if skin_id == "gold":
        def draw_gold_etch(d, s, ss, mode):
            k = s / 512.0
            bg = (168, 168, 168) if mode == "hgt" else (36, 36, 36) if mode == "rgh" else (0, 0, 0)
            d.rectangle([0, 0, s, s], fill=bg)
            cell = 128.0 * k
            n_cells = int(round(s / cell))
            for gy in range(n_cells):
                for gx in range(n_cells):
                    cx, cy = (gx + 0.5) * cell, (gy + 0.5) * cell
                    r = cell * 0.44
                    def diamond(rad, col, w):
                        pts = [(cx, cy - rad), (cx + rad, cy), (cx, cy + rad), (cx - rad, cy)]
                        d.polygon(pts, outline=col, width=max(1, int(w)))
                    if mode == "hgt":
                        diamond(r, (36, 36, 36), 6.0 * k)
                        diamond(r * 0.86, (236, 236, 236), 3.0 * k)
                        diamond(r * 0.56, (44, 44, 44), 4.5 * k)
                        diamond(r * 0.44, (224, 224, 224), 2.5 * k)
                        d.ellipse([cx - 8*k, cy - 8*k, cx + 8*k, cy + 8*k], fill=(246, 246, 246), outline=(48, 48, 48), width=max(1, int(2*k)))
                        # Baroque corner filigree scrolls wrapping seamlessly across cell edges
                        for sx in (-1, 1):
                            for sy in (-1, 1):
                                ox, oy = cx + sx * r * 0.74, cy + sy * r * 0.74
                                d.ellipse([ox - 12*k, oy - 12*k, ox + 12*k, oy + 12*k], outline=(46, 46, 46), width=max(1, int(3.2*k)))
                        d.line([(gx*cell, cy), (gx*cell + cell*0.08, cy)], fill=(42, 42, 42), width=max(2, int(4*k)))
                        d.line([((gx+1)*cell - cell*0.08, cy), ((gx+1)*cell, cy)], fill=(42, 42, 42), width=max(2, int(4*k)))
                        d.line([(cx, gy*cell), (cx, gy*cell + cell*0.08)], fill=(42, 42, 42), width=max(2, int(4*k)))
                        d.line([(cx, (gy+1)*cell - cell*0.08), (cx, (gy+1)*cell)], fill=(42, 42, 42), width=max(2, int(4*k)))
                    elif mode == "rgh":
                        diamond(r, (148, 148, 148), 6.5 * k)
                        diamond(r * 0.56, (132, 132, 132), 5.0 * k)
                        for sx in (-1, 1):
                            for sy in (-1, 1):
                                ox, oy = cx + sx * r * 0.74, cy + sy * r * 0.74
                                d.ellipse([ox - 12*k, oy - 12*k, ox + 12*k, oy + 12*k], outline=(136, 136, 136), width=max(1, int(3.5*k)))
                        d.ellipse([cx - 8*k, cy - 8*k, cx + 8*k, cy + 8*k], fill=(24, 24, 24))

        hgt_im = draw_supersampled(SIZE, lambda d, s, ss: draw_gold_etch(d, s, ss, "hgt"))[..., 0]
        rgh_im = draw_supersampled(SIZE, lambda d, s, ss: draw_gold_etch(d, s, ss, "rgh"))[..., 0]
        t = (u + v) % 1.0
        stops = np.array([0.00, 0.25, 0.50, 0.75, 1.00], dtype=np.float32)
        cols = np.array([
            hex_rgb("#b07814"),
            hex_rgb("#efc246"),
            hex_rgb("#ffef9c"),
            hex_rgb("#d69a20"),
            hex_rgb("#b07814"),
        ], dtype=np.float32)
        alb = np.empty((SIZE, SIZE, 3), dtype=np.float32)
        for c in range(3):
            alb[..., c] = np.interp(t, stops, cols[:, c])
        brush = vnoise2(u, v, 8, 256, 4801)
        flake = smoothstep(0.88, 0.99, vnoise2(u, v, 384, 384, 4831))
        # Darken recessed engraved filigree channels for authentic deep gold contrast
        recess = smoothstep(0.55, 0.22, hgt_im)
        alb = np.clip(alb * (0.90 + 0.14 * brush)[..., None] * (1.0 - 0.56 * recess)[..., None] + flake[..., None] * 0.14, 0.0, 1.0)
        rough = np.clip(rgh_im + 0.05 * (1.0 - brush) - 0.04 * flake, 0.09, 0.62)
        metal = np.clip(0.97 - 0.24 * recess, 0.68, 0.99)
        hgt = np.clip(hgt_im + 0.08 * (brush - 0.5), 0.0, 1.0)
        ao = np.clip(0.68 + 0.32 * (1.0 - recess), 0.64, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 2.9), "mr": pack_mr(rough, metal, ao)}

    # ---- 9. Mars Forge (NEW Sci-Fi, + Emissive) ----
    if skin_id == "mars_forge":
        # Forged volcanic obsidian basalt armor plates + incandescent Martian magma fissures
        wu = (u + (fbm2(u, v, 4, 4, 4, 5101) - 0.5) * 0.16) % 1.0
        wv = (v + (fbm2(u, v, 4, 4, 4, 5119) - 0.5) * 0.16) % 1.0
        f1, f2, cid, _, _, _ = worley_periodic(wu, wv, 6, 6, 5147)
        f1s, f2s, _, _, _, _ = worley_periodic((wu + 0.31) % 1.0, (wv + 0.17) % 1.0, 12, 12, 5171)
        edge1 = f2 - f1
        edge2 = f2s - f1s
        # Primary deep magma veins + secondary spiderweb micro-fissures
        magma_core = smoothstep(0.055, 0.008, edge1)
        magma_mid  = smoothstep(0.115, 0.022, edge1)
        magma_sub  = smoothstep(0.048, 0.008, edge2) * smoothstep(0.35, 0.72, fbm2(u, v, 4, 4, 3, 5197))
        lava = np.clip(magma_mid + 0.72 * magma_sub, 0.0, 1.0)
        hot  = np.clip(magma_core + 0.45 * smoothstep(0.025, 0.004, edge2) * magma_sub, 0.0, 1.0)

        # Hammered dark forged obsidian-basalt surface + Martian ferric oxide micro-dust
        hammer = fbm2(u, v, 16, 16, 4, 5209)
        pores = smoothstep(0.78, 0.94, vnoise2(u, v, 192, 192, 5233))
        fine = vnoise2(u, v, 384, 384, 5261)
        rust = smoothstep(0.56, 0.82, fbm2(u, v, 8, 8, 3, 5281)) * (1.0 - lava)
        rock_base = 0.075 + 0.075 * hammer + 0.035 * cid + 0.02 * fine - 0.03 * pores
        rock_rgb = np.stack([
            rock_base * 1.12 + 0.09 * rust,
            rock_base * 0.94 + 0.03 * rust,
            rock_base * 0.92 + 0.015 * rust,
        ], axis=-1)

        # Incandescent Martian magma color ramp (dark crimson -> fiery orange -> plasma yellow-white)
        col_crust = hex_rgb("#7a1004")
        col_lava  = hex_rgb("#ff4408")
        col_core  = hex_rgb("#ffe276")
        lava_rgb = (
            col_crust * np.clip(lava * 1.6, 0.0, 1.0)[..., None] * (1.0 - lava)[..., None] * 2.0
            + col_lava * lava[..., None]
            + (col_core - col_lava) * np.power(hot, 1.25)[..., None]
        )
        alb = np.clip(rock_rgb * (1.0 - 0.88 * lava)[..., None] + lava_rgb, 0.0, 1.0)

        # Emissive strictly on glowing fissures + soft heat halo
        emi_raw = np.clip(
            col_lava * np.power(lava, 1.35)[..., None] * 1.15
            + (col_core - col_lava * 0.4) * np.power(hot, 1.15)[..., None] * 1.10,
            0.0, 1.0,
        )
        emi = np.clip(emi_raw + periodic_box_blur(emi_raw, SIZE * 0.008) * 0.55, 0.0, 1.0)
        emi = np.where(emi < 0.015, 0.0, emi)

        # Physically contrasted roughness/metalness (matte volcanic rock vs glossy molten plasma)
        rough = np.clip(0.76 - 0.14 * hammer + 0.12 * pores + 0.08 * rust - 0.64 * lava, 0.09, 0.92)
        metal = np.clip((0.36 + 0.22 * smoothstep(0.45, 0.78, hammer) - 0.18 * rust) * (1.0 - lava), 0.04, 0.62)
        hgt = np.clip(0.56 + 0.24 * hammer + 0.10 * cid + 0.06 * fine - 0.22 * pores - 0.52 * lava, 0.0, 1.0)
        ao = np.clip(0.74 + 0.26 * smoothstep(0.18, 0.64, hgt), 0.64, 1.0)
        return {
            "albedo": srgb_f_to_u8(alb),
            "normal": sobel_normal_from_height(hgt, 3.4),
            "mr": pack_mr(rough, metal, ao),
            "emissive": srgb_f_to_u8(emi),
        }

    # ---- 10. Nebula Carbon (NEW Sci-Fi) ----
    if skin_id == "nebula_carbon":
        # Authentic chopped/forged carbon fiber flakes + cosmic violet-cyan PVD iridescence + gold micro-markings
        f1a, f2a, cida, anga, dxa, dya = worley_periodic(u, v, 14, 14, 5407)
        f1b, f2b, cidb, angb, dxb, dyb = worley_periodic((u + 0.37) % 1.0, (v + 0.61) % 1.0, 22, 22, 5431)
        blend_flake = smoothstep(0.0, 0.18, f2a - f1a)
        use_a = blend_flake > 0.35
        ang = np.where(use_a, anga, angb)
        cid = np.where(use_a, cida, cidb)
        rdx = np.where(use_a, dxa, dxb)
        rdy = np.where(use_a, dya, dyb)
        # Strictly periodic local flake-space directional carbon fiber strand sheen
        strand_coord = (rdx * np.cos(ang) + rdy * np.sin(ang)) * 14.0
        fiber = 0.5 + 0.5 * np.sin(strand_coord * TWO_PI + cid * 12.0)
        # Specular directional glint depends on flake orientation
        flake_lit = 0.32 + 0.68 * (0.5 + 0.5 * np.cos(ang * 2.0 + 0.8))
        carbon_val = 0.06 + 0.13 * flake_lit * (0.68 + 0.32 * fiber) + 0.03 * cid

        # Deep-space iridescent nebula PVD sheen (indigo -> royal violet -> nebula cyan -> magenta wisps)
        nw1 = fbm2(u, v, 3, 3, 4, 5471)
        nw2 = fbm2((u + (nw1 - 0.5) * 0.35) % 1.0, (v + (nw1 - 0.5) * 0.35) % 1.0, 4, 4, 4, 5483)
        neb_mask = smoothstep(0.28, 0.78, nw2)
        c_deep = hex_rgb("#0b0f1e")
        c_viol = hex_rgb("#5a24d4")
        c_cyan = hex_rgb("#14c6ee")
        c_mag  = hex_rgb("#b834e8")
        t_hue = (nw1 * 1.4 + flake_lit * 0.45) % 1.0
        neb_col = np.where(
            t_hue[..., None] < 0.45,
            c_viol * (1.0 - t_hue[..., None] / 0.45) + c_cyan * (t_hue[..., None] / 0.45),
            np.where(
                t_hue[..., None] < 0.78,
                c_cyan * (1.0 - (t_hue[..., None] - 0.45) / 0.33) + c_mag * ((t_hue[..., None] - 0.45) / 0.33),
                c_mag * (1.0 - (t_hue[..., None] - 0.78) / 0.22) + c_viol * ((t_hue[..., None] - 0.78) / 0.22),
            ),
        )
        alb = np.clip(
            c_deep * (0.5 + 4.0 * carbon_val[..., None])
            + neb_col * (0.14 + 0.52 * neb_mask * flake_lit)[..., None],
            0.0, 1.0,
        )
        # Subtle starry nebula dust flecks
        stars = smoothstep(0.955, 0.995, vnoise2(u, v, 384, 384, 5503)) * neb_mask
        alb = np.clip(alb + stars[..., None] * np.array([0.45, 0.72, 0.85]), 0.0, 1.0)

        # Precision cold-gold aerospace micro-markings & seam lines (seamless overlay)
        def draw_gold_marks(d, s, ss):
            k = s / 512.0
            # Diagonal precision aerospace tech lines wrapping cleanly
            d.line([(0, 128*k), (s, 128*k)], fill=(255, 255, 255), width=max(1, int(2.5*k)))
            d.line([(0, 384*k), (s, 384*k)], fill=(255, 255, 255), width=max(1, int(2.5*k)))
            # Micro chevron alignment ticks & hex callouts
            for i in range(6):
                tx = (36 + i * 22) * k
                d.line([(tx, 108*k), (tx + 8*k, 118*k), (tx, 128*k)], fill=(255, 255, 255), width=max(1, int(2.2*k)))
            for cx, cy in [(416, 100), (104, 356)]:
                pts = [(cx*k + math.cos(i/6.0*TWO_PI)*16*k, cy*k + math.sin(i/6.0*TWO_PI)*16*k) for i in range(6)]
                d.polygon(pts, outline=(255, 255, 255), width=max(1, int(2.4*k)))
                d.ellipse([cx*k - 4*k, cy*k - 4*k, cx*k + 4*k, cy*k + 4*k], fill=(255, 255, 255))
            # Fine micro scale bar
            for i in range(10):
                h_bar = (14 if i % 5 == 0 else 8) * k
                d.rectangle([280*k + i*14*k, 396*k, 280*k + i*14*k + 3*k, 396*k + h_bar], fill=(255, 255, 255))

        gold_mask = draw_supersampled(SIZE, draw_gold_marks)[..., 0]
        gold_col = hex_rgb("#e8c35c")
        alb = np.clip(alb * (1.0 - gold_mask)[..., None] + gold_col * gold_mask[..., None], 0.0, 1.0)

        rough = np.clip(0.42 - 0.24 * flake_lit + 0.08 * (1.0 - fiber) - 0.16 * gold_mask, 0.13, 0.54)
        metal = np.clip(0.56 + 0.24 * neb_mask * flake_lit + 0.40 * gold_mask, 0.48, 0.98)
        flake_edge = smoothstep(0.0, 0.06, f2a - f1a)
        hgt = np.clip(0.32 + 0.30 * flake_edge + 0.20 * fiber * flake_lit + 0.14 * gold_mask, 0.0, 1.0)
        ao = np.clip(0.76 + 0.24 * flake_edge, 0.70, 1.0)
        return {"albedo": srgb_f_to_u8(alb), "normal": sobel_normal_from_height(hgt, 2.4), "mr": pack_mr(rough, metal, ao)}

    # ---- 11. Orbital White (NEW Sci-Fi, + Emissive) ----
    if skin_id == "orbital_white":
        def draw_orbital(d, s, ss, mode):
            k = s / 512.0
            # Aerospace matte ceramic white hull plating
            bg = (234, 239, 246) if mode == "alb" else (96, 96, 96) if mode == "rgh" else (164, 164, 164) if mode == "hgt" else (0, 0, 0)
            d.rectangle([0, 0, s, s], fill=bg)
            if mode == "alb":
                # Subtle two-tone aerospace ceramic panel differentiation
                d.rectangle([0, int(144*k), s, int(336*k)], fill=(224, 231, 240))
                d.polygon([(0, 384*k), (224*k, 384*k), (192*k, 448*k), (0, 448*k)], fill=(214, 222, 234))

            # Machined dark titanium structural framing strips & bevels
            ti_c = (74, 83, 98) if mode == "alb" else (72, 72, 72) if mode == "rgh" else (118, 118, 118) if mode == "hgt" else (0, 0, 0)
            if mode != "emi":
                d.rectangle([0, int(336*k), s, int(384*k)], fill=ti_c)
                d.polygon([(304*k, 144*k), (464*k, 144*k), (432*k, 212*k), (272*k, 212*k)], fill=ti_c)
                # Aerospace hull panel seam grooves
                sc = (42, 49, 60) if mode == "alb" else (196, 196, 196) if mode == "rgh" else (28, 28, 28)
                lw = max(2, int(4.5*k))
                d.line([(0, 144*k), (s, 144*k)], fill=sc, width=lw)
                d.line([(0, 336*k), (s, 336*k)], fill=sc, width=lw)
                d.line([(0, 384*k), (s, 384*k)], fill=sc, width=lw)
                d.line([(168*k, 0), (168*k, 144*k)], fill=sc, width=lw)
                d.line([(368*k, 384*k), (368*k, s)], fill=sc, width=lw)
                d.line([(240*k, 144*k), (208*k, 336*k)], fill=sc, width=lw)

                # Micro heat-ventilation louvers
                for i in range(6):
                    vy = (402 + i * 14) * k
                    vc = (34, 40, 50) if mode == "alb" else (208, 208, 208) if mode == "rgh" else (36, 36, 36)
                    d.rectangle([396*k, vy, 484*k, vy + 6*k], fill=vc)

                # Hex titanium fastener sockets
                for fx, fy in [(32, 32), (144, 32), (32, 116), (472, 32), (472, 308), (44, 480), (336, 480)]:
                    r = 6.0 * k
                    fc = (94, 104, 118) if mode == "alb" else (68, 68, 68) if mode == "rgh" else (48, 48, 48)
                    d.ellipse([fx*k - r, fy*k - r, fx*k + r, fy*k + r], fill=fc)

                if mode == "alb":
                    # Minimalist orbital telemetry markings
                    for i in range(5):
                        d.rectangle([28*k + i*14*k, 294*k, 28*k + i*14*k + 8*k, 306*k], fill=(78, 92, 110))
                    d.rectangle([310*k, 58*k, 396*k, 68*k], fill=(82, 96, 114))
                    d.rectangle([310*k, 76*k, 358*k, 84*k], fill=(118, 134, 152))

            # Icy-blue aerospace optical emissive indicator strips & telemetry LEDs
            strips = [
                (0, 355*k, s, 365*k),              # Full seamless horizontal optical bus
                (292*k, 170*k, 434*k, 180*k),      # Mid titanium module optical strip
                (44*k, 230*k, 140*k, 238*k),       # Secondary forward telemetry bar
            ]
            for x0, y0, x1, y1 in strips:
                if mode == "emi":
                    d.rectangle([x0, y0 - 2*k, x1, y1 + 2*k], fill=(38, 212, 255))
                    d.rectangle([x0, y0 + 2*k, x1, y1 - 2*k], fill=(214, 252, 255))
                elif mode == "alb":
                    d.rectangle([x0, y0, x1, y1], fill=(56, 224, 255))
                    d.rectangle([x0, y0 + 2.5*k, x1, y1 - 2.5*k], fill=(224, 253, 255))
                elif mode == "rgh":
                    d.rectangle([x0, y0, x1, y1], fill=(26, 26, 26))
                else:
                    d.rectangle([x0, y0, x1, y1], fill=(212, 212, 212))

            # Recessed telemetry status pips
            for px, py in [(200, 68), (222, 68), (244, 68), (156, 234), (174, 234)]:
                r = (5.5 if mode == "emi" else 4.2) * k
                if mode in ("emi", "alb"):
                    d.ellipse([px*k - r, py*k - r, px*k + r, py*k + r], fill=(54, 228, 255))
                    d.ellipse([px*k - r*0.45, py*k - r*0.45, px*k + r*0.45, py*k + r*0.45], fill=(230, 255, 255))
                elif mode == "rgh":
                    d.ellipse([px*k - r, py*k - r, px*k + r, py*k + r], fill=(26, 26, 26))
                else:
                    d.ellipse([px*k - r, py*k - r, px*k + r, py*k + r], fill=(220, 220, 220))

        alb = draw_supersampled(SIZE, lambda d, s, ss: draw_orbital(d, s, ss, "alb"))
        rgh_im = draw_supersampled(SIZE, lambda d, s, ss: draw_orbital(d, s, ss, "rgh"))[..., 0]
        hgt_im = draw_supersampled(SIZE, lambda d, s, ss: draw_orbital(d, s, ss, "hgt"))[..., 0]
        emi = draw_supersampled(SIZE, lambda d, s, ss: draw_orbital(d, s, ss, "emi"))
        emi = np.clip(emi + periodic_box_blur(emi, SIZE * 0.006) * 0.45, 0.0, 1.0)
        emi = np.where(emi < 0.015, 0.0, emi)

        micro = (vnoise2(u, v, 256, 256, 5623) - 0.5) * 0.025
        panel_tex = (fbm2(u, v, 10, 10, 3, 5641) - 0.5) * 0.03
        alb = np.clip(alb + micro[..., None] + panel_tex[..., None], 0.0, 1.0)
        # Machined titanium strips are metallic (0.84), ceramic white is dielectric (0.12), LEDs glossy low-metal
        lum = 0.2126 * alb[..., 0] + 0.7152 * alb[..., 1] + 0.0722 * alb[..., 2]
        is_led = np.max(emi, axis=-1) > 0.08
        is_ti = (lum < 0.55) & (~is_led)
        metal = np.where(is_led, 0.08, np.where(is_ti, 0.84, 0.12)).astype(np.float32)
        rough = np.clip(rgh_im + micro * 1.2 + panel_tex, 0.10, 0.86)
        hgt = np.clip(hgt_im + micro * 0.6, 0.0, 1.0)
        ao = np.clip(0.76 + 0.24 * smoothstep(0.15, 0.60, hgt), 0.68, 1.0)
        return {
            "albedo": srgb_f_to_u8(alb),
            "normal": sobel_normal_from_height(hgt, 2.6),
            "mr": pack_mr(rough, metal, ao),
            "emissive": srgb_f_to_u8(emi),
        }

    raise ValueError(f"Unknown skin texture: {skin_id}")


# ======================================================================
# 4. WebP Encoding, Budget Guard, Validation & Contact Sheet
# ======================================================================
def save_webp(arr_u8, out_path, quality):
    out_path.parent.mkdir(parents=True, exist_ok=True)
    im = Image.fromarray(arr_u8, mode="RGB")
    im.save(out_path, format="WEBP", quality=int(quality), method=6)
    return out_path.stat().st_size


def check_seamless_metric(arr_u8):
    f = arr_u8.astype(np.float32) / 255.0
    eh = float(np.mean(np.abs(f[:, 0, :] - f[:, -1, :])))
    ev = float(np.mean(np.abs(f[0, :, :] - f[-1, :, :])))
    return round(max(eh, ev), 4)


def run():
    t0 = time.time()
    (TEX_ROOT / "base").mkdir(parents=True, exist_ok=True)
    (TEX_ROOT / "skins").mkdir(parents=True, exist_ok=True)

    manifest_path = TEX_ROOT / "manifest.json"
    prev_manifest = {}
    if manifest_path.exists():
        try:
            prev_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except Exception:
            prev_manifest = {}

    generated = {}  # (group, id) -> dict of numpy arrays + source
    items = [("base", i) for i in BASE_IDS] + [("skins", i) for i in SKIN_IDS]

    for group, tex_id in items:
        if ONLY and tex_id not in ONLY:
            continue
        raw_path = find_raw_image(group, tex_id)
        if raw_path:
            maps = process_flow_raw(group, tex_id, raw_path)
            src = "flow"
            raw_rel = str(raw_path.relative_to(TEX_ROOT)) if str(raw_path).startswith(str(TEX_ROOT)) else raw_path.name
        else:
            maps = synth_base(tex_id) if group == "base" else synth_skin(tex_id)
            src = "fallback"
            raw_rel = None
        generated[(group, tex_id)] = {"maps": maps, "source": src, "rawFile": raw_rel}

    # Encode with automatic WebP quality guard to stay strictly <= BUDGET_BYTES
    q_alb = QUALITY
    q_nrm = max(72, QUALITY - 2)
    q_mr = max(70, QUALITY - 4)
    q_emi = QUALITY

    for attempt in range(4):
        for (group, tex_id), item in generated.items():
            maps = item["maps"]
            sub = TEX_ROOT / group
            save_webp(maps["albedo"], sub / f"{tex_id}_albedo.webp", q_alb)
            save_webp(maps["normal"], sub / f"{tex_id}_normal.webp", q_nrm)
            save_webp(maps["mr"], sub / f"{tex_id}_mr.webp", q_mr)
            if tex_id in EMISSIVE_SKINS and maps.get("emissive") is not None:
                save_webp(maps["emissive"], sub / f"{tex_id}_emissive.webp", q_emi)

        # Measure full deployed base/ + skins/ folder size
        total_bytes = 0
        for grp in ("base", "skins"):
            for p in (TEX_ROOT / grp).glob("*.webp"):
                total_bytes += p.stat().st_size
        if total_bytes <= BUDGET_BYTES - 120_000 or not generated:
            break
        # Step down quality gracefully if over budget
        q_alb = max(66, q_alb - 6)
        q_nrm = max(64, q_nrm - 6)
        q_mr = max(62, q_mr - 6)
        q_emi = max(68, q_emi - 6)

    # Assemble manifest and run verification checks across ALL 19 texture sets
    manifest = {
        "version": "4.0.0",
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "size": SIZE,
        "format": "webp",
        "budgetBytes": BUDGET_BYTES,
        "totalBytes": 0,
        "fileCount": 0,
        "flowCount": 0,
        "fallbackCount": 0,
        "base": {},
        "skins": {},
    }

    validation_errors = []
    preview_tiles = []

    for group, tex_id in items:
        sub = TEX_ROOT / group
        prev_entry = prev_manifest.get(group, {}).get(tex_id, {})
        if (group, tex_id) in generated:
            src = generated[(group, tex_id)]["source"]
            raw_rel = generated[(group, tex_id)]["rawFile"]
        else:
            src = prev_entry.get("source", "fallback")
            raw_rel = prev_entry.get("rawFile")

        chans = ["albedo", "normal", "mr"]
        if group == "skins" and tex_id in EMISSIVE_SKINS:
            chans.append("emissive")

        files_info = {}
        set_bytes = 0
        for ch in chans:
            fp = sub / f"{tex_id}_{ch}.webp"
            if not fp.exists():
                validation_errors.append(f"Missing {group}/{tex_id}_{ch}.webp")
                continue
            b = fp.stat().st_size
            with open(fp, "rb") as f:
                hdr = f.read(12)
            if hdr[:4] != b"RIFF" or hdr[8:12] != b"WEBP":
                validation_errors.append(f"Invalid WebP header: {fp.name}")
            im = Image.open(fp)
            if im.size != (SIZE, SIZE):
                validation_errors.append(f"Wrong size {im.size} != {(SIZE, SIZE)}: {fp.name}")
            arr = np.asarray(im.convert("RGB"))
            if ch == "normal":
                mean_z = float(np.mean(arr[..., 2])) / 255.0
                if mean_z < 0.72:
                    validation_errors.append(f"Normal Z too low ({mean_z:.3f}): {fp.name}")
            if ch == "albedo":
                seam_err = check_seamless_metric(arr)
                if CONTACT_SHEET is not None:
                    preview_tiles.append((f"{group}/{tex_id} [{src}]", im.copy()))
            files_info[ch] = {
                "path": f"{group}/{tex_id}_{ch}.webp",
                "bytes": b,
            }
            set_bytes += b
            manifest["fileCount"] += 1

        entry = {
            "id": tex_id,
            "group": group,
            "source": src,
            "width": SIZE,
            "height": SIZE,
            "hasEmissive": (group == "skins" and tex_id in EMISSIVE_SKINS),
            "files": files_info,
            "totalBytes": set_bytes,
        }
        if raw_rel:
            entry["rawFile"] = raw_rel
        manifest[group][tex_id] = entry
        manifest["totalBytes"] += set_bytes
        if src == "flow":
            manifest["flowCount"] += 1
        else:
            manifest["fallbackCount"] += 1

    if manifest["totalBytes"] > BUDGET_BYTES:
        validation_errors.append(f"Total texture bytes {manifest['totalBytes']} exceeds budget {BUDGET_BYTES}")

    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    # Optional visual QA contact sheet (only when requested, e.g. to scratch dir)
    if CONTACT_SHEET is not None and preview_tiles:
        cols = 5
        rows = math.ceil(len(preview_tiles) / cols)
        tile_sz = 256
        pad = 12
        label_h = 26
        sheet_w = cols * (tile_sz + pad) + pad
        sheet_h = rows * (tile_sz + label_h + pad) + pad
        sheet = Image.new("RGB", (sheet_w, sheet_h), (16, 18, 24))
        draw = ImageDraw.Draw(sheet)
        for idx, (label, im) in enumerate(preview_tiles):
            r, c = divmod(idx, cols)
            x = pad + c * (tile_sz + pad)
            y = pad + r * (tile_sz + label_h + pad)
            sheet.paste(im.resize((tile_sz, tile_sz), Image.Resampling.LANCZOS), (x, y))
            draw.rectangle([x, y + tile_sz, x + tile_sz, y + tile_sz + label_h], fill=(26, 30, 40))
            draw.text((x + 6, y + tile_sz + 6), label, fill=(230, 236, 248))
        CONTACT_SHEET.parent.mkdir(parents=True, exist_ok=True)
        sheet.save(CONTACT_SHEET, format="PNG")

    summary = {
        "ok": len(validation_errors) == 0,
        "elapsedSec": round(time.time() - t0, 2),
        "fileCount": manifest["fileCount"],
        "totalBytes": manifest["totalBytes"],
        "totalMB": round(manifest["totalBytes"] / (1024 * 1024), 3),
        "budgetMB": round(BUDGET_BYTES / (1024 * 1024), 2),
        "flowCount": manifest["flowCount"],
        "fallbackCount": manifest["fallbackCount"],
        "qualityUsed": {"albedo": q_alb, "normal": q_nrm, "mr": q_mr, "emissive": q_emi},
        "errors": validation_errors,
    }
    print(json.dumps(summary, indent=2))
    if validation_errors:
        sys.exit(1)

run()
`;

function verifyExisting() {
  const manifestPath = path.join(TEX_ROOT, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    console.error('manifest.json missing');
    process.exit(1);
  }
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const errors = [];
  let totalBytes = 0;
  let fileCount = 0;

  for (const id of BASE_IDS) {
    for (const ch of ['albedo', 'normal', 'mr']) {
      const fp = path.join(TEX_ROOT, 'base', `${id}_${ch}.webp`);
      if (!fs.existsSync(fp)) errors.push(`Missing base/${id}_${ch}.webp`);
      else {
        totalBytes += fs.statSync(fp).size;
        fileCount++;
      }
    }
  }
  for (const id of SKIN_IDS) {
    const chans = EMISSIVE_SKINS.has(id) ? ['albedo', 'normal', 'mr', 'emissive'] : ['albedo', 'normal', 'mr'];
    for (const ch of chans) {
      const fp = path.join(TEX_ROOT, 'skins', `${id}_${ch}.webp`);
      if (!fs.existsSync(fp)) errors.push(`Missing skins/${id}_${ch}.webp`);
      else {
        totalBytes += fs.statSync(fp).size;
        fileCount++;
      }
    }
  }
  if (totalBytes > BUDGET_BYTES) {
    errors.push(`Total bytes ${totalBytes} exceeds 4.0 MB budget (${BUDGET_BYTES})`);
  }
  console.log(JSON.stringify({
    ok: errors.length === 0,
    fileCount,
    totalBytes,
    totalMB: Number((totalBytes / (1024 * 1024)).toFixed(3)),
    flowCount: m.flowCount ?? 0,
    fallbackCount: m.fallbackCount ?? 0,
    errors,
  }, null, 2));
  if (errors.length) process.exit(1);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.checkOnly) {
    verifyExisting();
    return;
  }

  const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
  const payload = JSON.stringify({
    texRoot: TEX_ROOT,
    rawDir: opts.rawDir,
    size: opts.size,
    quality: opts.quality,
    only: opts.only,
    contactSheet: opts.contactSheet,
    budgetBytes: BUDGET_BYTES,
    baseIds: BASE_IDS,
    skinIds: SKIN_IDS,
    emissiveSkins: [...EMISSIVE_SKINS],
  });

  const res = spawnSync(pyCmd, ['-'], {
    input: PYTHON_PIPELINE,
    env: { ...process.env, FLOW_TEX_CFG_JSON: payload },
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });

  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  if (res.error) {
    console.error('Failed to invoke Python texture pipeline:', res.error.message);
    process.exit(1);
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

main();

import * as Phaser from 'phaser';
import { TILE_HEIGHT, TILE_WIDTH } from '@/config/game.config';
import { ROOM_CATALOG } from '@/sim/data/catalog';
import { RoomTypeId } from '@/sim/types';

const ATLAS_READY_KEY = 'ocean-water-base';

/**
 * Procedural Offscreen-Canvas Isometric Tileset & Autotile Atlas Generator.
 * Bakes high-craft textured ocean water, varnished teak deck planks, 14 patterned room floors,
 * 16-bitmask autotiled borders/pool coping, and 3D shaded isometric furniture props ONCE at boot
 * into Phaser's GPU texture cache (zero external downloads, 60 FPS sprite rendering!).
 */
export class IsoTilesetAtlas {
  static ensureGenerated(scene: Phaser.Scene): void {
    if (scene.textures.exists(ATLAS_READY_KEY)) return;

    this.bakeOceanTextures(scene);
    this.bakeDeckPlankTextures(scene);
    this.bakeGangwayAndStairs(scene);
    this.bakeRoomFloorTextures(scene);
    this.bakeAutotileBorders(scene);
    this.bakeRoomPropTextures(scene);
  }

  // ── 1. SEAMLESS ANIMATED OCEAN WATER TEXTURES (256×256) ─────────────────────────

  private static bakeOceanTextures(scene: Phaser.Scene): void {
    this.bakeSeamlessOcean(scene, 'ocean-water-base', {
      deepR: 11, deepG: 62, deepB: 108,
      midR: 19, midG: 102, midB: 152,
      crestR: 56, crestG: 162, crestB: 204,
      causticAlpha: 0.14,
    });
    this.bakeSeamlessOcean(scene, 'ocean-water-intl', {
      deepR: 16, deepG: 34, deepB: 82,
      midR: 32, midG: 58, midB: 124,
      crestR: 92, crestG: 118, crestB: 196,
      causticAlpha: 0.18,
    });
    this.bakeOceanShimmer(scene, 'ocean-water-shimmer');
  }

  private static bakeSeamlessOcean(
    scene: Phaser.Scene,
    key: string,
    pal: {
      deepR: number; deepG: number; deepB: number;
      midR: number; midG: number; midB: number;
      crestR: number; crestG: number; crestB: number;
      causticAlpha: number;
    }
  ): void {
    const size = 256;
    const tex = scene.textures.createCanvas(key, size, size);
    if (!tex) return;
    const ctx = tex.getContext();
    const img = ctx.createImageData(size, size);
    const data = img.data;
    const tau = Math.PI * 2;

    // Periodic trigonometric wave interference -> 100% seamless tiling on both X and Y!
    for (let y = 0; y < size; y++) {
      const ny = (y / size) * tau;
      for (let x = 0; x < size; x++) {
        const nx = (x / size) * tau;
        // Isometric-aligned rolling swells (oriented along ship bow diagonal 2:1!)
        const w1 = Math.sin(nx * 2 + ny * 4 + Math.sin(nx * 1 - ny * 2) * 0.8);
        const w2 = Math.sin(nx * 5 - ny * 3 + Math.cos(ny * 2 + nx * 2) * 0.65) * 0.5;
        const w3 = Math.cos(nx * 3 + ny * 7) * 0.3;
        const ripple = Math.sin(nx * 9 + ny * 11) * 0.14;
        const h = Math.max(0, Math.min(1, 0.5 + (w1 + w2 + w3 + ripple) * 0.27));

        // Caustic web accent on crests
        const crest = h > 0.72 ? (h - 0.72) / 0.28 : 0;
        const t = Math.min(1, h * 1.15);

        const r = pal.deepR + (pal.midR - pal.deepR) * t + (pal.crestR - pal.midR) * crest * 0.85;
        const g = pal.deepG + (pal.midG - pal.deepG) * t + (pal.crestG - pal.midG) * crest * 0.85;
        const b = pal.deepB + (pal.midB - pal.deepB) * t + (pal.crestB - pal.midB) * crest * 0.85;

        const idx = (y * size + x) * 4;
        data[idx] = Math.round(Math.min(255, r));
        data[idx + 1] = Math.round(Math.min(255, g));
        data[idx + 2] = Math.round(Math.min(255, b));
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Subtle sunlit wave crest strokes wrapped cleanly for seamless edges
    ctx.strokeStyle = `rgba(195, 242, 255, ${pal.causticAlpha})`;
    ctx.lineWidth = 1.6;
    for (let i = 0; i < 28; i++) {
      const sx = ((i * 73) % size);
      const sy = ((i * 47 + 19) % size);
      const len = 18 + (i % 4) * 8;
      for (const ox of [-size, 0, size]) {
        for (const oy of [-size, 0, size]) {
          ctx.beginPath();
          ctx.moveTo(sx + ox, sy + oy);
          ctx.quadraticCurveTo(sx + ox + len * 0.5, sy + oy + len * 0.12, sx + ox + len, sy + oy + len * 0.45);
          ctx.stroke();
        }
      }
    }

    tex.refresh();
  }

  private static bakeOceanShimmer(scene: Phaser.Scene, key: string): void {
    const size = 256;
    const tex = scene.textures.createCanvas(key, size, size);
    if (!tex) return;
    const ctx = tex.getContext();
    ctx.clearRect(0, 0, size, size);

    // Sunlit sparkling wave glints & foam wisps (seamless wrapped)
    for (let i = 0; i < 42; i++) {
      const sx = (i * 61 + 17) % size;
      const sy = (i * 89 + 31) % size;
      const len = 10 + (i % 5) * 6;
      const alpha = 0.08 + (i % 4) * 0.04;
      ctx.strokeStyle = `rgba(220, 248, 255, ${alpha})`;
      ctx.lineWidth = i % 3 === 0 ? 2 : 1.2;
      for (const ox of [-size, 0, size]) {
        for (const oy of [-size, 0, size]) {
          ctx.beginPath();
          ctx.moveTo(sx + ox, sy + oy);
          ctx.lineTo(sx + ox + len, sy + oy + len * 0.5);
          ctx.stroke();
          if (i % 4 === 0) {
            ctx.fillStyle = `rgba(255, 255, 255, ${alpha * 1.4})`;
            ctx.fillRect(sx + ox + len * 0.4, sy + oy + len * 0.2, 2.2, 1.4);
          }
        }
      }
    }
    tex.refresh();
  }

  // ── 2. VARNISHED TEAK DECK PLANK TILES (4 DECK PALETTES) ────────────────────────

  private static bakeDeckPlankTextures(scene: Phaser.Scene): void {
    const themes = [
      { base: '#9e7447', alt: '#926a3f', seam: '#5d4022', hi: '#ba8e5c' }, // Deck 1: Warm Classic Teak
      { base: '#b08b5c', alt: '#a47f52', seam: '#6b4f2e', hi: '#cba778' }, // Deck 2: Sunlit Promenade Maple-Teak
      { base: '#875b3e', alt: '#7b5236', seam: '#4b301e', hi: '#a37252' }, // Deck 3: Resort Mahogany Teak
      { base: '#7999a8', alt: '#6f8e9d', seam: '#45606e', hi: '#96b6c5' }, // Deck 4+: Lido Coastal Slate
    ];

    themes.forEach((th, idx) => {
      for (let variant = 0; variant < 2; variant++) {
        const key = `deck-floor-${idx}-${variant}`;
        const tex = scene.textures.createCanvas(key, TILE_WIDTH, TILE_HEIGHT + 2);
        if (!tex) continue;
        const ctx = tex.getContext();
        this.clipIsoDiamond(ctx);

        ctx.fillStyle = variant === 0 ? th.base : th.alt;
        ctx.fillRect(0, 0, TILE_WIDTH, TILE_HEIGHT + 2);

        // Isometric teak plank seams running along the ship's fore-aft (+X) axis!
        ctx.strokeStyle = th.seam;
        ctx.lineWidth = 1;
        for (let k = -4; k <= 4; k++) {
          const offset = k * 8 + (variant === 1 ? 3 : 0);
          ctx.beginPath();
          ctx.moveTo(0, TILE_HEIGHT / 2 + offset);
          ctx.lineTo(TILE_WIDTH, TILE_HEIGHT + offset);
          ctx.stroke();

          // Warm wood specular highlight parallel to each plank seam
          ctx.strokeStyle = th.hi;
          ctx.globalAlpha = 0.28;
          ctx.beginPath();
          ctx.moveTo(0, TILE_HEIGHT / 2 + offset + 1.5);
          ctx.lineTo(TILE_WIDTH, TILE_HEIGHT + offset + 1.5);
          ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.strokeStyle = th.seam;
        }

        // Subtle cross plank butt-joint + brass deck nails
        ctx.strokeStyle = th.seam;
        ctx.globalAlpha = 0.45;
        ctx.beginPath();
        ctx.moveTo(TILE_WIDTH * 0.48, 0);
        ctx.lineTo(TILE_WIDTH * 0.16, TILE_HEIGHT);
        ctx.stroke();
        ctx.globalAlpha = 1;

        // Soft diamond outline for clear building grid readability
        ctx.restore();
        this.strokeIsoDiamond(ctx, 'rgba(30, 20, 10, 0.34)', 1);
        tex.refresh();
      }
    });
  }

  private static bakeGangwayAndStairs(scene: Phaser.Scene): void {
    // VIP Boarding Gangway red-carpet mat + golden anchor
    const gw = scene.textures.createCanvas('tile-gangway', TILE_WIDTH, TILE_HEIGHT + 2);
    if (gw) {
      const ctx = gw.getContext();
      this.clipIsoDiamond(ctx);
      ctx.fillStyle = '#255c82';
      ctx.fillRect(0, 0, TILE_WIDTH, TILE_HEIGHT);
      // Crimson welcome runner stripe
      ctx.fillStyle = '#a82d38';
      ctx.beginPath();
      ctx.moveTo(TILE_WIDTH * 0.5, 4);
      ctx.lineTo(TILE_WIDTH - 10, TILE_HEIGHT * 0.5);
      ctx.lineTo(TILE_WIDTH * 0.5, TILE_HEIGHT - 4);
      ctx.lineTo(10, TILE_HEIGHT * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#ffd54f';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
      this.strokeIsoDiamond(ctx, '#ffd54f', 1.8);
      gw.refresh();
    }

    // Upper Deck Brass-Railed Staircase
    const st = scene.textures.createCanvas('tile-stairs', TILE_WIDTH, TILE_HEIGHT + 2);
    if (st) {
      const ctx = st.getContext();
      this.clipIsoDiamond(ctx);
      ctx.fillStyle = '#2c4157';
      ctx.fillRect(0, 0, TILE_WIDTH, TILE_HEIGHT);
      // Stepped stair treads
      for (let i = 0; i < 5; i++) {
        const y = 6 + i * 4.5;
        ctx.fillStyle = i % 2 === 0 ? '#708aa6' : '#536d87';
        ctx.fillRect(14 + i * 2, y, 36 - i * 4, 3.2);
      }
      ctx.restore();
      this.strokeIsoDiamond(ctx, '#ffd54f', 1.8);
      st.refresh();
    }
  }

  // ── 3. PATTERNED ROOM FLOOR TILESETS (14 DISTINCT MATERIALS) ────────────────────

  private static bakeRoomFloorTextures(scene: Phaser.Scene): void {
    const ids = Object.keys(ROOM_CATALOG) as RoomTypeId[];
    for (const id of ids) {
      const key = `room-floor-${id}`;
      const tex = scene.textures.createCanvas(key, TILE_WIDTH, TILE_HEIGHT + 2);
      if (!tex) continue;
      const ctx = tex.getContext();
      const def = ROOM_CATALOG[id];
      const baseHex = `#${def.color.toString(16).padStart(6, '0')}`;
      const accHex = `#${def.accentColor.toString(16).padStart(6, '0')}`;

      this.clipIsoDiamond(ctx);
      ctx.fillStyle = baseHex;
      ctx.fillRect(0, 0, TILE_WIDTH, TILE_HEIGHT + 2);

      if (id === 'pool') {
        // Shimmering turquoise swimming pool water with underwater ceramic tile grid + caustics!
        const grad = ctx.createLinearGradient(0, 0, TILE_WIDTH, TILE_HEIGHT);
        grad.addColorStop(0, '#1fa6db');
        grad.addColorStop(0.5, '#2cc4f0');
        grad.addColorStop(1, '#168bc2');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, TILE_WIDTH, TILE_HEIGHT + 2);
        // Subtle underwater blue pool tiles
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.lineWidth = 0.8;
        for (let k = -3; k <= 3; k++) {
          ctx.beginPath();
          ctx.moveTo(0, TILE_HEIGHT / 2 + k * 8);
          ctx.lineTo(TILE_WIDTH, TILE_HEIGHT + k * 8);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(0, TILE_HEIGHT / 2 - k * 8);
          ctx.lineTo(TILE_WIDTH, -k * 8);
          ctx.stroke();
        }
        // Bright caustic ripple waves
        ctx.strokeStyle = 'rgba(220, 252, 255, 0.55)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(18, 14);
        ctx.quadraticCurveTo(28, 11, 38, 15);
        ctx.moveTo(24, 21);
        ctx.quadraticCurveTo(36, 18, 46, 22);
        ctx.stroke();
      } else if (id === 'snack') {
        // Classic retro red/cream diner checkerboard!
        ctx.fillStyle = '#d98f45';
        ctx.fillRect(0, 0, TILE_WIDTH, TILE_HEIGHT);
        ctx.fillStyle = '#f2dec0';
        for (let gy = 0; gy < 4; gy++) {
          for (let gx = 0; gx < 6; gx++) {
            if ((gx + gy) % 2 === 0) {
              ctx.fillRect(gx * 11, gy * 8, 11, 8);
            }
          }
        }
      } else if (id === 'cocktail_bar') {
        // Deep lounge plum floor with brass accent inlays
        ctx.fillStyle = '#5a3d82';
        ctx.fillRect(0, 0, TILE_WIDTH, TILE_HEIGHT);
        ctx.strokeStyle = 'rgba(255, 213, 79, 0.35)';
        ctx.lineWidth = 1.2;
        for (let y = 6; y < TILE_HEIGHT; y += 10) {
          ctx.beginPath();
          ctx.moveTo(8, y);
          ctx.lineTo(TILE_WIDTH - 8, y);
          ctx.stroke();
        }
      } else if (id === 'buffet') {
        // Coastal terracotta mosaic dining tile
        ctx.fillStyle = '#c86842';
        ctx.fillRect(0, 0, TILE_WIDTH, TILE_HEIGHT);
        ctx.strokeStyle = 'rgba(255, 224, 185, 0.35)';
        ctx.lineWidth = 1;
        for (let x = 8; x < TILE_WIDTH; x += 12) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x - 16, TILE_HEIGHT);
          ctx.stroke();
        }
      } else if (id === 'restaurant') {
        // Michelin gleaming dark-rose & cream marble parquet!
        ctx.fillStyle = '#6e283b';
        ctx.fillRect(0, 0, TILE_WIDTH, TILE_HEIGHT);
        ctx.fillStyle = 'rgba(255, 218, 224, 0.24)';
        ctx.beginPath();
        ctx.moveTo(TILE_WIDTH / 2, 4);
        ctx.lineTo(TILE_WIDTH - 8, TILE_HEIGHT / 2);
        ctx.lineTo(TILE_WIDTH / 2, TILE_HEIGHT - 4);
        ctx.lineTo(8, TILE_HEIGHT / 2);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 213, 79, 0.45)';
        ctx.lineWidth = 1;
        ctx.stroke();
      } else if (id === 'slots' || id === 'blackjack' || id === 'show_lounge' || id === 'theater') {
        // Ornate casino / theater patterned carpet with gold diamond filigree!
        ctx.fillStyle = baseHex;
        ctx.fillRect(0, 0, TILE_WIDTH, TILE_HEIGHT);
        ctx.strokeStyle = accHex;
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(TILE_WIDTH / 2, 6);
        ctx.lineTo(TILE_WIDTH - 12, TILE_HEIGHT / 2);
        ctx.lineTo(TILE_WIDTH / 2, TILE_HEIGHT - 6);
        ctx.lineTo(12, TILE_HEIGHT / 2);
        ctx.closePath();
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (id === 'bunk' || id === 'cabin' || id === 'deluxe_cabin') {
        // Plush cabin nautical carpet with woven horizontal texture + warm inset rug
        ctx.fillStyle = baseHex;
        ctx.fillRect(0, 0, TILE_WIDTH, TILE_HEIGHT);
        ctx.fillStyle = accHex;
        ctx.globalAlpha = id === 'deluxe_cabin' ? 0.32 : 0.2;
        ctx.beginPath();
        ctx.moveTo(TILE_WIDTH / 2, 5);
        ctx.lineTo(TILE_WIDTH - 10, TILE_HEIGHT / 2);
        ctx.lineTo(TILE_WIDTH / 2, TILE_HEIGHT - 5);
        ctx.lineTo(10, TILE_HEIGHT / 2);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
      } else if (id === 'toilet' || id === 'medbay') {
        // Clean glazed bathroom / clinic ceramic tile grid
        ctx.fillStyle = id === 'toilet' ? '#589e9a' : '#d8e4ec';
        ctx.fillRect(0, 0, TILE_WIDTH, TILE_HEIGHT);
        ctx.strokeStyle = id === 'toilet' ? 'rgba(230,255,255,0.35)' : 'rgba(180,60,70,0.22)';
        ctx.lineWidth = 0.9;
        for (let k = -3; k <= 3; k++) {
          ctx.beginPath();
          ctx.moveTo(0, TILE_HEIGHT / 2 + k * 8);
          ctx.lineTo(TILE_WIDTH, TILE_HEIGHT + k * 8);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(0, TILE_HEIGHT / 2 - k * 8);
          ctx.lineTo(TILE_WIDTH, -k * 8);
          ctx.stroke();
        }
      } else {
        // Industrial riveted deck plating (Crew Cabin / Brig)
        ctx.fillStyle = baseHex;
        ctx.fillRect(0, 0, TILE_WIDTH, TILE_HEIGHT);
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        ctx.fillRect(TILE_WIDTH / 2 - 10, TILE_HEIGHT / 2 - 1, 20, 2);
      }

      ctx.restore();
      tex.refresh();
    }
  }

  // ── 4. 16-BITMASK AUTOTILED BORDERS & POOL STONE COPING ─────────────────────────
  // Bitmask: bit 0 = N (y-1), bit 1 = E (x+1), bit 2 = S (y+1), bit 3 = W (x-1)
  // A set bit means neighbor IS the same room; we draw coping/trim on UNSET (outer!) edges!

  private static bakeAutotileBorders(scene: Phaser.Scene): void {
    const pts: [number, number][] = [
      [TILE_WIDTH / 2, 0],           // 0: top
      [TILE_WIDTH, TILE_HEIGHT / 2], // 1: right
      [TILE_WIDTH / 2, TILE_HEIGHT], // 2: bottom
      [0, TILE_HEIGHT / 2],          // 3: left
    ];

    for (let mask = 0; mask < 16; mask++) {
      // A. Lido Pool sunlit white travertine stone coping border
      const pKey = `pool-coping-${mask}`;
      const pTex = scene.textures.createCanvas(pKey, TILE_WIDTH, TILE_HEIGHT + 2);
      if (pTex) {
        const ctx = pTex.getContext();
        for (let edge = 0; edge < 4; edge++) {
          if ((mask & (1 << edge)) !== 0) continue; // Interior pool edge -> seamless water!
          const a = pts[edge];
          const b = pts[(edge + 1) % 4];
          ctx.strokeStyle = '#eaf4fa';
          ctx.lineWidth = 4.6;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(a[0], a[1]);
          ctx.lineTo(b[0], b[1]);
          ctx.stroke();

          ctx.strokeStyle = '#8faec4';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(a[0], a[1]);
          ctx.lineTo(b[0], b[1]);
          ctx.stroke();
        }
        pTex.refresh();
      }

      // B. Architectural room trim / recessed molding border
      const rKey = `room-trim-${mask}`;
      const rTex = scene.textures.createCanvas(rKey, TILE_WIDTH, TILE_HEIGHT + 2);
      if (rTex) {
        const ctx = rTex.getContext();
        for (let edge = 0; edge < 4; edge++) {
          if ((mask & (1 << edge)) !== 0) continue;
          const a = pts[edge];
          const b = pts[(edge + 1) % 4];
          ctx.strokeStyle = 'rgba(12, 20, 32, 0.55)';
          ctx.lineWidth = 3;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(a[0], a[1]);
          ctx.lineTo(b[0], b[1]);
          ctx.stroke();

          ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(a[0], a[1] - 0.5);
          ctx.lineTo(b[0], b[1] - 0.5);
          ctx.stroke();
        }
        rTex.refresh();
      }
    }
  }

  // ── 5. 3D SHADED ISOMETRIC ROOM PROP SPRITES (64×52) ────────────────────────────

  private static bakeRoomPropTextures(scene: Phaser.Scene): void {
    const ids = Object.keys(ROOM_CATALOG) as RoomTypeId[];
    for (const id of ids) {
      const key = `prop-${id}`;
      const W = 64;
      const H = 52;
      const tex = scene.textures.createCanvas(key, W, H);
      if (!tex) continue;
      const ctx = tex.getContext();
      const cx = 32;
      const cy = 34; // Floor center inside the 64×52 canvas

      // Soft ambient contact shadow
      ctx.fillStyle = 'rgba(6, 12, 20, 0.34)';
      ctx.beginPath();
      ctx.ellipse(cx, cy + 2, 16, 8, 0, 0, Math.PI * 2);
      ctx.fill();

      if (id === 'bunk' || id === 'cabin' || id === 'deluxe_cabin') {
        const isDeluxe = id === 'deluxe_cabin';
        const isDouble = id === 'cabin';
        // 3D Wooden bed frame + plush duvet + pillow(s)
        this.isoBox(ctx, cx - 2, cy + 1, isDouble || isDeluxe ? 14 : 10, 7, 5, '#7a5230', '#5c3c22', '#8f623a');
        const quiltTop = isDeluxe ? '#ffd54f' : isDouble ? '#4fc3f7' : '#5b9bd5';
        const quiltSide = isDeluxe ? '#c99722' : isDouble ? '#2b88b5' : '#3a6ea5';
        this.isoBox(ctx, cx - 2, cy - 2, isDouble || isDeluxe ? 13 : 9.5, 6.5, 3, quiltSide, quiltSide, quiltTop);
        // Fluffy white pillow(s)
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(cx - 7, cy - 6, 4.5, 2.5, -0.35, 0, Math.PI * 2);
        ctx.fill();
        if (isDouble || isDeluxe) {
          ctx.beginPath();
          ctx.ellipse(cx - 2, cy - 8, 4.5, 2.5, -0.35, 0, Math.PI * 2);
          ctx.fill();
        }
        // Warm glowing bedside lamp
        ctx.fillStyle = '#ffe082';
        ctx.beginPath();
        ctx.arc(cx + 9, cy - 7, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff9c4';
        ctx.beginPath();
        ctx.arc(cx + 9, cy - 7, 1.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (id === 'staff_cabin') {
        // Metal twin bunk bed frame
        this.isoBox(ctx, cx, cy + 1, 11, 5.5, 4, '#546e7a', '#37474f', '#90a4ae');
        this.isoBox(ctx, cx, cy - 7, 11, 5.5, 3, '#607d8b', '#455a64', '#b0bec5');
        ctx.strokeStyle = '#cfd8dc';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(cx - 10, cy + 1); ctx.lineTo(cx - 10, cy - 11);
        ctx.moveTo(cx + 10, cy + 1); ctx.lineTo(cx + 10, cy - 11);
        ctx.stroke();
      } else if (id === 'snack') {
        // Snack Bar striped awning stand + roller counter
        this.isoBox(ctx, cx, cy + 1, 13, 6.5, 8, '#d97736', '#a85320', '#f5cba7');
        // Red & white striped roof canopy
        this.isoBox(ctx, cx, cy - 11, 15, 7.5, 3.5, '#c62828', '#8e1c1c', '#ef5350');
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cx - 6, cy - 14); ctx.lineTo(cx + 4, cy - 9);
        ctx.moveTo(cx + 2, cy - 16); ctx.lineTo(cx + 12, cy - 11);
        ctx.stroke();
      } else if (id === 'cocktail_bar') {
        // Plum bar counter with glowing bottles & brass rail
        this.isoBox(ctx, cx, cy + 1, 14, 6.5, 7, '#6a4c9c', '#452978', '#d1c4e9');
        ctx.fillStyle = '#ff8a80';
        ctx.fillRect(cx - 8, cy - 10, 3, 5);
        ctx.fillStyle = '#80cbc4';
        ctx.fillRect(cx - 3, cy - 11, 3, 6);
        ctx.fillStyle = '#ffe082';
        ctx.fillRect(cx + 2, cy - 10, 3, 5);
        ctx.strokeStyle = '#ffd54f';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(cx - 11, cy - 4);
        ctx.lineTo(cx + 11, cy - 4);
        ctx.stroke();
      } else if (id === 'buffet') {
        // Brass-hooded seafood buffet counter with chilled shrimp & ice trays!
        this.isoBox(ctx, cx, cy + 1, 15, 7.5, 7, '#a85032', '#7a351e', '#f2e8dc');
        // Pink shrimp & salad trays on top
        ctx.fillStyle = '#ff8a80';
        ctx.fillRect(cx - 8, cy - 9, 6, 3.5);
        ctx.fillStyle = '#81c784';
        ctx.fillRect(cx + 1, cy - 8, 6, 3.5);
        // Brass sneeze guard hood
        ctx.strokeStyle = '#ffd54f';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(cx - 10, cy - 13);
        ctx.lineTo(cx + 10, cy - 13);
        ctx.stroke();
      } else if (id === 'restaurant') {
        // Michelin round draped white-tablecloth dining table with golden candle!
        ctx.fillStyle = '#5c2334';
        ctx.fillRect(cx - 2, cy - 4, 4, 7);
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(cx, cy - 5, 11, 6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffd54f';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        // Candle glow
        ctx.fillStyle = '#ffe082';
        ctx.beginPath();
        ctx.arc(cx, cy - 8, 2.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (id === 'slots') {
        // Twin glowing 3D neon slot machine cabinets!
        this.isoBox(ctx, cx - 6, cy + 1, 6, 4.5, 12, '#8e24aa', '#5e1673', '#ce93d8');
        this.isoBox(ctx, cx + 6, cy + 2, 6, 4.5, 12, '#ab47bc', '#6a1b9a', '#f48fb1');
        // Bright glowing 7-7-7 screens
        ctx.fillStyle = '#ffe082';
        ctx.fillRect(cx - 9, cy - 10, 5, 4);
        ctx.fillRect(cx + 3, cy - 9, 5, 4);
      } else if (id === 'blackjack') {
        // Emerald green felt semicircular dealer table with gold trim & chips!
        ctx.fillStyle = '#4e342e';
        ctx.beginPath();
        ctx.ellipse(cx, cy - 2, 14, 7.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#2e9e5b';
        ctx.beginPath();
        ctx.ellipse(cx, cy - 4, 12, 6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffd54f';
        ctx.lineWidth = 1.1;
        ctx.stroke();
        // Stacks of chips
        ctx.fillStyle = '#ef5350';
        ctx.fillRect(cx - 4, cy - 6, 3, 2.5);
        ctx.fillStyle = '#42a5f5';
        ctx.fillRect(cx + 2, cy - 5, 3, 2.5);
      } else if (id === 'show_lounge') {
        // Compact cabaret stage: velvet riser, curtain posts, and magician spotlight.
        this.isoBox(ctx, cx, cy + 1, 16, 7, 4, '#5d2f70', '#3d1c4d', '#9c5bb2');
        ctx.fillStyle = '#f6d365';
        ctx.beginPath();
        ctx.arc(cx, cy - 8, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#20132a';
        ctx.fillRect(cx - 8, cy - 10, 3, 13);
        ctx.fillRect(cx + 5, cy - 10, 3, 13);
      } else if (id === 'theater') {
        // Plush velvet tiered seats & golden stage footlights
        this.isoBox(ctx, cx, cy - 5, 14, 4, 5, '#8e244d', '#5c1430', '#d81b60');
        this.isoBox(ctx, cx, cy + 2, 14, 4, 4, '#ad1457', '#6e0d38', '#ec407a');
        ctx.fillStyle = '#ffd54f';
        ctx.fillRect(cx - 9, cy - 11, 3, 2);
        ctx.fillRect(cx + 6, cy - 11, 3, 2);
      } else if (id === 'pool') {
        // Floating bright coral swim ring on the sparkling pool water!
        ctx.strokeStyle = '#ff7043';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.ellipse(cx, cy - 2, 7.5, 4.2, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.ellipse(cx - 1, cy - 3, 6.5, 3.5, 0, 0, Math.PI * 0.7);
        ctx.stroke();
      } else if (id === 'toilet') {
        // Crisp white porcelain stall partition & fixture
        this.isoBox(ctx, cx - 2, cy, 8, 5, 10, '#cfd8dc', '#90a4ae', '#eceff1');
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(cx + 5, cy - 1, 4.5, 3, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (id === 'medbay') {
        // Clean hospital bed + glowing red cross emblem
        this.isoBox(ctx, cx, cy + 1, 13, 6, 5, '#cfd8dc', '#90a4ae', '#ffffff');
        ctx.fillStyle = '#e53935';
        ctx.fillRect(cx - 2, cy - 8, 4, 9);
        ctx.fillRect(cx - 5, cy - 5, 10, 3);
      } else if (id === 'brig') {
        // Riveted iron jail cell bars
        this.isoBox(ctx, cx, cy + 1, 12, 6, 3, '#455a64', '#263238', '#607d8b');
        ctx.strokeStyle = '#cfd8dc';
        ctx.lineWidth = 1.8;
        for (let bx = -8; bx <= 8; bx += 4) {
          ctx.beginPath();
          ctx.moveTo(cx + bx, cy + 1);
          ctx.lineTo(cx + bx, cy - 13);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.moveTo(cx - 10, cy - 13);
        ctx.lineTo(cx + 10, cy - 13);
        ctx.stroke();
      }

      tex.refresh();
    }
  }

  private static clipIsoDiamond(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(TILE_WIDTH / 2, 0);
    ctx.lineTo(TILE_WIDTH, TILE_HEIGHT / 2);
    ctx.lineTo(TILE_WIDTH / 2, TILE_HEIGHT);
    ctx.lineTo(0, TILE_HEIGHT / 2);
    ctx.closePath();
    ctx.clip();
  }

  private static strokeIsoDiamond(ctx: CanvasRenderingContext2D, color: string, width: number): void {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(TILE_WIDTH / 2, 0);
    ctx.lineTo(TILE_WIDTH, TILE_HEIGHT / 2);
    ctx.lineTo(TILE_WIDTH / 2, TILE_HEIGHT);
    ctx.lineTo(0, TILE_HEIGHT / 2);
    ctx.closePath();
    ctx.stroke();
  }

  /** Draws a clean shaded 3D isometric box on a 2D canvas. */
  private static isoBox(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    h: number,
    leftCol: string,
    rightCol: string,
    topCol: string
  ): void {
    // Left face
    ctx.fillStyle = leftCol;
    ctx.beginPath();
    ctx.moveTo(cx - rx, cy);
    ctx.lineTo(cx, cy + ry);
    ctx.lineTo(cx, cy + ry - h);
    ctx.lineTo(cx - rx, cy - h);
    ctx.closePath();
    ctx.fill();

    // Right face
    ctx.fillStyle = rightCol;
    ctx.beginPath();
    ctx.moveTo(cx, cy + ry);
    ctx.lineTo(cx + rx, cy);
    ctx.lineTo(cx + rx, cy - h);
    ctx.lineTo(cx, cy + ry - h);
    ctx.closePath();
    ctx.fill();

    // Top face
    ctx.fillStyle = topCol;
    ctx.beginPath();
    ctx.moveTo(cx, cy - ry - h);
    ctx.lineTo(cx + rx, cy - h);
    ctx.lineTo(cx, cy + ry - h);
    ctx.lineTo(cx - rx, cy - h);
    ctx.closePath();
    ctx.fill();
  }
}

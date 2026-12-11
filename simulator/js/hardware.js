/**
 * hardware.js
 * OLED (SSD1306 / SH1106: 128x32 & 128x64 リアルタイム切替) + CardKB + WS2812 LED + ブザー + GPIO 模擬
 * oled.cpp / host.cpp / cardkb.cpp の動作を 1 ドット・1 キー単位で忠実再現
 */
(function (global) {
  'use strict';

  const OLED_WIDTH = 128;
  const OLED_COLMAX = 21; // 6ドット × 21文字 = 126ドット (+ 左2ドット余白 = 128ドット)

  // oled.cpp 21-118行目: 5x7 ASCII フォント (0x20〜0x7F、0x7F は塗りつぶしカーソル)
  const FONT_5X7 = new Uint8Array([
    0x00, 0x00, 0x00, 0x00, 0x00, // (space)
    0x00, 0x00, 0x5F, 0x00, 0x00, // !
    0x00, 0x07, 0x00, 0x07, 0x00, // "
    0x14, 0x7F, 0x14, 0x7F, 0x14, // #
    0x24, 0x2A, 0x7F, 0x2A, 0x12, // $
    0x23, 0x13, 0x08, 0x64, 0x62, // %
    0x36, 0x49, 0x55, 0x22, 0x50, // &
    0x00, 0x05, 0x03, 0x00, 0x00, // '
    0x00, 0x1C, 0x22, 0x41, 0x00, // (
    0x00, 0x41, 0x22, 0x1C, 0x00, // )
    0x08, 0x2A, 0x1C, 0x2A, 0x08, // *
    0x08, 0x08, 0x3E, 0x08, 0x08, // +
    0x00, 0x50, 0x30, 0x00, 0x00, // ,
    0x08, 0x08, 0x08, 0x08, 0x08, // -
    0x00, 0x60, 0x60, 0x00, 0x00, // .
    0x20, 0x10, 0x08, 0x04, 0x02, // /
    0x3E, 0x51, 0x49, 0x45, 0x3E, // 0
    0x00, 0x42, 0x7F, 0x40, 0x00, // 1
    0x42, 0x61, 0x51, 0x49, 0x46, // 2
    0x21, 0x41, 0x45, 0x4B, 0x31, // 3
    0x18, 0x14, 0x12, 0x7F, 0x10, // 4
    0x27, 0x45, 0x45, 0x45, 0x39, // 5
    0x3C, 0x4A, 0x49, 0x49, 0x30, // 6
    0x01, 0x71, 0x09, 0x05, 0x03, // 7
    0x36, 0x49, 0x49, 0x49, 0x36, // 8
    0x06, 0x49, 0x49, 0x29, 0x1E, // 9
    0x00, 0x36, 0x36, 0x00, 0x00, // :
    0x00, 0x56, 0x36, 0x00, 0x00, // ;
    0x00, 0x08, 0x14, 0x22, 0x41, // <
    0x14, 0x14, 0x14, 0x14, 0x14, // =
    0x41, 0x22, 0x14, 0x08, 0x00, // >
    0x02, 0x01, 0x51, 0x09, 0x06, // ?
    0x32, 0x49, 0x79, 0x41, 0x3E, // @
    0x7E, 0x11, 0x11, 0x11, 0x7E, // A
    0x7F, 0x49, 0x49, 0x49, 0x36, // B
    0x3E, 0x41, 0x41, 0x41, 0x22, // C
    0x7F, 0x41, 0x41, 0x22, 0x1C, // D
    0x7F, 0x49, 0x49, 0x49, 0x41, // E
    0x7F, 0x09, 0x09, 0x01, 0x01, // F
    0x3E, 0x41, 0x41, 0x51, 0x32, // G
    0x7F, 0x08, 0x08, 0x08, 0x7F, // H
    0x00, 0x41, 0x7F, 0x41, 0x00, // I
    0x20, 0x40, 0x41, 0x3F, 0x01, // J
    0x7F, 0x08, 0x14, 0x22, 0x41, // K
    0x7F, 0x40, 0x40, 0x40, 0x40, // L
    0x7F, 0x02, 0x04, 0x02, 0x7F, // M
    0x7F, 0x04, 0x08, 0x10, 0x7F, // N
    0x3E, 0x41, 0x41, 0x41, 0x3E, // O
    0x7F, 0x09, 0x09, 0x09, 0x06, // P
    0x3E, 0x41, 0x51, 0x21, 0x5E, // Q
    0x7F, 0x09, 0x19, 0x29, 0x46, // R
    0x46, 0x49, 0x49, 0x49, 0x31, // S
    0x01, 0x01, 0x7F, 0x01, 0x01, // T
    0x3F, 0x40, 0x40, 0x40, 0x3F, // U
    0x1F, 0x20, 0x40, 0x20, 0x1F, // V
    0x7F, 0x20, 0x18, 0x20, 0x7F, // W
    0x63, 0x14, 0x08, 0x14, 0x63, // X
    0x03, 0x04, 0x78, 0x04, 0x03, // Y
    0x61, 0x51, 0x49, 0x45, 0x43, // Z
    0x00, 0x00, 0x7F, 0x41, 0x41, // [
    0x02, 0x04, 0x08, 0x10, 0x20, // \
    0x41, 0x41, 0x7F, 0x00, 0x00, // ]
    0x04, 0x02, 0x01, 0x02, 0x04, // ^
    0x40, 0x40, 0x40, 0x40, 0x40, // _
    0x00, 0x01, 0x02, 0x04, 0x00, // `
    0x20, 0x54, 0x54, 0x54, 0x78, // a
    0x7F, 0x48, 0x44, 0x44, 0x38, // b
    0x38, 0x44, 0x44, 0x44, 0x20, // c
    0x38, 0x44, 0x44, 0x48, 0x7F, // d
    0x38, 0x54, 0x54, 0x54, 0x18, // e
    0x08, 0x7E, 0x09, 0x01, 0x02, // f
    0x08, 0x14, 0x54, 0x54, 0x3C, // g
    0x7F, 0x08, 0x04, 0x04, 0x78, // h
    0x00, 0x44, 0x7D, 0x40, 0x00, // i
    0x20, 0x40, 0x44, 0x3D, 0x00, // j
    0x00, 0x7F, 0x10, 0x28, 0x44, // k
    0x00, 0x41, 0x7F, 0x40, 0x00, // l
    0x7C, 0x04, 0x18, 0x04, 0x78, // m
    0x7C, 0x08, 0x04, 0x04, 0x78, // n
    0x38, 0x44, 0x44, 0x44, 0x38, // o
    0x7C, 0x14, 0x14, 0x14, 0x08, // p
    0x08, 0x14, 0x14, 0x18, 0x7C, // q
    0x7C, 0x08, 0x04, 0x04, 0x08, // r
    0x48, 0x54, 0x54, 0x54, 0x20, // s
    0x04, 0x3F, 0x44, 0x40, 0x20, // t
    0x3C, 0x40, 0x40, 0x20, 0x7C, // u
    0x1C, 0x20, 0x40, 0x20, 0x1C, // v
    0x3C, 0x40, 0x30, 0x40, 0x3C, // w
    0x44, 0x28, 0x10, 0x28, 0x44, // x
    0x0C, 0x50, 0x50, 0x50, 0x3C, // y
    0x44, 0x64, 0x54, 0x4C, 0x44, // z
    0x00, 0x08, 0x36, 0x41, 0x00, // {
    0x00, 0x00, 0x7F, 0x00, 0x00, // |
    0x00, 0x41, 0x36, 0x08, 0x00, // }
    0x0C, 0x02, 0x0C, 0x10, 0x0C, // ~
    0x7F, 0x7F, 0x7F, 0x7F, 0x7F  // 0x7F cursor block
  ]);

  // cardkb.cpp 28-51行目: KeyMap[48][3] = { normal, shift, sym }
  const CARDKB_LAYOUT = [
    // Row 0 (A3: d0..d11)
    { idx: 0,  label: 'ESC',   codes: [27, 27, 27],   row: 0, col: 0, cls: 'key-fn-sm' },
    { idx: 1,  label: '1', sym: '!', codes: [49, 49, 33], row: 0, col: 1 },
    { idx: 2,  label: '2', sym: '@', codes: [50, 50, 64], row: 0, col: 2 },
    { idx: 3,  label: '3', sym: '#', codes: [51, 51, 35], row: 0, col: 3 },
    { idx: 4,  label: '4', sym: '$', codes: [52, 52, 36], row: 0, col: 4 },
    { idx: 5,  label: '5', sym: '%', codes: [53, 53, 37], row: 0, col: 5 },
    { idx: 6,  label: '6', sym: '^', codes: [54, 54, 94], row: 0, col: 6 },
    { idx: 7,  label: '7', sym: '&', codes: [55, 55, 38], row: 0, col: 7 },
    { idx: 8,  label: '8', sym: '*', codes: [56, 56, 42], row: 0, col: 8 },
    { idx: 9,  label: '9', sym: '(', codes: [57, 57, 40], row: 0, col: 9 },
    { idx: 10, label: '0', sym: ')', codes: [48, 48, 41], row: 0, col: 10 },
    { idx: 11, label: 'DEL',   codes: [8, 127, 8],    row: 0, col: 11, cls: 'key-fn-sm' },

    // Row 1 (A2: d0..d10, d11 empty)
    { idx: 12, label: 'TAB',   codes: [9, 9, 9],      row: 1, col: 0, cls: 'key-fn-sm' },
    { idx: 13, label: 'Q', sym: '{', codes: [113, 81, 123], row: 1, col: 1 },
    { idx: 14, label: 'W', sym: '}', codes: [119, 87, 125], row: 1, col: 2 },
    { idx: 15, label: 'E', sym: '[', codes: [101, 69, 91],  row: 1, col: 3 },
    { idx: 16, label: 'R', sym: ']', codes: [114, 82, 93],  row: 1, col: 4 },
    { idx: 17, label: 'T', sym: '/', codes: [116, 84, 47],  row: 1, col: 5 },
    { idx: 18, label: 'Y', sym: '\\',codes: [121, 89, 92],  row: 1, col: 6 },
    { idx: 19, label: 'U', sym: '|', codes: [117, 85, 124], row: 1, col: 7 },
    { idx: 20, label: 'I', sym: '~', codes: [105, 73, 126], row: 1, col: 8 },
    { idx: 21, label: 'O', sym: "'", codes: [111, 79, 39],  row: 1, col: 9 },
    { idx: 22, label: 'P', sym: '"', codes: [112, 80, 34],  row: 1, col: 10 },

    // Row 2 (A1: d0..d11)
    { idx: 24, label: '←',     codes: [180, 180, 180], row: 2, col: 0, cls: 'key-arrow' },
    { idx: 25, label: '↑',     codes: [181, 181, 181], row: 2, col: 1, cls: 'key-arrow' },
    { idx: 26, label: 'A', sym: ';', codes: [97, 65, 59],   row: 2, col: 2 },
    { idx: 27, label: 'S', sym: ':', codes: [115, 83, 58],  row: 2, col: 3 },
    { idx: 28, label: 'D', sym: '`', codes: [100, 68, 96],  row: 2, col: 4 },
    { idx: 29, label: 'F', sym: '+', codes: [102, 70, 43],  row: 2, col: 5 },
    { idx: 30, label: 'G', sym: '-', codes: [103, 71, 45],  row: 2, col: 6 },
    { idx: 31, label: 'H', sym: '_', codes: [104, 72, 95],  row: 2, col: 7 },
    { idx: 32, label: 'J', sym: '=', codes: [106, 74, 61],  row: 2, col: 8 },
    { idx: 33, label: 'K', sym: '?', codes: [107, 75, 63],  row: 2, col: 9 },
    { idx: 34, label: 'L', sym: '',  codes: [108, 76, 0],   row: 2, col: 10 },
    { idx: 35, label: 'ENT',   codes: [13, 13, 13],    row: 2, col: 11, cls: 'key-enter' },

    // Row 3 (A0: d0..d11)
    { idx: 36, label: '↓',     codes: [182, 182, 182], row: 3, col: 0, cls: 'key-arrow' },
    { idx: 37, label: '→',     codes: [183, 183, 183], row: 3, col: 1, cls: 'key-arrow' },
    { idx: 38, label: 'Z', sym: '',  codes: [122, 90, 0],   row: 3, col: 2 },
    { idx: 39, label: 'X', sym: '',  codes: [120, 88, 0],   row: 3, col: 3 },
    { idx: 40, label: 'C', sym: '',  codes: [99, 67, 0],    row: 3, col: 4 },
    { idx: 41, label: 'V', sym: '',  codes: [118, 86, 0],   row: 3, col: 5 },
    { idx: 42, label: 'B', sym: '',  codes: [98, 66, 0],    row: 3, col: 6 },
    { idx: 43, label: 'N', sym: '',  codes: [110, 78, 0],   row: 3, col: 7 },
    { idx: 44, label: 'M', sym: '',  codes: [109, 77, 0],   row: 3, col: 8 },
    { idx: 45, label: ',', sym: '<', codes: [44, 44, 60],   row: 3, col: 9 },
    { idx: 46, label: '.', sym: '>', codes: [46, 46, 62],   row: 3, col: 10 },
    { idx: 47, label: 'SPACE', codes: [32, 32, 32],    row: 3, col: 11, cls: 'key-space' }
  ];

  // OLED 発光色テーマ
  const OLED_THEMES = {
    cyan:        { on: '#4cf3ff', onTop: '#4cf3ff', off: '#081117', grid: 'rgba(0, 0, 0, 0.35)' },
    white:       { on: '#f2f7ff', onTop: '#f2f7ff', off: '#0a0c10', grid: 'rgba(0, 0, 0, 0.35)' },
    amber:       { on: '#ffb740', onTop: '#ffb740', off: '#140d04', grid: 'rgba(0, 0, 0, 0.35)' },
    yellow_blue: { on: '#3ce2ff', onTop: '#ffe047', off: '#071018', grid: 'rgba(0, 0, 0, 0.35)' }
  };

  class OledDisplay {
    constructor(canvas, height = 32) {
      this.canvas = canvas;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.width = OLED_WIDTH;
      this.height = (height === 64) ? 64 : 32;
      this.rowMax = (this.height === 64) ? 8 : 4;
      this.colMax = OLED_COLMAX;

      this.scale = 3;
      this.theme = 'cyan';
      this.showGrid = true;
      this.flipped = false;

      // GDDRAM: 最大 8 ページ × 132 バイト
      this.vram = new Uint8Array(8 * 132);
      this._updateCanvasDimensions();
      this.clear();
    }

    setResolution(height) {
      const h = (height === 64) ? 64 : 32;
      if (this.height === h) return;
      this.height = h;
      this.rowMax = (h === 64) ? 8 : 4;
      this._updateCanvasDimensions();
      this.render();
    }

    setScale(scale) {
      this.scale = Math.max(1, Math.min(6, scale | 0));
      this._updateCanvasDimensions();
      this.render();
    }

    setTheme(themeName) {
      if (OLED_THEMES[themeName]) {
        this.theme = themeName;
        this.render();
      }
    }

    setShowGrid(show) {
      this.showGrid = !!show;
      this.render();
    }

    _updateCanvasDimensions() {
      if (!this.canvas) return;
      this.canvas.width = this.width * this.scale;
      this.canvas.height = this.height * this.scale;
    }

    clear() {
      this.vram.fill(0);
      this.render();
    }

    // oled.cpp 191-213行目: 1行分 (21文字 × 6ドット) を左 2px オフセット位置に書き込む
    // カーソル位置は文字を白黒反転して描く（行途中編集時にカーソル下の文字が読めるようにするため）
    drawLine(row, textChars, cursorCol) {
      if (row < 0 || row >= this.rowMax) return;
      const pageBase = row * 132;
      // 左右余白クリア
      this.vram[pageBase + 0] = 0;
      this.vram[pageBase + 1] = 0;
      let px = 2;
      for (let x = 0; x < OLED_COLMAX; x++) {
        let c = textChars[x] & 0xFF;
        if (x === cursorCol) {
          if (c < 0x20 || c > 0x7E) c = 0x20;
          const glyphOff = (c - 0x20) * 5;
          for (let i = 0; i < 5; i++) {
            this.vram[pageBase + px++] = FONT_5X7[glyphOff + i] ^ 0x7F;
          }
          this.vram[pageBase + px++] = 0x00;
          continue;
        } else if (c <= 0x20 || c > 0x7F) {
          for (let i = 0; i < 6; i++) this.vram[pageBase + px++] = 0x00;
          continue;
        }
        const glyphOff = (c - 0x20) * 5;
        for (let i = 0; i < 5; i++) {
          this.vram[pageBase + px++] = FONT_5X7[glyphOff + i];
        }
        this.vram[pageBase + px++] = 0x00;
      }
      for (; px < 132; px++) {
        this.vram[pageBase + px] = 0x00;
      }
    }

    // oled.cpp 209-213行目: 6×8 ドットのイメージ描画
    drawImg(col, row, img6Bytes) {
      if (row < 0 || row >= this.rowMax) return;
      const safeCol = Math.min(Math.max(0, col), OLED_COLMAX - 1);
      const startPx = safeCol * 6 + 2;
      const pageBase = row * 132;
      for (let i = 0; i < 6; i++) {
        this.vram[pageBase + startPx + i] = img6Bytes[i] & 0xFF;
      }
      this.render();
    }

    render() {
      if (!this.ctx) return;
      const ctx = this.ctx;
      const s = this.scale;
      const palette = OLED_THEMES[this.theme] || OLED_THEMES.cyan;

      ctx.fillStyle = palette.off;
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

      const dotSize = (this.showGrid && s >= 3) ? (s - 0.65) : s;

      for (let page = 0; page < this.rowMax; page++) {
        const pageBase = page * 132;
        for (let x = 0; x < OLED_WIDTH; x++) {
          const byteVal = this.vram[pageBase + x];
          if (byteVal === 0) continue;
          for (let bit = 0; bit < 8; bit++) {
            if (byteVal & (1 << bit)) {
              const py = page * 8 + bit;
              const drawX = this.flipped ? (OLED_WIDTH - 1 - x) : x;
              const drawY = this.flipped ? (this.height - 1 - py) : py;
              ctx.fillStyle = (py < 16) ? palette.onTop : palette.on;
              ctx.fillRect(drawX * s, drawY * s, dotSize, dotSize);
            }
          }
        }
      }
    }

    /**
     * テスト・検証用: 特定ピクセル (0..127, 0..height-1) が点灯しているか返す
     */
    getPixel(x, y) {
      if (x < 0 || x >= OLED_WIDTH || y < 0 || y >= this.height) return false;
      const page = y >> 3;
      const bit = y & 7;
      return !!(this.vram[page * 132 + x] & (1 << bit));
    }
  }

  /**
   * Web Audio API によるピエゾブザー模擬 (host.cpp: host_click / host_startupTone)
   */
  class BuzzerAudio {
    constructor() {
      this.enabled = false; // host.h 既定 BUZZER=0 だが UI トグルで ON 可能
      this.audioCtx = null;
    }

    _ensureCtx() {
      if (!this.enabled) return null;
      const AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return null;
      if (!this.audioCtx) {
        this.audioCtx = new AC();
      }
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      return this.audioCtx;
    }

    click() {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = 1200;
      gain.gain.setValueAtTime(0.05, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.008);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.009);
    }

    startupTone() {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      // host.cpp 61-72行目: 250Hz 200ms -> 100ms 休符 -> 500Hz 200ms
      const playBeep = (freq, startOffset, duration) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.06, ctx.currentTime + startOffset);
        gain.gain.setValueAtTime(0.001, ctx.currentTime + startOffset + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + startOffset);
        osc.stop(ctx.currentTime + startOffset + duration + 0.01);
      };
      playBeep(250, 0.0, 0.18);
      playBeep(500, 0.28, 0.18);
    }
  }

  /**
   * HostHardware: host.cpp の画面バッファ・行入力・INKEY$・ESC判定・CardKB LED・仮想 GPIO を統合管理
   */
  class HostHardware {
    constructor(oled) {
      this.oled = oled;
      this.buzzer = new BuzzerAudio();

      this.colMax = OLED_COLMAX;
      this.rowMax = oled ? oled.rowMax : 4;
      this.screenBuffer = new Uint8Array(this.colMax * this.rowMax);
      this.screenBuffer.fill(0x20);
      this.dirtyMask = 0xFF;

      this.curX = 0;
      this.curY = 0;
      this.inputMode = false;
      this.cursorBlinkOn = true;
      this.lastRefreshTime = 0;

      // キーキュー・INKEY$・ESC
      this.keyQueue = [];
      this.inkeyChar = 0;
      this.escPending = false;

      // CardKB 修飾モード (0:通常, 1:Shift単, 2:Shiftロック, 3:Sym単, 4:Symロック, 5:Fn単, 6:Fnロック)
      this.modMode = 0;
      this.ledColor = { r: 0, g: 0, b: 0, label: 'OFF' };

      // 行入力 (readLineAsync) の状態 & ラインエディタ行呼出プロバイダ
      this._lineInputSession = null;
      this._waitKeyResolver = null;
      this.lineEditProvider = null;

      // 仮想 GPIO 状態 (ピン 0..19: D0..D13, A0..A5)
      this.pins = Array.from({ length: 20 }, (_, i) => ({
        pin: i,
        mode: 0,       // 0=INPUT, 1=OUTPUT, 2=INPUT_PULLUP
        digital: 0,    // 0 or 1
        analog: 512    // 0..1023 (A0=14..A5=19 等)
      }));

      this.onLedChange = null;
      this.onModModeChange = null;
      this.onGpioChange = null;
      this.onScreenChange = null;

      this._blinkInterval = null;
    }

    startCursorBlinkLoop() {
      if (this._blinkInterval) clearInterval(this._blinkInterval);
      this._blinkInterval = setInterval(() => {
        this.cursorBlinkOn = !this.cursorBlinkOn;
        if (this.inputMode) {
          this.dirtyMask |= (1 << Math.min(this.curY, this.rowMax - 1));
          this.showBuffer();
        }
        this._updateModifierLed();
      }, 450);
    }

    stopCursorBlinkLoop() {
      if (this._blinkInterval) {
        clearInterval(this._blinkInterval);
        this._blinkInterval = null;
      }
    }

    /**
     * OLED 解像度 (32 / 64) を切り替える。既存の表示行を極力維持する。
     */
    setOledHeight(height, clearOnSwitch = false) {
      const newRowMax = (height === 64) ? 8 : 4;
      if (newRowMax === this.rowMax && !clearOnSwitch) {
        if (this.oled) this.oled.setResolution(height);
        return;
      }

      const oldBuf = this.screenBuffer;
      const oldRowMax = this.rowMax;
      const oldCurY = this.curY;

      this.rowMax = newRowMax;
      this.screenBuffer = new Uint8Array(this.colMax * newRowMax);
      this.screenBuffer.fill(0x20);

      if (!clearOnSwitch) {
        if (newRowMax > oldRowMax) {
          // 4行 -> 8行: 上4行をそのままコピー
          this.screenBuffer.set(oldBuf, 0);
        } else {
          // 8行 -> 4行: 現在のカーソル行が見えるように下側を優先して引き継ぐ
          const startRow = Math.max(0, Math.min(oldRowMax - newRowMax, oldCurY - (newRowMax - 1)));
          this.screenBuffer.set(
            oldBuf.subarray(startRow * this.colMax, (startRow + newRowMax) * this.colMax),
            0
          );
          this.curY = Math.max(0, Math.min(newRowMax - 1, oldCurY - startRow));
          if (this._lineInputSession) {
            const shiftChars = startRow * this.colMax;
            this._lineInputSession.startPos = Math.max(0, this._lineInputSession.startPos - shiftChars);
            this._lineInputSession.pos = Math.max(this._lineInputSession.startPos,
              Math.min(this.screenBuffer.length - 1, this._lineInputSession.pos - shiftChars));
            this._lineInputSession.endPos = Math.max(this._lineInputSession.pos,
              Math.min(this.screenBuffer.length - 1, this._lineInputSession.endPos - shiftChars));
          }
        }
      } else {
        this.curX = 0;
        this.curY = 0;
      }

      if (this.oled) {
        if (!clearOnSwitch && newRowMax > oldRowMax) {
          // 128x32 -> 128x64 拡張時は上4ページ分の IMG 描画ピクセルも保持し、追加された下4行のみ描画更新する
          this.oled.vram.fill(0, oldRowMax * 132);
          this.oled.setResolution(height);
          this.dirtyMask = 0xF0;
          if (this.inputMode) this.dirtyMask |= (1 << this.curY);
          this.showBuffer();
          return;
        }
        this.oled.setResolution(height);
        this.oled.clear();
      }
      this.dirtyMask = 0xFF;
      this.showBuffer();
    }

    // ---- 画面出力 (host.cpp 79-243行目) ----
    cls() {
      this.screenBuffer.fill(0x20);
      this.dirtyMask = 0xFF;
      this.curX = 0;
      this.curY = 0;
      if (this.oled) this.oled.clear();
      this._notifyScreen();
    }

    moveCursor(x, y) {
      this.curX = (x >= this.colMax) ? (this.colMax - 1) : Math.max(0, x);
      this.curY = (y >= this.rowMax) ? (this.rowMax - 1) : Math.max(0, y);
    }

    showBuffer() {
      if (!this.oled) return;
      const cursorCol = (this.inputMode && this.cursorBlinkOn) ? this.curX : 0xFF;
      for (let y = 0; y < this.rowMax; y++) {
        if (this.dirtyMask & (1 << y)) {
          const rowSlice = this.screenBuffer.subarray(y * this.colMax, (y + 1) * this.colMax);
          this.oled.drawLine(y, rowSlice, (y === this.curY) ? cursorCol : 0xFF);
        }
      }
      this.oled.render();
      this.dirtyMask = 0;
      this.lastRefreshTime = performance.now();
      this._notifyScreen();
    }

    refresh() {
      if (performance.now() - this.lastRefreshTime >= 35) {
        this.showBuffer();
      }
    }

    scrollBuffer() {
      this.screenBuffer.copyWithin(0, this.colMax, this.colMax * this.rowMax);
      this.screenBuffer.fill(0x20, this.colMax * (this.rowMax - 1), this.colMax * this.rowMax);
      this.dirtyMask = 0xFF;
    }

    _lineFeedSync() {
      if (this.curY + 1 >= this.rowMax) {
        this.showBuffer();
        this.scrollBuffer();
      } else {
        this.curY++;
      }
    }

    async _lineFeedAsync(pause) {
      if (this.curY + 1 >= this.rowMax) {
        this.showBuffer();
        if (pause) {
          const brk = await this.waitKeyAsync();
          if (brk) return true;
        }
        this.scrollBuffer();
      } else {
        this.curY++;
      }
      return false;
    }

    outputChar(c) {
      const code = (typeof c === 'string') ? c.charCodeAt(0) : c;
      if (this.curX >= this.colMax) {
        this.curX = 0;
        this._lineFeedSync();
      }
      this.screenBuffer[this.curY * this.colMax + this.curX++] = code & 0xFF;
      this.dirtyMask |= (1 << this.curY);
    }

    async outputCharAsync(c, pause = false) {
      const code = (typeof c === 'string') ? c.charCodeAt(0) : c;
      if (this.curX >= this.colMax) {
        this.curX = 0;
        const brk = await this._lineFeedAsync(pause);
        if (brk) return true;
      }
      this.screenBuffer[this.curY * this.colMax + this.curX++] = code & 0xFF;
      this.dirtyMask |= (1 << this.curY);
      return false;
    }

    outputString(str) {
      for (let i = 0; i < str.length; i++) {
        this.outputChar(str.charCodeAt(i));
      }
    }

    outputInt(val) {
      this.outputString(String(val >>> 0));
    }

    newLine(pause = false) {
      this.curX = 0;
      this._lineFeedSync();
      this.screenBuffer.fill(0x20, this.colMax * this.curY, this.colMax * (this.curY + 1));
      this.dirtyMask |= (1 << this.curY);
    }

    async newLineAsync(pause = false) {
      this.curX = 0;
      const brk = await this._lineFeedAsync(pause);
      if (brk) return true;
      this.screenBuffer.fill(0x20, this.colMax * this.curY, this.colMax * (this.curY + 1));
      this.dirtyMask |= (1 << this.curY);
      return false;
    }

    outputFreeMem(val) {
      this.newLine(false);
      this.outputInt(val);
      this.outputChar(' ');
      this.outputString('bytes free');
    }

    // host_Img (host.cpp 222-243行目): 12桁16進数 -> 上下ビット反転して OLED へ直接描画
    drawImgHex(hex) {
      const img = new Uint8Array(6);
      let pos = 0;
      for (let i = 0; i < 6; i++) {
        let b = 0;
        for (let n = 0; n < 2; n++) {
          const ch = (pos < hex.length) ? hex.charCodeAt(pos++) : 0;
          let v = 0;
          if (ch >= 0x30 && ch <= 0x39) v = ch - 0x30;
          else if (ch >= 0x41 && ch <= 0x46) v = ch - 0x41 + 10;
          else if (ch >= 0x61 && ch <= 0x66) v = ch - 0x61 + 10;
          b = ((b << 4) | v) & 0xFF;
        }
        b = (((b >> 4) & 0x0F) | ((b & 0x0F) << 4)) & 0xFF;
        b = (((b & 0xCC) >> 2) | ((b & 0x33) << 2)) & 0xFF;
        b = (((b & 0xAA) >> 1) | ((b & 0x55) << 1)) & 0xFF;
        img[i] = b;
      }
      this.showBuffer();
      if (this.oled) {
        const targetCol = (this.curX < this.colMax) ? this.curX : (this.colMax - 1);
        this.oled.drawImg(targetCol, this.curY, img);
      }
      this._notifyScreen();
    }

    getScreenTextLines() {
      const lines = [];
      for (let y = 0; y < this.rowMax; y++) {
        let line = '';
        for (let x = 0; x < this.colMax; x++) {
          const c = this.screenBuffer[y * this.colMax + x];
          line += (c >= 0x20 && c < 0x7F) ? String.fromCharCode(c) : ' ';
        }
        lines.push(line);
      }
      return lines;
    }

    _notifyScreen() {
      if (typeof this.onScreenChange === 'function') {
        this.onScreenChange();
      }
    }

    // ---- CardKB 修飾キー & LED 制御 ----
    pressModifier(modName, lock = false) {
      // modName: 'shift' (0), 'sym' (1), 'fn' (2)
      const k = (modName === 'shift') ? 0 : (modName === 'sym' ? 1 : 2);
      const singleVal = k * 2 + 1;
      const lockVal = k * 2 + 2;

      if (this.modMode === singleVal) {
        // 同じ修飾キーをもう一度クリックしたらロックに昇格、ロック中なら解除
        this.modMode = lock ? lockVal : lockVal;
      } else if (this.modMode === lockVal || this.modMode > 0) {
        this.modMode = 0;
      } else {
        this.modMode = lock ? lockVal : singleVal;
      }
      this._updateModifierLed();
      if (typeof this.onModModeChange === 'function') {
        this.onModModeChange(this.modMode);
      }
    }

    pressCardKbIndex(idx) {
      const entry = CARDKB_LAYOUT.find((k) => k.idx === idx);
      if (!entry) return;
      let code = 0;
      if (this.modMode >= 5) {
        code = 128 + idx;
      } else {
        const plane = (this.modMode === 0) ? 0 : ((this.modMode <= 2) ? 1 : 2);
        code = entry.codes[plane];
      }
      if (this.modMode & 1) {
        this.modMode = 0;
        if (typeof this.onModModeChange === 'function') {
          this.onModModeChange(this.modMode);
        }
      }
      this._flashKeyLed();
      if (code) {
        this.injectCharCode(code);
      }
    }

    _flashKeyLed() {
      this._setLed(220, 220, 220, 'KEY');
      setTimeout(() => this._updateModifierLed(), 65);
    }

    _updateModifierLed() {
      if (this.modMode === 0) {
        this._setLed(0, 0, 0, 'OFF');
        return;
      }
      const isLocked = (this.modMode % 2 === 0);
      const visible = isLocked || this.cursorBlinkOn;
      const ch = (this.modMode - 1) >> 1; // 0:shift(赤), 1:sym(緑), 2:fn(青)
      if (!visible) {
        this._setLed(0, 0, 0, isLocked ? 'LOCK' : 'BLINK');
        return;
      }
      if (ch === 0) this._setLed(255, 65, 65, isLocked ? 'SHIFT (LOCK)' : 'SHIFT');
      else if (ch === 1) this._setLed(50, 235, 100, isLocked ? 'SYM (LOCK)' : 'SYM');
      else this._setLed(65, 145, 255, isLocked ? 'FN (LOCK)' : 'FN');
    }

    _setLed(r, g, b, label) {
      this.ledColor = { r, g, b, label };
      if (typeof this.onLedChange === 'function') {
        this.onLedChange(this.ledColor);
      }
    }

    // ---- キー入力配送 (行入力 / waitKey / INKEY$ / ESC) ----
    injectCharCode(code) {
      if (!code) return;
      this.buzzer.click();

      // DIR メニュー等でのキーコード待ち・キー待ち解除が最優先
      if (this._waitKeyCodeResolver) {
        const res = this._waitKeyCodeResolver;
        this._waitKeyCodeResolver = null;
        res(code);
        return;
      }
      if (this._waitKeyResolver) {
        const res = this._waitKeyResolver;
        this._waitKeyResolver = null;
        res(code === 0x1B);
        return;
      }

      // 行入力中 (ダイレクトモード入力 または INPUT 文)
      if (this._lineInputSession) {
        this._handleLineInputChar(code);
        return;
      }

      // プログラム実行中のキー入力（ASCII・ENTER・矢印 180..183 を INKEY$ へ通す）
      if (code === 0x1B) {
        this.escPending = true;
      } else if ((code >= 0x20 && code < 0x7F) || code === 0x0D || (code >= 180 && code <= 183)) {
        this.inkeyChar = code;
      }
    }

    triggerEscBreak() {
      this.escPending = true;
      if (this._waitKeyCodeResolver) {
        const r = this._waitKeyCodeResolver;
        this._waitKeyCodeResolver = null;
        r(0x1B);
      }
      if (this._waitKeyResolver) {
        const r = this._waitKeyResolver;
        this._waitKeyResolver = null;
        r(true);
      }
      if (this._lineInputSession && this._lineInputSession.allowBreak) {
        const sess = this._lineInputSession;
        this._lineInputSession = null;
        this.inputMode = false;
        this.dirtyMask |= (1 << this.curY);
        this.showBuffer();
        sess.resolve(null);
      }
    }

    checkEscBreak() {
      if (this.escPending) {
        this.escPending = false;
        return true;
      }
      return false;
    }

    breakCheck() {
      this.refresh();
      return this.checkEscBreak();
    }

    getKey() {
      const c = this.inkeyChar;
      this.inkeyChar = 0;
      if ((c >= 0x20 && c < 0x7F) || c === 0x0D || (c >= 180 && c <= 183)) return c;
      return 0;
    }

    clearKeys() {
      this.inkeyChar = 0;
      this.escPending = false;
    }

    waitKeyAsync() {
      return new Promise((resolve) => {
        this._waitKeyResolver = resolve;
      });
    }

    waitKeyCodeAsync() {
      return new Promise((resolve) => {
        this._waitKeyCodeResolver = resolve;
      });
    }

    releaseWaitKey() {
      if (this._waitKeyCodeResolver) {
        const r = this._waitKeyCodeResolver;
        this._waitKeyCodeResolver = null;
        r(0x1B);
      }
      if (this._waitKeyResolver) {
        const r = this._waitKeyResolver;
        this._waitKeyResolver = null;
        r(false);
      }
    }

    cancelPendingWaits() {
      if (this._waitKeyCodeResolver) {
        const r = this._waitKeyCodeResolver;
        this._waitKeyCodeResolver = null;
        r(0x1B);
      }
      if (this._waitKeyResolver) {
        const r = this._waitKeyResolver;
        this._waitKeyResolver = null;
        r(true);
      }
      if (this._lineInputSession && this._lineInputSession.allowBreak) {
        const sess = this._lineInputSession;
        this._lineInputSession = null;
        this.inputMode = false;
        sess.resolve(null);
      }
    }

    // host_readLine (host.cpp 287-386行目) の非同期版（スクリーンエディタ風ラインエディタ）
    readLineAsync(allowBreak = true) {
      return new Promise((resolve) => {
        this.inputMode = true;
        this.cursorBlinkOn = true;
        if (this.curX === 0) {
          this.screenBuffer.fill(0x20, this.colMax * this.curY, this.colMax * (this.curY + 1));
          this.dirtyMask |= (1 << this.curY);
        } else {
          this.newLine(false);
        }
        const startPos = this.curY * this.colMax + this.curX;
        this._lineInputSession = {
          startPos,
          pos: startPos,
          endPos: startPos,
          tabStart: 0,
          tabPrefixLen: 0,
          tabInsertedLen: 0,
          tabIdx: 0,
          allowBreak,
          resolve
        };
        this.showBuffer();
      });
    }

    _markRows(fromPos, toPos) {
      const startRow = Math.floor(fromPos / this.colMax);
      const endRow = Math.min(this.rowMax - 1, Math.floor(toPos / this.colMax));
      for (let y = startRow; y <= endRow; y++) {
        this.dirtyMask |= (1 << y);
      }
    }

    /**
     * プログラム的にプロンプトへ1行流し込んで確定する（クイックコマンド送信等）
     */
    submitTextToActiveLineInput(str) {
      if (!this._lineInputSession) return false;
      for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        if (code >= 0x20 && code < 0x7F) {
          this._handleLineInputChar(code);
        }
      }
      this._handleLineInputChar(0x0D);
      return true;
    }

    _handleLineInputChar(c) {
      const sess = this._lineInputSession;
      if (!sess) return;
      const screenSize = this.colMax * this.rowMax;

      const KEY_BS      = 0x08;
      const KEY_TAB     = 0x09;
      const KEY_DEL     = 0x7F;
      const KEY_ESC     = 0x1B;
      const KEY_ENTER   = 0x0D;
      const KEY_LEFT    = 180;
      const KEY_UP      = 181;
      const KEY_DOWN    = 182;
      const KEY_RIGHT   = 183;
      const KEY_FN_DEL  = 128 + 11;
      const KEY_FN_R    = 128 + 16;
      const KEY_HOME    = 128 + 24;
      const KEY_FN_UP   = 128 + 25;
      const KEY_FN_D    = 128 + 28;
      const KEY_FN_L    = 128 + 34;
      const KEY_FN_DOWN = 128 + 36;
      const KEY_END     = 128 + 37;
      const KEY_FN_C    = 128 + 40;

      if (c !== KEY_TAB) sess.tabPrefixLen = 0;

      const replaceText = (repStart, oldLen, text) => {
        const newLen = text.length;
        const delta = newLen - oldLen;
        while (delta > 0 && sess.endPos + delta > screenSize - 1 && sess.startPos >= this.colMax) {
          this.scrollBuffer();
          sess.startPos -= this.colMax;
          sess.pos -= this.colMax;
          sess.endPos -= this.colMax;
          repStart -= this.colMax;
        }
        if (sess.endPos + delta > screenSize - 1) return -1;
        this.screenBuffer.copyWithin(repStart + newLen, repStart + oldLen, sess.endPos);
        if (delta < 0) {
          this.screenBuffer.fill(0x20, sess.endPos + delta, sess.endPos);
          this._markRows(repStart, sess.endPos);
        }
        for (let k = 0; k < newLen; k++) this.screenBuffer[repStart + k] = text.charCodeAt(k) & 0x7F;
        sess.endPos += delta;
        sess.pos = repStart + newLen;
        return repStart;
      };

      const fnWords = { [KEY_FN_R]: 'RUN', [KEY_FN_L]: 'LIST', [KEY_FN_D]: 'DIR', [KEY_FN_C]: 'CLS' };
      let from = sess.pos;

      if (fnWords[c]) {
        const rs = replaceText(sess.pos, 0, fnWords[c]);
        if (rs >= 0) from = rs;
      } else if (c === KEY_TAB && this.lineEditProvider && this.lineEditProvider.findKeywordMatch) {
        if (sess.tabPrefixLen === 0) {
          let ws = sess.pos;
          while (ws > sess.startPos) {
            const ch = this.screenBuffer[ws - 1];
            if ((ch >= 0x41 && ch <= 0x5A) || (ch >= 0x61 && ch <= 0x7A) || ch === 0x24) ws--;
            else break;
          }
          const plen = sess.pos - ws;
          if (plen > 0 && plen <= 8) {
            sess.tabStart = ws;
            sess.tabPrefixLen = sess.tabInsertedLen = plen;
            sess.tabIdx = 0;
          }
        } else {
          sess.tabIdx++;
        }
        if (sess.tabPrefixLen > 0) {
          let prefix = '';
          for (let k = 0; k < sess.tabPrefixLen; k++) prefix += String.fromCharCode(this.screenBuffer[sess.tabStart + k]);
          const hit = this.lineEditProvider.findKeywordMatch(prefix, sess.tabIdx);
          if (hit) {
            sess.tabIdx = hit.idx;
            const rs = replaceText(sess.tabStart, sess.tabInsertedLen, hit.text);
            if (rs >= 0) {
              sess.tabStart = rs;
              sess.tabInsertedLen = hit.text.length;
              from = rs;
            }
          } else {
            sess.tabPrefixLen = 0;
          }
        }
      } else if (c >= 0x20 && c < 0x7F) {
        if (sess.endPos >= screenSize - 1 && sess.startPos >= this.colMax) {
          this.scrollBuffer();
          sess.startPos -= this.colMax;
          sess.pos -= this.colMax;
          sess.endPos -= this.colMax;
          from = sess.pos;
        }
        if (sess.endPos < screenSize - 1) {
          this.screenBuffer.copyWithin(sess.pos + 1, sess.pos, sess.endPos);
          this.screenBuffer[sess.pos++] = c;
          sess.endPos++;
        }
      } else if ((c === KEY_BS && sess.pos > sess.startPos) || (c === KEY_DEL && sess.pos < sess.endPos)) {
        if (c === KEY_BS) from = --sess.pos;
        this.screenBuffer.copyWithin(sess.pos, sess.pos + 1, sess.endPos);
        this.screenBuffer[--sess.endPos] = 0x20;
      } else if (c === KEY_FN_DEL) {
        this.screenBuffer.fill(0x20, sess.pos, sess.endPos);
        this._markRows(sess.pos, sess.endPos);
        sess.endPos = sess.pos;
      } else if (c === KEY_LEFT) {
        if (sess.pos > sess.startPos) sess.pos--;
      } else if (c === KEY_RIGHT) {
        if (sess.pos < sess.endPos) sess.pos++;
      } else if (c === KEY_HOME) {
        sess.pos = sess.startPos;
      } else if (c === KEY_END) {
        sess.pos = sess.endPos;
      } else if (c === KEY_ESC) {
        if (sess.allowBreak && sess.endPos === sess.startPos) {
          this._lineInputSession = null;
          this.inputMode = false;
          this._markRows(sess.startPos, sess.endPos);
          this.showBuffer();
          sess.resolve(null);
          return;
        }
        this.screenBuffer.fill(0x20, sess.startPos, sess.endPos);
        from = sess.startPos;
        sess.pos = sess.startPos;
        this._markRows(sess.startPos, sess.endPos);
        sess.endPos = sess.startPos;
      } else if ((c === KEY_UP || c === KEY_DOWN || c === KEY_FN_UP || c === KEY_FN_DOWN) && this.lineEditProvider) {
        let target;
        if (c === KEY_FN_UP || c === KEY_FN_DOWN) {
          target = this.lineEditProvider.findEditLine(0, (c === KEY_FN_UP) ? 1 : -1, false);
        } else {
          let i = sess.startPos;
          let n = 0;
          while (i < sess.endPos && this.screenBuffer[i] === 0x20) i++;
          while (i < sess.endPos && this.screenBuffer[i] >= 0x30 && this.screenBuffer[i] <= 0x39) {
            const d = this.screenBuffer[i++] - 0x30;
            n = (n > 6553 || (n === 6553 && d > 5)) ? 65535 : (n * 10 + d);
          }
          while (i < sess.endPos && this.screenBuffer[i] === 0x20) i++;
          target = this.lineEditProvider.findEditLine(n, (c === KEY_DOWN) ? 1 : -1, i === sess.endPos);
        }
        if (target) {
          const lineStr = this.lineEditProvider.formatProgLine(target);
          const len = lineStr.length;
          if (len > 0 && len < screenSize) {
            this.screenBuffer.fill(0x20, sess.startPos, sess.endPos);
            while (sess.startPos + len > screenSize - 1 && sess.startPos >= this.colMax) {
              this.scrollBuffer();
              sess.startPos -= this.colMax;
            }
            const writeLen = Math.min(len, screenSize - 1 - sess.startPos);
            for (let k = 0; k < writeLen; k++) {
              this.screenBuffer[sess.startPos + k] = lineStr.charCodeAt(k) & 0x7F;
            }
            sess.pos = sess.endPos = sess.startPos + writeLen;
            this.dirtyMask = 0xFF;
          }
        }
      } else if (c === KEY_ENTER) {
        let result = '';
        for (let i = sess.startPos; i < sess.endPos; i++) {
          result += String.fromCharCode(this.screenBuffer[i]);
        }
        this._lineInputSession = null;
        this.inputMode = false;
        this._markRows(sess.startPos, sess.endPos);
        this.curX = sess.endPos % this.colMax;
        this.curY = Math.floor(sess.endPos / this.colMax);
        this.showBuffer();
        sess.resolve(result);
        return;
      }

      if (from > sess.pos) from = sess.pos;
      this._markRows(from, sess.endPos);
      this.curX = sess.pos % this.colMax;
      this.curY = Math.floor(sess.pos / this.colMax);
      this.cursorBlinkOn = true;
      this.showBuffer();
    }

    // ---- 仮想 GPIO ----
    pinMode(pin, mode) {
      if (pin >= 0 && pin < this.pins.length) {
        this.pins[pin].mode = mode;
        if (typeof this.onGpioChange === 'function') this.onGpioChange(pin, this.pins[pin]);
      }
    }

    digitalWrite(pin, state) {
      if (pin >= 0 && pin < this.pins.length) {
        this.pins[pin].digital = state ? 1 : 0;
        if (typeof this.onGpioChange === 'function') this.onGpioChange(pin, this.pins[pin]);
      }
    }

    digitalRead(pin) {
      if (pin >= 0 && pin < this.pins.length) {
        return this.pins[pin].digital ? 1 : 0;
      }
      return 0;
    }

    analogRead(pin) {
      // Arduino の ANALOGRD(0) は A0(14) を指すことも多いため両方対応
      const idx = (pin >= 0 && pin <= 5) ? (14 + pin) : pin;
      if (idx >= 0 && idx < this.pins.length) {
        return this.pins[idx].analog;
      }
      return 0;
    }
  }

  global.ArduinoBasicSim = global.ArduinoBasicSim || {};
  global.ArduinoBasicSim.OledDisplay = OledDisplay;
  global.ArduinoBasicSim.HostHardware = HostHardware;
  global.ArduinoBasicSim.CARDKB_LAYOUT = CARDKB_LAYOUT;
  global.ArduinoBasicSim.FONT_5X7 = FONT_5X7;
  global.ArduinoBasicSim.OLED_THEMES = OLED_THEMES;
})(typeof window !== 'undefined' ? window : globalThis);

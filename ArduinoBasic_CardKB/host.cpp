/*
    @file host.cpp
    @brief ハードウェア依存部（画面バッファ・キー入力・EEPROM 保存）
           CardKB + I2C OLED(128x32 / 128x64) 向けに改造した Arduino BASIC
    参考元: https://github.com/robinhedwards/ArduinoBASIC

    主な高速化・省メモリ化
      - 画面は RAM 上のバッファに描き、変更のあった行だけを 1 行 1 回の I2C 転送で
        OLED へ送る。プログラム実行中の転送は REFRESH_MS 間隔に間引く。
      - 実行中のキー走査（ESC 判定・INKEY$）は KEY_SCAN_MS 間隔に間引く。
        以前は 1 行実行するごとにキーマトリクス走査と LED 送信を行っていた。
      - カーソル点滅を Timer1 割り込みから millis() による判定へ変更。
      - 外付け EEPROM はページ書き込み + ACK ポーリングで 1 バイト 5ms 待ちを解消。

    @author Kei Takagi
    @date 2020.05.02

    Copyright (c) 2019 -2020 Kei Takagi
*/

#include <Arduino.h>
#include <avr/eeprom.h>
#include <avr/sleep.h>
#include "host.h"
#include "basic.h"
#include "cardkb.h"
#include "oled.h"
#include "i2c.h"

#define SCREEN_SIZE          (OLED_COLMAX * OLED_ROWMAX)
#define IMG_MARKER           0x01           // screenBuffer 上で IMG 描画済みセルを示すマーカー
#define FLAG_INPUT_MODE      0x01           // hostFlags bit0: 行入力中（カーソルを表示する）
#define FLAG_ESC_PENDING     0x02           // hostFlags bit1: ESC が押された
#define OLED_CONTRAST_NORMAL 0x60           // 通常輝度
#define OLED_CONTRAST_DIM    0x01           // 無操作ディミング時の省電力輝度
#define DIM_IDLE_TICKS       3000           // 60 秒（3000 × KEY_SCAN_MS=20ms）無操作でディミング

static char    screenBuffer[SCREEN_SIZE];   // 画面の文字バッファ
static uint8_t dirtyMask = 0;               // 行ごとの「要再描画」ビットマスク（最大 8 行）
static uint8_t dirtyMin[OLED_ROWMAX];       // 各行で変更された最小桁（1 桁単位）
static uint8_t dirtyMax[OLED_ROWMAX];       // 各行で変更された最大桁（1 桁単位）
static uint8_t curX = 0, curY = 0;          // カーソル位置（curX == OLED_COLMAX は「行末で折り返し待ち」）
static uint8_t hostFlags = 0;               // bit0: inputMode, bit1: escPending
static uint8_t lastBlink, lastCurX, lastCurY = 0xFF;
static uint16_t lastRefresh;                // 最後に OLED へ転送した時刻（ms）
static uint16_t lastScan;                   // 最後にキー走査した時刻（ms）
static uint8_t inkeyChar = 0;               // INKEY$ 用に保持しているキー（矢印 180..183 対応で符号なし）
static uint8_t pageFeedCount = 0;           // LIST ページ送り用の改行・折り返しカウンタ

// 出力のリダイレクト（行入力中に ↑↓ でプログラム行を入力欄へ呼び出すときに使用）
//   redirCount == 0 は無効、1..255 は有効（記録済み文字数 = redirCount - 1）。
//   redirBuf が NULL のときは文字数を数えるだけ。
static char   *redirBuf;
static uint8_t redirCount = 0;

static const char bytesFreeStr[] PROGMEM = "bytes free";

void host_init() {
#if BUZZER
  pinMode(BUZZER, OUTPUT);
#endif
}

static void scanKeys(uint16_t now);

bool host_sleep(long ms) {
  while (ms > 0) {
    scanKeys((uint16_t)millis());
    if (hostFlags & FLAG_ESC_PENDING) {
      hostFlags &= ~FLAG_ESC_PENDING;
      return true;
    }
    uint8_t step = (ms > KEY_SCAN_MS) ? KEY_SCAN_MS : (uint8_t)ms;
    delay(step);
    ms -= step;
  }
  return false;
}

// KEY_SCAN_MS 周期まで CPU を SLEEP_MODE_IDLE で省電力待機する（Timer0 で自動起床）
static void idleWaitScan(uint16_t t0) {
  set_sleep_mode(SLEEP_MODE_IDLE);
  while ((uint16_t)((uint16_t)millis() - t0) < KEY_SCAN_MS)
    sleep_mode();
}

void host_click() {
#if BUZZER
  digitalWrite(BUZZER, HIGH);
  delay(1);
  digitalWrite(BUZZER, LOW);
#endif
}

void host_startupTone() {
#if BUZZER
  for (uint8_t i = 1; i <= 2; i++) {
    for (uint8_t j = 0; j < 50 * i; j++) {
      digitalWrite(BUZZER, HIGH);
      delay(3 - i);
      digitalWrite(BUZZER, LOW);
      delay(3 - i);
    }
    delay(100);
  }
#endif
}

/* **************************************************************************
   画面
 * **************************************************************************/

// 行 y の桁範囲 [dmin, dmax] を再描画対象範囲へ追加する（1 桁単位で精密管理）
static __attribute__((noinline)) void markDirtySpan(uint8_t y, uint8_t dmin, uint8_t dmax) {
  if (y >= OLED_ROWMAX || dmin >= OLED_COLMAX) return;
  uint8_t bit = (uint8_t)(1U << y);
  if (!(dirtyMask & bit)) {
    dirtyMask |= bit;
    dirtyMin[y] = dmin;
    dirtyMax[y] = dmax;
  } else {
    if (dmin < dirtyMin[y]) dirtyMin[y] = dmin;
    if (dmax > dirtyMax[y]) dirtyMax[y] = dmax;
  }
}

// セル (x, y) を再描画対象範囲へ追加する
static inline void markDirty(uint8_t x, uint8_t y) {
  markDirtySpan(y, x, x);
}

static __attribute__((noinline)) void markRowFull(uint8_t y) {
  dirtyMask |= (uint8_t)(1U << y);
  dirtyMin[y] = 0;
  dirtyMax[y] = OLED_COLMAX - 1;
}

static __attribute__((noinline)) void markAllFull(void) {
  dirtyMask = (uint8_t)((1U << OLED_ROWMAX) - 1);
  memset(dirtyMin, 0, OLED_ROWMAX);
  memset(dirtyMax, OLED_COLMAX - 1, OLED_ROWMAX);
}

// 1 行の差分区間を OLED へ転送する。IMG 描画済みセル（IMG_MARKER）は上書きせずに保護する。
static void flushRowSpan(uint8_t y, uint8_t cursorCol) {
  uint8_t to = dirtyMax[y];
  const char *rowBuf = &screenBuffer[y * OLED_COLMAX];
  for (uint8_t x = dirtyMin[y]; x <= to; ) {
    if (rowBuf[x] == IMG_MARKER && x != cursorCol) { x++; continue; }
    uint8_t segStart = x;
    while (x <= to && (rowBuf[x] != IMG_MARKER || x == cursorCol)) x++;
    oled_drawSpan(y, rowBuf, segStart, x - 1, cursorCol);
  }
}

void host_cls() {
  memset(screenBuffer, ' ', SCREEN_SIZE);
  markAllFull();
  curX = 0;
  curY = 0;
}

void host_moveCursor(uint8_t x, uint8_t y) {
  curX = (x >= OLED_COLMAX) ? OLED_COLMAX - 1 : x;
  curY = (y >= OLED_ROWMAX) ? OLED_ROWMAX - 1 : y;
}

// 変更のある行（および変更された桁範囲のみ）を OLED へ転送する。
// 行入力中はカーソルの点滅・移動も反映する。
void host_showBuffer() {
  uint8_t cursorCol = 0xFF;
  if (hostFlags & FLAG_INPUT_MODE) {
    uint8_t blink = (millis() >> 9) & 1;        // 約 0.5 秒周期で点滅
    if (blink) cursorCol = curX;
    // テキスト変更がなくカーソル点滅・移動だけなら 1〜2 文字の部分書き換えで済ませる（126B → 6〜12B）
    if (!dirtyMask) {
      if (blink == lastBlink && curX == lastCurX && curY == lastCurY) return;
      if (lastBlink && lastCurY < OLED_ROWMAX && lastCurX < OLED_COLMAX &&
          (lastCurX != curX || lastCurY != curY)) {
        oled_drawChar(lastCurX, lastCurY, screenBuffer[lastCurY * OLED_COLMAX + lastCurX], false);
      }
      if (curY < OLED_ROWMAX && curX < OLED_COLMAX) {
        oled_drawChar(curX, curY, screenBuffer[curY * OLED_COLMAX + curX], blink != 0);
      }
      lastBlink = blink;
      lastCurX = curX;
      lastCurY = curY;
      lastRefresh = millis();
      return;
    }
    if (lastCurY < OLED_ROWMAX && lastCurX < OLED_COLMAX && (curX != lastCurX || curY != lastCurY))
      markDirty(lastCurX, lastCurY);
    if (curY < OLED_ROWMAX && curX < OLED_COLMAX)
      markDirty(curX, curY);
    lastBlink = blink;
    lastCurX = curX;
    lastCurY = curY;
  } else if (!dirtyMask) {
    return;
  }
  for (uint8_t y = 0; y < OLED_ROWMAX; y++) {
    if (dirtyMask & (1U << y)) {
      flushRowSpan(y, (y == curY) ? cursorCol : 0xFF);
    }
  }
  dirtyMask = 0;
  lastRefresh = millis();
}

// 前回の転送から REFRESH_MS 以上経っていれば転送する（PRINT 連続時の間引き）
void host_refresh() {
  if (dirtyMask && (uint16_t)((uint16_t)millis() - lastRefresh) >= REFRESH_MS)
    host_showBuffer();
}

// 1 行上へスクロールする（カーソル位置は呼び出し側で管理）
static void scrollBuffer() {
  memmove(screenBuffer, screenBuffer + OLED_COLMAX, OLED_COLMAX * (OLED_ROWMAX - 1));
  memset(screenBuffer + OLED_COLMAX * (OLED_ROWMAX - 1), ' ', OLED_COLMAX);
  markAllFull();
}

// 指定行を空白でクリアし再描画対象にする
static __attribute__((noinline)) void clearRow(uint8_t y) {
  memset(&screenBuffer[y * OLED_COLMAX], ' ', OLED_COLMAX);
  markRowFull(y);
}

// カーソルを次の行へ進める。最下行ならスクロールする。
static void lineFeed() {
  if (pageFeedCount < 255) pageFeedCount++;
  if (curY + 1 >= OLED_ROWMAX) {
    host_showBuffer();
    scrollBuffer();
  } else {
    curY++;
  }
}

// 1 文字出力。行末に達しても次の文字が来るまで折り返さない（右下に書いても
// スクロールしない）。既に同じ文字がある場合は再描画をスキップする。
void host_outputChar(char c) {
  if (redirCount) {
    uint8_t idx = redirCount - 1;
    if (redirBuf) redirBuf[idx] = c;
    if (redirCount < 255) redirCount++;
    return;
  }
  if (curX >= OLED_COLMAX) {
    curX = 0;
    lineFeed();
  }
  uint8_t idx = curY * OLED_COLMAX + curX;
  if (screenBuffer[idx] != c) {
    screenBuffer[idx] = c;
    markDirty(curX, curY);
  }
  curX++;
}

// 文字列出力（通常表示時は行内をポインタ連続書き込みし、乗算・dirty更新を行単位に集約）
void host_outputString(const char *str) {
  if (redirCount) {
    while (*str) host_outputChar(*str++);
    return;
  }
  while (*str) {
    if (curX >= OLED_COLMAX) {
      curX = 0;
      lineFeed();
    }
    uint8_t x = curX;
    uint8_t y = curY;
    char *dst = &screenBuffer[y * OLED_COLMAX + x];
    uint8_t dmin = OLED_COLMAX, dmax = 0;
    while (*str && x < OLED_COLMAX) {
      char c = *str++;
      if (*dst != c) {
        *dst = c;
        if (x < dmin) dmin = x;
        dmax = x;
      }
      dst++;
      x++;
    }
    curX = x;
    if (dmin < OLED_COLMAX) markDirtySpan(y, dmin, dmax);
  }
}

void host_outputProgMemString(const char *p) {
  char c;
  while ((c = pgm_read_byte(p++)) != 0) host_outputChar(c);
}

void host_outputInt(uint16_t num) {
  char buf[7];
  host_outputString(ltoa((long)num, buf, 10));
}

// 浮動小数点数を文字列化する（有効桁数 7 桁、標準ライブラリの dtostre/dtostrf 不使用で省フラッシュ化）
// ループ変数などの整数値（-1000000〜1000000）は ltoa で高速変換する
char *host_floatToStr(float f, char *buf) {
  if (f >= -1000000.0f && f <= 1000000.0f) {
    int32_t iv = (int32_t)f;
    if ((float)iv == f)
      return ltoa(iv, buf, 10);
  }
  char *p = buf;
  if (!(f == f)) { *p++ = 'N'; *p++ = 'a'; *p++ = 'N'; *p = 0; return buf; }
  if (f < 0.0f) { *p++ = '-'; f = -f; }
  if (f > __FLT_MAX__) { *p++ = 'I'; *p++ = 'n'; *p++ = 'f'; *p = 0; return buf; }

  // 2 段階スケーリング（1e8 / 10）で [1.0, 10.0) へ最大 11 回で高速・高精度に正規化
  int8_t exp10 = 0;
  while (f >= 1e8f) { f *= 1e-8f; exp10 += 8; }
  while (f >= 10.0f) { f *= 0.1f; exp10++; }
  while (f < 1e-7f && f > 0.0f) { f *= 1e8f; exp10 -= 8; }
  while (f < 1.0f && f > 0.0f) { f *= 10.0f; exp10--; }

  uint32_t mant = (uint32_t)(f * 1000000.0f + 0.5f);
  if (mant >= 10000000UL) { mant = 1000000UL; exp10++; }
  else if (mant < 1000000UL) mant = 1000000UL;

  // 既存リンク済みの ltoa() を流用し、32bit 除算・剰余ループを完全排除
  char d[8];
  ltoa((long)mant, d, 10);
  // 小数部末尾の余分な '0' の位置を数える
  int8_t lastNZ = 6;
  while (lastNZ > 0 && d[lastNZ] == '0') lastNZ--;

  if (exp10 < -4 || exp10 >= 6) {
    // 指数表記: d[0].d[1..]e+XX
    *p++ = d[0];
    if (lastNZ > 0) {
      *p++ = '.';
      memcpy(p, d + 1, (uint8_t)lastNZ);
      p += lastNZ;
    }
    *p++ = 'e';
    *p++ = (exp10 < 0) ? '-' : '+';
    uint8_t ae = (uint8_t)(exp10 < 0 ? -exp10 : exp10);
    *p++ = (char)('0' + ae / 10);
    *p++ = (char)('0' + ae % 10);
  } else if (exp10 < 0) {
    // 0.00...dddd
    *p++ = '0';
    *p++ = '.';
    while (++exp10 < 0) *p++ = '0';
    memcpy(p, d, (uint8_t)(lastNZ + 1));
    p += lastNZ + 1;
  } else {
    // ddd.dddd
    memcpy(p, d, (uint8_t)(exp10 + 1));
    p += exp10 + 1;
    if (lastNZ > exp10) {
      *p++ = '.';
      uint8_t n = (uint8_t)(lastNZ - exp10);
      memcpy(p, d + exp10 + 1, n);
      p += n;
    }
  }
  *p = 0;
  return buf;
}

// 文字列を float に変換する（標準ライブラリの strtod を置き換えて省フラッシュ化・2 段階スケーリング採用）
float host_strToFloat(const char *s) {
  while (*s == ' ') s++;
  bool neg = false;
  if (*s == '-') { neg = true; s++; }
  else if (*s == '+') { s++; }

  float val = 0.0f;
  int8_t exp10 = 0;
  uint8_t sigDigits = 0;
  bool seenDot = false;
  while ((*s >= '0' && *s <= '9') || (*s == '.' && !seenDot)) {
    if (*s == '.') {
      seenDot = true;
    } else {
      uint8_t dig = (uint8_t)(*s - '0');
      if (sigDigits < 9) {
        if (sigDigits || dig) { val = val * 10.0f + (float)dig; sigDigits++; }
        if (seenDot && exp10 > -64) exp10--;
      } else if (!seenDot && exp10 < 64) {
        exp10++;
      }
    }
    s++;
  }
  int8_t evSigned = 0;
  if (*s == 'e' || *s == 'E') {
    s++;
    bool eneg = false;
    if (*s == '-') { eneg = true; s++; }
    else if (*s == '+') { s++; }
    uint8_t ev = 0;
    while (*s >= '0' && *s <= '9') {
      ev = (ev < 7) ? (uint8_t)(ev * 10 + (*s - '0')) : 70;
      s++;
    }
    evSigned = eneg ? -(int8_t)ev : (int8_t)ev;
  }
  if (val != 0.0f) {
    int16_t e = (int16_t)exp10 + (int16_t)evSigned;
    if (e > 63) val = __builtin_inff();
    else if (e < -63) val = 0.0f;
    else {
      bool div = (e < 0);
      uint8_t ae = (uint8_t)(div ? -e : e);
      while (ae) {
        float step = (ae >= 8) ? 1e8f : 10.0f;
        ae -= (ae >= 8) ? 8 : 1;
        val = div ? (val / step) : (val * step);
      }
    }
  }
  return neg ? -val : val;
}

void host_outputFloat(float f) {
  char buf[16];
  host_outputString(host_floatToStr(f, buf));
}

void host_newLine() {
  curX = 0;
  lineFeed();
  clearRow(curY);
}

static __attribute__((noinline)) void setCursorFromPos(uint8_t pos) {
  curX = pos % OLED_COLMAX;
  curY = pos / OLED_COLMAX;
}

static __attribute__((noinline)) void outputFreeBytes(uint16_t val) {
  host_outputInt(val);
  host_outputChar(' ');
  host_outputProgMemString(bytesFreeStr);
}

void host_outputFreeMem(uint16_t val) {
  host_newLine();
  outputFreeBytes(val);
}

// IMG "16進12桁": 現在のカーソル位置に 6x8 ドットのイメージを描く。
// 2 桁で 1 列分。最上位ビットが上端、最下位ビットが下端。
void host_Img(const char *hex) {
  uint8_t img[6];
  for (uint8_t i = 0; i < 6; i++) {
    uint8_t b = 0;
    for (uint8_t n = 0; n < 2; n++) {
      uint8_t v = *hex;
      if (v) hex++;                                   // 文字列が短ければ残りは 0
      if (v >= '0' && v <= '9') v -= '0';
      else if (v >= 'A' && v <= 'F') v -= 'A' - 10;
      else if (v >= 'a' && v <= 'f') v -= 'a' - 10;
      else v = 0;
      b = (b << 4) | v;
    }
    // OLED は bit0 が上端なのでビット順を反転する
    b = (b >> 4) | (b << 4);
    b = ((b & 0xCC) >> 2) | ((b & 0x33) << 2);
    b = ((b & 0xAA) >> 1) | ((b & 0x55) << 1);
    img[i] = b;
  }
  host_showBuffer();        // 未転送の文字で上書きされないよう先に転送
  uint8_t col = curX < OLED_COLMAX ? curX : OLED_COLMAX - 1;
  oled_drawImg(col, curY, img);
  screenBuffer[curY * OLED_COLMAX + col] = IMG_MARKER;  // 同一行の他桁再描画から保護（上書き時は消去）
}

/* **************************************************************************
   キーボード
 * **************************************************************************/

// CardKB が返す編集キーのコード（cardkb.cpp の KeyMap / fn 面 = 128 + キー番号）
#define KEY_BS          0x08    // del         : カーソルの左の 1 文字を削除
#define KEY_TAB         0x09    // tab         : キーワード前方一致補完（連打で次候補）
#define KEY_DEL         0x7F    // shift + del : カーソル位置の 1 文字を削除
#define KEY_ESC         0x1B    // esc         : 入力中の行を消去（INPUT 空欄時は中断）
#define KEY_ENTER       0x0D
#define KEY_LEFT        180     // ←
#define KEY_UP          181     // ↑ : 前のプログラム行を呼び出す
#define KEY_DOWN        182     // ↓ : 次のプログラム行を呼び出す
#define KEY_RIGHT       183     // →
#define KEY_FN_DEL      (128 + 11)  // fn + del : カーソルから行末まで削除
#define KEY_FN_R        (128 + 16)  // fn + R   : "RUN" 挿入
#define KEY_HOME        (128 + 24)  // fn + ←   : 行頭へ
#define KEY_FN_UP       (128 + 25)  // fn + ↑   : プログラム先頭行を呼び出す
#define KEY_FN_D        (128 + 28)  // fn + D   : "DIR" 挿入
#define KEY_FN_L        (128 + 34)  // fn + L   : "LIST" 挿入
#define KEY_FN_DOWN     (128 + 36)  // fn + ↓   : プログラム最終行を呼び出す
#define KEY_END         (128 + 37)  // fn + →   : 行末へ
#define KEY_FN_C        (128 + 40)  // fn + C   : "CLS" 挿入

static const char moreStr[] PROGMEM = "--MORE-- (ESC:STOP)";

// 押下中のキーが完全に離れるまで待ち、キーリピート状態もリセットする
static __attribute__((noinline)) void waitKeyRelease() {
  while (getChar(0)) delay(10);
  delay(20);
  getChar(1);
}

// キー離し待ち → 1 キー入力待ち → 離し待ちを行う共通ヘルパ（LIST ページ送り・DIR 確認共用）
static __attribute__((noinline)) uint8_t waitOneKey() {
  waitKeyRelease();
  uint8_t c = 0;
  while (!c) {
    uint16_t t0 = millis();
    c = getChar(1);
    if (!c) idleWaitScan(t0);
  }
  waitKeyRelease();
  return c;
}

void host_resetPageLines() {
  pageFeedCount = 0;
}

// LIST 実行中に 1 画面分出力済みなら最下行で一時停止する。ESC なら true（中断）を返す。
bool host_checkPageBreak() {
  if (pageFeedCount < OLED_ROWMAX - 1) return false;
  host_outputProgMemString(moreStr);
  host_showBuffer();
  uint8_t c = waitOneKey();
  flashOn(0, 0, 0);
  curX = 0;
  clearRow(curY);
  pageFeedCount = 0;
  return (c == KEY_ESC);
}

// 画面バッファ上の位置 from〜to を含む行を再描画対象にする
static __attribute__((noinline)) void markRange(uint8_t from, uint8_t to) {
  if (to >= SCREEN_SIZE) to = SCREEN_SIZE - 1;
  for (uint8_t y = from / OLED_COLMAX; y <= to / OLED_COLMAX && y < OLED_ROWMAX; y++)
    markRowFull(y);
}

// Fn ショートカットのキー→トークン対応表（PROGMEM 配置）
static const uint8_t fnShortcuts[4][2] PROGMEM = {
  { KEY_FN_R, TOKEN_RUN  },
  { KEY_FN_L, TOKEN_LIST },
  { KEY_FN_D, TOKEN_DIR  },
  { KEY_FN_C, TOKEN_CLS  }
};

// 1 行入力（スクリーンエディタ風のラインエディタ）。
// 入力された文字列（画面バッファ内）へのポインタを返す。allowBreak=true かつ空欄で ESC 時は NULL。
char * __attribute__((noinline)) host_readLine(bool allowBreak) {
  hostFlags |= FLAG_INPUT_MODE;
  if (curX == 0) clearRow(curY);
  else host_newLine();

  uint8_t startPos = curY * OLED_COLMAX + curX;
  uint8_t pos = startPos, endPos = startPos;
  uint8_t tabWordStart = 0, tabPrefixLen = 0, tabInsertedLen = 0, tabIdx = 0;
  uint16_t idleTicks = 0;
  bool dimmed = false, aborted = false;

  for (;;) {
    uint16_t t0 = millis();
    uint8_t c = getChar(200);
    if (c) {
      idleTicks = 0;
      if (dimmed) { oled_setContrast(OLED_CONTRAST_NORMAL); dimmed = false; }
      basic_seedRnd(t0 ^ ((uint16_t)TCNT0 << 8)); // 打鍵タイミングを乱数シードへ還元
      host_click();
      if (c != KEY_TAB) tabPrefixLen = 0;
      uint8_t from = pos;

      // 通常文字入力・Fn+R/L/D/C 挿入・TAB 補完を 1 つの共通置換ブロックへ合流して Flash を削減
      const char *insKw = NULL;
      uint8_t insChar = 0;
      uint8_t insStart = pos, insOldLen = 0;
      char insSuffix = 0;
      bool isTabIns = false;

      for (uint8_t k = 0; k < 4; k++) {
        if (c == pgm_read_byte(&fnShortcuts[k][0])) {
          insKw = getKeywordPgm(pgm_read_byte(&fnShortcuts[k][1]));
          break;
        }
      }

      if (insKw) {
        // Fn 定型挿入（共通ブロックへ進む）
      } else if (c == KEY_TAB) {
        if (!tabPrefixLen) {
          uint8_t ws = pos;
          while (ws > startPos) {
            char ch = screenBuffer[ws - 1];
            if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch == '$') ws--;
            else break;
          }
          uint8_t plen = pos - ws;
          if (plen > 0 && plen <= MAX_IDENT_LEN) {
            tabWordStart = ws;
            tabPrefixLen = tabInsertedLen = plen;
            tabIdx = 0;
          }
        } else {
          tabIdx++;
        }
        if (tabPrefixLen) {
          insKw = findKeywordMatch(&screenBuffer[tabWordStart], tabPrefixLen, &tabIdx, &insSuffix);
          if (insKw) {
            insStart = tabWordStart;
            insOldLen = tabInsertedLen;
            isTabIns = true;
          } else {
            tabPrefixLen = 0;
          }
        }
      } else if (0x20 <= c && c < 0x7f) {
        insChar = c;
      } else if ((c == KEY_BS && pos > startPos) || (c == KEY_DEL && pos < endPos)) {
        if (c == KEY_BS) from = --pos;
        memmove(&screenBuffer[pos], &screenBuffer[pos + 1], endPos - pos - 1);
        screenBuffer[--endPos] = ' ';
      } else if (c == KEY_FN_DEL) {
        memset(&screenBuffer[pos], ' ', endPos - pos);
        markRange(pos, endPos);
        endPos = pos;
      } else if (c == KEY_LEFT) {
        if (pos > startPos) pos--;
      } else if (c == KEY_RIGHT) {
        if (pos < endPos) pos++;
      } else if (c == KEY_HOME) {
        pos = startPos;
      } else if (c == KEY_END) {
        pos = endPos;
      } else if (c == KEY_ESC) {
        if (allowBreak && endPos == startPos) { aborted = true; break; }
        memset(&screenBuffer[startPos], ' ', endPos - startPos);
        from = pos = startPos;
        markRange(startPos, endPos);
        endPos = startPos;
      } else if (c == KEY_UP || c == KEY_DOWN || c == KEY_FN_UP || c == KEY_FN_DOWN) {
        uint16_t target;
        if (c == KEY_FN_UP || c == KEY_FN_DOWN) {
          target = findEditLine(0, (c == KEY_FN_UP) ? 1 : -1, false);
        } else {
          uint8_t i = startPos;
          uint16_t n = 0;
          while (i < endPos && screenBuffer[i] == ' ') i++;
          while (i < endPos && screenBuffer[i] >= '0' && screenBuffer[i] <= '9') {
            uint8_t d = screenBuffer[i++] - '0';
            n = (n > 6553 || (n == 6553 && d > 5)) ? 65535 : n * 10 + d;
          }
          while (i < endPos && screenBuffer[i] == ' ') i++;
          target = findEditLine(n, (c == KEY_DOWN) ? 1 : -1, i == endPos);
        }
        if (target) {
          redirBuf = NULL;
          redirCount = 1;
          printProgLine(target);
          uint8_t len = redirCount - 1;
          if (len < SCREEN_SIZE) {
            memset(&screenBuffer[startPos], ' ', endPos - startPos);
            while (startPos + len > SCREEN_SIZE - 1) {
              scrollBuffer();
              startPos -= OLED_COLMAX;
            }
            redirBuf = &screenBuffer[startPos];
            redirCount = 1;
            printProgLine(target);
            pos = endPos = startPos + len;
            markAllFull();
          }
          redirCount = 0;
        }
      } else if (c == KEY_ENTER) {
        break;
      }

      // 文字列／1 文字挿入の共通処理（通常文字・Fn 挿入・TAB 補完）
      if (insKw || insChar) {
        uint8_t kwLen = insKw ? (uint8_t)strlen_P(insKw) : 0;
        uint8_t newLen = insKw ? (uint8_t)(kwLen + (insSuffix ? 1 : 0)) : 1;
        int delta = (int)newLen - (int)insOldLen;
        while (delta > 0 && (int)endPos + delta > SCREEN_SIZE - 1 && startPos >= OLED_COLMAX) {
          scrollBuffer();
          startPos -= OLED_COLMAX;
          pos -= OLED_COLMAX;
          endPos -= OLED_COLMAX;
          insStart -= OLED_COLMAX;
          if (isTabIns) tabWordStart -= OLED_COLMAX;
        }
        if ((int)endPos + delta <= SCREEN_SIZE - 1) {
          memmove(&screenBuffer[insStart + newLen], &screenBuffer[insStart + insOldLen],
                  endPos - (insStart + insOldLen));
          if (delta < 0) {
            memset(&screenBuffer[endPos + delta], ' ', (uint8_t)(-delta));
            markRange(insStart, endPos);
          }
          if (insKw) {
            for (uint8_t i = 0; i < kwLen; i++) screenBuffer[insStart + i] = pgm_read_byte(insKw + i);
            if (insSuffix) screenBuffer[insStart + kwLen] = insSuffix;
          } else {
            screenBuffer[insStart] = insChar;
          }
          endPos = (uint8_t)(endPos + delta);
          pos = insStart + newLen;
          from = insStart;
          if (isTabIns) tabInsertedLen = newLen;
        }
      }

      if (from > pos) from = pos;
      markRange(from, endPos);
      setCursorFromPos(pos);
    } else if (!dimmed && ++idleTicks >= DIM_IDLE_TICKS) {
      oled_setContrast(OLED_CONTRAST_DIM);        // 60 秒無操作で省電力ディミング
      dimmed = true;
    }
    host_showBuffer();
    idleWaitScan(t0);
  }
  if (dimmed) oled_setContrast(OLED_CONTRAST_NORMAL);
  screenBuffer[endPos] = 0;
  hostFlags &= ~FLAG_INPUT_MODE;
  if (lastBlink && lastCurY < OLED_ROWMAX && lastCurX < OLED_COLMAX)
    markDirty(lastCurX, lastCurY);                // 点灯中だったカーソルを確実に消去
  lastBlink = 0;
  lastCurY = 0xFF;
  setCursorFromPos(endPos);
  flashOn(0, 0, 0);                               // 入力確定時の白 LED 点灯を即消灯
  host_showBuffer();
  return aborted ? NULL : &screenBuffer[startPos];
}

// KEY_SCAN_MS 間隔でキーを走査し、ESC と通常キーを記録する
static void scanKeys(uint16_t now) {
  if ((uint16_t)(now - lastScan) < KEY_SCAN_MS) return;
  lastScan = now;
  uint8_t c = getChar(0);
  if (c == 0x1B) hostFlags |= FLAG_ESC_PENDING;
  else if (c) inkeyChar = c;
}

// INKEY$: 最後に押されたキー（ASCII・ENTER・矢印 180..183）を返し、保持をクリアする
uint8_t host_getKey() {
  scanKeys((uint16_t)millis());
  uint8_t c = inkeyChar;
  inkeyChar = 0;
  if ((c >= 0x20 && c < 0x7F) || c == KEY_ENTER || (c >= KEY_LEFT && c <= KEY_RIGHT))
    return c;
  return 0;
}

// プログラム実行中に行の切り替わりごとに呼ばれる。
// 画面の間引き転送とキー走査を行い、ESC が押されていれば true を返す。
bool host_breakCheck() {
  uint16_t now = (uint16_t)millis();
  if (dirtyMask && (uint16_t)(now - lastRefresh) >= REFRESH_MS)
    host_showBuffer();
  scanKeys(now);
  if (hostFlags & FLAG_ESC_PENDING) {
    hostFlags &= ~FLAG_ESC_PENDING;
    return true;
  }
  return false;
}

void host_clearKeys() {
  inkeyChar = 0;
  hostFlags &= ~FLAG_ESC_PENDING;
}

/* **************************************************************************
   内蔵 EEPROM（SAVE / SAVE+ / LOAD）
   形式: [0]自動実行マーク [1-2]プログラム長 [3-]プログラム
 * **************************************************************************/
#define INTERNAL_PROG_MAX   (E2END + 1 - 3)

bool host_saveProgram(bool autoexec) {
  if (sysPROGEND > INTERNAL_PROG_MAX) return false;
  // update 系は値が同じなら書き込まないため、高速で EEPROM の寿命にも優しい
  eeprom_update_byte((uint8_t *)0, autoexec ? MAGIC_AUTORUN_NUMBER : 0x00);
  eeprom_update_word((uint16_t *)1, (uint16_t)sysPROGEND);
  eeprom_update_block(mem, (void *)3, sysPROGEND);
  return true;
}

bool host_loadProgram() {
  uint16_t len = eeprom_read_word((const uint16_t *)1);
  if (len > INTERNAL_PROG_MAX || len > MEMORY_SIZE) return false;   // 未初期化の EEPROM 対策
  eeprom_read_block(mem, (const void *)3, len);
  if (!validateProgram(len)) {
    sysPROGEND = 0;
    return false;
  }
  sysPROGEND = len;
  return true;
}

/* **************************************************************************
   GPIO（basic.h の GPIO=1 の場合のみ使用）
 * **************************************************************************/
#if GPIO
void host_digitalWrite(int pin, int state) { digitalWrite(pin, state ? HIGH : LOW); }
int  host_digitalRead(int pin)             { return digitalRead(pin); }
int  host_analogRead(int pin)              { return analogRead(pin); }
void host_pinMode(int pin, int mode)       { pinMode(pin, mode); }
#endif

/* **************************************************************************
   外付け I2C EEPROM（SAVE "名前" / LOAD "名前" / DIR / DELETE "名前"）
   形式: [全体長 2B][ファイル名 NUL 終端][プログラム長 2B][プログラム] ... [0,0]
 * **************************************************************************/
#if EXTERNAL_EEPROM

// 書き込み・読み出しアドレスを送る
static bool extAddr(uint16_t addr) {
  if (!i2c_start(EXTERNAL_EEPROM_ADDR, false)) return false;
  i2c_write(addr >> 8);
  i2c_write(addr & 0xFF);
  return true;
}

// 連続読み出し。EEPROM が応答しない場合は 0 で埋める
static void extRead(uint16_t addr, uint8_t *buf, uint16_t n) {
  if (extAddr(addr) && i2c_start(EXTERNAL_EEPROM_ADDR, true)) {
    while (n) {
      n--;
      *buf++ = i2c_read(n == 0);
    }
  } else {
    memset(buf, 0, n);
  }
  i2c_stop();
}

static uint16_t extReadWord(uint16_t addr) {
  uint8_t b[2];
  extRead(addr, b, 2);
  return b[0] | (b[1] << 8);
}

// ページ単位で書き込み、書き込み完了を ACK ポーリングで待つ。失敗したら false
static bool extWrite(uint16_t addr, const uint8_t *src, uint16_t n) {
  while (n) {
    uint16_t chunk = EXTERNAL_EEPROM_PAGE - (addr % EXTERNAL_EEPROM_PAGE);
    if (chunk > n) chunk = n;
    bool ok = extAddr(addr);
    for (uint16_t i = 0; ok && i < chunk; i++) {
      if (!i2c_write(src[i])) ok = false;
    }
    i2c_stop();
    if (!ok) return false;
    bool ack = false;
    for (uint8_t t = 0; t < 150; t++) {           // 最大約 15ms（24LC256 仕様 5ms に余裕）
      ack = i2c_start(EXTERNAL_EEPROM_ADDR, false);
      i2c_stop();
      if (ack) break;
      delayMicroseconds(100);
    }
    if (!ack) return false;
    addr += chunk;
    src += chunk;
    n -= chunk;
  }
  return true;
}

static __attribute__((noinline)) bool extWriteWord(uint16_t addr, uint16_t w) {
  uint8_t b[2] = { (uint8_t)(w & 0xFF), (uint8_t)(w >> 8) };
  return extWrite(addr, b, 2);
}

// 新しい EEPROM を使う前の初期化用（README 参照）
void writeExtEEPROM(uint16_t address, uint8_t data) {
  extWrite(address, &data, 1);
}

// ファイルの先頭アドレスを返す。fileName が NULL なら空き領域の先頭を返す。
// 見つからない場合は EXTERNAL_EEPROM_SIZE を返す。
static uint16_t getExtEEPROMAddr(const char *fileName) {
  uint16_t addr = 0;
  for (;;) {
    uint16_t len = extReadWord(addr);
    // 長さ 0 が終端。異常な長さ（未初期化の 0xFFFF など）も終端とみなす
    if (len < 5 || (uint32_t)addr + len + 2 > EXTERNAL_EEPROM_SIZE) break;
    if (fileName) {
      char name[MAX_IDENT_LEN + 2];
      extRead(addr + 2, (uint8_t *)name, sizeof(name));
      name[MAX_IDENT_LEN + 1] = 0;
      if (strcmp(name, fileName) == 0) return addr;
    }
    addr += len;
  }
  return fileName ? EXTERNAL_EEPROM_SIZE : addr;
}

static const char menuFtrStr[] PROGMEM = "ENT:RUN SPC:LD DEL:RM";
static const char menuDelStr[] PROGMEM = "DEL ";
static const char menuYNStr[]  PROGMEM = "? Y/N";

// DIR ランチャー 0 行目ヘッダ: "p/P fffffB ssssB"（空き容量 + 選択中ファイルサイズ）
static __attribute__((noinline)) void drawDirHeader(uint8_t page, uint8_t totalPages, uint16_t freeBytes, uint16_t selSize) {
  clearRow(0);
  host_moveCursor(0, 0);
  host_outputInt(page + 1);
  host_outputChar('/');
  host_outputInt(totalPages);
  host_outputChar(' ');
  host_outputInt(freeBytes);
  host_outputChar('B');
  host_outputChar(' ');
  host_outputInt(selSize);
  host_outputChar('B');
}

static __attribute__((noinline)) void drawDirFooter(void) {
  clearRow(OLED_ROWMAX - 1);
  host_moveCursor(0, OLED_ROWMAX - 1);
  host_outputProgMemString(menuFtrStr);
}

// index 番目のファイル先頭アドレスを外付け EEPROM から求める
static __attribute__((noinline)) uint16_t getDirAddrAt(uint8_t index) {
  uint16_t addr = 0;
  while (index--) addr += extReadWord(addr);
  return addr;
}

// index 番目のファイル名を外付け EEPROM から out（MAX_IDENT_LEN+1 以上）へ読み出す
static __attribute__((noinline)) void readDirNameAt(uint8_t index, char *out) {
  extRead(getDirAddrAt(index) + 2, (uint8_t *)out, MAX_IDENT_LEN + 1);
  out[MAX_IDENT_LEN] = 0;
}

// DIR 画面内の指定スロット位置のカーソル文字（'>' または ' '）を更新する
static void setDirCursorChar(uint8_t slotIdx, char ch) {
  uint8_t row = 1 + (slotIdx >> 1);
  uint8_t col = (slotIdx & 1) ? 11 : 0;
  screenBuffer[row * OLED_COLMAX + col] = ch;
  markDirty(col, row);
}

// 外付け EEPROM のファイル選択メニューを表示する（静的 RAM 追加 0 バイト・最大 255 件）。
//   操作: ↑↓←→ 移動 / Fn+←→・TAB ページ切替 / ENTER 即RUN / SPACE LOADのみ / Shift+DEL 削除 / ESC 終了
//   selName : 選択されたファイル名（MAX_IDENT_LEN + 1 バイト以上）の格納先
//   戻り値  : 0 = キャンセルまたはファイルなし / 1 = LOAD のみ(SPACE) / 2 = LOAD & RUN(ENTER)
uint8_t __attribute__((noinline)) host_directoryExtEEPROM(char *selName) {
  const uint8_t perPage = (OLED_ROWMAX - 2) * 2;  // 128x64: 12件 / 128x32: 4件
  uint16_t pageSizes[12];
  uint16_t freeBytes = 0;
  uint8_t sel = 0, count = 0, lastPage = 0xFF, totalPages = 1;
  bool needRescan = true, needRedraw = true;

  waitKeyRelease();                               // DIR 確定の ENTER 素通り防止

  for (;;) {
    if (needRescan) {
      count = 0;
      uint16_t end = 0;
      for (;;) {
        uint16_t len = extReadWord(end);
        if (len < 5 || (uint32_t)end + len + 2 > EXTERNAL_EEPROM_SIZE) break;
        end += len;
        if (count < 255) count++;
      }
      freeBytes = (end + 2 <= EXTERNAL_EEPROM_SIZE) ? (EXTERNAL_EEPROM_SIZE - end - 2) : 0;
      if (count == 0) {
        flashOn(0, 0, 0);
        host_cls();
        host_outputFreeMem(freeBytes);
        return 0;
      }
      if (sel >= count) sel = count - 1;
      totalPages = (uint8_t)((count - 1) / perPage + 1);
      needRescan = false;
      needRedraw = true;
    }

    uint8_t page = sel / perPage;
    if (needRedraw || page != lastPage) {
      lastPage = page;
      needRedraw = false;
      host_cls();

      uint8_t startIdx = page * perPage;
      uint16_t addr = getDirAddrAt(startIdx);

      // 1〜listRows行目: 2列表示（左列 col=0..9, 右列 col=11..20）。サイズはレコード長から算出
      char nameBuf[MAX_IDENT_LEN + 1];
      for (uint8_t i = 0; i < perPage && (uint8_t)(startIdx + i) < count; i++) {
        uint16_t recLen = extReadWord(addr);
        extRead(addr + 2, (uint8_t *)nameBuf, MAX_IDENT_LEN + 1);
        nameBuf[MAX_IDENT_LEN] = 0;
        uint8_t nlen = (uint8_t)strlen(nameBuf);
        pageSizes[i] = (recLen >= (uint16_t)(nlen + 5)) ? (recLen - nlen - 5) : 0;
        char *dst = &screenBuffer[(1 + (i >> 1)) * OLED_COLMAX + ((i & 1) ? 11 : 0)];
        *dst++ = ((uint8_t)(startIdx + i) == sel) ? '>' : ' ';
        for (uint8_t k = 0; k < nlen; k++) *dst++ = nameBuf[k];
        addr += recLen;
      }

      drawDirHeader(page, totalPages, freeBytes, pageSizes[sel - startIdx]);
      drawDirFooter();
      host_showBuffer();
    }

    uint16_t t0 = millis();
    uint8_t c = getChar(1);
    if (!c) { idleWaitScan(t0); continue; }

    uint8_t prevSel = sel;
    if (c == KEY_LEFT)       sel = sel ? (sel - 1) : (count - 1);
    else if (c == KEY_RIGHT) sel = (sel + 1 < count) ? (sel + 1) : 0;
    else if (c == KEY_UP) {
      if (sel >= 2) sel -= 2;
      else {
        uint8_t w = ((count - 1) & ~1U) + (sel & 1U);
        if (w >= count && w >= 2) w -= 2;
        sel = (w < count) ? w : (count - 1);
      }
    } else if (c == KEY_DOWN) {
      sel = (sel + 2 < count) ? (sel + 2) : (((sel & 1U) < count) ? (sel & 1U) : 0);
    } else if (c == KEY_HOME) {
      sel = (page ? (page - 1) : (totalPages - 1)) * perPage;
    } else if (c == KEY_END || c == KEY_TAB) {
      sel = (page + 1 < totalPages) ? ((page + 1) * perPage) : 0;
    } else if (c == KEY_DEL) {
      readDirNameAt(sel, selName);
      clearRow(OLED_ROWMAX - 1);
      host_moveCursor(0, OLED_ROWMAX - 1);
      host_outputProgMemString(menuDelStr);
      host_outputString(selName);
      host_outputProgMemString(menuYNStr);
      host_showBuffer();
      uint8_t ans = waitOneKey();
      if (ans == 'y' || ans == 'Y') {
        host_removeExtEEPROM(selName);
        needRescan = true;
      } else {
        drawDirFooter();
        host_showBuffer();
      }
      continue;
    } else if (c == KEY_ESC || c == KEY_ENTER || c == ' ') {
      if (c != KEY_ESC) readDirNameAt(sel, selName);
      waitKeyRelease();
      flashOn(0, 0, 0);
      host_clearKeys();
      host_cls();
      if (c == KEY_ESC) {
        outputFreeBytes(freeBytes);
        return 0;
      }
      return (c == ' ') ? 1 : 2;
    }

    if (sel != prevSel) {
      if (sel / perPage == lastPage) {
        uint8_t base = page * perPage;
        uint8_t newIdx = sel - base;
        setDirCursorChar(prevSel - base, ' ');
        setDirCursorChar(newIdx, '>');
        drawDirHeader(page, totalPages, freeBytes, pageSizes[newIdx]);
        host_showBuffer();
      } else {
        needRedraw = true;
      }
    }
  }
}

bool host_removeExtEEPROM(const char *fileName) {
  uint16_t dst = getExtEEPROMAddr(fileName);
  if (dst == EXTERNAL_EEPROM_SIZE) return false;
  uint16_t len = extReadWord(dst);
  uint16_t last = getExtEEPROMAddr(NULL);
  uint16_t src = dst + len;
  uint16_t count = 2 + last - src;                // 後続ファイルと終端マークを前へ詰める
  uint8_t buf[EXTERNAL_EEPROM_PAGE];
  while (count) {
    uint16_t chunk = EXTERNAL_EEPROM_PAGE - (dst % EXTERNAL_EEPROM_PAGE);
    if (chunk > count) chunk = count;
    extRead(src, buf, chunk);
    if (!extWrite(dst, buf, chunk)) return false;
    src += chunk;
    dst += chunk;
    count -= chunk;
  }
  return true;
}

bool host_loadExtEEPROM(const char *fileName) {
  uint16_t addr = getExtEEPROMAddr(fileName);
  if (addr == EXTERNAL_EEPROM_SIZE) return false;
  uint16_t recLen = extReadWord(addr);
  // ファイル名を一括読み出し（破損データでの無限ループ防止＋I2C トランザクション削減）
  char nameBuf[MAX_IDENT_LEN + 1];
  extRead(addr + 2, (uint8_t *)nameBuf, sizeof(nameBuf));
  const char *nul = (const char *)memchr(nameBuf, 0, sizeof(nameBuf));
  if (!nul) return false;
  uint8_t nameBytes = (uint8_t)(nul - nameBuf) + 1;
  uint16_t p = addr + 2 + nameBytes;
  uint16_t len = extReadWord(p);
  if (len > MEMORY_SIZE || (uint16_t)(4 + nameBytes + len) != recLen) return false;
  extRead(p + 2, mem, len);
  if (!validateProgram(len)) {
    sysPROGEND = 0;
    return false;
  }
  sysPROGEND = len;
  return true;
}

bool host_saveExtEEPROM(const char *fileName) {
  uint16_t existing = getExtEEPROMAddr(fileName);
  uint16_t endAddr = getExtEEPROMAddr(NULL);
  uint16_t oldLen = (existing != EXTERNAL_EEPROM_SIZE) ? extReadWord(existing) : 0;
  uint8_t nameLen = strlen(fileName);
  uint16_t len = 2 + nameLen + 1 + 2 + sysPROGEND;
  // 既存同名ファイルを削除する前に空き容量を確認し、容量不足時のデータ消失を防ぐ
  uint16_t newAddr = endAddr - oldLen;
  if ((uint32_t)newAddr + len + 2 > EXTERNAL_EEPROM_SIZE) return false;

  if (existing != EXTERNAL_EEPROM_SIZE) {
    if (!host_removeExtEEPROM(fileName)) return false;
  }

  // 本体・新終端マークを先に書き、最後に先頭のレコード長を書いてコミットする（電源断耐性）
  uint16_t p = newAddr + 2;
  uint16_t pProg = p + nameLen + 1;
  return extWrite(p, (const uint8_t *)fileName, nameLen + 1) &&
         extWriteWord(pProg, sysPROGEND) &&
         extWrite(pProg + 2, mem, sysPROGEND) &&
         extWriteWord(pProg + 2 + sysPROGEND, 0) &&
         extWriteWord(newAddr, len);                          // 全体長を書いて確定
}

#endif

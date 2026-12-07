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
#include "host.h"
#include "basic.h"
#include "cardkb.h"
#include "oled.h"
#include "i2c.h"

#define SCREEN_SIZE (OLED_COLMAX * OLED_ROWMAX)

static char    screenBuffer[SCREEN_SIZE];   // 画面の文字バッファ
static uint8_t dirtyMask = 0;               // 行ごとの「要再描画」ビットマスク（最大 8 行）
static uint8_t curX = 0, curY = 0;          // カーソル位置（curX == OLED_COLMAX は「行末で折り返し待ち」）
static uint8_t inputMode = 0;               // 1 = 行入力中（カーソルを表示する）
static uint8_t lastBlink, lastCurX, lastCurY = 0xFF;
static uint16_t lastRefresh;                // 最後に OLED へ転送した時刻（ms）
static uint16_t lastScan;                   // 最後にキー走査した時刻（ms）
static char    inkeyChar = 0;               // INKEY$ 用に保持しているキー
static uint8_t escPending = 0;              // ESC が押された

// 出力のリダイレクト（行入力中に ↑↓ でプログラム行を入力欄へ呼び出すときに使用）
//   redirOn = 1 の間、host_outputChar は画面へ書かずに redirBuf へ書き込む。
//   redirBuf が NULL のときは文字数（redirLen）を数えるだけ。
static uint8_t redirOn = 0;
static char   *redirBuf;
static uint8_t redirLen;

static const char bytesFreeStr[] PROGMEM = "bytes free";

void host_init() {
#if BUZZER
  pinMode(BUZZER, OUTPUT);
#endif
}

void host_sleep(long ms) {
  delay(ms);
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

void host_cls() {
  memset(screenBuffer, ' ', SCREEN_SIZE);
  dirtyMask = 0xFF;
  curX = 0;
  curY = 0;
}

void host_moveCursor(uint8_t x, uint8_t y) {
  curX = (x >= OLED_COLMAX) ? OLED_COLMAX - 1 : x;
  curY = (y >= OLED_ROWMAX) ? OLED_ROWMAX - 1 : y;
}

// 変更のある行を OLED へ転送する。行入力中はカーソルの点滅・移動も反映する。
void host_showBuffer() {
  uint8_t cursorCol = 0xFF;
  if (inputMode) {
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
    if (lastCurY < OLED_ROWMAX && (curX != lastCurX || curY != lastCurY))
      dirtyMask |= (uint8_t)(1U << lastCurY);
    lastBlink = blink;
    lastCurX = curX;
    lastCurY = curY;
  } else if (!dirtyMask) {
    return;
  }
  for (uint8_t y = 0; y < OLED_ROWMAX; y++) {
    if (dirtyMask & (1U << y)) {
      oled_drawLine(y, &screenBuffer[y * OLED_COLMAX], (y == curY) ? cursorCol : 0xFF);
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
  dirtyMask = 0xFF;
}

// カーソルを次の行へ進める。最下行ならスクロールする。
static void lineFeed() {
  if (curY + 1 >= OLED_ROWMAX) {
    host_showBuffer();
    scrollBuffer();
  } else {
    curY++;
  }
}

// 1 文字出力。行末に達しても次の文字が来るまで折り返さない（右下に書いても
// スクロールしない）。
void host_outputChar(char c) {
  if (redirOn) {
    if (redirBuf) redirBuf[redirLen] = c;
    if (redirLen < 255) redirLen++;
    return;
  }
  if (curX >= OLED_COLMAX) {
    curX = 0;
    lineFeed();
  }
  screenBuffer[curY * OLED_COLMAX + curX++] = c;
  dirtyMask |= (uint8_t)(1U << curY);
}

void host_outputString(const char *str) {
  while (*str) host_outputChar(*str++);
}

void host_outputProgMemString(const char *p) {
  char c;
  while ((c = pgm_read_byte(p++)) != 0) host_outputChar(c);
}

void host_outputInt(uint16_t num) {
  char buf[6];
  host_outputString(utoa(num, buf, 10));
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
  if (f > 3.4e38f) { *p++ = 'I'; *p++ = 'n'; *p++ = 'f'; *p = 0; return buf; }

  // [1.0, 10.0) の範囲へ 10 進正規化
  int8_t exp10 = 0;
  while (f >= 10.0f) { f *= 0.1f; exp10++; }
  while (f < 1.0f && f > 0.0f) { f *= 10.0f; exp10--; }

  uint32_t mant = (uint32_t)(f * 1000000.0f + 0.5f);
  if (mant >= 10000000UL) { mant /= 10; exp10++; }

  char d[7];
  for (int8_t i = 6; i >= 0; i--) {
    d[i] = (char)('0' + (mant % 10));
    mant /= 10;
  }
  // 小数部末尾の余分な '0' の位置を数える
  int8_t lastNZ = 6;
  while (lastNZ > 0 && d[lastNZ] == '0') lastNZ--;

  if (exp10 < -4 || exp10 >= 6) {
    // 指数表記: d[0].d[1..]e+XX
    *p++ = d[0];
    if (lastNZ > 0) {
      *p++ = '.';
      for (int8_t i = 1; i <= lastNZ; i++) *p++ = d[i];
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
    for (int8_t i = exp10 + 1; i < 0; i++) *p++ = '0';
    for (int8_t i = 0; i <= lastNZ; i++) *p++ = d[i];
  } else {
    // ddd.dddd
    for (int8_t i = 0; i <= exp10; i++) *p++ = d[i];
    if (lastNZ > exp10) {
      *p++ = '.';
      for (int8_t i = exp10 + 1; i <= lastNZ; i++) *p++ = d[i];
    }
  }
  *p = 0;
  return buf;
}

// 文字列を float に変換する（標準ライブラリの strtod を置き換えて省フラッシュ化）
float host_strToFloat(const char *s) {
  while (*s == ' ') s++;
  bool neg = false;
  if (*s == '-') { neg = true; s++; }
  else if (*s == '+') { s++; }

  float val = 0.0f;
  int8_t exp10 = 0;
  bool seenDot = false;
  while ((*s >= '0' && *s <= '9') || (*s == '.' && !seenDot)) {
    if (*s == '.') {
      seenDot = true;
    } else {
      val = val * 10.0f + (float)(*s - '0');
      if (seenDot) exp10--;
    }
    s++;
  }
  if (*s == 'e' || *s == 'E') {
    s++;
    bool eneg = false;
    if (*s == '-') { eneg = true; s++; }
    else if (*s == '+') { s++; }
    int16_t ev = 0;
    while (*s >= '0' && *s <= '9') {
      if (ev < 100) ev = ev * 10 + (*s - '0');
      s++;
    }
    exp10 += eneg ? -ev : ev;
  }
  while (exp10 > 0) { val *= 10.0f; exp10--; }
  while (exp10 < 0) { val *= 0.1f;  exp10++; }
  return neg ? -val : val;
}

void host_outputFloat(float f) {
  char buf[16];
  host_outputString(host_floatToStr(f, buf));
}

void host_newLine() {
  curX = 0;
  lineFeed();
  memset(screenBuffer + OLED_COLMAX * curY, ' ', OLED_COLMAX);
  dirtyMask |= (uint8_t)(1U << curY);
}

void host_outputFreeMem(uint16_t val) {
  host_newLine();
  host_outputInt(val);
  host_outputChar(' ');
  host_outputProgMemString(bytesFreeStr);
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
  oled_drawImg(curX < OLED_COLMAX ? curX : OLED_COLMAX - 1, curY, img);
}

/* **************************************************************************
   キーボード
 * **************************************************************************/

// CardKB が返す編集キーのコード（cardkb.cpp の KeyMap / fn 面 = 128 + キー番号）
#define KEY_BS          0x08    // del         : カーソルの左の 1 文字を削除
#define KEY_DEL         0x7F    // shift + del : カーソル位置の 1 文字を削除
#define KEY_ESC         0x1B    // esc         : 入力中の行を消去
#define KEY_ENTER       0x0D
#define KEY_LEFT        180     // ←
#define KEY_UP          181     // ↑ : 前のプログラム行を呼び出す
#define KEY_DOWN        182     // ↓ : 次のプログラム行を呼び出す
#define KEY_RIGHT       183     // →
#define KEY_HOME        (128 + 24)  // fn + ← : 行頭へ
#define KEY_END         (128 + 37)  // fn + → : 行末へ

// 画面バッファ上の位置 from〜to を含む行を再描画対象にする
static void markRows(uint8_t from, uint8_t to) {
  for (uint8_t y = from / OLED_COLMAX; y <= to / OLED_COLMAX && y < OLED_ROWMAX; y++)
    dirtyMask |= (uint8_t)(1U << y);
}

// 1 行入力（スクリーンエディタ風のラインエディタ）。
// 入力された文字列（画面バッファ内）へのポインタを返す。
//   文字キー     : カーソル位置に挿入
//   ← / →        : カーソル移動（fn+← で行頭、fn+→ で行末）
//   del          : カーソルの左の文字を削除 / shift+del : カーソル位置の文字を削除
//   esc          : 入力中の行を消去
//   ↑ / ↓        : プログラム行を入力欄へ呼び出す（行番号だけ入力して ↑↓ ならその行）
//   enter        : 確定（カーソルが行の途中にあっても行全体を確定する）
char *host_readLine() {
  inputMode = 1;
  if (curX == 0) memset(screenBuffer + OLED_COLMAX * curY, ' ', OLED_COLMAX);
  else host_newLine();

  uint8_t startPos = curY * OLED_COLMAX + curX;   // 入力欄の先頭
  uint8_t pos = startPos;                         // カーソル位置
  uint8_t endPos = startPos;                      // 入力欄の末尾（常に SCREEN_SIZE - 1 以下）

  for (;;) {
    uint16_t t0 = millis();
    uint8_t c = getChar(200);
    if (c) {
      host_click();
      uint8_t from = pos;                         // 再描画が必要な範囲の先頭
      if (0x20 <= c && c < 0x7f) {
        // 末尾が画面右下に達していれば 1 行スクロール
        // （入力開始行が画面外へ出る場合はそれ以上伸ばさない）
        if (endPos >= SCREEN_SIZE - 1 && startPos >= OLED_COLMAX) {
          scrollBuffer();
          startPos -= OLED_COLMAX;
          pos -= OLED_COLMAX;
          endPos -= OLED_COLMAX;
          from = pos;
        }
        if (endPos < SCREEN_SIZE - 1) {           // カーソル位置へ挿入
          memmove(&screenBuffer[pos + 1], &screenBuffer[pos], endPos - pos);
          screenBuffer[pos++] = c;
          endPos++;
        }
      } else if ((c == KEY_BS && pos > startPos) || (c == KEY_DEL && pos < endPos)) {
        if (c == KEY_BS) from = --pos;            // 左の文字を消す = 1 つ戻って位置の文字を消す
        memmove(&screenBuffer[pos], &screenBuffer[pos + 1], endPos - pos - 1);
        screenBuffer[--endPos] = ' ';
      } else if (c == KEY_LEFT) {
        if (pos > startPos) pos--;
      } else if (c == KEY_RIGHT) {
        if (pos < endPos) pos++;
      } else if (c == KEY_HOME) {
        pos = startPos;
      } else if (c == KEY_END) {
        pos = endPos;
      } else if (c == KEY_ESC) {
        memset(&screenBuffer[startPos], ' ', endPos - startPos);
        from = startPos;
        pos = startPos;
        markRows(startPos, endPos);
        endPos = startPos;
      } else if (c == KEY_UP || c == KEY_DOWN) {
        // 入力欄先頭の行番号を読み取る
        uint8_t i = startPos;
        uint16_t n = 0;
        while (i < endPos && screenBuffer[i] == ' ') i++;
        while (i < endPos && screenBuffer[i] >= '0' && screenBuffer[i] <= '9') {
          uint8_t d = screenBuffer[i++] - '0';
          n = (n > 6553 || (n == 6553 && d > 5)) ? 65535 : n * 10 + d;
        }
        while (i < endPos && screenBuffer[i] == ' ') i++;
        // 行番号だけの入力ならその行自体を、それ以外は前後の行を呼び出す
        uint16_t target = findEditLine(n, (c == KEY_DOWN) ? 1 : -1, i == endPos);
        if (target) {
          redirOn = 1;                            // まず文字数だけを数える
          redirBuf = NULL;
          redirLen = 0;
          printProgLine(target);
          uint8_t len = redirLen;
          if (len < SCREEN_SIZE) {                // 画面に収まらない長い行は呼び出さない
            memset(&screenBuffer[startPos], ' ', endPos - startPos);
            while (startPos + len > SCREEN_SIZE - 1) {   // 収まるまで上へスクロール
              scrollBuffer();
              startPos -= OLED_COLMAX;
            }
            redirBuf = &screenBuffer[startPos];
            redirLen = 0;
            printProgLine(target);
            pos = endPos = startPos + len;
            dirtyMask = 0xFF;
          }
          redirOn = 0;
        }
      } else if (c == KEY_ENTER) {
        break;
      }
      if (from > pos) from = pos;
      markRows(from, endPos);
      curX = pos % OLED_COLMAX;
      curY = pos / OLED_COLMAX;
    }
    host_showBuffer();
    // 走査周期を一定に保つ（修飾キーの長押し判定・点滅の速度を一定にするため）
    while ((uint16_t)((uint16_t)millis() - t0) < KEY_SCAN_MS) ;
  }
  screenBuffer[endPos] = 0;
  inputMode = 0;
  lastBlink = 0;
  lastCurY = 0xFF;
  markRows(startPos, endPos);                     // カーソルを消去するため再描画
  curX = endPos % OLED_COLMAX;                    // 続く出力は入力欄の末尾の次の行から
  curY = endPos / OLED_COLMAX;
  host_showBuffer();
  return &screenBuffer[startPos];
}

// KEY_SCAN_MS 間隔でキーを走査し、ESC と通常キーを記録する
static void scanKeys(uint16_t now) {
  if ((uint16_t)(now - lastScan) < KEY_SCAN_MS) return;
  lastScan = now;
  char c = getChar(0);
  if (c == 0x1B) escPending = 1;
  else if (c) inkeyChar = c;
}

// INKEY$: 最後に押されたキーを返し、保持をクリアする
char host_getKey() {
  scanKeys((uint16_t)millis());
  char c = inkeyChar;
  inkeyChar = 0;
  return (0x20 <= c && c < 0x7f) ? c : 0;
}

// プログラム実行中に行の切り替わりごとに呼ばれる。
// 画面の間引き転送とキー走査を行い、ESC が押されていれば true を返す。
bool host_breakCheck() {
  uint16_t now = (uint16_t)millis();
  if (dirtyMask && (uint16_t)(now - lastRefresh) >= REFRESH_MS)
    host_showBuffer();
  scanKeys(now);
  if (escPending) {
    escPending = 0;
    return true;
  }
  return false;
}

void host_clearKeys() {
  inkeyChar = 0;
  escPending = 0;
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

static uint8_t extReadByte(uint16_t addr) {
  uint8_t b;
  extRead(addr, &b, 1);
  return b;
}

static uint16_t extReadWord(uint16_t addr) {
  uint8_t b[2];
  extRead(addr, b, 2);
  return b[0] | (b[1] << 8);
}

// ページ単位で書き込み、書き込み完了を ACK ポーリングで待つ
static void extWrite(uint16_t addr, const uint8_t *src, uint16_t n) {
  while (n) {
    uint16_t chunk = EXTERNAL_EEPROM_PAGE - (addr % EXTERNAL_EEPROM_PAGE);
    if (chunk > n) chunk = n;
    if (extAddr(addr)) {
      for (uint16_t i = 0; i < chunk; i++) i2c_write(src[i]);
    }
    i2c_stop();
    for (uint8_t t = 0; t < 100; t++) {           // 最大約 10ms
      bool ack = i2c_start(EXTERNAL_EEPROM_ADDR, false);
      i2c_stop();
      if (ack) break;
      delayMicroseconds(100);
    }
    addr += chunk;
    src += chunk;
    n -= chunk;
  }
}

static void extWriteWord(uint16_t addr, uint16_t w) {
  uint8_t b[2] = { (uint8_t)(w & 0xFF), (uint8_t)(w >> 8) };
  extWrite(addr, b, 2);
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

static const char menuHdrStr[] PROGMEM = "[EEPROM ";
static const char menuFtrStr[] PROGMEM = "ENT:RUN SPC:LD ESC:Q";

// 押下中のキーが完全に離れるまで待ち、キーリピート状態もリセットする
static void waitKeyRelease() {
  while (getChar(0)) delay(10);
  delay(20);
  getChar(1);
}

// 外付け EEPROM のファイル選択メニューを表示する（静的 RAM 追加 0 バイト）。
//   selName : 選択されたファイル名（MAX_IDENT_LEN + 1 バイト以上）の格納先
//   戻り値  : 0 = キャンセルまたはファイルなし / 1 = LOAD のみ(SPACE) / 2 = LOAD & RUN(ENTER)
uint8_t host_directoryExtEEPROM(char *selName) {
  uint16_t count = 0;
  uint16_t end = 0;
  for (;;) {
    uint16_t len = extReadWord(end);
    if (len < 5 || (uint32_t)end + len + 2 > EXTERNAL_EEPROM_SIZE) break;
    end += len;
    count++;
  }
  uint16_t freeBytes = EXTERNAL_EEPROM_SIZE - end - 2;
  if (count == 0) {
    host_outputFreeMem(freeBytes);
    return 0;
  }

  const uint8_t listRows = OLED_ROWMAX - 2;       // 128x64: 6行 / 128x32: 2行
  const uint8_t perPage  = listRows * 2;          // 128x64: 12件 / 128x32: 4件
  const uint16_t totalPages = (count + perPage - 1) / perPage;
  uint16_t sel = 0;
  uint16_t lastPage = 0xFFFF;
  bool needRedraw = true;

  // DIR コマンド確定時の ENTER キー押下継続による素通りを防止
  waitKeyRelease();

  for (;;) {
    uint16_t page = sel / perPage;
    if (needRedraw || page != lastPage) {
      lastPage = page;
      needRedraw = false;
      host_cls();

      // 0行目: "[EEPROM p/P] xxxxxB"
      host_outputProgMemString(menuHdrStr);
      host_outputInt(page + 1);
      host_outputChar('/');
      host_outputInt(totalPages);
      host_outputChar(']');
      host_outputChar(' ');
      host_outputInt(freeBytes);
      host_outputChar('B');

      // 表示ページの先頭レコードまでシーク
      uint16_t addr = 0;
      uint16_t startIdx = page * perPage;
      for (uint16_t i = 0; i < startIdx; i++) {
        addr += extReadWord(addr);
      }

      // 1〜listRows行目: 2列表示（左列 col=0..9, 右列 col=11..20）
      char nameBuf[MAX_IDENT_LEN + 1];
      for (uint8_t i = 0; i < perPage && (startIdx + i) < count; i++) {
        uint16_t recLen = extReadWord(addr);
        extRead(addr + 2, (uint8_t *)nameBuf, MAX_IDENT_LEN);
        nameBuf[MAX_IDENT_LEN] = 0;
        uint8_t row = 1 + (i >> 1);
        uint8_t col = (i & 1) ? 11 : 0;
        char *dst = &screenBuffer[row * OLED_COLMAX + col];
        *dst++ = ((startIdx + i) == sel) ? '>' : ' ';
        for (uint8_t k = 0; nameBuf[k]; k++) *dst++ = nameBuf[k];
        addr += recLen;
      }

      // 最終行: 操作ガイド
      host_moveCursor(0, OLED_ROWMAX - 1);
      host_outputProgMemString(menuFtrStr);
      host_showBuffer();
    }

    uint8_t c = getChar(1);
    if (!c) {
      delay(KEY_SCAN_MS);
      continue;
    }

    uint16_t prevSel = sel;
    if (c == KEY_LEFT) {
      sel = (sel > 0) ? (sel - 1) : (count - 1);
    } else if (c == KEY_RIGHT) {
      sel = (sel + 1 < count) ? (sel + 1) : 0;
    } else if (c == KEY_UP) {
      if (sel >= 2) {
        sel -= 2;
      } else {
        uint16_t wrap = ((count - 1) & ~1U) + (sel & 1U);
        if (wrap >= count && wrap >= 2) wrap -= 2;
        sel = (wrap < count) ? wrap : (count - 1);
      }
    } else if (c == KEY_DOWN) {
      if (sel + 2 < count) {
        sel += 2;
      } else {
        sel = ((sel & 1U) < count) ? (sel & 1U) : 0;
      }
    } else if (c == KEY_ESC) {
      waitKeyRelease();
      host_clearKeys();
      host_cls();
      host_outputInt(freeBytes);
      host_outputChar(' ');
      host_outputProgMemString(bytesFreeStr);
      return 0;
    } else if (c == KEY_ENTER || c == ' ') {
      uint16_t addr = 0;
      for (uint16_t i = 0; i < sel; i++) addr += extReadWord(addr);
      extRead(addr + 2, (uint8_t *)selName, MAX_IDENT_LEN + 1);
      selName[MAX_IDENT_LEN] = 0;
      waitKeyRelease();
      host_clearKeys();
      host_cls();
      return (c == ' ') ? 1 : 2;
    }

    if (sel != prevSel) {
      if ((sel / perPage) == lastPage) {
        // 同一ページ内の移動はカーソル文字 '>' の差分のみ更新
        uint8_t oldIdx = prevSel % perPage;
        uint8_t newIdx = sel % perPage;
        uint8_t oldRow = 1 + (oldIdx >> 1);
        uint8_t newRow = 1 + (newIdx >> 1);
        screenBuffer[oldRow * OLED_COLMAX + ((oldIdx & 1) ? 11 : 0)] = ' ';
        screenBuffer[newRow * OLED_COLMAX + ((newIdx & 1) ? 11 : 0)] = '>';
        dirtyMask |= (uint8_t)((1U << oldRow) | (1U << newRow));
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
    extWrite(dst, buf, chunk);
    src += chunk;
    dst += chunk;
    count -= chunk;
  }
  return true;
}

bool host_loadExtEEPROM(const char *fileName) {
  uint16_t addr = getExtEEPROMAddr(fileName);
  if (addr == EXTERNAL_EEPROM_SIZE) return false;
  addr += 2;
  while (extReadByte(addr++)) ;                   // ファイル名を読み飛ばす
  uint16_t len = extReadWord(addr);
  if (len > MEMORY_SIZE) return false;
  extRead(addr + 2, mem, len);
  sysPROGEND = len;
  return true;
}

bool host_saveExtEEPROM(const char *fileName) {
  if (getExtEEPROMAddr(fileName) != EXTERNAL_EEPROM_SIZE)
    host_removeExtEEPROM(fileName);               // 同名ファイルは置き換える
  uint16_t addr = getExtEEPROMAddr(NULL);
  uint8_t nameLen = strlen(fileName);
  uint16_t len = 2 + nameLen + 1 + 2 + sysPROGEND;
  if ((uint32_t)addr + len + 2 > EXTERNAL_EEPROM_SIZE) return false;

  extWriteWord(addr, len);                                    // 全体長
  extWrite(addr + 2, (const uint8_t *)fileName, nameLen + 1); // ファイル名
  addr += 2 + nameLen + 1;
  extWriteWord(addr, sysPROGEND);                             // プログラム長
  extWrite(addr + 2, mem, sysPROGEND);                        // プログラム本体
  extWriteWord(addr + 2 + sysPROGEND, 0);                     // 終端マーク
  return true;
}

#endif

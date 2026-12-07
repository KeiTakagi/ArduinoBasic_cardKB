/*
    @file cardkb.cpp
    @brief CardKB のキーマトリクス走査とフルカラー LED(WS2812) 制御

    キー配置（行 = A3〜A0 出力、列 = D0〜D11 入力）
             d0    d1     d2 d3 d4 d5 d6 d7 d8 d9 d10 d11
      A3:    esc   1      2  3  4  5  6  7  8  9  0   del
      A2:    tab   q      w  e  r  t  y  u  i  o  p
      A1:    left  up     a  s  d  f  g  h  j  k  l   enter
      A0:    down  right  z  x  c  v  b  n  m  ,  .   space
    修飾キー: shift = D12(PB4) / fn = D14(PB6) / sym = D15(PB7)
    LED     : D13(PB5)

    @author Kei Takagi
    @date 2020.03.06

    Copyright (c) 2019 Kei Takagi
*/

#include <Arduino.h>
#include "cardkb.h"

// ---------------------------------------------------------------------------
// キーコード表 { 通常, shift, sym }（PROGMEM に配置）
//   shift / sym の長押し（連続入力）は単押しと同じ文字コードになる。
//   fn 面は 128 + キー番号を返す（BASIC 本体では未使用）ため計算で求める。
// ---------------------------------------------------------------------------
static const uint8_t KeyMap[48][3] PROGMEM = {
  {  27,  27,  27 }, // esc
  { '1', '1', '!' }, { '2', '2', '@' }, { '3', '3', '#' }, { '4', '4', '$' },
  { '5', '5', '%' }, { '6', '6', '^' }, { '7', '7', '&' }, { '8', '8', '*' },
  { '9', '9', '(' }, { '0', '0', ')' },
  {   8, 127,   8 }, // del（shift で 127）
  {   9,   9,   9 }, // tab
  { 'q', 'Q', '{' }, { 'w', 'W', '}' }, { 'e', 'E', '[' }, { 'r', 'R', ']' },
  { 't', 'T', '/' }, { 'y', 'Y', '\\'}, { 'u', 'U', '|' }, { 'i', 'I', '~' },
  { 'o', 'O', '\''}, { 'p', 'P', '"' },
  {   0,   0,   0 }, // キーなし
  { 180, 180, 180 }, // ←
  { 181, 181, 181 }, // ↑
  { 'a', 'A', ';' }, { 's', 'S', ':' }, { 'd', 'D', '`' }, { 'f', 'F', '+' },
  { 'g', 'G', '-' }, { 'h', 'H', '_' }, { 'j', 'J', '=' }, { 'k', 'K', '?' },
  { 'l', 'L',   0 },
  {  13,  13,  13 }, // enter
  { 182, 182, 182 }, // ↓
  { 183, 183, 183 }, // →
  { 'z', 'Z',   0 }, { 'x', 'X',   0 }, { 'c', 'C',   0 }, { 'v', 'V',   0 },
  { 'b', 'B',   0 }, { 'n', 'N',   0 }, { 'm', 'M',   0 },
  { ',', ',', '<' }, { '.', '.', '>' },
  { ' ', ' ', ' ' }  // space
};
#define KEY_NONE_INDEX  23

// 修飾キーの入力ビット（PINB）: shift, sym, fn の順（PROGMEM 配置で RAM を節約）
static const uint8_t modMask[3] PROGMEM = { _BV(PB4), _BV(PB7), _BV(PB6) };

static uint8_t modCount[3];     // 修飾キーを押している連続走査回数
static uint8_t Mode = 0;        // 0:通常 1:shift 2:shift長押し 3:sym 4:sym長押し 5:fn 6:fn長押し
static uint8_t idle = 0;        // 単押しモード中の LED 点滅周期カウンタ

// ---------------------------------------------------------------------------
// WS2812 フルカラー LED 送信処理（800kHz プロトコル、8MHz/16MHz 自動計算）
//   malloc を使用する外部ライブラリを廃し、1 個の LED 専用に最小化している。
// ---------------------------------------------------------------------------
#define w_zeropulse   350
#define w_onepulse    900
#define w_totalperiod 1250
#define w_fixedlow    3
#define w_fixedhigh   6
#define w_fixedtotal  10
#define w_zerocycles  (((F_CPU/1000)*w_zeropulse          )/1000000)
#define w_onecycles   (((F_CPU/1000)*w_onepulse    +500000)/1000000)
#define w_totalcycles (((F_CPU/1000)*w_totalperiod +500000)/1000000)
#define w1 (w_zerocycles-w_fixedlow)
#define w2 (w_onecycles-w_fixedhigh-w1)
#define w3 (w_totalcycles-w_fixedtotal-w1-w2)
#if w1>0
#define w1_nops w1
#else
#define w1_nops 0
#endif
#if w2>0
#define w2_nops w2
#else
#define w2_nops 0
#endif
#if w3>0
#define w3_nops w3
#else
#define w3_nops 0
#endif
#define w_nop1  "nop      \n\t"
#define w_nop2  "rjmp .+0 \n\t"
#define w_nop4  w_nop2 w_nop2
#define w_nop8  w_nop4 w_nop4
#define w_nop16 w_nop8 w_nop8

// LED の色を設定する。前回と同じ色なら再送しない。
// 3 バイト（G, R, B）を連続ループで送信し、最後にラッチ用の 50us 待機を入れる。
void flashOn(uint8_t r, uint8_t g, uint8_t b) {
  static uint8_t lr = 0xFF, lg = 0xFF, lb = 0xFF;
  if (r == lr && g == lg && b == lb) return;
  lr = r; lg = g; lb = b;

  uint8_t grb[3] = { g, r, b };
  uint8_t maskhi = PORTB | _BV(PB5);
  uint8_t masklo = PORTB & ~_BV(PB5);
  volatile uint8_t *port = &PORTB;
  uint8_t sreg = SREG;
  cli();
  for (uint8_t idx = 0; idx < 3; idx++) {
    uint8_t curbyte = grb[idx];
    uint8_t ctr;
    asm volatile(
      "       ldi   %0,8  \n\t"
      "loop%=:            \n\t"
      "       st    X,%3  \n\t"
#if (w1_nops&1)
      w_nop1
#endif
#if (w1_nops&2)
      w_nop2
#endif
#if (w1_nops&4)
      w_nop4
#endif
#if (w1_nops&8)
      w_nop8
#endif
#if (w1_nops&16)
      w_nop16
#endif
      "       sbrs  %1,7  \n\t"
      "       st    X,%4  \n\t"
      "       lsl   %1    \n\t"
#if (w2_nops&1)
      w_nop1
#endif
#if (w2_nops&2)
      w_nop2
#endif
#if (w2_nops&4)
      w_nop4
#endif
#if (w2_nops&8)
      w_nop8
#endif
#if (w2_nops&16)
      w_nop16
#endif
      "       brcc skipone%= \n\t"
      "       st   X,%4      \n\t"
      "skipone%=:            \n\t"
#if (w3_nops&1)
      w_nop1
#endif
#if (w3_nops&2)
      w_nop2
#endif
#if (w3_nops&4)
      w_nop4
#endif
#if (w3_nops&8)
      w_nop8
#endif
#if (w3_nops&16)
      w_nop16
#endif
      "       dec   %0    \n\t"
      "       brne  loop%=\n\t"
      : "=&d" (ctr), "+r" (curbyte)
      : "x" (port), "r" (maskhi), "r" (masklo)
    );
  }
  SREG = sreg;
  delayMicroseconds(50);                    // WS2812 のリセット（ラッチ確定）待ち
}

void keybordSetup(void) {
  DDRC |= 0x0F;           // A0〜A3: マトリクス行出力
  PORTC |= 0x0F;          // 非走査時は全行 HIGH
  DDRD = 0x00;            // D0〜D7: マトリクス列入力（内部プルアップ有効）
  PORTD = 0xFF;
  DDRB = _BV(PB5);        // D8〜D12, D14, D15: 入力（プルアップ） / D13(PB5): LED 出力
  PORTB = (uint8_t)~_BV(PB5);

  // 起動時の LED フェード演出
  for (uint8_t j = 0; j < 3; j++) {
    for (uint8_t i = 0; i < 5; i++) { flashOn(i, i, i); delay(10); }
    for (uint8_t i = 5; i > 0; i--) { flashOn(i, i, i); delay(10); }
  }
  flashOn(0, 0, 0);
}

// キーマトリクスを走査し、押されているキー番号（1〜48）を返す（0 = なし）。
// 行入力中（delay_time > 0）はノンブロッキングのタイムスタンプ判定でキーリピートを行う。
static uint8_t getInput(uint8_t delay_time) {
  static uint8_t prevKey = 0;
  static uint16_t repeatTimer = 0;
  static bool repeating = false;

  uint8_t key = 0;
  for (uint8_t i = 0; i < 4 && !key; i++) {
    PORTC = (PORTC & 0xF0) | (~(0x08 >> i) & 0x0F);   // 対象の 1 行だけ LOW に落とす
    delayMicroseconds(5);                              // 信号の安定待ち
    uint8_t d = PIND;
    uint8_t b = PINB & 0xDF;                           // LED 出力端子(PB5)を除外
    for (uint8_t j = 0; j < 8; j++) {
      if (d == (uint8_t)~_BV(j)) { key = i * 12 + j + 1; break; }
    }
    if (!key) {
      for (uint8_t j = 0; j < 4; j++) {
        if (b == (uint8_t)(0xDF & ~_BV(j))) { key = i * 12 + 8 + j + 1; break; }
      }
    }
  }
  PORTC |= 0x0F;                                       // 全行を HIGH に戻して待機電流を抑える

  if (delay_time > 0) {
    if (!key) {
      prevKey = 0;
      repeating = false;
      return 0;
    }
    uint16_t now = (uint16_t)millis();
    if (key != prevKey) {
      prevKey = key;
      repeating = false;
      repeatTimer = now;
    } else {
      uint16_t elapsed = (uint16_t)(now - repeatTimer);
      uint16_t wait = repeating ? 80 : 400;            // 初回 400ms、リピート間隔 80ms
      if (elapsed < wait) return 0;
      repeating = true;
      repeatTimer = now;
    }
    flashOn(3, 3, 3);
  }
  return key;
}

// 1 回分のキー走査を行い、入力された文字コードを返す（0 = 入力なし）。
// 修飾キーは「単押し = 次の 1 文字だけ有効」「長押し = 連続入力モード」。
// 連続入力モード中に同じ修飾キーをもう一度押すと解除される。
uint8_t getChar(uint8_t delay_time) {
  uint8_t pinb = PINB;
  for (uint8_t k = 0; k < 3; k++) {
    if (!(pinb & pgm_read_byte(&modMask[k]))) { // 修飾キー押下中
      if (Mode > 0) {                       // 既にモード中なら解除
        modCount[k] = 0;
        Mode = 0;
        delay(200);
      } else {                              // 押下継続回数をカウント
        if (modCount[k] < LONGPRESSEDTIME) modCount[k]++;
        for (uint8_t o = 0; o < 3; o++) if (o != k) modCount[o] = 0;
        idle = 0;
        return 0;
      }
    }
    if (modCount[k] == LONGPRESSEDTIME) Mode = k * 2 + 2;    // 長押し（ロック）
    else if (modCount[k]) Mode = k * 2 + 1;                  // 単押し
  }

  // 修飾モードの LED 表示: shift = 赤 / sym = 緑 / fn = 青（単押しは点滅、長押しは常時点灯）
  uint8_t lv = 0;
  if (Mode && (!(Mode & 1) || idle >= 4)) lv = 4;
  uint8_t ch = (Mode - 1) >> 1;
  flashOn(ch == 0 ? lv : 0, ch == 1 ? lv : 0, ch == 2 ? lv : 0);

  uint8_t c = 0;
  uint8_t key = getInput(delay_time);
  if (key) {
    uint8_t idx = key - 1;
    if (Mode >= 5)
      c = (idx == KEY_NONE_INDEX) ? 0 : 128 + idx;           // fn 面
    else
      c = pgm_read_byte(&KeyMap[idx][(Mode + 1) >> 1]);
    if (Mode & 1) {                         // 単押しモードは 1 文字入力で自動解除
      Mode = 0;
      modCount[0] = modCount[1] = modCount[2] = 0;
    }
  }
  idle = (idle < 8) ? idle + 1 : 0;
  return c;
}

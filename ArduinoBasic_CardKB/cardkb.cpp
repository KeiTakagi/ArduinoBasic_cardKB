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
// キーコード表 { 通常, sym }（PROGMEM に配置してフラッシュを節約）
//   shift 面は英小文字の大文字化（-32）および del(8→127) のみ異なるため計算で求める。
//   fn 面は 128 + キー番号を返す。
// ---------------------------------------------------------------------------
static const uint8_t KeyMap[48][2] PROGMEM = {
  {  27,  27 }, // esc
  { '1', '!' }, { '2', '@' }, { '3', '#' }, { '4', '$' },
  { '5', '%' }, { '6', '^' }, { '7', '&' }, { '8', '*' },
  { '9', '(' }, { '0', ')' },
  {   8,   8 }, // del（shift で 127）
  {   9,   9 }, // tab
  { 'q', '{' }, { 'w', '}' }, { 'e', '[' }, { 'r', ']' },
  { 't', '/' }, { 'y', '\\'}, { 'u', '|' }, { 'i', '~' },
  { 'o', '\''}, { 'p', '"' },
  {   0,   0 }, // キーなし
  { 180, 180 }, // ←
  { 181, 181 }, // ↑
  { 'a', ';' }, { 's', ':' }, { 'd', '`' }, { 'f', '+' },
  { 'g', '-' }, { 'h', '_' }, { 'j', '=' }, { 'k', '?' },
  { 'l',   0 },
  {  13,  13 }, // enter
  { 182, 182 }, // ↓
  { 183, 183 }, // →
  { 'z',   0 }, { 'x',   0 }, { 'c',   0 }, { 'v',   0 },
  { 'b',   0 }, { 'n',   0 }, { 'm',   0 },
  { ',', '<' }, { '.', '>' },
  { ' ', ' ' }  // space
};
#define KEY_NONE_INDEX  23

// 修飾キーの入力ビット（PINB）: shift, sym, fn の順（PROGMEM 配置で RAM を節約）
static const uint8_t modMask[3] PROGMEM = { _BV(PB4), _BV(PB7), _BV(PB6) };

// modState ビット配置:
//   bit7 (0x80): 同時押しで文字入力済み（離してもワンショット/ロックへ移行しない）
//   bit6 (0x40): モード解除の離し待ち（旧 delay(200) のノンブロッキング代替）
//   bit4..5    : 押下中の修飾キー番号 (0:shift, 1:sym, 2:fn)
//   bit0..3    : 押下継続走査回数 (0..15)
static uint8_t modState = 0;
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
  static uint8_t lastCode = 0;              // 0 = 未送信、1..216 = (r*36 + g*6 + b + 1)
  uint8_t code = (r <= 5 && g <= 5 && b <= 5) ? (uint8_t)(r * 36 + g * 6 + b + 1) : 0;
  if (code && code == lastCode) return;
  lastCode = code;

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
    for (uint8_t i = 0; i < 10; i++) {
      uint8_t v = (i < 5) ? i : (uint8_t)(10 - i);
      flashOn(v, v, v);
      delay(10);
    }
  }
  flashOn(0, 0, 0);
}

// キーマトリクスを走査し、押されているキー番号（1〜48）を返す（0 = なし）。
// 行入力中（delay_time > 0）はノンブロッキングのタイムスタンプ判定でキーリピートを行う。
static uint8_t getInput(uint8_t delay_time) {
  static uint8_t prevKey = 0;     // 下位7bit: 前回キー番号(0..48), bit7: リピート中フラグ
  static uint16_t repeatTimer = 0;

  uint8_t key = 0;
  for (uint8_t i = 0; i < 4 && !key; i++) {
    PORTC = (PORTC & 0xF0) | (~(0x08 >> i) & 0x0F);   // 対象の 1 行だけ LOW に落とす
    delayMicroseconds(5);                              // 信号の安定待ち
    // 列 D0〜D11 を 12bit に統合し、可変シフトなしの単一ループで走査（省Flash＋高速化）
    uint16_t cols = ((uint16_t)(PINB & 0x0F) << 8) | PIND;
    uint16_t mask = 1;
    for (uint8_t j = 0; j < 12; j++, mask <<= 1) {
      if (cols == (uint16_t)(0x0FFFU ^ mask)) { key = i * 12 + j + 1; break; }
    }
  }
  PORTC |= 0x0F;                                       // 全行を HIGH に戻して待機電流を抑える

  if (delay_time > 0) {
    uint16_t now = (uint16_t)millis();
    if (!key) {
      // 押下直後のチャタリングによる瞬断（40ms 未満）では prevKey を維持しダブルタイプを防ぐ
      if (prevKey && (uint16_t)(now - repeatTimer) < 40) return 0;
      prevKey = 0;
      return 0;
    }
    if (key != (prevKey & 0x7F)) {
      prevKey = key;
      repeatTimer = now;
    } else {
      uint16_t wait = (prevKey & 0x80) ? 80 : 400;     // 初回 400ms、リピート間隔 80ms
      if ((uint16_t)(now - repeatTimer) < wait) return 0;
      prevKey = key | 0x80;
      repeatTimer = now;
    }
    flashOn(3, 3, 3);
  } else if (!key) {
    prevKey = 0;
  }
  return key;
}

// 1 回分のキー走査を行い、入力された文字コードを返す（0 = 入力なし）。
// ハイブリッド修飾キー対応:
//   - 押したまま文字キー : PC 式同時押し（離すと通常モードへ自動復帰）
//   - 単押しして離す     : 次の 1 文字だけ有効（ワンショット）
//   - 長押しして離す     : 連続入力モード（ロック）。再度軽く押すと解除（ブロッキング待ちなし）
uint8_t getChar(uint8_t delay_time) {
  uint8_t pinb = PINB;
  uint8_t pm = 0xFF;
  for (uint8_t k = 0; k < 3; k++) {
    if (!(pinb & pgm_read_byte(&modMask[k]))) { pm = k; break; }
  }

  if (pm != 0xFF) {                         // 修飾キー押下中
    if (!(modState & 0x40)) {               // 解除離し待ち中でなければ処理
      uint8_t cnt = modState & 0x0F;
      if (cnt == 0 && !(modState & 0x80)) {
        if (Mode) { Mode = 0; modState = 0x40; }           // モード中なら即時解除
        else      { modState = (uint8_t)((pm << 4) | 1); idle = 0; }
      } else if (cnt) {
        if (((modState >> 4) & 3) != pm) modState = (uint8_t)((pm << 4) | 1);
        else if (cnt < LONGPRESSEDTIME)  modState++;
      }
    }
  } else if (modState) {                    // 修飾キー全離し
    if (!(modState & 0xC0)) {
      uint8_t k = (modState >> 4) & 3;
      Mode = ((modState & 0x0F) >= LONGPRESSEDTIME) ? (k * 2 + 2) : (k * 2 + 1);
    }
    modState = 0;
  }

  bool chord = (pm != 0xFF && !(modState & 0x40));
  uint8_t eff = chord ? (uint8_t)(pm * 2 + 2) : Mode;

  // 修飾モードの LED 表示: shift = 赤 / sym = 緑 / fn = 青（単押し点滅・同時押し/ロック点灯）
  uint8_t lv = (eff && (!(eff & 1) || idle >= 4)) ? 4 : 0;
  uint8_t ch = (eff - 1) >> 1;
  flashOn(ch == 0 ? lv : 0, ch == 1 ? lv : 0, ch == 2 ? lv : 0);

  uint8_t c = 0;
  uint8_t key = getInput(delay_time);
  if (key) {
    uint8_t idx = key - 1;
    if (eff >= 5)      c = (idx == KEY_NONE_INDEX) ? 0 : (uint8_t)(128 + idx);
    else if (eff >= 3) c = pgm_read_byte(&KeyMap[idx][1]);
    else {
      c = pgm_read_byte(&KeyMap[idx][0]);
      if (eff) {
        if (c >= 'a' && c <= 'z') c -= 32;
        else if (c == 8) c = 127;
      }
    }
    if (chord)          modState |= 0x80;   // PC 式同時押しで消費済み
    else if (Mode & 1)  Mode = 0;           // 単押しモード自動解除
  }
  if (++idle > 8) idle = 0;
  return c;
}

// 電源投入時に ESC キー（行 A3 / 列 D0）が押下中か判定する（自動実行セーフモード用）
bool cardkb_isEscPressed(void) {
  PORTC = (PORTC & 0xF0) | (~0x08 & 0x0F);                   // A3 のみ LOW
  delayMicroseconds(5);
  bool pressed = !(PIND & _BV(PD0));
  PORTC |= 0x0F;                                             // 全行を HIGH に戻す
  return pressed;
}

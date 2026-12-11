/*
    @file oled.h
    @brief I2C OLED(SSD1306 / SH1106) 用の軽量テキスト表示ドライバ
           旧 SSD1306ASCII ライブラリをスケッチ内へ取り込み、高速化したもの

    @author Kei Takagi
    @date 2020.03.06

    Copyright (c) 2019 Kei Takagi
*/

#ifndef _OLED_H
#define _OLED_H

#include <stdint.h>

// 表示の向き 0 ... 通常  1 ... 上下左右反転
#define OLED_DISPLAY    1

#define OLED_ADDR       0x3C    // I2C アドレス

// ---------------------------------------------------------------------------
// 画面サイズ
//   128x32（0.91インチ）... OLED_HEIGHT 32 / OLED_ROWMAX 4
//   128x64（0.96 / 1.3インチ） ... OLED_HEIGHT 64 / OLED_ROWMAX 8
// ---------------------------------------------------------------------------
#define OLED_WIDTH      128
#define OLED_HEIGHT     64
//#define OLED_HEIGHT     32

// コントローラ  0 ... SSD1306（0.91 / 0.96インチ）  1 ... SH1106（1.3インチ）
#define OLED_SH1106     1

// COM ピン設定（コマンド 0xDA の引数）。パネルの配線に合わせる。
//   0x02 ... シーケンシャル  （0.91インチ 128x32 の標準）
//   0x12 ... オルタネート    （0.96 / 1.3インチ 128x64 の標準）
//   0x22 / 0x32 ... 上記に左右（偶数/奇数ライン）入れ替えを加えたもの
// 1 ドットおきに間引かれる、または行が入れ替わって見える場合は 4 通りを試すこと。
#if OLED_HEIGHT == 32
#define OLED_COMPINS    0x02
#else
#define OLED_COMPINS    0x12
#endif

#define OLED_COLMAX     21      // 1 行の文字数（6 ドット × 21 = 126 ドット）
#define OLED_ROWMAX     (OLED_HEIGHT / 8)   // 1 ページ = 8 ドット（32→4 行 / 64→8 行）

void oled_init(void);
void oled_clear(void);
// 1 文字（6 ドット）のみを書き換える（カーソル点滅・移動の高速化用）
void oled_drawChar(uint8_t col, uint8_t row, char c, bool invert);
// 1 行のうち指定した桁範囲（fromCol〜toCol）を 1 回の I2C 転送で描画する。
// cursorCol に桁位置を渡すとその桁をカーソル（白黒反転）で描く。0xFF でカーソルなし。
void oled_drawSpan(uint8_t row, const char *text, uint8_t fromCol, uint8_t toCol, uint8_t cursorCol);
// 1 行全体（OLED_COLMAX 文字）を 1 回の I2C 転送で描画する。
void oled_drawLine(uint8_t row, const char *text, uint8_t cursorCol);
// 6x8 ドットのイメージ（6 バイト、各バイトが 1 列・bit0 が上）を描画する
void oled_drawImg(uint8_t col, uint8_t row, const uint8_t *img);
// コントラスト（輝度 0x00〜0xFF）を変更する（無操作時の自動ディミング省電力用）
void oled_setContrast(uint8_t contrast);

#endif

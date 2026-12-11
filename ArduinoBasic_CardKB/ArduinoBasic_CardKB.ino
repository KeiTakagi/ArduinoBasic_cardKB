/*
    @file ArduinoBASIC_CardKB.ino
    @brief CardKB と I2C OLED(128x32 / 128x64) で動く Arduino BASIC
    参考元: https://github.com/robinhedwards/ArduinoBASIC

    外部ライブラリは不要（OLED・I2C・WS2812 の制御はスケッチ内に実装）。
    ボードは「Arduino Pro or Pro Mini / ATmega328P (3.3V, 8MHz)」を選択すること。

    @author Kei Takagi
    @date 2020.03.06

    Copyright (c) 2019 Kei Takagi
*/

#include <avr/eeprom.h>

#include "basic.h"
#include "host.h"
#include "cardkb.h"
#include "oled.h"

// 外付け EEPROM（24LC256 など）を使う場合は host.h の EXTERNAL_EEPROM を 1 にする。
// I2C に接続する（SDA → A4, SCL → A5）。
// 新しい EEPROM は初回のみ setup() 内の初期化行を有効にして書き込むこと（下記参照）。

uint8_t mem[MEMORY_SIZE];               // BASIC 用メモリ（プログラム・スタック・変数・入力バッファ兼用）

static const char welcomeStr[] PROGMEM = "Arduino BASIC";
static bool autorun = false;

void setup() {
  keybordSetup();
  oled_init();

  reset();
  host_init();
  host_cls();
  host_outputProgMemString(welcomeStr);
  host_outputFreeMem(sysVARSTART - sysPROGEND);   // 空きメモリを表示
  host_showBuffer();

  // 外付け EEPROM を使う場合
  // 新しい EEPROM を使うときは次の行のコメントを外して書き込み、
  // その後コメントに戻して再度書き込むこと（毎回初期化されてしまうため）。
  // writeExtEEPROM(0,0); writeExtEEPROM(1,0);

  // 起動時に ESC キーが押下中なら自動実行（SAVE+）をスキップするセーフモード
  if (eeprom_read_byte((const uint8_t *)0) == MAGIC_AUTORUN_NUMBER && !cardkb_isEscPressed()) {
    basic_seedRnd((uint16_t)millis() ^ ((uint16_t)TCNT0 << 8));
    autorun = true;
  } else {
    host_startupTone();
  }
}

void loop() {
  int ret = ERROR_NONE;
  int avail = 0;
  uint8_t *tbuf = getInputTokenBuf(&avail);

  if (!autorun) {
    // 1 行入力
    char *input = host_readLine();
    // "?" だけなら空きメモリを表示
    if (input[0] == '?' && input[1] == 0) {
      host_outputFreeMem(sysVARSTART - sysPROGEND);
      host_showBuffer();
      return;
    }
    // 中間コードへ変換（mem[] の空き領域を直接使用）
    ret = tokenize((uint8_t *)input, tbuf, avail);
  }
  else {
    // 自動実行: 内蔵 EEPROM から読み込んで RUN（破損・未初期化ならエラー表示して安全復帰）
    if (!host_loadProgram()) {
      ret = ERROR_BAD_PARAMETER;
    } else {
      tbuf = getInputTokenBuf(&avail);
      if (avail < 2) {
        ret = ERROR_OUT_OF_MEMORY;
      } else {
        tbuf[0] = TOKEN_RUN;
        tbuf[1] = TOKEN_EOL;
      }
    }
    autorun = false;
  }
  // 実行（または行の登録）
  if (ret == ERROR_NONE) {
    host_newLine();
    ret = processInput(tbuf);
  }
  if (ret != ERROR_NONE) {
    host_newLine();
    if (lineNumber != 0) {
      host_outputInt(lineNumber);
      host_outputChar('-');
    }
    host_outputProgMemString(getErrorMsg((uint8_t)ret));
  }
  host_showBuffer();                              // 実行結果・エラー表示を即座に OLED へ反映
}

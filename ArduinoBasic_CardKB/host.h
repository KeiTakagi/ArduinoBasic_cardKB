/*
    @file host.h
    @brief ハードウェア依存部（画面バッファ・キー入力・EEPROM 保存）の定義
           CardKB + I2C OLED(128x32 / 128x64) 向けに改造した Arduino BASIC
    参考元: https://github.com/robinhedwards/ArduinoBASIC

    @author Kei Takagi
    @date 2020.03.06

    Copyright (c) 2019 Kei Takagi
*/

#ifndef _HOST_H
#define _HOST_H

#include <stdint.h>

// ブザー出力端子（0 = ブザーなし、それ以外 = 使用する端子番号）
#define BUZZER                  0

// 外付け I2C EEPROM（24LC256 など）
//   0 ... 使用しない  1 ... 使用する（SAVE "名前" / LOAD "名前" / DIR / DELETE）
#define EXTERNAL_EEPROM         1
#define EXTERNAL_EEPROM_ADDR    0x50    // I2C アドレス（7bit）
#define EXTERNAL_EEPROM_SIZE    32768   // 容量（バイト）。32KB 以下で動作確認
#define EXTERNAL_EEPROM_PAGE    32      // ページ書き込みサイズ（24LC32〜24LC256 共通で安全な 32）

// 内蔵 EEPROM 先頭に書く自動実行マーク（SAVE+ で設定）
#define MAGIC_AUTORUN_NUMBER    0xFC

// 実行中のキー走査・画面更新の間隔（ミリ秒）
#define KEY_SCAN_MS             20
#define REFRESH_MS              40

void host_init(void);
bool host_sleep(long ms);                   // ESC で中断されたら true を返す
void host_click(void);
void host_startupTone(void);

// ---- 画面 ----
void host_cls(void);
void host_showBuffer(void);                 // 変更のある行を即時に OLED へ転送
void host_refresh(void);                    // 前回転送から REFRESH_MS 以上経過していれば転送
void host_moveCursor(uint8_t x, uint8_t y);
void host_outputString(const char *str);
void host_outputProgMemString(const char *str);
void host_outputChar(char c);
void host_outputFloat(float f);
char *host_floatToStr(float f, char *buf);
float host_strToFloat(const char *s);
void host_outputInt(uint16_t val);
void host_newLine(void);
void host_outputFreeMem(uint16_t val);
void host_Img(const char *hex);
void host_resetPageLines(void);             // LIST ページ送りカウンタ初期化
bool host_checkPageBreak(void);             // 1 画面分出力済みなら --MORE-- 待機（ESC で true）

// ---- キーボード ----
char   *host_readLine(bool allowBreak = false);
uint8_t host_getKey(void);
bool    host_breakCheck(void);              // 実行中に毎行呼ぶ。ESC が押されたら true
void    host_clearKeys(void);

// ---- 内蔵 EEPROM ----
bool host_saveProgram(bool autoexec);
bool host_loadProgram(void);

// ---- GPIO（basic.h の GPIO=1 の場合のみ）----
void host_digitalWrite(int pin, int state);
int  host_digitalRead(int pin);
int  host_analogRead(int pin);
void host_pinMode(int pin, int mode);

#if EXTERNAL_EEPROM
void writeExtEEPROM(uint16_t address, uint8_t data);
uint8_t host_directoryExtEEPROM(char *selName);
bool host_saveExtEEPROM(const char *fileName);
bool host_loadExtEEPROM(const char *fileName);
bool host_removeExtEEPROM(const char *fileName);
#endif

#endif

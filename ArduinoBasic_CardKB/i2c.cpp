/*
    @file i2c.cpp
    @brief ポーリング方式の軽量 I2C(TWI) マスタードライバ

    Copyright (c) 2019 Kei Takagi
*/

#include <Arduino.h>
#include "i2c.h"

// バス異常（SDA LOW 固着など）からの自動復帰
// TWI を無効化し、SCL(PC5) を最大 9 クロック手動駆動してスレーブを解放してから再初期化する。
// CardKB の行出力（PC0〜PC3）に影響しないよう PC4/PC5 ビットのみ操作する。
static void i2c_recover(void) {
  TWCR = 0;                                     // TWI ハードウェアを無効化・リセット
  DDRC &= ~_BV(PC4);                            // SDA(A4) 入力（プルアップ維持）
  PORTC |= _BV(PC4) | _BV(PC5);
  DDRC |= _BV(PC5);                             // SCL(A5) 出力
  for (uint8_t i = 0; i < 9 && !(PINC & _BV(PC4)); i++) {
    PORTC &= ~_BV(PC5);
    delayMicroseconds(5);
    PORTC |= _BV(PC5);
    delayMicroseconds(5);
  }
  // 疑似 STOP コンディション（SDA LOW → SCL HIGH → SDA HIGH）
  DDRC |= _BV(PC4);
  PORTC &= ~_BV(PC4);
  delayMicroseconds(5);
  PORTC |= _BV(PC5);
  delayMicroseconds(5);
  PORTC |= _BV(PC4);
  delayMicroseconds(5);
  DDRC &= ~(_BV(PC4) | _BV(PC5));               // 両ピンを解放して TWI 制御に戻す
  i2c_init();
}

// TWINT が立つまで待つ。バス異常で固まらないよう約 50ms でタイムアウトし自動復帰する
static bool i2c_wait(void) {
  uint16_t t = 0;
  while (!(TWCR & _BV(TWINT))) {
    if (++t == 0) {
      i2c_recover();
      return false;
    }
  }
  return true;
}

void i2c_init(void) {
  PORTC |= _BV(PC4) | _BV(PC5);                 // SDA/SCL の内部プルアップ
  TWSR = 0;                                     // プリスケーラ 1
  TWBR = ((F_CPU / I2C_FREQ) - 16) / 2;         // 8MHz なら 2 → 400kHz
  TWCR = _BV(TWEN);
}

bool i2c_start(uint8_t addr7, bool read) {
  TWCR = _BV(TWINT) | _BV(TWSTA) | _BV(TWEN);   // (リピート)スタートコンディション
  if (!i2c_wait()) return false;
  TWDR = (addr7 << 1) | (read ? 1 : 0);
  TWCR = _BV(TWINT) | _BV(TWEN);
  if (!i2c_wait()) return false;
  uint8_t st = TWSR & 0xF8;
  return st == (read ? 0x40 : 0x18);            // SLA+R / SLA+W に ACK
}

bool i2c_write(uint8_t data) {
  TWDR = data;
  TWCR = _BV(TWINT) | _BV(TWEN);
  if (!i2c_wait()) return false;
  return (TWSR & 0xF8) == 0x28;                 // データ送信に ACK
}

uint8_t i2c_read(bool last) {
  TWCR = _BV(TWINT) | _BV(TWEN) | (last ? 0 : _BV(TWEA));
  i2c_wait();
  return TWDR;
}

void i2c_stop(void) {
  TWCR = _BV(TWINT) | _BV(TWSTO) | _BV(TWEN);
  uint16_t t = 0;
  while ((TWCR & _BV(TWSTO)) && ++t) ;          // STOP 完了待ち（タイムアウト付き）
  if (TWCR & _BV(TWSTO)) i2c_recover();         // STOP 完了しない場合もバス復帰
}

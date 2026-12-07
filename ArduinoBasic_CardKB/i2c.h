/*
    @file i2c.h
    @brief ポーリング方式の軽量 I2C(TWI) マスタードライバ

    Wire ライブラリの代替。Wire は送受信バッファ等で約 200 バイトの RAM を
    消費し、1 回の送信が 32 バイトに制限されるため、本スケッチでは使用しない。
    本ドライバは RAM をほぼ使わず、OLED の 1 行分（127 バイト）や EEPROM の
    ページ単位の書き込みを 1 トランザクションで送れる。

    Copyright (c) 2019 Kei Takagi
*/

#ifndef _I2C_H
#define _I2C_H

#include <stdint.h>

#define I2C_FREQ    400000UL    // SCL 周波数 400kHz

void    i2c_init(void);
bool    i2c_start(uint8_t addr7, bool read);  // START + アドレス送信。ACK なら true
bool    i2c_write(uint8_t data);              // 1 バイト送信。ACK なら true
uint8_t i2c_read(bool last);                  // 1 バイト受信。last=true で NACK を返す
void    i2c_stop(void);

#endif

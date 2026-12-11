/*
    @file cardkb.h
    @brief CardKB のキーマトリクス走査とフルカラー LED(WS2812) 制御

    @author Kei Takagi
    @date 2020.03.06

    Copyright (c) 2019 Kei Takagi
*/

#ifndef _CARDKB_H
#define _CARDKB_H

#include <stdint.h>

#define LONGPRESSEDTIME 15      // 修飾キーを長押し（連続入力モード）と判定する走査回数

void    flashOn(uint8_t r, uint8_t g, uint8_t b);
void    keybordSetup(void);
uint8_t getChar(uint8_t delay_time);
bool    cardkb_isEscPressed(void);          // 起動時セーフモード用（ESC 押下判定）

#endif

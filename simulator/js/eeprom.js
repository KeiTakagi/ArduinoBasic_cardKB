/**
 * eeprom.js
 * ATmega328P 内蔵 EEPROM (1,024B) および 外付け I2C EEPROM 24LC256 (32,768B) の模擬実装
 * host.cpp / host.h のバイナリ保存形式と 100% 互換
 */
(function (global) {
  'use strict';

  const INTERNAL_EEPROM_SIZE = 1024;
  const INTERNAL_PROG_MAX = INTERNAL_EEPROM_SIZE - 3; // 1021 bytes
  const EXTERNAL_EEPROM_SIZE = 32768;                 // 32KB (24LC256)
  const MAGIC_AUTORUN_NUMBER = 0xFC;
  const MAX_IDENT_LEN = 8;

  const STORAGE_KEY_INT = 'arduinobasic_sim_int_eeprom_v1';
  const STORAGE_KEY_EXT = 'arduinobasic_sim_ext_eeprom_v1';

  function uint8ToBase64(bytes) {
    let bin = '';
    const chunkSize = 0x2000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(bin);
  }

  function base64ToUint8(b64, expectedLen) {
    const bin = atob(b64);
    const out = new Uint8Array(expectedLen);
    out.fill(0xFF);
    const n = Math.min(bin.length, expectedLen);
    for (let i = 0; i < n; i++) {
      out[i] = bin.charCodeAt(i) & 0xFF;
    }
    return out;
  }

  class EepromManager {
    constructor() {
      this.internal = new Uint8Array(INTERNAL_EEPROM_SIZE);
      this.external = new Uint8Array(EXTERNAL_EEPROM_SIZE);
      this.externalEnabled = true; // host.h: EXTERNAL_EEPROM = 1
      this.onChange = null;
      this.resetToFactory(false);
      this.loadFromStorage();
    }

    resetToFactory(persist = true) {
      // 未初期化の EEPROM は 0xFF 状態（host.cpp の未初期化対策ロジックもそのまま検証可能）
      this.internal.fill(0xFF);
      this.external.fill(0xFF);
      if (persist) this.saveToStorage();
      this._notify();
    }

    clearInternal(persist = true) {
      this.internal.fill(0xFF);
      if (persist) this.saveToStorage();
      this._notify();
    }

    formatExternal(persist = true) {
      this.external.fill(0x00);
      if (persist) this.saveToStorage();
      this._notify();
    }

    loadFromStorage() {
      try {
        const intB64 = localStorage.getItem(STORAGE_KEY_INT);
        if (intB64) {
          this.internal = base64ToUint8(intB64, INTERNAL_EEPROM_SIZE);
        }
        const extB64 = localStorage.getItem(STORAGE_KEY_EXT);
        if (extB64) {
          this.external = base64ToUint8(extB64, EXTERNAL_EEPROM_SIZE);
        }
      } catch (_) {
        // localStorage が無効な環境（プライベートモード等）ではメモリ上のみで動作
      }
    }

    saveToStorage() {
      try {
        localStorage.setItem(STORAGE_KEY_INT, uint8ToBase64(this.internal));
        localStorage.setItem(STORAGE_KEY_EXT, uint8ToBase64(this.external));
      } catch (_) {
        // 容量制限・権限エラー時は無視
      }
    }

    _notify() {
      if (typeof this.onChange === 'function') {
        this.onChange();
      }
    }

    rd16Ext(addr) {
      if (addr + 1 >= EXTERNAL_EEPROM_SIZE) return 0;
      return this.external[addr] | (this.external[addr + 1] << 8);
    }

    wr16Ext(addr, val) {
      if (addr + 1 >= EXTERNAL_EEPROM_SIZE) return;
      this.external[addr] = val & 0xFF;
      this.external[addr + 1] = (val >> 8) & 0xFF;
    }

    // ---- 内蔵 EEPROM (SAVE / SAVE+ / LOAD) ----
    hasAutorun() {
      return this.internal[0] === MAGIC_AUTORUN_NUMBER;
    }

    setAutorun(enabled) {
      this.internal[0] = enabled ? MAGIC_AUTORUN_NUMBER : 0x00;
      this.saveToStorage();
      this._notify();
    }

    getInternalInfo() {
      const autoexec = this.internal[0] === MAGIC_AUTORUN_NUMBER;
      const rawLen = this.internal[1] | (this.internal[2] << 8);
      const valid = rawLen <= INTERNAL_PROG_MAX;
      return {
        autoexec,
        progLen: valid ? rawLen : 0,
        valid,
        maxProgLen: INTERNAL_PROG_MAX,
        totalSize: INTERNAL_EEPROM_SIZE,
        bytes: valid ? this.internal.slice(3, 3 + rawLen) : new Uint8Array(0)
      };
    }

    saveInternalProgram(mem, sysPROGEND, autoexec) {
      if (sysPROGEND > INTERNAL_PROG_MAX) return false;
      this.internal[0] = autoexec ? MAGIC_AUTORUN_NUMBER : 0x00;
      this.internal[1] = sysPROGEND & 0xFF;
      this.internal[2] = (sysPROGEND >> 8) & 0xFF;
      this.internal.set(mem.subarray(0, sysPROGEND), 3);
      this.saveToStorage();
      this._notify();
      return true;
    }

    loadInternalProgram(mem, memorySize) {
      const len = this.internal[1] | (this.internal[2] << 8);
      if (len > INTERNAL_PROG_MAX || len > memorySize) return null;
      mem.set(this.internal.subarray(3, 3 + len), 0);
      return len;
    }

    // ---- 外付け EEPROM (SAVE "name" / LOAD "name" / DIR / DELETE "name") ----
    // 形式: [全体長 2B][ファイル名 NUL終端][プログラム長 2B][プログラム] ... [0,0]
    getExtEEPROMAddr(fileName) {
      let addr = 0;
      for (;;) {
        const len = this.rd16Ext(addr);
        if (len < 5 || addr + len + 2 > EXTERNAL_EEPROM_SIZE) break;
        if (fileName !== null && fileName !== undefined) {
          let name = '';
          for (let i = 0; i < MAX_IDENT_LEN + 1; i++) {
            const b = this.external[addr + 2 + i];
            if (!b) break;
            name += String.fromCharCode(b);
          }
          if (name === fileName) return addr;
        }
        addr += len;
      }
      return (fileName !== null && fileName !== undefined) ? EXTERNAL_EEPROM_SIZE : addr;
    }

    listExternalFiles() {
      const files = [];
      let addr = 0;
      for (;;) {
        const totalLen = this.rd16Ext(addr);
        if (totalLen < 5 || addr + totalLen + 2 > EXTERNAL_EEPROM_SIZE) break;
        let p = addr + 2;
        let name = '';
        while (p < addr + totalLen && this.external[p] !== 0) {
          name += String.fromCharCode(this.external[p++]);
        }
        p++; // skip NUL
        const progLen = this.rd16Ext(p);
        const progStart = p + 2;
        const safeProgLen = Math.min(progLen, Math.max(0, addr + totalLen - progStart));
        files.push({
          name,
          addr,
          totalLen,
          progLen: safeProgLen,
          bytes: this.external.slice(progStart, progStart + safeProgLen)
        });
        addr += totalLen;
      }
      const usedBytes = addr;
      const freeBytes = Math.max(0, EXTERNAL_EEPROM_SIZE - usedBytes - 2);
      return {
        files,
        usedBytes,
        freeBytes,
        totalSize: EXTERNAL_EEPROM_SIZE
      };
    }

    removeExtEEPROM(fileName) {
      if (!this.externalEnabled) return false;
      let dst = this.getExtEEPROMAddr(fileName);
      if (dst === EXTERNAL_EEPROM_SIZE) return false;
      const len = this.rd16Ext(dst);
      const last = this.getExtEEPROMAddr(null);
      const src = dst + len;
      const count = 2 + last - src;
      this.external.copyWithin(dst, src, src + count);
      this.saveToStorage();
      this._notify();
      return true;
    }

    loadExtEEPROM(fileName, mem, memorySize) {
      if (!this.externalEnabled) return null;
      let addr = this.getExtEEPROMAddr(fileName);
      if (addr === EXTERNAL_EEPROM_SIZE) return null;
      addr += 2;
      while (addr < EXTERNAL_EEPROM_SIZE && this.external[addr++] !== 0) {
        // ファイル名読み飛ばし
      }
      const len = this.rd16Ext(addr);
      if (len > memorySize || addr + 2 + len > EXTERNAL_EEPROM_SIZE) return null;
      mem.set(this.external.subarray(addr + 2, addr + 2 + len), 0);
      return len;
    }

    saveExtEEPROM(fileName, mem, sysPROGEND) {
      if (!this.externalEnabled) return false;
      const existing = this.getExtEEPROMAddr(fileName);
      const endAddr = this.getExtEEPROMAddr(null);
      const oldLen = (existing !== EXTERNAL_EEPROM_SIZE) ? this.rd16Ext(existing) : 0;
      const nameBytes = new Uint8Array(fileName.length + 1);
      for (let i = 0; i < fileName.length; i++) {
        nameBytes[i] = fileName.charCodeAt(i) & 0xFF;
      }
      nameBytes[fileName.length] = 0;

      const len = 2 + nameBytes.length + 2 + sysPROGEND;
      const newAddr = endAddr - oldLen;
      if (newAddr + len + 2 > EXTERNAL_EEPROM_SIZE) return false;

      if (existing !== EXTERNAL_EEPROM_SIZE) {
        this.removeExtEEPROM(fileName);
      }
      let addr = newAddr;

      this.wr16Ext(addr, len);
      this.external.set(nameBytes, addr + 2);
      addr += 2 + nameBytes.length;
      this.wr16Ext(addr, sysPROGEND);
      this.external.set(mem.subarray(0, sysPROGEND), addr + 2);
      this.wr16Ext(addr + 2 + sysPROGEND, 0);
      this.saveToStorage();
      this._notify();
      return true;
    }

    exportImage(isExternal) {
      return isExternal ? this.external.slice() : this.internal.slice();
    }

    importImage(isExternal, rawBytes) {
      const target = isExternal ? this.external : this.internal;
      const parsed = EepromManager.parseIntelHexOrBinary(rawBytes, target.length);
      if (!parsed.ok) return parsed;
      target.fill(0xFF);
      target.set(parsed.bytes.subarray(0, target.length), 0);
      this.saveToStorage();
      this._notify();
      return parsed;
    }

    /**
     * バイト列を Intel HEX (.eep / avrdude-GUI 互換) 文字列へ変換
     */
    static bytesToIntelHex(bytes, byteLength = bytes.length, recordSize = 16) {
      const len = Math.min(bytes.length, Math.max(0, byteLength));
      const lines = [];
      const hex2 = (v) => (v & 0xFF).toString(16).toUpperCase().padStart(2, '0');
      const hex4 = (v) => (v & 0xFFFF).toString(16).toUpperCase().padStart(4, '0');

      for (let addr = 0; addr < len; addr += recordSize) {
        const count = Math.min(recordSize, len - addr);
        let sum = count + ((addr >> 8) & 0xFF) + (addr & 0xFF) + 0x00;
        let dataHex = '';
        for (let i = 0; i < count; i++) {
          const b = bytes[addr + i] & 0xFF;
          sum += b;
          dataHex += hex2(b);
        }
        const checksum = ((~sum) + 1) & 0xFF;
        lines.push(`:${hex2(count)}${hex4(addr)}00${dataHex}${hex2(checksum)}`);
      }
      lines.push(':00000001FF');
      return lines.join('\r\n') + '\r\n';
    }

    /**
     * Intel HEX (.eep / .hex) または生バイナリ (.bin) を自動判別してデコード
     */
    static parseIntelHexOrBinary(inputBytes, maxSize) {
      const src = (inputBytes instanceof Uint8Array) ? inputBytes : new Uint8Array(inputBytes);
      // 先頭空白をスキップして ':' で始まる ASCII テキストか判定
      let p = 0;
      if (src.length >= 3 && src[0] === 0xEF && src[1] === 0xBB && src[2] === 0xBF) p = 3;
      while (p < src.length && (src[p] === 0x20 || src[p] === 0x09 || src[p] === 0x0D || src[p] === 0x0A)) p++;

      let looksLikeIntelHex = (p < src.length && src[p] === 0x3A && src.length >= 11);
      if (looksLikeIntelHex) {
        const checkLen = Math.min(src.length, p + 64);
        for (let i = p; i < checkLen; i++) {
          const c = src[i];
          const ok = c === 0x3A || c === 0x0D || c === 0x0A || c === 0x20 ||
                     (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
          if (!ok) {
            looksLikeIntelHex = false;
            break;
          }
        }
      }

      if (!looksLikeIntelHex) {
        const out = new Uint8Array(maxSize);
        out.fill(0xFF);
        const copyLen = Math.min(src.length, maxSize);
        out.set(src.subarray(0, copyLen), 0);
        return { ok: true, format: 'BIN', byteCount: copyLen, bytes: out };
      }

      const text = new TextDecoder('ascii').decode(src.subarray(p));
      const out = new Uint8Array(maxSize);
      out.fill(0xFF);
      let baseAddr = 0;
      let maxAddrWritten = 0;
      const rawLines = text.split(/\r?\n/);

      const isJa = !global.ArduinoBasicSim || !global.ArduinoBasicSim.I18N || global.ArduinoBasicSim.I18N.getLang() === 'ja';
      for (let lnIdx = 0; lnIdx < rawLines.length; lnIdx++) {
        const line = rawLines[lnIdx].trim();
        if (!line) continue;
        if (line[0] !== ':' || line.length < 11 || (line.length % 2) !== 1) {
          return { ok: false, error: isJa ? `Intel HEX 形式エラー (${lnIdx + 1}行目)` : `Intel HEX format error (line ${lnIdx + 1})` };
        }
        const byteCount = parseInt(line.slice(1, 3), 16);
        const addr16 = parseInt(line.slice(3, 7), 16);
        const recType = parseInt(line.slice(7, 9), 16);
        if (Number.isNaN(byteCount) || Number.isNaN(addr16) || Number.isNaN(recType) ||
            line.length !== 11 + byteCount * 2) {
          return { ok: false, error: isJa ? `Intel HEX レコード長不一致 (${lnIdx + 1}行目)` : `Intel HEX record length mismatch (line ${lnIdx + 1})` };
        }

        let sum = 0;
        for (let i = 1; i < line.length; i += 2) {
          const v = parseInt(line.slice(i, i + 2), 16);
          if (Number.isNaN(v)) return { ok: false, error: isJa ? `Intel HEX 不正16進文字 (${lnIdx + 1}行目)` : `Intel HEX invalid hex digit (line ${lnIdx + 1})` };
          sum = (sum + v) & 0xFF;
        }
        if (sum !== 0) {
          return { ok: false, error: isJa ? `Intel HEX チェックサムエラー (${lnIdx + 1}行目)` : `Intel HEX checksum mismatch (line ${lnIdx + 1})` };
        }

        if (recType === 0x00) {
          for (let i = 0; i < byteCount; i++) {
            const targetAddr = baseAddr + addr16 + i;
            if (targetAddr < maxSize) {
              out[targetAddr] = parseInt(line.slice(9 + i * 2, 11 + i * 2), 16);
              if (targetAddr + 1 > maxAddrWritten) maxAddrWritten = targetAddr + 1;
            }
          }
        } else if (recType === 0x01) {
          break; // EOF
        } else if (recType === 0x02 && byteCount === 2) {
          baseAddr = parseInt(line.slice(9, 13), 16) << 4;
        } else if (recType === 0x04 && byteCount === 2) {
          baseAddr = parseInt(line.slice(9, 13), 16) << 16;
        }
      }
      return { ok: true, format: 'Intel HEX (.eep)', byteCount: maxAddrWritten, bytes: out };
    }

    /**
     * 外付け EEPROM (24LC256) 一括書き込み用スタンドアロン Arduino スケッチ (.ino) を生成
     */
    static generateExternalLoaderSketch(extBytes, filesInfo) {
      const payloadLen = Math.min(EXTERNAL_EEPROM_SIZE, filesInfo.usedBytes + 2);
      const data = extBytes.slice(0, payloadLen);
      data[payloadLen - 2] = 0x00;
      data[payloadLen - 1] = 0x00;

      const hexRows = [];
      for (let i = 0; i < payloadLen; i += 16) {
        const slice = data.subarray(i, Math.min(i + 16, payloadLen));
        const row = Array.from(slice, (b) => '0x' + b.toString(16).toUpperCase().padStart(2, '0')).join(', ');
        hexRows.push('  ' + row);
      }

      const fileComments = filesInfo.files.map((f, idx) =>
        ` *   ${String(idx + 1).padStart(2, '0')}. "${f.name}" (${f.progLen} B)`
      ).join('\n');

      return `/*
 * ExtEEPROM_GameLoader.ino
 * ArduinoBasic_CardKB 用 外付け I2C EEPROM (24LC256) 一括書き込み＆ベリファイ用スケッチ
 *
 * 収録ファイル数: ${filesInfo.files.length} 本 (合計 ${payloadLen} Bytes / 32,768 Bytes)
${fileComments}
 *
 * 【使い方】
 *  1. Arduino IDE でボード「Arduino Pro or Pro Mini / ATmega328P (3.3V, 8MHz)」を選択
 *  2. 本スケッチをコンパイルし、USBasp で実機へ書き込む（またはバイナリ出力→avrdude書込）
 *     ※USBasp の電圧ジャンパは必ず 3.3V にし、書き込み中は CardKB のキーに触れないでください。
 *  3. 自動的に 24LC256 (0x50) へ全ゲームを高速ページ書き込み＆全バイト照合し、
 *     OLED 画面に "VERIFY OK!" と表示（LED 緑点灯）されたら完了です。
 *  4. 最後に本来の ArduinoBasic_CardKB ファームウェアを書き戻すと、
 *     実機で DIR / LOAD "名前" -> RUN ですべてのゲームを即座に遊べます！
 */

#include <Arduino.h>
#include <avr/pgmspace.h>

// ---- 実機の OLED 設定 (ArduinoBasic_CardKB/oled.h と合わせてください) ----
#define OLED_DISPLAY    1       // 0: 通常 / 1: 上下左右反転
#define OLED_HEIGHT     64      // 64 (128x64) または 32 (128x32)
#define OLED_SH1106     1       // 1: SH1106 (1.3インチ) / 0: SSD1306 (0.91/0.96インチ)
#define OLED_ADDR       0x3C
#define EEPROM_ADDR     0x50    // 24LC256 I2C アドレス
#define EEPROM_PAGE     32      // ページ書き込み単位 (24LC32〜24LC256 共通安全値)
#define I2C_FREQ        400000L

#if OLED_HEIGHT == 32
#define OLED_COMPINS    0x02
#else
#define OLED_COMPINS    0x12
#endif
#define OLED_COLMAX     21
#define OLED_ROWMAX     (OLED_HEIGHT / 8)

// ---- 書き込む外付け EEPROM イメージ (${payloadLen} Bytes) ----
const uint16_t PAYLOAD_LEN = ${payloadLen}U;
const uint8_t PAYLOAD_DATA[${payloadLen}] PROGMEM = {
${hexRows.join(',\n')}
};

// ---- 5x7 ASCII フォント (0x20..0x5F: 大文字・数字・記号) ----
static const uint8_t FONT5X7[] PROGMEM = {
  0x00,0x00,0x00,0x00,0x00, 0x00,0x00,0x5F,0x00,0x00, 0x00,0x07,0x00,0x07,0x00, 0x14,0x7F,0x14,0x7F,0x14,
  0x24,0x2A,0x7F,0x2A,0x12, 0x23,0x13,0x08,0x64,0x62, 0x36,0x49,0x55,0x22,0x50, 0x00,0x05,0x03,0x00,0x00,
  0x00,0x1C,0x22,0x41,0x00, 0x00,0x41,0x22,0x1C,0x00, 0x08,0x2A,0x1C,0x2A,0x08, 0x08,0x08,0x3E,0x08,0x08,
  0x00,0x50,0x30,0x00,0x00, 0x08,0x08,0x08,0x08,0x08, 0x00,0x60,0x60,0x00,0x00, 0x20,0x10,0x08,0x04,0x02,
  0x3E,0x51,0x49,0x45,0x3E, 0x00,0x42,0x7F,0x40,0x00, 0x42,0x61,0x51,0x49,0x46, 0x21,0x41,0x45,0x4B,0x31,
  0x18,0x14,0x12,0x7F,0x10, 0x27,0x45,0x45,0x45,0x39, 0x3C,0x4A,0x49,0x49,0x30, 0x01,0x71,0x09,0x05,0x03,
  0x36,0x49,0x49,0x49,0x36, 0x06,0x49,0x49,0x29,0x1E, 0x00,0x36,0x36,0x00,0x00, 0x00,0x56,0x36,0x00,0x00,
  0x00,0x08,0x14,0x22,0x41, 0x14,0x14,0x14,0x14,0x14, 0x41,0x22,0x14,0x08,0x00, 0x02,0x01,0x51,0x09,0x06,
  0x32,0x49,0x79,0x41,0x3E, 0x7E,0x11,0x11,0x11,0x7E, 0x7F,0x49,0x49,0x49,0x36, 0x3E,0x41,0x41,0x41,0x22,
  0x7F,0x41,0x41,0x22,0x1C, 0x7F,0x49,0x49,0x49,0x41, 0x7F,0x09,0x09,0x01,0x01, 0x3E,0x41,0x41,0x51,0x32,
  0x7F,0x08,0x08,0x08,0x7F, 0x00,0x41,0x7F,0x41,0x00, 0x20,0x40,0x41,0x3F,0x01, 0x7F,0x08,0x14,0x22,0x41,
  0x7F,0x40,0x40,0x40,0x40, 0x7F,0x02,0x04,0x02,0x7F, 0x7F,0x04,0x08,0x10,0x7F, 0x3E,0x41,0x41,0x41,0x3E,
  0x7F,0x09,0x09,0x09,0x06, 0x3E,0x41,0x51,0x21,0x5E, 0x7F,0x09,0x19,0x29,0x46, 0x46,0x49,0x49,0x49,0x31,
  0x01,0x01,0x7F,0x01,0x01, 0x3F,0x40,0x40,0x40,0x3F, 0x1F,0x20,0x40,0x20,0x1F, 0x7F,0x20,0x18,0x20,0x7F,
  0x63,0x14,0x08,0x14,0x63, 0x03,0x04,0x78,0x04,0x03, 0x61,0x51,0x49,0x45,0x43, 0x00,0x00,0x7F,0x41,0x41,
  0x02,0x04,0x08,0x10,0x20, 0x41,0x41,0x7F,0x00,0x00, 0x04,0x02,0x01,0x02,0x04, 0x40,0x40,0x40,0x40,0x40
};

// ---- 軽量 I2C ドライバ ----
static bool i2c_wait(void) {
  uint16_t t = 0;
  while (!(TWCR & _BV(TWINT))) { if (++t == 0) return false; }
  return true;
}
static void i2c_init(void) {
  PORTC |= _BV(PC4) | _BV(PC5);
  TWSR = 0;
  TWBR = ((F_CPU / I2C_FREQ) - 16) / 2;
  TWCR = _BV(TWEN);
}
static bool i2c_start(uint8_t addr7, bool read) {
  TWCR = _BV(TWINT) | _BV(TWSTA) | _BV(TWEN);
  if (!i2c_wait()) return false;
  TWDR = (addr7 << 1) | (read ? 1 : 0);
  TWCR = _BV(TWINT) | _BV(TWEN);
  if (!i2c_wait()) return false;
  return (TWSR & 0xF8) == (read ? 0x40 : 0x18);
}
static bool i2c_write(uint8_t data) {
  TWDR = data;
  TWCR = _BV(TWINT) | _BV(TWEN);
  if (!i2c_wait()) return false;
  return (TWSR & 0xF8) == 0x28;
}
static uint8_t i2c_read(bool last) {
  TWCR = _BV(TWINT) | _BV(TWEN) | (last ? 0 : _BV(TWEA));
  i2c_wait();
  return TWDR;
}
static void i2c_stop(void) {
  TWCR = _BV(TWINT) | _BV(TWSTO) | _BV(TWEN);
  uint16_t t = 0;
  while ((TWCR & _BV(TWSTO)) && ++t) ;
}

// ---- 軽量 OLED 表示 ----
static void oled_beginRaw(uint8_t px, uint8_t row) {
  i2c_start(OLED_ADDR, false);
  i2c_write(0x00);
  i2c_write(0xB0 + row);
  i2c_write(0x10 | (px >> 4));
  i2c_write(px & 0x0F);
  i2c_stop();
  i2c_start(OLED_ADDR, false);
  i2c_write(0x40);
}
static void oled_clear(void) {
  for (uint8_t r = 0; r < OLED_ROWMAX; r++) {
    oled_beginRaw(0, r);
    for (uint8_t i = 0; i < 132; i++) i2c_write(0x00);
    i2c_stop();
  }
}
static void oled_init(void) {
  static const uint8_t PROGMEM seq[] = {
    0xAE, 0x81, 0x60, 0x40,
#if OLED_DISPLAY == 0
    0xA0, 0xC0,
#else
    0xA1, 0xC8,
#endif
    0xA8, OLED_HEIGHT - 1, 0xDA, OLED_COMPINS, 0xD3, 0x00, 0xD5, 0x80,
#if OLED_SH1106
    0xAD, 0x8B, 0xD9, 0x22, 0xDB, 0x35,
#else
    0x20, 0x02, 0x8D, 0x14, 0xD9, 0xF1, 0xDB, 0x40, 0x2E,
#endif
    0xA4, 0xA6
  };
  i2c_start(OLED_ADDR, false);
  i2c_write(0x00);
  for (uint8_t i = 0; i < sizeof(seq); i++) i2c_write(pgm_read_byte(&seq[i]));
  i2c_stop();
  oled_clear();
  i2c_start(OLED_ADDR, false);
  i2c_write(0x00);
  i2c_write(0xAF);
  i2c_stop();
}
static void oled_printLine(uint8_t row, const char *s) {
  if (row >= OLED_ROWMAX) return;
  oled_beginRaw(2, row);
  for (uint8_t x = 0; x < OLED_COLMAX; x++) {
    uint8_t c = *s ? (uint8_t)*s++ : ' ';
    if (c >= 'a' && c <= 'z') c -= 32;
    if (c <= ' ' || c > '_') {
      for (uint8_t i = 0; i < 6; i++) i2c_write(0x00);
    } else {
      const uint8_t *g = &FONT5X7[(c - 0x20) * 5];
      for (uint8_t i = 0; i < 5; i++) i2c_write(pgm_read_byte(g + i));
      i2c_write(0x00);
    }
  }
  i2c_stop();
}

static void oled_progress(uint8_t row, const char *prefix, uint16_t done, uint16_t total) {
  char buf[22];
  uint8_t pct = (uint8_t)((uint32_t)done * 100UL / total);
  snprintf(buf, sizeof(buf), "%s %3u%%", prefix, pct);
  oled_printLine(row, buf);
}

// ---- 24LC256 書き込み & ベリファイ ----
static bool eeprom_setAddr(uint16_t addr) {
  if (!i2c_start(EEPROM_ADDR, false)) return false;
  i2c_write((uint8_t)(addr >> 8));
  i2c_write((uint8_t)(addr & 0xFF));
  return true;
}

static bool eeprom_writeAll(void) {
  uint16_t addr = 0;
  uint8_t step = 0;
  while (addr < PAYLOAD_LEN) {
    uint16_t chunk = EEPROM_PAGE - (addr % EEPROM_PAGE);
    if (chunk > PAYLOAD_LEN - addr) chunk = PAYLOAD_LEN - addr;
    if (!eeprom_setAddr(addr)) { i2c_stop(); return false; }
    for (uint16_t i = 0; i < chunk; i++) {
      i2c_write(pgm_read_byte(&PAYLOAD_DATA[addr + i]));
    }
    i2c_stop();
    // ACK ポーリングでページ書き込み完了待ち (最大約 15ms)
    bool ack = false;
    for (uint8_t t = 0; t < 150; t++) {
      ack = i2c_start(EEPROM_ADDR, false);
      i2c_stop();
      if (ack) break;
      delayMicroseconds(100);
    }
    if (!ack) return false;
    addr += chunk;
    if ((++step & 0x0F) == 0 || addr == PAYLOAD_LEN) {
      oled_progress(2, "WRITE :", addr, PAYLOAD_LEN);
    }
  }
  return true;
}

static bool eeprom_verifyAll(uint16_t *errAddr) {
  if (!eeprom_setAddr(0) || !i2c_start(EEPROM_ADDR, true)) {
    i2c_stop();
    *errAddr = 0;
    return false;
  }
  for (uint16_t addr = 0; addr < PAYLOAD_LEN; addr++) {
    bool endChunk = (((addr + 1) & 0x01FF) == 0) || (addr + 1 == PAYLOAD_LEN);
    uint8_t got = i2c_read(endChunk);
    uint8_t exp = pgm_read_byte(&PAYLOAD_DATA[addr]);
    if (got != exp) {
      i2c_stop();
      *errAddr = addr;
      return false;
    }
    if (endChunk) {
      // NACK 応答後にバスを一旦閉じて OLED 進捗を更新し、次チャンクのアドレスを再設定
      i2c_stop();
      oled_progress(2, "VERIFY:", addr + 1, PAYLOAD_LEN);
      if (addr + 1 < PAYLOAD_LEN) {
        if (!eeprom_setAddr(addr + 1) || !i2c_start(EEPROM_ADDR, true)) {
          i2c_stop();
          *errAddr = addr + 1;
          return false;
        }
      }
    }
  }
  i2c_stop();
  return true;
}

void setup() {
  DDRB |= _BV(PB5);
  PORTB &= ~_BV(PB5); // D13 LED OFF
  i2c_init();
  oled_init();

  oled_printLine(0, "24LC256 GAME LOADER");
  char info[22];
  snprintf(info, sizeof(info), "FILES:%u (%uB)", (unsigned)${filesInfo.files.length}, (unsigned)PAYLOAD_LEN);
  oled_printLine(1, info);

  // 24LC256 接続確認
  bool present = i2c_start(EEPROM_ADDR, false);
  i2c_stop();
  if (!present) {
    oled_printLine(2, "ERR: NO 24LC256(0X50)");
    oled_printLine(3, "CHECK SDA/SCL WIRE!");
    return;
  }

  if (!eeprom_writeAll()) {
    oled_printLine(2, "ERR: EEPROM WRITE!");
    return;
  }

  uint16_t badAddr = 0;
  if (!eeprom_verifyAll(&badAddr)) {
    snprintf(info, sizeof(info), "VERIFY NG @%u", (unsigned)badAddr);
    oled_printLine(2, info);
    return;
  }

  oled_printLine(2, "WRITE & VERIFY OK!!");
  oled_printLine(3, "FLASH BASIC HEX NOW");
#if OLED_HEIGHT == 64
  oled_printLine(5, "AFTER FLASHING BASIC:");
  oled_printLine(6, "TYPE: DIR");
  oled_printLine(7, "LOAD \\"${filesInfo.files[0] ? filesInfo.files[0].name : 'game'}\\" -> RUN");
#endif
}

void loop() {
  // 完了後は再書き込みせず待機
  delay(1000);
}
`;
    }
  }

  global.ArduinoBasicSim = global.ArduinoBasicSim || {};
  global.ArduinoBasicSim.EepromManager = EepromManager;
  global.ArduinoBasicSim.EEPROM_CONSTS = {
    INTERNAL_EEPROM_SIZE,
    INTERNAL_PROG_MAX,
    EXTERNAL_EEPROM_SIZE,
    MAGIC_AUTORUN_NUMBER
  };
})(typeof window !== 'undefined' ? window : globalThis);

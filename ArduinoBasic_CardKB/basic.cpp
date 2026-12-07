/* ---------------------------------------------------------------------------
   Basic Interpreter (In-Place P-CODE Engine for ATmega328P)
   Original Author: Robin Edwards 2014
   ---------------------------------------------------------------------------
   ZX81 / ZX Spectrum の Sinclair BASIC を手本にした BASIC インタプリタ。

   仕様メモ
    - 数値は行番号を除きすべて float（32bit 浮動小数点）で扱う
    - 1 行に ':' で区切って複数の文を書ける
    - LET は省略可能（例: LET a = 6: b = 7）
    - IF 条件 THEN 文  のほか、IF 条件 THEN 行番号（GOTO 省略形）にも対応
    - MOD は剰余演算子。両辺を整数に丸めてから計算する（例: 5 MOD 2 = 1）
    - CONT は STOP の位置から実行を再開する（エラー停止からは再開できない）
    - 配列は何次元でもよく、名前は 1 文字に限らない
    - DIM a(10) と LET a = 5 の 'a' は別物（配列と単純変数）
    - DIM a$(5,5) は任意長の文字列 25 個の配列になる
    - LEN などの関数は括弧が必要（例: LEN(a$)）
    - 文字列関数は LEFT$, MID$, RIGHT$
    - RND は引数なし（RND() ではなく RND）
    - PRINT AT x,y ... の代わりに POSITION x,y : PRINT ... を使う
    - LIST は開始・終了行を指定できる（例: LIST 1,100 / LIST 50）
    - INKEY$ は最後に押されたキー（なければ空文字列）を返し、保持を消す
    - LOAD / SAVE は内蔵 EEPROM（1KB）へ保存。SAVE+ で起動時に自動実行。
      SAVE "名前" のようにファイル名を付けると外付け EEPROM へ保存する。
    - DIR / DELETE "名前" で外付け EEPROM のファイル一覧・削除
    - PINMODE <pin>,<mode> / PIN <pin>,<state> / PINREAD(pin) / ANALOGRD(pin)
      （basic.h で GPIO=1 の場合のみ）
   ---------------------------------------------------------------------------
*/

/*
    @file basic.cpp
    @brief CardKB + I2C OLED(128x32 / 128x64) 向けに最適化した Arduino BASIC
    参考元: https://github.com/robinhedwards/ArduinoBASIC

    @author Kei Takagi
    @date 2020.03.06

    Copyright (c) 2019 Kei Takagi
*/

/* ---------------------------------------------------------------------------
   ATmega328P 向け P-CODE（中間コード事前リンク + レジスタ評価 VM）の設計
   ---------------------------------------------------------------------------
   ATmega328P は RAM が 2KB（BASIC 領域 1280B）しかないため、ソース用トークンとは
   別に逆ポーランド記法（RPN）の P-CODE バッファを持つとプログラム領域が半減し、
   逆に RPN のみを保持すると LIST 表示用の逆コンパイラでフラッシュと作業 RAM を
   圧迫する。そこで「その場（In-Place）で事前リンクする P-CODE 方式」と「計算
   スタックを介さない CPU レジスタ直接評価」を組み合わせている。

    1. 変数スロット事前リンク（PCODE_VAR_BASE: 0x80 | slot）
       RUN 開始時にプログラム全体を 1 回走査し、単純数値変数に固定長の数値スロット
       （1 個 8 バイト、最大 63 個）を割り当て、トークン種別バイトを 0x80|slot に
       書き換える。実行時は線形探索や文字列比較を一切行わず、O(1) で値へ直接
       アクセスする。変数名自体は残るため LIST 表示もそのまま行える。
    2. 分岐先アドレス事前リンク（PCODE_LINE_ADDR）
       GOTO / GOSUB / IF...THEN の直後にある定数行番号を、RUN 開始時に分岐先行の
       mem[] オフセット（2 バイト）へ書き換える。ループ内の分岐で行検索や式評価が
       一切不要になる。
    3. FOR ループ専用フレームの再利用
       スロット変数の FOR ループ制御情報（STEP / TO / 戻り先オフセット）は固定長の
       FOR フレーム（12 バイト）に保持し、外側ループから再突入した際もメモリの
       削除・移動（memmove）なしでその場で再利用する。
    4. 数値式の CPU レジスタ評価（ゼロ・スタック・トラフィック）
       数値式の評価結果を mem[] 上の計算スタックに積まず、C の float 引数・戻り値
       （AVR の汎用レジスタ群）で直接受け渡す。mem[] の計算スタックは文字列演算と
       配列添字のみに使用する。
    5. 遅延トークン読み取り（nextTok の最小化）
       1 トークン進める処理を 1 バイト読み取りのみにし、数値・文字列・識別子の
       後続データは実際に使う箇所でのみ読み取る。
    6. 透過的なアンリンク（EEPROM 完全互換）
       行編集時や SAVE 時には P-CODE 命令を元の標準トークンへ自動復元するため、
       内蔵・外付け EEPROM の保存形式は従来と互換性を保つ。
   --------------------------------------------------------------------------- */

#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <math.h>
#include <avr/pgmspace.h>
#ifdef __AVR__
#include <avr/io.h>
#endif

#include "basic.h"
#include "host.h"

int sysPROGEND;                     // プログラム領域の終端
int sysSTACKSTART, sysSTACKEND;     // 計算スタックの開始（= GOSUB スタック終端）と終端
int sysVARSTART;                    // 動的変数テーブルの先頭（空き領域の終端）
static int sysFORSTART;             // FOR フレーム表の先頭（= 動的変数テーブルの終端）
static int sysSLOTSTART;            // 数値スロット表の先頭（= FOR フレーム表の終端）

/* **************************************************************************
   エラーメッセージ（PROGMEM に配置）
 * **************************************************************************/
static const char string_0[] PROGMEM = "OK";
static const char string_1[] PROGMEM = "Bad number";
static const char string_2[] PROGMEM = "Line too long";
static const char string_3[] PROGMEM = "Unexpected input";
static const char string_4[] PROGMEM = "Unterminated string";
static const char string_5[] PROGMEM = "Missing bracket";
static const char string_6[] PROGMEM = "Error in expr";
static const char string_7[] PROGMEM = "Numeric expr expected";
static const char string_8[] PROGMEM = "String expr expected";
static const char string_9[] PROGMEM = "Line number too big";
static const char string_10[] PROGMEM = "Out of memory";
static const char string_11[] PROGMEM = "Div by zero";
static const char string_12[] PROGMEM = "Variable not found";
static const char string_13[] PROGMEM = "Bad command";
static const char string_14[] PROGMEM = "Bad line number";
static const char string_15[] PROGMEM = "Break pressed";
static const char string_16[] PROGMEM = "NEXT without FOR";
static const char string_17[] PROGMEM = "STOP statement";
static const char string_18[] PROGMEM = "Missing THEN in IF";
static const char string_19[] PROGMEM = "RETURN without GOSUB";
static const char string_20[] PROGMEM = "Wrong array dims";
static const char string_21[] PROGMEM = "Bad array index";
static const char string_22[] PROGMEM = "Bad string index";
static const char string_23[] PROGMEM = "Error in VAL input";
static const char string_24[] PROGMEM = "Bad parameter";

const char* const errorTable[] PROGMEM = {
  string_0, string_1, string_2, string_3,
  string_4, string_5, string_6, string_7,
  string_8, string_9, string_10, string_11,
  string_12, string_13, string_14, string_15,
  string_16, string_17, string_18, string_19,
  string_20, string_21, string_22, string_23,
  string_24
};

/* **************************************************************************
   キーワード表・トークン属性表（PROGMEM に配置）
   トークン番号 8（"("）〜 72（"IMG"）の綴りを NUL 区切りで連結したもの。
 * **************************************************************************/
static const char keywords[] PROGMEM =
  "(\0)\0+\0-\0*\0/\0=\0>\0<\0<>\0>=\0<=\0:\0;\0,\0"
  "AND\0OR\0NOT\0PRINT\0LET\0LIST\0RUN\0GOTO\0REM\0STOP\0INPUT\0CONT\0IF\0THEN\0"
  "LEN\0VAL\0RND\0INT\0STR$\0FOR\0TO\0STEP\0NEXT\0MOD\0NEW\0GOSUB\0RETURN\0DIM\0"
  "LEFT$\0RIGHT$\0MID$\0CLS\0PAUSE\0POSITION\0PIN\0PINMODE\0INKEY$\0SAVE\0LOAD\0"
  "PINREAD\0ANALOGRD\0DIR\0DELETE\0SIN\0COS\0TAN\0EXP\0SQRT\0LOG\0IMG";

#define TKN_ARGS_NUM_MASK   0x03    // bit0-1: 関数の引数の数
#define TKN_RET_TYPE_STR    0x04    // bit2  : 戻り値が文字列
#define TKN_ARG1_TYPE_STR   0x08    // bit3-5: 各引数が文字列か
#define TKN_ARG2_TYPE_STR   0x10
#define TKN_ARG3_TYPE_STR   0x20
#define TKN_ARG_MASK        0x38
#define TKN_ARG_SHIFT       3
#define TKN_FMT_POST        0x40    // bit6  : LIST 表示で後ろに空白を入れる
#define TKN_FMT_PRE         0x80    // bit7  : LIST 表示で前に空白を入れる

#define P_  TKN_FMT_POST
#define PP  (TKN_FMT_PRE | TKN_FMT_POST)
#define S1  TKN_ARG1_TYPE_STR
#define RS  TKN_RET_TYPE_STR

// 添字は (トークン番号 - FIRST_NON_ALPHA_TOKEN)
static const uint8_t tokenFormat[] PROGMEM = {
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, P_, 0, 0,     // ( ) + - * / = > < <> >= <= : ; ,
  PP, PP, P_, P_, P_, P_, P_, P_, P_, P_, P_, P_, P_, PP,   // AND OR NOT PRINT LET LIST RUN GOTO REM STOP INPUT CONT IF THEN
  1 | S1, 1 | S1, 0, 1, 1 | RS,                     // LEN VAL RND INT STR$
  P_, PP, PP, P_, PP, P_, P_, P_, P_,               // FOR TO STEP NEXT MOD NEW GOSUB RETURN DIM
  2 | S1 | RS, 2 | S1 | RS, 3 | S1 | RS,            // LEFT$ RIGHT$ MID$
  P_, P_, P_, P_, P_, 0, P_, P_,                    // CLS PAUSE POSITION PIN PINMODE INKEY$ SAVE LOAD
  1, 1, P_, P_,                                     // PINREAD ANALOGRD DIR DELETE
  1, 1, 1, 1, 1, 1,                                 // SIN COS TAN EXP SQRT LOG
  P_                                                // IMG
};

// 指定トークン番号に対応する PROGMEM 上のキーワード文字列を返す
static const char *keywordPtr(uint8_t tok) {
  const char *p = keywords;
  for (uint8_t i = FIRST_NON_ALPHA_TOKEN; i < tok; i++)
    p += strlen_P(p) + 1;
  return p;
}

/* **************************************************************************
   メモリアクセス補助（非整列アドレスでも安全かつ高速に読み書きする）
 * **************************************************************************/
static inline uint16_t rd16(const uint8_t *p) { uint16_t v; memcpy(&v, p, 2); return v; }
static inline void     wr16(uint8_t *p, uint16_t v) { memcpy(p, &v, 2); }
static inline float    rdf(const uint8_t *p) { float v; memcpy(&v, p, 4); return v; }
static inline void     wrf(uint8_t *p, float v) { memcpy(p, &v, 4); }

// 深い括弧入れ子によるハードウェアスタック溢れを防止するチェック
#ifdef __AVR__
extern char __heap_start;
#define STACK_OK()  (SP > (uint16_t)&__heap_start + 128)
#else
#define STACK_OK()  (true)
#endif

/* **************************************************************************
   実行状態・P-CODE 管理変数
 * **************************************************************************/
#define DIRECT_LINE_OFF     0xFFFFU     // ダイレクトモード（入力バッファ実行中）を表す行オフセット

static bool     executeMode;            // false = 構文・型チェックのみ, true = 実行
uint16_t        lineNumber;             // 実行中の行番号（0 = ダイレクトモード）
static uint8_t *curLine;                // 実行中の行の先頭（NULL = 入力バッファ）
static uint8_t *activeInputBuf;         // ダイレクトモードのトークンバッファ先頭
static bool     jumped;                 // 文の実行で制御が移動した
static bool     endRun;                 // プログラム終了要求（終端到達 / NEW / LOAD）
static bool     noSep;                  // 次の文の前に ':' が不要（IF ... THEN の直後）
static uint16_t stopLineOff = DIRECT_LINE_OFF; // CONT の再開行（DIRECT_LINE_OFF = 無効）
static uint16_t stopTokOff;             // CONT の再開トークンオフセット

static bool     tokensLinked;           // mem[] 内のトークンが P-CODE リンク済みか
static uint8_t  numSlots;               // 確保済みの数値変数スロット数（0〜63）
static uint8_t  numForFrames;           // 確保済みの FOR フレーム数

// 数値変数スロット（8 バイト固定）の定義
//   [0..3] float    val     : 現在の数値
//   [4..5] uint16_t nameOff : mem[] 内の変数名へのオフセット
//   [6]    uint8_t  nameLen : 変数名のバイト数（1〜8）
//   [7]    uint8_t  flags   : bit0=初期化済, bit1=FOR有効, bit2..7=FORフレーム番号(1〜63)
#define SLOT_SIZE           8
#define MAX_NUM_SLOTS       63
#define SLOT_INIT           0x01
#define SLOT_FOR_ACTIVE     0x02

// FOR ループ制御フレーム（12 バイト固定）の定義
//   [0..3]  float    step    : 増分（STEP）
//   [4..7]  float    end     : 終値（TO）
//   [8..9]  uint16_t lineOff : ループ先頭行のオフセット（DIRECT_LINE_OFF なら入力バッファ）
//   [10..11]uint16_t tokOff  : ループ先頭トークンのオフセット
#define FOR_FRAME_SIZE      12

static inline uint8_t *slotPtr(uint8_t slot) {
  return &mem[MEMORY_SIZE - (int)(slot + 1) * SLOT_SIZE];
}

static inline uint8_t *forFramePtr(uint8_t forIdx) {
  return &mem[sysSLOTSTART - (int)forIdx * FOR_FRAME_SIZE];
}

static void clearRunState();
static void prepareForEdit();
static void unlinkTokens();
static void compilePCode();

/* **************************************************************************
   プログラム領域の操作・LIST 表示
   各行の構造: [行全体のバイト長 1B][行番号 2B][トークン列 ... TOKEN_EOL]
 * **************************************************************************/
static void printTokens(uint8_t *p) {
  bool modeREM = false;
  while (*p != TOKEN_EOL) {
    uint8_t t = *p++;
    if (t == TOKEN_IDENT || IS_PCODE_VAR(t)) {
      do host_outputChar(*p & 0x7F); while (!(*p++ & 0x80));
      continue;
    }
    switch (t) {
      case TOKEN_NUMBER:
        host_outputFloat(rdf(p));
        p += 4;
        break;
      case TOKEN_INTEGER: {
          int32_t v;
          char buf[12];
          memcpy(&v, p, 4);
          host_outputString(ltoa(v, buf, 10));
          p += 4;
        }
        break;
      case TOKEN_BYTE:
        host_outputInt(*p++);
        break;
      case TOKEN_WORD:
        host_outputInt(rd16(p));
        p += 2;
        break;
      case PCODE_LINE_ADDR:
        // リンク済み分岐先オフセットから、対象行の行番号を読み出して表示する
        host_outputInt(rd16(&mem[rd16(p)] + 1));
        p += 2;
        break;
      case TOKEN_STRING:
        if (modeREM) {
          host_outputString((char *)p);
          p += 1 + strlen((char *)p);
        } else {
          host_outputChar('"');
          while (*p) {
            if (*p == '"') host_outputChar('"');    // 文字列内の " は "" として表示
            host_outputChar(*p++);
          }
          host_outputChar('"');
          p++;
        }
        break;
      default: {
          uint8_t fmt = pgm_read_byte(&tokenFormat[t - FIRST_NON_ALPHA_TOKEN]);
          if (fmt & TKN_FMT_PRE) host_outputChar(' ');
          host_outputProgMemString(keywordPtr(t));
          if (fmt & TKN_FMT_POST) host_outputChar(' ');
          if (t == TOKEN_REM) modeREM = true;
        }
        break;
    }
  }
}

static void listProg(uint16_t first, uint16_t last) {
  uint8_t *p = &mem[0];
  while (p < &mem[sysPROGEND]) {
    uint16_t lineNum = rd16(p + 1);
    if ((!first || lineNum >= first) && (!last || lineNum <= last)) {
      host_outputInt(lineNum);
      host_outputChar(' ');
      printTokens(p + 3);
      host_newLine();
    }
    p += *p;
  }
}

// start 位置から後方へ探し、行番号が target 以上の最初の行を返す（なければ終端）
static uint8_t *findProgLine(uint16_t target, uint8_t *start) {
  uint8_t *p = start;
  uint8_t *end = &mem[sysPROGEND];
  while (p < end && rd16(p + 1) < target)
    p += *p;
  return p;
}

// 行入力中の ↑↓ キー（行の呼び出し）用に、行番号 n の前後のプログラム行を探す。
//   dir < 0 : n より小さい最大の行（inclusive なら n 以下）。n == 0 なら最終行
//   dir > 0 : n より大きい最小の行（inclusive なら n 以上）。n == 0 なら先頭行
// 見つからなければ 0 を返す。
uint16_t findEditLine(uint16_t n, int8_t dir, bool inclusive) {
  uint16_t found = 0;
  for (uint8_t *p = &mem[0]; p < &mem[sysPROGEND]; p += *p) {
    uint16_t num = rd16(p + 1);
    if (dir > 0) {
      if (num > n || (inclusive && num == n)) return num;
    } else {
      if (n && (num > n || (!inclusive && num == n))) break;
      found = num;
    }
  }
  return found;
}

// 指定行を LIST と同じ書式（「行番号 文」）で 1 行だけ出力する（改行なし）
void printProgLine(uint16_t lineNum) {
  uint8_t *p = findProgLine(lineNum, &mem[0]);
  if (p < &mem[sysPROGEND] && rd16(p + 1) == lineNum) {
    host_outputInt(lineNum);
    host_outputChar(' ');
    printTokens(p + 3);
  }
}

// プログラム行の追加・置換・削除。メモリ不足なら 0 を返す
static int doProgLine(uint16_t lineNum, uint8_t *tokenPtr, int tokensLength) {
  // プログラム領域を書き換える前に P-CODE リンクとスロットを通常形式へ戻す
  prepareForEdit();

  uint8_t *p = findProgLine(lineNum, &mem[0]);
  uint16_t foundLine = 0;
  if (p < &mem[sysPROGEND])
    foundLine = rd16(p + 1);
  // 同じ行番号が既にあれば削除する
  if (foundLine == lineNum) {
    uint8_t lineLen = *p;
    sysPROGEND -= lineLen;
    memmove(p, p + lineLen, &mem[sysPROGEND] - p);
    foundLine = (p < &mem[sysPROGEND]) ? 1 : 0;
  }
  // 行番号のみの入力なら削除だけで終了
  if (*tokenPtr == TOKEN_EOL) {
    clearRunState();
    return 1;
  }
  int bytesNeeded = 3 + tokensLength;
  if (bytesNeeded > 255 || sysPROGEND + bytesNeeded > sysVARSTART) {
    clearRunState();
    return 0;
  }
  // tokenPtr が mem[] の空き領域下端にある場合、プログラム拡張の memmove で上書きされないよう上端へ退避する
  if (tokenPtr >= &mem[sysPROGEND] && tokenPtr < &mem[sysPROGEND + bytesNeeded]) {
    uint8_t *tmp = &mem[sysVARSTART - tokensLength];
    memmove(tmp, tokenPtr, tokensLength);
    tokenPtr = tmp;
  }
  if (foundLine)
    memmove(p + bytesNeeded, p, &mem[sysPROGEND] - p);
  *p = (uint8_t)bytesNeeded;
  wr16(p + 1, lineNum);
  memcpy(p + 3, tokenPtr, tokensLength);
  sysPROGEND += bytesNeeded;
  clearRunState();                          // 更新後の sysPROGEND に計算スタック先頭を合わせる
  return 1;
}

/* **************************************************************************
   計算スタック（文字列・配列添字専用）
   数値式は CPU レジスタ上で直接評価するため、ここには積まない。
 * **************************************************************************/
static bool stackPushNum(float val) {
  if (sysSTACKEND + 4 > sysVARSTART) return false;
  wrf(&mem[sysSTACKEND], val);
  sysSTACKEND += 4;
  return true;
}

static float stackPopNum() {
  sysSTACKEND -= 4;
  return rdf(&mem[sysSTACKEND]);
}

static bool stackPushStr(const char *str) {
  int len = 1 + (int)strlen(str);
  if (sysSTACKEND + len + 2 > sysVARSTART) return false;
  uint8_t *p = &mem[sysSTACKEND];
  memmove(p, str, len);
  wr16(p + len, (uint16_t)len);
  sysSTACKEND += len + 2;
  return true;
}

static char *stackGetStr() {
  uint8_t *p = &mem[sysSTACKEND];
  return (char *)(p - rd16(p - 2) - 2);
}

static char *stackPopStr() {
  sysSTACKEND -= rd16(&mem[sysSTACKEND - 2]) + 2;
  return (char *)&mem[sysSTACKEND];
}

// スタック上の 2 つの文字列を連結する
static void stackAdd2Strs() {
  int str2len = rd16(&mem[sysSTACKEND - 2]);
  sysSTACKEND -= str2len + 2;
  char *str2 = (char *)&mem[sysSTACKEND];
  int str1len = rd16(&mem[sysSTACKEND - 2]);
  sysSTACKEND -= str1len + 2;
  uint8_t *p = &mem[sysSTACKEND];
  memmove(p + str1len - 1, str2, str2len);
  int newLen = str1len + str2len - 1;
  wr16(p + newLen, (uint16_t)newLen);
  sysSTACKEND += newLen + 2;
}

// mode 0 = LEFT$, 1 = RIGHT$
static void stackLeftOrRightStr(int len, int mode) {
  int slen = rd16(&mem[sysSTACKEND - 2]);
  len++;                                // NUL 終端分を含める
  if (len > slen) len = slen;
  if (len == slen) return;
  sysSTACKEND -= slen + 2;
  uint8_t *p = &mem[sysSTACKEND];
  if (mode == 0)
    p[len - 1] = 0;
  else
    memmove(p, p + slen - len, len);
  wr16(p + len, (uint16_t)len);
  sysSTACKEND += len + 2;
}

static void stackMidStr(int start, int len) {
  int slen = rd16(&mem[sysSTACKEND - 2]);
  len++;
  if (start > slen) start = slen;
  start--;                              // BASIC の文字列位置は 1 始まり
  if (start + len > slen) len = slen - start;
  if (len == slen) return;
  sysSTACKEND -= slen + 2;
  uint8_t *p = &mem[sysSTACKEND];
  memmove(p, p + start, len - 1);
  p[len - 1] = 0;
  wr16(p + len, (uint16_t)len);
  sysSTACKEND += len + 2;
}

/* **************************************************************************
   変数管理（固定長数値スロット表 + 動的変数テーブル）
 * **************************************************************************/
#define VAR_TYPE_NUM        0x01
#define VAR_TYPE_FORNEXT    0x02
#define VAR_TYPE_NUM_ARRAY  0x04
#define VAR_TYPE_STRING     0x08
#define VAR_TYPE_STR_ARRAY  0x10

#define DYN_FOR_SIZE        16      // val(4) + step(4) + end(4) + lineOff(2) + tokOff(2)

// 識別子名の比較（英字の大文字小文字を同一視。bit5 の違いを無視する）
static bool nameEq(const uint8_t *a, const uint8_t *b, uint8_t len) {
  while (len--) {
    if ((*a++ ^ *b++) & 0xDF) return false;
  }
  return true;
}

static uint8_t nameLength(const uint8_t *n) {
  uint8_t len = 1;
  while (!(*n++ & 0x80)) len++;
  return len;
}

// 数値スロット表から名前で検索する（ダイレクトモードや VAL 関数からの参照用）
static int8_t findNumSlot(const uint8_t *name, uint8_t len) {
  for (uint8_t i = 0; i < numSlots; i++) {
    uint8_t *s = slotPtr(i);
    if (s[6] == len && nameEq(&mem[rd16(s + 4)], name, len))
      return (int8_t)i;
  }
  return -1;
}

// スロット変数用の FOR フレームを確保（または既存フレームを再利用）して返す
static uint8_t *allocSlotForFrame(uint8_t *slot) {
  uint8_t idx = slot[7] >> 2;
  if (idx != 0) return forFramePtr(idx);            // 既に確保済みなら再利用（memmove 不要）
  if (sysVARSTART - FOR_FRAME_SIZE < sysSTACKEND) return NULL;
  // 動的変数領域（文字列・配列）がある場合のみ 12 バイト下へずらす
  memmove(&mem[sysVARSTART - FOR_FRAME_SIZE], &mem[sysVARSTART], sysFORSTART - sysVARSTART);
  sysVARSTART -= FOR_FRAME_SIZE;
  sysFORSTART -= FOR_FRAME_SIZE;
  idx = ++numForFrames;
  slot[7] = (slot[7] & 0x03) | (idx << 2);
  return forFramePtr(idx);
}

// 動的変数テーブル（sysVARSTART 〜 sysFORSTART）から検索する
static uint8_t *findVariable(const uint8_t *name, uint8_t len, uint8_t mask) {
  uint8_t *p = &mem[sysVARSTART];
  uint8_t *end = &mem[sysFORSTART];
  while (p < end) {
    if ((p[2] & mask) && nameEq(p + 3, name, len))
      return p;
    p += rd16(p);
  }
  return NULL;
}

static void deleteVariableAt(uint8_t *pos) {
  int len = rd16(pos);
  memmove(&mem[sysVARSTART] + len, &mem[sysVARSTART], pos - &mem[sysVARSTART]);
  sysVARSTART += len;
}

static uint8_t *newVariable(const uint8_t *name, uint8_t len, uint8_t type, int dataBytes) {
  int bytes = 3 + len + dataBytes;
  if (sysVARSTART - bytes < sysSTACKEND) return NULL;
  sysVARSTART -= bytes;
  uint8_t *p = &mem[sysVARSTART];
  wr16(p, (uint16_t)bytes);
  p[2] = type;
  memcpy(p + 3, name, len);
  return p + 3 + len;
}

static uint8_t *replaceVariable(const uint8_t *name, uint8_t len, uint8_t mask, uint8_t type, int dataBytes) {
  uint8_t *p = findVariable(name, len, mask);
  if (p != NULL) {
    if (sysVARSTART - (3 + len + dataBytes - (int)rd16(p)) < sysSTACKEND)
      return NULL;
    deleteVariableAt(p);
  }
  return newVariable(name, len, type, dataBytes);
}

// 名前指定での単純数値変数の書き込み（スロットにあればスロットを更新）
static bool storeNumVariable(const uint8_t *name, uint8_t len, float val) {
  int8_t s = findNumSlot(name, len);
  if (s >= 0) {
    uint8_t *sp = slotPtr((uint8_t)s);
    wrf(sp, val);
    sp[7] |= SLOT_INIT;
    return true;
  }
  uint8_t *p = findVariable(name, len, VAR_TYPE_NUM | VAR_TYPE_FORNEXT);
  uint8_t *d = p ? p + 3 + len : newVariable(name, len, VAR_TYPE_NUM, 4);
  if (!d) return false;
  wrf(d, val);
  return true;
}

static bool storeStrVariable(const uint8_t *name, uint8_t len, const char *val) {
  int vlen = (int)strlen(val) + 1;
  uint8_t *p = findVariable(name, len, VAR_TYPE_STRING);
  if (p != NULL) {
    int oldVlen = (int)rd16(p) - (3 + len);
    // 同じ長さ以下（余剰 8B 未満）なら変数領域の移動なしにその場で上書きする
    if (vlen <= oldVlen && oldVlen - vlen < 8) {
      memcpy(p + 3 + len, val, vlen);
      return true;
    }
  }
  uint8_t *d = replaceVariable(name, len, VAR_TYPE_STRING, VAR_TYPE_STRING, vlen);
  if (!d) return false;
  memcpy(d, val, vlen);
  return true;
}

// 動的 FOR 変数の作成（ダイレクトモードの FOR ループ等で使用）
static bool storeDynForVariable(const uint8_t *name, uint8_t len, float start, float step, float end,
                                uint16_t lineOff, uint16_t tokOff) {
  uint8_t *d = replaceVariable(name, len, VAR_TYPE_NUM | VAR_TYPE_FORNEXT, VAR_TYPE_FORNEXT, DYN_FOR_SIZE);
  if (!d) return false;
  wrf(d, start);
  wrf(d + 4, step);
  wrf(d + 8, end);
  wr16(d + 12, lineOff);
  wr16(d + 14, tokOff);
  return true;
}

// 配列の作成（計算スタック上に各次元の要素数と次元数が積まれている）
static int createArray(const uint8_t *name, uint8_t len, bool isString) {
  int numDims = (int)stackPopNum();
  int dimsTop = sysSTACKEND;
  long numElements = 1;
  for (int i = 0; i < numDims; i++) {
    int dim = (int)rdf(&mem[dimsTop - 4 * (i + 1)]);
    if (dim < 1) return ERROR_BAD_PARAMETER;
    numElements *= dim;
    if (numElements > MEMORY_SIZE) return ERROR_OUT_OF_MEMORY;
  }
  int elemSize = isString ? 1 : 4;
  uint8_t type = isString ? VAR_TYPE_STR_ARRAY : VAR_TYPE_NUM_ARRAY;
  uint8_t *p = replaceVariable(name, len, type, type, 2 + 2 * numDims + elemSize * (int)numElements);
  if (!p) return ERROR_OUT_OF_MEMORY;
  wr16(p, (uint16_t)numDims);
  p += 2;
  for (int i = 0; i < numDims; i++) {
    wr16(p, (uint16_t)rdf(&mem[dimsTop - 4 * (i + 1)]));
    p += 2;
  }
  memset(p, 0, elemSize * (int)numElements);
  sysSTACKEND = dimsTop - 4 * numDims;
  return ERROR_NONE;
}

// 計算スタック上の添字（または 1 次元高速パスの fastIdx）から配列要素の通し番号を求める
#define FAST_IDX_NONE   (-32768)

static int getArrayElemOffset(uint8_t **p, int *pOffset, int fastIdx) {
  int numArrayDims = rd16(*p);
  *p += 2;
  if (fastIdx != FAST_IDX_NONE) {
    if (numArrayDims != 1) return ERROR_WRONG_ARRAY_DIMENSIONS;
    int arrayDim = rd16(*p);
    *p += 2;
    if (fastIdx < 1 || fastIdx > arrayDim)
      return ERROR_ARRAY_SUBSCRIPT_OUT_RANGE;
    *pOffset = fastIdx - 1;
    return ERROR_NONE;
  }
  int numDimsGiven = (int)stackPopNum();
  if (numArrayDims != numDimsGiven)
    return ERROR_WRONG_ARRAY_DIMENSIONS;
  int offset = 0;
  int base = 1;
  for (int i = 0; i < numArrayDims; i++) {
    int index = (int)stackPopNum();
    int arrayDim = rd16(*p);
    *p += 2;
    if (index < 1 || index > arrayDim)
      return ERROR_ARRAY_SUBSCRIPT_OUT_RANGE;
    offset += base * (index - 1);
    base *= arrayDim;
  }
  *pOffset = offset;
  return ERROR_NONE;
}

static uint8_t *skipStrElems(uint8_t *p, int offset) {
  while (offset) {
    if (*p++ == 0) offset--;
  }
  return p;
}

static int setNumArrayElem(const uint8_t *name, uint8_t len, float val, int fastIdx) {
  uint8_t *p = findVariable(name, len, VAR_TYPE_NUM_ARRAY);
  if (p == NULL) return ERROR_VARIABLE_NOT_FOUND;
  p += 3 + len;
  int offset;
  int ret = getArrayElemOffset(&p, &offset, fastIdx);
  if (ret) return ret;
  wrf(p + 4 * offset, val);
  return ERROR_NONE;
}

static int setStrArrayElem(const uint8_t *name, uint8_t len, int fastIdx) {
  int oldSTACKEND = sysSTACKEND;
  char *newValPtr = stackPopStr();
  int newValLen = (int)strlen(newValPtr);

  uint8_t *p1 = findVariable(name, len, VAR_TYPE_STR_ARRAY);
  if (p1 == NULL) return ERROR_VARIABLE_NOT_FOUND;
  uint8_t *p = p1 + 3 + len;
  int offset;
  int ret = getArrayElemOffset(&p, &offset, fastIdx);
  if (ret) return ret;
  p = skipStrElems(p, offset);

  int bytesNeeded = newValLen - (int)strlen((char *)p);
  if (sysVARSTART - bytesNeeded < oldSTACKEND)
    return ERROR_OUT_OF_MEMORY;
  wr16(p1, (uint16_t)(rd16(p1) + bytesNeeded));
  memmove(&mem[sysVARSTART - bytesNeeded], &mem[sysVARSTART], p - &mem[sysVARSTART]);
  strcpy((char *)(p - bytesNeeded), newValPtr);
  sysVARSTART -= bytesNeeded;
  return ERROR_NONE;
}

static float lookupNumArrayElem(const uint8_t *name, uint8_t len, int *error, int fastIdx) {
  uint8_t *p = findVariable(name, len, VAR_TYPE_NUM_ARRAY);
  if (p == NULL) {
    *error = ERROR_VARIABLE_NOT_FOUND;
    return 0.0f;
  }
  p += 3 + len;
  int offset;
  int ret = getArrayElemOffset(&p, &offset, fastIdx);
  if (ret) {
    *error = ret;
    return 0.0f;
  }
  return rdf(p + 4 * offset);
}

static char *lookupStrArrayElem(const uint8_t *name, uint8_t len, int *error, int fastIdx) {
  uint8_t *p = findVariable(name, len, VAR_TYPE_STR_ARRAY);
  if (p == NULL) {
    *error = ERROR_VARIABLE_NOT_FOUND;
    return NULL;
  }
  p += 3 + len;
  int offset;
  int ret = getArrayElemOffset(&p, &offset, fastIdx);
  if (ret) {
    *error = ret;
    return NULL;
  }
  return (char *)skipStrElems(p, offset);
}

/* **************************************************************************
   P-CODE リンカ / アンリンカ
 * **************************************************************************/
// トークン 1 個（命令バイト + 後続データ）の次の位置を返す共通補助関数
static uint8_t *nextTokenPtr(uint8_t *p) {
  uint8_t t = *p++;
  if (t == TOKEN_IDENT || IS_PCODE_VAR(t))
    return p + nameLength(p);
  if (t == TOKEN_BYTE) return p + 1;
  if (t == TOKEN_WORD || t == PCODE_LINE_ADDR) return p + 2;
  if (t == TOKEN_NUMBER || t == TOKEN_INTEGER) return p + 4;
  if (t == TOKEN_STRING) return p + strlen((char *)p) + 1;
  return p;
}

// プログラム領域内のトークン列を走査し、P-CODE 命令（変数スロット・行オフセット）を付与する
static __attribute__((noinline)) void linkTokensOnly() {
  uint8_t *line = &mem[0];
  uint8_t *progEnd = &mem[sysPROGEND];
  while (line < progEnd) {
    uint8_t *p = line + 3;
    uint8_t prev = 0;
    while (*p != TOKEN_EOL) {
      uint8_t t = *p;
      uint8_t *next = nextTokenPtr(p);
      if (t == TOKEN_IDENT) {
        uint8_t *name = p + 1;
        uint8_t len = (uint8_t)(next - name);
        bool isStr = ((name[len - 1] & 0x7F) == '$');
        // 単純数値変数（末尾 '$' でなく、直後が '(' の配列でもない）をスロットへリンク
        if (!isStr && *next != TOKEN_LBRACKET) {
          int8_t s = findNumSlot(name, len);
          if (s < 0 && numSlots < MAX_NUM_SLOTS && sysSLOTSTART - SLOT_SIZE >= sysPROGEND + 16) {
            s = (int8_t)numSlots++;
            sysSLOTSTART -= SLOT_SIZE;
            sysFORSTART = sysVARSTART = sysSLOTSTART;
            uint8_t *sp = slotPtr((uint8_t)s);
            wrf(sp, 0.0f);
            wr16(sp + 4, (uint16_t)(name - mem));
            sp[6] = len;
            sp[7] = 0;
          }
          if (s >= 0) *p = PCODE_VAR_BASE | (uint8_t)s;
        }
      }
      else if (t == TOKEN_WORD && (prev == TOKEN_GOTO || prev == TOKEN_GOSUB || prev == TOKEN_THEN)) {
        uint16_t target = rd16(p + 1);
        if ((*next == TOKEN_EOL || *next == TOKEN_CMD_SEP) && target > 0) {
          uint8_t *dest = findProgLine(target, &mem[0]);
          if (dest < progEnd && rd16(dest + 1) == target) {
            *p = PCODE_LINE_ADDR;
            wr16(p + 1, (uint16_t)(dest - mem));
          }
        }
      }
      prev = t;
      p = next;
    }
    line += *line;
  }
  tokensLinked = true;
}

// RUN 開始時の P-CODE コンパイル（既にリンク済みならスロット値の初期化のみ行う）
static void compilePCode() {
  if (tokensLinked) {
    sysVARSTART = sysFORSTART = sysSLOTSTART;
    numForFrames = 0;
    for (uint8_t i = 0; i < numSlots; i++)
      slotPtr(i)[7] = 0;
    return;
  }
  numSlots = 0;
  numForFrames = 0;
  sysSLOTSTART = sysFORSTART = sysVARSTART = MEMORY_SIZE;
  linkTokensOnly();
}

// P-CODE 命令を元の標準トークンへ戻す（変数テーブルの値は保持する。SAVE 時に使用）
static __attribute__((noinline)) void unlinkTokens() {
  if (!tokensLinked) return;
  uint8_t *line = &mem[0];
  uint8_t *progEnd = &mem[sysPROGEND];
  while (line < progEnd) {
    uint8_t *p = line + 3;
    while (*p != TOKEN_EOL) {
      uint8_t t = *p;
      uint8_t *next = nextTokenPtr(p);
      if (IS_PCODE_VAR(t)) {
        *p = TOKEN_IDENT;
      } else if (t == PCODE_LINE_ADDR) {
        *p = TOKEN_WORD;
        wr16(p + 1, rd16(&mem[rd16(p + 1)] + 1));
      }
      p = next;
    }
    line += *line;
  }
  tokensLinked = false;
}

// プログラム編集前の後始末：トークンを復元し、初期化済みスロット変数を通常の動的変数へ戻す
static __attribute__((noinline)) void prepareForEdit() {
  unlinkTokens();
  clearRunState();

  // FOR フレーム領域を解放する
  if (numForFrames > 0) {
    int freed = numForFrames * FOR_FRAME_SIZE;
    memmove(&mem[sysVARSTART + freed], &mem[sysVARSTART], sysFORSTART - sysVARSTART);
    sysVARSTART += freed;
    sysFORSTART += freed;
    numForFrames = 0;
  }

  // スロット変数を下位アドレス側のスロットから順に解放し、値があれば動的変数化する
  while (numSlots > 0) {
    uint8_t s = --numSlots;
    uint8_t *sp = slotPtr(s);               // sp == &mem[sysSLOTSTART]
    float val = rdf(sp);
    uint16_t nameOff = rd16(sp + 4);
    uint8_t len = sp[6];
    uint8_t flags = sp[7];
    uint8_t nameBuf[MAX_IDENT_LEN];
    memcpy(nameBuf, &mem[nameOff], len);

    // スロット 1 個（8B）を解放して動的変数領域を上へ詰める
    memmove(&mem[sysVARSTART + SLOT_SIZE], &mem[sysVARSTART], sysSLOTSTART - sysVARSTART);
    sysVARSTART += SLOT_SIZE;
    sysFORSTART += SLOT_SIZE;
    sysSLOTSTART += SLOT_SIZE;

    if (flags & SLOT_INIT) {
      uint8_t *d = newVariable(nameBuf, len, VAR_TYPE_NUM, 4);
      if (d) wrf(d, val);
    }
  }

  // 動的 FOR 変数があれば通常の数値変数へ降格する
  for (uint8_t *p = &mem[sysVARSTART]; p < &mem[sysFORSTART]; p += rd16(p)) {
    if (p[2] == VAR_TYPE_FORNEXT) p[2] = VAR_TYPE_NUM;
  }
}

/* **************************************************************************
   GOSUB スタック（1 エントリ 4 バイト: [行オフセット 2B][トークンオフセット 2B]）
 * **************************************************************************/
#define GOSUB_ENTRY_SIZE    4

static bool gosubStackPush(uint16_t lineOff, uint16_t tokOff) {
  if (sysSTACKEND + GOSUB_ENTRY_SIZE > sysVARSTART) return false;
  wr16(&mem[sysSTACKSTART], lineOff);
  wr16(&mem[sysSTACKSTART + 2], tokOff);
  sysSTACKSTART += GOSUB_ENTRY_SIZE;
  sysSTACKEND = sysSTACKSTART;
  return true;
}

static bool gosubStackPop(uint16_t *lineOff, uint16_t *tokOff) {
  if (sysSTACKSTART <= sysPROGEND) return false;
  sysSTACKSTART -= GOSUB_ENTRY_SIZE;
  sysSTACKEND = sysSTACKSTART;
  *lineOff = rd16(&mem[sysSTACKSTART]);
  *tokOff = rd16(&mem[sysSTACKSTART + 2]);
  return true;
}

/* **************************************************************************
   字句解析（ソース文字列 → 中間コード列）
 * **************************************************************************/
static uint8_t *tokenIn, *tokenOut;
static int tokenOutLeft;
static uint8_t lastEmittedToken;

static bool reserve(int n) {
  if (tokenOutLeft <= n) return false;
  tokenOutLeft -= n;
  return true;
}

// 1 トークン変換する。-1 = 行末, 0 = 成功, 正の値 = エラー番号
static int nextToken() {
  while (*tokenIn == ' ') tokenIn++;
  uint8_t c = *tokenIn;

  if (c == 0) {
    *tokenOut++ = TOKEN_EOL;
    tokenOutLeft--;
    return -1;
  }

  // 数値定数: [0-9.]+
  if (isdigit(c) || c == '.') {
    bool gotDecimal = false;
    char numStr[MAX_NUMBER_LEN + 1];
    uint8_t numLen = 0;
    uint32_t iv = 0;
    do {
      if (numLen == MAX_NUMBER_LEN) return ERROR_LEXER_BAD_NUM;
      if (*tokenIn == '.') {
        if (gotDecimal) return ERROR_LEXER_BAD_NUM;
        gotDecimal = true;
      } else {
        iv = iv * 10 + (*tokenIn - '0');
      }
      numStr[numLen++] = *tokenIn++;
    } while (isdigit(*tokenIn) || *tokenIn == '.');
    numStr[numLen] = 0;

    uint8_t emitted;
    if (!gotDecimal && numLen <= 9) {
      // GOTO / GOSUB / THEN 直後の行番号は P-CODE 置換用に 2 バイト幅（TOKEN_WORD）で出力する
      bool isJumpNum = (lastEmittedToken == TOKEN_GOTO ||
                        lastEmittedToken == TOKEN_GOSUB ||
                        lastEmittedToken == TOKEN_THEN);
      if (iv < 256 && !isJumpNum) {
        if (!reserve(2)) return ERROR_LEXER_TOO_LONG;
        *tokenOut++ = emitted = TOKEN_BYTE;
        *tokenOut++ = (uint8_t)iv;
      } else if (iv < 65536UL) {
        if (!reserve(3)) return ERROR_LEXER_TOO_LONG;
        *tokenOut++ = emitted = TOKEN_WORD;
        wr16(tokenOut, (uint16_t)iv);
        tokenOut += 2;
      } else {
        if (!reserve(5)) return ERROR_LEXER_TOO_LONG;
        int32_t lv = (int32_t)iv;
        *tokenOut++ = emitted = TOKEN_INTEGER;
        memcpy(tokenOut, &lv, 4);
        tokenOut += 4;
      }
    } else {
      if (!reserve(5)) return ERROR_LEXER_TOO_LONG;
      *tokenOut++ = emitted = TOKEN_NUMBER;
      wrf(tokenOut, host_strToFloat(numStr));
      tokenOut += 4;
    }
    lastEmittedToken = emitted;
    return 0;
  }

  // 識別子またはキーワード: [a-zA-Z][a-zA-Z0-9]*[$]
  if (isalpha(c)) {
    char identStr[MAX_IDENT_LEN + 1];
    uint8_t identLen = 0;
    identStr[identLen++] = *tokenIn++;
    while (isalnum(*tokenIn) || *tokenIn == '$') {
      if (identLen < MAX_IDENT_LEN)
        identStr[identLen++] = *tokenIn;
      tokenIn++;
    }
    identStr[identLen] = 0;

    // 予約語と一致するか調べる
    const char *kw = keywordPtr(FIRST_IDENT_TOKEN);
    for (uint8_t t = FIRST_IDENT_TOKEN; t <= LAST_IDENT_TOKEN; t++) {
      if (strcasecmp_P(identStr, kw) == 0) {
        if (!reserve(1)) return ERROR_LEXER_TOO_LONG;
        *tokenOut++ = lastEmittedToken = t;
        if (t == TOKEN_REM) {
          while (*tokenIn == ' ') tokenIn++;
          int n = (int)strlen((char *)tokenIn);
          if (!reserve(n + 2)) return ERROR_LEXER_TOO_LONG;
          *tokenOut++ = TOKEN_STRING;
          memcpy(tokenOut, tokenIn, n + 1);
          tokenOut += n + 1;
          tokenIn += n;
        }
        return 0;
      }
      kw += strlen_P(kw) + 1;
    }

    // 変数名（'$' は末尾のみ可）
    char *dollarPos = strchr(identStr, '$');
    if (dollarPos && dollarPos != &identStr[identLen - 1]) return ERROR_LEXER_UNEXPECTED_INPUT;
    if (!reserve(1 + identLen)) return ERROR_LEXER_TOO_LONG;
    *tokenOut++ = lastEmittedToken = TOKEN_IDENT;
    memcpy(tokenOut, identStr, identLen);
    tokenOut[identLen - 1] |= 0x80;
    tokenOut += identLen;
    return 0;
  }

  // 文字列リテラル: "..."（"" はエスケープされた " 1 文字）
  if (c == '"') {
    if (!reserve(1)) return ERROR_LEXER_TOO_LONG;
    *tokenOut++ = lastEmittedToken = TOKEN_STRING;
    tokenIn++;
    for (;;) {
      if (!*tokenIn) return ERROR_LEXER_UNTERMINATED_STRING;
      if (*tokenIn == '"') {
        if (tokenIn[1] != '"') break;
        tokenIn++;
      }
      if (!reserve(1)) return ERROR_LEXER_TOO_LONG;
      *tokenOut++ = *tokenIn++;
    }
    tokenIn++;
    if (!reserve(1)) return ERROR_LEXER_TOO_LONG;
    *tokenOut++ = 0;
    return 0;
  }

  // 演算子・区切り記号
  uint8_t t;
  switch (c) {
    case '(': t = TOKEN_LBRACKET; break;
    case ')': t = TOKEN_RBRACKET; break;
    case '+': t = TOKEN_PLUS; break;
    case '-': t = TOKEN_MINUS; break;
    case '*': t = TOKEN_MULT; break;
    case '/': t = TOKEN_DIV; break;
    case '=': t = TOKEN_EQUALS; break;
    case ':': t = TOKEN_CMD_SEP; break;
    case ';': t = TOKEN_SEMICOLON; break;
    case ',': t = TOKEN_COMMA; break;
    case '>':
      if (tokenIn[1] == '=') { t = TOKEN_GT_EQ; tokenIn++; }
      else t = TOKEN_GT;
      break;
    case '<':
      if (tokenIn[1] == '>') { t = TOKEN_NOT_EQ; tokenIn++; }
      else if (tokenIn[1] == '=') { t = TOKEN_LT_EQ; tokenIn++; }
      else t = TOKEN_LT;
      break;
    default:
      return ERROR_LEXER_UNEXPECTED_INPUT;
  }
  tokenIn++;
  if (!reserve(1)) return ERROR_LEXER_TOO_LONG;
  *tokenOut++ = lastEmittedToken = t;
  return 0;
}

static int lastTokenizedLen;

int tokenize(uint8_t *input, uint8_t *output, int outputSize) {
  tokenIn = input;
  tokenOut = output;
  tokenOutLeft = outputSize;
  lastEmittedToken = 0;
  int ret;
  while ((ret = nextToken()) == 0) ;
  if (ret > 0) return ret;
  lastTokenizedLen = (int)(tokenOut - output);
  return 0;
}

/* **************************************************************************
   P-CODE / トークン実行エンジン・レジスタ式評価器
 * **************************************************************************/
static uint8_t *tokenBuffer;                // 現在のトークンの後続データ位置
static uint8_t  curToken;                   // 現在のトークン（1バイト命令）

// 次の命令バイトを 1 つ読む（後続データは使う側で遅延読み取りする）
static inline void nextTok() {
  curToken = *tokenBuffer++;
}

// 識別子データを読み取り、次のトークンへ進める
static void readIdent(const uint8_t **name, uint8_t *len, bool *isStr) {
  const uint8_t *p = tokenBuffer;
  *name = p;
  while (!(*p++ & 0x80)) ;
  *len = (uint8_t)(p - *name);
  *isStr = ((p[-1] & 0x7F) == '$');
  tokenBuffer = (uint8_t *)p;
  nextTok();
}

// parseXXX の戻り値: 下位 12bit = エラー番号、上位 4bit = 式の型
#define ERROR_MASK      0x0FFF
#define TYPE_MASK       0xF000
#define TYPE_NUMBER     0x0000
#define TYPE_STRING     0x1000

#define IS_TYPE_NUM(x)  (((x) & TYPE_MASK) == TYPE_NUMBER)
#define IS_TYPE_STR(x)  (((x) & TYPE_MASK) == TYPE_STRING)

static int parseExpression(float *out);
static int parsePrimary(float *out);
static int expectNumber(float *out);

// 数値定数の読み取り（構文チェック時は浮動小数点変換を省略しポインタのみ進める）
static int parseNumberExpr(float *out) {
  switch (curToken) {
    case TOKEN_BYTE: {
        uint8_t b = *tokenBuffer++;
        if (executeMode) *out = (b == 0) ? 0.0f : (b == 1 ? 1.0f : (float)b);
        break;
      }
    case TOKEN_WORD: {
        uint16_t w = rd16(tokenBuffer);
        tokenBuffer += 2;
        if (executeMode) *out = (float)w;
        break;
      }
    case TOKEN_NUMBER:
      if (executeMode) *out = rdf(tokenBuffer);
      tokenBuffer += 4;
      break;
    default: { // TOKEN_INTEGER
        if (executeMode) {
          int32_t v;
          memcpy(&v, tokenBuffer, 4);
          *out = (float)v;
        }
        tokenBuffer += 4;
        break;
      }
  }
  nextTok();
  return TYPE_NUMBER;
}

// 配列添字 (x1,...,xn) を評価する。
// fastIdx != NULL かつ 1 次元配列なら計算スタックを使わず *fastIdx へ直接返す。
static int parseSubscriptExpr(int *fastIdx) {
  if (curToken != TOKEN_LBRACKET) return ERROR_EXPR_MISSING_BRACKET;
  nextTok();
  float idx0 = 0;
  int val = expectNumber(&idx0);
  if (val) return val;
  if (curToken == TOKEN_RBRACKET && fastIdx && idx0 > -32768.0f && idx0 <= 32767.0f) {
    nextTok();
    if (executeMode) *fastIdx = (int)idx0;
    return 0;
  }
  if (fastIdx) *fastIdx = FAST_IDX_NONE;
  if (executeMode && !stackPushNum(idx0))
    return ERROR_OUT_OF_MEMORY;
  int numDims = 1;
  while (curToken != TOKEN_RBRACKET) {
    if (curToken != TOKEN_COMMA) return ERROR_EXPR_MISSING_BRACKET;
    nextTok();
    numDims++;
    float idx = 0;
    val = expectNumber(&idx);
    if (val) return val;
    if (executeMode && !stackPushNum(idx))
      return ERROR_OUT_OF_MEMORY;
  }
  nextTok();
  if (executeMode && !stackPushNum((float)numDims))
    return ERROR_OUT_OF_MEMORY;
  return 0;
}

// 組み込み関数呼び出し（数値引数は C のローカル配列で受け取り計算スタックを使わない）
// ※parsePrimary() へのインライン展開を防ぎ、式評価ホットパスのスタック消費・レジスタ退避を抑える
static __attribute__((noinline)) int parseFnCallExpr(float *out) {
  uint8_t op = curToken;
  uint8_t fnSpec = pgm_read_byte(&tokenFormat[op - FIRST_NON_ALPHA_TOKEN]);
  nextTok();
  if (curToken != TOKEN_LBRACKET) return ERROR_EXPR_MISSING_BRACKET;
  nextTok();

  uint8_t reqdArgs = fnSpec & TKN_ARGS_NUM_MASK;
  uint8_t argTypes = (fnSpec & TKN_ARG_MASK) >> TKN_ARG_SHIFT;
  int ret = (fnSpec & TKN_RET_TYPE_STR) ? TYPE_STRING : TYPE_NUMBER;
  float argNums[3] = { 0.0f, 0.0f, 0.0f };

  for (uint8_t i = 0; i < reqdArgs; i++) {
    int val = parseExpression(&argNums[i]);
    if (val & ERROR_MASK) return val;
    if (!(argTypes & 1) && !IS_TYPE_NUM(val)) return ERROR_EXPR_EXPECTED_NUM;
    if ((argTypes & 1) && !IS_TYPE_STR(val)) return ERROR_EXPR_EXPECTED_STR;
    argTypes >>= 1;
    if (i + 1 < reqdArgs) {
      if (curToken != TOKEN_COMMA) return ERROR_UNEXPECTED_TOKEN;
      nextTok();
    }
  }

  if (executeMode) {
    int tmp;
    switch (op) {
      case TOKEN_INT:
        *out = floorf(argNums[0]);
        break;
      case TOKEN_STR: {
          char buf[16];
          if (!stackPushStr(host_floatToStr(argNums[0], buf)))
            return ERROR_OUT_OF_MEMORY;
        }
        break;
      case TOKEN_LEN:
        *out = (float)strlen(stackPopStr());
        break;
      case TOKEN_VAL: {
          // 文字列を計算スタック上で一時的に中間コード化し、再帰評価する
          uint8_t savedTok = curToken;
          uint8_t *savedBuf = tokenBuffer;
          int oldStackEnd = sysSTACKEND;
          int val = tokenize((uint8_t *)stackGetStr(), &mem[sysSTACKEND], sysVARSTART - sysSTACKEND);
          if (val) return (val == ERROR_LEXER_TOO_LONG) ? ERROR_OUT_OF_MEMORY : ERROR_IN_VAL_INPUT;
          tokenBuffer = &mem[sysSTACKEND];
          sysSTACKEND = (int)(tokenOut - &mem[0]);
          nextTok();
          float f = 0.0f;
          val = parseExpression(&f);
          if (val & ERROR_MASK) return (val == ERROR_OUT_OF_MEMORY) ? val : ERROR_IN_VAL_INPUT;
          if (!IS_TYPE_NUM(val)) return ERROR_EXPR_EXPECTED_NUM;
          sysSTACKEND = oldStackEnd;
          stackPopStr();
          *out = f;
          curToken = savedTok;
          tokenBuffer = savedBuf;
        }
        break;
      case TOKEN_LEFT:
      case TOKEN_RIGHT:
        tmp = (int)argNums[1];
        if (tmp < 0) return ERROR_STR_SUBSCRIPT_OUT_RANGE;
        stackLeftOrRightStr(tmp, op == TOKEN_RIGHT);
        break;
      case TOKEN_MID: {
          int start = (int)argNums[1];
          tmp = (int)argNums[2];
          if (tmp < 0 || start < 1) return ERROR_STR_SUBSCRIPT_OUT_RANGE;
          stackMidStr(start, tmp);
        }
        break;
#if GPIO
      case TOKEN_PINREAD:
        *out = (float)host_digitalRead((int)argNums[0]);
        break;
      case TOKEN_ANALOGRD:
        *out = (float)host_analogRead((int)argNums[0]);
        break;
#endif
      case TOKEN_SIN:  *out = sinf(argNums[0]);  break;
      case TOKEN_COS:  *out = cosf(argNums[0]);  break;
      case TOKEN_TAN:  *out = tanf(argNums[0]);  break;
      case TOKEN_EXP:  *out = expf(argNums[0]);  break;
      case TOKEN_SQRT: *out = sqrtf(argNums[0]); break;
      case TOKEN_LOG:  *out = logf(argNums[0]);  break;
      default:
        return ERROR_UNEXPECTED_TOKEN;
    }
  }
  if (curToken != TOKEN_RBRACKET) return ERROR_EXPR_MISSING_BRACKET;
  nextTok();
  return ret;
}

// 未リンク識別子の参照（文字列変数・配列・ダイレクトモード変数）
static int parseIdentifierExpr(float *out) {
  const uint8_t *name;
  uint8_t len;
  bool isStr;
  readIdent(&name, &len, &isStr);

  if (curToken == TOKEN_LBRACKET) {
    int fastIdx = FAST_IDX_NONE;
    int val = parseSubscriptExpr(&fastIdx);
    if (val) return val;
    if (executeMode) {
      int error = 0;
      if (isStr) {
        char *str = lookupStrArrayElem(name, len, &error, fastIdx);
        if (error) return error;
        if (!stackPushStr(str)) return ERROR_OUT_OF_MEMORY;
      } else {
        *out = lookupNumArrayElem(name, len, &error, fastIdx);
        if (error) return error;
      }
    }
  } else if (executeMode) {
    if (isStr) {
      uint8_t *p = findVariable(name, len, VAR_TYPE_STRING);
      if (!p) return ERROR_VARIABLE_NOT_FOUND;
      if (!stackPushStr((char *)(p + 3 + len))) return ERROR_OUT_OF_MEMORY;
    } else {
      int8_t s = findNumSlot(name, len);
      if (s >= 0) {
        uint8_t *sp = slotPtr((uint8_t)s);
        if (!(sp[7] & SLOT_INIT)) return ERROR_VARIABLE_NOT_FOUND;
        *out = rdf(sp);
      } else {
        uint8_t *p = findVariable(name, len, VAR_TYPE_NUM | VAR_TYPE_FORNEXT);
        if (!p) return ERROR_VARIABLE_NOT_FOUND;
        *out = rdf(p + 3 + len);
      }
    }
  }
  return isStr ? TYPE_STRING : TYPE_NUMBER;
}

static int parseStringExpr() {
  const char *s = (const char *)tokenBuffer;
  tokenBuffer += strlen(s) + 1;
  nextTok();
  if (executeMode && !stackPushStr(s))
    return ERROR_OUT_OF_MEMORY;
  return TYPE_STRING;
}

static int parseParenExpr(float *out) {
  nextTok();
  int val = parseExpression(out);
  if (val & ERROR_MASK) return val;
  if (curToken != TOKEN_RBRACKET) return ERROR_EXPR_MISSING_BRACKET;
  nextTok();
  return val;
}

static int parseUnaryNumExp(float *out) {
  uint8_t op = curToken;
  nextTok();
  int val = parsePrimary(out);
  if (val & ERROR_MASK) return val;
  if (!IS_TYPE_NUM(val)) return ERROR_EXPR_EXPECTED_NUM;
  if (executeMode)
    *out = (op == TOKEN_MINUS) ? -(*out) : (*out ? 0.0f : 1.0f);
  return TYPE_NUMBER;
}

// 一次式の評価（P-CODE スロット変数は最優先の高速パスで処理する）
static int parsePrimary(float *out) {
  if (IS_PCODE_VAR(curToken)) {
    uint8_t *sp = slotPtr(curToken & PCODE_VAR_MASK);
    tokenBuffer += sp[6];                   // 変数名バイト列を一気にスキップ
    nextTok();
    if (executeMode) {
      if (!(sp[7] & SLOT_INIT)) return ERROR_VARIABLE_NOT_FOUND;
      *out = rdf(sp);
    }
    return TYPE_NUMBER;
  }

  switch (curToken) {
    case TOKEN_BYTE:
    case TOKEN_WORD:
    case TOKEN_NUMBER:
    case TOKEN_INTEGER:   return parseNumberExpr(out);
    case TOKEN_IDENT:     return parseIdentifierExpr(out);
    case TOKEN_STRING:    return parseStringExpr();
    case TOKEN_LBRACKET:  return parseParenExpr(out);
    case TOKEN_RND:
      nextTok();
      if (executeMode) *out = (float)rand() / (float)RAND_MAX;
      return TYPE_NUMBER;
    case TOKEN_INKEY:
      nextTok();
      if (executeMode) {
        char str[2] = { host_getKey(), 0 };
        if (!stackPushStr(str)) return ERROR_OUT_OF_MEMORY;
      }
      return TYPE_STRING;
    case TOKEN_MINUS:
    case TOKEN_NOT:       return parseUnaryNumExp(out);
    case TOKEN_INT:
    case TOKEN_STR:
    case TOKEN_LEN:
    case TOKEN_VAL:
    case TOKEN_LEFT:
    case TOKEN_RIGHT:
    case TOKEN_MID:
#if GPIO
    case TOKEN_PINREAD:
    case TOKEN_ANALOGRD:
#endif
    case TOKEN_SIN:
    case TOKEN_COS:
    case TOKEN_TAN:
    case TOKEN_EXP:
    case TOKEN_SQRT:
    case TOKEN_LOG:       return parseFnCallExpr(out);
    default:              return ERROR_UNEXPECTED_TOKEN;
  }
}

// 二項演算子の優先順位を返す（演算子でなければ -1）
// ※AVR-GCC が switch を RAM(.data) 上のテーブルへ展開するのを防ぐため範囲比較で記述
static inline int8_t getTokPrecedence() {
  uint8_t t = curToken;
  if (t < TOKEN_PLUS) return -1;                        // EOL(0), ')'(9) 等を即除外
  if (t <= TOKEN_MINUS) return 30;                      // + (10), - (11)
  if (t <= TOKEN_DIV)   return 40;                      // * (12), / (13)
  if (t == TOKEN_EQUALS || t == TOKEN_NOT_EQ) return 10;// = (14), <> (17)
  if (t <= TOKEN_LT_EQ) return 20;                      // > (15), < (16), >= (18), <= (19)
  if (t == TOKEN_MOD)   return 40;                      // MOD (46)
  if (t == TOKEN_AND || t == TOKEN_OR) return 5;        // AND (23), OR (24)
  return -1;
}

// 演算子順位法による二項演算の評価（数値は *lhsNum 上で直接演算）
static int parseBinOpRHS(int8_t exprPrec, int lhsVal, float *lhsNum) {
  for (;;) {
    int8_t tokPrec = getTokPrecedence();
    if (tokPrec < exprPrec)
      return lhsVal;

    uint8_t binOp = curToken;
    nextTok();
    float rhsNum = 0.0f;
    int rhsVal = parsePrimary(&rhsNum);
    if (rhsVal & ERROR_MASK) return rhsVal;

    int8_t nextPrec = getTokPrecedence();
    if (tokPrec < nextPrec) {
      rhsVal = parseBinOpRHS(tokPrec + 1, rhsVal, &rhsNum);
      if (rhsVal & ERROR_MASK) return rhsVal;
    }

    if (IS_TYPE_NUM(lhsVal) && IS_TYPE_NUM(rhsVal)) {
      if (executeMode) {
        float l = *lhsNum, r = rhsNum, v;
        switch (binOp) {
          case TOKEN_PLUS:   v = l + r; break;
          case TOKEN_MINUS:  v = l - r; break;
          case TOKEN_MULT:   v = l * r; break;
          case TOKEN_DIV:
            if (!r) return ERROR_EXPR_DIV_ZERO;
            v = l / r;
            break;
          case TOKEN_MOD:
            if (!(int)r) return ERROR_EXPR_DIV_ZERO;
            v = (float)((int)l % (int)r);
            break;
          case TOKEN_LT:     v = (l <  r) ? 1.0f : 0.0f; break;
          case TOKEN_GT:     v = (l >  r) ? 1.0f : 0.0f; break;
          case TOKEN_EQUALS: v = (l == r) ? 1.0f : 0.0f; break;
          case TOKEN_NOT_EQ: v = (l != r) ? 1.0f : 0.0f; break;
          case TOKEN_LT_EQ:  v = (l <= r) ? 1.0f : 0.0f; break;
          case TOKEN_GT_EQ:  v = (l >= r) ? 1.0f : 0.0f; break;
          case TOKEN_AND:    v = (r != 0.0f) ? l : 0.0f; break;
          case TOKEN_OR:     v = (r != 0.0f) ? 1.0f : l; break;
          default:           return ERROR_UNEXPECTED_TOKEN;
        }
        *lhsNum = v;
      }
    }
    else if (IS_TYPE_STR(lhsVal) && IS_TYPE_STR(rhsVal)) {
      if (binOp == TOKEN_PLUS) {
        if (executeMode) stackAdd2Strs();
      }
      else if (binOp >= TOKEN_EQUALS && binOp <= TOKEN_LT_EQ) {
        if (executeMode) {
          char *r = stackPopStr();
          char *l = stackPopStr();
          int c = strcmp(l, r);
          bool v;
          switch (binOp) {
            case TOKEN_EQUALS: v = (c == 0); break;
            case TOKEN_NOT_EQ: v = (c != 0); break;
            case TOKEN_GT:     v = (c >  0); break;
            case TOKEN_LT:     v = (c <  0); break;
            case TOKEN_GT_EQ:  v = (c >= 0); break;
            default:           v = (c <= 0); break;
          }
          *lhsNum = v ? 1.0f : 0.0f;
        }
        lhsVal = TYPE_NUMBER;
      }
      else
        return ERROR_UNEXPECTED_TOKEN;
    }
    else
      return ERROR_UNEXPECTED_TOKEN;
  }
}

static __attribute__((noinline)) int parseExpression(float *out) {
  if (!STACK_OK()) return ERROR_OUT_OF_MEMORY;
  int val = parsePrimary(out);
  if (val & ERROR_MASK) return val;
  // 二項演算子が続かない単独の定数・変数・配列参照は parseBinOpRHS 呼び出しを省く
  if (getTokPrecedence() < 0) return val;
  return parseBinOpRHS(0, val, out);
}

static int expectNumber(float *out) {
  int val = parseExpression(out);
  if (val & ERROR_MASK) return val;
  if (!IS_TYPE_NUM(val)) return ERROR_EXPR_EXPECTED_NUM;
  return 0;
}

static int expectUint(uint16_t *out) {
  float f = 0.0f;
  int val = expectNumber(&f);
  if (val) return val;
  if (executeMode) *out = (uint16_t)f;
  return 0;
}

/* **************************************************************************
   制御の移動（ジャンプ・サブルーチン復帰・ループ継続）
 * **************************************************************************/
static void gotoLine(uint8_t *p) {
  jumped = true;
  if (p >= &mem[sysPROGEND]) {
    endRun = true;
    return;
  }
  curLine = p;
  lineNumber = rd16(p + 1);
  tokenBuffer = p + 3;
  nextTok();
}

// 現在の文の直後（次の文の開始位置）をオフセット対として取得する（FOR / GOSUB / STOP 用）
static void getNextStmtPos(uint16_t *lineOff, uint16_t *tokOff) {
  if (curLine == NULL) {
    *lineOff = DIRECT_LINE_OFF;
    // ':' なら次のトークン位置、行末なら TOKEN_EOL 位置を指す
    *tokOff = (uint16_t)((curToken == TOKEN_CMD_SEP ? tokenBuffer : tokenBuffer - 1) - activeInputBuf);
    return;
  }
  if (curToken == TOKEN_CMD_SEP) {
    *lineOff = (uint16_t)(curLine - mem);
    *tokOff = (uint16_t)(tokenBuffer - mem);
  } else {
    // 行末にある FOR / GOSUB は次の行の先頭を直接指すことで EOL 処理を省く
    uint8_t *nextLine = curLine + *curLine;
    if (nextLine < &mem[sysPROGEND]) {
      *lineOff = (uint16_t)(nextLine - mem);
      *tokOff = (uint16_t)((nextLine + 3) - mem);
    } else {
      *lineOff = (uint16_t)(curLine - mem);
      *tokOff = (uint16_t)((tokenBuffer - 1) - mem);
    }
  }
}

// 保存しておいたオフセット位置から実行を再開する
static void resumeAt(uint16_t lineOff, uint16_t tokOff) {
  jumped = true;
  if (lineOff == DIRECT_LINE_OFF) {
    curLine = NULL;
    lineNumber = 0;
    tokenBuffer = activeInputBuf + tokOff;
  } else {
    curLine = &mem[lineOff];
    lineNumber = rd16(curLine + 1);
    tokenBuffer = &mem[tokOff];
  }
  nextTok();
}

static uint8_t *findJumpTarget(uint16_t target) {
  return findProgLine(target, (curLine && lineNumber < target) ? curLine : &mem[0]);
}

/* **************************************************************************
   各 BASIC 文の解析・実行
 * **************************************************************************/
static int parse_RUN() {
  nextTok();
  uint16_t startLine = 1;
  if (curToken != TOKEN_EOL && curToken != TOKEN_CMD_SEP) {
    int val = expectUint(&startLine);
    if (val) return val;
    if (executeMode && startLine == 0) return ERROR_BAD_LINE_NUM;
  }
  if (executeMode) {
    clearRunState();
    compilePCode();                         // P-CODE リンクを実行してから開始
    gotoLine(findProgLine(startLine, &mem[0]));
  }
  return 0;
}

static int parse_GOTO() {
  nextTok();
  if (curToken == PCODE_LINE_ADDR) {
    uint16_t off = rd16(tokenBuffer);
    tokenBuffer += 2;
    if (executeMode) gotoLine(&mem[off]);   // 事前リンク済みアドレスへ O(1) ジャンプ
    else nextTok();
    return 0;
  }
  uint16_t target = 0;
  int val = expectUint(&target);
  if (val) return val;
  if (executeMode) {
    if (target == 0) return ERROR_BAD_LINE_NUM;
    gotoLine(findJumpTarget(target));
  }
  return 0;
}

static int parse_GOSUB() {
  nextTok();
  uint8_t *dest = NULL;
  if (curToken == PCODE_LINE_ADDR) {
    uint16_t off = rd16(tokenBuffer);
    tokenBuffer += 2;
    nextTok();
    dest = &mem[off];
  } else {
    uint16_t target = 0;
    int val = expectUint(&target);
    if (val) return val;
    if (executeMode) {
      if (target == 0) return ERROR_BAD_LINE_NUM;
      dest = findJumpTarget(target);
    }
  }
  if (executeMode) {
    uint16_t lineOff, tokOff;
    getNextStmtPos(&lineOff, &tokOff);
    if (!gosubStackPush(lineOff, tokOff)) return ERROR_OUT_OF_MEMORY;
    gotoLine(dest);
  }
  return 0;
}

static int parse_PAUSE() {
  nextTok();
  float f = 0.0f;
  int val = expectNumber(&f);
  if (val) return val;
  if (executeMode) {
    long ms = (long)f;
    if (ms < 0) return ERROR_BAD_PARAMETER;
    host_showBuffer();
    host_sleep(ms);
  }
  return 0;
}

static __attribute__((noinline)) int parse_LIST() {
  nextTok();
  uint16_t first = 0, last = 0;
  if (curToken != TOKEN_EOL && curToken != TOKEN_CMD_SEP) {
    int val = expectUint(&first);
    if (val) return val;
  }
  if (curToken == TOKEN_COMMA) {
    nextTok();
    int val = expectUint(&last);
    if (val) return val;
  }
  if (executeMode) {
    listProg(first, last);
    host_showBuffer();
  }
  return 0;
}

static __attribute__((noinline)) int parse_PRINT() {
  nextTok();
  bool newLine = true;
  while (curToken != TOKEN_EOL && curToken != TOKEN_CMD_SEP) {
    // 単独の文字列リテラルは計算スタックへコピーせず直接出力する高速パス
    if (curToken == TOKEN_STRING) {
      const char *s = (const char *)tokenBuffer;
      size_t slen = strlen(s) + 1;
      uint8_t peek = tokenBuffer[slen];
      if (peek == TOKEN_EOL || peek == TOKEN_CMD_SEP || peek == TOKEN_SEMICOLON) {
        tokenBuffer += slen;
        nextTok();
        if (executeMode) {
          host_outputString(s);
          newLine = true;
        }
        if (curToken == TOKEN_SEMICOLON) {
          newLine = false;
          nextTok();
        }
        continue;
      }
    }

    float num = 0.0f;
    int val = parseExpression(&num);
    if (val & ERROR_MASK) return val;
    if (executeMode) {
      if (IS_TYPE_NUM(val))
        host_outputFloat(num);
      else
        host_outputString(stackPopStr());
      newLine = true;
    }
    if (curToken == TOKEN_SEMICOLON) {
      newLine = false;
      nextTok();
    }
  }
  if (executeMode) {
    if (newLine) host_newLine();
    host_refresh();
  }
  return 0;
}

static int parseTwoIntCmd() {
  uint8_t op = curToken;
  nextTok();
  float f1 = 0.0f, f2 = 0.0f;
  int val = expectNumber(&f1);
  if (val) return val;
  if (curToken != TOKEN_COMMA) return ERROR_UNEXPECTED_TOKEN;
  nextTok();
  val = expectNumber(&f2);
  if (val) return val;
  if (executeMode) {
    uint8_t first = (uint8_t)f1;
    uint8_t second = (uint8_t)f2;
    switch (op) {
      case TOKEN_POSITION:
        host_moveCursor(first, second);
        break;
#if GPIO
      case TOKEN_PIN:
        host_digitalWrite(first, second);
        break;
      case TOKEN_PINMODE:
        host_pinMode(first, second);
        break;
#endif
    }
  }
  return 0;
}

// P-CODE リンク済み単純数値変数への高速代入（線形探索・スタック操作なし）
static int execFastSlotAssign(bool inputStmt) {
  uint8_t *sp = slotPtr(curToken & PCODE_VAR_MASK);
  tokenBuffer += sp[6];                     // 変数名をスキップ
  nextTok();
  float num = 0.0f;
  if (inputStmt) {
    if (executeMode) {
      char *inputStr = host_readLine();
      num = host_strToFloat(inputStr);
      host_newLine();
      host_showBuffer();
    }
  } else {
    if (curToken != TOKEN_EQUALS) return ERROR_UNEXPECTED_TOKEN;
    nextTok();
    int val = expectNumber(&num);
    if (val) return val;
  }
  if (executeMode) {
    wrf(sp, num);
    sp[7] |= SLOT_INIT;
  }
  return 0;
}

// 一般の代入（LET a$="hello", 配列要素, ダイレクトモード変数）および INPUT 文
static __attribute__((noinline)) int parseAssignment(bool inputStmt) {
  if (IS_PCODE_VAR(curToken))
    return execFastSlotAssign(inputStmt);
  if (curToken != TOKEN_IDENT) return ERROR_UNEXPECTED_TOKEN;

  const uint8_t *name;
  uint8_t len;
  bool isStr;
  readIdent(&name, &len, &isStr);

  bool isArray = false;
  int fastIdx = FAST_IDX_NONE;
  int val;
  float num = 0.0f;
  if (curToken == TOKEN_LBRACKET) {
    val = parseSubscriptExpr(&fastIdx);
    if (val) return val;
    isArray = true;
  }
  if (inputStmt) {
    if (executeMode) {
      char *inputStr = host_readLine();
      if (isStr) {
        if (!stackPushStr(inputStr)) return ERROR_OUT_OF_MEMORY;
      } else {
        num = host_strToFloat(inputStr);
      }
      host_newLine();
      host_showBuffer();
    }
    val = isStr ? TYPE_STRING : TYPE_NUMBER;
  } else {
    if (curToken != TOKEN_EQUALS) return ERROR_UNEXPECTED_TOKEN;
    nextTok();
    val = parseExpression(&num);
    if (val & ERROR_MASK) return val;
  }

  if (!isStr) {
    if (!IS_TYPE_NUM(val)) return ERROR_EXPR_EXPECTED_NUM;
    if (executeMode) {
      if (isArray) {
        val = setNumArrayElem(name, len, num, fastIdx);
        if (val) return val;
      } else if (!storeNumVariable(name, len, num)) {
        return ERROR_OUT_OF_MEMORY;
      }
    }
  } else {
    if (!IS_TYPE_STR(val)) return ERROR_EXPR_EXPECTED_STR;
    if (executeMode) {
      if (isArray) {
        val = setStrArrayElem(name, len, fastIdx);
        if (val) return val;
      } else {
        if (!storeStrVariable(name, len, stackGetStr())) return ERROR_OUT_OF_MEMORY;
        stackPopStr();
      }
    }
  }
  return 0;
}

// IF 条件 THEN 文  または  IF 条件 THEN 行番号
static int parse_IF() {
  nextTok();
  float cond = 0.0f;
  int val = expectNumber(&cond);
  if (val) return val;
  if (curToken != TOKEN_THEN) return ERROR_MISSING_THEN;
  nextTok();

  // THEN 直後に定数行番号がある場合は暗黙の GOTO として扱う
  if (curToken == PCODE_LINE_ADDR) {
    uint16_t off = rd16(tokenBuffer);
    tokenBuffer += 2;
    if (executeMode) {
      if (cond != 0.0f) gotoLine(&mem[off]);
      else curToken = TOKEN_EOL;
    } else {
      nextTok();
    }
    return 0;
  }
  if (curToken == TOKEN_BYTE || curToken == TOKEN_WORD || curToken == TOKEN_INTEGER) {
    if (curToken == TOKEN_INTEGER) return ERROR_LINE_NUM_TOO_BIG;
    uint16_t target = (curToken == TOKEN_BYTE) ? *tokenBuffer++ : rd16(tokenBuffer);
    if (curToken == TOKEN_WORD) tokenBuffer += 2;
    if (executeMode) {
      if (cond != 0.0f) {
        if (target == 0) return ERROR_BAD_LINE_NUM;
        gotoLine(findJumpTarget(target));
      } else {
        curToken = TOKEN_EOL;
      }
    } else {
      nextTok();
    }
    return 0;
  }

  noSep = true;
  if (executeMode && cond == 0.0f)
    curToken = TOKEN_EOL;                   // 条件不成立なら行末まで一気にスキップ
  return 0;
}

static int parse_FOR() {
  float start = 0.0f, end = 0.0f, step = 1.0f;
  nextTok();

  uint8_t *sp = NULL;
  const uint8_t *name = NULL;
  uint8_t len = 0;
  if (IS_PCODE_VAR(curToken)) {
    sp = slotPtr(curToken & PCODE_VAR_MASK);
    tokenBuffer += sp[6];
    nextTok();
  } else if (curToken == TOKEN_IDENT) {
    bool isStr;
    readIdent(&name, &len, &isStr);
    if (isStr) return ERROR_UNEXPECTED_TOKEN;
  } else {
    return ERROR_UNEXPECTED_TOKEN;
  }

  if (curToken != TOKEN_EQUALS) return ERROR_UNEXPECTED_TOKEN;
  nextTok();
  int val = expectNumber(&start);
  if (val) return val;
  if (curToken != TOKEN_TO) return ERROR_UNEXPECTED_TOKEN;
  nextTok();
  val = expectNumber(&end);
  if (val) return val;
  if (curToken == TOKEN_STEP) {
    nextTok();
    val = expectNumber(&step);
    if (val) return val;
  }

  if (executeMode) {
    uint16_t lineOff, tokOff;
    getNextStmtPos(&lineOff, &tokOff);
    if (!sp && numSlots > 0) {
      int8_t s = findNumSlot(name, len);
      if (s >= 0) sp = slotPtr((uint8_t)s);
    }
    if (sp) {
      uint8_t *fp = allocSlotForFrame(sp);
      if (!fp) return ERROR_OUT_OF_MEMORY;
      wrf(sp, start);
      sp[7] |= SLOT_INIT | SLOT_FOR_ACTIVE;
      wrf(fp, step);
      wrf(fp + 4, end);
      wr16(fp + 8, lineOff);
      wr16(fp + 10, tokOff);
    } else {
      if (!storeDynForVariable(name, len, start, step, end, lineOff, tokOff))
        return ERROR_OUT_OF_MEMORY;
    }
  }
  return 0;
}

// スロット変数の FOR ループ 1 ステップ更新（P-CODE / 名前検索の両方で共用）
static int stepSlotFor(uint8_t *sp) {
  uint8_t flags = sp[7];
  if (!(flags & SLOT_INIT)) return ERROR_VARIABLE_NOT_FOUND;
  if (!(flags & SLOT_FOR_ACTIVE)) return ERROR_NEXT_WITHOUT_FOR;
  uint8_t *fp = forFramePtr(flags >> 2);
  float step = rdf(fp);
  float end = rdf(fp + 4);
  float v = rdf(sp) + step;
  wrf(sp, v);
  // IEEE 754 の符号ビット（fp[3] bit7）で step の正負を判定し、float 比較を 1 回削減する
  if ((fp[3] & 0x80) ? (v >= end) : (v <= end))
    resumeAt(rd16(fp + 8), rd16(fp + 10));
  return 0;
}

static int parse_NEXT() {
  nextTok();
  if (IS_PCODE_VAR(curToken)) {
    // P-CODE 高速パス: スロット番号とフレーム番号で O(1) ループ更新・分岐
    uint8_t *sp = slotPtr(curToken & PCODE_VAR_MASK);
    tokenBuffer += sp[6];
    nextTok();
    return executeMode ? stepSlotFor(sp) : 0;
  }

  if (curToken != TOKEN_IDENT) return ERROR_UNEXPECTED_TOKEN;
  const uint8_t *name;
  uint8_t len;
  bool isStr;
  readIdent(&name, &len, &isStr);
  if (isStr) return ERROR_UNEXPECTED_TOKEN;

  if (executeMode) {
    int8_t s = findNumSlot(name, len);
    if (s >= 0) return stepSlotFor(slotPtr((uint8_t)s));
    uint8_t *p = findVariable(name, len, VAR_TYPE_NUM | VAR_TYPE_FORNEXT);
    if (p == NULL) return ERROR_VARIABLE_NOT_FOUND;
    if (p[2] != VAR_TYPE_FORNEXT) return ERROR_NEXT_WITHOUT_FOR;
    uint8_t *d = p + 3 + len;
    float step = rdf(d + 4);
    float end = rdf(d + 8);
    float v = rdf(d) + step;
    wrf(d, v);
    if ((step >= 0.0f && v <= end) || (step < 0.0f && v >= end))
      resumeAt(rd16(d + 12), rd16(d + 14));
  }
  return 0;
}

// LOAD / LOAD "x" / SAVE / SAVE+ / SAVE "x" / DELETE "x"
static __attribute__((noinline)) int parseLoadSaveCmd() {
  uint8_t op = curToken;
  bool autoexec = false, gotFileName = false;
  nextTok();
  if (op == TOKEN_SAVE && curToken == TOKEN_PLUS) {
    nextTok();
    autoexec = true;
  }
  else if (curToken != TOKEN_EOL && curToken != TOKEN_CMD_SEP) {
    float dummy = 0.0f;
    int val = parseExpression(&dummy);
    if (val & ERROR_MASK) return val;
    if (!IS_TYPE_STR(val)) return ERROR_EXPR_EXPECTED_STR;
    gotFileName = true;
  }
  if (!executeMode) return 0;

  bool ok;
  if (gotFileName) {
#if EXTERNAL_EEPROM
    if (strlen(stackGetStr()) > MAX_IDENT_LEN) return ERROR_BAD_PARAMETER;
    char fileName[MAX_IDENT_LEN + 1];
    strcpy(fileName, stackPopStr());
    if (op == TOKEN_SAVE) {
      bool wasLinked = tokensLinked;
      unlinkTokens();                       // 保存時は標準トークンに戻して書き込む
      ok = host_saveExtEEPROM(fileName);
      if (wasLinked && curLine) linkTokensOnly();
      return ok ? 0 : ERROR_OUT_OF_MEMORY;
    }
    if (op == TOKEN_DELETE)
      return host_removeExtEEPROM(fileName) ? 0 : ERROR_BAD_PARAMETER;
    prepareForEdit();
    ok = host_loadExtEEPROM(fileName);
#else
    return ERROR_BAD_PARAMETER;
#endif
  } else {
    if (op == TOKEN_SAVE) {
      bool wasLinked = tokensLinked;
      unlinkTokens();
      ok = host_saveProgram(autoexec);
      if (wasLinked && curLine) linkTokensOnly();
      return ok ? 0 : ERROR_OUT_OF_MEMORY;
    }
    if (op != TOKEN_LOAD)
      return ERROR_UNEXPECTED_CMD;
    prepareForEdit();
    ok = host_loadProgram();
  }

  if (!ok) return ERROR_BAD_PARAMETER;
  tokensLinked = false;
  numSlots = 0;
  numForFrames = 0;
  sysSLOTSTART = sysFORSTART = sysVARSTART = MEMORY_SIZE;
  clearRunState();
  if (curLine) endRun = true;
  return 0;
}

#if EXTERNAL_EEPROM
static const char loadedStr[] PROGMEM = "Loaded: ";
#endif

static int parseSimpleCmd() {
  uint8_t op = curToken;
  nextTok();
  if (executeMode) {
    switch (op) {
      case TOKEN_NEW:
        reset();
        endRun = true;
        break;
      case TOKEN_STOP:
        if (curLine)
          getNextStmtPos(&stopLineOff, &stopTokOff);
        return ERROR_STOP_STATEMENT;
      case TOKEN_CONT:
        if (stopLineOff != DIRECT_LINE_OFF) resumeAt(stopLineOff, stopTokOff);
        break;
      case TOKEN_RETURN: {
          uint16_t lineOff, tokOff;
          if (!gosubStackPop(&lineOff, &tokOff)) return ERROR_RETURN_WITHOUT_GOSUB;
          resumeAt(lineOff, tokOff);
        }
        break;
      case TOKEN_CLS:
        host_cls();
        host_refresh();
        break;
      case TOKEN_DIR: {
#if EXTERNAL_EEPROM
          char selName[MAX_IDENT_LEN + 1];
          uint8_t act = host_directoryExtEEPROM(selName);
          if (act) {
            if (!host_loadExtEEPROM(selName)) return ERROR_OUT_OF_MEMORY;
            tokensLinked = false;
            numSlots = 0;
            numForFrames = 0;
            sysSLOTSTART = sysFORSTART = sysVARSTART = MEMORY_SIZE;
            clearRunState();
            if (act == 1) {
              host_outputProgMemString(loadedStr);
              host_outputString(selName);
              host_outputFreeMem(sysVARSTART - sysPROGEND);
              endRun = true;
            } else {
              host_showBuffer();
              compilePCode();
              gotoLine(findProgLine(1, &mem[0]));
            }
          }
#endif
        }
        break;
    }
  }
  return 0;
}

static int parse_DIM() {
  nextTok();
  if (curToken != TOKEN_IDENT) return ERROR_UNEXPECTED_TOKEN;
  const uint8_t *name;
  uint8_t len;
  bool isStr;
  readIdent(&name, &len, &isStr);
  int val = parseSubscriptExpr(NULL);
  if (val) return val;
  if (executeMode) return createArray(name, len, isStr);
  return 0;
}

static int parse_IMG() {
  nextTok();
  float dummy = 0.0f;
  int val = parseExpression(&dummy);
  if (val & ERROR_MASK) return val;
  if (!IS_TYPE_STR(val)) return ERROR_EXPR_EXPECTED_STR;
  if (executeMode) host_Img(stackPopStr());
  return 0;
}

// 1 文のディスパッチ（最頻出のスロット変数代入を先頭で即座に処理する）
static int parseStatement() {
  if (IS_PCODE_VAR(curToken))
    return execFastSlotAssign(false);

  switch (curToken) {
    case TOKEN_LET:      nextTok(); return parseAssignment(false);
    case TOKEN_IDENT:    return parseAssignment(false);
    case TOKEN_IF:       return parse_IF();
    case TOKEN_FOR:      return parse_FOR();
    case TOKEN_NEXT:     return parse_NEXT();
    case TOKEN_GOTO:     return parse_GOTO();
    case TOKEN_GOSUB:    return parse_GOSUB();
    case TOKEN_PRINT:    return parse_PRINT();
    case TOKEN_INPUT:    nextTok(); return parseAssignment(true);
    case TOKEN_LIST:     return parse_LIST();
    case TOKEN_RUN:      return parse_RUN();
    case TOKEN_REM:
      nextTok();                            // TOKEN_STRING へ進む
      tokenBuffer += strlen((char *)tokenBuffer) + 1;
      nextTok();
      return 0;
    case TOKEN_DIM:      return parse_DIM();
    case TOKEN_PAUSE:    return parse_PAUSE();
    case TOKEN_IMG:      return parse_IMG();
    case TOKEN_LOAD:
    case TOKEN_SAVE:
    case TOKEN_DELETE:   return parseLoadSaveCmd();
    case TOKEN_POSITION:
#if GPIO
    case TOKEN_PIN:
    case TOKEN_PINMODE:
#endif
      return parseTwoIntCmd();
    case TOKEN_NEW:
    case TOKEN_STOP:
    case TOKEN_CONT:
    case TOKEN_RETURN:
    case TOKEN_CLS:
    case TOKEN_DIR:      return parseSimpleCmd();
    default:             return ERROR_UNEXPECTED_CMD;
  }
}

// メイン実行ループ
static int runStatements() {
  uint8_t breakTick = 0;                    // host_breakCheck() 呼び出しを 16 回に 1 回へ間引く
  for (;;) {
    if (curToken == TOKEN_EOL) {
      if (!executeMode || !curLine) return 0;
      curLine += *curLine;
      if (curLine >= &mem[sysPROGEND]) return 0;
      lineNumber = rd16(curLine + 1);
      tokenBuffer = curLine + 3;
      nextTok();
      if ((++breakTick & 0x0F) == 0 && host_breakCheck()) return ERROR_BREAK_PRESSED;
      continue;
    }
    if (executeMode) sysSTACKEND = sysSTACKSTART;
    noSep = false;
    jumped = false;
    int ret = parseStatement();
    if (ret) return ret;
    if (executeMode) {
      if (endRun) return 0;
      if (jumped) {
        if ((++breakTick & 0x0F) == 0 && host_breakCheck()) return ERROR_BREAK_PRESSED;
        continue;
      }
    }
    if (curToken == TOKEN_EOL || noSep) continue;
    if (curToken != TOKEN_CMD_SEP) return ERROR_UNEXPECTED_CMD;
    nextTok();
    if (curToken == TOKEN_EOL) return ERROR_UNEXPECTED_CMD;
  }
}

static void clearRunState() {
  sysSTACKSTART = sysSTACKEND = sysPROGEND;
  stopLineOff = DIRECT_LINE_OFF;
}

// ダイレクトモードの前回入力バッファを指していた FOR / GOSUB の戻り先を無効化する
static void invalidateBufferPointers() {
  for (uint8_t i = 0; i < numSlots; i++) {
    uint8_t *sp = slotPtr(i);
    if ((sp[7] & SLOT_FOR_ACTIVE) && rd16(forFramePtr(sp[7] >> 2) + 8) == DIRECT_LINE_OFF)
      sp[7] &= ~SLOT_FOR_ACTIVE;
  }
  for (uint8_t *p = &mem[sysVARSTART]; p < &mem[sysFORSTART]; p += rd16(p)) {
    if (p[2] == VAR_TYPE_FORNEXT && rd16(p + 3 + nameLength(p + 3) + 12) == DIRECT_LINE_OFF)
      p[2] = VAR_TYPE_NUM;
  }
  for (int q = sysPROGEND; q < sysSTACKSTART; q += GOSUB_ENTRY_SIZE) {
    if (rd16(&mem[q]) == DIRECT_LINE_OFF) {
      sysSTACKSTART = q;
      break;
    }
  }
  sysSTACKEND = sysSTACKSTART;
}

uint8_t *getInputTokenBuf(int *availSize) {
  int avail = sysVARSTART - sysSTACKSTART;
  *availSize = (avail > 0) ? avail : 0;
  return &mem[sysSTACKSTART];
}

int processInput(uint8_t *tokenBuf) {
  int tokLen = (tokenBuf[0] == TOKEN_RUN && tokenBuf[1] == TOKEN_EOL) ? 2 : lastTokenizedLen;
  lineNumber = 0;
  activeInputBuf = tokenBuf;
  tokenBuffer = tokenBuf;
  nextTok();

  // 先頭に行番号（1〜65535）があるか調べる
  uint16_t gotLineNumber = 0;
  uint8_t *lineStartPtr = 0;
  if (curToken == TOKEN_BYTE || curToken == TOKEN_WORD || curToken == TOKEN_INTEGER) {
    if (curToken == TOKEN_INTEGER) return ERROR_LINE_NUM_TOO_BIG;
    gotLineNumber = (curToken == TOKEN_BYTE) ? *tokenBuffer++ : rd16(tokenBuffer);
    if (curToken == TOKEN_WORD) tokenBuffer += 2;
    if (gotLineNumber == 0) return ERROR_BAD_LINE_NUM;
    lineStartPtr = tokenBuffer;
    nextTok();
  }

  // 構文・型チェック（実行前にすべての文法・型エラーを検出する）
  executeMode = false;
  curLine = NULL;
  int ret = runStatements();
  if (ret != ERROR_NONE) return ret;

  if (gotLineNumber) {
    if (!doProgLine(gotLineNumber, lineStartPtr, (int)(tokenBuffer - lineStartPtr)))
      ret = ERROR_OUT_OF_MEMORY;
    return ret;
  }

  // ダイレクトモードからの即時実行
  // mem[] 内の入力バッファを計算スタック・GOSUB スタックから保護する
  executeMode = true;
  endRun = false;
  invalidateBufferPointers();
  int origStackStart = sysSTACKSTART;
  int bufEnd = (int)(tokenBuf - mem) + tokLen;
  bool protectedBuf = (tokenBuf >= &mem[sysSTACKSTART] && bufEnd <= sysVARSTART);
  if (protectedBuf) {
    sysSTACKSTART = bufEnd;
    sysSTACKEND = bufEnd;
  }
  host_clearKeys();
  tokenBuffer = tokenBuf;
  nextTok();
  ret = runStatements();
  if (protectedBuf && sysSTACKSTART == bufEnd && sysPROGEND == origStackStart) {
    sysSTACKSTART = sysSTACKEND = origStackStart;
  }
  executeMode = false;
  return ret;
}

void reset() {
  sysPROGEND = 0;
  tokensLinked = false;
  numSlots = 0;
  numForFrames = 0;
  sysSLOTSTART = sysFORSTART = sysVARSTART = MEMORY_SIZE;
  clearRunState();
  memset(&mem[0], 0, MEMORY_SIZE);
  lineNumber = 0;
}

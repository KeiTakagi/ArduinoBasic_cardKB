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
   エラーメッセージ（PROGMEM に NUL 区切り 1 本文字列として配置しポインタ配列を節約）
 * **************************************************************************/
static const char errorStrings[] PROGMEM =
  "OK\0"
  "Bad number\0"
  "Line too long\0"
  "Unexpected input\0"
  "Unterminated string\0"
  "Missing bracket\0"
  "Error in expr\0"
  "Numeric expr expected\0"
  "String expr expected\0"
  "Line number too big\0"
  "Out of memory\0"
  "Div by zero\0"
  "Variable not found\0"
  "Bad command\0"
  "Bad line number\0"
  "Break pressed\0"
  "NEXT without FOR\0"
  "STOP statement\0"
  "Missing THEN in IF\0"
  "RETURN without GOSUB\0"
  "Wrong array dims\0"
  "Bad array index\0"
  "Bad string index\0"
  "Error in VAL input\0"
  "Bad parameter";

// NUL 区切り PROGMEM テーブルから idx 番目の文字列ポインタを返す共通補助関数
static const char *nthProgMemStr(const char *p, uint8_t idx) {
  while (idx--) p += strlen_P(p) + 1;
  return p;
}

const char *getErrorMsg(uint8_t err) {
  if (err > ERROR_BAD_PARAMETER) err = ERROR_UNEXPECTED_CMD;
  return nthProgMemStr(errorStrings, err);
}

/* **************************************************************************
   キーワード表・トークン属性表（PROGMEM に配置）
   トークン番号 8（"("）〜 72（"IMG"）の綴りを NUL 区切りで連結したもの。
 * **************************************************************************/
static const char keywords[] PROGMEM =
  "(\0)\0+\0-\0*\0/\0=\0>\0<\0<>\0>=\0<=\0:\0;\0,\0"
  "AND\0OR\0NOT\0PRINT\0LET\0LIST\0RUN\0GOTO\0REM\0STOP\0INPUT\0CONT\0IF\0THEN\0"
  "LEN\0VAL\0RND\0INT\0STR$\0FOR\0TO\0STEP\0NEXT\0MOD\0NEW\0GOSUB\0RETURN\0DIM\0"
  "LEFT$\0RIGHT$\0MID$\0CLS\0PAUSE\0POSITION\0PIN\0PINMODE\0INKEY$\0SAVE\0LOAD\0"
  "PINREAD\0ANALOGRD\0DIR\0DELETE\0SIN\0COS\0TAN\0EXP\0SQRT\0LOG\0IMG\0ASC\0CHR$";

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
  P_,                                               // IMG
  1 | S1, 1 | RS                                    // ASC CHR$
};

// 指定トークン番号に対応する PROGMEM 上のキーワード文字列を返す
static const char *keywordPtr(uint8_t tok) {
  return nthProgMemStr(keywords, (uint8_t)(tok - FIRST_NON_ALPHA_TOKEN));
}

const char *getKeywordPgm(uint8_t tok) {
  return keywordPtr(tok);
}

// prefix（len 文字、大文字小文字無視）に前方一致するキーワードの *matchIdx 番目を PROGMEM から返す。
// 候補末尾を超えた場合は先頭候補へ折り返し *matchIdx を 0 に戻す。
const char *findKeywordMatch(const char *prefix, uint8_t len, uint8_t *matchIdx, char *suffixChar) {
  const char *kw = keywordPtr(FIRST_IDENT_TOKEN);
  const char *best = NULL;
  uint8_t bestTok = 0, found = 0;
  for (uint8_t t = FIRST_IDENT_TOKEN; t <= LAST_IDENT_TOKEN; t++) {
#if !GPIO
    if (t != TOKEN_PIN && t != TOKEN_PINMODE && t != TOKEN_PINREAD && t != TOKEN_ANALOGRD)
#endif
    {
      uint8_t i = 0;
      for (; i < len; i++) {
        uint8_t kc = pgm_read_byte(kw + i);
        if (!kc || (((uint8_t)prefix[i] ^ kc) & 0xDF)) break;
      }
      if (i == len) {
        if (found == 0 || found == *matchIdx) { best = kw; bestTok = t; }
        if (found++ == *matchIdx) goto done;
      }
    }
    kw += strlen_P(kw) + 1;
  }
  if (!best) return NULL;
  *matchIdx = 0;
done:
  uint8_t fmt = pgm_read_byte(&tokenFormat[bestTok - FIRST_NON_ALPHA_TOKEN]);
  *suffixChar = (fmt & TKN_ARGS_NUM_MASK) ? '(' : ((fmt & TKN_FMT_POST) ? ' ' : 0);
  return best;
}

/* **************************************************************************
   軽量 Xorshift16 乱数生成器 & 数値補助（stdlib rand / libm floorf を排除）
 * **************************************************************************/
static uint16_t rngState = 0;               // .bss 配置（初回使用時に非ゼロ初期化）

void basic_seedRnd(uint16_t entropy) {
  rngState ^= entropy;
}

static __attribute__((noinline)) float nextRndFloat() {
  uint16_t x = rngState ? rngState : 0xACE1U;
  x ^= (uint16_t)(x << 7);
  x ^= (uint16_t)(x >> 9);
  x ^= (uint16_t)(x << 8);
  rngState = x;
  // 1..65535 → [0.0, 1.0) の厳密な半開区間（ソフト float 除算を使わず高速）
  return (float)(uint16_t)(x - 1) * (1.0f / 65536.0f);
}

static __attribute__((noinline)) float fastFloor(float x) {
  // |x| >= 2^23 または NaN/Inf は IEEE754 単精度では小数部を持たない（fabsf は 1 命令）
  if (!(fabsf(x) < 8388608.0f)) return x;
  int32_t i = (int32_t)x;
  float fi = (float)i;
  return (x < fi) ? (fi - 1.0f) : fi;
}

// 数値が [lo, hi]（lo = 0 または 1, hi = 0..65535）内かつ NaN でないか検証する共通補助関数
// 整数引数にすることで呼び出し側の 4B float 定数ロードとレジスタ圧迫を防ぐ
static __attribute__((noinline)) bool floatInU16(float f, uint8_t lo, uint16_t hi) {
  return (f >= (float)lo && f <= (float)hi);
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
static uint8_t  stopTokOff;             // CONT の再開行内オフセット（0〜254）

static bool     tokensLinked;           // mem[] 内のトークンが P-CODE リンク済みか
static uint8_t  numSlots;               // 確保済みの数値変数スロット数（0〜63）
static uint8_t  numForFrames;           // 確保済みの FOR フレーム数

// 数値変数スロット（6 バイト固定に圧縮: 旧 8B から -2B/変数）
//   [0..3] float   val  : 現在の数値
//   [4]    uint8_t lo   : nameOff 下位 8bit（mem[] 内の変数名オフセット）
//   [5]    uint8_t meta : bit0..2=nameOff上位3bit(0..2047), bit3..5=(nameLen-1)(0..7),
//                         bit6=初期化済(SLOT_INIT), bit7=FOR有効(SLOT_FOR_ACTIVE)
#define SLOT_SIZE           6
#define MAX_NUM_SLOTS       63
#define SLOT_INIT           0x40
#define SLOT_FOR_ACTIVE     0x80

// FOR ループ制御フレーム（12 バイト固定）の定義
//   [0..3]  float    step    : 増分（STEP）
//   [4..7]  float    end     : 終値（TO）
//   [8..9]  uint16_t lineOff : ループ先頭行のオフセット（DIRECT_LINE_OFF なら入力バッファ）
//   [10]    uint8_t  tokOff  : ループ先頭トークンの行内相対オフセット（0〜254）
//   [11]    uint8_t  slotIdx : 対応する数値スロット番号（0〜62）
#define FOR_FRAME_SIZE      12

static __attribute__((noinline)) uint8_t *slotPtr(uint8_t slot) {
  return &mem[MEMORY_SIZE - (int)(slot + 1) * SLOT_SIZE];
}

static inline uint16_t slotNameOff(const uint8_t *sp) {
  return ((uint16_t)(sp[5] & 0x07) << 8) | sp[4];
}

static inline uint8_t slotNameLen(const uint8_t *sp) {
  return ((sp[5] >> 3) & 0x07) + 1;
}

static void clearRunState();
static void clearVarsAndSlots();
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

// プログラム行 1 行を「行番号 文」形式で出力する（listProg / printProgLine 共用）
static __attribute__((noinline)) void printLineAt(uint8_t *p) {
  host_outputInt(rd16(p + 1));
  host_outputChar(' ');
  printTokens(p + 3);
}

static void listProg(uint16_t first, uint16_t last) {
  uint8_t *p = &mem[0];
  host_resetPageLines();
  while (p < &mem[sysPROGEND]) {
    uint16_t lineNum = rd16(p + 1);
    if ((!first || lineNum >= first) && (!last || lineNum <= last)) {
      if (host_checkPageBreak()) return;
      printLineAt(p);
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
  if (p < &mem[sysPROGEND] && rd16(p + 1) == lineNum)
    printLineAt(p);
}

// ロードしたプログラム領域の行長チェーン・行番号昇順・行末 EOL を検証する
bool __attribute__((noinline)) validateProgram(uint16_t len) {
  if (len > MEMORY_SIZE) return false;
  uint16_t pos = 0;
  uint16_t prevLine = 0;
  while (pos < len) {
    uint8_t lineLen = mem[pos];
    if (lineLen < 4 || (uint16_t)(len - pos) < lineLen) return false;
    uint16_t ln = rd16(&mem[pos + 1]);
    if (ln == 0 || ln <= prevLine) return false;
    if (mem[pos + lineLen - 1] != TOKEN_EOL) return false;
    prevLine = ln;
    pos += lineLen;
  }
  return pos == len;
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

// 文字列リテラル／変数本体を計算スタックへコピーせず 2B ポインタ参照（長さ 0 マーカー）として積む
static __attribute__((noinline)) bool stackPushStrRef(const char *str) {
  if (sysSTACKEND + 4 > sysVARSTART) return false;
  wr16(&mem[sysSTACKEND], (uint16_t)(uintptr_t)str);
  wr16(&mem[sysSTACKEND + 2], 0);
  sysSTACKEND += 4;
  return true;
}

static char *stackGetStr() {
  uint8_t *p = &mem[sysSTACKEND];
  uint16_t len = rd16(p - 2);
  return len ? (char *)(p - len - 2) : (char *)(uintptr_t)rd16(p - 4);
}

static __attribute__((noinline)) char *stackPopStr() {
  uint16_t len = rd16(&mem[sysSTACKEND - 2]);
  if (len) {
    sysSTACKEND -= len + 2;
    return (char *)&mem[sysSTACKEND];
  }
  sysSTACKEND -= 4;
  return (char *)(uintptr_t)rd16(&mem[sysSTACKEND]);
}

// スタック上の 2 つの文字列（実体／ゼロコピー参照の任意の組み合わせ）を連結する
static bool stackAdd2Strs() {
  char *s2 = stackPopStr();
  char *s1 = stackPopStr();
  int l1 = (int)strlen(s1);
  int l2 = (int)strlen(s2) + 1;
  int newLen = l1 + l2;
  if (sysSTACKEND + newLen + 2 > sysVARSTART) return false;
  uint8_t *p = &mem[sysSTACKEND];
  // s2 を最終位置へ先に移動（s1 が p 先頭にあっても [0..l1-1] とは重ならない）
  memmove(p + l1, s2, l2);
  if ((uint8_t *)s1 != p) memmove(p, s1, l1);
  wr16(p + newLen, (uint16_t)newLen);
  sysSTACKEND += newLen + 2;
  return true;
}

// スタックトップの文字列から部分文字列を切り出して積み直す（0=LEFT$, 1=RIGHT$, 2=MID$）
static __attribute__((noinline)) bool stackSubStr(int start, int len, uint8_t mode) {
  char *s = stackPopStr();
  int slen = (int)strlen(s);
  int off = 0;
  if (mode == 1) {
    off = (len < slen) ? (slen - len) : 0;
  } else if (mode == 2) {
    off = (start - 1 < slen) ? (start - 1) : slen;
  }
  if (off + len > slen) len = slen - off;
  if (sysSTACKEND + len + 3 > sysVARSTART) return false;
  uint8_t *p = &mem[sysSTACKEND];
  memmove(p, s + off, len);
  p[len] = 0;
  wr16(p + len + 1, (uint16_t)(len + 1));
  sysSTACKEND += len + 3;
  return true;
}

/* **************************************************************************
   変数管理（固定長数値スロット表 + 動的変数テーブル）
 * **************************************************************************/
#define VAR_TYPE_NUM        0x01
#define VAR_TYPE_FORNEXT    0x02
#define VAR_TYPE_NUM_ARRAY  0x04
#define VAR_TYPE_STRING     0x08
#define VAR_TYPE_STR_ARRAY  0x10

#define DYN_FOR_SIZE        15      // val(4) + step(4) + end(4) + lineOff(2) + tokOff(1)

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
// ※識別子末尾に bit7 が立っているため nameEq のみで長さ違いも確実に弾ける
static int8_t findNumSlot(const uint8_t *name, uint8_t len) {
  uint8_t *s = &mem[MEMORY_SIZE];
  for (uint8_t i = 0; i < numSlots; i++) {
    s -= SLOT_SIZE;
    if (nameEq(&mem[slotNameOff(s)], name, len))
      return (int8_t)i;
  }
  return -1;
}

// スロット番号に対応する FOR フレームを検索する（sysFORSTART=最新フレームから順に探索）
static uint8_t *findSlotForFrame(uint8_t slot) {
  for (uint8_t *fp = &mem[sysFORSTART]; fp < &mem[sysSLOTSTART]; fp += FOR_FRAME_SIZE) {
    if (fp[11] == slot) return fp;
  }
  return NULL;
}

// 動的変数テーブル直近ヒットキャッシュ（K$ 連打や配列ループの線形探索を O(1) 化）
// 動的変数領域の移動・解放時に必ず NULL へ無効化する。
static uint8_t *lastVarPtr;

static inline void invalidateVarCache() {
  lastVarPtr = NULL;
}

// スロット変数用の FOR フレームを確保（または既存フレームを再利用）して返す
static uint8_t *allocSlotForFrame(uint8_t slot) {
  uint8_t *fp = findSlotForFrame(slot);
  if (fp) return fp;                                // 既に確保済みなら再利用（memmove 不要）
  if (sysVARSTART - FOR_FRAME_SIZE < sysSTACKEND) return NULL;
  // 動的変数領域（文字列・配列）がある場合のみ 12 バイト下へずらす
  memmove(&mem[sysVARSTART - FOR_FRAME_SIZE], &mem[sysVARSTART], sysFORSTART - sysVARSTART);
  sysVARSTART -= FOR_FRAME_SIZE;
  sysFORSTART -= FOR_FRAME_SIZE;
  invalidateVarCache();
  numForFrames++;
  fp = &mem[sysFORSTART];
  fp[11] = slot;
  return fp;
}

// 動的変数テーブル（sysVARSTART 〜 sysFORSTART）から検索する（直近キャッシュ優先）
static uint8_t *findVariable(const uint8_t *name, uint8_t len, uint8_t mask) {
  uint8_t *p = lastVarPtr;
  if (p && (p[2] & mask) && nameEq(p + 3, name, len))
    return p;
  p = &mem[sysVARSTART];
  uint8_t *end = &mem[sysFORSTART];
  while (p < end) {
    if ((p[2] & mask) && nameEq(p + 3, name, len)) {
      lastVarPtr = p;
      return p;
    }
    p += rd16(p);
  }
  return NULL;
}

static void deleteVariableAt(uint8_t *pos) {
  int len = rd16(pos);
  memmove(&mem[sysVARSTART] + len, &mem[sysVARSTART], pos - &mem[sysVARSTART]);
  sysVARSTART += len;
  invalidateVarCache();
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
    sp[5] |= SLOT_INIT;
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
      memmove(p + 3 + len, val, vlen);
      return true;
    }
  }
  // ゼロコピー参照が動的変数領域内を指す場合は、replaceVariable の移動前に計算スタックへ退避する
  bool pushed = false;
  if ((const uint8_t *)val >= &mem[sysVARSTART] && (const uint8_t *)val < &mem[sysFORSTART]) {
    if (!stackPushStr(val)) return false;
    val = stackGetStr();
    pushed = true;
  }
  uint8_t *d = replaceVariable(name, len, VAR_TYPE_STRING, VAR_TYPE_STRING, vlen);
  if (pushed) stackPopStr();
  if (!d) return false;
  memcpy(d, val, vlen);
  return true;
}

// 動的 FOR 変数の作成（ダイレクトモードの FOR ループ等で使用）
static bool storeDynForVariable(const uint8_t *name, uint8_t len, float start, float step, float end,
                                uint16_t lineOff, uint8_t tokOff) {
  uint8_t *d = replaceVariable(name, len, VAR_TYPE_NUM | VAR_TYPE_FORNEXT, VAR_TYPE_FORNEXT, DYN_FOR_SIZE);
  if (!d) return false;
  wrf(d, start);
  wrf(d + 4, step);
  wrf(d + 8, end);
  wr16(d + 12, lineOff);
  d[14] = tokOff;
  return true;
}

// 配列の作成（計算スタック上に各次元の要素数と次元数が積まれている）
static int createArray(const uint8_t *name, uint8_t len, bool isString) {
  int numDims = (int)stackPopNum();
  int dimsTop = sysSTACKEND;
  long numElements = 1;
  for (int i = 0; i < numDims; i++) {
    float fd = rdf(&mem[dimsTop - 4 * (i + 1)]);
    if (!floatInU16(fd, 1, MEMORY_SIZE))
      return (fd > (float)MEMORY_SIZE) ? ERROR_OUT_OF_MEMORY : ERROR_BAD_PARAMETER;
    int dim = (int)fd;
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
    float fi = stackPopNum();
    int arrayDim = rd16(*p);
    *p += 2;
    if (!floatInU16(fi, 1, (uint16_t)arrayDim))
      return ERROR_ARRAY_SUBSCRIPT_OUT_RANGE;
    int index = (int)fi;
    offset += base * (index - 1);
    base *= arrayDim;
  }
  *pOffset = offset;
  return ERROR_NONE;
}

// 配列変数を検索し、要素データ先頭 *pData と通し番号 *pOffset を返す（4 関数共用）
// 成功時、直近キャッシュ lastVarPtr に該当配列の変数ヘッダ先頭が入る。
static __attribute__((noinline)) int findArrayElem(const uint8_t *name, uint8_t len, uint8_t type,
                                                   int fastIdx, uint8_t **pData, int *pOffset) {
  uint8_t *p = findVariable(name, len, type);
  if (p == NULL) return ERROR_VARIABLE_NOT_FOUND;
  p += 3 + len;
  int ret = getArrayElemOffset(&p, pOffset, fastIdx);
  if (ret) return ret;
  *pData = p;
  return ERROR_NONE;
}

static uint8_t *skipStrElems(uint8_t *p, int offset) {
  while (offset) {
    if (*p++ == 0) offset--;
  }
  return p;
}

static int setNumArrayElem(const uint8_t *name, uint8_t len, float val, int fastIdx) {
  uint8_t *p;
  int offset;
  int ret = findArrayElem(name, len, VAR_TYPE_NUM_ARRAY, fastIdx, &p, &offset);
  if (ret) return ret;
  wrf(p + 4 * offset, val);
  return ERROR_NONE;
}

static int setStrArrayElem(const uint8_t *name, uint8_t len, int fastIdx) {
  int oldSTACKEND = sysSTACKEND;
  char *newValPtr = stackPopStr();
  int newValLen = (int)strlen(newValPtr);

  uint8_t *p;
  int offset;
  int ret = findArrayElem(name, len, VAR_TYPE_STR_ARRAY, fastIdx, &p, &offset);
  if (ret) return ret;
  uint8_t *p1 = lastVarPtr;                 // findArrayElem 成功直後の該当配列ヘッダ
  p = skipStrElems(p, offset);

  int bytesNeeded = newValLen - (int)strlen((char *)p);
  if (sysVARSTART - bytesNeeded < oldSTACKEND)
    return ERROR_OUT_OF_MEMORY;
  wr16(p1, (uint16_t)(rd16(p1) + bytesNeeded));
  if (bytesNeeded) {
    memmove(&mem[sysVARSTART - bytesNeeded], &mem[sysVARSTART], p - &mem[sysVARSTART]);
    if ((uint8_t *)newValPtr >= &mem[sysVARSTART] && (uint8_t *)newValPtr < p)
      newValPtr -= bytesNeeded;
    sysVARSTART -= bytesNeeded;
    invalidateVarCache();
  }
  memmove(p - bytesNeeded, newValPtr, newValLen + 1);
  return ERROR_NONE;
}

static float lookupNumArrayElem(const uint8_t *name, uint8_t len, int *error, int fastIdx) {
  uint8_t *p;
  int offset;
  *error = findArrayElem(name, len, VAR_TYPE_NUM_ARRAY, fastIdx, &p, &offset);
  return *error ? 0.0f : rdf(p + 4 * offset);
}

static char *lookupStrArrayElem(const uint8_t *name, uint8_t len, int *error, int fastIdx) {
  uint8_t *p;
  int offset;
  *error = findArrayElem(name, len, VAR_TYPE_STR_ARRAY, fastIdx, &p, &offset);
  return *error ? NULL : (char *)skipStrElems(p, offset);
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
// allowAlloc = false のときは既存スロットのみ再バインドし、稼働中の動的変数領域を破壊しない
static __attribute__((noinline)) void linkTokensOnly(bool allowAlloc) {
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
          if (allowAlloc && s < 0 && numSlots < MAX_NUM_SLOTS && sysSLOTSTART - SLOT_SIZE >= sysPROGEND + 16) {
            s = (int8_t)numSlots++;
            sysSLOTSTART -= SLOT_SIZE;
            sysFORSTART = sysVARSTART = sysSLOTSTART;
            uint8_t *sp = slotPtr((uint8_t)s);
            uint16_t off = (uint16_t)(name - mem);
            wrf(sp, 0.0f);
            sp[4] = (uint8_t)(off & 0xFF);
            sp[5] = (uint8_t)(((off >> 8) & 0x07) | ((uint8_t)(len - 1) << 3));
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
  invalidateVarCache();
  if (tokensLinked) {
    sysVARSTART = sysFORSTART = sysSLOTSTART;
    numForFrames = 0;
    for (uint8_t *sp = &mem[sysSLOTSTART]; sp < &mem[MEMORY_SIZE]; sp += SLOT_SIZE)
      sp[5] &= 0x3F;                        // SLOT_INIT と SLOT_FOR_ACTIVE のみクリア
    return;
  }
  numSlots = 0;
  numForFrames = 0;
  sysSLOTSTART = sysFORSTART = sysVARSTART = MEMORY_SIZE;
  linkTokensOnly(true);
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
  invalidateVarCache();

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
    uint16_t nameOff = slotNameOff(sp);
    uint8_t len = slotNameLen(sp);
    uint8_t flags = sp[5];
    uint8_t nameBuf[MAX_IDENT_LEN];
    memcpy(nameBuf, &mem[nameOff], len);

    // スロット 1 個（6B）を解放して動的変数領域を上へ詰める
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
   GOSUB スタック（1 エントリ 3 バイト: [行オフセット 2B][行内トークンオフセット 1B]）
 * **************************************************************************/
#define GOSUB_ENTRY_SIZE    3

static bool gosubStackPush(uint16_t lineOff, uint8_t tokOff) {
  if (sysSTACKEND + GOSUB_ENTRY_SIZE > sysVARSTART) return false;
  wr16(&mem[sysSTACKSTART], lineOff);
  mem[sysSTACKSTART + 2] = tokOff;
  sysSTACKSTART += GOSUB_ENTRY_SIZE;
  sysSTACKEND = sysSTACKSTART;
  return true;
}

static bool gosubStackPop(uint16_t *lineOff, uint8_t *tokOff) {
  if (sysSTACKSTART <= sysPROGEND) return false;
  sysSTACKSTART -= GOSUB_ENTRY_SIZE;
  sysSTACKEND = sysSTACKSTART;
  *lineOff = rd16(&mem[sysSTACKSTART]);
  *tokOff = mem[sysSTACKSTART + 2];
  return true;
}

/* **************************************************************************
   字句解析（ソース文字列 → 中間コード列）
   状態は tokenize() 内のローカル変数に保持し、静的 RAM 削減とレジスタ直展開による省 Flash を両立
 * **************************************************************************/
static int lastTokenizedLen;

// 単一文字演算子・区切り記号テーブル（tokenize の大型 switch を置換して省 Flash 化）
static const uint8_t singleOpChars[11] PROGMEM = { '(', ')', '+', '-', '*', '/', '=', ':', ';', ',', '?' };
static const uint8_t singleOpToks[11]  PROGMEM = {
  TOKEN_LBRACKET, TOKEN_RBRACKET, TOKEN_PLUS, TOKEN_MINUS, TOKEN_MULT, TOKEN_DIV, TOKEN_EQUALS,
  TOKEN_CMD_SEP, TOKEN_SEMICOLON, TOKEN_COMMA, TOKEN_PRINT
};

int tokenize(uint8_t *input, uint8_t *output, int outputSize) {
  if (outputSize <= 0) return ERROR_LEXER_TOO_LONG;
  uint8_t *in = input;
  uint8_t *out = output;
  uint8_t *outEnd = output + outputSize - 1;    // 末尾 TOKEN_EOL 用に 1 バイト予約
  uint8_t lastTok = 0;

  for (;;) {
    while (*in == ' ') in++;
    uint8_t c = *in;

    if (c == 0) {
      *out++ = TOKEN_EOL;
      lastTokenizedLen = (int)(out - output);
      return 0;
    }

    // 数値定数: [0-9.]+([eE][+-]?[0-9]+)?
    if (isdigit(c) || c == '.') {
      bool gotDecimal = false, gotDigit = false, gotExp = false;
      char numStr[MAX_NUMBER_LEN + 1];
      uint8_t numLen = 0;
      uint32_t iv = 0;
      do {
        if (numLen == MAX_NUMBER_LEN) return ERROR_LEXER_BAD_NUM;
        uint8_t ch = *in++;
        if (ch == '.') {
          if (gotDecimal) return ERROR_LEXER_BAD_NUM;
          gotDecimal = true;
        } else {
          gotDigit = true;
          iv = iv * 10 + (ch - '0');
        }
        numStr[numLen++] = ch;
      } while (isdigit(*in) || *in == '.');
      if (!gotDigit) return ERROR_LEXER_BAD_NUM;
      // 指数部（例: 1e+07 / 2.5E-4）を認識し STR$ 出力と VAL() の整合性を確保
      if (*in == 'e' || *in == 'E') {
        uint8_t *p = in + 1;
        if (*p == '+' || *p == '-') p++;
        if (isdigit(*p)) {
          gotExp = true;
          while (isdigit(*p)) p++;
          while (in < p) {
            if (numLen == MAX_NUMBER_LEN) return ERROR_LEXER_BAD_NUM;
            numStr[numLen++] = *in++;
          }
        }
      }
      numStr[numLen] = 0;

      uint8_t emitted, payLen = 4;
      uint32_t raw;
      if (!gotDecimal && !gotExp && numLen <= 9) {
        bool isJumpNum = (lastTok == TOKEN_GOTO || lastTok == TOKEN_GOSUB || lastTok == TOKEN_THEN);
        raw = iv;
        if (iv < 256 && !isJumpNum) {
          emitted = TOKEN_BYTE; payLen = 1;
        } else if (iv < 65536UL) {
          emitted = TOKEN_WORD; payLen = 2;
        } else {
          emitted = TOKEN_INTEGER;
        }
      } else {
        emitted = TOKEN_NUMBER;
        float fv = host_strToFloat(numStr);
        memcpy(&raw, &fv, 4);
      }
      if (out + 1 + payLen > outEnd) return ERROR_LEXER_TOO_LONG;
      *out++ = lastTok = emitted;
      memcpy(out, &raw, payLen);
      out += payLen;
      continue;
    }

    // 識別子またはキーワード: [a-zA-Z][a-zA-Z0-9]*[$]
    if (isalpha(c)) {
      char identStr[MAX_IDENT_LEN + 1];
      uint8_t identLen = 0;
      identStr[identLen++] = *in++;
      while (isalnum(*in) || *in == '$') {
        if (identLen < MAX_IDENT_LEN) identStr[identLen++] = *in;
        in++;
      }
      identStr[identLen] = 0;

      const char *kw = keywordPtr(FIRST_IDENT_TOKEN);
      uint8_t matched = 0;
      for (uint8_t t = FIRST_IDENT_TOKEN; t <= LAST_IDENT_TOKEN; t++) {
        if (strcasecmp_P(identStr, kw) == 0) { matched = t; break; }
        kw += strlen_P(kw) + 1;
      }
      if (matched) {
        if (out >= outEnd) return ERROR_LEXER_TOO_LONG;
        *out++ = lastTok = matched;
        if (matched == TOKEN_REM) {
          while (*in == ' ') in++;
          int n = (int)strlen((char *)in);
          if (outEnd - out < n + 2) return ERROR_LEXER_TOO_LONG;
          *out++ = TOKEN_STRING;
          memcpy(out, in, n + 1);
          out += n + 1;
          in += n;
        }
        continue;
      }

      // 変数名（'$' は末尾のみ可）
      char *dollarPos = strchr(identStr, '$');
      if (dollarPos && dollarPos != &identStr[identLen - 1]) return ERROR_LEXER_UNEXPECTED_INPUT;
      if (outEnd - out < 1 + identLen) return ERROR_LEXER_TOO_LONG;
      *out++ = lastTok = TOKEN_IDENT;
      memcpy(out, identStr, identLen);
      out[identLen - 1] |= 0x80;
      out += identLen;
      continue;
    }

    // 文字列リテラル: "..."（"" はエスケープされた " 1 文字）
    if (c == '"') {
      if (out >= outEnd) return ERROR_LEXER_TOO_LONG;
      *out++ = lastTok = TOKEN_STRING;
      in++;
      for (;;) {
        if (!*in) return ERROR_LEXER_UNTERMINATED_STRING;
        if (*in == '"') {
          if (in[1] != '"') break;
          in++;
        }
        if (out >= outEnd) return ERROR_LEXER_TOO_LONG;
        *out++ = *in++;
      }
      in++;
      if (out >= outEnd) return ERROR_LEXER_TOO_LONG;
      *out++ = 0;
      continue;
    }

    // 演算子・区切り記号
    uint8_t t = 0;
    if (c == '>') {
      if (in[1] == '=') { t = TOKEN_GT_EQ; in++; }
      else t = TOKEN_GT;
    } else if (c == '<') {
      if (in[1] == '>') { t = TOKEN_NOT_EQ; in++; }
      else if (in[1] == '=') { t = TOKEN_LT_EQ; in++; }
      else t = TOKEN_LT;
    } else {
      for (uint8_t i = 0; i < 11; i++) {
        if (c == pgm_read_byte(&singleOpChars[i])) {
          t = pgm_read_byte(&singleOpToks[i]);
          break;
        }
      }
    }
    if (!t) return ERROR_LEXER_UNEXPECTED_INPUT;
    in++;
    if (out >= outEnd) return ERROR_LEXER_TOO_LONG;
    *out++ = lastTok = t;
  }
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
  if (curToken == TOKEN_RBRACKET && fastIdx) {
    nextTok();
    if (executeMode) {
      // IEEE754 上位 16bit で 1.0f <= idx0 < 32768.0f（非 NaN）を 5 サイクルで判定
      uint16_t hi16;
      memcpy(&hi16, (const uint8_t *)&idx0 + 2, 2);
      *fastIdx = (hi16 >= 0x3F80U && hi16 < 0x4700U) ? (int)idx0 : 0;
    }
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

// 1 引数数学関数テーブル（TOKEN_SIN〜TOKEN_LOG に対応、PROGMEM 配置で分岐コードを削減）
// ※AVR <math.h> の sin/cos 等は double (*)(double)（32bit 単精度）宣言のため double で統一
typedef double (*MathFn)(double);
static const MathFn mathFns[6] PROGMEM = { sin, cos, tan, exp, sqrt, log };

// STR$ 用の一時変換バッファ（16B）を parseFnCallExpr から分離し、関数入れ子時のスタック消費を -16B/段 削減
static __attribute__((noinline)) bool pushFloatAsStr(float f) {
  char buf[16];
  return stackPushStr(host_floatToStr(f, buf));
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
        *out = fastFloor(argNums[0]);
        break;
      case TOKEN_STR:
        if (!pushFloatAsStr(argNums[0]))
          return ERROR_OUT_OF_MEMORY;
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
          if (val) {
            sysSTACKEND = oldStackEnd;
            return (val == ERROR_LEXER_TOO_LONG) ? ERROR_OUT_OF_MEMORY : ERROR_IN_VAL_INPUT;
          }
          tokenBuffer = &mem[sysSTACKEND];
          sysSTACKEND += lastTokenizedLen;
          nextTok();
          float f = 0.0f;
          val = parseExpression(&f);
          bool trailing = (curToken != TOKEN_EOL);
          curToken = savedTok;
          tokenBuffer = savedBuf;
          sysSTACKEND = oldStackEnd;
          if (val & ERROR_MASK) return (val == ERROR_OUT_OF_MEMORY) ? val : ERROR_IN_VAL_INPUT;
          if (!IS_TYPE_NUM(val)) return ERROR_EXPR_EXPECTED_NUM;
          if (trailing) return ERROR_IN_VAL_INPUT;
          stackPopStr();
          *out = f;
        }
        break;
      case TOKEN_LEFT:
      case TOKEN_RIGHT:
        tmp = (int)argNums[1];
        if (tmp < 0) return ERROR_STR_SUBSCRIPT_OUT_RANGE;
        if (!stackSubStr(1, tmp, op == TOKEN_RIGHT ? 1 : 0))
          return ERROR_OUT_OF_MEMORY;
        break;
      case TOKEN_MID: {
          int start = (int)argNums[1];
          tmp = (int)argNums[2];
          if (tmp < 0 || start < 1) return ERROR_STR_SUBSCRIPT_OUT_RANGE;
          if (!stackSubStr(start, tmp, 2))
            return ERROR_OUT_OF_MEMORY;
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
      case TOKEN_ASC:  *out = (float)(uint8_t)stackPopStr()[0]; break;
      case TOKEN_CHR: {
          if (!floatInU16(argNums[0], 0, 255)) return ERROR_BAD_PARAMETER;
          char str[2] = { (char)(uint8_t)argNums[0], 0 };
          if (!stackPushStr(str)) return ERROR_OUT_OF_MEMORY;
        }
        break;
      default:
        if (op >= TOKEN_SIN && op <= TOKEN_LOG) {
          MathFn fn = (MathFn)pgm_read_word(&mathFns[op - TOKEN_SIN]);
          *out = (float)fn((double)argNums[0]);
          break;
        }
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
        if (!stackPushStrRef(str)) return ERROR_OUT_OF_MEMORY;
      } else {
        *out = lookupNumArrayElem(name, len, &error, fastIdx);
        if (error) return error;
      }
    }
  } else if (executeMode) {
    if (isStr) {
      uint8_t *p = findVariable(name, len, VAR_TYPE_STRING);
      if (!p) return ERROR_VARIABLE_NOT_FOUND;
      if (!stackPushStrRef((char *)(p + 3 + len))) return ERROR_OUT_OF_MEMORY;
    } else {
      int8_t s = findNumSlot(name, len);
      if (s >= 0) {
        uint8_t *sp = slotPtr((uint8_t)s);
        if (!(sp[5] & SLOT_INIT)) return ERROR_VARIABLE_NOT_FOUND;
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
  if (executeMode && !stackPushStrRef(s))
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
    tokenBuffer += slotNameLen(sp);         // 変数名バイト列を一気にスキップ
    nextTok();
    if (executeMode) {
      if (!(sp[5] & SLOT_INIT)) return ERROR_VARIABLE_NOT_FOUND;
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
      if (executeMode) *out = nextRndFloat();
      return TYPE_NUMBER;
    case TOKEN_INKEY:
      nextTok();
      if (executeMode) {
        char str[2] = { (char)host_getKey(), 0 };
        if (!stackPushStr(str)) return ERROR_OUT_OF_MEMORY;
      }
      return TYPE_STRING;
    case TOKEN_MINUS:
    case TOKEN_NOT:       return parseUnaryNumExp(out);
    default:
      // 引数を持つ組み込み関数（tokenFormat の引数数ビット != 0）を一括ディスパッチ
      if (curToken >= FIRST_IDENT_TOKEN && curToken <= LAST_IDENT_TOKEN &&
#if !GPIO
          curToken != TOKEN_PINREAD && curToken != TOKEN_ANALOGRD &&
#endif
          (pgm_read_byte(&tokenFormat[curToken - FIRST_NON_ALPHA_TOKEN]) & TKN_ARGS_NUM_MASK))
        return parseFnCallExpr(out);
      return ERROR_UNEXPECTED_TOKEN;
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
        if (executeMode && !stackAdd2Strs()) return ERROR_OUT_OF_MEMORY;
      }
      else if (binOp >= TOKEN_EQUALS && binOp <= TOKEN_LT_EQ) {
        if (executeMode) {
          static const uint8_t strCmpMask[6] PROGMEM = { 1, 2, 4, 6, 3, 5 }; // =, >, <, <>, >=, <=
          char *r = stackPopStr();
          char *l = stackPopStr();
          int c = strcmp(l, r);
          uint8_t m = (c == 0) ? 1 : (c > 0 ? 2 : 4);
          *lhsNum = (pgm_read_byte(&strCmpMask[binOp - TOKEN_EQUALS]) & m) ? 1.0f : 0.0f;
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
  if (executeMode) {
    if (!floatInU16(f, 0, 65535))
      return (f > 65535.0f) ? ERROR_LINE_NUM_TOO_BIG : ERROR_BAD_LINE_NUM;
    *out = (uint16_t)f;
  }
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
// tokOff は行先頭（またはダイレクトモードの activeInputBuf 先頭）からの 1B 相対オフセット（0〜254）
static void getNextStmtPos(uint16_t *lineOff, uint8_t *tokOff) {
  if (curLine == NULL) {
    *lineOff = DIRECT_LINE_OFF;
    // ':' なら次のトークン位置、行末なら TOKEN_EOL 位置を指す
    *tokOff = (uint8_t)((curToken == TOKEN_CMD_SEP ? tokenBuffer : tokenBuffer - 1) - activeInputBuf);
    return;
  }
  if (curToken == TOKEN_CMD_SEP) {
    *lineOff = (uint16_t)(curLine - mem);
    *tokOff = (uint8_t)(tokenBuffer - curLine);
  } else {
    // 行末にある FOR / GOSUB は次の行の先頭を直接指すことで EOL 処理を省く
    uint8_t *nextLine = curLine + *curLine;
    if (nextLine < &mem[sysPROGEND]) {
      *lineOff = (uint16_t)(nextLine - mem);
      *tokOff = 3;
    } else {
      *lineOff = (uint16_t)(curLine - mem);
      *tokOff = (uint8_t)((tokenBuffer - 1) - curLine);
    }
  }
}

// 保存しておいたオフセット位置から実行を再開する
static void resumeAt(uint16_t lineOff, uint8_t tokOff) {
  jumped = true;
  if (lineOff == DIRECT_LINE_OFF) {
    curLine = NULL;
    lineNumber = 0;
    tokenBuffer = activeInputBuf + tokOff;
  } else {
    curLine = &mem[lineOff];
    lineNumber = rd16(curLine + 1);
    tokenBuffer = curLine + tokOff;
  }
  nextTok();
}

static uint8_t *findJumpTarget(uint16_t target) {
  return findProgLine(target, (curLine && lineNumber < target) ? curLine : &mem[0]);
}

// GOTO / GOSUB 共通の飛び先解決（P-CODE リンク済みアドレスは O(1) で取得）
static __attribute__((noinline)) int readJumpTarget(uint8_t **dest) {
  if (curToken == PCODE_LINE_ADDR) {
    uint16_t off = rd16(tokenBuffer);
    tokenBuffer += 2;
    nextTok();
    *dest = &mem[off];
    return 0;
  }
  uint16_t target = 0;
  int val = expectUint(&target);
  if (val) return val;
  if (executeMode) {
    if (target == 0) return ERROR_BAD_LINE_NUM;
    *dest = findJumpTarget(target);
  }
  return 0;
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
  uint8_t *dest = NULL;
  int val = readJumpTarget(&dest);
  if (val) return val;
  if (executeMode) gotoLine(dest);
  return 0;
}

static int parse_GOSUB() {
  nextTok();
  uint8_t *dest = NULL;
  int val = readJumpTarget(&dest);
  if (val) return val;
  if (executeMode) {
    uint16_t lineOff;
    uint8_t tokOff;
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
    if (!(f >= 0.0f && f <= 2147483647.0f)) return ERROR_BAD_PARAMETER;
    long ms = (long)f;
    host_showBuffer();
    if (host_sleep(ms)) return ERROR_BREAK_PRESSED;
  }
  return 0;
}

static int parse_LIST() {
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
    // 文字列リテラル／文字列変数は stackPushStrRef によりゼロコピーで出力される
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
    if (!floatInU16(f1, 0, 255) || !floatInU16(f2, 0, 255))
      return ERROR_BAD_PARAMETER;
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

// INPUT 文の 1 行読み込み共通ヘルパ（execFastSlotAssign / parseAssignment 共用）
static __attribute__((noinline)) int readInputValue(bool isStr, float *numOut) {
  char *inputStr = host_readLine(true);
  if (!inputStr) return ERROR_BREAK_PRESSED;
  if (isStr) {
    if (!stackPushStr(inputStr)) return ERROR_OUT_OF_MEMORY;
  } else {
    *numOut = host_strToFloat(inputStr);
  }
  host_newLine();
  host_showBuffer();
  return 0;
}

// P-CODE リンク済み単純数値変数への高速代入（線形探索・スタック操作なし）
static int execFastSlotAssign(bool inputStmt) {
  uint8_t *sp = slotPtr(curToken & PCODE_VAR_MASK);
  tokenBuffer += slotNameLen(sp);           // 変数名をスキップ
  nextTok();
  float num = 0.0f;
  if (inputStmt) {
    if (executeMode) {
      int err = readInputValue(false, &num);
      if (err) return err;
    }
  } else {
    if (curToken != TOKEN_EQUALS) return ERROR_UNEXPECTED_TOKEN;
    nextTok();
    int val = expectNumber(&num);
    if (val) return val;
  }
  if (executeMode) {
    wrf(sp, num);
    sp[5] |= SLOT_INIT;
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
      int err = readInputValue(isStr, &num);
      if (err) return err;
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

// 定数行番号トークン（TOKEN_BYTE / TOKEN_WORD / TOKEN_INTEGER）を読み取る共通補助関数
static __attribute__((noinline)) int readConstLineNum(uint16_t *out) {
  if (curToken == TOKEN_INTEGER) return ERROR_LINE_NUM_TOO_BIG;
  if (curToken == TOKEN_BYTE) {
    *out = *tokenBuffer++;
  } else {
    *out = rd16(tokenBuffer);
    tokenBuffer += 2;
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
  if (curToken == PCODE_LINE_ADDR || curToken == TOKEN_BYTE ||
      curToken == TOKEN_WORD || curToken == TOKEN_INTEGER) {
    uint8_t *dest = NULL;
    if (curToken == PCODE_LINE_ADDR) {
      dest = &mem[rd16(tokenBuffer)];
      tokenBuffer += 2;
    } else {
      uint16_t target = 0;
      val = readConstLineNum(&target);
      if (val) return val;
      if (executeMode && cond != 0.0f) {
        if (target == 0) return ERROR_BAD_LINE_NUM;
        dest = findJumpTarget(target);
      }
    }
    if (executeMode) {
      if (cond != 0.0f) gotoLine(dest);
      else curToken = TOKEN_EOL;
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

  int8_t slot = -1;
  uint8_t *sp = NULL;
  const uint8_t *name = NULL;
  uint8_t len = 0;
  if (IS_PCODE_VAR(curToken)) {
    slot = (int8_t)(curToken & PCODE_VAR_MASK);
    sp = slotPtr((uint8_t)slot);
    tokenBuffer += slotNameLen(sp);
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
    uint16_t lineOff;
    uint8_t tokOff;
    getNextStmtPos(&lineOff, &tokOff);
    if (slot < 0 && numSlots > 0) {
      slot = findNumSlot(name, len);
      if (slot >= 0) sp = slotPtr((uint8_t)slot);
    }
    if (sp) {
      uint8_t *fp = allocSlotForFrame((uint8_t)slot);
      if (!fp) return ERROR_OUT_OF_MEMORY;
      wrf(sp, start);
      sp[5] |= SLOT_INIT | SLOT_FOR_ACTIVE;
      wrf(fp, step);
      wrf(fp + 4, end);
      wr16(fp + 8, lineOff);
      fp[10] = tokOff;
    } else {
      if (!storeDynForVariable(name, len, start, step, end, lineOff, tokOff))
        return ERROR_OUT_OF_MEMORY;
    }
  }
  return 0;
}

// FOR ループ 1 ステップ更新（valPtr: float値, fp: [step(4)][end(4)][lineOff(2)][tokOff(1)]）
// 継続なら resumeAt() を呼んで true、終了なら false を返す（スロット/動的 FOR 共用）
static __attribute__((noinline)) bool advanceForLoop(uint8_t *valPtr, uint8_t *fp) {
  float v = rdf(valPtr) + rdf(fp);
  wrf(valPtr, v);
  if ((fp[3] & 0x80) ? (v >= rdf(fp + 4)) : (v <= rdf(fp + 4))) {
    resumeAt(rd16(fp + 8), fp[10]);
    return true;
  }
  return false;
}

// スロット変数の FOR ループ 1 ステップ更新（P-CODE / 名前検索の両方で共用）
static int stepSlotFor(uint8_t slot) {
  uint8_t *sp = slotPtr(slot);
  uint8_t flags = sp[5];
  if (!(flags & SLOT_INIT)) return ERROR_VARIABLE_NOT_FOUND;
  if (!(flags & SLOT_FOR_ACTIVE)) return ERROR_NEXT_WITHOUT_FOR;
  if (!advanceForLoop(sp, findSlotForFrame(slot)))
    sp[5] &= ~SLOT_FOR_ACTIVE;
  return 0;
}

static int parse_NEXT() {
  nextTok();
  if (IS_PCODE_VAR(curToken)) {
    // P-CODE 高速パス: スロット番号から直接ループ更新・分岐
    uint8_t slot = curToken & PCODE_VAR_MASK;
    tokenBuffer += slotNameLen(slotPtr(slot));
    nextTok();
    return executeMode ? stepSlotFor(slot) : 0;
  }

  if (curToken != TOKEN_IDENT) return ERROR_UNEXPECTED_TOKEN;
  const uint8_t *name;
  uint8_t len;
  bool isStr;
  readIdent(&name, &len, &isStr);
  if (isStr) return ERROR_UNEXPECTED_TOKEN;

  if (executeMode) {
    int8_t s = findNumSlot(name, len);
    if (s >= 0) return stepSlotFor((uint8_t)s);
    uint8_t *p = findVariable(name, len, VAR_TYPE_NUM | VAR_TYPE_FORNEXT);
    if (p == NULL) return ERROR_VARIABLE_NOT_FOUND;
    if (p[2] != VAR_TYPE_FORNEXT) return ERROR_NEXT_WITHOUT_FOR;
    uint8_t *d = p + 3 + len;
    if (!advanceForLoop(d, d + 4))
      p[2] = VAR_TYPE_NUM;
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

#if EXTERNAL_EEPROM
  char fileName[MAX_IDENT_LEN + 1];
#endif
  if (gotFileName) {
#if EXTERNAL_EEPROM
    size_t nlen = strlen(stackGetStr());
    if (nlen == 0 || nlen > MAX_IDENT_LEN) return ERROR_BAD_PARAMETER;
    strcpy(fileName, stackPopStr());
#else
    return ERROR_BAD_PARAMETER;
#endif
  }

  if (op == TOKEN_SAVE) {
    bool wasLinked = tokensLinked;
    unlinkTokens();                         // 保存時は標準トークンに戻して書き込む
    bool ok;
#if EXTERNAL_EEPROM
    ok = gotFileName ? host_saveExtEEPROM(fileName) : host_saveProgram(autoexec);
#else
    ok = host_saveProgram(autoexec);
#endif
    if (wasLinked && curLine) linkTokensOnly(false);
    return ok ? 0 : ERROR_OUT_OF_MEMORY;
  }
  if (op == TOKEN_DELETE) {
    if (!gotFileName) return ERROR_UNEXPECTED_CMD;
#if EXTERNAL_EEPROM
    return host_removeExtEEPROM(fileName) ? 0 : ERROR_BAD_PARAMETER;
#else
    return ERROR_BAD_PARAMETER;
#endif
  }
  // TOKEN_LOAD
  prepareForEdit();
#if EXTERNAL_EEPROM
  bool ok = gotFileName ? host_loadExtEEPROM(fileName) : host_loadProgram();
#else
  bool ok = host_loadProgram();
#endif
  if (!ok) return ERROR_BAD_PARAMETER;
  clearVarsAndSlots();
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
          uint16_t lineOff;
          uint8_t tokOff;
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
            clearVarsAndSlots();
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

static __attribute__((noinline)) void clearVarsAndSlots() {
  tokensLinked = false;
  numSlots = 0;
  numForFrames = 0;
  sysSLOTSTART = sysFORSTART = sysVARSTART = MEMORY_SIZE;
  invalidateVarCache();
  clearRunState();
}

// ダイレクトモードの前回入力バッファを指していた FOR / GOSUB の戻り先を無効化する
static void invalidateBufferPointers() {
  for (uint8_t *fp = &mem[sysFORSTART]; fp < &mem[sysSLOTSTART]; fp += FOR_FRAME_SIZE) {
    if (rd16(fp + 8) == DIRECT_LINE_OFF)
      slotPtr(fp[11])[5] &= ~SLOT_FOR_ACTIVE;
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
  if (avail > 255) avail = 255;             // 1B 相対 tokOff の安全上限に収める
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
    int lerr = readConstLineNum(&gotLineNumber);
    if (lerr) return lerr;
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
  clearVarsAndSlots();
  memset(&mem[0], 0, MEMORY_SIZE);
  lineNumber = 0;
}

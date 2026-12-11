/*
    @file basic.h
    @brief BASIC インタプリタ本体の定義（トークン・P-CODE 命令・エラー番号・メモリ配置）
           CardKB + I2C OLED(128x32 / 128x64) 向けに改造した Arduino BASIC
    参考元: https://github.com/robinhedwards/ArduinoBASIC

    @author Kei Takagi
    @date 2020.03.06

    Copyright (c) 2019 Kei Takagi
*/

#ifndef _BASIC_H
#define _BASIC_H
#include <stdint.h>

// ---------------------------------------------------------------------------
// GPIO 命令（PIN / PINMODE / PINREAD / ANALOGRD）の有効化
//   0 ... 無効（CardKB のキーマトリクスと端子が競合するため既定は無効）
//   1 ... 有効（端子の競合を理解した上で使用すること）
// ---------------------------------------------------------------------------
#define GPIO                    0

// ---------------------------------------------------------------------------
// 中間コード（トークン）および P-CODE 命令番号
//   プログラムは標準トークン（0〜74）の列として mem[] / EEPROM に保存される。
//   既存の保存プログラムとの互換性を保つため、既存番号（0〜4, 8〜72）は変更しない。
//
//   RUN 実行時には P-CODE リンカ（compilePCode）がプログラム領域を走査し、
//   単純数値変数を「スロット番号付き命令（0x80〜0xBF）」へ、定数行番号への
//   分岐（GOTO / GOSUB / THEN 行番号）を「メモリアドレス直指定（PCODE_LINE_ADDR）」
//   へその場で書き換える。編集時・SAVE 時には元の標準トークンへ自動復元される。
// ---------------------------------------------------------------------------
#define TOKEN_EOL               0   // 行末
#define TOKEN_IDENT             1   // 識別子（直後に名前。最終文字は bit7=1）
#define TOKEN_INTEGER           2   // 32bit 整数定数（直後に int32_t 4バイト）
#define TOKEN_NUMBER            3   // 浮動小数点定数（直後に float 4バイト）
#define TOKEN_STRING            4   // 文字列定数（直後に NUL 終端文字列）
#define TOKEN_BYTE              5   // 8bit 整数定数（直後に uint8_t 1バイト）
#define TOKEN_WORD              6   // 16bit 整数定数（直後に uint16_t 2バイト）
#define PCODE_LINE_ADDR         7   // P-CODE: 分岐先の mem[] オフセット（直後に uint16_t 2バイト）

// P-CODE: リンク済み単純数値変数（0x80 | スロット番号 0〜63、直後に変数名）
#define PCODE_VAR_BASE          0x80
#define PCODE_VAR_MASK          0x3F
#define IS_PCODE_VAR(t)         (((t) & 0xC0) == PCODE_VAR_BASE)

#define TOKEN_LBRACKET          8
#define TOKEN_RBRACKET          9
#define TOKEN_PLUS              10
#define TOKEN_MINUS             11
#define TOKEN_MULT              12
#define TOKEN_DIV               13
#define TOKEN_EQUALS            14
#define TOKEN_GT                15
#define TOKEN_LT                16
#define TOKEN_NOT_EQ            17
#define TOKEN_GT_EQ             18
#define TOKEN_LT_EQ             19
#define TOKEN_CMD_SEP           20
#define TOKEN_SEMICOLON         21
#define TOKEN_COMMA             22
#define TOKEN_AND               23  // ここから英字キーワード（FIRST_IDENT_TOKEN）
#define TOKEN_OR                24
#define TOKEN_NOT               25
#define TOKEN_PRINT             26
#define TOKEN_LET               27
#define TOKEN_LIST              28
#define TOKEN_RUN               29
#define TOKEN_GOTO              30
#define TOKEN_REM               31
#define TOKEN_STOP              32
#define TOKEN_INPUT             33
#define TOKEN_CONT              34
#define TOKEN_IF                35
#define TOKEN_THEN              36
#define TOKEN_LEN               37
#define TOKEN_VAL               38
#define TOKEN_RND               39
#define TOKEN_INT               40
#define TOKEN_STR               41
#define TOKEN_FOR               42
#define TOKEN_TO                43
#define TOKEN_STEP              44
#define TOKEN_NEXT              45
#define TOKEN_MOD               46
#define TOKEN_NEW               47
#define TOKEN_GOSUB             48
#define TOKEN_RETURN            49
#define TOKEN_DIM               50
#define TOKEN_LEFT              51
#define TOKEN_RIGHT             52
#define TOKEN_MID               53
#define TOKEN_CLS               54
#define TOKEN_PAUSE             55
#define TOKEN_POSITION          56
#define TOKEN_PIN               57
#define TOKEN_PINMODE           58
#define TOKEN_INKEY             59
#define TOKEN_SAVE              60
#define TOKEN_LOAD              61
#define TOKEN_PINREAD           62
#define TOKEN_ANALOGRD          63
#define TOKEN_DIR               64
#define TOKEN_DELETE            65
#define TOKEN_SIN               66
#define TOKEN_COS               67
#define TOKEN_TAN               68
#define TOKEN_EXP               69
#define TOKEN_SQRT              70
#define TOKEN_LOG               71
#define TOKEN_IMG               72
#define TOKEN_ASC               73
#define TOKEN_CHR               74  // 英字キーワードの最後（LAST_IDENT_TOKEN）

#define FIRST_IDENT_TOKEN       23
#define LAST_IDENT_TOKEN        74
#define FIRST_NON_ALPHA_TOKEN   8
#define LAST_NON_ALPHA_TOKEN    22

// ---------------------------------------------------------------------------
// エラー番号（errorTable[] の添字）
// ---------------------------------------------------------------------------
#define ERROR_NONE                      0
// 構文解析時のエラー
#define ERROR_LEXER_BAD_NUM             1
#define ERROR_LEXER_TOO_LONG            2
#define ERROR_LEXER_UNEXPECTED_INPUT    3
#define ERROR_LEXER_UNTERMINATED_STRING 4
#define ERROR_EXPR_MISSING_BRACKET      5
#define ERROR_UNEXPECTED_TOKEN          6
#define ERROR_EXPR_EXPECTED_NUM         7
#define ERROR_EXPR_EXPECTED_STR         8
#define ERROR_LINE_NUM_TOO_BIG          9
// 実行時のエラー
#define ERROR_OUT_OF_MEMORY             10
#define ERROR_EXPR_DIV_ZERO             11
#define ERROR_VARIABLE_NOT_FOUND        12
#define ERROR_UNEXPECTED_CMD            13
#define ERROR_BAD_LINE_NUM              14
#define ERROR_BREAK_PRESSED             15
#define ERROR_NEXT_WITHOUT_FOR          16
#define ERROR_STOP_STATEMENT            17
#define ERROR_MISSING_THEN              18
#define ERROR_RETURN_WITHOUT_GOSUB      19
#define ERROR_WRONG_ARRAY_DIMENSIONS    20
#define ERROR_ARRAY_SUBSCRIPT_OUT_RANGE 21
#define ERROR_STR_SUBSCRIPT_OUT_RANGE   22
#define ERROR_IN_VAL_INPUT              23
#define ERROR_BAD_PARAMETER             24

#define MAX_IDENT_LEN           8   // 識別子・ファイル名の最大文字数
#define MAX_NUMBER_LEN          14  // 数値定数の最大文字数（指数表記 1.234567e+38 等に対応）

// ---------------------------------------------------------------------------
// BASIC 用メモリ（1280 バイト）の配置
//
//   mem[0]                                                                     mem[MEMORY_SIZE]
//   +-----------+-------------+--------------+------+-------------+------------+--------------+
//   | プログラム | GOSUBスタック | 計算スタック→ | 空き | ←動的変数表  | FORフレーム | 数値スロット表 |
//   +-----------+-------------+--------------+------+-------------+------------+--------------+
//   ^0          ^sysPROGEND   ^sysSTACKSTART ^sysSTACKEND ^sysVARSTART ^sysFORSTART ^sysSLOTSTART
//
//   ※内蔵 EEPROM(1KB) への SAVE は 1021 バイトまでのプログラムに限られる。
// ---------------------------------------------------------------------------
#define MEMORY_SIZE             1280
extern uint8_t mem[];
extern int sysPROGEND;
extern int sysVARSTART;

extern uint16_t lineNumber;     // 実行中の行番号（0 = ダイレクトモード）

const char *getErrorMsg(uint8_t err);   // PROGMEM 上のエラーメッセージ文字列を返す

void reset();
int  tokenize(uint8_t *input, uint8_t *output, int outputSize);
int  processInput(uint8_t *tokenBuf);
uint8_t *getInputTokenBuf(int *availSize);
void basic_seedRnd(uint16_t entropy);   // 乱数シードへエントロピーを混合
bool validateProgram(uint16_t len);     // ロード済みプログラム領域の構造整合性を検証

// 行編集（host_readLine の ↑↓ キー・TAB 補完・Fn ショートカット）用
uint16_t    findEditLine(uint16_t n, int8_t dir, bool inclusive);
void        printProgLine(uint16_t lineNum);
const char *findKeywordMatch(const char *prefix, uint8_t len, uint8_t *matchIdx, char *suffixChar);
const char *getKeywordPgm(uint8_t tok);

#endif

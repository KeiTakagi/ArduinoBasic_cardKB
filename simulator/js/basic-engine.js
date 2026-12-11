/**
 * basic-engine.js
 * ArduinoBASIC_CardKB (basic.cpp / basic.h / host.cpp 数値整形) の忠実移植 + 非同期ステップデバッガ VM
 *
 * 再現仕様:
 *  - 1,280 バイト単一メモリ配列 mem[] (DataView リトルエンディアン + IEEE754 単精度 float32)
 *  - In-Place P-CODE リンカ (0x80|slot 単純数値変数スロット6B・最大63個, PCODE_LINE_ADDR 定数行オフセット分岐)
 *  - FOR 専用フレーム再利用 (12B) / GOSUB スタック (3B) / 動的変数・多次元数値配列・文字列配列
 *  - 1文単位・1行単位・Step Over・Step Out・条件付きブレークポイント・ウォッチ式評価・実行中変数のライブ編集
 */
(function (global) {
  'use strict';

  const MEMORY_SIZE = 1280;
  const TOKEN_BUF_SIZE = 255;
  const MAX_IDENT_LEN = 8;
  const MAX_NUMBER_LEN = 14;
  const DIRECT_LINE_OFF = 0xFFFF;

  // ---- トークン番号 (basic.h と完全一致) ----
  const T = {
    EOL: 0,
    IDENT: 1,
    INTEGER: 2,
    NUMBER: 3,
    STRING: 4,
    BYTE: 5,
    WORD: 6,
    PCODE_LINE_ADDR: 7,

    LBRACKET: 8,
    RBRACKET: 9,
    PLUS: 10,
    MINUS: 11,
    MULT: 12,
    DIV: 13,
    EQUALS: 14,
    GT: 15,
    LT: 16,
    NOT_EQ: 17,
    GT_EQ: 18,
    LT_EQ: 19,
    CMD_SEP: 20,
    SEMICOLON: 21,
    COMMA: 22,

    AND: 23,
    OR: 24,
    NOT: 25,
    PRINT: 26,
    LET: 27,
    LIST: 28,
    RUN: 29,
    GOTO: 30,
    REM: 31,
    STOP: 32,
    INPUT: 33,
    CONT: 34,
    IF: 35,
    THEN: 36,
    LEN: 37,
    VAL: 38,
    RND: 39,
    INT: 40,
    STR: 41,
    FOR: 42,
    TO: 43,
    STEP: 44,
    NEXT: 45,
    MOD: 46,
    NEW: 47,
    GOSUB: 48,
    RETURN: 49,
    DIM: 50,
    LEFT: 51,
    RIGHT: 52,
    MID: 53,
    CLS: 54,
    PAUSE: 55,
    POSITION: 56,
    PIN: 57,
    PINMODE: 58,
    INKEY: 59,
    SAVE: 60,
    LOAD: 61,
    PINREAD: 62,
    ANALOGRD: 63,
    DIR: 64,
    DELETE: 65,
    SIN: 66,
    COS: 67,
    TAN: 68,
    EXP: 69,
    SQRT: 70,
    LOG: 71,
    IMG: 72,
    ASC: 73,
    CHR: 74
  };

  const FIRST_NON_ALPHA_TOKEN = 8;
  const FIRST_IDENT_TOKEN = 23;
  const LAST_IDENT_TOKEN = 74;

  const PCODE_VAR_BASE = 0x80;
  const PCODE_VAR_MASK = 0x3F;
  const isPcodeVar = (tok) => ((tok & 0xC0) === PCODE_VAR_BASE);

  // ---- エラー番号・メッセージ (basic.h / basic.cpp と完全一致) ----
  const ERR = {
    NONE: 0,
    LEXER_BAD_NUM: 1,
    LEXER_TOO_LONG: 2,
    LEXER_UNEXPECTED_INPUT: 3,
    LEXER_UNTERMINATED_STRING: 4,
    EXPR_MISSING_BRACKET: 5,
    UNEXPECTED_TOKEN: 6,
    EXPR_EXPECTED_NUM: 7,
    EXPR_EXPECTED_STR: 8,
    LINE_NUM_TOO_BIG: 9,
    OUT_OF_MEMORY: 10,
    EXPR_DIV_ZERO: 11,
    VARIABLE_NOT_FOUND: 12,
    UNEXPECTED_CMD: 13,
    BAD_LINE_NUM: 14,
    BREAK_PRESSED: 15,
    NEXT_WITHOUT_FOR: 16,
    STOP_STATEMENT: 17,
    MISSING_THEN: 18,
    RETURN_WITHOUT_GOSUB: 19,
    WRONG_ARRAY_DIMENSIONS: 20,
    ARRAY_SUBSCRIPT_OUT_RANGE: 21,
    STR_SUBSCRIPT_OUT_RANGE: 22,
    IN_VAL_INPUT: 23,
    BAD_PARAMETER: 24
  };

  const ERROR_TABLE = [
    'OK',
    'Bad number',
    'Line too long',
    'Unexpected input',
    'Unterminated string',
    'Missing bracket',
    'Error in expr',
    'Numeric expr expected',
    'String expr expected',
    'Line number too big',
    'Out of memory',
    'Div by zero',
    'Variable not found',
    'Bad command',
    'Bad line number',
    'Break pressed',
    'NEXT without FOR',
    'STOP statement',
    'Missing THEN in IF',
    'RETURN without GOSUB',
    'Wrong array dims',
    'Bad array index',
    'Bad string index',
    'Error in VAL input',
    'Bad parameter'
  ];

  // トークン 8..72 のキーワード綴り
  const KEYWORDS = [
    '(', ')', '+', '-', '*', '/', '=', '>', '<', '<>', '>=', '<=', ':', ';', ',',
    'AND', 'OR', 'NOT', 'PRINT', 'LET', 'LIST', 'RUN', 'GOTO', 'REM', 'STOP', 'INPUT', 'CONT', 'IF', 'THEN',
    'LEN', 'VAL', 'RND', 'INT', 'STR$', 'FOR', 'TO', 'STEP', 'NEXT', 'MOD', 'NEW', 'GOSUB', 'RETURN', 'DIM',
    'LEFT$', 'RIGHT$', 'MID$', 'CLS', 'PAUSE', 'POSITION', 'PIN', 'PINMODE', 'INKEY$', 'SAVE', 'LOAD',
    'PINREAD', 'ANALOGRD', 'DIR', 'DELETE', 'SIN', 'COS', 'TAN', 'EXP', 'SQRT', 'LOG', 'IMG', 'ASC', 'CHR$'
  ];

  const TKN_ARGS_NUM_MASK = 0x03;
  const TKN_RET_TYPE_STR  = 0x04;
  const TKN_ARG1_TYPE_STR = 0x08;
  const TKN_ARG_MASK      = 0x38;
  const TKN_ARG_SHIFT     = 3;
  const TKN_FMT_POST      = 0x40;
  const TKN_FMT_PRE       = 0x80;

  const P_ = TKN_FMT_POST;
  const PP = TKN_FMT_PRE | TKN_FMT_POST;
  const S1 = TKN_ARG1_TYPE_STR;
  const RS = TKN_RET_TYPE_STR;

  const TOKEN_FORMAT = [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, P_, 0, 0,
    PP, PP, P_, P_, P_, P_, P_, P_, P_, P_, P_, P_, P_, PP,
    1 | S1, 1 | S1, 0, 1, 1 | RS,
    P_, PP, PP, P_, PP, P_, P_, P_, P_,
    2 | S1 | RS, 2 | S1 | RS, 3 | S1 | RS,
    P_, P_, P_, P_, P_, 0, P_, P_,
    1, 1, P_, P_,
    1, 1, 1, 1, 1, 1,
    P_,
    1 | S1, 1 | RS
  ];

  // スロット・FOR・動的変数の定数（basic.cpp と完全一致）
  const SLOT_SIZE = 6;
  const MAX_NUM_SLOTS = 63;
  const SLOT_INIT = 0x40;
  const SLOT_FOR_ACTIVE = 0x80;
  const FOR_FRAME_SIZE = 12;
  const GOSUB_ENTRY_SIZE = 3;

  const VAR_TYPE_NUM       = 0x01;
  const VAR_TYPE_FORNEXT   = 0x02;
  const VAR_TYPE_NUM_ARRAY = 0x04;
  const VAR_TYPE_STRING    = 0x08;
  const VAR_TYPE_STR_ARRAY = 0x10;
  const DYN_FOR_SIZE       = 15;

  const ERROR_MASK  = 0x0FFF;
  const TYPE_MASK   = 0xF000;
  const TYPE_NUMBER = 0x0000;
  const TYPE_STRING = 0x1000;
  const isTypeNum = (x) => ((x & TYPE_MASK) === TYPE_NUMBER);
  const isTypeStr = (x) => ((x & TYPE_MASK) === TYPE_STRING);

  const f32 = Math.fround;
  const utf8Encoder = new TextEncoder();
  const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

  /**
   * host_floatToStr (host.cpp 175-199行目) と同等の単精度数値フォーマット
   */
  function formatBasicFloat(val) {
    const f = f32(val);
    if (!Number.isFinite(f)) return f > 0 ? 'Inf' : (f < 0 ? '-Inf' : 'NaN');
    if (Object.is(f, -0) || f === 0) return '0';
    if (f >= -1000000.0 && f <= 1000000.0) {
      const iv = Math.trunc(f);
      if (f32(iv) === f) {
        return String(iv);
      }
    }
    const a = Math.abs(f);
    if (a < 0.0001 || a >= 1000000.0) {
      // host.cpp 215-226行目互換: exp10 < -4 || exp10 >= 6 で指数表記 (例: 1.23456e+07)
      const expStr = f.toExponential(6);
      const parts = expStr.split('e');
      const mant = parts[0].replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
      const sign = parts[1][0];
      const expNum = parts[1].slice(1).padStart(2, '0');
      return mant + 'e' + sign + expNum;
    }
    let decPos = 7 - (Math.floor(Math.log10(a)) + 1);
    if (decPos < 0) decPos = 0;
    if (decPos > 10) decPos = 10;
    let s = f.toFixed(decPos);
    if (decPos > 0 && s.indexOf('.') !== -1) {
      s = s.replace(/0+$/, '').replace(/\.$/, '');
    }
    return s === '-0' ? '0' : s;
  }

  function encodeStringBytes(str) {
    return utf8Encoder.encode(str);
  }

  function decodeBytesToString(bytes) {
    return utf8Decoder.decode(bytes);
  }

  function isAsciiDigit(b) {
    return b >= 0x30 && b <= 0x39;
  }

  function isAsciiAlpha(b) {
    return (b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A);
  }

  function isAsciiAlnum(b) {
    return isAsciiDigit(b) || isAsciiAlpha(b);
  }

  class BasicEngine {
    constructor(host, eeprom) {
      this.host = host;
      this.eeprom = eeprom;

      this.mem = new Uint8Array(MEMORY_SIZE);
      this.memView = new DataView(this.mem.buffer);
      this.tokenBuf = new Uint8Array(TOKEN_BUF_SIZE);

      // GPIO 命令有効フラグ (basic.h: GPIO)
      this.gpioEnabled = false;

      // ポインタ・実行状態
      this.sysPROGEND = 0;
      this.sysSTACKSTART = 0;
      this.sysSTACKEND = 0;
      this.sysVARSTART = MEMORY_SIZE;
      this.sysFORSTART = MEMORY_SIZE;
      this.sysSLOTSTART = MEMORY_SIZE;

      this.executeMode = false;
      this.lineNumber = 0;
      this.curLineOff = DIRECT_LINE_OFF; // mem[] オフセット、DIRECT_LINE_OFF なら入力バッファ
      this.activeBuf = this.mem;         // 現在読み取り中のバッファ参照 (this.mem または一時 tokenBuf)
      this.tokenPos = 0;                 // activeBuf 内の現在読み取り位置
      this.curToken = T.EOL;
      this.currentStmtTokOff = 0;        // 現在実行しようとしている文の先頭トークン位置

      this.jumped = false;
      this.endRun = false;
      this.noSep = false;
      this.stopLineOff = DIRECT_LINE_OFF;
      this.stopTokOff = 0;

      this.tokensLinked = false;
      this.numSlots = 0;
      this.numForFrames = 0;

      // デバッガ・実行制御状態
      // state: 'idle' | 'running' | 'paused' | 'waiting_input' | 'waiting_pause' | 'waiting_key'
      this.runState = 'idle';
      this.stepMode = null;              // null | 'stmt' | 'line' | 'over' | 'out'
      this.stepRefLineOff = DIRECT_LINE_OFF;
      this.stepRefGosubDepth = 0;
      this.skipNextBreakpoint = false;

      // ブレークポイント: Map<lineNum, { enabled: boolean, condition: string }>
      this.breakpoints = new Map();
      // 実行速度: 'turbo' | 'mcu' | 'slow20' | 'slow5' | 'slow1'
      this.speedMode = 'mcu';

      // 統計・トレース
      this.stats = {
        statementsExecuted: 0,
        lastErrorCode: 0,
        lastErrorLine: 0,
        pauseRemainingMs: 0
      };
      this.traceEnabled = false;
      this.traceLog = [];
      this.maxTraceEntries = 200;

      // コールバック
      this.onStateChange = null;
      this.onProgramChange = null;
      this.onTrace = null;

      this._pauseCancel = null;
      this._evalDepth = 0;

      this.reset();
    }

    // =========================================================================
    // メモリ読み書き補助 (mem[] / 任意バッファ対応)
    // =========================================================================
    rd16(off, buf = this.mem) {
      return buf[off] | (buf[off + 1] << 8);
    }

    wr16(off, val, buf = this.mem) {
      buf[off] = val & 0xFF;
      buf[off + 1] = (val >> 8) & 0xFF;
    }

    rdi32(off, buf = this.mem) {
      return (buf[off]) | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24);
    }

    wri32(off, val, buf = this.mem) {
      buf[off] = val & 0xFF;
      buf[off + 1] = (val >> 8) & 0xFF;
      buf[off + 2] = (val >> 16) & 0xFF;
      buf[off + 3] = (val >> 24) & 0xFF;
    }

    rdf(off, buf = this.mem) {
      if (buf === this.mem) {
        return this.memView.getFloat32(off, true);
      }
      return new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getFloat32(off, true);
    }

    wrf(off, val, buf = this.mem) {
      const fv = f32(val);
      if (buf === this.mem) {
        this.memView.setFloat32(off, fv, true);
      } else {
        new DataView(buf.buffer, buf.byteOffset, buf.byteLength).setFloat32(off, fv, true);
      }
    }

    slotOff(slot) {
      return MEMORY_SIZE - (slot + 1) * SLOT_SIZE;
    }

    slotNameOff(sp) {
      return ((this.mem[sp + 5] & 0x07) << 8) | this.mem[sp + 4];
    }

    slotNameLen(sp) {
      return ((this.mem[sp + 5] >> 3) & 0x07) + 1;
    }

    findSlotForFrame(slot) {
      for (let fp = this.sysFORSTART; fp < this.sysSLOTSTART; fp += FOR_FRAME_SIZE) {
        if (this.mem[fp + 11] === slot) return fp;
      }
      return -1;
    }

    getGosubDepth() {
      return Math.max(0, Math.floor((this.sysSTACKSTART - this.sysPROGEND) / GOSUB_ENTRY_SIZE));
    }

    readCStringBytes(buf, off) {
      let end = off;
      while (end < buf.length && buf[end] !== 0) end++;
      return buf.subarray(off, end);
    }

    readCString(buf, off) {
      return decodeBytesToString(this.readCStringBytes(buf, off));
    }

    cStringByteLen(buf, off) {
      let len = 0;
      while (off + len < buf.length && buf[off + len] !== 0) len++;
      return len;
    }

    readIdentStringFromMem(off, len) {
      let s = '';
      for (let i = 0; i < len; i++) {
        s += String.fromCharCode(this.mem[off + i] & 0x7F);
      }
      return s;
    }

    nameLength(buf, off) {
      let len = 1;
      while (off + len - 1 < buf.length && !(buf[off + len - 1] & 0x80)) {
        len++;
      }
      return len;
    }

    nameEq(bufA, offA, bufB, offB, len) {
      for (let i = 0; i < len; i++) {
        if ((bufA[offA + i] ^ bufB[offB + i]) & 0xDF) return false;
      }
      return true;
    }

    // =========================================================================
    // リセット・状態通知
    // =========================================================================
    reset() {
      this.abortAsyncWaits();
      this.sysPROGEND = 0;
      this.tokensLinked = false;
      this.numSlots = 0;
      this.numForFrames = 0;
      this.sysSLOTSTART = MEMORY_SIZE;
      this.sysFORSTART = MEMORY_SIZE;
      this.sysVARSTART = MEMORY_SIZE;
      this.clearRunState();
      this.mem.fill(0);
      this.lineNumber = 0;
      this.curLineOff = DIRECT_LINE_OFF;
      this.runState = 'idle';
      this.stepMode = null;
      this._emitProgramChange();
      this._emitStateChange();
    }

    clearRunState() {
      this.sysSTACKSTART = this.sysPROGEND;
      this.sysSTACKEND = this.sysPROGEND;
      this.stopLineOff = DIRECT_LINE_OFF;
      this.stopTokOff = 0;
    }

    _emitStateChange() {
      if (typeof this.onStateChange === 'function') {
        this.onStateChange(this.runState);
      }
    }

    _emitProgramChange() {
      if (typeof this.onProgramChange === 'function') {
        this.onProgramChange();
      }
    }

    _addTrace(entry) {
      if (!this.traceEnabled) return;
      this.traceLog.push(entry);
      if (this.traceLog.length > this.maxTraceEntries) {
        this.traceLog.shift();
      }
      if (typeof this.onTrace === 'function') {
        this.onTrace(entry);
      }
    }

    // =========================================================================
    // トークン逆変換 (LIST / エクスポート / ステートメント位置マッピング)
    // 各行の構造: [行全体のバイト長 1B][行番号 2B][トークン列 ... TOKEN_EOL]
    // =========================================================================
    detokenizeLineAt(lineOff) {
      const lineLen = this.mem[lineOff];
      const lineNum = this.rd16(lineOff + 1);
      let p = lineOff + 3;
      let text = '';
      let modeREM = false;

      const statements = [];
      let curStmtStartTok = p;
      let curStmtStartChar = 0;

      const finishStmt = (endChar) => {
        if (curStmtStartTok !== null) {
          statements.push({
            stmtIndex: statements.length,
            tokOff: curStmtStartTok,
            startChar: curStmtStartChar,
            endChar: endChar,
            text: text.slice(curStmtStartChar, endChar).trim()
          });
          curStmtStartTok = null;
        }
      };

      while (p < lineOff + lineLen && this.mem[p] !== T.EOL) {
        if (curStmtStartTok === null) {
          curStmtStartTok = p;
          curStmtStartChar = text.length;
        }
        const tokOff = p;
        const t = this.mem[p++];

        if (t === T.IDENT || isPcodeVar(t)) {
          do {
            text += String.fromCharCode(this.mem[p] & 0x7F);
          } while (!(this.mem[p++] & 0x80));
          continue;
        }

        switch (t) {
          case T.NUMBER:
            text += formatBasicFloat(this.rdf(p));
            p += 4;
            break;
          case T.INTEGER:
            text += String(this.rdi32(p));
            p += 4;
            break;
          case T.BYTE:
            text += String(this.mem[p++]);
            break;
          case T.WORD:
            text += String(this.rd16(p));
            p += 2;
            break;
          case T.PCODE_LINE_ADDR: {
            const targetLineOff = this.rd16(p);
            const targetLineNum = this.rd16(targetLineOff + 1);
            text += String(targetLineNum);
            p += 2;
            break;
          }
          case T.STRING: {
            const strBytes = this.readCStringBytes(this.mem, p);
            const s = decodeBytesToString(strBytes);
            p += strBytes.length + 1;
            if (modeREM) {
              text += s;
            } else {
              text += '"' + s.replace(/"/g, '""') + '"';
            }
            break;
          }
          default: {
            if (t >= FIRST_NON_ALPHA_TOKEN && t <= LAST_IDENT_TOKEN) {
              if (t === T.CMD_SEP && !modeREM) {
                finishStmt(text.length);
              }
              const fmt = TOKEN_FORMAT[t - FIRST_NON_ALPHA_TOKEN];
              if (fmt & TKN_FMT_PRE) text += ' ';
              text += KEYWORDS[t - FIRST_NON_ALPHA_TOKEN];
              if (fmt & TKN_FMT_POST) text += ' ';
              if (t === T.REM) {
                modeREM = true;
              } else if (t === T.CMD_SEP && !modeREM) {
                curStmtStartTok = p;
                curStmtStartChar = text.length;
              } else if (t === T.THEN && !modeREM) {
                // THEN の直後が定数行番号でなければインライン文として境界を記録
                const nextT = this.mem[p];
                if (nextT !== T.EOL && nextT !== T.BYTE && nextT !== T.WORD &&
                    nextT !== T.INTEGER && nextT !== T.PCODE_LINE_ADDR) {
                  finishStmt(text.length);
                  curStmtStartTok = p;
                  curStmtStartChar = text.length;
                }
              }
            }
            break;
          }
        }
      }
      finishStmt(text.length);

      return {
        lineOff,
        lineLen,
        lineNum,
        code: text,
        fullText: lineNum + ' ' + text,
        statements
      };
    }

    getProgramLines() {
      const lines = [];
      let p = 0;
      while (p < this.sysPROGEND) {
        const len = this.mem[p];
        if (len < 4 || p + len > this.sysPROGEND) break;
        lines.push(this.detokenizeLineAt(p));
        p += len;
      }
      return lines;
    }

    exportProgramText(lineEnding = '\n') {
      return this.getProgramLines().map((l) => l.fullText).join(lineEnding);
    }

    /**
     * 任意のプログラムバイト列（外付けEEPROM内プレビュー用等）を逆変換
     */
    static detokenizeProgramBytes(bytes) {
      const tempEngine = new BasicEngine(null, null);
      const len = Math.min(bytes.length, MEMORY_SIZE);
      tempEngine.mem.set(bytes.subarray(0, len), 0);
      tempEngine.sysPROGEND = len;
      return tempEngine.exportProgramText('\n');
    }

    listProgToHost(first, last) {
      let p = 0;
      while (p < this.sysPROGEND) {
        const lineLen = this.mem[p];
        const lineNum = this.rd16(p + 1);
        if ((!first || lineNum >= first) && (!last || lineNum <= last)) {
          const info = this.detokenizeLineAt(p);
          this.host.outputInt(lineNum);
          this.host.outputChar(' ');
          this.host.outputString(info.code);
          this.host.newLine(false);
        }
        p += lineLen;
      }
    }

    findProgLine(target, startOff = 0) {
      let p = startOff;
      while (p < this.sysPROGEND && this.rd16(p + 1) < target) {
        p += this.mem[p];
      }
      return p;
    }

    /**
     * 行入力中の ↑↓ キー用に、行番号 n の前後のプログラム行を探す (basic.cpp: findEditLine)
     * dir < 0 : n より小さい最大の行（inclusive なら n 以下）。n == 0 なら最終行
     * dir > 0 : n より大きい最小の行（inclusive なら n 以上）。n == 0 なら先頭行
     */
    findEditLine(n, dir, inclusive) {
      let found = 0;
      let p = 0;
      while (p < this.sysPROGEND) {
        const len = this.mem[p];
        if (len < 4 || p + len > this.sysPROGEND) break;
        const num = this.rd16(p + 1);
        if (dir > 0) {
          if (num > n || (inclusive && num === n)) return num;
        } else {
          if (n && (num > n || (!inclusive && num === n))) break;
          found = num;
        }
        p += len;
      }
      return found;
    }

    /**
     * 指定行番号の「行番号 文」文字列を返す (basic.cpp: printProgLine)
     */
    formatProgLine(lineNum) {
      const p = this.findProgLine(lineNum, 0);
      if (p < this.sysPROGEND && this.rd16(p + 1) === lineNum) {
        return this.detokenizeLineAt(p).fullText;
      }
      return '';
    }

    /**
     * prefix に前方一致するキーワードの matchIdx 番目を返す (basic.cpp: findKeywordMatch)
     */
    findKeywordMatch(prefix, matchIdx = 0) {
      if (!prefix) return null;
      const up = prefix.toUpperCase();
      const hits = [];
      for (let t = FIRST_IDENT_TOKEN; t <= LAST_IDENT_TOKEN; t++) {
        if (!this.gpioEnabled && (t === T.PIN || t === T.PINMODE || t === T.PINREAD || t === T.ANALOGRD)) {
          continue;
        }
        const kw = KEYWORDS[t - FIRST_NON_ALPHA_TOKEN];
        if (kw.startsWith(up)) {
          const fmt = TOKEN_FORMAT[t - FIRST_NON_ALPHA_TOKEN];
          const suffix = (fmt & TKN_ARGS_NUM_MASK) ? '(' : ((fmt & TKN_FMT_POST) ? ' ' : '');
          hits.push(kw + suffix);
        }
      }
      if (hits.length === 0) return null;
      const idx = matchIdx % hits.length;
      return { text: hits[idx], idx };
    }

    getKeyword(tok) {
      return KEYWORDS[tok - FIRST_NON_ALPHA_TOKEN] || '';
    }

    doProgLine(lineNum, tokenBuf, tokenStart, tokensLength) {
      this.prepareForEdit();

      let p = this.findProgLine(lineNum, 0);
      let foundLine = 0;
      if (p < this.sysPROGEND) {
        foundLine = this.rd16(p + 1);
      }
      if (foundLine === lineNum) {
        const lineLen = this.mem[p];
        this.mem.copyWithin(p, p + lineLen, this.sysPROGEND);
        this.sysPROGEND -= lineLen;
        foundLine = (p < this.sysPROGEND) ? 1 : 0;
      }
      if (tokenBuf[tokenStart] === T.EOL) {
        this.clearRunState();
        this._emitProgramChange();
        return true;
      }
      const bytesNeeded = 3 + tokensLength;
      if (bytesNeeded > 255 || this.sysPROGEND + bytesNeeded > this.sysVARSTART) {
        this.clearRunState();
        return false;
      }
      if (foundLine) {
        this.mem.copyWithin(p + bytesNeeded, p, this.sysPROGEND);
      }
      this.mem[p] = bytesNeeded;
      this.wr16(p + 1, lineNum);
      this.mem.set(tokenBuf.subarray(tokenStart, tokenStart + tokensLength), p + 3);
      this.sysPROGEND += bytesNeeded;
      this.clearRunState();
      this._emitProgramChange();
      return true;
    }

    // =========================================================================
    // 計算スタック・変数管理 (basic.cpp 371-692行目)
    // =========================================================================
    stackPushNum(val) {
      if (this.sysSTACKEND + 4 > this.sysVARSTART) return false;
      this.wrf(this.sysSTACKEND, val);
      this.sysSTACKEND += 4;
      return true;
    }

    stackPopNum() {
      this.sysSTACKEND -= 4;
      return this.rdf(this.sysSTACKEND);
    }

    stackPushStrBytes(strBytes) {
      const len = strBytes.length + 1;
      if (this.sysSTACKEND + len + 2 > this.sysVARSTART) return false;
      const p = this.sysSTACKEND;
      this.mem.set(strBytes, p);
      this.mem[p + strBytes.length] = 0;
      this.wr16(p + len, len);
      this.sysSTACKEND += len + 2;
      return true;
    }

    stackPushStr(str) {
      return this.stackPushStrBytes(encodeStringBytes(str));
    }

    stackGetStrOff() {
      const len = this.rd16(this.sysSTACKEND - 2);
      return this.sysSTACKEND - len - 2;
    }

    stackGetStrBytes() {
      const len = this.rd16(this.sysSTACKEND - 2);
      const start = this.sysSTACKEND - len - 2;
      return this.mem.subarray(start, start + len - 1);
    }

    stackPopStrBytes() {
      const len = this.rd16(this.sysSTACKEND - 2);
      this.sysSTACKEND -= len + 2;
      return this.mem.subarray(this.sysSTACKEND, this.sysSTACKEND + len - 1);
    }

    stackAdd2Strs() {
      const str2len = this.rd16(this.sysSTACKEND - 2);
      this.sysSTACKEND -= str2len + 2;
      const str2Off = this.sysSTACKEND;
      const str2Copy = this.mem.slice(str2Off, str2Off + str2len);

      const str1len = this.rd16(this.sysSTACKEND - 2);
      this.sysSTACKEND -= str1len + 2;
      const p = this.sysSTACKEND;
      this.mem.set(str2Copy, p + str1len - 1);
      const newLen = str1len + str2len - 1;
      this.wr16(p + newLen, newLen);
      this.sysSTACKEND += newLen + 2;
    }

    stackLeftOrRightStr(len, mode) {
      const slen = this.rd16(this.sysSTACKEND - 2);
      let targetLen = len + 1;
      if (targetLen > slen) targetLen = slen;
      if (targetLen === slen) return;
      this.sysSTACKEND -= slen + 2;
      const p = this.sysSTACKEND;
      if (mode === 0) {
        this.mem[p + targetLen - 1] = 0;
      } else {
        this.mem.copyWithin(p, p + slen - targetLen, p + slen);
      }
      this.wr16(p + targetLen, targetLen);
      this.sysSTACKEND += targetLen + 2;
    }

    stackMidStr(start, len) {
      const slen = this.rd16(this.sysSTACKEND - 2);
      let targetLen = len + 1;
      let st = start;
      if (st > slen) st = slen;
      st--;
      if (st + targetLen > slen) targetLen = slen - st;
      if (targetLen === slen) return;
      this.sysSTACKEND -= slen + 2;
      const p = this.sysSTACKEND;
      this.mem.copyWithin(p, p + st, p + st + targetLen - 1);
      this.mem[p + targetLen - 1] = 0;
      this.wr16(p + targetLen, targetLen);
      this.sysSTACKEND += targetLen + 2;
    }

    findNumSlot(nameBuf, nameOff, len) {
      for (let i = 0; i < this.numSlots; i++) {
        const sp = this.slotOff(i);
        if (this.slotNameLen(sp) === len && this.nameEq(this.mem, this.slotNameOff(sp), nameBuf, nameOff, len)) {
          return i;
        }
      }
      return -1;
    }

    allocSlotForFrame(slot) {
      let fp = this.findSlotForFrame(slot);
      if (fp !== -1) return fp;
      if (this.sysVARSTART - FOR_FRAME_SIZE < this.sysSTACKEND) return -1;
      this.mem.copyWithin(this.sysVARSTART - FOR_FRAME_SIZE, this.sysVARSTART, this.sysFORSTART);
      this.sysVARSTART -= FOR_FRAME_SIZE;
      this.sysFORSTART -= FOR_FRAME_SIZE;
      this.numForFrames++;
      fp = this.sysFORSTART;
      this.mem[fp + 11] = slot;
      return fp;
    }

    findVariable(nameBuf, nameOff, len, mask) {
      let p = this.sysVARSTART;
      while (p < this.sysFORSTART) {
        const recLen = this.rd16(p);
        if (recLen < 4) break;
        const varNameLen = this.nameLength(this.mem, p + 3);
        if ((this.mem[p + 2] & mask) && varNameLen === len && this.nameEq(this.mem, p + 3, nameBuf, nameOff, len)) {
          return p;
        }
        p += recLen;
      }
      return -1;
    }

    deleteVariableAt(pos) {
      const len = this.rd16(pos);
      this.mem.copyWithin(this.sysVARSTART + len, this.sysVARSTART, pos);
      this.sysVARSTART += len;
    }

    newVariable(nameBuf, nameOff, len, type, dataBytes) {
      const bytes = 3 + len + dataBytes;
      if (this.sysVARSTART - bytes < this.sysSTACKEND) return -1;
      this.sysVARSTART -= bytes;
      const p = this.sysVARSTART;
      this.wr16(p, bytes);
      this.mem[p + 2] = type;
      for (let i = 0; i < len; i++) {
        this.mem[p + 3 + i] = nameBuf[nameOff + i];
      }
      return p + 3 + len;
    }

    replaceVariable(nameBuf, nameOff, len, mask, type, dataBytes) {
      const p = this.findVariable(nameBuf, nameOff, len, mask);
      if (p !== -1) {
        if (this.sysVARSTART - (3 + len + dataBytes - this.rd16(p)) < this.sysSTACKEND) {
          return -1;
        }
        this.deleteVariableAt(p);
      }
      return this.newVariable(nameBuf, nameOff, len, type, dataBytes);
    }

    storeNumVariable(nameBuf, nameOff, len, val) {
      const s = this.findNumSlot(nameBuf, nameOff, len);
      if (s >= 0) {
        const sp = this.slotOff(s);
        this.wrf(sp, val);
        this.mem[sp + 5] |= SLOT_INIT;
        return true;
      }
      const p = this.findVariable(nameBuf, nameOff, len, VAR_TYPE_NUM | VAR_TYPE_FORNEXT);
      const d = (p !== -1) ? (p + 3 + len) : this.newVariable(nameBuf, nameOff, len, VAR_TYPE_NUM, 4);
      if (d === -1) return false;
      this.wrf(d, val);
      return true;
    }

    storeStrVariableBytes(nameBuf, nameOff, len, strBytes) {
      const copy = strBytes.slice();
      const vlen = copy.length + 1;
      const d = this.replaceVariable(nameBuf, nameOff, len, VAR_TYPE_STRING, VAR_TYPE_STRING, vlen);
      if (d === -1) return false;
      this.mem.set(copy, d);
      this.mem[d + copy.length] = 0;
      return true;
    }

    storeDynForVariable(nameBuf, nameOff, len, start, step, end, lineOff, tokOff) {
      const d = this.replaceVariable(nameBuf, nameOff, len, VAR_TYPE_NUM | VAR_TYPE_FORNEXT, VAR_TYPE_FORNEXT, DYN_FOR_SIZE);
      if (d === -1) return false;
      this.wrf(d, start);
      this.wrf(d + 4, step);
      this.wrf(d + 8, end);
      this.wr16(d + 12, lineOff);
      this.mem[d + 14] = tokOff & 0xFF;
      return true;
    }

    createArray(nameBuf, nameOff, len, isString) {
      const numDims = Math.trunc(this.stackPopNum());
      const dimsTop = this.sysSTACKEND;
      let numElements = 1;
      for (let i = 0; i < numDims; i++) {
        const fd = this.rdf(dimsTop - 4 * (i + 1));
        if (!(fd >= 1.0)) return ERR.BAD_PARAMETER;
        if (fd > MEMORY_SIZE) return ERR.OUT_OF_MEMORY;
        const dim = Math.trunc(fd);
        numElements *= dim;
        if (numElements > MEMORY_SIZE) return ERR.OUT_OF_MEMORY;
      }
      const elemSize = isString ? 1 : 4;
      const type = isString ? VAR_TYPE_STR_ARRAY : VAR_TYPE_NUM_ARRAY;
      const dataLen = 2 + 2 * numDims + elemSize * numElements;
      let p = this.replaceVariable(nameBuf, nameOff, len, type, type, dataLen);
      if (p === -1) return ERR.OUT_OF_MEMORY;
      this.wr16(p, numDims);
      p += 2;
      for (let i = 0; i < numDims; i++) {
        const dim = Math.trunc(this.rdf(dimsTop - 4 * (i + 1)));
        this.wr16(p, dim);
        p += 2;
      }
      this.mem.fill(0, p, p + elemSize * numElements);
      this.sysSTACKEND = dimsTop - 4 * numDims;
      return ERR.NONE;
    }

    getArrayElemOffset(pRef) {
      const numArrayDims = this.rd16(pRef.p);
      pRef.p += 2;
      const numDimsGiven = Math.trunc(this.stackPopNum());
      if (numArrayDims !== numDimsGiven) {
        return { err: ERR.WRONG_ARRAY_DIMENSIONS, offset: 0 };
      }
      let offset = 0;
      let base = 1;
      for (let i = 0; i < numArrayDims; i++) {
        const index = Math.trunc(this.stackPopNum());
        const arrayDim = this.rd16(pRef.p);
        pRef.p += 2;
        if (index < 1 || index > arrayDim) {
          return { err: ERR.ARRAY_SUBSCRIPT_OUT_RANGE, offset: 0 };
        }
        offset += base * (index - 1);
        base *= arrayDim;
      }
      return { err: ERR.NONE, offset };
    }

    skipStrElems(p, offset) {
      let rem = offset;
      while (rem > 0) {
        if (this.mem[p++] === 0) rem--;
      }
      return p;
    }

    setNumArrayElem(nameBuf, nameOff, len, val) {
      const p0 = this.findVariable(nameBuf, nameOff, len, VAR_TYPE_NUM_ARRAY);
      if (p0 === -1) return ERR.VARIABLE_NOT_FOUND;
      const pRef = { p: p0 + 3 + len };
      const res = this.getArrayElemOffset(pRef);
      if (res.err) return res.err;
      this.wrf(pRef.p + 4 * res.offset, val);
      return ERR.NONE;
    }

    setStrArrayElem(nameBuf, nameOff, len) {
      const oldSTACKEND = this.sysSTACKEND;
      const newValBytes = this.stackPopStrBytes().slice();
      const newValLen = newValBytes.length;

      const p1 = this.findVariable(nameBuf, nameOff, len, VAR_TYPE_STR_ARRAY);
      if (p1 === -1) return ERR.VARIABLE_NOT_FOUND;
      const pRef = { p: p1 + 3 + len };
      const res = this.getArrayElemOffset(pRef);
      if (res.err) return res.err;
      const p = this.skipStrElems(pRef.p, res.offset);

      const curElemLen = this.cStringByteLen(this.mem, p);
      const bytesNeeded = newValLen - curElemLen;
      if (this.sysVARSTART - bytesNeeded < oldSTACKEND) {
        return ERR.OUT_OF_MEMORY;
      }
      this.wr16(p1, this.rd16(p1) + bytesNeeded);
      this.mem.copyWithin(this.sysVARSTART - bytesNeeded, this.sysVARSTART, p);
      const dst = p - bytesNeeded;
      this.mem.set(newValBytes, dst);
      this.mem[dst + newValLen] = 0;
      this.sysVARSTART -= bytesNeeded;
      return ERR.NONE;
    }

    lookupNumArrayElem(nameBuf, nameOff, len) {
      const p0 = this.findVariable(nameBuf, nameOff, len, VAR_TYPE_NUM_ARRAY);
      if (p0 === -1) return { err: ERR.VARIABLE_NOT_FOUND, val: 0 };
      const pRef = { p: p0 + 3 + len };
      const res = this.getArrayElemOffset(pRef);
      if (res.err) return { err: res.err, val: 0 };
      return { err: ERR.NONE, val: this.rdf(pRef.p + 4 * res.offset) };
    }

    lookupStrArrayElem(nameBuf, nameOff, len) {
      const p0 = this.findVariable(nameBuf, nameOff, len, VAR_TYPE_STR_ARRAY);
      if (p0 === -1) return { err: ERR.VARIABLE_NOT_FOUND, bytes: null };
      const pRef = { p: p0 + 3 + len };
      const res = this.getArrayElemOffset(pRef);
      if (res.err) return { err: res.err, bytes: null };
      const strOff = this.skipStrElems(pRef.p, res.offset);
      return { err: ERR.NONE, bytes: this.readCStringBytes(this.mem, strOff) };
    }

    // =========================================================================
    // P-CODE リンカ / アンリンカ (basic.cpp 698-836行目)
    // =========================================================================
    nextTokenOff(buf, p) {
      const t = buf[p++];
      if (t === T.IDENT || isPcodeVar(t)) return p + this.nameLength(buf, p);
      if (t === T.BYTE) return p + 1;
      if (t === T.WORD || t === T.PCODE_LINE_ADDR) return p + 2;
      if (t === T.NUMBER || t === T.INTEGER) return p + 4;
      if (t === T.STRING) return p + this.cStringByteLen(buf, p) + 1;
      return p;
    }

    linkTokensOnly(allowAlloc = true) {
      let line = 0;
      const progEnd = this.sysPROGEND;
      while (line < progEnd) {
        let p = line + 3;
        let prev = 0;
        while (this.mem[p] !== T.EOL) {
          const t = this.mem[p];
          const next = this.nextTokenOff(this.mem, p);
          if (t === T.IDENT) {
            const nameOff = p + 1;
            const len = next - nameOff;
            const isStr = ((this.mem[nameOff + len - 1] & 0x7F) === 0x24); // '$'
            if (!isStr && this.mem[next] !== T.LBRACKET) {
              let s = this.findNumSlot(this.mem, nameOff, len);
              if (allowAlloc && s < 0 && this.numSlots < MAX_NUM_SLOTS && this.sysSLOTSTART - SLOT_SIZE >= this.sysPROGEND + 16) {
                s = this.numSlots++;
                this.sysSLOTSTART -= SLOT_SIZE;
                this.sysFORSTART = this.sysVARSTART = this.sysSLOTSTART;
                const sp = this.slotOff(s);
                this.wrf(sp, 0.0);
                this.mem[sp + 4] = nameOff & 0xFF;
                this.mem[sp + 5] = ((nameOff >> 8) & 0x07) | (((len - 1) & 0x07) << 3);
              }
              if (s >= 0) {
                this.mem[p] = PCODE_VAR_BASE | s;
              }
            }
          } else if (t === T.WORD && (prev === T.GOTO || prev === T.GOSUB || prev === T.THEN)) {
            const target = this.rd16(p + 1);
            if ((this.mem[next] === T.EOL || this.mem[next] === T.CMD_SEP) && target > 0) {
              const dest = this.findProgLine(target, 0);
              if (dest < progEnd && this.rd16(dest + 1) === target) {
                this.mem[p] = T.PCODE_LINE_ADDR;
                this.wr16(p + 1, dest);
              }
            }
          }
          prev = t;
          p = next;
        }
        line += this.mem[line];
      }
      this.tokensLinked = true;
    }

    compilePCode() {
      if (this.tokensLinked) {
        this.sysVARSTART = this.sysFORSTART = this.sysSLOTSTART;
        this.numForFrames = 0;
        for (let i = 0; i < this.numSlots; i++) {
          this.mem[this.slotOff(i) + 5] &= 0x3F;
        }
        return;
      }
      this.numSlots = 0;
      this.numForFrames = 0;
      this.sysSLOTSTART = this.sysFORSTART = this.sysVARSTART = MEMORY_SIZE;
      this.linkTokensOnly(true);
    }

    unlinkTokens() {
      if (!this.tokensLinked) return;
      let line = 0;
      const progEnd = this.sysPROGEND;
      while (line < progEnd) {
        let p = line + 3;
        while (this.mem[p] !== T.EOL) {
          const t = this.mem[p];
          const next = this.nextTokenOff(this.mem, p);
          if (isPcodeVar(t)) {
            this.mem[p] = T.IDENT;
          } else if (t === T.PCODE_LINE_ADDR) {
            const destOff = this.rd16(p + 1);
            const targetLineNum = this.rd16(destOff + 1);
            this.mem[p] = T.WORD;
            this.wr16(p + 1, targetLineNum);
          }
          p = next;
        }
        line += this.mem[line];
      }
      this.tokensLinked = false;
    }

    prepareForEdit() {
      this.unlinkTokens();
      this.clearRunState();

      if (this.numForFrames > 0) {
        const freed = this.numForFrames * FOR_FRAME_SIZE;
        this.mem.copyWithin(this.sysVARSTART + freed, this.sysVARSTART, this.sysFORSTART);
        this.sysVARSTART += freed;
        this.sysFORSTART += freed;
        this.numForFrames = 0;
      }

      while (this.numSlots > 0) {
        const s = --this.numSlots;
        const sp = this.slotOff(s);
        const val = this.rdf(sp);
        const nameOff = this.slotNameOff(sp);
        const len = this.slotNameLen(sp);
        const flags = this.mem[sp + 5];
        const nameBuf = this.mem.slice(nameOff, nameOff + len);

        this.mem.copyWithin(this.sysVARSTART + SLOT_SIZE, this.sysVARSTART, this.sysSLOTSTART);
        this.sysVARSTART += SLOT_SIZE;
        this.sysFORSTART += SLOT_SIZE;
        this.sysSLOTSTART += SLOT_SIZE;

        if (flags & SLOT_INIT) {
          const d = this.newVariable(nameBuf, 0, len, VAR_TYPE_NUM, 4);
          if (d !== -1) this.wrf(d, val);
        }
      }

      for (let p = this.sysVARSTART; p < this.sysFORSTART; p += this.rd16(p)) {
        if (this.mem[p + 2] === VAR_TYPE_FORNEXT) {
          this.mem[p + 2] = VAR_TYPE_NUM;
        }
      }
    }

    // =========================================================================
    // GOSUB スタック
    // =========================================================================
    gosubStackPush(lineOff, tokOff) {
      if (this.sysSTACKEND + GOSUB_ENTRY_SIZE > this.sysVARSTART) return false;
      this.wr16(this.sysSTACKSTART, lineOff);
      this.mem[this.sysSTACKSTART + 2] = tokOff & 0xFF;
      this.sysSTACKSTART += GOSUB_ENTRY_SIZE;
      this.sysSTACKEND = this.sysSTACKSTART;
      return true;
    }

    gosubStackPop() {
      if (this.sysSTACKSTART <= this.sysPROGEND) return null;
      this.sysSTACKSTART -= GOSUB_ENTRY_SIZE;
      this.sysSTACKEND = this.sysSTACKSTART;
      return {
        lineOff: this.rd16(this.sysSTACKSTART),
        tokOff: this.mem[this.sysSTACKSTART + 2]
      };
    }

    // =========================================================================
    // 字句解析 (tokenize: basic.cpp 874-1037行目)
    // =========================================================================
    tokenize(inputBytes, outputBuf, outputStart = 0, outputSize = outputBuf.length - outputStart) {
      let inPos = 0;
      let outPos = outputStart;
      let outLeft = outputSize;
      let lastEmittedToken = 0;

      const reserve = (n) => {
        if (outLeft <= n) return false;
        outLeft -= n;
        return true;
      };

      for (;;) {
        while (inPos < inputBytes.length && inputBytes[inPos] === 0x20) inPos++;
        const c = (inPos < inputBytes.length) ? inputBytes[inPos] : 0;

        if (c === 0) {
          if (outLeft <= 0) return { err: ERR.LEXER_TOO_LONG, bytesUsed: outPos - outputStart };
          outputBuf[outPos++] = T.EOL;
          outLeft--;
          return { err: ERR.NONE, bytesUsed: outPos - outputStart };
        }

        // 数値定数 [0-9.]+([eE][+-]?[0-9]+)?
        if (isAsciiDigit(c) || c === 0x2E) {
          let gotDecimal = false;
          let gotDigit = false;
          let gotExp = false;
          let numStr = '';
          let numLen = 0;
          let iv = 0;
          do {
            if (numLen === MAX_NUMBER_LEN) return { err: ERR.LEXER_BAD_NUM, bytesUsed: 0 };
            const ch = inputBytes[inPos];
            if (ch === 0x2E) {
              if (gotDecimal) return { err: ERR.LEXER_BAD_NUM, bytesUsed: 0 };
              gotDecimal = true;
            } else {
              gotDigit = true;
              iv = iv * 10 + (ch - 0x30);
            }
            numStr += String.fromCharCode(ch);
            numLen++;
            inPos++;
          } while (inPos < inputBytes.length && (isAsciiDigit(inputBytes[inPos]) || inputBytes[inPos] === 0x2E));
          if (!gotDigit) return { err: ERR.LEXER_BAD_NUM, bytesUsed: 0 };

          if (inPos < inputBytes.length && (inputBytes[inPos] === 0x65 || inputBytes[inPos] === 0x45)) {
            let p = inPos + 1;
            if (p < inputBytes.length && (inputBytes[p] === 0x2B || inputBytes[p] === 0x2D)) p++;
            if (p < inputBytes.length && isAsciiDigit(inputBytes[p])) {
              gotExp = true;
              while (p < inputBytes.length && isAsciiDigit(inputBytes[p])) p++;
              while (inPos < p) {
                if (numLen === MAX_NUMBER_LEN) return { err: ERR.LEXER_BAD_NUM, bytesUsed: 0 };
                numStr += String.fromCharCode(inputBytes[inPos++]);
                numLen++;
              }
            }
          }

          let emitted;
          if (!gotDecimal && !gotExp && numLen <= 9) {
            const isJumpNum = (lastEmittedToken === T.GOTO || lastEmittedToken === T.GOSUB || lastEmittedToken === T.THEN);
            if (iv < 256 && !isJumpNum) {
              if (!reserve(2)) return { err: ERR.LEXER_TOO_LONG, bytesUsed: 0 };
              outputBuf[outPos++] = emitted = T.BYTE;
              outputBuf[outPos++] = iv & 0xFF;
            } else if (iv < 65536) {
              if (!reserve(3)) return { err: ERR.LEXER_TOO_LONG, bytesUsed: 0 };
              outputBuf[outPos++] = emitted = T.WORD;
              this.wr16(outPos, iv, outputBuf);
              outPos += 2;
            } else {
              if (!reserve(5)) return { err: ERR.LEXER_TOO_LONG, bytesUsed: 0 };
              outputBuf[outPos++] = emitted = T.INTEGER;
              this.wri32(outPos, iv | 0, outputBuf);
              outPos += 4;
            }
          } else {
            const parsed = Number(numStr);
            if (Number.isNaN(parsed)) return { err: ERR.LEXER_BAD_NUM, bytesUsed: 0 };
            if (!reserve(5)) return { err: ERR.LEXER_TOO_LONG, bytesUsed: 0 };
            outputBuf[outPos++] = emitted = T.NUMBER;
            this.wrf(outPos, parsed, outputBuf);
            outPos += 4;
          }
          lastEmittedToken = emitted;
          continue;
        }

        // 識別子またはキーワード
        if (isAsciiAlpha(c)) {
          const identBytes = new Uint8Array(MAX_IDENT_LEN);
          let identLen = 0;
          identBytes[identLen++] = inputBytes[inPos++];
          while (inPos < inputBytes.length && (isAsciiAlnum(inputBytes[inPos]) || inputBytes[inPos] === 0x24)) {
            if (identLen < MAX_IDENT_LEN) {
              identBytes[identLen++] = inputBytes[inPos];
            }
            inPos++;
          }
          let identUpper = '';
          for (let i = 0; i < identLen; i++) {
            identUpper += String.fromCharCode(identBytes[i]).toUpperCase();
          }

          let matchedKeyword = -1;
          for (let t = FIRST_IDENT_TOKEN; t <= LAST_IDENT_TOKEN; t++) {
            if (identUpper === KEYWORDS[t - FIRST_NON_ALPHA_TOKEN]) {
              matchedKeyword = t;
              break;
            }
          }

          if (matchedKeyword !== -1) {
            if (!reserve(1)) return { err: ERR.LEXER_TOO_LONG, bytesUsed: 0 };
            outputBuf[outPos++] = lastEmittedToken = matchedKeyword;
            if (matchedKeyword === T.REM) {
              while (inPos < inputBytes.length && inputBytes[inPos] === 0x20) inPos++;
              let endPos = inPos;
              while (endPos < inputBytes.length && inputBytes[endPos] !== 0) endPos++;
              const n = endPos - inPos;
              if (!reserve(n + 2)) return { err: ERR.LEXER_TOO_LONG, bytesUsed: 0 };
              outputBuf[outPos++] = T.STRING;
              outputBuf.set(inputBytes.subarray(inPos, endPos), outPos);
              outPos += n;
              outputBuf[outPos++] = 0;
              inPos = endPos;
            }
            continue;
          }

          // 変数名 ('$' は末尾のみ可)
          let dollarIdx = -1;
          for (let i = 0; i < identLen; i++) {
            if (identBytes[i] === 0x24) {
              dollarIdx = i;
              break;
            }
          }
          if (dollarIdx !== -1 && dollarIdx !== identLen - 1) {
            return { err: ERR.LEXER_UNEXPECTED_INPUT, bytesUsed: 0 };
          }
          if (!reserve(1 + identLen)) return { err: ERR.LEXER_TOO_LONG, bytesUsed: 0 };
          outputBuf[outPos++] = lastEmittedToken = T.IDENT;
          for (let i = 0; i < identLen; i++) {
            outputBuf[outPos + i] = identBytes[i];
          }
          outputBuf[outPos + identLen - 1] |= 0x80;
          outPos += identLen;
          continue;
        }

        // 文字列リテラル "..."
        if (c === 0x22) {
          if (!reserve(1)) return { err: ERR.LEXER_TOO_LONG, bytesUsed: 0 };
          outputBuf[outPos++] = lastEmittedToken = T.STRING;
          inPos++;
          for (;;) {
            if (inPos >= inputBytes.length || inputBytes[inPos] === 0) {
              return { err: ERR.LEXER_UNTERMINATED_STRING, bytesUsed: 0 };
            }
            if (inputBytes[inPos] === 0x22) {
              if (inPos + 1 >= inputBytes.length || inputBytes[inPos + 1] !== 0x22) break;
              inPos++;
            }
            if (!reserve(1)) return { err: ERR.LEXER_TOO_LONG, bytesUsed: 0 };
            outputBuf[outPos++] = inputBytes[inPos++];
          }
          inPos++;
          if (!reserve(1)) return { err: ERR.LEXER_TOO_LONG, bytesUsed: 0 };
          outputBuf[outPos++] = 0;
          continue;
        }

        // 演算子・区切り記号
        let t = 0;
        const nextC = (inPos + 1 < inputBytes.length) ? inputBytes[inPos + 1] : 0;
        switch (c) {
          case 0x28: t = T.LBRACKET; break;  // (
          case 0x29: t = T.RBRACKET; break;  // )
          case 0x2B: t = T.PLUS; break;      // +
          case 0x2D: t = T.MINUS; break;     // -
          case 0x2A: t = T.MULT; break;      // *
          case 0x2F: t = T.DIV; break;       // /
          case 0x3D: t = T.EQUALS; break;    // =
          case 0x3A: t = T.CMD_SEP; break;   // :
          case 0x3B: t = T.SEMICOLON; break; // ;
          case 0x2C: t = T.COMMA; break;     // ,
          case 0x3F: t = T.PRINT; break;     // ? (PRINT 短縮形)
          case 0x3E:                         // > or >=
            if (nextC === 0x3D) { t = T.GT_EQ; inPos++; }
            else t = T.GT;
            break;
          case 0x3C:                         // < or <> or <=
            if (nextC === 0x3E) { t = T.NOT_EQ; inPos++; }
            else if (nextC === 0x3D) { t = T.LT_EQ; inPos++; }
            else t = T.LT;
            break;
          default:
            return { err: ERR.LEXER_UNEXPECTED_INPUT, bytesUsed: 0 };
        }
        inPos++;
        if (!reserve(1)) return { err: ERR.LEXER_TOO_LONG, bytesUsed: 0 };
        outputBuf[outPos++] = lastEmittedToken = t;
      }
    }

    tokenizeString(str, outputBuf, outputStart = 0, outputSize = outputBuf.length - outputStart) {
      return this.tokenize(encodeStringBytes(str), outputBuf, outputStart, outputSize);
    }

    // =========================================================================
    // トークン読み進め・式評価 (100% 同期・単精度 float32)
    // =========================================================================
    nextTok() {
      this.curToken = this.activeBuf[this.tokenPos++];
    }

    readIdent() {
      const buf = this.activeBuf;
      const start = this.tokenPos;
      let p = start;
      while (!(buf[p++] & 0x80)) { /* advance */ }
      const len = p - start;
      const isStr = ((buf[p - 1] & 0x7F) === 0x24);
      this.tokenPos = p;
      this.nextTok();
      return { buf, off: start, len, isStr };
    }

    parseNumberExpr(outBox) {
      const buf = this.activeBuf;
      switch (this.curToken) {
        case T.BYTE: {
          const b = buf[this.tokenPos++];
          if (this.executeMode) outBox.v = f32(b);
          break;
        }
        case T.WORD: {
          const w = this.rd16(this.tokenPos, buf);
          this.tokenPos += 2;
          if (this.executeMode) outBox.v = f32(w);
          break;
        }
        case T.NUMBER:
          if (this.executeMode) outBox.v = this.rdf(this.tokenPos, buf);
          this.tokenPos += 4;
          break;
        default: { // T.INTEGER
          if (this.executeMode) outBox.v = f32(this.rdi32(this.tokenPos, buf));
          this.tokenPos += 4;
          break;
        }
      }
      this.nextTok();
      return TYPE_NUMBER;
    }

    parseSubscriptExpr() {
      let numDims = 0;
      if (this.curToken !== T.LBRACKET) return ERR.EXPR_MISSING_BRACKET;
      this.nextTok();
      for (;;) {
        numDims++;
        const idxBox = { v: 0 };
        const err = this.expectNumber(idxBox);
        if (err) return err;
        if (this.executeMode && !this.stackPushNum(idxBox.v)) {
          return ERR.OUT_OF_MEMORY;
        }
        if (this.curToken === T.RBRACKET) break;
        if (this.curToken === T.COMMA) this.nextTok();
        else return ERR.EXPR_MISSING_BRACKET;
      }
      this.nextTok();
      if (this.executeMode && !this.stackPushNum(numDims)) {
        return ERR.OUT_OF_MEMORY;
      }
      return 0;
    }

    parseFnCallExpr(outBox) {
      const op = this.curToken;
      const fnSpec = TOKEN_FORMAT[op - FIRST_NON_ALPHA_TOKEN];
      this.nextTok();
      if (this.curToken !== T.LBRACKET) return ERR.EXPR_MISSING_BRACKET;
      this.nextTok();

      const reqdArgs = fnSpec & TKN_ARGS_NUM_MASK;
      let argTypes = (fnSpec & TKN_ARG_MASK) >> TKN_ARG_SHIFT;
      const ret = (fnSpec & TKN_RET_TYPE_STR) ? TYPE_STRING : TYPE_NUMBER;
      const argNums = [0, 0, 0];

      for (let i = 0; i < reqdArgs; i++) {
        const box = { v: 0 };
        const val = this.parseExpression(box);
        if (val & ERROR_MASK) return val;
        argNums[i] = box.v;
        if (!(argTypes & 1) && !isTypeNum(val)) return ERR.EXPR_EXPECTED_NUM;
        if ((argTypes & 1) && !isTypeStr(val)) return ERR.EXPR_EXPECTED_STR;
        argTypes >>= 1;
        if (i + 1 < reqdArgs) {
          if (this.curToken !== T.COMMA) return ERR.UNEXPECTED_TOKEN;
          this.nextTok();
        }
      }

      if (this.executeMode) {
        switch (op) {
          case T.INT:
            outBox.v = f32(Math.floor(argNums[0]));
            break;
          case T.STR:
            if (!this.stackPushStr(formatBasicFloat(argNums[0]))) return ERR.OUT_OF_MEMORY;
            break;
          case T.LEN: {
            const sb = this.stackPopStrBytes();
            outBox.v = f32(sb.length);
            break;
          }
          case T.VAL: {
            const savedTok = this.curToken;
            const savedPos = this.tokenPos;
            const savedBuf = this.activeBuf;
            const oldStackEnd = this.sysSTACKEND;
            const strBytes = this.stackGetStrBytes().slice();
            const tokRes = this.tokenize(strBytes, this.mem, this.sysSTACKEND, this.sysVARSTART - this.sysSTACKEND);
            if (tokRes.err) {
              return (tokRes.err === ERR.LEXER_TOO_LONG) ? ERR.OUT_OF_MEMORY : ERR.IN_VAL_INPUT;
            }
            this.activeBuf = this.mem;
            this.tokenPos = this.sysSTACKEND;
            this.sysSTACKEND += tokRes.bytesUsed;
            this.nextTok();
            const vBox = { v: 0 };
            const vRet = this.parseExpression(vBox);
            const trailing = (this.curToken !== T.EOL);
            this.curToken = savedTok;
            this.tokenPos = savedPos;
            this.activeBuf = savedBuf;
            this.sysSTACKEND = oldStackEnd;
            if (vRet & ERROR_MASK) {
              return ((vRet & ERROR_MASK) === ERR.OUT_OF_MEMORY) ? vRet : ERR.IN_VAL_INPUT;
            }
            if (!isTypeNum(vRet)) return ERR.EXPR_EXPECTED_NUM;
            if (trailing) return ERR.IN_VAL_INPUT;
            this.stackPopStrBytes();
            outBox.v = vBox.v;
            break;
          }
          case T.LEFT:
          case T.RIGHT: {
            const tmp = Math.trunc(argNums[1]);
            if (tmp < 0) return ERR.STR_SUBSCRIPT_OUT_RANGE;
            this.stackLeftOrRightStr(tmp, op === T.RIGHT ? 1 : 0);
            break;
          }
          case T.MID: {
            const start = Math.trunc(argNums[1]);
            const tmp = Math.trunc(argNums[2]);
            if (tmp < 0 || start < 1) return ERR.STR_SUBSCRIPT_OUT_RANGE;
            this.stackMidStr(start, tmp);
            break;
          }
          case T.PINREAD:
            if (!this.gpioEnabled) return ERR.UNEXPECTED_TOKEN;
            outBox.v = f32(this.host ? this.host.digitalRead(Math.trunc(argNums[0])) : 0);
            break;
          case T.ANALOGRD:
            if (!this.gpioEnabled) return ERR.UNEXPECTED_TOKEN;
            outBox.v = f32(this.host ? this.host.analogRead(Math.trunc(argNums[0])) : 0);
            break;
          case T.SIN:  outBox.v = f32(Math.sin(argNums[0])); break;
          case T.COS:  outBox.v = f32(Math.cos(argNums[0])); break;
          case T.TAN:  outBox.v = f32(Math.tan(argNums[0])); break;
          case T.EXP:  outBox.v = f32(Math.exp(argNums[0])); break;
          case T.SQRT: outBox.v = f32(Math.sqrt(argNums[0])); break;
          case T.LOG:  outBox.v = f32(Math.log(argNums[0])); break;
          case T.ASC: {
            const sb = this.stackPopStrBytes();
            outBox.v = f32(sb.length > 0 ? (sb[0] & 0xFF) : 0);
            break;
          }
          case T.CHR: {
            if (!(argNums[0] >= 0.0 && argNums[0] <= 255.0)) return ERR.BAD_PARAMETER;
            if (!this.stackPushStrBytes(new Uint8Array([Math.trunc(argNums[0]) & 0xFF]))) return ERR.OUT_OF_MEMORY;
            break;
          }
          default:
            return ERR.UNEXPECTED_TOKEN;
        }
      }
      if (this.curToken !== T.RBRACKET) return ERR.EXPR_MISSING_BRACKET;
      this.nextTok();
      return ret;
    }

    parseIdentifierExpr(outBox) {
      const id = this.readIdent();
      if (this.curToken === T.LBRACKET) {
        const err = this.parseSubscriptExpr();
        if (err) return err;
        if (this.executeMode) {
          if (id.isStr) {
            const res = this.lookupStrArrayElem(id.buf, id.off, id.len);
            if (res.err) return res.err;
            if (!this.stackPushStrBytes(res.bytes)) return ERR.OUT_OF_MEMORY;
          } else {
            const res = this.lookupNumArrayElem(id.buf, id.off, id.len);
            if (res.err) return res.err;
            outBox.v = res.val;
          }
        }
      } else if (this.executeMode) {
        if (id.isStr) {
          const p = this.findVariable(id.buf, id.off, id.len, VAR_TYPE_STRING);
          if (p === -1) return ERR.VARIABLE_NOT_FOUND;
          const bytes = this.readCStringBytes(this.mem, p + 3 + id.len);
          if (!this.stackPushStrBytes(bytes)) return ERR.OUT_OF_MEMORY;
        } else {
          const s = this.findNumSlot(id.buf, id.off, id.len);
          if (s >= 0) {
            const sp = this.slotOff(s);
            if (!(this.mem[sp + 5] & SLOT_INIT)) return ERR.VARIABLE_NOT_FOUND;
            outBox.v = this.rdf(sp);
          } else {
            const p = this.findVariable(id.buf, id.off, id.len, VAR_TYPE_NUM | VAR_TYPE_FORNEXT);
            if (p === -1) return ERR.VARIABLE_NOT_FOUND;
            outBox.v = this.rdf(p + 3 + id.len);
          }
        }
      }
      return id.isStr ? TYPE_STRING : TYPE_NUMBER;
    }

    parseStringExpr() {
      const strBytes = this.readCStringBytes(this.activeBuf, this.tokenPos).slice();
      this.tokenPos += strBytes.length + 1;
      this.nextTok();
      if (this.executeMode && !this.stackPushStrBytes(strBytes)) {
        return ERR.OUT_OF_MEMORY;
      }
      return TYPE_STRING;
    }

    parseParenExpr(outBox) {
      this.nextTok();
      const val = this.parseExpression(outBox);
      if (val & ERROR_MASK) return val;
      if (this.curToken !== T.RBRACKET) return ERR.EXPR_MISSING_BRACKET;
      this.nextTok();
      return val;
    }

    parseUnaryNumExp(outBox) {
      const op = this.curToken;
      this.nextTok();
      const val = this.parsePrimary(outBox);
      if (val & ERROR_MASK) return val;
      if (!isTypeNum(val)) return ERR.EXPR_EXPECTED_NUM;
      if (this.executeMode) {
        outBox.v = (op === T.MINUS) ? f32(-outBox.v) : (outBox.v ? 0.0 : 1.0);
      }
      return TYPE_NUMBER;
    }

    parsePrimary(outBox) {
      if (isPcodeVar(this.curToken)) {
        const sp = this.slotOff(this.curToken & PCODE_VAR_MASK);
        this.tokenPos += this.slotNameLen(sp);
        this.nextTok();
        if (this.executeMode) {
          if (!(this.mem[sp + 5] & SLOT_INIT)) return ERR.VARIABLE_NOT_FOUND;
          outBox.v = this.rdf(sp);
        }
        return TYPE_NUMBER;
      }

      switch (this.curToken) {
        case T.BYTE:
        case T.WORD:
        case T.NUMBER:
        case T.INTEGER:  return this.parseNumberExpr(outBox);
        case T.IDENT:    return this.parseIdentifierExpr(outBox);
        case T.STRING:   return this.parseStringExpr();
        case T.LBRACKET: return this.parseParenExpr(outBox);
        case T.RND:
          this.nextTok();
          if (this.executeMode) outBox.v = f32(Math.random());
          return TYPE_NUMBER;
        case T.INKEY:
          this.nextTok();
          if (this.executeMode) {
            const k = this.host ? this.host.getKey() : 0;
            const bytes = k ? new Uint8Array([k & 0xFF]) : new Uint8Array(0);
            if (!this.stackPushStrBytes(bytes)) return ERR.OUT_OF_MEMORY;
          }
          return TYPE_STRING;
        case T.MINUS:
        case T.NOT:      return this.parseUnaryNumExp(outBox);
        case T.INT:
        case T.STR:
        case T.LEN:
        case T.VAL:
        case T.LEFT:
        case T.RIGHT:
        case T.MID:
        case T.SIN:
        case T.COS:
        case T.TAN:
        case T.EXP:
        case T.SQRT:
        case T.LOG:
        case T.ASC:
        case T.CHR:      return this.parseFnCallExpr(outBox);
        case T.PINREAD:
        case T.ANALOGRD:
          if (!this.gpioEnabled) return ERR.UNEXPECTED_TOKEN;
          return this.parseFnCallExpr(outBox);
        default:         return ERR.UNEXPECTED_TOKEN;
      }
    }

    getTokPrecedence() {
      const t = this.curToken;
      if (t < T.PLUS) return -1;
      if (t <= T.MINUS) return 30;
      if (t <= T.DIV) return 40;
      if (t === T.EQUALS || t === T.NOT_EQ) return 10;
      if (t <= T.LT_EQ) return 20;
      if (t === T.MOD) return 40;
      if (t === T.AND || t === T.OR) return 5;
      return -1;
    }

    parseBinOpRHS(exprPrec, lhsVal, lhsBox) {
      for (;;) {
        const tokPrec = this.getTokPrecedence();
        if (tokPrec < exprPrec) return lhsVal;

        const binOp = this.curToken;
        this.nextTok();
        const rhsBox = { v: 0 };
        let rhsVal = this.parsePrimary(rhsBox);
        if (rhsVal & ERROR_MASK) return rhsVal;

        const nextPrec = this.getTokPrecedence();
        if (tokPrec < nextPrec) {
          rhsVal = this.parseBinOpRHS(tokPrec + 1, rhsVal, rhsBox);
          if (rhsVal & ERROR_MASK) return rhsVal;
        }

        if (isTypeNum(lhsVal) && isTypeNum(rhsVal)) {
          if (this.executeMode) {
            const l = f32(lhsBox.v);
            const r = f32(rhsBox.v);
            let v = 0;
            switch (binOp) {
              case T.PLUS:   v = f32(l + r); break;
              case T.MINUS:  v = f32(l - r); break;
              case T.MULT:   v = f32(l * r); break;
              case T.DIV:
                if (r === 0) return ERR.EXPR_DIV_ZERO;
                v = f32(l / r);
                break;
              case T.MOD: {
                const ri = Math.trunc(r);
                if (ri === 0) return ERR.EXPR_DIV_ZERO;
                v = f32(Math.trunc(l) % ri);
                break;
              }
              case T.LT:     v = (l <  r) ? 1.0 : 0.0; break;
              case T.GT:     v = (l >  r) ? 1.0 : 0.0; break;
              case T.EQUALS: v = (l === r) ? 1.0 : 0.0; break;
              case T.NOT_EQ: v = (l !== r) ? 1.0 : 0.0; break;
              case T.LT_EQ:  v = (l <= r) ? 1.0 : 0.0; break;
              case T.GT_EQ:  v = (l >= r) ? 1.0 : 0.0; break;
              case T.AND:    v = (r !== 0.0) ? l : 0.0; break;
              case T.OR:     v = (r !== 0.0) ? 1.0 : l; break;
              default:       return ERR.UNEXPECTED_TOKEN;
            }
            lhsBox.v = v;
          }
        } else if (isTypeStr(lhsVal) && isTypeStr(rhsVal)) {
          if (binOp === T.PLUS) {
            if (this.executeMode) this.stackAdd2Strs();
          } else if (binOp >= T.EQUALS && binOp <= T.LT_EQ) {
            if (this.executeMode) {
              const rBytes = this.stackPopStrBytes();
              const lBytes = this.stackPopStrBytes();
              let cmp = 0;
              const minLen = Math.min(lBytes.length, rBytes.length);
              for (let i = 0; i < minLen; i++) {
                if (lBytes[i] !== rBytes[i]) {
                  cmp = lBytes[i] - rBytes[i];
                  break;
                }
              }
              if (cmp === 0) cmp = lBytes.length - rBytes.length;
              let v = false;
              switch (binOp) {
                case T.EQUALS: v = (cmp === 0); break;
                case T.NOT_EQ: v = (cmp !== 0); break;
                case T.GT:     v = (cmp >  0); break;
                case T.LT:     v = (cmp <  0); break;
                case T.GT_EQ:  v = (cmp >= 0); break;
                default:       v = (cmp <= 0); break;
              }
              lhsBox.v = v ? 1.0 : 0.0;
            }
            lhsVal = TYPE_NUMBER;
          } else {
            return ERR.UNEXPECTED_TOKEN;
          }
        } else {
          return ERR.UNEXPECTED_TOKEN;
        }
      }
    }

    parseExpression(outBox) {
      if (this._evalDepth > 48) return ERR.OUT_OF_MEMORY; // STACK_OK() 相当
      this._evalDepth++;
      try {
        const val = this.parsePrimary(outBox);
        if (val & ERROR_MASK) return val;
        return this.parseBinOpRHS(0, val, outBox);
      } finally {
        this._evalDepth--;
      }
    }

    expectNumber(outBox) {
      const val = this.parseExpression(outBox);
      if (val & ERROR_MASK) return val & ERROR_MASK;
      if (!isTypeNum(val)) return ERR.EXPR_EXPECTED_NUM;
      return 0;
    }

    expectUint(outBox) {
      const fBox = { v: 0 };
      const err = this.expectNumber(fBox);
      if (err) return err;
      if (this.executeMode) {
        if (!(fBox.v >= 0.0)) return ERR.BAD_LINE_NUM;
        if (fBox.v > 65535.0) return ERR.LINE_NUM_TOO_BIG;
        outBox.v = Math.trunc(fBox.v);
      }
      return 0;
    }

    // =========================================================================
    // ジャンプ・位置復帰 (basic.cpp 1470-1523行目)
    // =========================================================================
    gotoLine(off) {
      this.jumped = true;
      if (off >= this.sysPROGEND) {
        this.endRun = true;
        return;
      }
      this.curLineOff = off;
      this.lineNumber = this.rd16(off + 1);
      this.activeBuf = this.mem;
      this.tokenPos = off + 3;
      this.nextTok();
    }

    getNextStmtPos() {
      if (this.curLineOff === DIRECT_LINE_OFF) {
        return {
          lineOff: DIRECT_LINE_OFF,
          tokOff: ((this.curToken === T.CMD_SEP) ? this.tokenPos : (this.tokenPos - 1)) & 0xFF
        };
      }
      if (this.curToken === T.CMD_SEP) {
        return {
          lineOff: this.curLineOff,
          tokOff: (this.tokenPos - this.curLineOff) & 0xFF
        };
      }
      const nextLine = this.curLineOff + this.mem[this.curLineOff];
      if (nextLine < this.sysPROGEND) {
        return {
          lineOff: nextLine,
          tokOff: 3
        };
      }
      return {
        lineOff: this.curLineOff,
        tokOff: ((this.tokenPos - 1) - this.curLineOff) & 0xFF
      };
    }

    resumeAt(lineOff, tokOff, directBuf = this.tokenBuf) {
      this.jumped = true;
      if (lineOff === DIRECT_LINE_OFF) {
        this.curLineOff = DIRECT_LINE_OFF;
        this.lineNumber = 0;
        this.activeBuf = directBuf;
        this.tokenPos = tokOff;
      } else {
        this.curLineOff = lineOff;
        this.lineNumber = this.rd16(lineOff + 1);
        this.activeBuf = this.mem;
        this.tokenPos = lineOff + tokOff;
      }
      this.nextTok();
    }

    findJumpTarget(target) {
      const start = (this.curLineOff !== DIRECT_LINE_OFF && this.lineNumber < target) ? this.curLineOff : 0;
      return this.findProgLine(target, start);
    }

    // =========================================================================
    // 構文チェック用（Pass 1: 同期・副作用なし）
    // =========================================================================
    checkStatementSyntax() {
      if (isPcodeVar(this.curToken)) {
        const sp = this.slotOff(this.curToken & PCODE_VAR_MASK);
        this.tokenPos += this.slotNameLen(sp);
        this.nextTok();
        if (this.curToken !== T.EQUALS) return ERR.UNEXPECTED_TOKEN;
        this.nextTok();
        return this.expectNumber({ v: 0 });
      }

      const op = this.curToken;
      switch (op) {
        case T.LET:
          this.nextTok();
          return this._checkAssignmentSyntax(false);
        case T.IDENT:
          return this._checkAssignmentSyntax(false);
        case T.INPUT:
          this.nextTok();
          return this._checkAssignmentSyntax(true);
        case T.IF: {
          this.nextTok();
          const err = this.expectNumber({ v: 0 });
          if (err) return err;
          if (this.curToken !== T.THEN) return ERR.MISSING_THEN;
          this.nextTok();
          if (this.curToken === T.PCODE_LINE_ADDR) {
            this.tokenPos += 2;
            this.nextTok();
            return 0;
          }
          if (this.curToken === T.BYTE || this.curToken === T.WORD || this.curToken === T.INTEGER) {
            if (this.curToken === T.INTEGER) return ERR.LINE_NUM_TOO_BIG;
            this.tokenPos += (this.curToken === T.BYTE) ? 1 : 2;
            this.nextTok();
            return 0;
          }
          this.noSep = true;
          return 0;
        }
        case T.FOR: {
          this.nextTok();
          if (isPcodeVar(this.curToken)) {
            this.tokenPos += this.slotNameLen(this.slotOff(this.curToken & PCODE_VAR_MASK));
            this.nextTok();
          } else if (this.curToken === T.IDENT) {
            const id = this.readIdent();
            if (id.isStr) return ERR.UNEXPECTED_TOKEN;
          } else {
            return ERR.UNEXPECTED_TOKEN;
          }
          if (this.curToken !== T.EQUALS) return ERR.UNEXPECTED_TOKEN;
          this.nextTok();
          let err = this.expectNumber({ v: 0 });
          if (err) return err;
          if (this.curToken !== T.TO) return ERR.UNEXPECTED_TOKEN;
          this.nextTok();
          err = this.expectNumber({ v: 0 });
          if (err) return err;
          if (this.curToken === T.STEP) {
            this.nextTok();
            err = this.expectNumber({ v: 0 });
            if (err) return err;
          }
          return 0;
        }
        case T.NEXT: {
          this.nextTok();
          if (isPcodeVar(this.curToken)) {
            this.tokenPos += this.slotNameLen(this.slotOff(this.curToken & PCODE_VAR_MASK));
            this.nextTok();
            return 0;
          }
          if (this.curToken !== T.IDENT) return ERR.UNEXPECTED_TOKEN;
          const id = this.readIdent();
          return id.isStr ? ERR.UNEXPECTED_TOKEN : 0;
        }
        case T.GOTO:
        case T.GOSUB: {
          this.nextTok();
          if (this.curToken === T.PCODE_LINE_ADDR) {
            this.tokenPos += 2;
            this.nextTok();
            return 0;
          }
          return this.expectUint({ v: 0 });
        }
        case T.PRINT: {
          this.nextTok();
          while (this.curToken !== T.EOL && this.curToken !== T.CMD_SEP) {
            const val = this.parseExpression({ v: 0 });
            if (val & ERROR_MASK) return val & ERROR_MASK;
            if (this.curToken === T.SEMICOLON) this.nextTok();
          }
          return 0;
        }
        case T.LIST: {
          this.nextTok();
          if (this.curToken !== T.EOL && this.curToken !== T.CMD_SEP) {
            const err = this.expectUint({ v: 0 });
            if (err) return err;
          }
          if (this.curToken === T.COMMA) {
            this.nextTok();
            const err = this.expectUint({ v: 0 });
            if (err) return err;
          }
          return 0;
        }
        case T.RUN: {
          this.nextTok();
          if (this.curToken !== T.EOL && this.curToken !== T.CMD_SEP) {
            return this.expectUint({ v: 0 });
          }
          return 0;
        }
        case T.REM:
          this.nextTok();
          this.tokenPos += this.cStringByteLen(this.activeBuf, this.tokenPos) + 1;
          this.nextTok();
          return 0;
        case T.DIM: {
          this.nextTok();
          if (this.curToken !== T.IDENT) return ERR.UNEXPECTED_TOKEN;
          this.readIdent();
          return this.parseSubscriptExpr();
        }
        case T.PAUSE:
          this.nextTok();
          return this.expectNumber({ v: 0 });
        case T.IMG: {
          this.nextTok();
          const val = this.parseExpression({ v: 0 });
          if (val & ERROR_MASK) return val & ERROR_MASK;
          if (!isTypeStr(val)) return ERR.EXPR_EXPECTED_STR;
          return 0;
        }
        case T.LOAD:
        case T.SAVE:
        case T.DELETE: {
          this.nextTok();
          if (op === T.SAVE && this.curToken === T.PLUS) {
            this.nextTok();
          } else if (this.curToken !== T.EOL && this.curToken !== T.CMD_SEP) {
            const val = this.parseExpression({ v: 0 });
            if (val & ERROR_MASK) return val & ERROR_MASK;
            if (!isTypeStr(val)) return ERR.EXPR_EXPECTED_STR;
          }
          return 0;
        }
        case T.POSITION:
        case T.PIN:
        case T.PINMODE: {
          if ((op === T.PIN || op === T.PINMODE) && !this.gpioEnabled) return ERR.UNEXPECTED_CMD;
          this.nextTok();
          let err = this.expectNumber({ v: 0 });
          if (err) return err;
          if (this.curToken !== T.COMMA) return ERR.UNEXPECTED_TOKEN;
          this.nextTok();
          return this.expectNumber({ v: 0 });
        }
        case T.NEW:
        case T.STOP:
        case T.CONT:
        case T.RETURN:
        case T.CLS:
        case T.DIR:
          this.nextTok();
          return 0;
        default:
          return ERR.UNEXPECTED_CMD;
      }
    }

    _checkAssignmentSyntax(inputStmt) {
      if (this.curToken !== T.IDENT) return ERR.UNEXPECTED_TOKEN;
      const id = this.readIdent();
      if (this.curToken === T.LBRACKET) {
        const err = this.parseSubscriptExpr();
        if (err) return err;
      }
      if (inputStmt) return 0;
      if (this.curToken !== T.EQUALS) return ERR.UNEXPECTED_TOKEN;
      this.nextTok();
      const val = this.parseExpression({ v: 0 });
      if (val & ERROR_MASK) return val & ERROR_MASK;
      if (!id.isStr && !isTypeNum(val)) return ERR.EXPR_EXPECTED_NUM;
      if (id.isStr && !isTypeStr(val)) return ERR.EXPR_EXPECTED_STR;
      return 0;
    }

    runSyntaxCheckPass() {
      const savedExec = this.executeMode;
      this.executeMode = false;
      try {
        for (;;) {
          if (this.curToken === T.EOL) return ERR.NONE;
          this.noSep = false;
          const ret = this.checkStatementSyntax();
          if (ret) return ret;
          if (this.curToken === T.EOL || this.noSep) continue;
          if (this.curToken !== T.CMD_SEP) return ERR.UNEXPECTED_CMD;
          this.nextTok();
          if (this.curToken === T.EOL) return ERR.UNEXPECTED_CMD;
        }
      } finally {
        this.executeMode = savedExec;
      }
    }

    // =========================================================================
    // 1文実行 (Pass 2: 非同期対応 - INPUT / PAUSE / DIR waitKey)
    // =========================================================================
    async execSingleStatement() {
      this.executeMode = true;

      if (isPcodeVar(this.curToken)) {
        return await this._execFastSlotAssign(false);
      }

      const op = this.curToken;
      switch (op) {
        case T.LET:
          this.nextTok();
          return await this._execAssignment(false);
        case T.IDENT:
          return await this._execAssignment(false);
        case T.INPUT:
          this.nextTok();
          return await this._execAssignment(true);

        case T.IF: {
          this.nextTok();
          const condBox = { v: 0 };
          const err = this.expectNumber(condBox);
          if (err) return err;
          if (this.curToken !== T.THEN) return ERR.MISSING_THEN;
          this.nextTok();

          if (this.curToken === T.PCODE_LINE_ADDR) {
            const off = this.rd16(this.tokenPos, this.activeBuf);
            this.tokenPos += 2;
            if (condBox.v !== 0.0) this.gotoLine(off);
            else this.curToken = T.EOL;
            return 0;
          }
          if (this.curToken === T.BYTE || this.curToken === T.WORD || this.curToken === T.INTEGER) {
            if (this.curToken === T.INTEGER) return ERR.LINE_NUM_TOO_BIG;
            const target = (this.curToken === T.BYTE)
              ? this.activeBuf[this.tokenPos++]
              : this.rd16(this.tokenPos, this.activeBuf);
            if (this.curToken === T.WORD) this.tokenPos += 2;
            if (condBox.v !== 0.0) {
              if (target === 0) return ERR.BAD_LINE_NUM;
              this.gotoLine(this.findJumpTarget(target));
            } else {
              this.curToken = T.EOL;
            }
            return 0;
          }
          this.noSep = true;
          if (condBox.v === 0.0) {
            this.curToken = T.EOL;
          }
          return 0;
        }

        case T.FOR: {
          const startBox = { v: 0 }, endBox = { v: 0 }, stepBox = { v: 1.0 };
          this.nextTok();
          let slot = -1;
          let sp = -1;
          let id = null;
          if (isPcodeVar(this.curToken)) {
            slot = this.curToken & PCODE_VAR_MASK;
            sp = this.slotOff(slot);
            this.tokenPos += this.slotNameLen(sp);
            this.nextTok();
          } else if (this.curToken === T.IDENT) {
            id = this.readIdent();
            if (id.isStr) return ERR.UNEXPECTED_TOKEN;
          } else {
            return ERR.UNEXPECTED_TOKEN;
          }
          if (this.curToken !== T.EQUALS) return ERR.UNEXPECTED_TOKEN;
          this.nextTok();
          let err = this.expectNumber(startBox);
          if (err) return err;
          if (this.curToken !== T.TO) return ERR.UNEXPECTED_TOKEN;
          this.nextTok();
          err = this.expectNumber(endBox);
          if (err) return err;
          if (this.curToken === T.STEP) {
            this.nextTok();
            err = this.expectNumber(stepBox);
            if (err) return err;
          }

          const nextPos = this.getNextStmtPos();
          if (slot < 0 && this.numSlots > 0 && id) {
            slot = this.findNumSlot(id.buf, id.off, id.len);
            if (slot >= 0) sp = this.slotOff(slot);
          }
          if (sp !== -1) {
            const fp = this.allocSlotForFrame(slot);
            if (fp === -1) return ERR.OUT_OF_MEMORY;
            this.wrf(sp, startBox.v);
            this.mem[sp + 5] |= (SLOT_INIT | SLOT_FOR_ACTIVE);
            this.wrf(fp, stepBox.v);
            this.wrf(fp + 4, endBox.v);
            this.wr16(fp + 8, nextPos.lineOff);
            this.mem[fp + 10] = nextPos.tokOff & 0xFF;
          } else if (!this.storeDynForVariable(id.buf, id.off, id.len, startBox.v, stepBox.v, endBox.v, nextPos.lineOff, nextPos.tokOff)) {
            return ERR.OUT_OF_MEMORY;
          }
          return 0;
        }

        case T.NEXT: {
          this.nextTok();
          if (isPcodeVar(this.curToken)) {
            const slot = this.curToken & PCODE_VAR_MASK;
            const sp = this.slotOff(slot);
            this.tokenPos += this.slotNameLen(sp);
            this.nextTok();
            return this._stepSlotFor(slot);
          }
          if (this.curToken !== T.IDENT) return ERR.UNEXPECTED_TOKEN;
          const id = this.readIdent();
          if (id.isStr) return ERR.UNEXPECTED_TOKEN;
          const s = this.findNumSlot(id.buf, id.off, id.len);
          if (s >= 0) return this._stepSlotFor(s);

          const p = this.findVariable(id.buf, id.off, id.len, VAR_TYPE_NUM | VAR_TYPE_FORNEXT);
          if (p === -1) return ERR.VARIABLE_NOT_FOUND;
          if (this.mem[p + 2] !== VAR_TYPE_FORNEXT) return ERR.NEXT_WITHOUT_FOR;
          const d = p + 3 + id.len;
          const step = this.rdf(d + 4);
          const end = this.rdf(d + 8);
          const v = f32(this.rdf(d) + step);
          this.wrf(d, v);
          if ((step >= 0.0 && v <= end) || (step < 0.0 && v >= end)) {
            this.resumeAt(this.rd16(d + 12), this.mem[d + 14]);
          } else {
            this.mem[p + 2] = VAR_TYPE_NUM;
          }
          return 0;
        }

        case T.GOTO: {
          this.nextTok();
          if (this.curToken === T.PCODE_LINE_ADDR) {
            const off = this.rd16(this.tokenPos, this.activeBuf);
            this.tokenPos += 2;
            this.gotoLine(off);
            return 0;
          }
          const targetBox = { v: 0 };
          const err = this.expectUint(targetBox);
          if (err) return err;
          if (targetBox.v === 0) return ERR.BAD_LINE_NUM;
          this.gotoLine(this.findJumpTarget(targetBox.v));
          return 0;
        }

        case T.GOSUB: {
          this.nextTok();
          let dest = 0;
          if (this.curToken === T.PCODE_LINE_ADDR) {
            dest = this.rd16(this.tokenPos, this.activeBuf);
            this.tokenPos += 2;
            this.nextTok();
          } else {
            const targetBox = { v: 0 };
            const err = this.expectUint(targetBox);
            if (err) return err;
            if (targetBox.v === 0) return ERR.BAD_LINE_NUM;
            dest = this.findJumpTarget(targetBox.v);
          }
          const nextPos = this.getNextStmtPos();
          if (!this.gosubStackPush(nextPos.lineOff, nextPos.tokOff)) return ERR.OUT_OF_MEMORY;
          this.gotoLine(dest);
          return 0;
        }

        case T.PRINT: {
          this.nextTok();
          let newLine = true;
          while (this.curToken !== T.EOL && this.curToken !== T.CMD_SEP) {
            if (this.curToken === T.STRING) {
              const strBytes = this.readCStringBytes(this.activeBuf, this.tokenPos);
              const slen = strBytes.length + 1;
              const peek = this.activeBuf[this.tokenPos + slen];
              if (peek === T.EOL || peek === T.CMD_SEP || peek === T.SEMICOLON) {
                const s = decodeBytesToString(strBytes);
                this.tokenPos += slen;
                this.nextTok();
                this.host.outputString(s);
                newLine = true;
                if (this.curToken === T.SEMICOLON) {
                  newLine = false;
                  this.nextTok();
                }
                continue;
              }
            }
            const numBox = { v: 0 };
            const val = this.parseExpression(numBox);
            if (val & ERROR_MASK) return val & ERROR_MASK;
            if (isTypeNum(val)) {
              this.host.outputString(formatBasicFloat(numBox.v));
            } else {
              this.host.outputString(decodeBytesToString(this.stackPopStrBytes()));
            }
            newLine = true;
            if (this.curToken === T.SEMICOLON) {
              newLine = false;
              this.nextTok();
            }
          }
          if (newLine) this.host.newLine(false);
          this.host.refresh();
          return 0;
        }

        case T.LIST: {
          this.nextTok();
          const firstBox = { v: 0 }, lastBox = { v: 0 };
          if (this.curToken !== T.EOL && this.curToken !== T.CMD_SEP) {
            const err = this.expectUint(firstBox);
            if (err) return err;
          }
          if (this.curToken === T.COMMA) {
            this.nextTok();
            const err = this.expectUint(lastBox);
            if (err) return err;
          }
          this.listProgToHost(firstBox.v, lastBox.v);
          this.host.showBuffer();
          return 0;
        }

        case T.RUN: {
          this.nextTok();
          const startBox = { v: 1 };
          if (this.curToken !== T.EOL && this.curToken !== T.CMD_SEP) {
            const err = this.expectUint(startBox);
            if (err) return err;
            if (startBox.v === 0) return ERR.BAD_LINE_NUM;
          }
          this.clearRunState();
          this.compilePCode();
          this.gotoLine(this.findProgLine(startBox.v, 0));
          return 0;
        }

        case T.REM:
          this.nextTok();
          this.tokenPos += this.cStringByteLen(this.activeBuf, this.tokenPos) + 1;
          this.nextTok();
          return 0;

        case T.DIM: {
          this.nextTok();
          if (this.curToken !== T.IDENT) return ERR.UNEXPECTED_TOKEN;
          const id = this.readIdent();
          const err = this.parseSubscriptExpr();
          if (err) return err;
          return this.createArray(id.buf, id.off, id.len, id.isStr);
        }

        case T.PAUSE: {
          this.nextTok();
          const fBox = { v: 0 };
          const err = this.expectNumber(fBox);
          if (err) return err;
          const ms = Math.trunc(fBox.v);
          if (ms < 0) return ERR.BAD_PARAMETER;
          this.host.showBuffer();
          if (ms > 0) {
            const prevState = this.runState;
            this.runState = 'waiting_pause';
            this._emitStateChange();
            const interrupted = await this._sleepMsCancellable(ms);
            this.runState = prevState;
            this._emitStateChange();
            if (interrupted === 'break') return ERR.BREAK_PRESSED;
          }
          return 0;
        }

        case T.IMG: {
          this.nextTok();
          const val = this.parseExpression({ v: 0 });
          if (val & ERROR_MASK) return val & ERROR_MASK;
          if (!isTypeStr(val)) return ERR.EXPR_EXPECTED_STR;
          const hex = decodeBytesToString(this.stackPopStrBytes());
          this.host.drawImgHex(hex);
          return 0;
        }

        case T.LOAD:
        case T.SAVE:
        case T.DELETE:
          return this._execLoadSave(op);

        case T.POSITION:
        case T.PIN:
        case T.PINMODE: {
          if ((op === T.PIN || op === T.PINMODE) && !this.gpioEnabled) return ERR.UNEXPECTED_CMD;
          this.nextTok();
          const f1 = { v: 0 }, f2 = { v: 0 };
          let err = this.expectNumber(f1);
          if (err) return err;
          if (this.curToken !== T.COMMA) return ERR.UNEXPECTED_TOKEN;
          this.nextTok();
          err = this.expectNumber(f2);
          if (err) return err;
          if (!(f1.v >= 0.0 && f1.v <= 255.0) || !(f2.v >= 0.0 && f2.v <= 255.0)) {
            return ERR.BAD_PARAMETER;
          }
          const a = Math.trunc(f1.v);
          const b = Math.trunc(f2.v);
          if (op === T.POSITION) this.host.moveCursor(a, b);
          else if (op === T.PIN) this.host.digitalWrite(a, b);
          else if (op === T.PINMODE) this.host.pinMode(a, b);
          return 0;
        }

        case T.NEW:
          this.nextTok();
          this.reset();
          this.endRun = true;
          return 0;

        case T.STOP:
          this.nextTok();
          if (this.curLineOff !== DIRECT_LINE_OFF) {
            const np = this.getNextStmtPos();
            this.stopLineOff = np.lineOff;
            this.stopTokOff = np.tokOff;
          }
          return ERR.STOP_STATEMENT;

        case T.CONT:
          this.nextTok();
          if (this.stopLineOff !== DIRECT_LINE_OFF) {
            this.resumeAt(this.stopLineOff, this.stopTokOff);
          }
          return 0;

        case T.RETURN: {
          this.nextTok();
          const entry = this.gosubStackPop();
          if (!entry) return ERR.RETURN_WITHOUT_GOSUB;
          this.resumeAt(entry.lineOff, entry.tokOff);
          return 0;
        }

        case T.CLS:
          this.nextTok();
          this.host.cls();
          this.host.refresh();
          return 0;

        case T.DIR:
          this.nextTok();
          if (this.eeprom && this.eeprom.externalEnabled) {
            const prevState = this.runState;
            this.runState = 'waiting_key';
            this._emitStateChange();
            const ret = await this._execDirAsync();
            this.runState = prevState;
            this._emitStateChange();
            if (ret) return ret;
          }
          return 0;

        default:
          return ERR.UNEXPECTED_CMD;
      }
    }

    async _execFastSlotAssign(inputStmt) {
      const sp = this.slotOff(this.curToken & PCODE_VAR_MASK);
      this.tokenPos += this.slotNameLen(sp);
      this.nextTok();
      let num = 0;
      if (inputStmt) {
        const res = await this._requestHostLineInput();
        if (res === null) return ERR.BREAK_PRESSED;
        const parsed = parseFloat(res);
        num = Number.isNaN(parsed) ? 0 : f32(parsed);
        this.host.newLine(false);
        this.host.showBuffer();
      } else {
        if (this.curToken !== T.EQUALS) return ERR.UNEXPECTED_TOKEN;
        this.nextTok();
        const box = { v: 0 };
        const err = this.expectNumber(box);
        if (err) return err;
        num = box.v;
      }
      this.wrf(sp, num);
      this.mem[sp + 5] |= SLOT_INIT;
      return 0;
    }

    async _execAssignment(inputStmt) {
      if (isPcodeVar(this.curToken)) return await this._execFastSlotAssign(inputStmt);
      if (this.curToken !== T.IDENT) return ERR.UNEXPECTED_TOKEN;

      const id = this.readIdent();
      const nameCopy = id.buf.slice(id.off, id.off + id.len);
      let isArray = false;
      if (this.curToken === T.LBRACKET) {
        const err = this.parseSubscriptExpr();
        if (err) return err;
        isArray = true;
      }

      let val = 0;
      let num = 0;
      if (inputStmt) {
        const inputStr = await this._requestHostLineInput();
        if (inputStr === null) return ERR.BREAK_PRESSED;
        if (id.isStr) {
          if (!this.stackPushStr(inputStr)) return ERR.OUT_OF_MEMORY;
        } else {
          const parsed = parseFloat(inputStr);
          num = Number.isNaN(parsed) ? 0 : f32(parsed);
        }
        this.host.newLine(false);
        this.host.showBuffer();
        val = id.isStr ? TYPE_STRING : TYPE_NUMBER;
      } else {
        if (this.curToken !== T.EQUALS) return ERR.UNEXPECTED_TOKEN;
        this.nextTok();
        const box = { v: 0 };
        val = this.parseExpression(box);
        if (val & ERROR_MASK) return val & ERROR_MASK;
        num = box.v;
      }

      if (!id.isStr) {
        if (!isTypeNum(val)) return ERR.EXPR_EXPECTED_NUM;
        if (isArray) {
          const err = this.setNumArrayElem(nameCopy, 0, id.len, num);
          if (err) return err;
        } else if (!this.storeNumVariable(nameCopy, 0, id.len, num)) {
          return ERR.OUT_OF_MEMORY;
        }
      } else {
        if (!isTypeStr(val)) return ERR.EXPR_EXPECTED_STR;
        if (isArray) {
          const err = this.setStrArrayElem(nameCopy, 0, id.len);
          if (err) return err;
        } else {
          const strBytes = this.stackPopStrBytes();
          if (!this.storeStrVariableBytes(nameCopy, 0, id.len, strBytes)) {
            return ERR.OUT_OF_MEMORY;
          }
        }
      }
      return 0;
    }

    _stepSlotFor(slot) {
      const sp = this.slotOff(slot);
      const flags = this.mem[sp + 5];
      if (!(flags & SLOT_INIT)) return ERR.VARIABLE_NOT_FOUND;
      if (!(flags & SLOT_FOR_ACTIVE)) return ERR.NEXT_WITHOUT_FOR;
      const fp = this.findSlotForFrame(slot);
      if (fp === -1) return ERR.NEXT_WITHOUT_FOR;
      const step = this.rdf(fp);
      const end = this.rdf(fp + 4);
      const v = f32(this.rdf(sp) + step);
      this.wrf(sp, v);
      if ((step >= 0.0 && v <= end) || (step < 0.0 && v >= end)) {
        this.resumeAt(this.rd16(fp + 8), this.mem[fp + 10]);
      } else {
        this.mem[sp + 5] &= ~SLOT_FOR_ACTIVE;
      }
      return 0;
    }

    _execLoadSave(op) {
      let autoexec = false;
      let gotFileName = false;
      this.nextTok();
      if (op === T.SAVE && this.curToken === T.PLUS) {
        this.nextTok();
        autoexec = true;
      } else if (this.curToken !== T.EOL && this.curToken !== T.CMD_SEP) {
        const val = this.parseExpression({ v: 0 });
        if (val & ERROR_MASK) return val & ERROR_MASK;
        if (!isTypeStr(val)) return ERR.EXPR_EXPECTED_STR;
        gotFileName = true;
      }

      if (!this.eeprom) return ERR.BAD_PARAMETER;

      let loadedLen = null;
      if (gotFileName) {
        if (!this.eeprom.externalEnabled) return ERR.BAD_PARAMETER;
        const nameStr = decodeBytesToString(this.stackPopStrBytes());
        if (nameStr.length > MAX_IDENT_LEN || nameStr.length === 0) return ERR.BAD_PARAMETER;
        if (op === T.SAVE) {
          const wasLinked = this.tokensLinked;
          this.unlinkTokens();
          const ok = this.eeprom.saveExtEEPROM(nameStr, this.mem, this.sysPROGEND);
          if (wasLinked && this.curLineOff !== DIRECT_LINE_OFF) this.linkTokensOnly(false);
          return ok ? 0 : ERR.OUT_OF_MEMORY;
        }
        if (op === T.DELETE) {
          return this.eeprom.removeExtEEPROM(nameStr) ? 0 : ERR.BAD_PARAMETER;
        }
        this.prepareForEdit();
        loadedLen = this.eeprom.loadExtEEPROM(nameStr, this.mem, MEMORY_SIZE);
      } else {
        if (op === T.SAVE) {
          const wasLinked = this.tokensLinked;
          this.unlinkTokens();
          const ok = this.eeprom.saveInternalProgram(this.mem, this.sysPROGEND, autoexec);
          if (wasLinked && this.curLineOff !== DIRECT_LINE_OFF) this.linkTokensOnly(false);
          return ok ? 0 : ERR.OUT_OF_MEMORY;
        }
        if (op !== T.LOAD) return ERR.UNEXPECTED_CMD;
        this.prepareForEdit();
        loadedLen = this.eeprom.loadInternalProgram(this.mem, MEMORY_SIZE);
      }

      if (loadedLen === null) return ERR.BAD_PARAMETER;
      this.sysPROGEND = loadedLen;
      this.tokensLinked = false;
      this.numSlots = 0;
      this.numForFrames = 0;
      this.sysSLOTSTART = this.sysFORSTART = this.sysVARSTART = MEMORY_SIZE;
      this.clearRunState();
      if (this.curLineOff !== DIRECT_LINE_OFF) this.endRun = true;
      this._emitProgramChange();
      return 0;
    }

    async _execDirAsync() {
      const info = this.eeprom.listExternalFiles();
      const count = info.files.length;
      if (count === 0) {
        this.host.outputFreeMem(info.freeBytes);
        this.host.showBuffer();
        return 0;
      }

      const KEY_ESC   = 0x1B;
      const KEY_ENTER = 0x0D;
      const KEY_SPACE = 0x20;
      const KEY_LEFT  = 180;
      const KEY_UP    = 181;
      const KEY_DOWN  = 182;
      const KEY_RIGHT = 183;

      let sel = 0;
      let lastPage = -1;
      let lastRowMax = -1;
      let needRedraw = true;

      for (;;) {
        const rowMax = Math.max(4, this.host.rowMax);
        const listRows = rowMax - 2;            // 128x64: 6行 / 128x32: 2行
        const perPage = listRows * 2;           // 128x64: 12件 / 128x32: 4件
        const totalPages = Math.ceil(count / perPage);
        const page = Math.floor(sel / perPage);

        if (needRedraw || page !== lastPage || rowMax !== lastRowMax) {
          lastPage = page;
          lastRowMax = rowMax;
          needRedraw = false;
          this.host.cls();

          // 0行目: "[EEPROM p/P] xxxxxB"
          this.host.outputString('[EEPROM ' + (page + 1) + '/' + totalPages + '] ' + info.freeBytes + 'B');

          // 1〜listRows行目: 2列表示（左列 col=0..9, 右列 col=11..20）
          const startIdx = page * perPage;
          for (let i = 0; i < perPage && (startIdx + i) < count; i++) {
            const row = 1 + (i >> 1);
            const col = (i & 1) ? 11 : 0;
            const base = row * this.host.colMax + col;
            this.host.screenBuffer[base] = ((startIdx + i) === sel) ? 0x3E : 0x20;
            const fname = info.files[startIdx + i].name;
            for (let k = 0; k < fname.length && k < MAX_IDENT_LEN; k++) {
              this.host.screenBuffer[base + 1 + k] = fname.charCodeAt(k) & 0x7F;
            }
            this.host.dirtyMask |= (1 << row);
          }

          // 最終行: 操作ガイド
          this.host.moveCursor(0, rowMax - 1);
          this.host.outputString('ENT:RUN SPC:LD ESC:Q');
          this.host.showBuffer();
        }

        const c = await this.host.waitKeyCodeAsync();
        const prevSel = sel;

        if (c === KEY_LEFT) {
          sel = (sel > 0) ? (sel - 1) : (count - 1);
        } else if (c === KEY_RIGHT) {
          sel = (sel + 1 < count) ? (sel + 1) : 0;
        } else if (c === KEY_UP) {
          if (sel >= 2) {
            sel -= 2;
          } else {
            let wrap = ((count - 1) & ~1) + (sel & 1);
            if (wrap >= count && wrap >= 2) wrap -= 2;
            sel = (wrap < count) ? wrap : (count - 1);
          }
        } else if (c === KEY_DOWN) {
          if (sel + 2 < count) {
            sel += 2;
          } else {
            sel = ((sel & 1) < count) ? (sel & 1) : 0;
          }
        } else if (c === KEY_ESC) {
          this.host.clearKeys();
          this.host.cls();
          this.host.outputInt(info.freeBytes);
          this.host.outputChar(' ');
          this.host.outputString('bytes free');
          this.host.showBuffer();
          return 0;
        } else if (c === KEY_ENTER || c === KEY_SPACE) {
          const selName = info.files[sel].name;
          const loadedLen = this.eeprom.loadExtEEPROM(selName, this.mem, MEMORY_SIZE);
          this.host.clearKeys();
          this.host.cls();
          if (loadedLen === null) {
            this.host.showBuffer();
            return ERR.OUT_OF_MEMORY;
          }
          this.sysPROGEND = loadedLen;
          this.tokensLinked = false;
          this.numSlots = 0;
          this.numForFrames = 0;
          this.sysSLOTSTART = this.sysFORSTART = this.sysVARSTART = MEMORY_SIZE;
          this.clearRunState();
          this._emitProgramChange();
          if (c === KEY_SPACE) {
            this.host.outputString('Loaded: ' + selName);
            this.host.outputFreeMem(this.sysVARSTART - this.sysPROGEND);
            this.host.showBuffer();
            this.endRun = true;
          } else {
            this.host.showBuffer();
            this.compilePCode();
            this.gotoLine(this.findProgLine(1, 0));
          }
          return 0;
        }

        if (sel !== prevSel) {
          if (Math.floor(sel / perPage) === lastPage && this.host.rowMax === lastRowMax) {
            const oldIdx = prevSel % perPage;
            const newIdx = sel % perPage;
            const oldRow = 1 + (oldIdx >> 1);
            const newRow = 1 + (newIdx >> 1);
            this.host.screenBuffer[oldRow * this.host.colMax + ((oldIdx & 1) ? 11 : 0)] = 0x20;
            this.host.screenBuffer[newRow * this.host.colMax + ((newIdx & 1) ? 11 : 0)] = 0x3E;
            this.host.dirtyMask |= (1 << oldRow) | (1 << newRow);
            this.host.showBuffer();
          } else {
            needRedraw = true;
          }
        }
      }
    }

    async _requestHostLineInput() {
      const prevState = this.runState;
      this.runState = 'waiting_input';
      this._emitStateChange();
      try {
        return await this.host.readLineAsync();
      } finally {
        this.runState = prevState;
        this._emitStateChange();
      }
    }

    _sleepMsCancellable(ms) {
      return new Promise((resolve) => {
        const start = performance.now();
        this.stats.pauseRemainingMs = ms;
        let timer = null;
        let tickTimer = null;

        const finish = (reason) => {
          if (timer) clearTimeout(timer);
          if (tickTimer) clearInterval(tickTimer);
          this._pauseCancel = null;
          this.stats.pauseRemainingMs = 0;
          resolve(reason);
        };

        this._pauseCancel = finish;
        timer = setTimeout(() => finish(null), ms);
        tickTimer = setInterval(() => {
          const elapsed = performance.now() - start;
          this.stats.pauseRemainingMs = Math.max(0, Math.ceil(ms - elapsed));
          if (this.host && this.host.checkEscBreak()) {
            finish('break');
          }
        }, 25);
      });
    }

    skipCurrentPause() {
      if (this._pauseCancel) {
        this._pauseCancel('skip');
      }
    }

    abortAsyncWaits() {
      if (this._pauseCancel) {
        this._pauseCancel('break');
      }
      if (this.host) {
        this.host.cancelPendingWaits();
      }
    }

    // =========================================================================
    // メイン非同期実行ループ & ステップデバッガ制御
    // =========================================================================
    invalidateBufferPointers() {
      for (let fp = this.sysFORSTART; fp < this.sysSLOTSTART; fp += FOR_FRAME_SIZE) {
        if (this.rd16(fp + 8) === DIRECT_LINE_OFF) {
          this.mem[this.slotOff(this.mem[fp + 11]) + 5] &= ~SLOT_FOR_ACTIVE;
        }
      }
      for (let p = this.sysVARSTART; p < this.sysFORSTART; p += this.rd16(p)) {
        const nLen = this.nameLength(this.mem, p + 3);
        if (this.mem[p + 2] === VAR_TYPE_FORNEXT && this.rd16(p + 3 + nLen + 12) === DIRECT_LINE_OFF) {
          this.mem[p + 2] = VAR_TYPE_NUM;
        }
      }
      for (let q = this.sysPROGEND; q < this.sysSTACKSTART; q += GOSUB_ENTRY_SIZE) {
        if (this.rd16(q) === DIRECT_LINE_OFF) {
          this.sysSTACKSTART = q;
          break;
        }
      }
      this.sysSTACKEND = this.sysSTACKSTART;
    }

    /**
     * 入力行 (CardKB プロンプト入力 または インポート1行) を処理する
     */
    async submitLine(inputStr, options = {}) {
      const { silent = false } = options;
      if (inputStr === '?') {
        if (!silent && this.host) {
          await this.host.newLineAsync(true);
          this.host.outputInt(this.sysVARSTART - this.sysPROGEND);
          this.host.outputChar(' ');
          this.host.outputString('bytes free');
          this.host.showBuffer();
        }
        return ERR.NONE;
      }

      const tokRes = this.tokenizeString(inputStr, this.tokenBuf, 0, TOKEN_BUF_SIZE);
      if (tokRes.err !== ERR.NONE) {
        if (!silent) this._reportErrorToHost(tokRes.err, 0);
        return tokRes.err;
      }
      if (!silent && this.host) {
        this.host.newLine(false);
      }
      const ret = await this.processTokenBuffer(this.tokenBuf);
      if (ret !== ERR.NONE && !silent) {
        this._reportErrorToHost(ret, this.lineNumber);
      }
      if (!silent && this.host) {
        this.host.showBuffer();
      }
      return ret;
    }

    _reportErrorToHost(errCode, lineNum) {
      this.stats.lastErrorCode = errCode;
      this.stats.lastErrorLine = lineNum;
      if (!this.host) return;
      this.host.newLine(false);
      if (lineNum !== 0) {
        this.host.outputInt(lineNum);
        this.host.outputChar('-');
      }
      this.host.outputString(ERROR_TABLE[errCode] || 'Error');
      this.host.showBuffer();
    }

    async processTokenBuffer(tokenBuf) {
      this.lineNumber = 0;
      this.activeBuf = tokenBuf;
      this.tokenPos = 0;
      this.nextTok();

      let gotLineNumber = 0;
      let lineStartPos = 0;
      if (this.curToken === T.BYTE || this.curToken === T.WORD || this.curToken === T.INTEGER) {
        if (this.curToken === T.INTEGER) return ERR.LINE_NUM_TOO_BIG;
        gotLineNumber = (this.curToken === T.BYTE)
          ? tokenBuf[this.tokenPos++]
          : this.rd16(this.tokenPos, tokenBuf);
        if (this.curToken === T.WORD) this.tokenPos += 2;
        if (gotLineNumber === 0) return ERR.BAD_LINE_NUM;
        lineStartPos = this.tokenPos;
        this.nextTok();
      }

      // Pass 1: 構文・型チェック
      this.curLineOff = DIRECT_LINE_OFF;
      const checkRet = this.runSyntaxCheckPass();
      if (checkRet !== ERR.NONE) return checkRet;

      // 行番号付きならプログラム領域へ登録して終了
      if (gotLineNumber > 0) {
        const len = this.tokenPos - lineStartPos;
        if (!this.doProgLine(gotLineNumber, tokenBuf, lineStartPos, len)) {
          return ERR.OUT_OF_MEMORY;
        }
        return ERR.NONE;
      }

      // ダイレクトモード実行開始
      this.endRun = false;
      this.invalidateBufferPointers();
      if (this.host) this.host.clearKeys();
      this.activeBuf = tokenBuf;
      this.curLineOff = DIRECT_LINE_OFF;
      this.lineNumber = 0;
      this.tokenPos = 0;
      this.nextTok();

      return await this._executeLoop(null);
    }

    /**
     * ツールバーからの「プログラム先頭から実行 / ステップ開始」
     */
    async startDebugSession(initialStepMode = null, startLine = 1) {
      if (this.sysPROGEND === 0) return ERR.NONE;
      this.abortAsyncWaits();
      this.clearRunState();
      this.compilePCode();
      this.endRun = false;
      if (this.host) this.host.clearKeys();

      const firstOff = this.findProgLine(startLine, 0);
      if (firstOff >= this.sysPROGEND) return ERR.NONE;

      this.gotoLine(firstOff);
      this.jumped = false;
      this.currentStmtTokOff = this.tokenPos - 1;

      if (initialStepMode === 'pause_at_start') {
        this._enterPausedState();
        return ERR.NONE;
      }

      this.stepMode = initialStepMode;
      this.stepRefLineOff = this.curLineOff;
      this.stepRefGosubDepth = this.getGosubDepth();
      this.skipNextBreakpoint = false;
      return await this._executeLoop(initialStepMode);
    }

    /**
     * 一時停止状態からの Resume / Step 実行
     */
    async continueDebugSession(mode = null) {
      if (this.runState !== 'paused') {
        // 停止中（STOP後など）に CONT 可能な位置があればそこから再開
        if (this.runState === 'idle' && this.stopLineOff !== DIRECT_LINE_OFF) {
          this.resumeAt(this.stopLineOff, this.stopTokOff);
          this.jumped = false;
        } else {
          return await this.startDebugSession(mode, 1);
        }
      }
      this.stepMode = mode;
      this.stepRefLineOff = this.curLineOff;
      this.stepRefGosubDepth = this.getGosubDepth();
      this.skipNextBreakpoint = true; // 現在停止している地点のブレークポイントは1回通過する
      const ret = await this._executeLoop(mode);
      if (ret !== ERR.NONE && ret !== -1) {
        this._reportErrorToHost(ret, this.lineNumber);
      }
      return ret;
    }

    requestPause() {
      if (this.runState === 'running' || this.runState === 'waiting_pause') {
        this.stepMode = 'stmt';
        this.skipCurrentPause();
      }
    }

    requestStop() {
      this.abortAsyncWaits();
      if (this.runState === 'paused') {
        this.runState = 'idle';
        this.stepMode = null;
        this._emitStateChange();
      } else if (this.host) {
        this.host.triggerEscBreak();
      }
    }

    _enterPausedState() {
      this.currentStmtTokOff = this.tokenPos - 1;
      if (this.curLineOff !== DIRECT_LINE_OFF) {
        this.stopLineOff = this.curLineOff;
        this.stopTokOff = this.currentStmtTokOff;
      }
      this.runState = 'paused';
      if (this.host) this.host.showBuffer();
      this._emitStateChange();
    }

    _advanceAcrossEolIfNeeded() {
      while (this.curToken === T.EOL) {
        if (this.curLineOff === DIRECT_LINE_OFF) return false; // ダイレクトモード終了
        const nextLine = this.curLineOff + this.mem[this.curLineOff];
        if (nextLine >= this.sysPROGEND) return false;         // プログラム終端到達
        this.curLineOff = nextLine;
        this.lineNumber = this.rd16(nextLine + 1);
        this.activeBuf = this.mem;
        this.tokenPos = nextLine + 3;
        this.nextTok();
      }
      return true;
    }

    _shouldHitBreakpointAtCurrentStmt() {
      if (this.curLineOff === DIRECT_LINE_OFF) return false;
      if (this.skipNextBreakpoint) {
        this.skipNextBreakpoint = false;
        return false;
      }
      // 行の先頭文 (curLineOff + 3) に到達したときにブレークポイント判定
      const stmtOff = this.tokenPos - 1;
      if (stmtOff !== this.curLineOff + 3) return false;
      const bp = this.breakpoints.get(this.lineNumber);
      if (!bp || !bp.enabled) return false;
      if (bp.condition && bp.condition.trim() !== '') {
        const res = this.evaluateWatchExpression(bp.condition);
        if (res.error || !res.value || res.value === '0') return false;
      }
      return true;
    }

    async _executeLoop(initialMode) {
      this.runState = 'running';
      this.stepMode = initialMode;
      this._emitStateChange();

      let batchStartTime = performance.now();
      let stmtInBatch = 0;

      try {
        for (;;) {
          if (!this._advanceAcrossEolIfNeeded()) {
            this.runState = 'idle';
            this.executeMode = false;
            if (this.host) this.host.showBuffer();
            this._emitStateChange();
            return ERR.NONE;
          }

          this.currentStmtTokOff = this.tokenPos - 1;

          // ESC ブレイク判定
          if (this.host && this.host.breakCheck()) {
            this.runState = 'idle';
            this.executeMode = false;
            this._emitStateChange();
            return ERR.BREAK_PRESSED;
          }

          // ブレークポイント判定
          if (this._shouldHitBreakpointAtCurrentStmt()) {
            this._addTrace({ type: 'breakpoint', line: this.lineNumber });
            this._enterPausedState();
            return -1; // 一時停止（エラー表示なし）
          }

          // 1文実行
          this.sysSTACKEND = this.sysSTACKSTART;
          this.noSep = false;
          this.jumped = false;
          const prevLineOff = this.curLineOff;
          const prevLineNum = this.lineNumber;
          const prevTokOff = this.currentStmtTokOff;

          if (this.traceEnabled && this.curLineOff !== DIRECT_LINE_OFF) {
            this._addTrace({ type: 'exec', line: prevLineNum, tokOff: prevTokOff });
          }

          const ret = await this.execSingleStatement();
          this.stats.statementsExecuted++;

          if (ret !== ERR.NONE) {
            this.runState = 'idle';
            this.executeMode = false;
            this._emitStateChange();
            return ret;
          }

          if (this.endRun) {
            this.runState = 'idle';
            this.executeMode = false;
            if (this.host) this.host.showBuffer();
            this._emitStateChange();
            return ERR.NONE;
          }

          if (!this.jumped) {
            if (this.curToken !== T.EOL && !this.noSep) {
              if (this.curToken !== T.CMD_SEP) {
                this.runState = 'idle';
                this.executeMode = false;
                this._emitStateChange();
                return ERR.UNEXPECTED_CMD;
              }
              this.nextTok();
              if (this.curToken === T.EOL) {
                this.runState = 'idle';
                this.executeMode = false;
                this._emitStateChange();
                return ERR.UNEXPECTED_CMD;
              }
            }
          }

          // 次の実行予定文まで進めておく（停止時のハイライトが正確になる）
          if (!this._advanceAcrossEolIfNeeded()) {
            this.runState = 'idle';
            this.executeMode = false;
            if (this.host) this.host.showBuffer();
            this._emitStateChange();
            return ERR.NONE;
          }
          this.currentStmtTokOff = this.tokenPos - 1;

          // ステップ停止条件判定
          if (this.stepMode && this.curLineOff !== DIRECT_LINE_OFF) {
            let shouldPause = false;
            if (this.stepMode === 'stmt') {
              shouldPause = true;
            } else if (this.stepMode === 'line') {
              if (this.curLineOff !== this.stepRefLineOff ||
                  (this.jumped && this.currentStmtTokOff === this.curLineOff + 4)) {
                shouldPause = true;
              }
            } else if (this.stepMode === 'over') {
              if (this.getGosubDepth() <= this.stepRefGosubDepth) {
                shouldPause = true;
              }
            } else if (this.stepMode === 'out') {
              if (this.getGosubDepth() < this.stepRefGosubDepth) {
                shouldPause = true;
              }
            }

            if (shouldPause) {
              this.stepMode = null;
              this._enterPausedState();
              return -1;
            }
          }

          // 実行速度ウェイト & ブラウザUI応答性維持の yield
          stmtInBatch++;
          const delayMs = this._getStepDelayMs();
          if (delayMs > 0) {
            if (this.host) this.host.showBuffer();
            this._emitStateChange();
            const brk = await this._sleepMsCancellable(delayMs);
            if (brk === 'break') {
              this.runState = 'idle';
              this.executeMode = false;
              this._emitStateChange();
              return ERR.BREAK_PRESSED;
            }
            batchStartTime = performance.now();
            stmtInBatch = 0;
          } else {
            const limit = (this.speedMode === 'turbo') ? 2500 : 350;
            const now = performance.now();
            if (stmtInBatch >= limit || (now - batchStartTime) >= 14) {
              if (this.host) this.host.refresh();
              this._emitStateChange();
              await new Promise((r) => setTimeout(r, this.speedMode === 'mcu' ? 4 : 0));
              batchStartTime = performance.now();
              stmtInBatch = 0;
            }
          }
        }
      } finally {
        if (this.runState === 'running') {
          this.runState = 'idle';
          this.executeMode = false;
          this._emitStateChange();
        }
      }
    }

    _getStepDelayMs() {
      switch (this.speedMode) {
        case 'slow1':  return 800;
        case 'slow5':  return 200;
        case 'slow20': return 50;
        default:       return 0;
      }
    }

    // =========================================================================
    // デバッガ・インスペクタ API (Watch / Stack / Memory Map / ライブ編集)
    // =========================================================================
    toggleBreakpoint(lineNum, condition = '') {
      const existing = this.breakpoints.get(lineNum);
      if (existing) {
        this.breakpoints.delete(lineNum);
        return false;
      }
      this.breakpoints.set(lineNum, { enabled: true, condition });
      return true;
    }

    setBreakpointCondition(lineNum, condition) {
      this.breakpoints.set(lineNum, { enabled: true, condition: condition || '' });
    }

    /**
     * 副作用なしで任意の BASIC 式を評価する（条件付きブレークポイント・ウォッチ用）
     */
    evaluateWatchExpression(exprStr) {
      if (!exprStr || !exprStr.trim()) return { error: 'Empty', type: null, value: '' };
      const tempBuf = new Uint8Array(128);
      const tokRes = this.tokenizeString(exprStr.trim(), tempBuf, 0, tempBuf.length);
      if (tokRes.err !== ERR.NONE) {
        return { error: ERROR_TABLE[tokRes.err], type: null, value: '' };
      }

      const saved = {
        activeBuf: this.activeBuf,
        tokenPos: this.tokenPos,
        curToken: this.curToken,
        executeMode: this.executeMode,
        stackEnd: this.sysSTACKEND
      };

      try {
        this.activeBuf = tempBuf;
        this.tokenPos = 0;
        this.executeMode = true;
        this.nextTok();
        const box = { v: 0 };
        const ret = this.parseExpression(box);
        if (ret & ERROR_MASK) {
          return { error: ERROR_TABLE[ret & ERROR_MASK], type: null, value: '' };
        }
        if (this.curToken !== T.EOL) {
          return { error: ERROR_TABLE[ERR.UNEXPECTED_TOKEN], type: null, value: '' };
        }
        if (isTypeNum(ret)) {
          return { error: null, type: 'NUM', value: formatBasicFloat(box.v), raw: box.v };
        }
        const s = decodeBytesToString(this.stackPopStrBytes());
        return { error: null, type: 'STR', value: s, raw: s };
      } finally {
        this.activeBuf = saved.activeBuf;
        this.tokenPos = saved.tokenPos;
        this.curToken = saved.curToken;
        this.executeMode = saved.executeMode;
        this.sysSTACKEND = saved.stackEnd;
      }
    }

    inspectVariables() {
      const slots = [];
      for (let i = 0; i < this.numSlots; i++) {
        const sp = this.slotOff(i);
        const val = this.rdf(sp);
        const nameOff = this.slotNameOff(sp);
        const len = this.slotNameLen(sp);
        const flags = this.mem[sp + 5];
        const fp = this.findSlotForFrame(i);
        slots.push({
          slot: i,
          addr: sp,
          name: this.readIdentStringFromMem(nameOff, len),
          value: val,
          formatted: (flags & SLOT_INIT)
            ? formatBasicFloat(val)
            : (global.ArduinoBasicSim && global.ArduinoBasicSim.I18N ? global.ArduinoBasicSim.I18N.t('uninitializedVal') : '(未初期化)'),
          initialized: !!(flags & SLOT_INIT),
          forActive: !!(flags & SLOT_FOR_ACTIVE),
          forFrameIdx: fp >= 0 ? Math.floor((this.sysSLOTSTART - fp) / FOR_FRAME_SIZE) : 0
        });
      }

      const dynamicVars = [];
      let p = this.sysVARSTART;
      while (p < this.sysFORSTART) {
        const recLen = this.rd16(p);
        if (recLen < 4 || p + recLen > this.sysFORSTART) break;
        const type = this.mem[p + 2];
        const nLen = this.nameLength(this.mem, p + 3);
        const name = this.readIdentStringFromMem(p + 3, nLen);
        const dataOff = p + 3 + nLen;

        if (type === VAR_TYPE_NUM || type === VAR_TYPE_FORNEXT) {
          const val = this.rdf(dataOff);
          dynamicVars.push({
            addr: p,
            byteLen: recLen,
            name,
            kind: (type === VAR_TYPE_FORNEXT) ? 'FORNEXT' : 'NUM',
            value: val,
            formatted: formatBasicFloat(val)
          });
        } else if (type === VAR_TYPE_STRING) {
          const strVal = this.readCString(this.mem, dataOff);
          dynamicVars.push({
            addr: p,
            byteLen: recLen,
            name,
            kind: 'STRING',
            value: strVal,
            formatted: '"' + strVal + '"'
          });
        } else if (type === VAR_TYPE_NUM_ARRAY || type === VAR_TYPE_STR_ARRAY) {
          const isStr = (type === VAR_TYPE_STR_ARRAY);
          const numDims = this.rd16(dataOff);
          const dims = [];
          let totalElems = 1;
          for (let d = 0; d < numDims; d++) {
            const dv = this.rd16(dataOff + 2 + 2 * d);
            dims.push(dv);
            totalElems *= dv;
          }
          const elemStart = dataOff + 2 + 2 * numDims;
          const elements = [];
          let strPtr = elemStart;
          const maxPreview = Math.min(totalElems, 128);
          for (let idx = 0; idx < maxPreview; idx++) {
            // 1始まり添字表記を計算
            const coords = [];
            let rem = idx;
            for (let d = 0; d < numDims; d++) {
              coords.push((rem % dims[d]) + 1);
              rem = Math.floor(rem / dims[d]);
            }
            if (isStr) {
              const s = this.readCString(this.mem, strPtr);
              strPtr += this.cStringByteLen(this.mem, strPtr) + 1;
              elements.push({ index: idx, label: `${name}(${coords.join(',')})`, value: s, formatted: `"${s}"` });
            } else {
              const v = this.rdf(elemStart + idx * 4);
              elements.push({ index: idx, label: `${name}(${coords.join(',')})`, value: v, formatted: formatBasicFloat(v) });
            }
          }
          dynamicVars.push({
            addr: p,
            byteLen: recLen,
            name,
            kind: isStr ? 'STR_ARRAY' : 'NUM_ARRAY',
            dims,
            totalElems,
            elements,
            formatted: global.ArduinoBasicSim && global.ArduinoBasicSim.I18N
              ? global.ArduinoBasicSim.I18N.t('dimSummary', { dims: dims.join(','), total: totalElems })
              : `DIM(${dims.join(',')}) [${totalElems}要素]`
          });
        }
        p += recLen;
      }

      return { slots, dynamicVars };
    }

    /**
     * デバッガからの変数ライブ書き換え
     */
    setVariableLive(desc, rawNewVal) {
      if (desc.kind === 'SLOT') {
        const num = Number(rawNewVal);
        if (Number.isNaN(num)) return false;
        const sp = this.slotOff(desc.slot);
        this.wrf(sp, num);
        this.mem[sp + 5] |= SLOT_INIT;
        this._emitStateChange();
        return true;
      }
      if (desc.kind === 'NUM' || desc.kind === 'FORNEXT') {
        const num = Number(rawNewVal);
        if (Number.isNaN(num)) return false;
        const nLen = this.nameLength(this.mem, desc.addr + 3);
        this.wrf(desc.addr + 3 + nLen, num);
        this._emitStateChange();
        return true;
      }
      if (desc.kind === 'STRING') {
        const nLen = this.nameLength(this.mem, desc.addr + 3);
        const nameCopy = this.mem.slice(desc.addr + 3, desc.addr + 3 + nLen);
        const ok = this.storeStrVariableBytes(nameCopy, 0, nLen, encodeStringBytes(String(rawNewVal)));
        this._emitStateChange();
        return ok;
      }
      if (desc.kind === 'NUM_ARRAY_ELEM') {
        const num = Number(rawNewVal);
        if (Number.isNaN(num)) return false;
        const nLen = this.nameLength(this.mem, desc.addr + 3);
        const dataOff = desc.addr + 3 + nLen;
        const numDims = this.rd16(dataOff);
        const elemOff = dataOff + 2 + 2 * numDims + desc.index * 4;
        this.wrf(elemOff, num);
        this._emitStateChange();
        return true;
      }
      return false;
    }

    inspectStacks() {
      const gosubStack = [];
      let depth = 0;
      for (let q = this.sysPROGEND; q < this.sysSTACKSTART; q += GOSUB_ENTRY_SIZE) {
        const lineOff = this.rd16(q);
        const tokOff = this.mem[q + 2];
        const lineNum = (lineOff === DIRECT_LINE_OFF || lineOff >= this.sysPROGEND) ? 0 : this.rd16(lineOff + 1);
        gosubStack.push({ depth: ++depth, lineOff, lineNum, tokOff });
      }

      const forStack = [];
      for (let i = 0; i < this.numSlots; i++) {
        const sp = this.slotOff(i);
        const flags = this.mem[sp + 5];
        if (flags & SLOT_FOR_ACTIVE) {
          const fp = this.findSlotForFrame(i);
          if (fp === -1) continue;
          const lineOff = this.rd16(fp + 8);
          const lineNum = (lineOff === DIRECT_LINE_OFF || lineOff >= this.sysPROGEND) ? 0 : this.rd16(lineOff + 1);
          forStack.push({
            source: `Slot #${i}`,
            name: this.readIdentStringFromMem(this.slotNameOff(sp), this.slotNameLen(sp)),
            value: formatBasicFloat(this.rdf(sp)),
            step: formatBasicFloat(this.rdf(fp)),
            end: formatBasicFloat(this.rdf(fp + 4)),
            targetLineNum: lineNum,
            targetTokOff: this.mem[fp + 10]
          });
        }
      }
      for (let p = this.sysVARSTART; p < this.sysFORSTART; p += this.rd16(p)) {
        if (this.mem[p + 2] === VAR_TYPE_FORNEXT) {
          const nLen = this.nameLength(this.mem, p + 3);
          const d = p + 3 + nLen;
          const lineOff = this.rd16(d + 12);
          const lineNum = (lineOff === DIRECT_LINE_OFF || lineOff >= this.sysPROGEND) ? 0 : this.rd16(lineOff + 1);
          forStack.push({
            source: 'Dynamic',
            name: this.readIdentStringFromMem(p + 3, nLen),
            value: formatBasicFloat(this.rdf(d)),
            step: formatBasicFloat(this.rdf(d + 4)),
            end: formatBasicFloat(this.rdf(d + 8)),
            targetLineNum: lineNum,
            targetTokOff: this.mem[d + 14]
          });
        }
      }

      const contLineNum = (this.stopLineOff !== DIRECT_LINE_OFF && this.stopLineOff < this.sysPROGEND)
        ? this.rd16(this.stopLineOff + 1)
        : 0;

      return {
        gosubStack,
        forStack,
        contInfo: {
          available: this.stopLineOff !== DIRECT_LINE_OFF,
          lineOff: this.stopLineOff,
          lineNum: contLineNum,
          tokOff: this.stopTokOff
        }
      };
    }

    inspectMemoryMap() {
      return {
        memorySize: MEMORY_SIZE,
        sysPROGEND: this.sysPROGEND,
        sysSTACKSTART: this.sysSTACKSTART,
        sysSTACKEND: this.sysSTACKEND,
        sysVARSTART: this.sysVARSTART,
        sysFORSTART: this.sysFORSTART,
        sysSLOTSTART: this.sysSLOTSTART,
        progBytes: this.sysPROGEND,
        gosubBytes: this.sysSTACKSTART - this.sysPROGEND,
        calcStackBytes: this.sysSTACKEND - this.sysSTACKSTART,
        freeBytes: this.sysVARSTART - this.sysSTACKEND,
        basicFreeBytes: this.sysVARSTART - this.sysPROGEND,
        dynVarBytes: this.sysFORSTART - this.sysVARSTART,
        forFrameBytes: this.sysSLOTSTART - this.sysFORSTART,
        slotBytes: MEMORY_SIZE - this.sysSLOTSTART,
        tokensLinked: this.tokensLinked,
        numSlots: this.numSlots,
        numForFrames: this.numForFrames,
        mem: this.mem
      };
    }
  }

  global.ArduinoBasicSim = global.ArduinoBasicSim || {};
  global.ArduinoBasicSim.BasicEngine = BasicEngine;
  global.ArduinoBasicSim.TOKENS = T;
  global.ArduinoBasicSim.ERRORS = ERR;
  global.ArduinoBasicSim.ERROR_TABLE = ERROR_TABLE;
  global.ArduinoBasicSim.MEMORY_SIZE = MEMORY_SIZE;
  global.ArduinoBasicSim.TOKEN_BUF_SIZE = TOKEN_BUF_SIZE;
  global.ArduinoBasicSim.DIRECT_LINE_OFF = DIRECT_LINE_OFF;
  global.ArduinoBasicSim.formatBasicFloat = formatBasicFloat;
})(typeof window !== 'undefined' ? window : globalThis);

/**
 * encoding.js
 * テキストプログラムのインポート・エクスポート機能
 *  - 文字コード自動判定 (UTF-8 / UTF-8 BOM / Shift_JIS(CP932) / EUC-JP / ISO-2022-JP / UTF-16LE / UTF-16BE / ASCII)
 *  - 改行コード自動判定 (CRLF / LF / CR / 混在)
 *  - BASIC メモリ (mem[1280]) への一括登録・行単位エラー診断・テキスト書き出し
 */
(function (global) {
  'use strict';

  /**
   * Shift_JIS (CP932) としての妥当性スコアを算出
   */
  function scoreShiftJis(bytes) {
    let score = 0;
    let i = 0;
    while (i < bytes.length) {
      const b1 = bytes[i];
      if (b1 < 0x80) {
        i++;
        continue;
      }
      // 半角カタカナ (0xA1..0xDF)
      if (b1 >= 0xA1 && b1 <= 0xDF) {
        score += 1;
        i++;
        continue;
      }
      // 2バイト文字の第1バイト (0x81..0x9F, 0xE0..0xFC)
      if (((b1 >= 0x81 && b1 <= 0x9F) || (b1 >= 0xE0 && b1 <= 0xFC)) && i + 1 < bytes.length) {
        const b2 = bytes[i + 1];
        if ((b2 >= 0x40 && b2 <= 0x7E) || (b2 >= 0x80 && b2 <= 0xFC)) {
          // ひらがな・カタカナ・句読点 (0x81..0x83) は高スコア
          score += (b1 >= 0x81 && b1 <= 0x83) ? 5 : 3;
          i += 2;
          continue;
        }
      }
      // 不正シーケンス
      score -= 10;
      i++;
    }
    return score;
  }

  /**
   * EUC-JP としての妥当性スコアを算出
   */
  function scoreEucJp(bytes) {
    let score = 0;
    let i = 0;
    while (i < bytes.length) {
      const b1 = bytes[i];
      if (b1 < 0x80) {
        i++;
        continue;
      }
      // 半角カナ (0x8E + 0xA1..0xDF)
      if (b1 === 0x8E && i + 1 < bytes.length && bytes[i + 1] >= 0xA1 && bytes[i + 1] <= 0xDF) {
        score += 3;
        i += 2;
        continue;
      }
      // 補助漢字 (0x8F + 2B)
      if (b1 === 0x8F && i + 2 < bytes.length &&
          bytes[i + 1] >= 0xA1 && bytes[i + 1] <= 0xFE &&
          bytes[i + 2] >= 0xA1 && bytes[i + 2] <= 0xFE) {
        score += 2;
        i += 3;
        continue;
      }
      // 通常2バイト (0xA1..0xFE + 0xA1..0xFE)
      if (b1 >= 0xA1 && b1 <= 0xFE && i + 1 < bytes.length) {
        const b2 = bytes[i + 1];
        if (b2 >= 0xA1 && b2 <= 0xFE) {
          // ひらがな・カタカナ (0xA4, 0xA5) は高スコア
          score += (b1 === 0xA4 || b1 === 0xA5 || b1 === 0xA1) ? 5 : 3;
          i += 2;
          continue;
        }
      }
      score -= 10;
      i++;
    }
    return score;
  }

  /**
   * バイト配列から文字コードを自動判定してデコードする
   */
  function detectAndDecodeBytes(uint8Bytes) {
    const bytes = (uint8Bytes instanceof Uint8Array) ? uint8Bytes : new Uint8Array(uint8Bytes);
    if (bytes.length === 0) {
      return { text: '', encoding: 'ASCII / UTF-8' };
    }

    // 1. BOM 判定
    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      const text = new TextDecoder('utf-8').decode(bytes.subarray(3));
      return { text, encoding: 'UTF-8 (BOM)' };
    }
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
      const text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
      return { text, encoding: 'UTF-16LE (BOM)' };
    }
    if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
      const text = new TextDecoder('utf-16be').decode(bytes.subarray(2));
      return { text, encoding: 'UTF-16BE (BOM)' };
    }

    // 2. BOM なし UTF-16 ヒューリスティック (ASCII文字の NUL バイト偏り)
    if (bytes.length >= 4) {
      let evenZero = 0, oddZero = 0;
      const sampleLen = Math.min(bytes.length, 512);
      for (let i = 0; i < sampleLen; i++) {
        if (bytes[i] === 0) {
          if (i % 2 === 0) evenZero++;
          else oddZero++;
        }
      }
      if (oddZero > sampleLen * 0.25 && evenZero === 0) {
        return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'UTF-16LE' };
      }
      if (evenZero > sampleLen * 0.25 && oddZero === 0) {
        return { text: new TextDecoder('utf-16be').decode(bytes), encoding: 'UTF-16BE' };
      }
    }

    // 3. ISO-2022-JP (JIS) エスケープシーケンス判定
    for (let i = 0; i + 2 < bytes.length; i++) {
      if (bytes[i] === 0x1B) {
        const b1 = bytes[i + 1], b2 = bytes[i + 2];
        if ((b1 === 0x24 && (b2 === 0x40 || b2 === 0x42)) ||
            (b1 === 0x28 && (b2 === 0x42 || b2 === 0x4A || b2 === 0x49))) {
          return { text: new TextDecoder('iso-2022-jp').decode(bytes), encoding: 'ISO-2022-JP' };
        }
      }
    }

    // 4. 純粋 ASCII 判定
    let hasHighByte = false;
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] >= 0x80) {
        hasHighByte = true;
        break;
      }
    }
    if (!hasHighByte) {
      return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'ASCII' };
    }

    // 5. 厳密 UTF-8 判定
    try {
      const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
      const text = strictUtf8.decode(bytes);
      return { text, encoding: 'UTF-8' };
    } catch (_) {
      // UTF-8 ではないため日本語エンコーディングを比較
    }

    // 6. Shift_JIS vs EUC-JP スコア比較
    const sjisScore = scoreShiftJis(bytes);
    const eucScore = scoreEucJp(bytes);

    if (eucScore > sjisScore && eucScore > 0) {
      try {
        return { text: new TextDecoder('euc-jp').decode(bytes), encoding: 'EUC-JP' };
      } catch (_) { /* fallback */ }
    }
    if (sjisScore >= -5) {
      try {
        return { text: new TextDecoder('shift_jis').decode(bytes), encoding: 'Shift_JIS' };
      } catch (_) { /* fallback */ }
    }

    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'Latin-1 (Windows-1252)' };
  }

  /**
   * 改行コードの自動判定と行分割
   */
  function analyzeAndSplitLines(rawText) {
    // 先頭に BOM (U+FEFF) が残っている場合は除去
    const cleanText = rawText.charCodeAt(0) === 0xFEFF ? rawText.slice(1) : rawText;

    let crlfCount = 0;
    let lfCount = 0;
    let crCount = 0;

    for (let i = 0; i < cleanText.length; i++) {
      const ch = cleanText.charCodeAt(i);
      if (ch === 0x0D) {
        if (i + 1 < cleanText.length && cleanText.charCodeAt(i + 1) === 0x0A) {
          crlfCount++;
          i++;
        } else {
          crCount++;
        }
      } else if (ch === 0x0A) {
        lfCount++;
      }
    }

    const typesUsed = (crlfCount > 0 ? 1 : 0) + (lfCount > 0 ? 1 : 0) + (crCount > 0 ? 1 : 0);
    const isJa = !global.ArduinoBasicSim || !global.ArduinoBasicSim.I18N || global.ArduinoBasicSim.I18N.getLang() === 'ja';
    let lineEnding = isJa ? 'なし (単一行)' : 'Single line';
    if (typesUsed > 1) {
      lineEnding = isJa
        ? `混在 (CRLF:${crlfCount}, LF:${lfCount}, CR:${crCount})`
        : `Mixed (CRLF:${crlfCount}, LF:${lfCount}, CR:${crCount})`;
    } else if (crlfCount > 0) {
      lineEnding = 'CRLF (\\r\\n)';
    } else if (lfCount > 0) {
      lineEnding = 'LF (\\n)';
    } else if (crCount > 0) {
      lineEnding = 'CR (\\r)';
    }

    const lines = cleanText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    return {
      lines,
      lineEnding,
      counts: { crlf: crlfCount, lf: lfCount, cr: crCount }
    };
  }

  /**
   * BASIC プログラムテキスト（またはバイナリ）を BasicEngine へインポートする
   * @param {BasicEngine} engine
   * @param {Uint8Array|ArrayBuffer|string} source
   * @param {object} options
   *   - clearExisting: true なら NEW してから読み込む（既定 true）
   *   - strictTokenBufLimit: true なら実機同様 1行 64B トークン制限、false なら最大 256B まで許容（既定 true）
   */
  function importProgram(engine, source, options = {}) {
    const {
      clearExisting = true,
      strictTokenBufLimit = true
    } = options;

    const isJa = !global.ArduinoBasicSim || !global.ArduinoBasicSim.I18N || global.ArduinoBasicSim.I18N.getLang() === 'ja';
    let decoded;
    if (typeof source === 'string') {
      decoded = { text: source, encoding: isJa ? 'テキスト直接入力' : 'Direct Text' };
    } else {
      decoded = detectAndDecodeBytes(source);
    }

    const splitInfo = analyzeAndSplitLines(decoded.text);
    const ERRORS = global.ArduinoBasicSim.ERRORS;
    const ERROR_TABLE = global.ArduinoBasicSim.ERROR_TABLE;
    const bufLimit = strictTokenBufLimit ? 252 : 512;
    const workBuf = new Uint8Array(bufLimit);

    engine.abortAsyncWaits();
    if (clearExisting) {
      engine.breakpoints.clear();
      engine.reset();
    } else {
      engine.prepareForEdit();
    }

    let importedLines = 0;
    let skippedLines = 0;
    const errors = [];

    for (let i = 0; i < splitInfo.lines.length; i++) {
      const rawLine = splitInfo.lines[i];
      const trimmed = rawLine.replace(/^[\u3000\t ]+/, '').trimEnd();
      if (trimmed === '') {
        skippedLines++;
        continue;
      }

      // '#' や ''' で始まる行番号なしのファイルヘッダコメントは安全にスキップ
      if (/^(#|\/\/|')/.test(trimmed)) {
        skippedLines++;
        continue;
      }

      // 行番号で始まるか確認
      if (!/^\d+/.test(trimmed)) {
        errors.push({
          fileLine: i + 1,
          text: trimmed,
          errorCode: ERRORS.BAD_LINE_NUM,
          errorMessage: isJa ? '行番号がありません (ダイレクトコマンドは除外されました)' : 'Missing line number (direct commands skipped)'
        });
        continue;
      }

      const tokRes = engine.tokenizeString(trimmed, workBuf, 0, bufLimit);
      if (tokRes.err !== ERRORS.NONE) {
        errors.push({
          fileLine: i + 1,
          text: trimmed,
          errorCode: tokRes.err,
          errorMessage: ERROR_TABLE[tokRes.err] + (tokRes.err === ERRORS.LEXER_TOO_LONG ? (isJa ? ' (1行の中間コード上限超過)' : ' (Token buffer limit exceeded)') : '')
        });
        continue;
      }

      // 行番号読み取り + 構文チェック + 登録
      engine.activeBuf = workBuf;
      engine.tokenPos = 0;
      engine.nextTok();

      const TOKENS = global.ArduinoBasicSim.TOKENS;
      if (engine.curToken === TOKENS.INTEGER) {
        errors.push({
          fileLine: i + 1,
          text: trimmed,
          errorCode: ERRORS.LINE_NUM_TOO_BIG,
          errorMessage: ERROR_TABLE[ERRORS.LINE_NUM_TOO_BIG]
        });
        continue;
      }

      let lineNum = 0;
      if (engine.curToken === TOKENS.BYTE) {
        lineNum = workBuf[engine.tokenPos++];
      } else if (engine.curToken === TOKENS.WORD) {
        lineNum = engine.rd16(engine.tokenPos, workBuf);
        engine.tokenPos += 2;
      }

      if (lineNum === 0) {
        errors.push({
          fileLine: i + 1,
          text: trimmed,
          errorCode: ERRORS.BAD_LINE_NUM,
          errorMessage: ERROR_TABLE[ERRORS.BAD_LINE_NUM]
        });
        continue;
      }

      const lineStartPos = engine.tokenPos;
      engine.nextTok();
      const syntaxErr = engine.runSyntaxCheckPass();
      if (syntaxErr !== ERRORS.NONE) {
        errors.push({
          fileLine: i + 1,
          text: trimmed,
          errorCode: syntaxErr,
          errorMessage: ERROR_TABLE[syntaxErr]
        });
        continue;
      }

      const tokLen = engine.tokenPos - lineStartPos;
      if (!engine.doProgLine(lineNum, workBuf, lineStartPos, tokLen)) {
        errors.push({
          fileLine: i + 1,
          text: trimmed,
          errorCode: ERRORS.OUT_OF_MEMORY,
          errorMessage: `${ERROR_TABLE[ERRORS.OUT_OF_MEMORY]} (${isJa ? '1,280B メモリ上限または1行255B上限超過' : '1,280B RAM or 255B line limit exceeded'})`
        });
        break;
      }
      importedLines++;
    }

    return {
      ok: errors.length === 0,
      encoding: decoded.encoding,
      lineEnding: splitInfo.lineEnding,
      totalFileLines: splitInfo.lines.length,
      importedLines,
      skippedLines,
      errors,
      progBytes: engine.sysPROGEND,
      freeBytes: engine.sysVARSTART - engine.sysPROGEND
    };
  }

  /**
   * 現在の BASIC プログラムをテキストファイルとしてダウンロード保存
   */
  function downloadTextFile(filename, content, lineEndingMode = 'LF', withBom = false) {
    const eol = (lineEndingMode === 'CRLF') ? '\r\n' : (lineEndingMode === 'CR' ? '\r' : '\n');
    const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').join(eol);
    const parts = withBom ? [new Uint8Array([0xEF, 0xBB, 0xBF]), normalized] : [normalized];
    const blob = new Blob(parts, { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'program.bas';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /**
   * バイナリイメージ (.bin / .eep) をダウンロード保存
   */
  function downloadBinaryFile(filename, uint8Bytes) {
    const blob = new Blob([uint8Bytes], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  global.ArduinoBasicSim = global.ArduinoBasicSim || {};
  global.ArduinoBasicSim.ProgramIO = {
    detectAndDecodeBytes,
    analyzeAndSplitLines,
    importProgram,
    downloadTextFile,
    downloadBinaryFile
  };
})(typeof window !== 'undefined' ? window : globalThis);

/**
 * app.js
 * ArduinoBASIC Web Simulator & Debugger メインUIコントローラ
 */
(function (global) {
  'use strict';

  const {
    I18N,
    EepromManager,
    BasicEngine,
    OledDisplay,
    HostHardware,
    ProgramIO,
    CARDKB_LAYOUT,
    SAMPLES,
    DIRECT_LINE_OFF
  } = global.ArduinoBasicSim;

  const t = (key, vars) => I18N.t(key, vars);

  // ---- DOM 要素参照 ----
  const el = (id) => document.getElementById(id);

  const oledCanvas = el('oledCanvas');
  const eeprom = new EepromManager();
  const oled = new OledDisplay(oledCanvas, 64);
  const host = new HostHardware(oled);
  const engine = new BasicEngine(host, eeprom);

  // host.cpp の行エディタ（↑↓行呼び出し・TAB補完・Fnショートカット）と BASIC エンジンを接続
  host.lineEditProvider = {
    findEditLine: (n, dir, inclusive) => engine.findEditLine(n, dir, inclusive),
    formatProgLine: (lineNum) => engine.formatProgLine(lineNum),
    findKeywordMatch: (prefix, matchIdx) => engine.findKeywordMatch(prefix, matchIdx),
    getKeyword: (tok) => engine.getKeyword(tok)
  };

  // アプリ状態
  let activeTab = 'vars';
  let watchExpressions = [];
  let lastIoErrors = [];
  let editingBpLine = null;
  let replActive = false;
  let debugVisible = true;
  let activeSampleId = null;

  const STORAGE_KEY_DEBUG_VIS = 'arduinobasic_sim_debug_visible_v1';

  function setDebugPanelVisible(visible, persist = true) {
    debugVisible = !!visible;
    const pane = el('debuggerPane');
    const mainGrid = el('workspaceMain');
    const btn = el('btnToggleDebug');
    if (pane) pane.hidden = !debugVisible;
    if (mainGrid) mainGrid.classList.toggle('is-debug-hidden', !debugVisible);
    if (btn) {
      btn.classList.toggle('is-active', debugVisible);
      btn.setAttribute('aria-pressed', String(debugVisible));
      btn.innerHTML = debugVisible ? t('debugBtnShown') : t('debugBtnHidden');
    }
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY_DEBUG_VIS, debugVisible ? '1' : '0');
      } catch (_) { /* ignore */ }
    }
    if (debugVisible) {
      renderAllInspectors();
    }
  }

  function loadDebugVisibilityPref() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_DEBUG_VIS);
      if (saved === '0') setDebugPanelVisible(false, false);
      else setDebugPanelVisible(true, false);
    } catch (_) {
      setDebugPanelVisible(true, false);
    }
  }

  // =========================================================================
  // 1. 起動・REPL ループ管理 (ArduinoBASIC_CardKB.ino: setup() + loop() 相当)
  // =========================================================================
  async function bootMachine(coldBoot = true) {
    engine.abortAsyncWaits();
    engine.reset();
    host.cls();
    host.outputString('Arduino BASIC');
    host.outputFreeMem(engine.sysVARSTART - engine.sysPROGEND);
    host.showBuffer();

    if (coldBoot && eeprom.hasAutorun()) {
      const loadedLen = eeprom.loadInternalProgram(engine.mem, engine.mem.length);
      if (loadedLen !== null) {
        engine.sysPROGEND = loadedLen;
        engine._emitProgramChange();
        await engine.startDebugSession(null, 1);
      }
    } else if (coldBoot) {
      host.buzzer.startupTone();
    }

    renderAllInspectors();
    ensureReplPrompt();
  }

  function cancelReplPromptForExternalAction() {
    if (replActive && host._lineInputSession) {
      const sess = host._lineInputSession;
      host._lineInputSession = null;
      host.inputMode = false;
      host.dirtyMask |= (1 << host.curY);
      host.showBuffer();
      replActive = false;
      sess.resolve('__CANCEL_REPL__');
    }
  }

  async function ensureReplPrompt() {
    if (replActive) return;
    if (engine.runState !== 'idle') return;
    replActive = true;
    try {
      while (engine.runState === 'idle') {
        const line = await host.readLineAsync(false);
        if (line === '__CANCEL_REPL__' || line === null) {
          replActive = false;
          return;
        }
        await engine.submitLine(line);
        renderAllInspectors();
        if (engine.runState !== 'idle') {
          replActive = false;
          return;
        }
      }
    } finally {
      replActive = false;
    }
  }

  // =========================================================================
  // 言語仕様リファレンスデータ & モーダル描画
  // =========================================================================
  const SPEC_SECTIONS = [
    {
      cat: 'core',
      title: '1. メモリ・データ型・基本仕様',
      rows: [
        ['BASIC 用メモリ', '1,280 バイト（プログラム・GOSUB/計算スタック・動的変数・配列・FORフレーム・数値スロット・入力バッファ共用）'],
        ['行構造・最大長', '[長さ 1B][行番号 2B][トークン列] — 行番号 1〜65535、1行最大 255 バイト（空きメモリまで）'],
        ['EEPROM 容量', '内蔵 EEPROM: 1,024 B（プログラム上限 1,021 B） / 外付け I2C (24LC256): 32,768 B'],
        ['数値型', '32bit 単精度 float（有効桁数 約7桁）。-1000000〜1000000 の整数は整数表記、0.0001未満または1000000以上は指数表記'],
        ['文字列型', '可変長（変数名末尾に $）。文字列内の " は "" でエスケープ'],
        ['変数名・識別子', '最大 8 文字、大文字・小文字を同一視。単純数値変数は P-CODE スロット（最大63個）へ自動リンク'],
        ['配列 (DIM)', '多次元対応。添字は 1 始まり。DIM A(10) と単純変数 A は別管理', '10 DIM A(5) : A(1)=42 : PRINT A(1)'],
        ['マルチステートメント', '1行に : で複数文を連結可能。LET は省略可、? のみで空きメモリ表示', '10 CLS : A=10 : PRINT A']
      ]
    },
    {
      cat: 'ctrl',
      title: '2. プログラム制御・入出力コマンド',
      rows: [
        ['RUN [行番号]', '先頭（または指定行）からプログラムを実行', 'RUN'],
        ['LIST [開始[,終了]]', 'プログラムを一覧表示（範囲指定可）', 'LIST 10,100'],
        ['NEW / STOP / CONT', 'NEW: 全消去 / STOP: 中断 / CONT: 中断位置から再開（編集後は無効）'],
        ['REM', '行末までコメント（注釈）', '10 REM COMMENT'],
        ['GOTO / GOSUB / RETURN', '行番号へ無条件ジャンプ / サブルーチン呼出と復帰', '10 GOSUB 100 : STOP'],
        ['IF 条件 THEN 文|行番号', '条件が 0 以外なら実行。THEN 直後の行番号は GOTO 省略形として動作', '10 IF A>5 THEN 100'],
        ['FOR 〜 TO 〜 STEP / NEXT', '繰り返しループ。STEP 省略時は 1', '10 FOR I=1 TO 5 : PRINT I : NEXT I'],
        ['PRINT 式 [; 式...]', '画面へ出力。; で改行せず続けて出力（数値は単精度フォーマット）', '10 PRINT "X=";10;'],
        ['INPUT 変数', 'キーボードから 1 行入力して変数（数値 / 文字列$）へ代入', '10 INPUT A$ : PRINT A$'],
        ['DIM 配列(次元...)', '数値配列または文字列配列（$）を確保', '10 DIM N$(3) : N$(1)="OK"']
      ]
    },
    {
      cat: 'hw',
      title: '3. OLED 画面・EEPROM・ハードウェア命令',
      rows: [
        ['CLS', '画面を全消去し、カーソルを (0, 0) へ移動', 'CLS'],
        ['POSITION x, y', '表示位置を指定（x: 0〜20、y: 128×32時は 0〜3 / 128×64時は 0〜7）', '10 POSITION 5,1 : PRINT "HI"'],
        ['IMG "16進12桁"', '現在カーソル位置に 6×8 ドット画像を描画（2桁=縦1列、上位ビットが上端）', '10 POSITION 0,0 : IMG "010204081020"'],
        ['PAUSE ミリ秒', '指定時間（ms）待機。ESC で中断可', '10 PAUSE 500'],
        ['INKEY$', '直前に押されたキー 1 文字を返し保持をクリア（未押下時は ""）。停止しない', '10 K$=INKEY$ : IF K$="" THEN 10'],
        ['SAVE / SAVE+ / LOAD', '内蔵 EEPROM へ保存（上限 1,021B）および読込。SAVE+ は起動時自動実行'],
        ['SAVE/LOAD/DELETE "名前" / DIR', '外付け EEPROM (32KB) 操作。DIR は 2 列選択メニュー（↑↓←→:選択 / ENT:起動 / SPC:読込 / ESC:終了）', 'DIR'],
        ['PINMODE / PIN / PINREAD / ANALOGRD', '仮想 GPIO 制御（デバッガ内「GPIO命令を有効化」ON 時のみ使用可）']
      ]
    },
    {
      cat: 'fn',
      title: '4. 演算子・組み込み関数',
      rows: [
        ['算術・剰余', '+, -, *, /, MOD（両辺を整数丸めして余りを計算）', 'PRINT 10 MOD 3'],
        ['比較・論理', '=, <>, <, >, <=, >= （文字列も比較可） / AND, OR, NOT'],
        ['INT(x) / VAL(s$) / LEN(s$)', '切り捨て整数化 / 文字列を数値式として評価 / 文字列のバイト長', 'PRINT INT(3.8), VAL("12+3")'],
        ['RND', '引数・括弧なしで 0.0 以上 1.0 未満の乱数を返す（RND() はエラー）', 'PRINT INT(RND*6)+1'],
        ['SIN / COS / TAN / EXP / SQRT / LOG', '数学関数（角度の単位はラジアン）', 'PRINT SIN(1.57), SQRT(2)'],
        ['STR$(x)', '数値を文字列へ変換', 'PRINT "V=" + STR$(123)'],
        ['LEFT$(s$,n) / RIGHT$(s$,n)', '左端または右端から n 文字を取得', 'PRINT LEFT$("BASIC", 3)'],
        ['MID$(s$, start, len)', 'start 文字目（1 始まり）から len 文字を取得', 'PRINT MID$("ARDUINO", 3, 4)']
      ]
    },
    {
      cat: 'keys',
      title: '5. 行入力エディタ・エラーメッセージ一覧',
      rows: [
        ['ラインエディタ操作', '←/→: カーソル移動（反転表示）、Fn+←(Home): 行頭、Fn+→(End): 行末、Del: 左削除、Shift+Del: 位置削除、ESC: 行クリア'],
        ['↑ / ↓ 行呼び出し', '入力中に ↑/↓ を押すと前後のプログラム行を呼び出し。行番号だけ打って ↑/↓ で該当行を呼び出し'],
        ['構文エラー', 'Bad number / Line too long / Unexpected input / Unterminated string / Missing bracket / Error in expr / Numeric expr expected / String expr expected / Line number too big'],
        ['実行時エラー', 'Out of memory / Div by zero / Variable not found / Bad command / Bad line number / Break pressed / NEXT without FOR / STOP statement / Missing THEN in IF / RETURN without GOSUB / Wrong array dims / Bad array index / Bad string index / Error in VAL input / Bad parameter']
      ]
    }
  ];

  let activeSpecCat = 'all';

  function renderSpecDialog() {
    const container = el('specBodyContainer');
    const query = (el('specSearchInput').value || '').trim().toLowerCase();
    const specList = I18N.getSpecSections(SPEC_SECTIONS);
    const filteredSections = specList.filter((sec) => activeSpecCat === 'all' || sec.cat === activeSpecCat);

    const htmlParts = [];
    for (const sec of filteredSections) {
      const matchedRows = sec.rows.filter((r) => {
        if (!query) return true;
        return r.some((cell) => cell.toLowerCase().includes(query));
      });
      if (matchedRows.length === 0) continue;

      let rowsHtml = `<table class="data-table"><thead>${t('specTableHead')}</thead><tbody>`;
      for (const r of matchedRows) {
        const sampleBtn = r[2]
          ? `<div><button type="button" class="spec-code-sample" data-spec-sample="${escapeHtml(r[2])}" title="${escapeHtml(t('specSampleTitle'))}">${escapeHtml(r[2])}</button></div>`
          : '';
        rowsHtml += `<tr><td><strong>${escapeHtml(r[0])}</strong></td><td>${escapeHtml(r[1])}${sampleBtn}</td></tr>`;
      }
      rowsHtml += '</tbody></table>';
      htmlParts.push(`<section class="spec-section"><h3>${escapeHtml(sec.title)}</h3>${rowsHtml}</section>`);
    }

    container.innerHTML = htmlParts.length > 0
      ? htmlParts.join('')
      : `<div class="empty-state">${escapeHtml(t('specEmpty'))}</div>`;

    container.querySelectorAll('[data-spec-sample]').forEach((btn) => {
      btn.addEventListener('click', () => {
        el('singleLineInput').value = btn.dataset.specSample;
        el('specDialog').close();
        el('singleLineInput').focus();
      });
    });
  }
  // =========================================================================
  // =========================================================================
  // 2. CardKB UI 構築 & PC 物理キーボード入力バインディング
  // =========================================================================
  function buildCardKbDom() {
    const container = el('cardkbRows');
    container.innerHTML = '';
    for (let r = 0; r < 4; r++) {
      const rowDiv = document.createElement('div');
      rowDiv.className = 'cardkb-row';
      const rowKeys = CARDKB_LAYOUT.filter((k) => k.row === r);
      for (let c = 0; c < 12; c++) {
        const keyDef = rowKeys.find((k) => k.col === c);
        if (!keyDef) {
          const spacer = document.createElement('div');
          rowDiv.appendChild(spacer);
          continue;
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cardkb-key' + (keyDef.cls ? ' ' + keyDef.cls : '');
        btn.dataset.kbIdx = String(keyDef.idx);
        if (keyDef.sym) {
          const symSpan = document.createElement('span');
          symSpan.className = 'sym-sub';
          symSpan.textContent = keyDef.sym;
          btn.appendChild(symSpan);
        }
        const lblSpan = document.createElement('span');
        lblSpan.className = 'main-lbl';
        lblSpan.textContent = keyDef.label;
        btn.appendChild(lblSpan);

        btn.addEventListener('click', () => {
          btn.blur();
          flashKeyDom(btn);
          host.pressCardKbIndex(keyDef.idx);
        });
        rowDiv.appendChild(btn);
      }
      container.appendChild(rowDiv);
    }

    // 修飾キー (クリック=単押し/トグル, ダブルクリック=連続ロック)
    ['shift', 'sym', 'fn'].forEach((mod) => {
      const btnId = mod === 'shift' ? 'btnModShift' : (mod === 'sym' ? 'btnModSym' : 'btnModFn');
      const btn = el(btnId);
      btn.addEventListener('click', () => host.pressModifier(mod, false));
      btn.addEventListener('dblclick', (e) => {
        e.preventDefault();
        host.pressModifier(mod, true);
      });
    });
  }

  function flashKeyDom(btn) {
    if (!btn) return;
    btn.classList.add('is-pressed');
    setTimeout(() => btn.classList.remove('is-pressed'), 110);
  }

  function flashCardKbByAscii(code) {
    const found = CARDKB_LAYOUT.find((k) => k.codes.includes(code));
    if (!found) return;
    const btn = document.querySelector(`.cardkb-key[data-kb-idx="${found.idx}"]`);
    flashKeyDom(btn);
  }

  function updateModifierButtonsUi(mode) {
    const badge = el('modStateBadge');
    const names = t('modModes');
    badge.textContent = mode === 0 ? t('modHintInit') : `Mode: ${names[mode] || names[0]}`;

    const setModCls = (btn, singleVal, lockVal) => {
      btn.classList.toggle('active-single', mode === singleVal);
      btn.classList.toggle('active-lock', mode === lockVal);
    };
    setModCls(el('btnModShift'), 1, 2);
    setModCls(el('btnModSym'), 3, 4);
    setModCls(el('btnModFn'), 5, 6);
  }

  function setupGlobalKeyboardShortcuts() {
    window.addEventListener('keydown', (e) => {
      // デバッグ用ファンクションキーは常時有効
      if (e.key === 'F1') {
        e.preventDefault();
        const sd = el('specDialog');
        if (sd.open) sd.close();
        else { renderSpecDialog(); sd.showModal(); el('specSearchInput').focus(); }
        return;
      }
      if (e.key === 'F5') {
        e.preventDefault();
        handleRunOrResume();
        return;
      }
      if (e.key === 'F6') {
        e.preventDefault();
        engine.requestPause();
        return;
      }
      if (e.key === 'F9') {
        e.preventDefault();
        setDebugPanelVisible(!debugVisible, true);
        return;
      }
      if (e.key === 'F10') {
        e.preventDefault();
        if (e.shiftKey) handleStep('over');
        else handleStep('stmt');
        return;
      }
      if (e.key === 'F11') {
        e.preventDefault();
        if (e.shiftKey) handleStep('out');
        else handleStep('line');
        return;
      }

      // フォーム要素やダイアログ内入力中は CardKB へ横流ししない
      const tag = e.target && e.target.tagName ? e.target.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (document.querySelector('dialog[open]')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      let code = 0;
      if (e.key === 'Enter') code = 0x0D;
      else if (e.key === 'Backspace') code = 0x08;
      else if (e.key === 'Delete') code = 0x7F;
      else if (e.key === 'Escape') code = 0x1B;
      else if (e.key === 'Tab') code = 0x09;
      else if (e.key === 'ArrowLeft') code = 180;
      else if (e.key === 'ArrowUp') code = 181;
      else if (e.key === 'ArrowDown') code = 182;
      else if (e.key === 'ArrowRight') code = 183;
      else if (e.key === 'Home') code = 128 + 24;
      else if (e.key === 'End') code = 128 + 37;
      else if (e.key.length === 1) {
        const ch = e.key.charCodeAt(0);
        if (ch >= 0x20 && ch < 0x7F) code = ch;
      }

      if (code) {
        e.preventDefault();
        flashCardKbByAscii(code);
        host._flashKeyLed();
        host.injectCharCode(code);
      }
    });
  }

  // =========================================================================
  // 3. 実行・ステップ実行制御ハンドラ
  // =========================================================================
  async function handleRunOrResume() {
    if (engine.runState === 'paused') {
      await engine.continueDebugSession(null);
      renderAllInspectors();
      ensureReplPrompt();
      return;
    }
    if (engine.runState !== 'idle') return;

    cancelReplPromptForExternalAction();
    if (host.curX > 0) host.newLine(false);

    // STOP 直後で CONT 可能な場合は CONT 再開、それ以外は先頭から RUN
    if (engine.stopLineOff !== DIRECT_LINE_OFF) {
      const ret = await engine.continueDebugSession(null);
      if (ret > 0) engine._reportErrorToHost(ret, engine.lineNumber);
    } else {
      const ret = await engine.startDebugSession(null, 1);
      if (ret > 0) engine._reportErrorToHost(ret, engine.lineNumber);
    }
    renderAllInspectors();
    ensureReplPrompt();
  }

  async function handleStep(mode) {
    if (engine.sysPROGEND === 0) {
      showNotice(t('errEmptyStep'), true);
      return;
    }
    if (engine.runState === 'running' || engine.runState === 'waiting_pause') {
      engine.requestPause();
      return;
    }
    if (engine.runState === 'idle') {
      cancelReplPromptForExternalAction();
      if (host.curX > 0) host.newLine(false);
      if (engine.stopLineOff !== DIRECT_LINE_OFF) {
        // STOP 位置から再開しつつ1ステップ実行
        await engine.continueDebugSession(mode);
      } else {
        // 初回 Step 押下時は先頭文をハイライトした一時停止状態に入る
        await engine.startDebugSession('pause_at_start', 1);
      }
      renderAllInspectors();
      ensureReplPrompt();
      return;
    }
    if (engine.runState === 'paused') {
      await engine.continueDebugSession(mode);
      renderAllInspectors();
      ensureReplPrompt();
    }
  }

  function handleStopExecution() {
    engine.requestStop();
    setTimeout(() => {
      renderAllInspectors();
      ensureReplPrompt();
    }, 30);
  }

  // =========================================================================
  // 4. OLED 設定・インポート・エクスポート UI ハンドラ
  // =========================================================================
  function updateOledSpecUi() {
    const h = oled.height;
    el('oledSpecBadge').textContent = `I2C SSD1306 / SH1106 — 128×${h} (21×${oled.rowMax})`;
    el('cursorCoordBadge').textContent = `CUR: (${host.curX}, ${host.curY})`;
    el('oledSizeSelect').value = String(h);
  }

  function showNotice(msg, isError = false, errorsList = []) {
    const bar = el('ioNoticeBar');
    bar.hidden = false;
    bar.classList.toggle('is-error', isError);
    el('ioNoticeText').textContent = msg;
    lastIoErrors = errorsList || [];
    el('btnIoDetails').hidden = !(lastIoErrors.length > 0);
  }

  function applyImportResult(res, sourceLabel) {
    renderSourceList();
    renderAllInspectors();

    // インポートされた改行コード・BOM有無をエクスポート既定設定へ自動反映
    if (res.lineEnding && res.lineEnding.startsWith('CRLF')) el('exportEolSelect').value = 'CRLF';
    else if (res.lineEnding && res.lineEnding.startsWith('CR ')) el('exportEolSelect').value = 'CR';
    else if (res.lineEnding && res.lineEnding.startsWith('LF')) el('exportEolSelect').value = 'LF';
    if (res.encoding === 'UTF-8 (BOM)') el('exportEncodingSelect').value = 'utf8bom';

    host.newLine(false);
    host.outputString(`LOAD:${res.importedLines}L `);
    host.outputInt(res.freeBytes);
    host.outputString('B FREE');
    host.showBuffer();
    ensureReplPrompt();

    const meta = t('importMeta', { enc: res.encoding, eol: res.lineEnding });
    if (res.ok) {
      showNotice(
        t('importOk', { label: sourceLabel, lines: res.importedLines, used: res.progBytes, free: res.freeBytes, meta }),
        false,
        []
      );
    } else {
      showNotice(
        t('importWarn', { label: sourceLabel, lines: res.importedLines, errs: res.errors.length, meta }),
        true,
        res.errors
      );
    }
  }

  async function importFileObject(file) {
    if (!file) return;
    cancelReplPromptForExternalAction();
    const buf = await file.arrayBuffer();
    const res = ProgramIO.importProgram(engine, new Uint8Array(buf), {
      clearExisting: true,
      strictTokenBufLimit: true
    });
    applyImportResult(res, file.name);
  }

  // =========================================================================
  // 5. ソースリスト & ブレークポイント描画
  // =========================================================================
  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderSourceList() {
    const container = el('sourceListContainer');
    const lines = engine.getProgramLines();
    const freeBytes = engine.sysVARSTART - engine.sysPROGEND;
    el('progStatsBadge').textContent = t('progStats', { lines: lines.length, used: engine.sysPROGEND, free: freeBytes });

    if (lines.length === 0) {
      container.innerHTML = `<div class="empty-state">${escapeHtml(t('emptyProgramState'))}</div>`;
      return;
    }

    const isDebugActive = (engine.runState === 'paused' || engine.runState === 'running' ||
                           engine.runState.startsWith('waiting'));
    const activeLineOff = isDebugActive ? engine.curLineOff : DIRECT_LINE_OFF;
    const activeTokOff = isDebugActive ? engine.currentStmtTokOff : -1;

    const frag = document.createDocumentFragment();
    let activeRowEl = null;

    for (const line of lines) {
      const isCurLine = (line.lineOff === activeLineOff);
      const bp = engine.breakpoints.get(line.lineNum);
      const hasBp = !!(bp && bp.enabled);
      const hasCond = !!(hasBp && bp.condition);

      const row = document.createElement('div');
      row.className = 'src-row' +
        (isCurLine ? ' is-current-line' : '') +
        (hasBp ? ' has-bp' : '');

      // 1. ブレークポイントガター
      const bpBtn = document.createElement('button');
      bpBtn.type = 'button';
      bpBtn.className = 'bp-gutter' + (hasBp ? ' active' : '') + (hasCond ? ' conditional' : '');
      bpBtn.title = hasCond ? t('bpCondTitle', { cond: bp.condition }) : t('bpToggleTitle');
      bpBtn.textContent = '●';
      bpBtn.addEventListener('click', () => {
        engine.toggleBreakpoint(line.lineNum);
        renderSourceList();
      });

      // 2. 実行ポインタ矢印
      const arrowSpan = document.createElement('span');
      arrowSpan.className = 'exec-arrow';
      arrowSpan.textContent = isCurLine ? '▶' : '';

      // 3. 行番号
      const numSpan = document.createElement('span');
      numSpan.className = 'src-linenum';
      numSpan.textContent = String(line.lineNum);
      numSpan.style.cursor = 'pointer';
      numSpan.title = t('quoteToInputTitle');
      numSpan.addEventListener('click', () => {
        el('singleLineInput').value = line.fullText;
        el('singleLineInput').focus();
      });

      // 4. コード本体（停止・実行中の文をピンポイントでハイライト）
      const codeSpan = document.createElement('span');
      codeSpan.className = 'src-code';
      codeSpan.style.cursor = 'pointer';
      codeSpan.title = t('quoteToInputTitle');
      codeSpan.addEventListener('click', () => {
        el('singleLineInput').value = line.fullText;
        el('singleLineInput').focus();
      });
      if (isCurLine && line.statements.length > 0) {
        const matchedStmt = line.statements.find((st) => st.tokOff === activeTokOff) || line.statements[0];
        const before = escapeHtml(line.code.slice(0, matchedStmt.startChar));
        const target = escapeHtml(line.code.slice(matchedStmt.startChar, matchedStmt.endChar));
        const after = escapeHtml(line.code.slice(matchedStmt.endChar));
        codeSpan.innerHTML = `${before}<span class="stmt-active">${target}</span>${after}`;
      } else {
        codeSpan.textContent = line.code;
      }

      // 5. 条件付きブレークポイント設定ボタン
      const rightBox = document.createElement('div');
      if (hasCond) {
        const tag = document.createElement('span');
        tag.className = 'bp-cond-tag';
        tag.textContent = `? ${bp.condition}`;
        rightBox.appendChild(tag);
      }
      const condBtn = document.createElement('button');
      condBtn.type = 'button';
      condBtn.className = 'btn-bp-cond';
      condBtn.textContent = t('condBtn');
      condBtn.title = t('condBtnTitle');
      condBtn.addEventListener('click', () => openBpConditionDialog(line.lineNum));
      rightBox.appendChild(condBtn);

      row.appendChild(bpBtn);
      row.appendChild(arrowSpan);
      row.appendChild(numSpan);
      row.appendChild(codeSpan);
      row.appendChild(rightBox);

      if (isCurLine) activeRowEl = row;
      frag.appendChild(row);
    }

    container.innerHTML = '';
    container.appendChild(frag);
    if (activeRowEl) {
      activeRowEl.scrollIntoView({ block: 'nearest' });
    }
  }

  function openBpConditionDialog(lineNum) {
    editingBpLine = lineNum;
    const bp = engine.breakpoints.get(lineNum);
    el('bpDialogTitle').textContent = t('bpDialogLineTitle', { line: lineNum });
    el('bpConditionInput').value = bp ? bp.condition : '';
    el('bpDialog').showModal();
    el('bpConditionInput').focus();
  }

  // =========================================================================
  // 6. インスペクタ各タブ描画
  // =========================================================================
  function updateToolbarState() {
    const st = engine.runState;
    const pill = el('runStatePill');
    pill.dataset.state = st;

    const labels = {
      idle: t('stateIdle'),
      running: t('stateRunning', { line: engine.lineNumber }),
      paused: t('statePaused', { line: engine.lineNumber }),
      waiting_input: t('stateInput', { line: engine.lineNumber }),
      waiting_pause: t('statePause', { ms: engine.stats.pauseRemainingMs }),
      waiting_key: t('stateKey')
    };
    el('runStateText').textContent = labels[st] || st;

    const btnRun = el('btnDebugRun');
    const runLabel = (st === 'paused')
      ? t('btnResume')
      : (engine.stopLineOff !== DIRECT_LINE_OFF && st === 'idle' ? t('btnCont') : t('btnRun'));
    btnRun.innerHTML = `${runLabel} <kbd>F5</kbd>`;
    const runDisabled = (st === 'running' || st.startsWith('waiting'));
    btnRun.disabled = runDisabled;

    el('btnDebugPause').disabled = !(st === 'running' || st === 'waiting_pause');
    el('btnDebugStop').disabled = (st === 'idle');

    // 左ペインのクイック実行・停止ボタンも連動更新
    const qRun = el('btnQuickRun');
    const qStop = el('btnQuickStop');
    if (qRun) {
      qRun.textContent = runLabel;
      qRun.disabled = runDisabled;
    }
    if (qStop) {
      qStop.disabled = (st === 'idle');
    }

    const stepDisabled = (st === 'running' || st === 'waiting_input' || st === 'waiting_key');
    el('btnStepStmt').disabled = stepDisabled;
    el('btnStepLine').disabled = stepDisabled;
    el('btnStepOver').disabled = stepDisabled;
    el('btnStepOut').disabled = stepDisabled || (st === 'paused' && engine.getGosubDepth() === 0);

    el('btnSkipPause').hidden = (st !== 'waiting_pause');
    el('btnReleaseKeyWait').hidden = (st !== 'waiting_key');
  }

  function renderAllInspectors() {
    updateToolbarState();
    updateOledSpecUi();
    renderSourceList();

    if (activeTab === 'vars') renderVarsTab();
    else if (activeTab === 'stack') renderStackTab();
    else if (activeTab === 'mem') renderMemoryTab();
    else if (activeTab === 'eeprom') renderEepromTab();
    else if (activeTab === 'gpio') renderGpioAndWatchTab();
  }

  function promptLiveEdit(label, currentVal, desc) {
    const next = window.prompt(t('promptEditVar', { label }), String(currentVal));
    if (next === null) return;
    if (!engine.setVariableLive(desc, next)) {
      alert(t('alertEditVarFail'));
    } else {
      renderAllInspectors();
    }
  }

  function renderVarsTab() {
    const { slots, dynamicVars } = engine.inspectVariables();
    const slotWrap = el('slotVarsContainer');
    if (slots.length === 0) {
      slotWrap.innerHTML = `<div class="hint-text">${escapeHtml(t('noSlotsHint'))}</div>`;
    } else {
      let html = `<table class="data-table"><thead>${t('slotTableHead')}</thead><tbody>`;
      for (const s of slots) {
        const valCls = s.initialized ? 'val-num' : 'val-uninit';
        const stateBadges = [
          s.initialized ? 'INIT' : t('unassigned'),
          s.forActive ? `FOR#${s.forFrameIdx}` : ''
        ].filter(Boolean).join(' / ');
        html += `<tr>
          <td>#${s.slot}</td>
          <td><strong>${escapeHtml(s.name)}</strong></td>
          <td class="${valCls}">${escapeHtml(s.formatted)}</td>
          <td>${escapeHtml(stateBadges)}</td>
          <td><button type="button" class="btn btn-xs btn-secondary" data-edit-slot="${s.slot}">${escapeHtml(t('btnEditVal'))}</button></td>
        </tr>`;
      }
      html += '</tbody></table>';
      slotWrap.innerHTML = html;
      slotWrap.querySelectorAll('[data-edit-slot]').forEach((btn) => {
        const idx = Number(btn.dataset.editSlot);
        const s = slots.find((item) => item.slot === idx);
        btn.addEventListener('click', () => {
          promptLiveEdit(s.name, s.initialized ? s.value : 0, { kind: 'SLOT', slot: s.slot });
        });
      });
    }

    const dynWrap = el('dynVarsContainer');
    if (dynamicVars.length === 0) {
      dynWrap.innerHTML = `<div class="hint-text">${escapeHtml(t('noDynVarsHint'))}</div>`;
    } else {
      let html = `<table class="data-table"><thead>${t('dynTableHead')}</thead><tbody>`;
      dynamicVars.forEach((v, idx) => {
        if (v.kind === 'NUM_ARRAY' || v.kind === 'STR_ARRAY') {
          let elemsHtml = '<div class="array-elems-grid">';
          for (const item of v.elements) {
            const editAttr = v.kind === 'NUM_ARRAY' ? `data-arr-var="${idx}" data-arr-elem="${item.index}"` : '';
            elemsHtml += `<div class="array-elem-item" ${editAttr} title="${escapeHtml(t('clickToEditTitle'))}">
              <span>${escapeHtml(item.label)}</span>
              <span class="${v.kind === 'STR_ARRAY' ? 'val-str' : 'val-num'}">${escapeHtml(item.formatted)}</span>
            </div>`;
          }
          elemsHtml += '</div>';
          html += `<tr>
            <td><strong>${escapeHtml(v.name)}()</strong></td>
            <td>${v.kind}</td>
            <td><details class="array-details" open><summary>${escapeHtml(v.formatted)}</summary>${elemsHtml}</details></td>
            <td>${v.byteLen}B</td>
            <td>-</td>
          </tr>`;
        } else {
          const cls = v.kind === 'STRING' ? 'val-str' : 'val-num';
          html += `<tr>
            <td><strong>${escapeHtml(v.name)}</strong></td>
            <td>${v.kind}</td>
            <td class="${cls}">${escapeHtml(v.formatted)}</td>
            <td>${v.byteLen}B</td>
            <td><button type="button" class="btn btn-xs btn-secondary" data-edit-dyn="${idx}">${escapeHtml(t('btnEditVal'))}</button></td>
          </tr>`;
        }
      });
      html += '</tbody></table>';
      dynWrap.innerHTML = html;

      dynWrap.querySelectorAll('[data-edit-dyn]').forEach((btn) => {
        const v = dynamicVars[Number(btn.dataset.editDyn)];
        btn.addEventListener('click', () => {
          promptLiveEdit(v.name, v.value, { kind: v.kind, addr: v.addr });
        });
      });
      dynWrap.querySelectorAll('[data-arr-var]').forEach((elItem) => {
        const v = dynamicVars[Number(elItem.dataset.arrVar)];
        const elemIdx = Number(elItem.dataset.arrElem);
        const elem = v.elements[elemIdx];
        elItem.addEventListener('click', () => {
          promptLiveEdit(elem.label, elem.value, { kind: 'NUM_ARRAY_ELEM', addr: v.addr, index: elemIdx });
        });
      });
    }
  }

  function renderStackTab() {
    const { gosubStack, forStack, contInfo } = engine.inspectStacks();

    const forWrap = el('forStackContainer');
    if (forStack.length === 0) {
      forWrap.innerHTML = `<div class="hint-text">${escapeHtml(t('noForHint'))}</div>`;
    } else {
      let html = `<table class="data-table"><thead>${t('forTableHead')}</thead><tbody>`;
      for (const f of forStack) {
        html += `<tr>
          <td><strong>${escapeHtml(f.name)}</strong> <span class="hint-text">(${f.source})</span></td>
          <td class="val-num">${escapeHtml(f.value)}</td>
          <td>${escapeHtml(f.end)}</td>
          <td>${escapeHtml(f.step)}</td>
          <td>${escapeHtml(t('lineLabel', { line: f.targetLineNum }))} (off:${f.targetTokOff})</td>
        </tr>`;
      }
      html += '</tbody></table>';
      forWrap.innerHTML = html;
    }

    const gosubWrap = el('gosubStackContainer');
    const ptHtml = contInfo.available
      ? `<strong>${escapeHtml(t('lineLabel', { line: contInfo.lineNum }))}</strong> (mem[${contInfo.tokOff}])`
      : escapeHtml(t('none'));
    let gHtml = `<div class="eeprom-desc">${t('contSummaryHtml', { pt: ptHtml, cnt: engine.stats.statementsExecuted })}</div>`;

    if (gosubStack.length === 0) {
      gHtml += `<div class="hint-text">${escapeHtml(t('noGosubHint'))}</div>`;
    } else {
      gHtml += `<table class="data-table"><thead>${t('gosubTableHead')}</thead><tbody>`;
      for (const g of gosubStack) {
        gHtml += `<tr>
          <td>#${g.depth}</td>
          <td>${escapeHtml(t('lineLabel', { line: g.lineNum }))}</td>
          <td>lineOff:${g.lineOff}, tokOff:${g.tokOff}</td>
        </tr>`;
      }
      gHtml += '</tbody></table>';
    }
    gosubWrap.innerHTML = gHtml;
  }

  function renderMemoryTab() {
    const m = engine.inspectMemoryMap();
    const eepromWarn = m.progBytes > 1021
      ? `<span style="color:#ff7b72">${escapeHtml(t('eepromOverWarn'))}</span>`
      : `<span style="color:#7ee787">${escapeHtml(t('eepromFitOk', { prog: m.progBytes }))}</span>`;

    el('memSummaryRow').innerHTML = `
      ${t('memSummaryHtml', {
        total: engine.mem.length.toLocaleString(),
        basicFree: m.basicFreeBytes,
        free: m.freeBytes,
        linked: m.tokensLinked ? 'LINKED' : 'UNLINKED'
      })}
      ${eepromWarn}
    `;

    const segments = [
      { cls: 'mem-seg-prog',  label: t('segProg'),  bytes: m.progBytes },
      { cls: 'mem-seg-gosub', label: t('segGosub'), bytes: m.gosubBytes },
      { cls: 'mem-seg-stack', label: t('segStack'), bytes: m.calcStackBytes },
      { cls: 'mem-seg-free',  label: t('segFree'),  bytes: m.freeBytes },
      { cls: 'mem-seg-dyn',   label: t('segDyn'),   bytes: m.dynVarBytes },
      { cls: 'mem-seg-for',   label: t('segFor'),   bytes: m.forFrameBytes },
      { cls: 'mem-seg-slot',  label: t('segSlot'),  bytes: m.slotBytes }
    ];

    el('memVisualBar').innerHTML = segments.map((s) => {
      const pct = (s.bytes / m.memorySize) * 100;
      return `<div class="${s.cls}" style="width:${pct.toFixed(2)}%" title="${s.label}: ${s.bytes} B"></div>`;
    }).join('');

    el('memLegend').innerHTML = segments.map((s) => (
      `<span class="legend-item"><span class="legend-swatch ${s.cls}"></span>${s.label}: <strong>${s.bytes}B</strong></span>`
    )).join('');

    // 16進ダンプ生成
    const skipFree = el('chkHexOnlyUsed').checked;
    const rowsHtml = [];
    let skippedRows = 0;

    const byteClass = (addr, val) => {
      if (addr < m.sysPROGEND) {
        if (((val & 0xC0) === 0x80) || val === 7) return 'hb-pcode';
        return 'hb-prog';
      }
      if (addr < m.sysSTACKSTART) return 'hb-gosub';
      if (addr < m.sysSTACKEND) return 'hb-stack';
      if (addr < m.sysVARSTART) return 'hb-free';
      if (addr < m.sysFORSTART) return 'hb-dyn';
      if (addr < m.sysSLOTSTART) return 'hb-for';
      return 'hb-slot';
    };

    for (let rowAddr = 0; rowAddr < m.memorySize; rowAddr += 16) {
      const isPureFree = (rowAddr >= m.sysSTACKEND + 16) && (rowAddr + 16 <= m.sysVARSTART - 16);
      if (skipFree && isPureFree) {
        skippedRows++;
        continue;
      }
      if (skippedRows > 0) {
        rowsHtml.push(`<div class="hex-row"><span class="hex-addr">....</span><span class="hb-free">${escapeHtml(t('hexSkipped', { bytes: skippedRows * 16 }))}</span></div>`);
        skippedRows = 0;
      }
      const addrHex = rowAddr.toString(16).toUpperCase().padStart(4, '0');
      let hexCols = '';
      let asciiCols = '';
      for (let i = 0; i < 16; i++) {
        const a = rowAddr + i;
        const b = m.mem[a];
        const cls = byteClass(a, b);
        hexCols += `<span class="${cls}">${b.toString(16).toUpperCase().padStart(2, '0')}</span> `;
        asciiCols += (b >= 0x20 && b < 0x7F) ? escapeHtml(String.fromCharCode(b)) : '.';
      }
      rowsHtml.push(`<div class="hex-row"><span class="hex-addr">${addrHex}:</span><span>${hexCols}</span><span class="hex-ascii">|${asciiCols}|</span></div>`);
    }
    el('hexDumpContainer').innerHTML = rowsHtml.join('');
  }

  function renderEepromTab() {
    const intInfo = eeprom.getInternalInfo();
    el('intEepromBadge').textContent = intInfo.valid
      ? t('intSavedBadge', { len: intInfo.progLen, auto: intInfo.autoexec ? t('intAutorunOn') : '' })
      : t('intUnsavedBadge');

    el('chkExtEepromEnabled').checked = eeprom.externalEnabled;
    const extInfo = eeprom.listExternalFiles();
    const wrap = el('extFilesContainer');

    let html = `<div class="eeprom-desc">${t('extUsageHtml', { used: extInfo.usedBytes, free: extInfo.freeBytes })}</div>`;
    if (extInfo.files.length === 0) {
      html += `<div class="hint-text">${escapeHtml(t('noExtFiles'))}</div>`;
    } else {
      html += `<table class="data-table"><thead>${t('extTableHead')}</thead><tbody>`;
      extInfo.files.forEach((f) => {
        html += `<tr>
          <td><strong>"${escapeHtml(f.name)}"</strong></td>
          <td>${f.progLen} B</td>
          <td>
            <button type="button" class="btn btn-xs btn-secondary" data-ext-load="${escapeHtml(f.name)}">LOAD</button>
            <button type="button" class="btn btn-xs btn-danger-outline" data-ext-del="${escapeHtml(f.name)}">DELETE</button>
          </td>
        </tr>`;
      });
      html += '</tbody></table>';
    }
    wrap.innerHTML = html;

    wrap.querySelectorAll('[data-ext-load]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.extLoad;
        cancelReplPromptForExternalAction();
        engine.prepareForEdit();
        const len = eeprom.loadExtEEPROM(name, engine.mem, engine.mem.length);
        if (len !== null) {
          engine.sysPROGEND = len;
          engine.clearRunState();
          engine._emitProgramChange();
          showNotice(t('extLoadedNotice', { name, len }), false);
        }
        renderAllInspectors();
        ensureReplPrompt();
      });
    });

    wrap.querySelectorAll('[data-ext-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.extDel;
        eeprom.removeExtEEPROM(name);
        renderEepromTab();
      });
    });
  }

  function renderGpioAndWatchTab() {
    // Watch 式
    const watchWrap = el('watchListContainer');
    if (watchExpressions.length === 0) {
      watchWrap.innerHTML = `<div class="hint-text">${t('watchHintHtml')}</div>`;
    } else {
      let html = `<table class="data-table"><thead>${t('watchTableHead')}</thead><tbody>`;
      watchExpressions.forEach((expr, idx) => {
        const res = engine.evaluateWatchExpression(expr);
        const valText = res.error ? `<span class="val-uninit">(${escapeHtml(res.error)})</span>`
          : `<span class="${res.type === 'STR' ? 'val-str' : 'val-num'}">${escapeHtml(res.type === 'STR' ? '"' + res.value + '"' : res.value)}</span>`;
        html += `<tr>
          <td><code>${escapeHtml(expr)}</code></td>
          <td>${valText}</td>
          <td><button type="button" class="btn btn-xs btn-ghost" data-del-watch="${idx}">✕</button></td>
        </tr>`;
      });
      html += '</tbody></table>';
      watchWrap.innerHTML = html;
      watchWrap.querySelectorAll('[data-del-watch]').forEach((btn) => {
        btn.addEventListener('click', () => {
          watchExpressions.splice(Number(btn.dataset.delWatch), 1);
          renderGpioAndWatchTab();
        });
      });
    }

    // GPIO ピン表示 (D2..D13 の主要デジタルと A0..A5 アナログ)
    el('chkGpioEnabled').checked = engine.gpioEnabled;
    const gpioWrap = el('gpioPinsContainer');
    const targetPins = [2, 3, 4, 5, 6, 7, 8, 9, 14, 15, 16, 17];
    let pHtml = '';
    for (const pNum of targetPins) {
      const p = host.pins[pNum];
      const isAnalog = pNum >= 14;
      const pinName = isAnalog ? `A${pNum - 14} (pin ${pNum})` : `D${pNum}`;
      const modeLabel = p.mode === 1 ? 'OUT' : 'IN';
      pHtml += `<div class="gpio-pin-card">
        <div class="gpio-pin-top">
          <strong>${pinName}</strong>
          <span>${modeLabel} / D:${p.digital ? '<b style="color:#56d364">HIGH</b>' : 'LOW'}</span>
        </div>
        <div style="margin-top:4px;display:flex;align-items:center;gap:6px;">
          <button type="button" class="btn btn-xs btn-secondary" data-toggle-pin="${pNum}">${escapeHtml(t('toggleDigital'))}</button>
          ${isAnalog ? `<span>ADC:${p.analog}</span>` : ''}
        </div>
        ${isAnalog ? `<input type="range" min="0" max="1023" value="${p.analog}" class="gpio-slider" data-analog-pin="${pNum}">` : ''}
      </div>`;
    }
    gpioWrap.innerHTML = pHtml;

    gpioWrap.querySelectorAll('[data-toggle-pin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pn = Number(btn.dataset.togglePin);
        host.pins[pn].digital = host.pins[pn].digital ? 0 : 1;
        renderGpioAndWatchTab();
      });
    });
    gpioWrap.querySelectorAll('[data-analog-pin]').forEach((rng) => {
      rng.addEventListener('input', () => {
        const pn = Number(rng.dataset.analogPin);
        host.pins[pn].analog = Number(rng.value);
        renderGpioAndWatchTab();
      });
    });

    // トレースログ
    el('chkTraceEnabled').checked = engine.traceEnabled;
    const traceWrap = el('traceLogContainer');
    if (engine.traceLog.length === 0) {
      traceWrap.textContent = engine.traceEnabled
        ? t('traceWaiting')
        : I18N.trStatic('トレース記録を ON にすると、実行された行番号とブレークポイント履歴を表示します。');
    } else {
      traceWrap.innerHTML = engine.traceLog.map((tItem, i) => (
        tItem.type === 'breakpoint'
          ? `<div style="color:#ff9b50">[#${i + 1}] ● BREAKPOINT HIT @ ${escapeHtml(t('lineLabel', { line: tItem.line }))}</div>`
          : `<div>[#${i + 1}] ${escapeHtml(t('lineLabel', { line: tItem.line }))} (mem[${tItem.tokOff}])</div>`
      )).join('');
      traceWrap.scrollTop = traceWrap.scrollHeight;
    }
  }

  // =========================================================================
  // 7. イベントリスナー登録 & 初期化
  // =========================================================================
  function bindUiEvents() {
    // エンジン・ハードウェアコールバック
    host.onLedChange = (led) => {
      const dot = el('ws2812Dot');
      if (led.r === 0 && led.g === 0 && led.b === 0) {
        dot.style.background = '#222a33';
        dot.style.boxShadow = 'none';
      } else {
        const cssRgb = `rgb(${led.r}, ${led.g}, ${led.b})`;
        dot.style.background = cssRgb;
        dot.style.boxShadow = `0 0 8px ${cssRgb}`;
      }
      el('ws2812Label').textContent = `LED: ${led.label}`;
    };
    host.onModModeChange = updateModifierButtonsUi;
    host.onScreenChange = updateOledSpecUi;
    host.onGpioChange = () => {
      if (activeTab === 'gpio') renderGpioAndWatchTab();
    };
    eeprom.onChange = () => {
      if (activeTab === 'eeprom') renderEepromTab();
    };
    engine.onStateChange = () => {
      updateToolbarState();
      renderSourceList();
      if (engine.runState !== 'running') {
        if (activeTab === 'vars') renderVarsTab();
        else if (activeTab === 'stack') renderStackTab();
        else if (activeTab === 'mem') renderMemoryTab();
        else if (activeTab === 'gpio') renderGpioAndWatchTab();
      }
    };
    engine.onProgramChange = () => {
      renderSourceList();
      if (activeTab === 'mem') renderMemoryTab();
    };

    // OLED 解像度 (128x32 / 128x64) 切替
    el('oledSizeSelect').addEventListener('change', (e) => {
      const h = Number(e.target.value);
      host.setOledHeight(h, false);
      updateOledSpecUi();
    });
    el('oledThemeSelect').addEventListener('change', (e) => oled.setTheme(e.target.value));
    el('oledScaleSelect').addEventListener('change', (e) => oled.setScale(Number(e.target.value)));
    el('chkOledGrid').addEventListener('change', (e) => oled.setShowGrid(e.target.checked));
    el('chkBuzzer').addEventListener('change', (e) => {
      host.buzzer.enabled = e.target.checked;
      if (e.target.checked) host.buzzer.click();
    });
    el('btnColdReset').addEventListener('click', () => bootMachine(true));

    // 言語仕様リファレンスモーダル
    const specDialog = el('specDialog');
    const openSpec = () => {
      renderSpecDialog();
      specDialog.showModal();
      el('specSearchInput').focus();
    };
    el('btnOpenSpec').addEventListener('click', openSpec);
    el('btnCloseSpecDialog').addEventListener('click', () => specDialog.close());
    el('btnOkSpecDialog').addEventListener('click', () => specDialog.close());
    el('specSearchInput').addEventListener('input', renderSpecDialog);
    el('specCategoryPills').querySelectorAll('[data-spec-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeSpecCat = btn.dataset.specCat;
        el('specCategoryPills').querySelectorAll('[data-spec-cat]').forEach((b) => {
          b.classList.toggle('is-selected', b === btn);
        });
        renderSpecDialog();
      });
    });

    // デバッグ表示/非表示トグル & ポケコン側クイック実行/停止
    el('btnToggleDebug').addEventListener('click', () => setDebugPanelVisible(!debugVisible, true));
    el('btnQuickRun').addEventListener('click', handleRunOrResume);
    el('btnQuickStop').addEventListener('click', handleStopExecution);

    // サンプル選択 (カテゴリ別 optgroup & 多言語連動)
    const sampleSelect = el('sampleSelect');
    const populateSampleSelect = () => {
      const placeholderOpt = sampleSelect.querySelector('option[value=""]');
      sampleSelect.innerHTML = '';
      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = I18N.trStatic('-- サンプルを選択 --');
      sampleSelect.appendChild(defOpt || placeholderOpt);

      const rawCategories = [];
      SAMPLES.forEach((s) => {
        const cat = s.category || 'サンプル';
        if (!rawCategories.includes(cat)) rawCategories.push(cat);
      });
      rawCategories.forEach((rawCat) => {
        const group = document.createElement('optgroup');
        group.label = I18N.getSampleCategory(rawCat);
        SAMPLES.filter((s) => (s.category || 'サンプル') === rawCat).forEach((s) => {
          const meta = I18N.getSampleMeta(s);
          const opt = document.createElement('option');
          opt.value = s.id;
          opt.textContent = meta.title;
          group.appendChild(opt);
        });
        sampleSelect.appendChild(group);
      });
    };

    const refreshSampleGuideBanner = () => {
      const banner = el('sampleGuideBanner');
      if (!banner || !activeSampleId) return;
      const item = SAMPLES.find((s) => s.id === activeSampleId);
      if (!item) return;
      const meta = I18N.getSampleMeta(item);
      banner.hidden = false;
      el('sampleGuideTitle').textContent = `${meta.title} (${item.recommendedOled === 64 ? 'OLED 128×64' : 'OLED 128×32'})`;
      el('sampleGuideDesc').textContent = meta.description;
    };

    populateSampleSelect();

    sampleSelect.addEventListener('change', () => {
      const item = SAMPLES.find((s) => s.id === sampleSelect.value);
      if (!item) return;
      activeSampleId = item.id;
      const meta = I18N.getSampleMeta(item);
      if (item.recommendedOled && oled.height !== item.recommendedOled) {
        host.setOledHeight(item.recommendedOled, false);
        updateOledSpecUi();
      }
      cancelReplPromptForExternalAction();
      const res = ProgramIO.importProgram(engine, item.code, { clearExisting: true });
      applyImportResult(res, meta.title);

      // 操作ガイドバナーを表示 & キーボード操作しやすいようOLEDへフォーカス
      refreshSampleGuideBanner();
      sampleSelect.value = '';
      el('oledFocusArea').focus();
    });

    // 表示言語切替ハンドラ (デフォルト: 日本語 'ja')
    const langSelect = el('langSelect');
    if (langSelect) {
      langSelect.value = I18N.getLang();
      langSelect.addEventListener('change', () => {
        I18N.setLang(langSelect.value, true);
        populateSampleSelect();
        refreshSampleGuideBanner();
        setDebugPanelVisible(debugVisible, false);
        updateModifierButtonsUi(host.modMode);
        if (specDialog.open) renderSpecDialog();
        renderAllInspectors();
      });
    }

    // ファイルインポート & ドラッグ＆ドロップ
    const fileInput = el('fileImportInput');
    el('btnImportFile').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      if (fileInput.files && fileInput.files[0]) {
        await importFileObject(fileInput.files[0]);
        fileInput.value = '';
      }
    });

    const dropOverlay = el('dropOverlay');
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
        dragDepth++;
        dropOverlay.hidden = false;
      }
    });
    window.addEventListener('dragover', (e) => {
      if (!dropOverlay.hidden) e.preventDefault();
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropOverlay.hidden = true;
    });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      dragDepth = 0;
      dropOverlay.hidden = true;
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        await importFileObject(e.dataTransfer.files[0]);
      }
    });

    // テキスト一括編集モーダル
    const editorDialog = el('editorDialog');
    el('btnOpenEditor').addEventListener('click', () => {
      el('programTextarea').value = engine.exportProgramText('\n');
      el('editorErrorBox').hidden = true;
      editorDialog.showModal();
      el('programTextarea').focus();
    });
    const closeEditor = () => editorDialog.close();
    el('btnCloseEditorDialog').addEventListener('click', closeEditor);
    el('btnCancelEditor').addEventListener('click', closeEditor);
    el('btnApplyEditor').addEventListener('click', () => {
      cancelReplPromptForExternalAction();
      const res = ProgramIO.importProgram(engine, el('programTextarea').value, {
        clearExisting: el('chkClearBeforeApply').checked,
        strictTokenBufLimit: el('chkStrict64B').checked
      });
      if (!res.ok) {
        const errBox = el('editorErrorBox');
        errBox.hidden = false;
        errBox.textContent = res.errors.map((er) => `${t('lineLabel', { line: er.fileLine })}: ${er.errorMessage}\n  > ${er.text}`).join('\n');
        renderSourceList();
        renderAllInspectors();
        ensureReplPrompt();
        return;
      }
      editorDialog.close();
      applyImportResult(res, t('textEditorLabel'));
    });

    // キャラクターエディター (6x8 IMG)
    const charEditorDialog = el('charEditorDialog');
    const charPixelGrid = el('charPixelGrid');
    const charHexInput = el('charHexInput');
    const charCmdCode = el('charCmdCode');
    const charPreviewCanvas = el('charPreviewCanvas');
    const charBytes = new Uint8Array([0x3C, 0x7E, 0xFF, 0xFF, 0xFF, 0x7E]); // 初期値: 丸ブロック
    const charCells = []; // [row * 6 + col]
    let charDragActive = false;
    let charDragValue = true;

    const charToHex = () => Array.from(charBytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');

    const renderCharEditor = (syncInput = true) => {
      for (let r = 0; r < 8; r++) {
        const mask = 0x80 >> r;
        for (let c = 0; c < 6; c++) {
          charCells[r * 6 + c].classList.toggle('is-on', (charBytes[c] & mask) !== 0);
        }
      }
      const hex = charToHex();
      if (syncInput) charHexInput.value = hex;
      charCmdCode.textContent = `IMG "${hex}"`;

      const pctx = charPreviewCanvas.getContext('2d');
      if (pctx) {
        pctx.fillStyle = '#081117';
        pctx.fillRect(0, 0, charPreviewCanvas.width, charPreviewCanvas.height);
        pctx.fillStyle = '#4cf3ff';
        const scale = 8;
        for (let c = 0; c < 6; c++) {
          for (let r = 0; r < 8; r++) {
            if (charBytes[c] & (0x80 >> r)) {
              pctx.fillRect(c * scale, r * scale, scale - 1, scale - 1);
            }
          }
        }
      }
    };

    const loadCharHex = (hexStr, syncInput = false) => {
      const clean = (hexStr || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase().padEnd(12, '0');
      for (let c = 0; c < 6; c++) {
        charBytes[c] = parseInt(clean.slice(c * 2, c * 2 + 2), 16) || 0;
      }
      renderCharEditor(syncInput);
    };

    const setCharCell = (col, row, on) => {
      const mask = 0x80 >> row;
      if (on) charBytes[col] |= mask;
      else charBytes[col] &= (~mask & 0xFF);
      renderCharEditor(true);
    };

    // 6x8 グリッド DOM 構築
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 6; c++) {
        const cell = document.createElement('div');
        cell.className = 'char-cell';
        cell.dataset.col = String(c);
        cell.dataset.row = String(r);
        cell.title = `X=${c}, Y=${r}`;
        charPixelGrid.appendChild(cell);
        charCells.push(cell);
      }
    }

    charPixelGrid.addEventListener('pointerdown', (e) => {
      const cell = e.target.closest('.char-cell');
      if (!cell) return;
      e.preventDefault();
      const col = Number(cell.dataset.col);
      const row = Number(cell.dataset.row);
      charDragActive = true;
      charDragValue = (charBytes[col] & (0x80 >> row)) === 0;
      setCharCell(col, row, charDragValue);
      if (charPixelGrid.setPointerCapture) {
        try { charPixelGrid.setPointerCapture(e.pointerId); } catch (_) {}
      }
    });

    charPixelGrid.addEventListener('pointermove', (e) => {
      if (!charDragActive) return;
      const target = document.elementFromPoint(e.clientX, e.clientY);
      const cell = target && target.closest ? target.closest('.char-cell') : null;
      if (!cell || !charPixelGrid.contains(cell)) return;
      setCharCell(Number(cell.dataset.col), Number(cell.dataset.row), charDragValue);
    });

    const stopCharDrag = () => { charDragActive = false; };
    charPixelGrid.addEventListener('pointerup', stopCharDrag);
    charPixelGrid.addEventListener('pointercancel', stopCharDrag);

    el('btnOpenCharEditor').addEventListener('click', () => {
      renderCharEditor(true);
      charEditorDialog.showModal();
    });
    el('btnCloseCharEditor').addEventListener('click', () => charEditorDialog.close());
    el('btnOkCharEditor').addEventListener('click', () => charEditorDialog.close());

    el('charPresetSelect').addEventListener('change', (e) => {
      if (e.target.value) {
        loadCharHex(e.target.value, true);
        e.target.value = '';
      }
    });

    charHexInput.addEventListener('input', () => {
      if (/^[0-9a-fA-F]{1,12}$/.test(charHexInput.value.trim())) {
        loadCharHex(charHexInput.value.trim(), false);
      }
    });

    el('btnCharClear').addEventListener('click', () => {
      charBytes.fill(0);
      renderCharEditor(true);
    });
    el('btnCharInvert').addEventListener('click', () => {
      for (let c = 0; c < 6; c++) charBytes[c] ^= 0xFF;
      renderCharEditor(true);
    });
    el('btnCharFlipH').addEventListener('click', () => {
      charBytes.reverse();
      renderCharEditor(true);
    });
    el('btnCharFlipV').addEventListener('click', () => {
      for (let c = 0; c < 6; c++) {
        let b = charBytes[c];
        let rev = 0;
        for (let i = 0; i < 8; i++) {
          if (b & (1 << i)) rev |= (0x80 >> i);
        }
        charBytes[c] = rev;
      }
      renderCharEditor(true);
    });
    el('btnCharShiftL').addEventListener('click', () => {
      for (let c = 0; c < 5; c++) charBytes[c] = charBytes[c + 1];
      charBytes[5] = 0;
      renderCharEditor(true);
    });
    el('btnCharShiftR').addEventListener('click', () => {
      for (let c = 5; c > 0; c--) charBytes[c] = charBytes[c - 1];
      charBytes[0] = 0;
      renderCharEditor(true);
    });
    el('btnCharShiftU').addEventListener('click', () => {
      for (let c = 0; c < 6; c++) charBytes[c] = (charBytes[c] << 1) & 0xFF;
      renderCharEditor(true);
    });
    el('btnCharShiftD').addEventListener('click', () => {
      for (let c = 0; c < 6; c++) charBytes[c] = (charBytes[c] >> 1) & 0xFF;
      renderCharEditor(true);
    });

    el('btnCharTestOled').addEventListener('click', () => {
      host.drawImgHex(charToHex());
      showNotice(t('oledTestDrawNotice', { x: host.curX, y: host.curY, hex: charToHex() }), false);
    });
    el('btnCharCopyCmd').addEventListener('click', async () => {
      const cmd = `IMG "${charToHex()}"`;
      try {
        await navigator.clipboard.writeText(cmd);
        showNotice(t('copiedCmdNotice', { cmd }), false);
      } catch (_) {
        showNotice(t('copyFailedNotice', { cmd }), true);
      }
    });
    el('btnCharToInput').addEventListener('click', () => {
      const cmd = `IMG "${charToHex()}"`;
      if (!debugVisible) setDebugPanelVisible(true, true);
      el('singleLineInput').value = cmd;
      charEditorDialog.close();
      el('singleLineInput').focus();
    });

    // エクスポート & コピー
    const exportDialog = el('exportDialog');
    el('btnExportFile').addEventListener('click', () => exportDialog.showModal());
    el('btnCloseExportDialog').addEventListener('click', () => exportDialog.close());
    el('btnCancelExport').addEventListener('click', () => exportDialog.close());
    el('btnConfirmExport').addEventListener('click', () => {
      const text = engine.exportProgramText('\n');
      const fname = el('exportFilenameInput').value.trim() || 'program.bas';
      const eolMode = el('exportEolSelect').value;
      const withBom = (el('exportEncodingSelect').value === 'utf8bom');
      ProgramIO.downloadTextFile(fname, text, eolMode, withBom);
      exportDialog.close();
      showNotice(t('exportedTextNotice', { fname, enc: withBom ? 'UTF-8 BOM' : 'UTF-8', eol: eolMode }), false);
    });

    el('btnCopySource').addEventListener('click', async () => {
      const text = engine.exportProgramText('\n');
      try {
        await navigator.clipboard.writeText(text);
        showNotice(t('copiedListNotice'), false);
      } catch (_) {
        showNotice(t('copyBlockedNotice'), true);
      }
    });

    // 通知バー・エラー詳細
    el('btnCloseNotice').addEventListener('click', () => { el('ioNoticeBar').hidden = true; });
    el('btnIoDetails').addEventListener('click', () => {
      el('ioErrorsList').textContent = lastIoErrors
        .map((er) => `${t('fileLineErr', { line: er.fileLine })} ${er.errorMessage}\n  ${er.text}`)
        .join('\n\n');
      el('ioErrorsDialog').showModal();
    });
    el('btnCloseIoErrors').addEventListener('click', () => el('ioErrorsDialog').close());
    el('btnOkIoErrors').addEventListener('click', () => el('ioErrorsDialog').close());

    // 条件付きブレークポイントモーダル
    const bpDialog = el('bpDialog');
    el('btnCloseBpDialog').addEventListener('click', () => bpDialog.close());
    el('btnSaveBp').addEventListener('click', () => {
      if (editingBpLine !== null) {
        engine.setBreakpointCondition(editingBpLine, el('bpConditionInput').value.trim());
        renderSourceList();
      }
      bpDialog.close();
    });
    el('btnRemoveBp').addEventListener('click', () => {
      if (editingBpLine !== null) {
        engine.breakpoints.delete(editingBpLine);
        renderSourceList();
      }
      bpDialog.close();
    });
    el('btnClearBreakpoints').addEventListener('click', () => {
      engine.breakpoints.clear();
      renderSourceList();
    });

    // クイックコマンドチップ & 1行送信フォーム
    document.querySelectorAll('[data-quick-cmd]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.blur();
        const cmd = btn.dataset.quickCmd;
        if (engine.runState === 'idle' && host._lineInputSession) {
          host.submitTextToActiveLineInput(cmd);
        } else if (engine.runState === 'paused' && cmd === 'CONT') {
          await handleRunOrResume();
        }
      });
    });

    el('singleLineForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = el('singleLineInput');
      const val = input.value.trim();
      if (!val) return;
      input.value = '';

      if (engine.runState === 'waiting_input' && host._lineInputSession) {
        host.submitTextToActiveLineInput(val);
        return;
      }
      if (engine.runState === 'idle') {
        cancelReplPromptForExternalAction();
        if (host.curX > 0) host.newLine(false);
        host.outputString(val);
        await engine.submitLine(val);
        renderAllInspectors();
        ensureReplPrompt();
      }
    });

    // デバッガ実行ツールバー
    el('btnDebugRun').addEventListener('click', handleRunOrResume);
    el('btnDebugPause').addEventListener('click', () => engine.requestPause());
    el('btnDebugStop').addEventListener('click', handleStopExecution);
    el('btnStepStmt').addEventListener('click', () => handleStep('stmt'));
    el('btnStepLine').addEventListener('click', () => handleStep('line'));
    el('btnStepOver').addEventListener('click', () => handleStep('over'));
    el('btnStepOut').addEventListener('click', () => handleStep('out'));
    el('btnSkipPause').addEventListener('click', () => engine.skipCurrentPause());
    el('btnReleaseKeyWait').addEventListener('click', () => host.releaseWaitKey());
    el('speedSelect').addEventListener('change', (e) => {
      engine.speedMode = e.target.value;
    });

    // インスペクタ タブ切替
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach((b) => {
          const isTarget = (b === btn);
          b.classList.toggle('active', isTarget);
          b.setAttribute('aria-selected', String(isTarget));
        });
        document.querySelectorAll('.tab-content').forEach((panel) => {
          panel.hidden = (panel.id !== `tab-${activeTab}`);
          panel.classList.toggle('active', !panel.hidden);
        });
        renderAllInspectors();
      });
    });

    el('chkHexOnlyUsed').addEventListener('change', renderMemoryTab);

    // EEPROM パネル操作
    const ensureInternalSavedBeforeExport = () => {
      const info = eeprom.getInternalInfo();
      if (!info.valid && engine.sysPROGEND > 0 && engine.sysPROGEND <= 1021) {
        engine.unlinkTokens();
        eeprom.saveInternalProgram(engine.mem, engine.sysPROGEND, true);
        renderEepromTab();
        return t('autoSavedNote');
      }
      return '';
    };

    el('btnIntSave').addEventListener('click', () => {
      engine.unlinkTokens();
      const ok = eeprom.saveInternalProgram(engine.mem, engine.sysPROGEND, false);
      showNotice(ok ? t('intSaveOk') : t('intSaveOver'), !ok);
      renderEepromTab();
    });
    el('btnIntSaveAuto').addEventListener('click', () => {
      engine.unlinkTokens();
      const ok = eeprom.saveInternalProgram(engine.mem, engine.sysPROGEND, true);
      showNotice(ok ? t('intSaveAutoOk') : t('intSaveOver'), !ok);
      renderEepromTab();
    });
    el('btnIntLoad').addEventListener('click', () => {
      cancelReplPromptForExternalAction();
      engine.prepareForEdit();
      const len = eeprom.loadInternalProgram(engine.mem, engine.mem.length);
      if (len !== null) {
        engine.sysPROGEND = len;
        engine.clearRunState();
        engine._emitProgramChange();
        showNotice(t('intLoadOk', { len }), false);
      } else {
        showNotice(t('intLoadEmpty'), true);
      }
      renderAllInspectors();
      ensureReplPrompt();
    });
    el('btnIntClear').addEventListener('click', () => {
      eeprom.clearInternal();
      renderEepromTab();
    });
    el('btnIntExportEep').addEventListener('click', () => {
      const autoNote = ensureInternalSavedBeforeExport();
      const ihex = EepromManager.bytesToIntelHex(eeprom.exportImage(false), 1024);
      ProgramIO.downloadTextFile('internal_eeprom_1kb.eep', ihex, 'CRLF', false);
      showNotice(t('intExportEepOk', { note: autoNote }), false);
    });
    el('btnIntExportBin').addEventListener('click', () => {
      const autoNote = ensureInternalSavedBeforeExport();
      ProgramIO.downloadBinaryFile('internal_eeprom_1kb.bin', eeprom.exportImage(false));
      showNotice(t('intExportBinOk', { note: autoNote }), false);
    });
    const intBinInput = el('intBinInput');
    el('btnIntImportBin').addEventListener('click', () => intBinInput.click());
    intBinInput.addEventListener('change', async () => {
      if (intBinInput.files && intBinInput.files[0]) {
        const fname = intBinInput.files[0].name;
        const buf = await intBinInput.files[0].arrayBuffer();
        const res = eeprom.importImage(false, new Uint8Array(buf));
        intBinInput.value = '';
        renderEepromTab();
        if (res && !res.ok) {
          showNotice(t('intImportErr', { err: res.error }), true);
        } else {
          showNotice(t('intImportOk', { fname, fmt: res ? res.format : 'BIN' }), false);
        }
      }
    });

    // USBasp コマンド選択 & ワンクリックコピー
    const USBASP_COMMANDS = {
      eep_write: 'avrdude -c usbasp -p m328p -B 4 -D -U eeprom:w:internal_eeprom_1kb.eep:i',
      bin_write: 'avrdude -c usbasp -p m328p -B 4 -D -U eeprom:w:internal_eeprom_1kb.bin:r',
      both_write: 'avrdude -c usbasp -p m328p -B 4 -U flash:w:ArduinoBasic_CardKB.ino.eightanaloginputs.hex:i -U eeprom:w:internal_eeprom_1kb.eep:i',
      eep_read: 'avrdude -c usbasp -p m328p -B 4 -U eeprom:r:backup_1kb.eep:i'
    };
    const usbaspSelect = el('usbaspCmdSelect');
    const usbaspPreview = el('usbaspCmdPreview');
    if (usbaspSelect && usbaspPreview) {
      usbaspSelect.addEventListener('change', () => {
        usbaspPreview.textContent = USBASP_COMMANDS[usbaspSelect.value] || USBASP_COMMANDS.eep_write;
      });
      el('btnCopyUsbaspCmd').addEventListener('click', async () => {
        const cmd = usbaspPreview.textContent;
        try {
          await navigator.clipboard.writeText(cmd);
          showNotice(t('usbaspCopied', { cmd }), false);
        } catch (_) {
          showNotice(t('copyFailedNotice', { cmd }), true);
        }
      });
    }

    el('chkExtEepromEnabled').addEventListener('change', (e) => {
      eeprom.externalEnabled = e.target.checked;
    });
    el('btnExtExportEep').addEventListener('click', () => {
      const info = eeprom.listExternalFiles();
      const exportLen = Math.min(32768, Math.max(32, ((info.usedBytes + 2 + 15) & ~15)));
      const raw = eeprom.exportImage(true);
      if (info.usedBytes + 1 < raw.length) {
        raw[info.usedBytes] = 0x00;
        raw[info.usedBytes + 1] = 0x00;
      }
      const ihex = EepromManager.bytesToIntelHex(raw, exportLen);
      ProgramIO.downloadTextFile('external_eeprom_24lc256.eep', ihex, 'CRLF', false);
      showNotice(t('extExportEepOk', { cnt: info.files.length, len: exportLen }), false);
    });
    el('btnExtExportBin').addEventListener('click', () => {
      ProgramIO.downloadBinaryFile('external_eeprom_32kb.bin', eeprom.exportImage(true));
      showNotice(t('extExportBinOk'), false);
    });
    const extBinInput = el('extBinInput');
    el('btnExtImportBin').addEventListener('click', () => extBinInput.click());
    extBinInput.addEventListener('change', async () => {
      if (extBinInput.files && extBinInput.files[0]) {
        const fname = extBinInput.files[0].name;
        const buf = await extBinInput.files[0].arrayBuffer();
        const res = eeprom.importImage(true, new Uint8Array(buf));
        extBinInput.value = '';
        renderEepromTab();
        if (res && !res.ok) {
          showNotice(t('extImportErr', { err: res.error }), true);
        } else {
          showNotice(t('extImportOk', { fname, fmt: res ? res.format : 'BIN' }), false);
        }
      }
    });
    el('btnExtLoadAllGames').addEventListener('click', () => {
      const tempEng = new BasicEngine(null, null);
      eeprom.formatExternal(false);
      eeprom.externalEnabled = true;
      let count = 0;
      for (const s of SAMPLES) {
        if (!s.eepromName) continue;
        const res = ProgramIO.importProgram(tempEng, s.code, { clearExisting: true });
        if (res.ok && tempEng.sysPROGEND > 0) {
          tempEng.unlinkTokens();
          if (eeprom.saveExtEEPROM(s.eepromName, tempEng.mem, tempEng.sysPROGEND)) {
            count++;
          }
        }
      }
      renderEepromTab();
      const info = eeprom.listExternalFiles();
      showNotice(t('extAllLoadedOk', { cnt: count, used: info.usedBytes.toLocaleString(), free: info.freeBytes.toLocaleString() }), false);
    });
    el('btnExtExportIno').addEventListener('click', () => {
      let info = eeprom.listExternalFiles();
      if (info.files.length === 0) {
        showNotice(t('extEmptyInoErr'), true);
        return;
      }
      if (info.usedBytes > 26000) {
        showNotice(t('extTooBigInoErr', { used: info.usedBytes }), true);
        return;
      }
      const sketch = EepromManager.generateExternalLoaderSketch(eeprom.exportImage(true), info);
      ProgramIO.downloadTextFile('ExtEEPROM_GameLoader.ino', sketch, 'LF', false);
      showNotice(t('extExportInoOk', { cnt: info.files.length, len: info.usedBytes + 2 }), false);
    });
    el('btnExtSave').addEventListener('click', () => {
      const name = el('extSaveNameInput').value.trim();
      if (!name || name.length > 8) {
        showNotice(t('extBadNameErr'), true);
        return;
      }
      engine.unlinkTokens();
      const ok = eeprom.saveExtEEPROM(name, engine.mem, engine.sysPROGEND);
      if (ok) {
        el('extSaveNameInput').value = '';
        showNotice(t('extSaveOk', { name }), false);
      } else {
        showNotice(t('extSaveFail'), true);
      }
      renderEepromTab();
    });
    el('btnExtFormat').addEventListener('click', () => {
      if (window.confirm(t('extFormatConfirm'))) {
        eeprom.formatExternal();
        renderEepromTab();
      }
    });

    // Watch / GPIO / Trace
    el('watchAddForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = el('watchExprInput');
      const v = inp.value.trim();
      if (!v) return;
      watchExpressions.push(v);
      inp.value = '';
      renderGpioAndWatchTab();
    });
    el('chkGpioEnabled').addEventListener('change', (e) => {
      engine.gpioEnabled = e.target.checked;
    });
    el('chkTraceEnabled').addEventListener('change', (e) => {
      engine.traceEnabled = e.target.checked;
      renderGpioAndWatchTab();
    });
    el('btnClearTrace').addEventListener('click', () => {
      engine.traceLog = [];
      renderGpioAndWatchTab();
    });
  }

  // ---- 起動処理 ----
  I18N.applyDom(document.body);
  buildCardKbDom();
  setupGlobalKeyboardShortcuts();
  bindUiEvents();
  loadDebugVisibilityPref();
  updateModifierButtonsUi(host.modMode);
  host.startCursorBlinkLoop();
  bootMachine(true);

  // デバッグ・自動テスト用に公開
  global.ArduinoBasicApp = {
    engine,
    host,
    oled,
    eeprom,
    bootMachine,
    handleRunOrResume,
    handleStep,
    setDebugPanelVisible,
    isDebugVisible: () => debugVisible
  };
})(window);

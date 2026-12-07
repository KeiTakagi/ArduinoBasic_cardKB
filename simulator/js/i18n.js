/**
 * i18n.js
 * ArduinoBASIC Web Simulator & Debugger 多言語対応モジュール
 * 対応言語: 日本語 (ja: デフォルト) / English (en) / 简体中文 (zh) / 한국어 (ko)
 */
(function (global) {
  'use strict';

  const STORAGE_KEY_LANG = 'arduinobasic_sim_lang_v1';
  const SUPPORTED_LANGS = ['ja', 'en', 'zh', 'ko'];
  let currentLang = 'ja'; // デフォルトは必ず日本語

  try {
    const saved = localStorage.getItem(STORAGE_KEY_LANG);
    if (saved && SUPPORTED_LANGS.includes(saved)) {
      currentLang = saved;
    }
  } catch (_) { /* ignore */ }

  // =========================================================================
  // 1. 静的 DOM テキスト・属性の翻訳辞書 (日本語原文 -> { en, zh, ko })
  // =========================================================================
  const STATIC_MAP = {
    'BASIC プログラムファイルをドロップしてインポート': {
      en: 'Drop a BASIC program file to import',
      zh: '拖放 BASIC 程序文件以导入',
      ko: 'BASIC 프로그램 파일을 드롭하여 가져오기'
    },
    '文字コード (UTF-8 / Shift_JIS / EUC-JP / UTF-16) と改行コード (CRLF / LF / CR) を自動判別します': {
      en: 'Auto-detects character encoding (UTF-8 / Shift_JIS / EUC-JP / UTF-16) and line endings (CRLF / LF / CR)',
      zh: '自动识别字符编码 (UTF-8 / Shift_JIS / EUC-JP / UTF-16) 与换行符 (CRLF / LF / CR)',
      ko: '문자 인코딩(UTF-8 / Shift_JIS / EUC-JP / UTF-16)과 줄바꿈(CRLF / LF / CR)을 자동 판별합니다'
    },
    '表示言語を切り替え': {
      en: 'Switch display language',
      zh: '切换显示语言',
      ko: '표시 언어 전환'
    },
    '表示言語': {
      en: 'Display language',
      zh: '显示语言',
      ko: '표시 언어'
    },
    'OLED画面:': {
      en: 'OLED:',
      zh: 'OLED屏幕:',
      ko: 'OLED 화면:'
    },
    'OLED 128×32 (21桁×4行)': {
      en: 'OLED 128×32 (21×4 chars)',
      zh: 'OLED 128×32 (21列×4行)',
      ko: 'OLED 128×32 (21자×4행)'
    },
    'OLED 128×64 (21桁×8行)': {
      en: 'OLED 128×64 (21×8 chars)',
      zh: 'OLED 128×64 (21列×8行)',
      ko: 'OLED 128×64 (21자×8행)'
    },
    'サンプル:': {
      en: 'Samples:',
      zh: '示例:',
      ko: '샘플:'
    },
    '-- サンプルを選択 --': {
      en: '-- Select Sample --',
      zh: '-- 选择示例程序 --',
      ko: '-- 샘플 선택 --'
    },
    '📂 インポート': {
      en: '📂 Import',
      zh: '📂 导入',
      ko: '📂 가져오기'
    },
    '📝 テキスト編集': {
      en: '📝 Edit Text',
      zh: '📝 文本编辑',
      ko: '📝 텍스트 편집'
    },
    '👾 キャラ作成': {
      en: '👾 Sprite Editor',
      zh: '👾 角色制作',
      ko: '👾 캐릭터 제작'
    },
    '💾 エクスポート': {
      en: '💾 Export',
      zh: '💾 导出',
      ko: '💾 내보내기'
    },
    '📋 コピー': {
      en: '📋 Copy',
      zh: '📋 复制',
      ko: '📋 복사'
    },
    '📖 言語仕様': {
      en: '📖 BASIC Spec',
      zh: '📖 语言规范',
      ko: '📖 언어 사양'
    },
    'エラー詳細': {
      en: 'Error Details',
      zh: '错误详情',
      ko: '오류 상세'
    },
    '閉じる': {
      en: 'Close',
      zh: '关闭',
      ko: '닫기'
    },
    '色:': {
      en: 'Color:',
      zh: '颜色:',
      ko: '색상:'
    },
    'シアンブルー': {
      en: 'Cyan Blue',
      zh: '青蓝色',
      ko: '시안 블루'
    },
    'ホワイト': {
      en: 'White',
      zh: '白色',
      ko: '화이트'
    },
    '2色 (黄/青)': {
      en: 'Dual (Yellow/Blue)',
      zh: '双色 (黄/蓝)',
      ko: '2색 (노랑/파랑)'
    },
    'アンバー': {
      en: 'Amber',
      zh: '琥珀色',
      ko: '앰버'
    },
    '倍率:': {
      en: 'Scale:',
      zh: '倍率:',
      ko: '배율:'
    },
    'ドット枠': {
      en: 'Pixel Grid',
      zh: '像素网格',
      ko: '도트 격자'
    },
    '🔊 音': {
      en: '🔊 Sound',
      zh: '🔊 声音',
      ko: '🔊 소리'
    },
    'PC入力対応 (`↑↓`:行呼出 / `←→ Home End Del`:行編集 / `ESC`:消去・中断)': {
      en: 'PC Keyboard (`↑↓`:Recall line / `←→ Home End Del`:Edit / `ESC`:Clear/Break)',
      zh: '支持PC键盘 (`↑↓`:调出行 / `←→ Home End Del`:行编辑 / `ESC`:清除·中断)',
      ko: 'PC 키보드 지원 (`↑↓`:행 호출 / `←→ Home End Del`:편집 / `ESC`:지우기·중단)'
    },
    '↻ 本体リセット': {
      en: '↻ Hard Reset',
      zh: '↻ 硬件复位',
      ko: '↻ 본체 리셋'
    },
    '▶ 実行': {
      en: '▶ Run',
      zh: '▶ 运行',
      ko: '▶ 실행'
    },
    '⏹ 停止': {
      en: '⏹ Stop',
      zh: '⏹ 停止',
      ko: '⏹ 정지'
    },
    '送信:': {
      en: 'Quick:',
      zh: '快捷:',
      ko: '전송:'
    },
    '※PCのキーボードでもそのまま全記号・大文字小文字を入力できます': {
      en: '* You can also type all symbols & upper/lowercase directly from your PC keyboard',
      zh: '※也可直接使用电脑键盘输入所有符号及大小写字母',
      ko: '※PC 키보드로도 모든 기호 및 대소문자를 직접 입력할 수 있습니다'
    },
    '⏸ 一時停止': {
      en: '⏸ Pause',
      zh: '⏸ 暂停',
      ko: '⏸ 일시정지'
    },
    '⏭ 1文Step': {
      en: '⏭ Step Stmt',
      zh: '⏭ 单句步进',
      ko: '⏭ 1문장 Step'
    },
    '⤵ 1行Step': {
      en: '⤵ Step Line',
      zh: '⤵ 单行步进',
      ko: '⤵ 1행 Step'
    },
    '⏩ PAUSE待機スキップ': {
      en: '⏩ Skip PAUSE',
      zh: '⏩ 跳过PAUSE等待',
      ko: '⏩ PAUSE 대기 건너뛰기'
    },
    '⏎ キー待ち送り': {
      en: '⏎ Advance Key Wait',
      zh: '⏎ 跳过按键等待',
      ko: '⏎ 키 대기 넘기기'
    },
    '実行速度:': {
      en: 'Speed:',
      zh: '运行速度:',
      ko: '실행 속도:'
    },
    '最高速 (Turbo)': {
      en: 'Max Speed (Turbo)',
      zh: '最高速 (Turbo)',
      ko: '최고속 (Turbo)'
    },
    '実機相当 (8MHz近似)': {
      en: 'Real Hardware (~8MHz)',
      zh: '实机速度 (~8MHz)',
      ko: '실기 속도 (~8MHz)'
    },
    'スロー (20文/秒)': {
      en: 'Slow (20 stmt/s)',
      zh: '慢速 (20句/秒)',
      ko: '저속 (20문장/초)'
    },
    'スロー (5文/秒)': {
      en: 'Slow (5 stmt/s)',
      zh: '慢速 (5句/秒)',
      ko: '저속 (5문장/초)'
    },
    '超スロー (1.2文/秒)': {
      en: 'Ultra Slow (1.2 stmt/s)',
      zh: '超慢速 (1.2句/秒)',
      ko: '초저속 (1.2문장/초)'
    },
    'BASIC プログラム & ブレークポイント': {
      en: 'BASIC Program & Breakpoints',
      zh: 'BASIC 程序与断点',
      ko: 'BASIC 프로그램 & 중단점'
    },
    '左端(●): BP切替 / コードクリック: 下欄へ引用編集 / 条件: 条件式設定': {
      en: 'Left(●): Toggle BP / Click code: Edit below / Cond: Set condition',
      zh: '左侧(●): 切换断点 / 点击代码: 引用到下方编辑 / 条件: 设置条件',
      ko: '왼쪽(●): BP 전환 / 코드 클릭: 아래 입력창으로 인용 / 조건: 조건식 설정'
    },
    'BP全解除': {
      en: 'Clear BPs',
      zh: '清除全部断点',
      ko: 'BP 전체 해제'
    },
    '送信': {
      en: 'Send',
      zh: '发送',
      ko: '전송'
    },
    '変数・配列 Watch': {
      en: 'Variables & Arrays',
      zh: '变量与数组监视',
      ko: '변수·배열 Watch'
    },
    'スタック・FORループ': {
      en: 'Stacks & FOR Loops',
      zh: '堆栈与 FOR 循环',
      ko: '스택·FOR 루프'
    },
    'メモリ 1280B マップ': {
      en: '1280B Memory Map',
      zh: '1280B 内存映射',
      ko: '메모리 1280B 맵'
    },
    '式評価・GPIO・トレース': {
      en: 'Watch, GPIO & Trace',
      zh: '表达式·GPIO·跟踪',
      ko: '식 평가·GPIO·트레이스'
    },
    'P-CODE 数値スロット変数 (最大63個 / 値をダブルクリックまたは編集ボタンで変更可)': {
      en: 'P-CODE Numeric Slot Variables (Max 63 / Click Edit to modify live)',
      zh: 'P-CODE 数值槽变量 (最多63个 / 点击修改按钮可实时更改)',
      ko: 'P-CODE 수치 슬롯 변수 (최대 63개 / 값 변경 버튼으로 실시간 수정)'
    },
    '動的変数・文字列・多次元配列 (DIM)': {
      en: 'Dynamic Variables, Strings & Multi-dim Arrays (DIM)',
      zh: '动态变量·字符串·多维数组 (DIM)',
      ko: '동적 변수·문자열·다차원 배열 (DIM)'
    },
    'アクティブ FOR〜NEXT ループ制御フレーム': {
      en: 'Active FOR–NEXT Loop Control Frames',
      zh: '活动 FOR〜NEXT 循环控制帧',
      ko: '활성 FOR~NEXT 루프 제어 프레임'
    },
    'GOSUB コールスタック & CONT 再開位置': {
      en: 'GOSUB Call Stack & CONT Resume Point',
      zh: 'GOSUB 调用栈与 CONT 恢复位置',
      ko: 'GOSUB 콜 스택 & CONT 재개 위치'
    },
    'mem[0..1407] 16進ダンプ (色分け対応: P-CODE 変数スロット 0x80|slot・行オフセット分岐も可視化)': {
      en: 'mem[0..1279] Hex Dump (Color-coded: P-CODE var slots 0x80|slot & line-offset jumps)',
      zh: 'mem[0..1279] 十六进制转储 (彩色区分: 可视化 P-CODE 变量槽与行偏移跳转)',
      ko: 'mem[0..1279] 16진수 덤프 (색상 구분: P-CODE 변수 슬롯 및 행 오프셋 분기 시각화)'
    },
    '空き領域の中間行を省略表示': {
      en: 'Collapse middle free-memory rows',
      zh: '折叠中间空闲内存行',
      ko: '빈 메모리 중간 행 생략 표시'
    },
    '内蔵 EEPROM (1,024 B / 上限 1,021 B)': {
      en: 'Internal EEPROM (1,024 B / Max 1,021 B)',
      zh: '内置 EEPROM (1,024 B / 上限 1,021 B)',
      ko: '내장 EEPROM (1,024 B / 상한 1,021 B)'
    },
    '`SAVE` / `SAVE+` (起動時自動実行) / `LOAD` が使用する ATmega328P 内蔵領域です。': {
      en: 'ATmega328P internal storage used by `SAVE` / `SAVE+` (autorun on boot) / `LOAD`.',
      zh: '由 `SAVE` / `SAVE+` (开机自动运行) / `LOAD` 使用的 ATmega328P 内置存储区。',
      ko: '`SAVE` / `SAVE+` (부팅 시 자동 실행) / `LOAD`가 사용하는 ATmega328P 내장 영역입니다.'
    },
    'SAVE (保存)': {
      en: 'SAVE',
      zh: 'SAVE (保存)',
      ko: 'SAVE (저장)'
    },
    'SAVE+ (自動実行付)': {
      en: 'SAVE+ (Autorun)',
      zh: 'SAVE+ (开机自启)',
      ko: 'SAVE+ (자동실행)'
    },
    'LOAD (読込)': {
      en: 'LOAD',
      zh: 'LOAD (读取)',
      ko: 'LOAD (불러오기)'
    },
    '.eep書出 (HEX)': {
      en: 'Export .eep (HEX)',
      zh: '导出 .eep (HEX)',
      ko: '.eep 내보내기 (HEX)'
    },
    '.bin書出': {
      en: 'Export .bin',
      zh: '导出 .bin',
      ko: '.bin 내보내기'
    },
    '.eep/.bin読込': {
      en: 'Import .eep/.bin',
      zh: '导入 .eep/.bin',
      ko: '.eep/.bin 불러오기'
    },
    '消去': {
      en: 'Clear',
      zh: '清除',
      ko: '지우기'
    },
    '🔌 USBasp 実機書込コマンド (`-D` 本体消去防止付)': {
      en: '🔌 USBasp Flash Command (with `-D` firmware protection)',
      zh: '🔌 USBasp 实机烧录命令 (含 `-D` 防止擦除固件)',
      ko: '🔌 USBasp 실기 쓰기 명령어 (`-D` 펌웨어 보호 포함)'
    },
    'EEPROMのみ書込 (.eep / 推奨)': {
      en: 'Write EEPROM only (.eep / Recommended)',
      zh: '仅写入 EEPROM (.eep / 推荐)',
      ko: 'EEPROM만 쓰기 (.eep / 권장)'
    },
    'EEPROMのみ書込 (.bin / Raw)': {
      en: 'Write EEPROM only (.bin / Raw)',
      zh: '仅写入 EEPROM (.bin / Raw)',
      ko: 'EEPROM만 쓰기 (.bin / Raw)'
    },
    '本体(.hex)+EEPROM(.eep)同時書込': {
      en: 'Write Firmware (.hex) + EEPROM (.eep)',
      zh: '同时写入固件(.hex)+EEPROM(.eep)',
      ko: '본체(.hex)+EEPROM(.eep) 동시 쓰기'
    },
    '実機EEPROM吸出 (backup_1kb.eep)': {
      en: 'Read EEPROM from device (backup_1kb.eep)',
      zh: '从实机读取 EEPROM (backup_1kb.eep)',
      ko: '실기 EEPROM 추출 (backup_1kb.eep)'
    },
    '外付け I2C EEPROM 24LC256 (32,768 B)': {
      en: 'External I2C EEPROM 24LC256 (32,768 B)',
      zh: '外置 I2C EEPROM 24LC256 (32,768 B)',
      ko: '외장 I2C EEPROM 24LC256 (32,768 B)'
    },
    '接続有効': {
      en: 'Connected',
      zh: '启用连接',
      ko: '연결 활성'
    },
    'SAVE "名前"': {
      en: 'SAVE "name"',
      zh: 'SAVE "名称"',
      ko: 'SAVE "이름"'
    },
    '🎮 全25本登録': {
      en: '🎮 Load All 25 Programs',
      zh: '🎮 载入全部25款程序',
      ko: '🎮 전체 25종 등록'
    },
    '⚡ 24LC256書込スケッチ(.ino)': {
      en: '⚡ 24LC256 Loader Sketch (.ino)',
      zh: '⚡ 导出24LC256烧录程序(.ino)',
      ko: '⚡ 24LC256 쓰기 스케치(.ino)'
    },
    '.eep書出': {
      en: 'Export .eep',
      zh: '导出 .eep',
      ko: '.eep 내보내기'
    },
    '全フォーマット': {
      en: 'Format All',
      zh: '全部格式化',
      ko: '전체 포맷'
    },
    'カスタム Watch 式評価 (副作用なしで現在の変数・関数式を計算)': {
      en: 'Custom Watch Expressions (Side-effect-free live evaluation)',
      zh: '自定义监视表达式 (无副作用实时计算变量与函数)',
      ko: '사용자 지정 Watch 식 평가 (부작용 없이 현재 변수·함수 계산)'
    },
    '追加': {
      en: 'Add',
      zh: '添加',
      ko: '추가'
    },
    '仮想 GPIO パネル (`PIN` / `PINMODE` / `PINREAD` / `ANALOGRD`)': {
      en: 'Virtual GPIO Panel (`PIN` / `PINMODE` / `PINREAD` / `ANALOGRD`)',
      zh: '虚拟 GPIO 面板 (`PIN` / `PINMODE` / `PINREAD` / `ANALOGRD`)',
      ko: '가상 GPIO 패널 (`PIN` / `PINMODE` / `PINREAD` / `ANALOGRD`)'
    },
    'GPIO命令を有効化 (`#define GPIO 1`)': {
      en: 'Enable GPIO commands (`#define GPIO 1`)',
      zh: '启用 GPIO 命令 (`#define GPIO 1`)',
      ko: 'GPIO 명령 활성화 (`#define GPIO 1`)'
    },
    '実行トレースログ (直近 200 件)': {
      en: 'Execution Trace Log (Last 200 entries)',
      zh: '执行跟踪日志 (最近 200 条)',
      ko: '실행 트레이스 로그 (최근 200건)'
    },
    '記録ON': {
      en: 'Record',
      zh: '开启记录',
      ko: '기록 ON'
    },
    'クリア': {
      en: 'Clear',
      zh: '清空',
      ko: '지우기'
    },
    'トレース記録を ON にすると、実行された行番号とブレークポイント履歴を表示します。': {
      en: 'Turn ON trace recording to log executed line numbers and breakpoint hits.',
      zh: '开启跟踪记录后，将显示已执行的行号与断点命中历史。',
      ko: '트레이스 기록을 켜면 실행된 행 번호와 중단점 이력을 표시합니다.'
    },
    'BASIC プログラム テキスト一括編集': {
      en: 'Bulk Edit BASIC Program Text',
      zh: 'BASIC 程序文本批量编辑',
      ko: 'BASIC 프로그램 텍스트 일괄 편집'
    },
    '行番号付きの BASIC プログラムを直接編集・貼り付けできます。改行コード（CRLF / LF / CR）は自動判別されます。': {
      en: 'Edit or paste numbered BASIC lines directly. Line endings (CRLF / LF / CR) are normalized automatically.',
      zh: '可直接编辑或粘贴带行号的 BASIC 程序。自动识别换行符 (CRLF / LF / CR)。',
      ko: '행 번호가 있는 BASIC 프로그램을 직접 편집·붙여넣기 할 수 있습니다. 줄바꿈(CRLF / LF / CR)은 자동 판별됩니다.'
    },
    '既存のプログラムをクリア (NEW) してから反映': {
      en: 'Clear existing program (NEW) before applying',
      zh: '应用前清空现有程序 (NEW)',
      ko: '기존 프로그램을 지우고(NEW) 반영'
    },
    '実機互換の1行長上限 (255B) を厳密チェック': {
      en: 'Strictly check hardware per-line byte limit (255B)',
      zh: '严格检查实机单行字节上限 (255B)',
      ko: '실기 호환 1행 바이트 상한(255B) 엄격 검사'
    },
    'キャンセル': {
      en: 'Cancel',
      zh: '取消',
      ko: '취소'
    },
    'メモリへ反映 (インポート)': {
      en: 'Apply to Memory (Import)',
      zh: '写入内存 (导入)',
      ko: '메모리에 반영 (가져오기)'
    },
    'テキストファイルへエクスポート': {
      en: 'Export to Text File',
      zh: '导出为文本文件',
      ko: '텍스트 파일로 내보내기'
    },
    'ファイル名:': {
      en: 'File Name:',
      zh: '文件名:',
      ko: '파일 이름:'
    },
    '文字コード:': {
      en: 'Encoding:',
      zh: '字符编码:',
      ko: '문자 인코딩:'
    },
    'UTF-8 (BOMなし) - 標準': {
      en: 'UTF-8 (No BOM) - Standard',
      zh: 'UTF-8 (无 BOM) - 标准',
      ko: 'UTF-8 (BOM 없음) - 표준'
    },
    'UTF-8 (BOM付き) - Excel/旧メモ帳互換': {
      en: 'UTF-8 (With BOM) - Legacy Notepad compatible',
      zh: 'UTF-8 (带 BOM) - 兼容旧版记事本',
      ko: 'UTF-8 (BOM 포함) - 구형 메모장 호환'
    },
    '改行コード (インポート時に自動追従):': {
      en: 'Line Ending (Follows imported file):',
      zh: '换行符 (导入时自动匹配):',
      ko: '줄바꿈 코드 (가져오기 시 자동 맞춤):'
    },
    'LF (\\n) - 標準': {
      en: 'LF (\\n) - Standard',
      zh: 'LF (\\n) - 标准',
      ko: 'LF (\\n) - 표준'
    },
    'CRLF (\\r\\n) - Windows向け': {
      en: 'CRLF (\\r\\n) - Windows',
      zh: 'CRLF (\\r\\n) - Windows',
      ko: 'CRLF (\\r\\n) - Windows용'
    },
    'CR (\\r) - レトロ環境向け': {
      en: 'CR (\\r) - Retro systems',
      zh: 'CR (\\r) - 复古系统',
      ko: 'CR (\\r) - 레트로 환경용'
    },
    '💾 ダウンロード保存': {
      en: '💾 Download File',
      zh: '💾 下载保存',
      ko: '💾 다운로드 저장'
    },
    'ブレークポイント条件設定': {
      en: 'Breakpoint Condition',
      zh: '断点条件设置',
      ko: '중단점 조건 설정'
    },
    '指定した BASIC 条件式が真（0以外）のときだけ該当行で一時停止します。空欄にすると無条件で停止します。': {
      en: 'Pauses at this line only when the BASIC expression evaluates to true (non-zero). Leave blank for an unconditional breakpoint.',
      zh: '仅当指定的 BASIC 条件表达式为真（非0）时在该行暂停。留空则无条件暂停。',
      ko: '지정한 BASIC 조건식이 참(0 이외)일 때만 해당 행에서 일시정지합니다. 비워두면 무조건 정지합니다.'
    },
    '削除': {
      en: 'Remove',
      zh: '删除',
      ko: '삭제'
    },
    '保存': {
      en: 'Save',
      zh: '保存',
      ko: '저장'
    },
    'インポート診断レポート': {
      en: 'Import Diagnostic Report',
      zh: '导入诊断报告',
      ko: '가져오기 진단 리포트'
    },
    '📖 ArduinoBASIC (CardKB + OLED 版) 言語仕様リファレンス': {
      en: '📖 ArduinoBASIC (CardKB + OLED) Language Reference',
      zh: '📖 ArduinoBASIC (CardKB + OLED 版) 语言规范参考',
      ko: '📖 ArduinoBASIC (CardKB + OLED 버전) 언어 사양 레퍼런스'
    },
    'すべて': {
      en: 'All',
      zh: '全部',
      ko: '전체'
    },
    '基本・型': {
      en: 'Core & Types',
      zh: '基础与类型',
      ko: '기본·타입'
    },
    '制御・変数': {
      en: 'Control & Vars',
      zh: '控制与变量',
      ko: '제어·변수'
    },
    '画面・EEPROM': {
      en: 'OLED & EEPROM',
      zh: '屏幕与EEPROM',
      ko: '화면·EEPROM'
    },
    '演算・関数': {
      en: 'Ops & Functions',
      zh: '运算与函数',
      ko: '연산·함수'
    },
    '操作・エラー': {
      en: 'Keys & Errors',
      zh: '按键与错误',
      ko: '조작·오류'
    },
    '※コード例をクリックすると、1行入力欄へコピーしてすぐ試せます': {
      en: '* Click any code example to copy it into the single-line input bar',
      zh: '※点击代码示例即可复制到单行输入框中立即试用',
      ko: '※코드 예제를 클릭하면 1행 입력창으로 복사되어 바로 테스트할 수 있습니다'
    },
    '👾 キャラクターエディター（6×8 ドット / IMG コマンド用）': {
      en: '👾 Sprite Editor (6×8 Pixels / for IMG Command)',
      zh: '👾 角色像素编辑器（6×8 点阵 / 用于 IMG 命令）',
      ko: '👾 캐릭터 에디터 (6×8 도트 / IMG 명령용)'
    },
    'クリック / ドラッグで描画（6列 × 8行）': {
      en: 'Click or drag to draw (6 cols × 8 rows)',
      zh: '点击或拖动绘制（6列 × 8行）',
      ko: '클릭 / 드래그하여 그리기 (6열 × 8행)'
    },
    'プレビュー': {
      en: 'Preview',
      zh: '预览',
      ko: '미리보기'
    },
    'サンプル読込:': {
      en: 'Load Preset:',
      zh: '加载预设:',
      ko: '프리셋 불러오기:'
    },
    '-- 選択 --': {
      en: '-- Select --',
      zh: '-- 选择 --',
      ko: '-- 선택 --'
    },
    'ブロック (丸)': {
      en: 'Round Block',
      zh: '圆角方块',
      ko: '블록 (원형)'
    },
    'インベーダー風': {
      en: 'Invader',
      zh: '太空侵略者',
      ko: '인베이더'
    },
    'ハート': {
      en: 'Heart',
      zh: '爱心',
      ko: '하트'
    },
    'スマイル': {
      en: 'Smile',
      zh: '笑脸',
      ko: '스마일'
    },
    '矢印': {
      en: 'Arrow',
      zh: '箭头',
      ko: '화살표'
    },
    '斜線 (README例)': {
      en: 'Diagonal (README)',
      zh: '斜线 (README示例)',
      ko: '대각선 (README 예)'
    },
    '編集ツール / 1ドット移動': {
      en: 'Edit Tools / Nudge 1px',
      zh: '编辑工具 / 移动1像素',
      ko: '편집 도구 / 1도트 이동'
    },
    '白黒反転': {
      en: 'Invert',
      zh: '反色',
      ko: '흑백 반전'
    },
    '左右反転': {
      en: 'Flip H',
      zh: '水平翻转',
      ko: '좌우 반전'
    },
    '上下反転': {
      en: 'Flip V',
      zh: '垂直翻转',
      ko: '상하 반전'
    },
    '← 左': {
      en: '← Left',
      zh: '← 左移',
      ko: '← 왼쪽'
    },
    '↑ 上': {
      en: '↑ Up',
      zh: '↑ 上移',
      ko: '↑ 위'
    },
    '↓ 下': {
      en: '↓ Down',
      zh: '↓ 下移',
      ko: '↓ 아래'
    },
    '→ 右': {
      en: '→ Right',
      zh: '→ 右移',
      ko: '→ 오른쪽'
    },
    '16進コード (12桁・2桁で縦1列):': {
      en: 'Hex Code (12 hex digits = 6 vertical cols):',
      zh: '十六进制代码 (12位·每2位代表竖排1列):',
      ko: '16진수 코드 (12자리·2자리당 세로 1열):'
    },
    'コマンド:': {
      en: 'Command:',
      zh: '命令:',
      ko: '명령어:'
    },
    '📺 OLEDにテスト描画': {
      en: '📺 Test on OLED',
      zh: '📺 在OLED上测试绘制',
      ko: '📺 OLED에 테스트 출력'
    },
    '📋 コマンドコピー': {
      en: '📋 Copy Command',
      zh: '📋 复制命令',
      ko: '📋 명령어 복사'
    },
    '📝 入力欄へセット': {
      en: '📝 Send to Input Bar',
      zh: '📝 填入输入框',
      ko: '📝 입력창에 넣기'
    },
    'OLED ディスプレイの解像度を切り替え': {
      en: 'Switch OLED display resolution',
      zh: '切换 OLED 显示屏分辨率',
      ko: 'OLED 디스플레이 해상도 전환'
    },
    'テキストファイル (.bas / .txt) をインポート (文字コード・改行自動判定)': {
      en: 'Import text file (.bas / .txt) with auto encoding & EOL detection',
      zh: '导入文本文件 (.bas / .txt)，自动识别编码与换行符',
      ko: '텍스트 파일(.bas / .txt) 가져오기 (인코딩·줄바꿈 자동 판별)'
    },
    'テキストエディタでプログラムを一括編集・貼り付け': {
      en: 'Bulk edit or paste BASIC program in text editor',
      zh: '在文本编辑器中批量编辑或粘贴程序',
      ko: '텍스트 에디터에서 프로그램 일괄 편집·붙여넣기'
    },
    'IMG コマンド用の 6×8 ドットキャラクターを作成': {
      en: 'Create 6×8 pixel sprites for IMG command',
      zh: '制作用于 IMG 命令的 6×8 像素角色',
      ko: 'IMG 명령용 6×8 도트 캐릭터 제작'
    },
    '現在のプログラムをテキストファイル (.bas) として保存': {
      en: 'Save current program as a text file (.bas)',
      zh: '将当前程序保存为文本文件 (.bas)',
      ko: '현재 프로그램을 텍스트 파일(.bas)로 저장'
    },
    '現在の LIST をクリップボードへコピー': {
      en: 'Copy current LIST output to clipboard',
      zh: '复制当前程序 LIST 到剪贴板',
      ko: '현재 LIST를 클립보드에 복사'
    },
    'ArduinoBASIC 言語仕様リファレンスを表示 (F1)': {
      en: 'Open ArduinoBASIC Language Reference (F1)',
      zh: '查看 ArduinoBASIC 语言规范参考 (F1)',
      ko: 'ArduinoBASIC 언어 사양 레퍼런스 보기 (F1)'
    },
    'デバッグパネルの表示 / 非表示を切り替え (F9)': {
      en: 'Show / hide debugger panel (F9)',
      zh: '显示 / 隐藏调试面板 (F9)',
      ko: '디버그 패널 표시 / 숨기기 전환 (F9)'
    },
    'ハードウェア模擬パネル': {
      en: 'Hardware Simulation Panel',
      zh: '硬件模拟面板',
      ko: '하드웨어 시뮬레이션 패널'
    },
    'CardKB WS2812 フルカラー LED (Shift:赤 / Sym:緑 / Fn:青)': {
      en: 'CardKB WS2812 RGB LED (Shift:Red / Sym:Green / Fn:Blue)',
      zh: 'CardKB WS2812 全彩 LED (Shift:红 / Sym:绿 / Fn:蓝)',
      ko: 'CardKB WS2812 풀컬러 LED (Shift:적 / Sym:녹 / Fn:청)'
    },
    'OLED 発光色': {
      en: 'OLED phosphor color',
      zh: 'OLED 发光颜色',
      ko: 'OLED 발광 색상'
    },
    '画面拡大倍率': {
      en: 'Display zoom scale',
      zh: '画面缩放倍率',
      ko: '화면 확대 배율'
    },
    'ドットマトリクスのグリッド線を表示': {
      en: 'Show dot-matrix pixel grid',
      zh: '显示点阵像素网格线',
      ko: '도트 매트릭스 격자선 표시'
    },
    'ピエゾブザー音 (キークリック・起動音)': {
      en: 'Piezo buzzer sound (key click & startup tone)',
      zh: '压电蜂鸣器音效 (按键音与开机音)',
      ko: '피에조 부저음 (키 클릭·시작음)'
    },
    'クリックしてPCキーボードから直接タイピング可能': {
      en: 'Click here to type directly from your PC keyboard',
      zh: '点击此处可直接使用电脑键盘输入',
      ko: '클릭하여 PC 키보드로 직접 타이핑 가능'
    },
    '実機電源入れ直し相当のリセット (EEPROMの自動実行も判定)': {
      en: 'Cold power-cycle reset (also checks internal EEPROM autorun)',
      zh: '相当于实机重新上电复位 (同时检测 EEPROM 自动运行)',
      ko: '실기 전원 재투입 리셋 (내장 EEPROM 자동 실행도 판별)'
    },
    'プログラムを実行 / 再開 (F5)': {
      en: 'Run / Resume program (F5)',
      zh: '运行 / 继续程序 (F5)',
      ko: '프로그램 실행 / 재개 (F5)'
    },
    'プログラムを停止 (ESC)': {
      en: 'Stop program (ESC)',
      zh: '停止程序 (ESC)',
      ko: '프로그램 정지 (ESC)'
    },
    'CardKB キーマトリクス': {
      en: 'CardKB Key Matrix',
      zh: 'CardKB 按键矩阵',
      ko: 'CardKB 키 매트릭스'
    },
    'デバッグおよびステップ実行パネル': {
      en: 'Debugger & Step Execution Panel',
      zh: '调试与单步执行面板',
      ko: '디버그 및 스텝 실행 패널'
    },
    '実行 / 再開 (F5)': {
      en: 'Run / Resume (F5)',
      zh: '运行 / 继续 (F5)',
      ko: '실행 / 재개 (F5)'
    },
    '一時停止 (F6)': {
      en: 'Pause execution (F6)',
      zh: '暂停执行 (F6)',
      ko: '일시정지 (F6)'
    },
    '実行中断 / ESC送信': {
      en: 'Break execution / Send ESC',
      zh: '中断执行 / 发送 ESC',
      ko: '실행 중단 / ESC 전송'
    },
    'マルチステートメント(:)も1文ずつ実行 (F10)': {
      en: 'Execute one statement at a time, including : separators (F10)',
      zh: '逐句单步执行，包含冒号(:)多语句 (F10)',
      ko: '멀티 스테이트먼트(:)도 1문장씩 실행 (F10)'
    },
    '次の行番号へ進むまで実行 (F11)': {
      en: 'Execute until advancing to the next line number (F11)',
      zh: '执行至进入下一行号为止 (F11)',
      ko: '다음 행 번호로 넘어갈 때까지 실행 (F11)'
    },
    'GOSUB サブルーチンを一気に通過して次の文で停止 (Shift+F10)': {
      en: 'Step over GOSUB subroutine and pause at next statement (Shift+F10)',
      zh: '跨过 GOSUB 子程序并在下一句暂停 (Shift+F10)',
      ko: 'GOSUB 서브루틴을 건너뛰고 다음 문장에서 정지 (Shift+F10)'
    },
    '現在の GOSUB から RETURN するまで実行 (Shift+F11)': {
      en: 'Run until RETURN from current GOSUB subroutine (Shift+F11)',
      zh: '执行至从当前 GOSUB 子程序 RETURN 为止 (Shift+F11)',
      ko: '현재 GOSUB에서 RETURN할 때까지 실행 (Shift+F11)'
    },
    'プログラムリスト': {
      en: 'Program Listing',
      zh: '程序列表',
      ko: '프로그램 리스트'
    },
    'BASIC 行またはコマンドを入力して Enter (例: 10 PRINT "HELLO" / LIST / RUN)': {
      en: 'Enter a BASIC line or command and press Enter (e.g. 10 PRINT "HELLO" / LIST / RUN)',
      zh: '输入 BASIC 程序行或命令并按 Enter (例: 10 PRINT "HELLO" / LIST / RUN)',
      ko: 'BASIC 행 또는 명령어를 입력하고 Enter (예: 10 PRINT "HELLO" / LIST / RUN)'
    },
    'デバッグ詳細タブ': {
      en: 'Debugger Inspector Tabs',
      zh: '调试详情标签页',
      ko: '디버그 상세 탭'
    },
    'mem[0..1407] の領域配分': {
      en: 'Memory allocation of mem[0..1279]',
      zh: 'mem[0..1279] 内存区域分配',
      ko: 'mem[0..1279] 영역 배분'
    },
    'avrdude / avrdude-GUI 対応の Intel HEX (.eep) 形式で保存': {
      en: 'Export as Intel HEX (.eep) compatible with avrdude / avrdude-GUI',
      zh: '导出为兼容 avrdude / avrdude-GUI 的 Intel HEX (.eep) 格式',
      ko: 'avrdude / avrdude-GUI 호환 Intel HEX (.eep) 형식으로 저장'
    },
    '1KB 生バイナリイメージ保存': {
      en: 'Export 1KB raw binary image (.bin)',
      zh: '保存 1KB 原始二进制镜像 (.bin)',
      ko: '1KB 원시 바이너리 이미지 저장'
    },
    '.eep (Intel HEX) または .bin (生バイナリ) を自動判別して読込': {
      en: 'Import .eep (Intel HEX) or .bin (raw binary) with auto-detection',
      zh: '自动识别并导入 .eep (Intel HEX) 或 .bin (原始二进制)',
      ko: '.eep (Intel HEX) 또는 .bin (원시 바이너리) 자동 판별 불러오기'
    },
    'USBasp コマンド種別': {
      en: 'USBasp command preset',
      zh: 'USBasp 命令类型',
      ko: 'USBasp 명령어 종류'
    },
    'コマンドをクリップボードにコピー': {
      en: 'Copy command to clipboard',
      zh: '复制命令到剪贴板',
      ko: '명령어를 클립보드에 복사'
    },
    'ファイル名(最大8文字)': {
      en: 'Name (max 8 chars)',
      zh: '文件名(最多8字符)',
      ko: '파일명(최대 8자)'
    },
    '収録ミニゲーム＆マンデルブロー全25本を小文字ファイル名で外付けEEPROMへ一括セット': {
      en: 'Load all 25 built-in mini-games & Mandelbrot programs into external EEPROM with lowercase names',
      zh: '将全部25款内置小游戏与曼德勃罗程序以小写文件名批量写入外置 EEPROM',
      ko: '수록된 미니게임·만델브로트 25종을 소문자 파일명으로 외장 EEPROM에 일괄 등록'
    },
    '現在の外付けEEPROM内容を実機24LC256へ一括書き込みするArduinoスケッチ(.ino)を出力': {
      en: 'Export an Arduino sketch (.ino) to flash current external EEPROM data onto real 24LC256',
      zh: '导出可将当前外置 EEPROM 内容批量烧录至实机 24LC256 的 Arduino 程序 (.ino)',
      ko: '현재 외장 EEPROM 내용을 실기 24LC256에 일괄 기록하는 Arduino 스케치(.ino) 출력'
    },
    'avrdude互換 Intel HEX (.eep) 保存': {
      en: 'Export Intel HEX (.eep) image',
      zh: '导出 avrdude 兼容 Intel HEX (.eep)',
      ko: 'avrdude 호환 Intel HEX (.eep) 저장'
    },
    '32KB 生バイナリイメージ保存': {
      en: 'Export 32KB raw binary image (.bin)',
      zh: '保存 32KB 原始二进制镜像 (.bin)',
      ko: '32KB 원시 바이너리 이미지 저장'
    },
    '例: A * 2 + 1 / LEFT$(A$, 3) / SIN(R)': {
      en: 'e.g. A * 2 + 1 / LEFT$(A$, 3) / SIN(R)',
      zh: '例: A * 2 + 1 / LEFT$(A$, 3) / SIN(R)',
      ko: '예: A * 2 + 1 / LEFT$(A$, 3) / SIN(R)'
    },
    '実機の1行バイト長上限は255B(空きメモリまで)です': {
      en: 'Hardware maximum line length is 255 bytes (up to free RAM)',
      zh: '实机单行最大字节长度为 255B (受剩余内存限制)',
      ko: '실기의 1행 최대 바이트 길이는 255B(여유 메모리까지)입니다'
    },
    '空欄で常時停止': {
      en: 'Leave blank to always pause',
      zh: '留空则始终暂停',
      ko: '비워두면 항상 정지'
    },
    'コマンド・関数・キーワードで絞り込み (例: IMG, FOR, INKEY$, RND, EEPROM, エラー)': {
      en: 'Filter by command, function, or keyword (e.g. IMG, FOR, INKEY$, RND, EEPROM)',
      zh: '按命令、函数或关键字筛选 (例: IMG, FOR, INKEY$, RND, EEPROM)',
      ko: '명령어·함수·키워드로 검색 (예: IMG, FOR, INKEY$, RND, EEPROM)'
    },
    '6x8 キャラクタードットグリッド': {
      en: '6x8 Sprite Pixel Grid',
      zh: '6x8 角色像素网格',
      ko: '6x8 캐릭터 도트 그리드'
    },
    '例: 3C7EFFFFFF7E': {
      en: 'e.g. 3C7EFFFFFF7E',
      zh: '例: 3C7EFFFFFF7E',
      ko: '예: 3C7EFFFFFF7E'
    },
    '現在のカーソル位置にテスト描画': {
      en: 'Draw sprite at current OLED cursor position',
      zh: '在当前光标位置测试绘制',
      ko: '현재 커서 위치에 테스트 출력'
    }
  };

  // =========================================================================
  // 2. 動的メッセージ・UIテンプレート辞書 (I18N.t)
  // =========================================================================
  const DYN_STRINGS = {
    debugBtnShown: {
      ja: '🐞 デバッグ: 表示中 <kbd>F9</kbd>',
      en: '🐞 Debug: ON <kbd>F9</kbd>',
      zh: '🐞 调试: 显示 <kbd>F9</kbd>',
      ko: '🐞 디버그: 표시중 <kbd>F9</kbd>'
    },
    debugBtnHidden: {
      ja: '🐞 デバッグ: 非表示 <kbd>F9</kbd>',
      en: '🐞 Debug: OFF <kbd>F9</kbd>',
      zh: '🐞 调试: 隐藏 <kbd>F9</kbd>',
      ko: '🐞 디버그: 숨김 <kbd>F9</kbd>'
    },
    usbaspNoteHtml: {
      ja: 'avrdude-GUI設定: Programmer=<code>usbasp</code> / Device=<code>ATmega328P(m328p)</code> / EEPROM=<code>.eep</code> / Option=<code>-B 4 -D</code>（※3.3Vジャンパ確認・書込中はキー非接触）',
      en: 'avrdude-GUI: Programmer=<code>usbasp</code> / Device=<code>ATmega328P(m328p)</code> / EEPROM=<code>.eep</code> / Option=<code>-B 4 -D</code> (*Check 3.3V jumper & release keys while flashing)',
      zh: 'avrdude-GUI设置: Programmer=<code>usbasp</code> / Device=<code>ATmega328P(m328p)</code> / EEPROM=<code>.eep</code> / Option=<code>-B 4 -D</code>（※确认3.3V跳线·烧录时勿按键盘）',
      ko: 'avrdude-GUI 설정: Programmer=<code>usbasp</code> / Device=<code>ATmega328P(m328p)</code> / EEPROM=<code>.eep</code> / Option=<code>-B 4 -D</code> (※3.3V 점퍼 확인·쓰기 중 키 접촉 금지)'
    },
    bpCondLabelHtml: {
      ja: '条件式 (例: <code>I &gt;= 5</code>, <code>A = 10 AND B &gt; 0</code>):',
      en: 'Condition (e.g. <code>I &gt;= 5</code>, <code>A = 10 AND B &gt; 0</code>):',
      zh: '条件表达式 (例: <code>I &gt;= 5</code>, <code>A = 10 AND B &gt; 0</code>):',
      ko: '조건식 (예: <code>I &gt;= 5</code>, <code>A = 10 AND B &gt; 0</code>):'
    },
    modHintInit: {
      ja: 'Mode: 通常 (修飾クリック=1文字 / ダブルクリック=ロック)',
      en: 'Mode: Normal (Click=1 char / Double-click=Lock)',
      zh: 'Mode: 普通 (单击修饰键=单次 / 双击=锁定)',
      ko: 'Mode: 일반 (클릭=1글자 / 더블클릭=잠금)'
    },
    modModes: {
      ja: ['通常', 'SHIFT (1文字)', 'SHIFT (連続ロック)', 'SYM (1文字)', 'SYM (連続ロック)', 'FN (1文字)', 'FN (連続ロック)'],
      en: ['Normal', 'SHIFT (1 char)', 'SHIFT (Locked)', 'SYM (1 char)', 'SYM (Locked)', 'FN (1 char)', 'FN (Locked)'],
      zh: ['普通', 'SHIFT (单次)', 'SHIFT (锁定)', 'SYM (单次)', 'SYM (锁定)', 'FN (单次)', 'FN (锁定)'],
      ko: ['일반', 'SHIFT (1글자)', 'SHIFT (잠금)', 'SYM (1글자)', 'SYM (잠금)', 'FN (1글자)', 'FN (잠금)']
    },
    errEmptyStep: {
      ja: 'プログラムが空のためステップ実行できません。サンプル選択またはインポートを行ってください。',
      en: 'Cannot step: program memory is empty. Select a sample or import a program first.',
      zh: '程序为空，无法单步执行。请先选择示例或导入程序。',
      ko: '프로그램이 비어 있어 스텝 실행할 수 없습니다. 샘플을 선택하거나 가져오기를 실행하세요.'
    },
    importMeta: {
      ja: '[文字コード: {enc} / 改行: {eol}]',
      en: '[Encoding: {enc} / EOL: {eol}]',
      zh: '[编码: {enc} / 换行: {eol}]',
      ko: '[인코딩: {enc} / 줄바꿈: {eol}]'
    },
    importOk: {
      ja: '✅ {label} をインポートしました: {lines} 行登録 ({used} B 使用 / 残り {free} B) {meta}',
      en: '✅ Imported "{label}": {lines} lines ({used} B used / {free} B free) {meta}',
      zh: '✅ 已导入“{label}”: 共 {lines} 行 (已用 {used} B / 剩余 {free} B) {meta}',
      ko: '✅ "{label}" 가져오기 완료: {lines}행 등록 ({used} B 사용 / 여유 {free} B) {meta}'
    },
    importWarn: {
      ja: '⚠️ {label} をインポート ({lines} 行成功 / {errs} 件のエラー) {meta}',
      en: '⚠️ Imported "{label}" ({lines} lines OK / {errs} errors) {meta}',
      zh: '⚠️ 导入“{label}” ({lines} 行成功 / {errs} 个错误) {meta}',
      ko: '⚠️ "{label}" 가져오기 ({lines}행 성공 / 오류 {errs}건) {meta}'
    },
    progStats: {
      ja: '{lines} 行 / {used} B (空き {free} B)',
      en: '{lines} lines / {used} B ({free} B free)',
      zh: '{lines} 行 / {used} B (剩余 {free} B)',
      ko: '{lines}행 / {used} B (여유 {free} B)'
    },
    emptyProgramState: {
      ja: 'プログラムは空です。上の「サンプル」選択、「📂 インポート」、「📝 テキスト編集」、または左のキーボードから入力してください。',
      en: 'Program memory is empty. Select a Sample above, click "📂 Import", "📝 Edit Text", or type on the CardKB.',
      zh: '程序为空。请在上方选择“示例”、点击“📂 导入”、“📝 文本编辑”，或使用左侧键盘输入。',
      ko: '프로그램이 비어 있습니다. 상단 "샘플" 선택, "📂 가져오기", "📝 텍스트 편집" 또는 왼쪽 키보드로 입력하세요.'
    },
    bpCondTitle: {
      ja: '条件BP: {cond} (クリックで解除)',
      en: 'Conditional BP: {cond} (Click to clear)',
      zh: '条件断点: {cond} (点击取消)',
      ko: '조건부 BP: {cond} (클릭하여 해제)'
    },
    bpToggleTitle: {
      ja: 'ブレークポイント切替',
      en: 'Toggle breakpoint',
      zh: '切换断点',
      ko: '중단점 전환'
    },
    quoteToInputTitle: {
      ja: 'クリックして下の入力欄へ引用編集',
      en: 'Click to copy line into input bar below',
      zh: '点击引用到下方输入框编辑',
      ko: '클릭하여 아래 입력창으로 불러와 편집'
    },
    condBtn: {
      ja: '条件',
      en: 'Cond',
      zh: '条件',
      ko: '조건'
    },
    condBtnTitle: {
      ja: '条件付きブレークポイントを設定',
      en: 'Set conditional breakpoint',
      zh: '设置条件断点',
      ko: '조건부 중단점 설정'
    },
    bpDialogLineTitle: {
      ja: '行 {line} のブレークポイント条件',
      en: 'Breakpoint Condition @ Line {line}',
      zh: '第 {line} 行的断点条件',
      ko: '{line}행 중단점 조건'
    },
    stateIdle: { ja: 'IDLE (待機中)', en: 'IDLE (Ready)', zh: 'IDLE (待机中)', ko: 'IDLE (대기중)' },
    stateRunning: { ja: 'RUNNING (行 {line})', en: 'RUNNING (Line {line})', zh: 'RUNNING (第 {line} 行)', ko: 'RUNNING ({line}행)' },
    statePaused: { ja: 'PAUSED (行 {line} で停止中)', en: 'PAUSED (@ Line {line})', zh: 'PAUSED (暂停于第 {line} 行)', ko: 'PAUSED ({line}행 정지)' },
    stateInput: { ja: 'INPUT待ち (行 {line})', en: 'Waiting INPUT (Line {line})', zh: '等待 INPUT (第 {line} 行)', ko: 'INPUT 대기 ({line}행)' },
    statePause: { ja: 'PAUSE待機中 ({ms}ms)', en: 'Waiting PAUSE ({ms}ms)', zh: 'PAUSE 等待中 ({ms}ms)', ko: 'PAUSE 대기중 ({ms}ms)' },
    stateKey: { ja: 'メニュー選択待ち (DIR)', en: 'DIR Menu Active', zh: '菜单选择中 (DIR)', ko: '메뉴 선택 대기 (DIR)' },
    btnResume: { ja: '▶ 再開', en: '▶ Resume', zh: '▶ 继续', ko: '▶ 재개' },
    btnCont: { ja: '▶ CONT再開', en: '▶ CONT', zh: '▶ CONT继续', ko: '▶ CONT 재개' },
    btnRun: { ja: '▶ 実行', en: '▶ Run', zh: '▶ 运行', ko: '▶ 실행' },
    promptEditVar: {
      ja: '変数 {label} の新しい値を入力してください:',
      en: 'Enter new value for {label}:',
      zh: '请输入变量 {label} 的新值:',
      ko: '변수 {label}의 새 값을 입력하세요:'
    },
    alertEditVarFail: {
      ja: '値の更新に失敗しました（数値形式またはメモリ空き容量を確認してください）。',
      en: 'Failed to update value (check numeric syntax or free memory).',
      zh: '更新数值失败（请检查数值格式或剩余内存空间）。',
      ko: '값 업데이트에 실패했습니다 (숫자 형식 또는 여유 메모리를 확인하세요).'
    },
    noSlotsHint: {
      ja: 'P-CODE スロットはまだ割り当てられていません（RUN またはステップ実行開始時に自動リンクされます）。',
      en: 'No P-CODE slots linked yet (automatically linked when RUN or Step starts).',
      zh: '尚未分配 P-CODE 变量槽（开始 RUN 或单步执行时自动链接）。',
      ko: 'P-CODE 슬롯이 아직 할당되지 않았습니다 (RUN 또는 스텝 실행 시 자동 링크됨).'
    },
    slotTableHead: {
      ja: '<tr><th>Slot</th><th>変数名</th><th>現在値</th><th>状態</th><th>操作</th></tr>',
      en: '<tr><th>Slot</th><th>Name</th><th>Value</th><th>State</th><th>Action</th></tr>',
      zh: '<tr><th>槽</th><th>变量名</th><th>当前值</th><th>状态</th><th>操作</th></tr>',
      ko: '<tr><th>Slot</th><th>변수명</th><th>현재값</th><th>상태</th><th>조작</th></tr>'
    },
    unassigned: { ja: '未代入', en: 'UNINIT', zh: '未赋值', ko: '미할당' },
    uninitializedVal: { ja: '(未初期化)', en: '(uninitialized)', zh: '(未初始化)', ko: '(미초기화)' },
    dimSummary: { ja: 'DIM({dims}) [{total}要素]', en: 'DIM({dims}) [{total} items]', zh: 'DIM({dims}) [{total}个元素]', ko: 'DIM({dims}) [{total}요소]' },
    btnEditVal: { ja: '値変更', en: 'Edit', zh: '修改', ko: '값 변경' },
    noDynVarsHint: {
      ja: '文字列変数・配列 (DIM)・ダイレクト変数は現在ありません。',
      en: 'No string variables, DIM arrays, or direct-mode variables.',
      zh: '当前没有字符串变量、数组 (DIM) 或直接模式变量。',
      ko: '문자열 변수·배열(DIM)·다이렉트 변수가 현재 없습니다.'
    },
    dynTableHead: {
      ja: '<tr><th>名前</th><th>種別</th><th>値 / 要素</th><th>サイズ</th><th>操作</th></tr>',
      en: '<tr><th>Name</th><th>Type</th><th>Value / Elements</th><th>Size</th><th>Action</th></tr>',
      zh: '<tr><th>名称</th><th>类型</th><th>值 / 元素</th><th>大小</th><th>操作</th></tr>',
      ko: '<tr><th>이름</th><th>종류</th><th>값 / 요소</th><th>크기</th><th>조작</th></tr>'
    },
    clickToEditTitle: { ja: 'クリックして値を編集', en: 'Click to edit value', zh: '点击修改值', ko: '클릭하여 값 편집' },
    noForHint: {
      ja: '現在アクティブな FOR ループはありません。',
      en: 'No active FOR loops.',
      zh: '当前没有活动的 FOR 循环。',
      ko: '현재 활성화된 FOR 루프가 없습니다.'
    },
    forTableHead: {
      ja: '<tr><th>変数</th><th>現在値</th><th>TO (終値)</th><th>STEP</th><th>ループ先頭行</th></tr>',
      en: '<tr><th>Var</th><th>Current</th><th>TO (End)</th><th>STEP</th><th>Loop Target</th></tr>',
      zh: '<tr><th>变量</th><th>当前值</th><th>TO (终值)</th><th>STEP</th><th>循环起始行</th></tr>',
      ko: '<tr><th>변수</th><th>현재값</th><th>TO (종료값)</th><th>STEP</th><th>루프 시작행</th></tr>'
    },
    lineLabel: { ja: '行 {line}', en: 'Line {line}', zh: '第 {line} 行', ko: '{line}행' },
    contSummaryHtml: {
      ja: 'CONT 再開ポイント: {pt} / 累計実行文数: <strong>{cnt}</strong>',
      en: 'CONT Resume Point: {pt} / Executed Statements: <strong>{cnt}</strong>',
      zh: 'CONT 恢复点: {pt} / 累计执行语句: <strong>{cnt}</strong>',
      ko: 'CONT 재개 지점: {pt} / 누적 실행 문장: <strong>{cnt}</strong>'
    },
    none: { ja: 'なし', en: 'None', zh: '无', ko: '없음' },
    noGosubHint: {
      ja: 'GOSUB サブルーチン呼び出しスタックは空です。',
      en: 'GOSUB call stack is empty.',
      zh: 'GOSUB 子程序调用栈为空。',
      ko: 'GOSUB 서브루틴 콜 스택이 비어 있습니다.'
    },
    gosubTableHead: {
      ja: '<tr><th>階層</th><th>RETURN 戻り先行</th><th>メモリオフセット</th></tr>',
      en: '<tr><th>Depth</th><th>RETURN Line</th><th>Memory Offset</th></tr>',
      zh: '<tr><th>层级</th><th>RETURN 返回行</th><th>内存偏移</th></tr>',
      ko: '<tr><th>깊이</th><th>RETURN 복귀행</th><th>메모리 오프셋</th></tr>'
    },
    eepromOverWarn: {
      ja: '⚠️ 内蔵EEPROM上限(1,021B)超過: 外付け SAVE "名前" を使用してください',
      en: '⚠️ Over 1,021B internal EEPROM limit: use external SAVE "name"',
      zh: '⚠️ 超过内置EEPROM上限(1,021B): 请使用外置 SAVE "名称"',
      ko: '⚠️ 내장 EEPROM 상한(1,021B) 초과: 외장 SAVE "이름"을 사용하세요'
    },
    eepromFitOk: {
      ja: '内蔵EEPROM保存可 ({prog} / 1021 B)',
      en: 'Fits Internal EEPROM ({prog} / 1021 B)',
      zh: '可存入内置EEPROM ({prog} / 1021 B)',
      ko: '내장 EEPROM 저장 가능 ({prog} / 1021 B)'
    },
    memSummaryHtml: {
      ja: '<span>総RAM: <strong>{total} B</strong></span><span>BASIC空き: <strong>{basicFree} B</strong> (実効スタック空き: {free} B)</span><span>P-CODEリンク: <strong>{linked}</strong></span>',
      en: '<span>Total RAM: <strong>{total} B</strong></span><span>BASIC Free: <strong>{basicFree} B</strong> (Stack Free: {free} B)</span><span>P-CODE: <strong>{linked}</strong></span>',
      zh: '<span>总RAM: <strong>{total} B</strong></span><span>BASIC可用: <strong>{basicFree} B</strong> (栈可用: {free} B)</span><span>P-CODE: <strong>{linked}</strong></span>',
      ko: '<span>총 RAM: <strong>{total} B</strong></span><span>BASIC 여유: <strong>{basicFree} B</strong> (스택 여유: {free} B)</span><span>P-CODE: <strong>{linked}</strong></span>'
    },
    segProg: { ja: 'プログラム', en: 'Program', zh: '程序区', ko: '프로그램' },
    segGosub: { ja: 'GOSUBスタック', en: 'GOSUB Stack', zh: 'GOSUB栈', ko: 'GOSUB 스택' },
    segStack: { ja: '計算スタック', en: 'Eval Stack', zh: '计算栈', ko: '계산 스택' },
    segFree: { ja: '空き領域', en: 'Free RAM', zh: '空闲区', ko: '빈 영역' },
    segDyn: { ja: '動的変数/配列', en: 'Dyn Vars/Arrays', zh: '动态变量/数组', ko: '동적 변수/배열' },
    segFor: { ja: 'FORフレーム', en: 'FOR Frames', zh: 'FOR帧', ko: 'FOR 프레임' },
    segSlot: { ja: '数値スロット', en: 'Num Slots', zh: '数值槽', ko: '수치 슬롯' },
    hexSkipped: {
      ja: '  (空きメモリ {bytes} バイト省略)',
      en: '  ({bytes} bytes of free RAM omitted)',
      zh: '  (已省略 {bytes} 字节空闲内存)',
      ko: '  (빈 메모리 {bytes}바이트 생략)'
    },
    intSavedBadge: {
      ja: '{len} B 保存済 {auto}',
      en: '{len} B Saved {auto}',
      zh: '已存 {len} B {auto}',
      ko: '{len} B 저장됨 {auto}'
    },
    intAutorunOn: { ja: '(SAVE+ 自動実行ON)', en: '(SAVE+ Autorun ON)', zh: '(SAVE+ 自启ON)', ko: '(SAVE+ 자동실행 ON)' },
    intUnsavedBadge: { ja: '未保存 (空)', en: 'Empty', zh: '未保存 (空)', ko: '미저장 (비어있음)' },
    extUsageHtml: {
      ja: '使用量: {used} B / 空き: <strong>{free} B</strong> (全 32,768 B)',
      en: 'Used: {used} B / Free: <strong>{free} B</strong> (Total 32,768 B)',
      zh: '已用: {used} B / 剩余: <strong>{free} B</strong> (共 32,768 B)',
      ko: '사용량: {used} B / 여유: <strong>{free} B</strong> (전체 32,768 B)'
    },
    noExtFiles: {
      ja: '外付け EEPROM に保存されたファイルはありません。',
      en: 'No files saved in external EEPROM.',
      zh: '外置 EEPROM 中暂无保存的文件。',
      ko: '외장 EEPROM에 저장된 파일이 없습니다.'
    },
    extTableHead: {
      ja: '<tr><th>ファイル名</th><th>サイズ</th><th>操作</th></tr>',
      en: '<tr><th>File Name</th><th>Size</th><th>Actions</th></tr>',
      zh: '<tr><th>文件名</th><th>大小</th><th>操作</th></tr>',
      ko: '<tr><th>파일 이름</th><th>크기</th><th>조작</th></tr>'
    },
    extLoadedNotice: {
      ja: '外付け EEPROM から "{name}" ({len} B) を読み込みました。',
      en: 'Loaded "{name}" ({len} B) from external EEPROM.',
      zh: '已从外置 EEPROM 读取 "{name}" ({len} B)。',
      ko: '외장 EEPROM에서 "{name}" ({len} B) 파일을 불러왔습니다.'
    },
    watchHintHtml: {
      ja: '任意の BASIC 式（例: <code>A + B</code>, <code>SIN(X)</code>, <code>LEFT$(A$,2)</code>）を追加するとリアルタイム評価します。',
      en: 'Add any BASIC expression (e.g. <code>A + B</code>, <code>SIN(X)</code>, <code>LEFT$(A$,2)</code>) for live evaluation.',
      zh: '添加任意 BASIC 表达式（例: <code>A + B</code>, <code>SIN(X)</code>, <code>LEFT$(A$,2)</code>）即可实时求值。',
      ko: '임의의 BASIC 식(예: <code>A + B</code>, <code>SIN(X)</code>, <code>LEFT$(A$,2)</code>)을 추가하면 실시간으로 계산합니다.'
    },
    watchTableHead: {
      ja: '<tr><th>式</th><th>評価結果</th><th>削除</th></tr>',
      en: '<tr><th>Expression</th><th>Result</th><th>Del</th></tr>',
      zh: '<tr><th>表达式</th><th>求值结果</th><th>删除</th></tr>',
      ko: '<tr><th>식</th><th>결과</th><th>삭제</th></tr>'
    },
    toggleDigital: { ja: 'D切替', en: 'Toggle D', zh: '切换D', ko: 'D 전환' },
    traceWaiting: { ja: '（実行待機中...）', en: '(Waiting for execution...)', zh: '（等待运行...）', ko: '(실행 대기중...)' },
    specTableHead: {
      ja: '<tr><th style="width:28%">項目 / 構文</th><th>仕様・例</th></tr>',
      en: '<tr><th style="width:28%">Syntax / Item</th><th>Specification &amp; Example</th></tr>',
      zh: '<tr><th style="width:28%">项目 / 语法</th><th>说明与示例</th></tr>',
      ko: '<tr><th style="width:28%">항목 / 구문</th><th>사양 및 예제</th></tr>'
    },
    specEmpty: {
      ja: '該当する仕様が見つかりませんでした。',
      en: 'No matching specification entries found.',
      zh: '未找到匹配的语言规范条目。',
      ko: '일치하는 사양 항목을 찾을 수 없습니다.'
    },
    specSampleTitle: {
      ja: 'クリックして1行入力欄へコピー',
      en: 'Click to copy into input bar',
      zh: '点击复制到单行输入框',
      ko: '클릭하여 1행 입력창으로 복사'
    },
    textEditorLabel: { ja: 'テキストエディタ', en: 'Text Editor', zh: '文本编辑器', ko: '텍스트 에디터' },
    fileLineErr: { ja: '[ファイル {line} 行目]', en: '[File line {line}]', zh: '[文件第 {line} 行]', ko: '[파일 {line}행]' },
    oledTestDrawNotice: {
      ja: 'OLED ({x}, {y}) へ IMG "{hex}" をテスト描画しました。',
      en: 'Tested IMG "{hex}" on OLED at ({x}, {y}).',
      zh: '已在 OLED ({x}, {y}) 测试绘制 IMG "{hex}"。',
      ko: 'OLED ({x}, {y}) 위치에 IMG "{hex}" 테스트 출력을 완료했습니다.'
    },
    copiedCmdNotice: {
      ja: '{cmd} をクリップボードにコピーしました。',
      en: 'Copied {cmd} to clipboard.',
      zh: '已复制 {cmd} 到剪贴板。',
      ko: '{cmd} 명령어를 클립보드에 복사했습니다.'
    },
    copyFailedNotice: {
      ja: 'コピーに失敗しました: {cmd}',
      en: 'Copy failed: {cmd}',
      zh: '复制失败: {cmd}',
      ko: '복사에 실패했습니다: {cmd}'
    },
    exportedTextNotice: {
      ja: '💾 "{fname}" ({enc} / 改行 {eol}) をエクスポートしました。',
      en: '💾 Exported "{fname}" ({enc} / EOL {eol}).',
      zh: '💾 已导出 "{fname}" ({enc} / 换行 {eol})。',
      ko: '💾 "{fname}" ({enc} / 줄바꿈 {eol}) 파일을 내보냈습니다.'
    },
    copiedListNotice: {
      ja: '📋 プログラムの LIST をクリップボードへコピーしました。',
      en: '📋 Copied program LIST to clipboard.',
      zh: '📋 已将程序 LIST 复制到剪贴板。',
      ko: '📋 프로그램 LIST를 클립보드에 복사했습니다.'
    },
    copyBlockedNotice: {
      ja: 'クリップボードへのコピーがブラウザにブロックされました。「テキスト編集」からコピーしてください。',
      en: 'Clipboard access was blocked by the browser. Please copy from "Edit Text".',
      zh: '浏览器阻止了剪贴板访问，请打开“文本编辑”手动复制。',
      ko: '브라우저에서 클립보드 복사가 차단되었습니다. "텍스트 편집"에서 복사하세요.'
    },
    autoSavedNote: {
      ja: ' (現在メモリ上のプログラムを SAVE+ 自動実行付で内蔵EEPROMへ反映しました)',
      en: ' (Current program in RAM was auto-saved to internal EEPROM with SAVE+)',
      zh: ' (已将当前内存中的程序以 SAVE+ 自动运行方式同步至内置EEPROM)',
      ko: ' (현재 메모리의 프로그램을 SAVE+ 자동실행으로 내장 EEPROM에 반영했습니다)'
    },
    intSaveOk: { ja: '内蔵 EEPROM へ保存しました (SAVE)。', en: 'Saved to internal EEPROM (SAVE).', zh: '已保存至内置 EEPROM (SAVE)。', ko: '내장 EEPROM에 저장했습니다 (SAVE).' },
    intSaveAutoOk: { ja: '内蔵 EEPROM へ自動実行付きで保存しました (SAVE+)。', en: 'Saved to internal EEPROM with autorun (SAVE+).', zh: '已带开机自启保存至内置 EEPROM (SAVE+)。', ko: '내장 EEPROM에 자동실행 포함으로 저장했습니다 (SAVE+).' },
    intSaveOver: { ja: '内蔵 EEPROM 上限 (1,021B) を超えています。', en: 'Program exceeds internal EEPROM limit (1,021B).', zh: '程序超过内置 EEPROM 上限 (1,021B)。', ko: '내장 EEPROM 상한(1,021B)을 초과했습니다.' },
    intLoadOk: { ja: '内蔵 EEPROM から {len} B を読み込みました (LOAD)。', en: 'Loaded {len} B from internal EEPROM (LOAD).', zh: '已从内置 EEPROM 读取 {len} B (LOAD)。', ko: '내장 EEPROM에서 {len} B를 불러왔습니다 (LOAD).' },
    intLoadEmpty: { ja: '内蔵 EEPROM に有効なプログラムがありません。', en: 'No valid program found in internal EEPROM.', zh: '内置 EEPROM 中没有有效程序。', ko: '내장 EEPROM에 유효한 프로그램이 없습니다.' },
    intExportEepOk: {
      ja: 'avrdude / avrdude-GUI 対応の "internal_eeprom_1kb.eep" (Intel HEX) を書き出しました。{note}',
      en: 'Exported "internal_eeprom_1kb.eep" (Intel HEX for avrdude / avrdude-GUI).{note}',
      zh: '已导出兼容 avrdude / avrdude-GUI 的 "internal_eeprom_1kb.eep" (Intel HEX)。{note}',
      ko: 'avrdude / avrdude-GUI 호환 "internal_eeprom_1kb.eep" (Intel HEX) 파일을 내보냈습니다.{note}'
    },
    intExportBinOk: {
      ja: '内蔵 EEPROM (1,024 B) 生バイナリ "internal_eeprom_1kb.bin" を書き出しました。{note}',
      en: 'Exported 1,024 B raw binary "internal_eeprom_1kb.bin".{note}',
      zh: '已导出内置 EEPROM (1,024 B) 原始二进制 "internal_eeprom_1kb.bin"。{note}',
      ko: '내장 EEPROM (1,024 B) 원시 바이너리 "internal_eeprom_1kb.bin" 파일을 내보냈습니다.{note}'
    },
    intImportErr: { ja: '内蔵 EEPROM 読込エラー: {err}', en: 'Internal EEPROM import error: {err}', zh: '内置 EEPROM 导入错误: {err}', ko: '내장 EEPROM 불러오기 오류: {err}' },
    intImportOk: {
      ja: '内蔵 EEPROM へ "{fname}" ({fmt}) を読み込みました。「LOAD (読込)」でメモリへ展開できます。',
      en: 'Imported "{fname}" ({fmt}) into internal EEPROM. Click "LOAD" to load into RAM.',
      zh: '已将 "{fname}" ({fmt}) 导入内置 EEPROM。点击“LOAD”可载入内存。',
      ko: '내장 EEPROM에 "{fname}" ({fmt}) 파일을 불러왔습니다. "LOAD" 버튼으로 메모리에 적재하세요.'
    },
    usbaspCopied: { ja: '📋 USBasp コマンドをコピーしました: {cmd}', en: '📋 Copied USBasp command: {cmd}', zh: '📋 已复制 USBasp 命令: {cmd}', ko: '📋 USBasp 명령어를 복사했습니다: {cmd}' },
    extExportEepOk: {
      ja: '外付け EEPROM ({cnt} 件 / {len} B) を Intel HEX (.eep) で書き出しました。',
      en: 'Exported external EEPROM ({cnt} files / {len} B) as Intel HEX (.eep).',
      zh: '已将外置 EEPROM ({cnt} 个文件 / {len} B) 导出为 Intel HEX (.eep)。',
      ko: '외장 EEPROM ({cnt}개 파일 / {len} B)을 Intel HEX (.eep)로 내보냈습니다.'
    },
    extExportBinOk: {
      ja: '外付け EEPROM (32,768 B) 生バイナリイメージを書き出しました。',
      en: 'Exported 32,768 B external EEPROM raw binary (.bin).',
      zh: '已导出外置 EEPROM (32,768 B) 原始二进制镜像 (.bin)。',
      ko: '외장 EEPROM (32,768 B) 원시 바이너리 이미지를 내보냈습니다.'
    },
    extImportErr: { ja: '外付け EEPROM 読込エラー: {err}', en: 'External EEPROM import error: {err}', zh: '外置 EEPROM 导入错误: {err}', ko: '외장 EEPROM 불러오기 오류: {err}' },
    extImportOk: { ja: '外付け EEPROM へ "{fname}" ({fmt}) を読み込みました。', en: 'Imported "{fname}" ({fmt}) into external EEPROM.', zh: '已将 "{fname}" ({fmt}) 导入外置 EEPROM。', ko: '외장 EEPROM에 "{fname}" ({fmt}) 파일을 불러왔습니다.' },
    extAllLoadedOk: {
      ja: '🎮 ミニゲーム全 {cnt} 本 ({used} B / 残り {free} B) を外付け EEPROM へ一括登録しました！',
      en: '🎮 Loaded all {cnt} mini-games ({used} B used / {free} B free) into external EEPROM!',
      zh: '🎮 已将全部 {cnt} 款小游戏 (已用 {used} B / 剩余 {free} B) 批量写入外置 EEPROM！',
      ko: '🎮 미니게임 {cnt}종 전체 ({used} B 사용 / 여유 {free} B)를 외장 EEPROM에 일괄 등록했습니다!'
    },
    extEmptyInoErr: {
      ja: '外付け EEPROM が空です。先に `SAVE "名前"` または「🎮 全25本登録」を実行してください。',
      en: 'External EEPROM is empty. Save files or click "🎮 Load All 25 Programs" first.',
      zh: '外置 EEPROM 为空。请先执行 SAVE "名称" 或点击“🎮 载入全部25款程序”。',
      ko: '외장 EEPROM이 비어 있습니다. 먼저 SAVE "이름" 또는 "🎮 전체 25종 등록"을 실행하세요.'
    },
    extTooBigInoErr: {
      ja: 'データ量 ({used} B) が ATmega328P フラッシュ上限を超えるため、26KB 以下に減らしてください。',
      en: 'Data size ({used} B) exceeds ATmega328P flash capacity; please keep under 26KB.',
      zh: '数据量 ({used} B) 超出 ATmega328P 闪存容量，请缩减至 26KB 以下。',
      ko: '데이터 크기({used} B)가 ATmega328P 플래시 용량을 초과하므로 26KB 이하로 줄여주세요.'
    },
    extExportInoOk: {
      ja: '⚡ 実機 24LC256 一括書き込み用スケッチ "ExtEEPROM_GameLoader.ino" ({cnt} 本収録 / {len} B) を出力しました！',
      en: '⚡ Exported 24LC256 loader sketch "ExtEEPROM_GameLoader.ino" ({cnt} files / {len} B)!',
      zh: '⚡ 已导出实机 24LC256 批量烧录程序 "ExtEEPROM_GameLoader.ino" (收录 {cnt} 款 / {len} B)！',
      ko: '⚡ 실기 24LC256 일괄 쓰기 스케치 "ExtEEPROM_GameLoader.ino" ({cnt}종 수록 / {len} B)를 출력했습니다!'
    },
    extBadNameErr: {
      ja: '外付け EEPROM のファイル名は 1〜8 文字の半角英数で指定してください。',
      en: 'External EEPROM file name must be 1–8 ASCII characters.',
      zh: '外置 EEPROM 文件名须为 1〜8 个半角英数字字符。',
      ko: '외장 EEPROM 파일명은 1~8자의 반각 영숫자로 지정하세요.'
    },
    extSaveOk: { ja: '外付け EEPROM に "{name}" を保存しました。', en: 'Saved "{name}" to external EEPROM.', zh: '已将 "{name}" 保存至外置 EEPROM。', ko: '외장 EEPROM에 "{name}" 파일을 저장했습니다.' },
    extSaveFail: { ja: '外付け EEPROM の空き容量が不足しているか無効です。', en: 'External EEPROM is full or disabled.', zh: '外置 EEPROM 空间不足或未启用。', ko: '외장 EEPROM 여유 공간이 부족하거나 비활성 상태입니다.' },
    extFormatConfirm: {
      ja: '外付け EEPROM (32KB) の全ファイルを消去してフォーマットしますか？',
      en: 'Erase all files and format external EEPROM (32KB)?',
      zh: '确定要擦除所有文件并格式化外置 EEPROM (32KB) 吗？',
      ko: '외장 EEPROM (32KB)의 모든 파일을 지우고 포맷하시겠습니까?'
    }
  };

  // =========================================================================
  // 3. サンプルカテゴリ・全24サンプルの多言語タイトル & 説明
  // =========================================================================
  const SAMPLE_CATS = {
    '🎮 ミニゲーム 10選': {
      en: '🎮 Arcade & Classic Mini-Games (10)',
      zh: '🎮 经典迷你游戏精选 (10款)',
      ko: '🎮 클래식 미니게임 10선'
    },
    '🕹️ ジャンル別ミニゲーム 10選 (128×64)': {
      en: '🕹️ Genre Mini-Games (10 / 128×64)',
      zh: '🕹️ 分类迷你游戏精选 (10款 / 128×64)',
      ko: '🕹️ 장르별 미니게임 10선 (128×64)'
    },
    '🌀 マンデルブロー集合 5選 (128×64)': {
      en: '🌀 Mandelbrot Fractals (5 / 128×64)',
      zh: '🌀 曼德勃罗分形 5选 (128×64)',
      ko: '🌀 만델브로트 프랙탈 5선 (128×64)'
    },
    '🔧 基本・機能デモ': {
      en: '🔧 Feature & Benchmark Demos',
      zh: '🔧 基础与功能演示',
      ko: '🔧 기본·기능 데모'
    }
  };

  const SAMPLE_I18N = {
    game_01_space_defender: {
      en: ['01. Space Defender (Shooter / 128×64)', '[Keys: A=Left / D=Right / SPACE=Fire] Shoot down 10 IMG alien sprites before they reach the bottom row!'],
      zh: ['01. 太空防卫者 (射击 / 128×64)', '【操作: A=左 / D=右 / SPACE=发射】 在外星人(IMG精灵)降落到底部前击落10架即可通关！'],
      ko: ['01. 우주 디펜더 (슈팅 / 128×64)', '[조작: A=좌 / D=우 / SPACE=발사] IMG 외계인이 최하단에 내려오기 전에 10기를 격추하면 클리어!']
    },
    game_02_snake_run: {
      en: ['02. Snake Run (Action / 128×64)', '[Keys: W/A/S/D=Move] Collect food (@) as your snake grows. Screen edges wrap around!'],
      zh: ['02. 贪吃蛇快跑 (动作 / 128×64)', '【操作: W/A/S/D=移动】 操控不断变长的贪吃蛇收集食物(@)，屏幕边缘可穿越，撞到自身则结束。'],
      ko: ['02. 스네이크 런 (액션 / 128×64)', '[조작: W/A/S/D=이동] 길어지는 뱀을 조작해 먹이(@)를 모으세요. 화면 끝은 반대쪽으로 워프됩니다!']
    },
    game_03_breakout: {
      en: ['03. Pocket Breakout (Action / 128×64)', '[Keys: A=Left / D=Right] Bounce the ball with your paddle (=====) to smash all 18 blocks!'],
      zh: ['03. 口袋打砖块 (动作 / 128×64)', '【操作: A=左 / D=右】 移动挡板(=====)反弹小球，击碎上方全部18块砖块即可获胜！'],
      ko: ['03. 포켓 벽돌깨기 (액션 / 128×64)', '[조작: A=좌 / D=우] 패들(=====)로 공을 튕겨 상단 18개의 블록을 모두 파괴하세요!']
    },
    game_04_dino_runner: {
      en: ['04. Dino Jump Runner (4-Row Action / 128×32)', '[Keys: SPACE or W=Jump] Compatible with 128×32 (4-row) OLED! Jump over oncoming trees (IMG) with good timing.'],
      zh: ['04. 恐龙跳跃跑酷 (4行动作 / 128×32)', '【操作: SPACE 或 W=跳跃】 支持 128×32 (4行) 屏幕！看准时机跳过迎面而来的树木(IMG)。'],
      ko: ['04. 공룡 점프 러너 (4행 액션 / 128×32)', '[조작: SPACE 또는 W=점프] 128×32 (4행) 화면 대응! 다가오는 나무(IMG)를 타이밍 맞춰 점프하세요.']
    },
    game_05_highway_racer: {
      en: ['05. Highway Racer (3-Lane Racing / 128×64)', '[Keys: A=Left Lane / D=Right Lane] Dodge oncoming cars across 3 highway lanes as speed increases!'],
      zh: ['05. 高速公路赛车 (3车道竞速 / 128×64)', '【操作: A=左变道 / D=右变道】 在3车道高速公路上躲避迎面车辆(IMG)，分数越高速度越快！'],
      ko: ['05. 하이웨이 레이서 (3레인 레이싱 / 128×64)', '[조작: A=왼쪽 차선 / D=오른쪽 차선] 3차선 고속도로에서 마주 오는 차량(IMG)을 피하세요!']
    },
    game_06_jet_cave: {
      en: ['06. Jet Cave (Cave Survival / 128×64)', '[Keys: SPACE or W=Thrust Up (falls slowly otherwise)] Fly through narrow cave walls (#) to advance stages!'],
      zh: ['06. 喷气洞窟 (飞行生存 / 128×64)', '【操作: SPACE 或 W=上升 (松开缓慢下降)】 避开洞窟顶底岩壁(#)飞抵右端即可进入下一关！'],
      ko: ['06. 제트 케이브 (동굴 비행 / 128×64)', '[조작: SPACE 또는 W=상승 (미입력 시 하강)] 동굴 천장과 바닥(#)을 피해 오른쪽 끝까지 비행하세요!']
    },
    game_07_whack_a_mole: {
      en: ['07. Whack-a-Mole Reflex (128×32)', '[Keys: Number 1–5] Compatible with 128×32 OLED! Hit the number key matching the mole (IMG) hole.'],
      zh: ['07. 打地鼠反应挑战 (快按 / 128×32)', '【操作: 数字键 1〜5】 支持 128×32 屏幕！按下对应数字键敲击探出头的地鼠(IMG)。'],
      ko: ['07. 두더지 잡기 순발력 (128×32)', '[조작: 숫자키 1~5] 128×32 (4행) 대응! 1~5번 구멍에서 나오는 두더지(IMG)를 숫자키로 잡으세요.']
    },
    game_08_hit_and_blow: {
      en: ['08. Hit & Blow 4-Digit Code (Logic / 128×64)', '[Keys: 4 unique digits 1–6] Deduce the secret 4-digit code within 10 turns (H=exact, B=wrong spot)!'],
      zh: ['08. 猜数字 4位推理 (益智 / 128×64)', '【操作: 输入1〜6不重复的4位数字】 10回合内推理出4位密码（H=数字位置全对，B=仅数字对）！'],
      ko: ['08. 히트 앤 블로 4자리 추리 (퍼즐 / 128×64)', '[조작: 1~6 중복 없는 4자리 입력] 10턴 이내에 비밀 4자리 숫자를 추리하세요 (4H 달성 시 승리)!']
    },
    game_09_blackjack: {
      en: ['09. Pocket Blackjack 21 (Cards / 128×64)', '[Keys: H=Hit / S=Stand] Start with $100 ($20 bet) and reach $200! Automatic Ace (1/11) handling.'],
      zh: ['09. 口袋二十一点 (纸牌 / 128×64)', '【操作: H=要牌 / S=停牌】 初始资金$100(每局$20)，A牌自动按1或11计算，达到$200获胜！'],
      ko: ['09. 포켓 블랙잭 21 (카드 / 128×64)', '[조작: H=히트 / S=스탠드] 소지금 $100(1판 $20)로 딜러와 21 승부! $200 달성 시 우승!']
    },
    game_10_mini_rogue: {
      en: ['10. Mini Rogue Dungeon (RPG / 128×64)', '[Keys: W/A/S/D=Move & Bump Attack / .=Wait] Use pillars (#), swords (*), and potions (+) to clear B5F!'],
      zh: ['10. 迷你肉鸽地牢寻宝 (探索RPG / 128×64)', '【操作: W/A/S/D=移动与撞击攻击 / .=待机】 利用石柱(#)、拾取宝剑(*)与药水(+)，突破地下5层！'],
      ko: ['10. 미니 로그 미궁의 비보 (탐색 RPG / 128×64)', '[조작: W/A/S/D=이동·공격 / .=대기] 기둥(#)을 활용하고 검(*)과 약(+)을 모아 지하 5층을 돌파하세요!']
    },
    game_11_box_pusher: {
      en: ['11. Box Pusher (Sokoban Puzzle / 128×64)', '[Keys: W/A/S/D=Move / R=Retry] Push all 3 crates (O) onto goals (.) to turn them into (*)!'],
      zh: ['11. 推箱子解谜 (仓库番 / 128×64)', '【操作: W/A/S/D=移动 / R=重试】 将全部3个箱子(O)推到目标点(.)变成(*)即可过关！'],
      ko: ['11. 박스 푸셔 (소코반 퍼즐 / 128×64)', '[조작: W/A/S/D=이동 / R=재시도] 3개의 상자(O)를 밀어 모두 목표 지점(.)에 올려놓으면(*) 클리어!']
    },
    game_12_lights_out: {
      en: ['12. Lights Out 5×5 (Flip Puzzle / 128×64)', '[Keys: W/A/S/D=Cursor / SPACE=Flip / R=New] Flipping toggles a cell and its 4 neighbors. Turn all (*) off!'],
      zh: ['12. 关灯游戏 5×5 (翻转解谜 / 128×64)', '【操作: W/A/S/D=移动光标 / SPACE=翻转 / R=新局】 翻转所选格及上下左右共5格，全部熄灭(.)即通关！'],
      ko: ['12. 라이츠 아웃 5×5 (반전 퍼즐 / 128×64)', '[조작: W/A/S/D=이동 / SPACE=반전 / R=새 문제] 선택한 칸과 상하좌우 5칸이 반전됩니다. 모두 끄면(.) 클리어!']
    },
    game_13_fleet_invader: {
      en: ['13. Space Invader Fleet (Shooter / 128×64)', '[Keys: A/D=Move / SPACE or W=Fire] Dodge enemy bombs (*) and wipe out the 2×4 alien formation (M)!'],
      zh: ['13. 太空侵略者编队 (射击 / 128×64)', '【操作: A/D=移动 / SPACE 或 W=射击】 躲避敌弹(*)并全灭2排×4架敌机编队(M)，敌人越少速度越快！'],
      ko: ['13. 스페이스 인베이더 편대 (슈팅 / 128×64)', '[조작: A/D=이동 / SPACE 또는 W=발사] 적탄(*)을 피하며 2열×4기 적 편대(M)를 전멸시키세요!']
    },
    game_14_turret_sniper: {
      en: ['14. Turret Sniper (5-Lane Defense / 128×64)', '[Keys: 1–5=Instant Lane Snipe / or A·D+SPACE] Snipe falling meteors (O) across 5 lanes before breach!'],
      zh: ['14. 炮塔狙击手 (5轨道迎击 / 128×64)', '【操作: 数字1〜5=立即狙击对应轨道 / 或 A·D+SPACE】 在陨石(O)突破防线前用激光(|)将其击毁！'],
      ko: ['14. 터렛 스나이퍼 (5레인 요격 / 128×64)', '[조작: 숫자 1~5=즉시 해당 레인 저격 / 또는 A·D+SPACE] 5개 레인의 운석(O)이 방어선에 닿기 전에 격추하세요!']
    },
    game_15_key_escape: {
      en: ['15. Key & Escape (Random Maze / 128×64)', '[Keys: W/A/S/D=Move] Grab all 3 keys ($) in a randomly generated maze and reach exit (E) before TIME runs out!'],
      zh: ['15. 夺钥逃脱 (随机迷宫竞速 / 128×64)', '【操作: W/A/S/D=移动】 在每次随机生成的迷宫中限时集齐3把钥匙($)并从出口(E)逃脱！'],
      ko: ['15. 키 & 이스케이프 (열쇠 미로 탈출 / 128×64)', '[조작: W/A/S/D=이동] 매번 자동 생성되는 미로에서 제한시간 내에 열쇠 3개($)를 모아 출구(E)로 탈출하세요!']
    },
    game_16_darkness_maze: {
      en: ['16. Darkness Maze (3×3 Torch Maze / 128×64)', '[Keys: W/A/S/D=Move / F=Flare (3 uses)] Only 3×3 tiles around you are visible! Find goal (G) at bottom-right.'],
      zh: ['16. 暗黑迷宫 (视野受限迷宫 / 128×64)', '【操作: W/A/S/D=移动 / F=照明弹(限3次全屏照亮)】 仅可见周围3×3格，探索暗黑迷宫寻找右下角终点(G)！'],
      ko: ['16. 다크니스 메이즈 (암흑 시야 미로 / 128×64)', '[조작: W/A/S/D=이동 / F=조명탄(3회 전체 표시)] 주변 3×3칸만 보이는 어둠 속 미로에서 출구(G)를 찾으세요!']
    },
    game_17_canyon_slalom: {
      en: ['17. Canyon Slalom (Vertical Dodge / 128×64)', '[Keys: A=Left / D=Right] Steer your craft (V) through fast-scrolling winding canyon walls (#)!'],
      zh: ['17. 峡谷回旋 (纵向卷轴躲避 / 128×64)', '【操作: A=左 / D=右】 在高速滚动的蜿蜒峡谷中操控飞船(V)避开两侧岩壁(#)，越往后峡谷越窄！'],
      ko: ['17. 캐니언 슬라롬 (종스크롤 회피 / 128×64)', '[조작: A=좌 / D=우] 빠르게 스크롤되는 협곡 벽(#)에 부딪히지 않도록 기체(V)를 조종하세요!']
    },
    game_18_laser_survival: {
      en: ['18. Laser Survival (Arena Dodge / 128×64)', '[Keys: W/A/S/D=4-Way Move] Watch for (!) warning markers on the border and dodge before lasers fire!'],
      zh: ['18. 激光生存战 (竞技场预判躲避 / 128×64)', '【操作: W/A/S/D=4方向移动】 边框出现警告(!)后将立即发射纵横激光，迅速移向安全格存活下去！'],
      ko: ['18. 레이저 서바이벌 (아레나 예고 회피 / 128×64)', '[조작: W/A/S/D=4방향 이동] 외곽에 경고(!)가 뜬 직후 발사되는 종횡 레이저를 피해 생존하세요!']
    },
    game_19_dash_and_hop: {
      en: ['19. Dash & Hop (Double-Jump Runner / 128×64)', '[Keys: SPACE or W=Jump (press again mid-air to Double-Jump)] Clear spikes (^) and tall walls (#)!'],
      zh: ['19. 冲刺二段跳 (横版跳跃动作 / 128×64)', '【操作: SPACE 或 W=跳跃 (空中再按一次可二段跳)】 操控像素小人跳过矮刺(^)与高墙(#)！'],
      ko: ['19. 대시 & 홉 (2단 점프 액션 / 128×64)', '[조작: SPACE 또는 W=점프 (공중에서 한 번 더 누르면 2단 점프)] 낮은 가시(^)와 높은 벽(#)을 뛰어넘으세요!']
    },
    game_20_flash_memory: {
      en: ['20. Flash Memory (Simon Sequence / 128×64)', '[Keys: W=Up / A=Left / S=Down / D=Right] Memorize the flashing [###] order and repeat it!'],
      zh: ['20. 闪光记忆 (顺序记忆挑战 / 128×64)', '【操作: W=上 / A=左 / S=下 / D=右】 记住十字面板闪烁 [###] 的顺序并依次按键，每轮增加1步！'],
      ko: ['20. 플래시 메모리 (순서 기억 사이먼 / 128×64)', '[조작: W=상 / A=좌 / S=하 / D=우] 4개의 패널이 [###]로 빛나는 순서를 기억해 똑같이 입력하세요!']
    },
    mandel_01_ascii: {
      en: ['21. Mandelbrot Set ASCII (Fast Overview / 128×64)', 'Fast, minimal-code version rendering the Mandelbrot set on the 21×8 screen using 10 ASCII shading characters.'],
      zh: ['21. 曼德勃罗分形 ASCII版 (高速总览 / 128×64)', '在 21×8 文本屏幕上使用 10 级字符渐变快速绘制曼德勃罗集合全貌的精简版本。'],
      ko: ['21. 만델브로트 집합 ASCII판 (고속·전체상 / 128×64)', '21×8 텍스트 화면에 10계조 문자 그라데이션으로 만델브로트 집합 전체를 빠르게 그리는 최소 코드판입니다.']
    },
    mandel_02_pixel: {
      en: ['22. Mandelbrot Set 126×64 Pixel (IMG 1-Dot Render)', 'Dynamically generates 6×8 IMG hex bitmaps to compute and render the full 126×64 OLED pixel by pixel.'],
      zh: ['22. 曼德勃罗分形 126×64像素版 (IMG逐点绘制)', '动态生成 6×8 IMG 十六进制位图，按单个像素计算并绘制 126×64 全屏分形的高精度版本。'],
      ko: ['22. 만델브로트 집합 126×64 픽셀판 (IMG 1도트 묘화)', 'IMG 명령(6×8 도트)을 동적으로 생성해 화면 전체 126×64 도트를 1픽셀 단위로 계산·출력하는 고정밀 버전입니다.']
    },
    mandel_03_dither: {
      en: ['23. Mandelbrot Set 8-Level Dither (IMG Tiles)', 'Pastes an 8-level halftone dot-density tile array P$(1..8) via IMG for smooth shading at high speed.'],
      zh: ['23. 曼德勃罗分形 8阶抖动版 (IMG图案绘制)', '使用预先定义的 8 级半色调点阵图案数组 P$(1..8) 配合 IMG 命令，兼顾速度与细腻明暗过渡。'],
      ko: ['23. 만델브로트 집합 8계조 디더판 (IMG 패턴 묘화)', '8단계 하프톤 도트 밀도 타일 배열 P$(1..8)을 IMG로 붙여 빠르고 부드러운 명암을 표현합니다.']
    },
    mandel_04_zoom: {
      en: ['24. Mandelbrot Zoom Explorer (WASD / I=In / O=Out)', '[Keys: W/A/S/D=Pan / I=Zoom In / O=Zoom Out / Q=Quit] Explore any region interactively on CardKB after rendering.'],
      zh: ['24. 曼德勃罗交互缩放版 (WASD移动 / I放大 / O缩小)', '【操作: W/A/S/D=平移 / I=放大 / O=缩小 / Q=退出】 绘制完成后可用 CardKB 按键自由移动并缩放探索任意区域。'],
      ko: ['24. 만델브로트 줌 탐험판 (WASD 이동 / I 확대 / O 축소)', '[조작: W/A/S/D=이동 / I=확대 / O=축소 / Q=종료] 출력 후 CardKB 키로 원하는 좌표를 자유롭게 확대·이동하며 탐험합니다.']
    },
    mandel_05_autozoom: {
      en: ['25. Mandelbrot Auto-Zoom Demo (Seahorse Valley)', 'Scenic demo that automatically zooms in 8 steps toward Seahorse Valley (-0.7436, 0.1318).'],
      zh: ['25. 曼德勃罗名胜自动缩放版 (海马谷)', '朝著名分形景点“海马谷 (-0.7436, 0.1318)”分 8 级自动连续放大的观赏演示程序。'],
      ko: ['25. 만델브로트 명소 오토줌판 (해마의 계곡)', '명소 "해마의 계곡(-0.7436, 0.1318)"을 향해 8단계로 자동 확대되는 감상용 데모입니다.']
    },
    hello_loop: {
      en: ['Demo 1. Loops & Subroutines (Step Debug)', 'Observe FOR–NEXT, GOSUB–RETURN, and multi-statements (:) using single-statement stepping and Watch.'],
      zh: ['演示1. 循环与子程序 (单步调试验证)', '通过单句步进与变量监视观察 FOR〜NEXT 循环、GOSUB〜RETURN 及多语句(:)的执行过程。'],
      ko: ['기본1. 루프·서브루틴 (스텝 실행 확인용)', 'FOR~NEXT 루프, GOSUB~RETURN, 멀티 스테이트먼트(:) 동작을 스텝 실행과 Watch로 확인합니다.']
    },
    img_animation: {
      en: ['Demo 2. IMG 6×8 Sprite Walking Animation', 'Uses POSITION + IMG (12-digit hex) to animate a walking character across the OLED screen.'],
      zh: ['演示2. IMG命令 6×8 像素角色行走动画', '使用 POSITION + IMG (12位十六进制) 在屏幕上绘制角色行走动画。'],
      ko: ['기본2. IMG 명령 6×8 스프라이트 보행 애니메이션', 'POSITION + IMG (16진수 12자리)를 사용해 캐릭터가 화면을 걷는 애니메이션을 그립니다.']
    },
    trig_wave_64: {
      en: ['Demo 3. SIN / COS Wave Plotter (128×64)', 'Plots a sine wave across the 8-row OLED using SIN/COS functions and DIM arrays.'],
      zh: ['演示3. 三角函数 SIN / COS 波形绘制 (128×64)', '使用 SIN / COS 函数与 DIM 数组在8行 OLED 上绘制正弦波曲线。'],
      ko: ['기본3. 삼각함수 SIN / COS 웨이브 플로터 (128×64)', 'SIN / COS 함수와 배열 DIM을 사용해 8행 OLED에 사인파를 플롯합니다.']
    },
    prime_sieve: {
      en: ['Demo 4. Prime Search Benchmark (P-CODE Speed)', 'Counts primes up to 100 using MOD and nested loops. Observe P-CODE slots in the Memory Map!'],
      zh: ['演示4. 素数搜索基准测试 (体验 P-CODE 加速)', '使用 MOD 运算符与多重循环计算100以内的素数，可在内存映射中观察 P-CODE 槽与帧。'],
      ko: ['기본4. 소수 탐색 벤치마크 (P-CODE 고속화 체감)', 'MOD 연산자와 다중 루프로 100까지의 소수를 구하며 P-CODE 슬롯 동작을 관찰합니다.']
    }
  };

  // =========================================================================
  // 4. 言語仕様リファレンス (英語 / 中国語 / 韓国語; 日本語は app.js 既定データを使用)
  // =========================================================================
  const SPEC_SECTIONS_I18N = {
    en: [
      {
        cat: 'core',
        title: '1. Memory, Data Types & Core Syntax',
        rows: [
          ['BASIC Memory', '1,280 bytes shared by program, GOSUB/eval stacks, dynamic vars, arrays, FOR frames, and numeric slots'],
          ['Line Format & Max', '[len 1B][lineNum 2B][tokens] — line numbers 1–65535, max 255 bytes per line'],
          ['EEPROM Capacity', 'Internal EEPROM: 1,024 B (max 1,021 B program) / External I2C (24LC256): 32,768 B'],
          ['Numeric Type', '32-bit IEEE754 float (~7 significant digits). Integers in -1000000..1000000 print without decimals'],
          ['String Type', 'Variable-length (names ending with $). Escape quotes inside strings as ""'],
          ['Identifiers', 'Max 8 chars, case-insensitive. Simple numeric vars auto-link to fast P-CODE slots (up to 63)'],
          ['Arrays (DIM)', 'Multi-dimensional, 1-based indexing (1..N). DIM A(10) is separate from scalar A', '10 DIM A(5) : A(1)=42 : PRINT A(1)'],
          ['Multi-Statement', 'Join multiple statements on one line with :. LET is optional; enter ? alone to check free bytes', '10 CLS : A=10 : PRINT A']
        ]
      },
      {
        cat: 'ctrl',
        title: '2. Flow Control & I/O Commands',
        rows: [
          ['RUN [line]', 'Start program execution from the beginning (or specified line)', 'RUN'],
          ['LIST [start[,end]]', 'Display program lines (optional range)', 'LIST 10,100'],
          ['NEW / STOP / CONT', 'NEW: Clear all / STOP: Pause execution / CONT: Resume after STOP'],
          ['REM', 'Comment until end of line', '10 REM COMMENT'],
          ['GOTO / GOSUB / RETURN', 'Unconditional jump / Subroutine call and return', '10 GOSUB 100 : STOP'],
          ['IF cond THEN stmt|line', 'Executes if non-zero. A line number after THEN jumps directly (implicit GOTO)', '10 IF A>5 THEN 100'],
          ['FOR .. TO .. STEP / NEXT', 'Counting loop (default STEP is 1)', '10 FOR I=1 TO 5 : PRINT I : NEXT I'],
          ['PRINT expr [; expr...]', 'Output to OLED. Trailing ; suppresses newline', '10 PRINT "X=";10;'],
          ['INPUT var', 'Read a line from keyboard into numeric or string ($) variable', '10 INPUT A$ : PRINT A$'],
          ['DIM name(d1...)', 'Allocate numeric or string ($) array', '10 DIM N$(3) : N$(1)="OK"']
        ]
      },
      {
        cat: 'hw',
        title: '3. OLED Display, EEPROM & Hardware Commands',
        rows: [
          ['CLS', 'Clear screen and move cursor to (0, 0)', 'CLS'],
          ['POSITION x, y', 'Move cursor (x: 0–20, y: 0–3 on 128×32 / 0–7 on 128×64)', '10 POSITION 5,1 : PRINT "HI"'],
          ['IMG "12-hex-digits"', 'Draw 6×8 pixel bitmap at cursor (2 hex digits = 1 vertical column, MSB=top)', '10 POSITION 0,0 : IMG "010204081020"'],
          ['PAUSE ms', 'Wait specified milliseconds (interruptible with ESC)', '10 PAUSE 500'],
          ['INKEY$', 'Non-blocking read of last key pressed (returns "" if none)', '10 K$=INKEY$ : IF K$="" THEN 10'],
          ['SAVE / SAVE+ / LOAD', 'Save/load internal EEPROM (max 1,021B). SAVE+ enables power-on autorun'],
          ['SAVE/LOAD/DELETE "name" / DIR', 'External 32KB EEPROM ops. DIR opens 2-column selector (Arrows:select / ENT:run / SPC:load / ESC:quit)', 'DIR'],
          ['PINMODE / PIN / PINREAD / ANALOGRD', 'Virtual GPIO commands (available when "Enable GPIO commands" is checked)']
        ]
      },
      {
        cat: 'fn',
        title: '4. Operators & Built-in Functions',
        rows: [
          ['Arithmetic & Modulo', '+ (add / string concat), -, *, /, MOD (integer remainder)', 'PRINT 10 MOD 3'],
          ['Comparison & Logic', '=, <>, <, >, <=, >= (works on numbers & strings) / AND, OR, NOT'],
          ['INT(x) / VAL(s$) / LEN(s$)', 'Floor integer / Evaluate string expression / String byte length', 'PRINT INT(3.8), VAL("12+3")'],
          ['RND', 'Random float in [0.0, 1.0) — NO parentheses (RND() is a syntax error)', 'PRINT INT(RND*6)+1'],
          ['SIN / COS / TAN / EXP / SQRT / LOG', 'Math functions (angles in radians)', 'PRINT SIN(1.57), SQRT(2)'],
          ['STR$(x)', 'Convert number to string', 'PRINT "V=" + STR$(123)'],
          ['LEFT$(s$,n) / RIGHT$(s$,n)', 'Leftmost or rightmost n characters', 'PRINT LEFT$("BASIC", 3)'],
          ['MID$(s$, start, len)', 'Substring of len chars starting at start (1-based)', 'PRINT MID$("ARDUINO", 3, 4)']
        ]
      },
      {
        cat: 'keys',
        title: '5. Line Editor Keys & Error Messages',
        rows: [
          ['Line Editor Keys', '←/→: Move cursor (inverted glyph), Fn+←(Home): Start, Fn+→(End): End, Del: Backspace, Shift+Del: Delete, ESC: Clear/Break'],
          ['↑ / ↓ Recall Line', 'Press ↑/↓ while editing to recall previous/next program line (or type a line number + ↑/↓)'],
          ['Syntax Errors', 'Bad number / Line too long / Unexpected input / Unterminated string / Missing bracket / Error in expr / Numeric expr expected / String expr expected / Line number too big'],
          ['Runtime Errors', 'Out of memory / Div by zero / Variable not found / Bad command / Bad line number / Break pressed / NEXT without FOR / STOP statement / Missing THEN in IF / RETURN without GOSUB / Wrong array dims / Bad array index / Bad string index / Error in VAL input / Bad parameter']
        ]
      }
    ],
    zh: [
      {
        cat: 'core',
        title: '1. 内存、数据类型与基础语法',
        rows: [
          ['BASIC 内存', '1,280 字节（程序、GOSUB/计算栈、动态变量、数组、FOR帧、数值槽共用）'],
          ['行结构与上限', '[长度 1B][行号 2B][令牌列] — 行号 1〜65535，单行最大 255 字节'],
          ['EEPROM 容量', '内置 EEPROM: 1,024 B（上限 1,021 B） / 外置 I2C (24LC256): 32,768 B'],
          ['数值类型', '32位单精度浮点数 float（约7位有效数字），-1000000〜1000000 整数不显示小数点'],
          ['字符串类型', '可变长字符串（变量名以 $ 结尾）。字符串内双引号写为 ""'],
          ['变量与标识符', '最多 8 字符，不区分大小写。简单数值变量自动链接至高速 P-CODE 槽（最多63个）'],
          ['数组 (DIM)', '支持多维数组，下标从 1 开始（1..N）。DIM A(10) 与普通变量 A 独立管理', '10 DIM A(5) : A(1)=42 : PRINT A(1)'],
          ['多语句与查内存', '单行可用 : 分隔多条语句。LET 可省略；单独输入 ? 显示剩余字节数', '10 CLS : A=10 : PRINT A']
        ]
      },
      {
        cat: 'ctrl',
        title: '2. 流程控制与输入输出命令',
        rows: [
          ['RUN [行号]', '从头（或指定行号）开始运行程序', 'RUN'],
          ['LIST [起始[,结束]]', '显示程序列表（可指定行范围）', 'LIST 10,100'],
          ['NEW / STOP / CONT', 'NEW: 清空全部 / STOP: 暂停运行 / CONT: 从 STOP 处继续'],
          ['REM', '注释至行末', '10 REM COMMENT'],
          ['GOTO / GOSUB / RETURN', '无条件跳转 / 调用子程序与返回', '10 GOSUB 100 : STOP'],
          ['IF 条件 THEN 语句|行号', '非 0 时执行。THEN 后直接跟行号表示跳转（省略 GOTO）', '10 IF A>5 THEN 100'],
          ['FOR .. TO .. STEP / NEXT', '计数循环（省略 STEP 时默认为 1）', '10 FOR I=1 TO 5 : PRINT I : NEXT I'],
          ['PRINT 表达式 [; ...]', '输出到屏幕，末尾加 ; 不换行', '10 PRINT "X=";10;'],
          ['INPUT 变量', '从键盘读取一行并存入数值或字符串($)变量', '10 INPUT A$ : PRINT A$'],
          ['DIM 数组(维度...)', '分配数值数组或字符串数组($)', '10 DIM N$(3) : N$(1)="OK"']
        ]
      },
      {
        cat: 'hw',
        title: '3. OLED 屏幕、EEPROM 与硬件命令',
        rows: [
          ['CLS', '清空屏幕并将光标移至 (0, 0)', 'CLS'],
          ['POSITION x, y', '设置光标位置（x: 0〜20，y: 128×32为 0〜3 / 128×64为 0〜7）', '10 POSITION 5,1 : PRINT "HI"'],
          ['IMG "12位十六进制"', '在光标处绘制 6×8 像素图案（每2位=竖排1列，最高位在顶部）', '10 POSITION 0,0 : IMG "010204081020"'],
          ['PAUSE 毫秒', '等待指定毫秒数（可按 ESC 中断）', '10 PAUSE 500'],
          ['INKEY$', '非阻塞读取最近按下的1个字符（未按键返回 ""）', '10 K$=INKEY$ : IF K$="" THEN 10'],
          ['SAVE / SAVE+ / LOAD', '内置 EEPROM 保存（上限 1,021B）与读取。SAVE+ 开启上电自动运行'],
          ['SAVE/LOAD/DELETE "名" / DIR', '外置 32KB EEPROM 操作。DIR 打开双列选择菜单（方向键:选择 / ENT:运行 / SPC:载入 / ESC:退出）', 'DIR'],
          ['PINMODE / PIN / PINREAD / ANALOGRD', '虚拟 GPIO 控制（勾选“启用 GPIO 命令”后可用）']
        ]
      },
      {
        cat: 'fn',
        title: '4. 运算符与内置函数',
        rows: [
          ['算术与取模', '+（加法/字符串拼接）, -, *, /, MOD（取整后求余）', 'PRINT 10 MOD 3'],
          ['比较与逻辑', '=, <>, <, >, <=, >=（支持数值与字符串） / AND, OR, NOT'],
          ['INT(x) / VAL(s$) / LEN(s$)', '向下取整 / 字符串求值 / 字符串字节长度', 'PRINT INT(3.8), VAL("12+3")'],
          ['RND', '返回 [0.0, 1.0) 随机数 — 不带括号（写 RND() 会报错）', 'PRINT INT(RND*6)+1'],
          ['SIN / COS / TAN / EXP / SQRT / LOG', '数学函数（角度单位为弧度）', 'PRINT SIN(1.57), SQRT(2)'],
          ['STR$(x)', '将数值转换为字符串', 'PRINT "V=" + STR$(123)'],
          ['LEFT$(s$,n) / RIGHT$(s$,n)', '截取左端或右端 n 个字符', 'PRINT LEFT$("BASIC", 3)'],
          ['MID$(s$, start, len)', '从第 start 个字符（从 1 开始）起截取 len 个字符', 'PRINT MID$("ARDUINO", 3, 4)']
        ]
      },
      {
        cat: 'keys',
        title: '5. 行编辑器快捷键与错误信息',
        rows: [
          ['行编辑按键', '←/→: 移动光标(反色显示), Fn+←(Home): 行首, Fn+→(End): 行尾, Del: 退格, Shift+Del: 删除, ESC: 清空/中断'],
          ['↑ / ↓ 调出程序行', '输入时按 ↑/↓ 可调出前/后程序行编辑（也可输入行号后按 ↑/↓）'],
          ['语法错误', 'Bad number / Line too long / Unexpected input / Unterminated string / Missing bracket / Error in expr / Numeric expr expected / String expr expected / Line number too big'],
          ['运行时错误', 'Out of memory / Div by zero / Variable not found / Bad command / Bad line number / Break pressed / NEXT without FOR / STOP statement / Missing THEN in IF / RETURN without GOSUB / Wrong array dims / Bad array index / Bad string index / Error in VAL input / Bad parameter']
        ]
      }
    ],
    ko: [
      {
        cat: 'core',
        title: '1. 메모리·데이터 타입·기본 사양',
        rows: [
          ['BASIC 메모리', '1,280바이트 (프로그램·GOSUB/계산 스택·동적 변수·배열·FOR 프레임·수치 슬롯 공용)'],
          ['행 구조·최대 길이', '[길이 1B][행번호 2B][토큰열] — 행 번호 1~65535, 1행 최대 255바이트'],
          ['EEPROM 용량', '내장 EEPROM: 1,024 B (상한 1,021 B) / 외장 I2C (24LC256): 32,768 B'],
          ['수치 타입', '32bit 단정밀도 float (유효자리 약 7자리). -1000000~1000000 정수는 정수 표기'],
          ['문자열 타입', '가변 길이 (변수명 끝에 $). 문자열 내 "는 ""로 이스케이프'],
          ['변수명·식별자', '최대 8자, 대소문자 구분 없음. 단순 수치 변수는 P-CODE 슬롯(최대 63개)에 자동 링크'],
          ['배열 (DIM)', '다차원 지원, 인덱스는 1부터 시작(1..N). DIM A(10)과 단순 변수 A는 별도 관리', '10 DIM A(5) : A(1)=42 : PRINT A(1)'],
          ['멀티 스테이트먼트', '한 줄에 :로 여러 문장 연결 가능. LET 생략 가능, ?만 입력 시 여유 메모리 표시', '10 CLS : A=10 : PRINT A']
        ]
      },
      {
        cat: 'ctrl',
        title: '2. 프로그램 제어·입출력 명령',
        rows: [
          ['RUN [행번호]', '처음(또는 지정 행)부터 프로그램 실행', 'RUN'],
          ['LIST [시작[,종료]]', '프로그램 목록 표시 (범위 지정 가능)', 'LIST 10,100'],
          ['NEW / STOP / CONT', 'NEW: 전체 삭제 / STOP: 중단 / CONT: 중단 위치에서 재개'],
          ['REM', '행 끝까지 주석 처리', '10 REM COMMENT'],
          ['GOTO / GOSUB / RETURN', '무조건 점프 / 서브루틴 호출 및 복귀', '10 GOSUB 100 : STOP'],
          ['IF 조건 THEN 문|행번호', '0이 아니면 실행. THEN 뒤 행 번호는 GOTO 생략형으로 점프', '10 IF A>5 THEN 100'],
          ['FOR .. TO .. STEP / NEXT', '반복 루프 (STEP 생략 시 1)', '10 FOR I=1 TO 5 : PRINT I : NEXT I'],
          ['PRINT 식 [; 식...]', '화면 출력. 끝에 ;를 붙이면 줄바꿈 안 함', '10 PRINT "X=";10;'],
          ['INPUT 변수', '키보드에서 1줄 입력받아 수치/문자열($) 변수에 대입', '10 INPUT A$ : PRINT A$'],
          ['DIM 배열(차원...)', '수치 배열 또는 문자열 배열($) 할당', '10 DIM N$(3) : N$(1)="OK"']
        ]
      },
      {
        cat: 'hw',
        title: '3. OLED 화면·EEPROM·하드웨어 명령',
        rows: [
          ['CLS', '화면 전체 지우기 및 커서를 (0, 0)으로 이동', 'CLS'],
          ['POSITION x, y', '표시 위치 지정 (x: 0~20, y: 128×32는 0~3 / 128×64는 0~7)', '10 POSITION 5,1 : PRINT "HI"'],
          ['IMG "16진수12자리"', '현재 커서 위치에 6×8 도트 이미지 출력 (2자리=세로 1열, 상위 비트가 상단)', '10 POSITION 0,0 : IMG "010204081020"'],
          ['PAUSE 밀리초', '지정 시간(ms) 대기 (ESC로 중단 가능)', '10 PAUSE 500'],
          ['INKEY$', '마지막으로 눌린 키 1글자 반환 (미입력 시 ""). 멈추지 않음', '10 K$=INKEY$ : IF K$="" THEN 10'],
          ['SAVE / SAVE+ / LOAD', '내장 EEPROM 저장(상한 1,021B) 및 불러오기. SAVE+는 전원 투입 시 자동 실행'],
          ['SAVE/LOAD/DELETE "이름" / DIR', '외장 32KB EEPROM 조작. DIR은 2열 선택 메뉴 (방향키:선택 / ENT:실행 / SPC:로드 / ESC:종료)', 'DIR'],
          ['PINMODE / PIN / PINREAD / ANALOGRD', '가상 GPIO 제어 ("GPIO 명령 활성화" 체크 시 사용 가능)']
        ]
      },
      {
        cat: 'fn',
        title: '4. 연산자·내장 함수',
        rows: [
          ['산술·나머지', '+ (덧셈/문자열 연결), -, *, /, MOD (정수 반올림 후 나머지)', 'PRINT 10 MOD 3'],
          ['비교·논리', '=, <>, <, >, <=, >= (문자열 비교 가능) / AND, OR, NOT'],
          ['INT(x) / VAL(s$) / LEN(s$)', '내림 정수화 / 문자열 수식 계산 / 문자열 바이트 길이', 'PRINT INT(3.8), VAL("12+3")'],
          ['RND', '괄호 없이 0.0 이상 1.0 미만 난수 반환 (RND()는 오류)', 'PRINT INT(RND*6)+1'],
          ['SIN / COS / TAN / EXP / SQRT / LOG', '수학 함수 (각도 단위는 라디안)', 'PRINT SIN(1.57), SQRT(2)'],
          ['STR$(x)', '수치를 문자열로 변환', 'PRINT "V=" + STR$(123)'],
          ['LEFT$(s$,n) / RIGHT$(s$,n)', '왼쪽 또는 오른쪽 끝에서 n글자 추출', 'PRINT LEFT$("BASIC", 3)'],
          ['MID$(s$, start, len)', 'start번째 글자(1부터 시작)부터 len글자 추출', 'PRINT MID$("ARDUINO", 3, 4)']
        ]
      },
      {
        cat: 'keys',
        title: '5. 라인 에디터 조작·오류 메시지',
        rows: [
          ['라인 에디터 키', '←/→: 커서 이동(반전 표시), Fn+←(Home): 행 처음, Fn+→(End): 행 끝, Del: 왼쪽 삭제, Shift+Del: 위치 삭제, ESC: 지우기/중단'],
          ['↑ / ↓ 행 호출', '입력 중 ↑/↓를 누르면 이전/다음 프로그램 행 호출 (행 번호 입력 후 ↑/↓로 해당 행 호출)'],
          ['구문 오류', 'Bad number / Line too long / Unexpected input / Unterminated string / Missing bracket / Error in expr / Numeric expr expected / String expr expected / Line number too big'],
          ['런타임 오류', 'Out of memory / Div by zero / Variable not found / Bad command / Bad line number / Break pressed / NEXT without FOR / STOP statement / Missing THEN in IF / RETURN without GOSUB / Wrong array dims / Bad array index / Bad string index / Error in VAL input / Bad parameter']
        ]
      }
    ]
  };

  // =========================================================================
  // 5. DOM キャッシュ & 翻訳適用処理
  // =========================================================================
  const textNodeCache = new WeakMap();
  const attrCache = new WeakMap();
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'KBD']);
  const SKIP_CONTAINERS = new Set([
    'sourceListContainer', 'hexDumpContainer', 'oledSpecBadge',
    'cursorCoordBadge', 'ws2812Label', 'usbaspCmdPreview', 'charCmdCode'
  ]);

  function isInsideSkippedContainer(node) {
    let cur = node.parentElement;
    while (cur) {
      if (SKIP_TAGS.has(cur.tagName) || (cur.id && SKIP_CONTAINERS.has(cur.id))) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function translateStaticStr(jaRaw) {
    const norm = jaRaw.replace(/\s+/g, ' ').trim();
    if (!norm) return jaRaw;
    if (currentLang === 'ja') return jaRaw;
    const entry = STATIC_MAP[norm];
    if (!entry || !entry[currentLang]) return jaRaw;
    const lead = (jaRaw.match(/^\s*/) || [''])[0];
    const trail = (jaRaw.match(/\s*$/) || [''])[0];
    return lead + entry[currentLang] + trail;
  }

  function applyDom(root = document.body) {
    if (!root) return;
    document.documentElement.lang = currentLang;

    // 1. テキストノード走査
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    let n;
    while ((n = walker.nextNode())) {
      if (isInsideSkippedContainer(n)) continue;
      if (!textNodeCache.has(n)) {
        textNodeCache.set(n, n.nodeValue);
      }
      const orig = textNodeCache.get(n);
      const nextVal = translateStaticStr(orig);
      if (n.nodeValue !== nextVal) {
        n.nodeValue = nextVal;
      }
    }

    // 2. 属性 (title, placeholder, aria-label)
    const elems = root.querySelectorAll('[title], [placeholder], [aria-label]');
    elems.forEach((el) => {
      if (el.id && SKIP_CONTAINERS.has(el.id)) return;
      let saved = attrCache.get(el);
      if (!saved) {
        saved = {};
        ['title', 'placeholder', 'aria-label'].forEach((attr) => {
          if (el.hasAttribute(attr)) saved[attr] = el.getAttribute(attr);
        });
        attrCache.set(el, saved);
      }
      Object.keys(saved).forEach((attr) => {
        const nextVal = translateStaticStr(saved[attr]);
        if (el.getAttribute(attr) !== nextVal) {
          el.setAttribute(attr, nextVal);
        }
      });
    });

    // 3. <code> を含む複合注記
    const usbaspNote = document.querySelector('.usbasp-note');
    if (usbaspNote) usbaspNote.innerHTML = t('usbaspNoteHtml');
    const bpLabel = document.querySelector('label[for="bpConditionInput"]');
    if (bpLabel) bpLabel.innerHTML = t('bpCondLabelHtml');
  }

  function t(key, vars) {
    const item = DYN_STRINGS[key];
    if (!item) return key;
    let str = item[currentLang] !== undefined ? item[currentLang] : item.ja;
    if (vars && typeof str === 'string') {
      Object.keys(vars).forEach((k) => {
        str = str.replace(new RegExp('\\{' + k + '\\}', 'g'), String(vars[k]));
      });
    }
    return str;
  }

  function getSampleCategory(jaCat) {
    if (currentLang === 'ja') return jaCat;
    const c = SAMPLE_CATS[jaCat];
    return (c && c[currentLang]) ? c[currentLang] : jaCat;
  }

  function getSampleMeta(sample) {
    if (!sample) return { title: '', description: '', category: '' };
    const cat = getSampleCategory(sample.category || 'サンプル');
    if (currentLang === 'ja') {
      return { title: sample.title, description: sample.description || '', category: cat };
    }
    const tr = SAMPLE_I18N[sample.id];
    if (tr && tr[currentLang]) {
      return { title: tr[currentLang][0], description: tr[currentLang][1], category: cat };
    }
    return { title: sample.title, description: sample.description || '', category: cat };
  }

  function getSpecSections(jaSections) {
    if (currentLang === 'ja') return jaSections;
    return SPEC_SECTIONS_I18N[currentLang] || SPEC_SECTIONS_I18N.en;
  }

  function getLang() {
    return currentLang;
  }

  function setLang(lang, persist = true) {
    if (!SUPPORTED_LANGS.includes(lang)) return;
    currentLang = lang;
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY_LANG, lang);
      } catch (_) { /* ignore */ }
    }
    applyDom(document.body);
  }

  global.ArduinoBasicSim = global.ArduinoBasicSim || {};
  global.ArduinoBasicSim.I18N = {
    getLang,
    setLang,
    t,
    trStatic: translateStaticStr,
    applyDom,
    getSampleCategory,
    getSampleMeta,
    getSpecSections,
    SUPPORTED_LANGS
  };
})(typeof window !== 'undefined' ? window : globalThis);

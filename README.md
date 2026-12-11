# ArduinoBasic_CardKB (v0.2.0) — CardKB + OLED 自作ポケコン

[M5Stack](https://m5stack.com/) 用の CardKeyBoard と I2C OLED（128×32 / 128×64）で、Robin Edwards さんの [ArduinoBasic](https://github.com/robinhedwards/ArduinoBASIC) が動作する自作ポケットコンピュータです。  
**In-Place P-CODE 実行エンジン**（6B 圧縮スロット・ゼロコピー文字列参照・差分区間 OLED 描画）、**CardKB ハイブリッド修飾キー＆`TAB` 補完**、**外付け EEPROM 2 列ランチャー (`DIR`)**、さらにブラウザ上で動作する **Web シミュレータ & デバッガ（サンプル 31 本収録）** を同梱しています。

[![pocket computer](./img/img001.jpg)](https://youtu.be/O71nmI2AG5k)

---

## ドキュメント一覧

| ドキュメント | 内容 |
|---|---|
| **[MANUAL.md](./MANUAL.md)** | ハードウェア構成・OLED/EEPROM 設定・CardKB 操作・言語仕様・トラブルシューティング |
| **[BASIC_GUIDE.md](./BASIC_GUIDE.md)** | 初心者向け Arduino BASIC 全命令ガイド（実例サンプル付き） |
| **[FLASHING.md](./FLASHING.md)** | Arduino IDE / `avrdude` / `avrdude-GUI`（USBasp 3.3V）実機書き込み・24LC256 一括書込手順 |
| **[simulator/README.md](./simulator/README.md)** | Web シミュレータ & ステップデバッガの使い方（4 言語対応・EEPROM `.eep` 入出力・27 本サンプル） |
| **[CHANGELOG.md](./CHANGELOG.md)** | リリースノート・変更履歴（`v0.2.0`） |

---

## クイックスタート

1. **ブラウザで試す（Web シミュレータ）**
   - [simulator/index.html](./simulator/index.html) をブラウザで開くだけで実機互換環境が即起動します（サーバー不要・日本語既定 / 4 言語切替対応）。
   - ミニゲーム 20 選・マンデルブロー集合 5 選・追加サンプル 2 選（3D迷路／ライフゲーム）・基本デモ 4 選（計 31 本）をそのまま実行・ステップデバッグできます。
2. **実機へ書き込む（USBasp 3.3V）**
   - ビルド済み `.hex` を使う場合（詳細は [FLASHING.md](./FLASHING.md)）：
     ```powershell
     avrdude -c usbasp -p m328p -B 4 -U flash:w:ArduinoBasic_CardKB\ArduinoBasic_CardKB.ino.eightanaloginputs.hex:i
     ```
   - 外付け EEPROM（24LC256）へサンプル 27 本を一括書き込みする場合は、`ExtEEPROM_GameLoader\ExtEEPROM_GameLoader.ino.eightanaloginputs.hex` を書き込んでベリファイ完了後に本体ファームウェアを書き戻してください。

---

## リポジトリ構成

```text
.
├── ArduinoBasic_CardKB/      # 実機ファームウェア本体（Arduino スケッチ & ビルド済み .hex）
├── ExtEEPROM_GameLoader/     # 24LC256 向け 27 本一括書込スケッチ / .hex / .eep / .bin
├── simulator/                # Web シミュレータ & ステップデバッガ（index.html）
├── img/                      # 配線・IDE設定・実機写真
├── MANUAL.md                 # ユーザーマニュアル
├── BASIC_GUIDE.md            # BASIC 命令入門ガイド
├── FLASHING.md               # USBasp / Arduino IDE 書き込みガイド
├── CHANGELOG.md              # リリース履歴 (v0.2.0)
└── README.md                 # 本ドキュメント
```

---

## 【修正履歴】
### v0.2.0：省メモリ・全体高速化・安定化・ポケコン操作性を大幅に強化しました
| 項目 | v0.1.0 | v0.2.0（最新） |
|---|---|---|
| フラッシュ使用量（128×64 SH1106 既定） | 28,196 バイト（91%） | 30,668 バイト（99%・上限 30,720 B 以内） |
| グローバル変数（RAM） | 1,532 バイト（74%・警告なし） | 1,535 バイト（74%・警告なし） |
| スタック用の空き RAM | 516 バイト | 513 バイト（再帰スタック −12 B/段 削減） |
| BASIC 用メモリ（`mem`） | 1,280 バイト（スロット 8B / GOSUB 4B） | 1,280 バイト（**スロット 6B / GOSUB 3B で実効増**） |

- **高速化・省メモリ**：OLED 1 桁単位の差分区間描画＋同文字スキップ＋`IMG` セル保護、`PAUSE` 中の 20ms 刻みキー走査＆`ESC` 即中断、計算スタックのゼロコピー文字列参照（`stackPushStrRef`）、動的変数直近キャッシュ、IEEE754 上位 16bit 配列添字判定、`host_outputString()` 行内連続書込、`1e8`/`10` 2 段階スケーリング float 変換、Xorshift16 乱数化、数値スロット 6B 圧縮・`GOSUB` 3B 化・行内 1B 相対オフセット化。
- **操作性・言語・省電力**：CardKB 右 4 列マスク修正＆ハイブリッド修飾キー（同時押し／単押しワンショット／長押しロック、`delay(200)` 撤廃）、`TAB` キーワード補完、`Fn+R/L/D/C/DEL/↑/↓` ショートカット、`LIST` ページ送り（`--MORE-- (ESC:STOP)`）、`DIR` ページ移動・サイズ表示・`Shift+DEL` 削除、`INPUT` 空欄 `ESC` 中断、`? 式`（`PRINT` 短縮）、`ASC(s$)` / `CHR$(n)`、`INKEY$` の矢印/`ENTER` 透過、待機時 `SLEEP_MODE_IDLE`＋60 秒無操作 OLED 自動ディミング。
- **安定化**：I2C バス自動リカバリ、外付け EEPROM の削除前容量判定・電源断耐性書込順・構造検証（`validateProgram()`）、起動時 `ESC` セーフモード（`SAVE+` スキップ）、実行中 `SAVE` の安全性確保、指数表記＆`VAL()` 整合性修正。

### メモリ最適化・高速化（P-CODE 実行エンジン化・v0.1.0）を行いました
| 項目 | 変更前 | 変更後 |
|---|---|---|
| フラッシュ使用量 | 28,040 バイト（91%） | 28,196 バイト（86%・`DIR` 2列メニュー実装後） |
| グローバル変数（RAM） | 1,772 バイト（86%） | 1,532 バイト（74%・警告なし） |
| スタック用の空き RAM | 276 バイト | 516 バイト |
| BASIC 用メモリ（起動時の bytes free） | 1,024 バイト | 1,280 バイト |
| ループ・演算・サブルーチン実行速度 | 基準（1.0倍） | 約 3.2〜5 倍以上高速 |

> **マニュアル・命令ガイド**
> - ハードウェア設定・操作方法・トラブルシューティング：[MANUAL.md](./MANUAL.md)
> - 初心者向け Arduino BASIC 全命令ガイド（全命令サンプル付き）：[BASIC_GUIDE.md](./BASIC_GUIDE.md)

- **その場（In-Place）P-CODE リンカとレジスタ評価 VM の実装**：
  - `RUN` 開始時にプログラム領域を走査し、単純数値変数を固定長スロット（最大 63 個）への直接参照命令（`0x80|slot`）へ、定数行番号の `GOTO` / `GOSUB` / `IF ... THEN 行番号` をメモリオフセット直指定命令（`PCODE_LINE_ADDR`）へ事前リンクします。実行中の変数名の線形探索・文字列比較・行番号探索が不要になりました。
  - `FOR` ループの制御情報を専用フレームに分離して再利用することで、多重ループでのメモリ再確保・移動（`memmove`）をなくしました。
  - 数値式の評価を計算スタック（`mem[]`）経由ではなく CPU レジスタ上で直接行う方式に変更し、スタック操作のオーバーヘッドとメモリ消費を削減しました。
  - `IF 条件 THEN 行番号`（`GOTO` 省略形）に対応しました。
  - 編集時や `SAVE` 時には P-CODE 命令を自動的に標準トークンへ戻すため、`LIST` 表示および EEPROM 保存形式の互換性を維持しています。
- **ドライバ・入出力の最適化と省メモリ化**：
  - キーワード文字列や定数テーブルをすべてフラッシュ（`PROGMEM`）へ移し、画面の更新管理を 1 バイトのビットマスクに集約して RAM を大幅に節約しました（Arduino IDE の低メモリ警告も解消）。
  - Wire ライブラリを廃止し、軽量な I2C ドライバ（`i2c.cpp`）と 1 行一括転送の OLED ドライバ（`oled.cpp`）により描画を約 7 倍高速化しました。
  - `PRINT` での整数値出力時に `log10` / `dtostrf` をバイパスする高速変換を追加しました。
  - 実行中のキー走査（ESC 判定・`INKEY$`）と画面転送を一定間隔に間引き、外付け EEPROM をページ書き込みに対応させました。
- **不具合修正**：IMG コマンドの上位桁が表示されない／行入力時に IMG がゴミを描く／複数行入力時の DEL で前の行の文字が残る／高速ポーリング時に WS2812 LED が白点灯のまま残る／sym+「.」が「<」になる（「>」に修正）／画面左右端の余白クリア漏れ／内蔵 EEPROM が未初期化だと LOAD で暴走する、など。

> **注意**
> - 以前に保存したプログラムはそのまま読み込めます（整数定数の圧縮トークン追加により、新しい版で保存したプログラムは古い版では読み込めません）。
> - プログラムを編集すると、`CONT`、実行中の `FOR`、`GOSUB` の戻り先は安全のため無効になります（変数の値自体は保持されます）。
> - 内蔵 EEPROM への `SAVE` は 1,021 バイトまでのプログラムに限られます（それ以上は外付け EEPROM への `SAVE "名前"` を使用してください）。

### 外部ライブラリが不要になりました
OLED・I2C・フルカラー LED の制御をスケッチ内（`oled.cpp`、`i2c.cpp`、`cardkb.cpp`）に取り込みました。`libraries` フォルダーのライブラリをインストールする必要はありません（`libraries` フォルダーは参考として残しています）。

### イメージ表示(IMG)コマンドを修正しました
8×6サイズのイメージを表示できるIMGコマンドを修正しました。データは16進数で定義します。<br>
表示の際は、position x,y(x,y座標は0始まりです)コマンドで表示位置を指定してください。<br>
例）<br>
以下のイメージをimgコマンドを使ってプログラムする場合<br>
□□□□□□<br>
□□□□□□<br>
□□□□□■<br>
□□□□■□<br>
□□□■□□<br>
□□■□□□<br>
□■□□□□<br>
■□□□□□<br>
```
10 position 0,0
20 IMG "010204081020"
```
### Adafruit NeoPixelライブラリを廃止しました
軽量のフルカラーLEDライブラリ[light_ws2812 V2.4](https://github.com/cpldcpu/light_ws2812)へ変更しました。

### PRINT関数の表示を改善しました
PRINT関数で画面右下の描画をした際、1行スクロールしていたのをスクロールしないよう改善しました。

### DIRコマンドを2列ページ選択メニュー（ランチャー）へ改善しました
外付けEEPROM使用時の `DIR` コマンドを、画面ごとに一時停止する2列選択メニュー（128×64 OLED時は1ページ12件、128×32 OLED時は1ページ4件）へ改善しました（ヘッダにページ番号・空き容量・選択中ファイルサイズを表示）。
- `↑` `↓` `←` `→`：カーソル移動および前／次ページ切り替え
- `Fn + ←` / `Fn + →`・`TAB`：前／次ページへ一括移動
- `ENTER`：選択したプログラムを `LOAD` してそのまま自動 `RUN`（即時起動）
- `SPACE`：選択したプログラムを `LOAD` のみ（編集・`LIST` 確認用）
- `Shift + DEL`：選択中ファイルを確認プロンプト（`DEL <name>? Y/N`）付きで削除
- `ESC`：キャンセルして空き容量を表示しプロンプトへ戻る

### キーボードおよびINKEY$関数を改善しました
キーリピート・チャタリング抑制に対応し、`Shift` / `Sym` / `Fn` は **PC 式同時押し・単押しワンショット・長押しロック** のハイブリッド入力に対応しています（ロック解除は同じ修飾キーを軽く押すだけで即解除）。また、`INKEY$` はプログラムを止めずに通常文字に加え矢印キー（`180`〜`183`）・`ENTER`（`13`）も取得でき、`ASC()` / `CHR$()` と組み合わせて活用できます。

### GPIO関連命令を廃止しました
cardKBのキーボードで使用するGPIOと競合するため、PIN,PINMODE,PINREAD,ANALOGRDの使用を廃止しました。理解した上で使用する場合は、basic.hの下記の箇所を修正してください。<br>
```
//GPIO 1...USE GPIO   0...GPIO NONE
#define GPIO                    0

  ↓↓

#define GPIO                    1
```

### 三角関数に対応しました
RADですがSIN、COS、TAN、それと、EXPとSQRTも追加しました。

### EEPROMに対応しました
EEPROM(24LC256など)を使用する場合、host.hを以下のように0から1へ書き換えてください。<br>
```
#define EXTERNAL_EEPROM         0

  ↓↓

#define EXTERNAL_EEPROM         1
```
初回、EEPROMを使用する場合は ArduinoBASIC_CardKB.ino の `setup()` にある次の行のコメントを外して書き込むとEEPROMが初期化されます。初期化後は元に戻してください。コメントを戻さない場合、毎回初期化されます。<br>
（新しい版では未初期化のEEPROMも空として扱うため、通常は初期化しなくても使用できます）
```
  // writeExtEEPROM(0,0); writeExtEEPROM(1,0);

  ↓↓

     writeExtEEPROM(0,0); writeExtEEPROM(1,0);
```
## 0.96 / 1.3インチ I2C OLED (128×64) に対応しました
スケッチ内の `oled.h` を使用するパネルに合わせて設定してください（`OLED_ROWMAX` は `OLED_HEIGHT / 8` で自動計算されます）。<br>
```c
#define OLED_WIDTH      128
#define OLED_HEIGHT     64    // 0.96 / 1.3インチ（128x32 の 0.91インチは 32）
//#define OLED_HEIGHT   32

// コントローラ  0 ... SSD1306（0.91 / 0.96インチ）  1 ... SH1106（1.3インチ）
#define OLED_SH1106     1
```
![image](./img/img011.jpg)

## 【コンパイルの際の注意事項】
- 外部ライブラリは不要です（SSD1306ASCII、light_WS2812 のインストールは不要になりました）。
- コンパイルの際は下図のようにATmega328p(3.3V,8Mhz)を選択してください。選択しない場合、NeoPixel LEDが白色で点灯したままになります。<br>![image](./img/img002.PNG)<br>
- バイナリは下図から作成できます<br>![image](./img/img003.PNG)<br>
- avrdudeやavrdude-GUI等のツールを使ってコンパイルしたバイナリを書き込んでください。

### ヒューズビット
初期値のまま書き換えないでください。<br>
![image](./img/img004.PNG)<br>


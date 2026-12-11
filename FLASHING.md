# 実機へのビルド・書き込みガイド (USBasp / Arduino IDE / 外付け EEPROM)

本ドキュメントでは、**ArduinoBasic_CardKB** 本体のファームウェア、および収録サンプル 27 本を外付け EEPROM（24LC256）へ一括書き込みする手順を説明します。

---

## 1. 事前準備・注意事項（重要）

1. **USBasp の電圧設定は必ず `3.3V`**
   - 本機は **ATmega328P (3.3V / 8MHz)** で動作します。USBasp の電圧切り替えジャンパが **3.3V** になっていることを必ず確認してから接続してください（5V のまま接続すると OLED や EEPROM が破損する恐れがあります）。
2. **ヒューズビットは変更しない**
   - マイコンのヒューズビットは初期値のまま書き換えないでください。
3. **書き込み中は CardKB のキーに触れない**
   - CardKB のキーマトリクスは書き込み端子や GPIO と共有されているため、書き込み・ベリファイ完了までキーに触れないでください。

---

## 2. ArduinoBasic_CardKB 本体の書き込み

### 方法 A：ビルド済み `.hex` を `avrdude` で書き込む（推奨・最速）

リポジトリに含まれるコンパイル済みバイナリをそのまま書き込みます。

```powershell
cd "<リポジトリのルートフォルダ>"
avrdude -c usbasp -p m328p -B 4 -U flash:w:ArduinoBasic_CardKB\ArduinoBasic_CardKB.ino.eightanaloginputs.hex:i
```

- **avrdude-GUI** を使う場合：
  - Programmer: `usbasp`
  - Device: `ATmega328P (m328p)`
  - Flash ファイル: `ArduinoBasic_CardKB/ArduinoBasic_CardKB.ino.eightanaloginputs.hex`
  - Option: `-B 4`

### 方法 B：Arduino IDE でコンパイルして書き込む

設定（OLED 解像度やコントローラ変更など）をカスタマイズしたい場合は Arduino IDE でビルドします。外部ライブラリは不要です。

1. 必要に応じて [ArduinoBasic_CardKB/oled.h](./ArduinoBasic_CardKB/oled.h)（`OLED_HEIGHT` / `OLED_SH1106` / `OLED_DISPLAY`）や [ArduinoBasic_CardKB/host.h](./ArduinoBasic_CardKB/host.h)（`EXTERNAL_EEPROM`）を編集します。
2. [ArduinoBasic_CardKB/ArduinoBasic_CardKB.ino](./ArduinoBasic_CardKB/ArduinoBasic_CardKB.ino) を開きます。
3. Arduino IDE の **ツール** メニューで以下を選択します：
   - **ボード**: `Arduino Pro or Pro Mini`
   - **プロセッサ**: `ATmega328P (3.3V, 8 MHz)`（※16MHz を選ぶと WS2812 LED が白色点灯のままになります）
   - **書き込み装置**: `USBasp`
4. **「スケッチ」→「書き込み装置を使って書き込む」** を実行します（`.hex` のみ作る場合は **「コンパイル済みバイナリを出力」**）。

---

## 3. 外付け EEPROM（24LC256）へ 27 本を一括書き込みする

外付け EEPROM（I2C アドレス `0x50`）を接続している場合、ミニゲーム 20 本＋マンデルブロー 5 本＋追加サンプル 2 本（`3dmaze`・`lifegame`）の **全 27 本（19,418 B）** を約 1.5 秒で一括書き込み＆全バイト照合できます。

### 手順 1：一括書き込みローダー（`ExtEEPROM_GameLoader`）を書き込む

```powershell
cd "<リポジトリのルートフォルダ>"
avrdude -c usbasp -p m328p -B 4 -U flash:w:ExtEEPROM_GameLoader\ExtEEPROM_GameLoader.ino.eightanaloginputs.hex:i
```

書き込み後、マイコンが自動起動して 24LC256 への書き込みとベリファイを実行します。  
OLED 画面に **`WRITE & VERIFY OK!!`** と表示されたら成功です。

> [!NOTE]
> `ERR: NO 24LC256(0X50)` と表示される場合は、外付け EEPROM の電源および `SDA (A4)` / `SCL (A5)` の配線を確認してください。

### 手順 2：Arduino BASIC 本体を書き戻す

外付け EEPROM のデータはマイコンの Flash を書き換えても消えません。続いて BASIC 本体を書き戻します。

```powershell
avrdude -c usbasp -p m328p -B 4 -U flash:w:ArduinoBasic_CardKB\ArduinoBasic_CardKB.ino.eightanaloginputs.hex:i
```

### 手順 3：実機で起動する

1. 電源を入れると `Arduino BASIC` / `1280 bytes free` が表示されます（`SAVE+` の自動実行を止めたい場合は電源投入時に `ESC` キーを押したまま起動してください）。
2. `DIR` と入力して `Enter` を押すと、**2 列ページ選択メニュー**が開きます（ヘッダに空き容量と選択中ファイルサイズを表示）。
3. `↑` `↓` `←` `→` で移動、`Fn+←`/`→`・`TAB` でページ切替、**`Enter` で即 `LOAD`＋`RUN`**、**`Space` で `LOAD` のみ**、**`Shift+DEL` で確認付き削除**、**`ESC` で終了**します。

---

## 4. Web シミュレータからカスタム `.eep` / `.ino` を作る場合

[simulator/index.html](./simulator/index.html) の **「EEPROM (1KB/32KB)」タブ** を使うと、自分で作った BASIC プログラムを含むオリジナルの書き込みデータを生成できます。

- **内蔵 EEPROM（`.eep` / 1KB）の書き込み例**：
  ```powershell
  avrdude -c usbasp -p m328p -B 4 -D -U eeprom:w:internal_eeprom.eep:i
  ```
  （※`-D` を付けることで Flash 上の BASIC 本体を消さずに内蔵 EEPROM のみ書き換えられます）
- **外付け EEPROM（24LC256）のカスタム一括書き込み**：
  シミュレータの **「⚡ 24LC256書込スケッチ(.ino)」** から `ExtEEPROM_GameLoader.ino` をダウンロードし、Arduino IDE でコンパイル・書き込みしてください。

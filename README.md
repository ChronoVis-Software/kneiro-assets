# kneiro-assets

KiraNeiro の CLI（`kneiro apply` / `kneiro shape`）で作った図形を、**テキスト（ops JSON）だけ**で溜めて、見て・再利用するための超軽量ギャラリー。

> KiraNeiro の動画ギャラリーとは別物です。こちらは「部品（図形など）」の置き場です。

## ライセンス

範囲ごとに異なります。詳細は [`LICENSE`](LICENSE)。

| 範囲 | ライセンス |
|---|---|
| 作品（`common/**`）、作品から生成する目録（`index/**`）、`manifest-ids.txt`、テスト用の最小作品（`scripts/test/fixtures/**`） | **CC0-1.0**（[`LICENSES/CC0-1.0.txt`](LICENSES/CC0-1.0.txt)）。自由に使えます |
| ビューア（`viewer/kit.js`・`index.html` など。KiraNeiro 本体コードの派生物） | [`LICENSE-VIEWER.txt`](LICENSE-VIEWER.txt)（閲覧・試聴・ローカル利用のみ。再配布・改変・リバース禁止） |
| それ以外（`scripts/`〔fixtures を除く〕・`viewer/app.js` など） | MIT（`LICENSE`） |

第三者部品は [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

**外部からの Pull Request・作品の投稿は当面受け付けません**（検査が `viewer/kit.js` を実行するため。「既知の限界」参照）。不具合の報告は [Issues](https://github.com/ChronoVis-Software/kneiro-assets/issues) へお願いします。

**We are not accepting pull requests or work submissions from outside contributors for now.** Please report bugs in [Issues](https://github.com/ChronoVis-Software/kneiro-assets/issues).

## 見る・聴く

公開ページ <https://chronovis-software.github.io/kneiro-assets/> を開く。手元の複製を見るときは、このリポジトリのフォルダで `python -m http.server --bind 127.0.0.1` を実行して <http://127.0.0.1:8000/> を開く（`--bind` を指定しないと同じネットワークの他の端末にも公開される）。`index.html` を `file://` で直接開くと作品は読み込めない。ビューアは同じ配信元の目録 `index/` と作品ファイルを取得して表示し、ほかの配信元とは通信しない。図形は Canvas で表示する（効果音の作品があれば WebAudio で試聴できる）。kind・タグで絞り込み（タグのボタンは使用数の多い40語と「すべて表示」）、1ページ60件で表示し、ops JSON のコピーと CLI での取り込み例が出る。題名とタグはブラウザの言語（下の「言語」）で表示し、画面の文言は日本語。

描画と音の生成は KiraNeiro 本体と**同じコード**（図形生成・効果音生成）をバンドルして使うので、CLI の `kneiro shape` が出す PNG と画素が一致する（最初の4件で確認）。

## 構成

```
common/manifest.json            旧一覧（生成物。manifest-ids.txt の作品だけ）
common/<genre>/<id>.json        1作品＝1ファイル
manifest-ids.txt                旧一覧に載せる作品の id（1行1id・500件まで）
index/index.json                全件の目録の親（生成物）
index/<言語>/<連番>.json        全件の目録の分割ファイル（生成物）
```

`genre` は `backdrop`・`prop`・`character`・`effect`（迷うものは `prop`）。`common/` は言語に依存しない作品の置き場。言語に依存する作品はまだ無い（足すときは `LICENSE` の範囲と検査も直す）。

## 使う（取り込む）

作品ファイル `common/<genre>/<id>.json` の `ops` が、そのまま `kneiro apply --ops` に渡せる封筒（`{"version":1,"ops":[ちょうど1個の add_*]}`）。

配布している KiraNeiro の CLI の AI-GUIDE がこのスクリプトを使うため、引数と出力の行の形は後方互換に保つ。`list` は作品ファイルを直接読む。語は `--lang` の言語の行に加えて英語の題名・タグ・keywords にも当て（行は指定言語のまま）、指定言語の行だけで当たる作品を id 順に先に出し、残りを id 順に続ける。出力は100行までで、打ち切りと、読めずに飛ばした作品の件数は標準エラーに出る（語か `--genre` で絞る）。

**探して取り出す（`scripts/use-item.mjs`。Node 標準のみ・通信なし。手元の複製の `common/` を読む）**:

```sh
node scripts/use-item.mjs list 冬 --lang ja                          # 1作品1行（path | 題名 | タグ …）。--genre でも絞れる
node scripts/use-item.mjs get prop/peach.json --out <複製の外>/ops.json  # apply・kneiro shape に渡せる ops ファイルを書く
```

`get` は `--start`・`--end`（ms）、`--cx`・`--cy`・`--size`、`--color <旧RRGGBB>=<新RRGGBB>`（`#` なし。くり返し可）を受け付け、使っている色を表示する。`fit: "cover"` の背景は `--canvas <幅>x<高さ>` が必須で、下の拡大と最背面への移動まで1ファイルに書く（1ファイル1背景。複数は `--ops` を繰り返して指定する）。`cover` でない `backdrop/` の作品にも最背面への移動を足す。

手で取り出すときは次のようにする。

```sh
node -e "process.stdout.write(JSON.stringify(require('./common/prop/peach.json').ops))" > ops.json
node kneiro.mjs apply my.kneiro --ops ops.json --dry-run
node kneiro.mjs apply my.kneiro --ops ops.json
```

### 背景の拡大（`fit: "cover"`）

`fit: "cover"` の作品（背景）は、取り込んだだけでは画面を埋めないので、追加した後に拡大する。**縦長の画面（9:16 〜 約1:1.94。一辺が画面の幅の2倍以内になる範囲）専用**。絵が正方形の枠の中央部分にしか無く、拡大の上限が画面の2倍なので、横長や、それより細長い画面（9:19.5 など）は覆えない。この範囲の外（4:5・横長・より細長い画面）では自動で拡大しない。

意味は「一辺が画面の高さの約1.03倍の正方形を中央に置く」。1080x1920 の場合:

```sh
node kneiro.mjs apply my.kneiro --ops ops.json          # 1. 追加する
node kneiro.mjs get objects my.kneiro                  # 2. 追加した図形の id を調べる
```

```json
{"version":1,"ops":[{"op":"set_transform","ids":["<図形の id>"],"x":-450,"y":-30,"width":1980,"height":1980}]}
```

この JSON を `fit.json` に保存し、`node kneiro.mjs apply my.kneiro --ops fit.json` を実行する（3.）。`x`・`y` も必ず指定する。`apply` は確認を求めるので、対話でない環境では `--yes` を付ける。

### 利用側の約束

- 作品の一覧は、全件の目録 `index/`（下の「全件の目録」）か、旧一覧 `common/manifest.json`（`kneiro-asset-manifest/1`）から取得し、各項目の `path`（`common/` 内の相対パス。`..` と絶対 URL は拒否する）をたどる。作品ファイルの直接 URL は保証しない。
- `common/manifest.json` に載るのは `manifest-ids.txt` の作品（500件まで）だけで、全作品ではない。全作品は `index/` にある。
- 知らない `schema` の目録・manifest は、取得失敗と同じに扱う。不正な項目は1件ずつ飛ばす。
- 互換: 利用側が無視できる欄の追加は版（`schema`）を上げない。意味や読み方が変わる変更は `schema` を変える。

**時刻は取り込み側で調整する**: 作品の時刻は正規化してある（`start_time_ms=0`、図形は `end_time_ms=duration_ms`、効果音は `end_time_ms` なし・`track: "main"`）。長さ 3 分近くの元の時刻をそのまま持たないので、通常のプロジェクト（既定 120 秒）では `time_invalid` にならない。ただし

- プロジェクトより長い図形（例: 5 秒の図形を 1 秒のプロジェクトへ）は `time_invalid`（実測）。`end_time_ms` を書き換える。
- 同じトラックに効果音を重ねて足すと `audio_overlap`（実測。エラーに `bgm` レーンの案内が出る）。足す前に `start_time_ms`（必要なら `track`）を書き換える。

図形の表示時間・位置も、取り込み時に好みの値へ直す。

## 作品の形式（schema `kneiro-asset/1`）

1作品＝1ファイル `common/<genre>/<id>.json`。

| フィールド | 内容 |
|---|---|
| `schema` | `"kneiro-asset/1"`（互換のための版） |
| `id` | 英小文字・数字・`-`、64 字以内。ファイル名（拡張子除く）と一致。全体で一意（`manifest` は使えない） |
| `kind` | `shape` / `shape_composite` / `line` / `line_composite` / `sound` |
| `title` | 8言語の辞書。各80字以内 |
| `tags` | 8言語それぞれの配列。件数は言語間でそろえて1〜10件、各30字以内、言語内で重複なし。`en` は小文字英数字と `-`。**同じ順番で対応させる**（n 番目はどの言語でも同じ意味） |
| `keywords` | 任意。検索だけに使う語（読み・別表記・言い換え）。書くなら8言語すべての配列で、各1〜12件・30字以内・言語内で重複なし。`tags` と違って順番の対応はなく、画面には出さない。収録作品にはすべて付ける |
| `orientation` | `portrait` / `landscape` / `square`。`backdrop` は必須、他は任意 |
| `fit` | 任意。`"cover"` だけ。図形で `orientation` が `portrait` の作品のみ |
| `author` / `license` / `created` | 作者・作品ごとの利用条件・作成日（`YYYY-MM-DD`） |
| `duration_ms` | 作品の長さ。効果音は実際の尺と一致が必須 |
| `kneiro_cli_min` | 任意。作った時点の CLI 版 |
| `ops` | apply 互換の封筒（上記） |

**向きのタグ**: `orientation` のある作品は、各言語のタグに下の語を同じ位置に入れる。これらは予約語で、欄のない作品のタグには使えない。向きの判定はタグでなく `orientation` を見る。横長・正方形の作品の拡大指定は、その作品を足すときに決める。

| 値 | ja | en | ar | de | es | ko | pt-BR | zh-TW |
|---|---|---|---|---|---|---|---|---|
| `portrait` | 縦長 | portrait | طولي | Hochformat | vertical | 세로 | vertical | 直向 |
| `landscape` | 横長 | landscape | عرضي | Querformat | horizontal | 가로 | horizontal | 橫向 |
| `square` | 正方形 | square | مربع | quadratisch | cuadrado | 정사각형 | quadrado | 正方形 |

**言語**: `ja`・`en`・`ar`・`de`・`es`・`ko`・`pt-BR`・`zh-TW`。端末の言語は、(1) 完全一致 (2) 主言語が同じコード（`ja-JP`→`ja`、`es-419`→`es`、`zh-*`→`zh-TW`、`pt-*`→`pt-BR`） (3) どれでもなければ `en`、の順で寄せる（大文字・小文字は区別しない）。欠けた言語は `en` → `ja` で代える。

`common/manifest.json` は生成物（`kit_sha256` と、`manifest-ids.txt` の各作品の id・`path`・kind・title・tags・keywords・orientation・author・created・license・duration_ms・fit。id 順。0件でも置く）。

### 全件の目録 `index/`

- 親 `index/index.json`（`kneiro-asset-index/1`）: `kit_sha256`・全件数 `count`・言語ごとの分割ファイルの `path`（`index/` からの相対）・`sha256`・`count`。`path` は `<言語>/<連番>.json` で連番は 1 から順、`sha256` は小文字の16進64桁（違う目録は形式の不正として扱う）。
- 分割 `index/<言語>/<連番>.json`（`kneiro-asset-index-part/1`）: `items`。id 順で1ファイル500件まで・1MB まで、1項目1行。欄は旧一覧と同じで、`title`・`tags`・`keywords` はその言語と `en` だけ（`en` は `en` のみ）。項目の `path` は `common/` からの相対。
- 読む側は分割ファイルを `?v=<sha256>`（古いキャッシュを避ける指定）で取得し、件数が親と違えば失敗とする。`sha256` は分割ファイルの版の識別で、内容の照合は任意。
- 上限: 親 64KB、分割 1MB・500件、1言語 20 分割（1万件）。超える生成は `build-index` が失敗にする。
- KiraNeiro のギャラリーは、`index/` を読めないとき（通信の失敗・404・形式の不正・上限超え・件数の不一致）は旧一覧に戻る。

プレビュー: `shape`・`shape_composite`・`sound` は描画・試聴できる。`line` 系は JSON の検査（構造のみ）とコピーだけ（プレビュー未対応）。

## 作品を足す・検査する（Node 20 以上・標準ライブラリのみ）

作品の追加・検査・`index.html` の再生成は、ローカルで自分の確認のために行う用途です（`LICENSE-VIEWER.txt` 第1条）。再生成した `index.html` は他者へ配布しないでください。

`apply` 用の ops（動画づくりで使ったもの・新しく作ったもの）から作る: `node scripts/add-item.mjs --from <ops.json> [--index N] --id <id> --genre <genre> --meta <meta.json> [--orientation portrait] [--fit cover]`（時刻を正規化して `common/<genre>/<id>.json` を作る。`license` は `CC0-1.0`）。`meta.json` は `{"title":{8言語},"tags":{8言語の配列},"keywords":{8言語の配列}}`（`keywords` は欄としては任意だが、収録する作品には付ける。無いとテストが落ちる）。同じ作品の絵を描き直すときは `node scripts/add-item.mjs --replace --from <ops.json> --id <id> --genre <genre> [--index N] [--duration-ms N]` で絵と尺だけを差し替える（題名・タグなど他の欄は既存のまま）。作ったあと・差し替えたあとに下を実行する。

作品ファイルは 200KB まで、`common/manifest.json` は 1MB・1000件まで（アプリが読める上限。超えると検査が落ちる）。旧一覧に載せる id は `manifest-ids.txt` で固定し、500件まで（一覧が無い・重複・作品の無い id・501件以上は、何も書かず失敗する）。旧一覧が90万バイトを超えると警告する。作品を消すときは、先にその id を `manifest-ids.txt` から消す。

```sh
node scripts/build-index.mjs          # common/ を検査 → common/manifest.json・index/・index.html を生成
node scripts/build-index.mjs --check  # 生成物が最新か（古ければ失敗）
node --test "scripts/test/*.test.mjs"
```

検査は構造（id・kind と op の一致・封筒・時刻の正規化など）に加えて、KiraNeiro 本体の正規化・検証関数（`normalizeShapeSpec`・`normalizeCompositeSpec`・`validateSoundSpec`）を通す。本体の文法が変わって古い作品が受理されなくなったら、ここで検出される。

語の意味の確認の対象は `node scripts/list-words-to-check.mjs [--known <表.tsv>]... [--by-work] [--lang <言語,...>]` で書き出す（読み取りのみ）。`origin/main` と比べて変えた作品（未コミットと `main` だけの commit を含む）の題名・タグ・`keywords` を、既定では `言語<TAB>語`（ja・en 以外、`--known` の表にある組を除く）で出し、`--by-work` は作品ごとの全8言語を `id・言語・語・判定・由来` で出す。表は1列目が言語・2列目が語・3列目が指すもの・5列目が判定の TSV（3列目も判定も空の行は確認済みにしない）。件数・作品 id・直す判定の語が残る警告は標準エラーに出る。

明白な卑語は `node scripts/check-bad-words.mjs --lists <git 管理外のフォルダ> [--fetch]` でふるう。全作品の題名・タグ・`keywords` を、公開の一覧2つ（下記）の8言語分と照合し、当たり（作品 id・言語・語・当たった一覧の語・一覧名）と要約（作品・語・一覧・確認済みで除いた件数）を出す。終了コードは 0=未確認の当たりなし、1=あり、2=検査できなかった。`--fetch` は、フォルダに無い一覧だけを固定した commit から取得する（このスクリプトが通信するのはこのときだけ）。一覧は毎回 sha256 を照合し、git の管理下のフォルダへは取得しない。

- 照合は単語一致（大文字小文字・全角半角・区切りの違いは吸収）。語の区切りが無い ja・ko・zh-TW は、一覧の2文字以上の語の部分一致も見る。en の一覧は LDNOOBW の分だけ、他の言語の語にも当てる。
- 当たった語が問題ないと確かめたら、`scripts/bad-words-allow.tsv` に `言語・語・理由` の行を足す。一覧の commit を上げるときは、表を全件見直す。
- **この検査に通っても、語の意味や固有名の確認は省けない**。拾えないもの: 意味の取り違え、固有名・商標、複合語・活用形（ドイツ語など）、接頭辞や母音記号の付いた形（アラビア語）、かな・カナなどの表記違い、他の言語に混じる英語の卑語のうち LDNOOBW の en に無いもの、記号で伏せた形（`a$$` など）に括弧・句読点・かなが接したもの。繁体字は V2 の一覧に頼る（LDNOOBW の zh は主に簡体字）。作品の `id`・`author` は検査しない。
- 一覧はこのリポジトリに含めない（再配布しない）。出典: [LDNOOBW — List of Dirty, Naughty, Obscene, and Otherwise Bad Words](https://github.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words)（CC BY 4.0）、[LDNOOBW V2](https://github.com/LDNOOBWV2/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words_V2)（CC0-1.0 の表記。元データには他の許諾のものが含まれる）。

`index.html` は作品を埋め込まず、`index/` で一覧を作り、作品ファイルはカードが画面に近づいたときに取得する。作品由来の文字列は `textContent` だけで表示する。

## 下見する（メンテナ専用）

```sh
node scripts/preview.mjs <ops.json|作品.json>... --out <git 管理外のフォルダ> --cli <kneiro.mjs のあるフォルダ> [--meta <題名のフォルダ>] [--cover <id,...>]
```

図形・線の作品や登録前の候補を、KiraNeiro の CLI で 1080×1920 のプロジェクト（中間色の背景）に取り込み、1枚12件以下の一覧画像 `sheet-NN.png` と対応表 `index.tsv` を出す。一覧画像の各作品には、境界線と、`index.tsv` の `no` と同じ通し番号（左上）が描かれる。`fit: "cover"` の作品と `--cover` の候補は、背景の拡大までして描く。`--cli` のフォルダには `kneiro.mjs`・`kneiro-render.mjs` と `@napi-rs/canvas`（`npm install --prefix . @napi-rs/canvas@1.2.1`）が要る。効果音は対象外。CLI が失敗したときは、原因の作品の id（特定できなければ、そのシートの作品の id の一覧）も表示する。

## ビューアの核を作り直す（メンテナ専用）

```sh
node scripts/build-kit.mjs   # viewer/entry.ts → viewer/kit.js（rolldown。生成元の commit を kit.meta.json に記録）
node scripts/build-index.mjs
```

`viewer/entry.ts` は chronovis 内の KiraNeiro のソースを相対 import するため、**このリポジトリ単体では `kit.js` を再生成できない**（生成済みの `viewer/kit.js` があれば、作品の追加・検査・`index.html` 生成は単体で動く）。バンドルに入る外部パッケージは `perfect-freehand` のみ（`kit.meta.json`）。`kit.js` は本体コードの派生物で、`LICENSE-VIEWER.txt` の許諾のもとにある。単体で実行すると、`build-kit.mjs` は理由を示して終了コード 2 で終わる。

**利用側が無視できる任意のキー（`keywords` など）を足すときは、schema の版を上げない**。利用側の意味や読み方が変わるキーを足すときは版を上げる（`kneiro-asset/2`）。このリポジトリの検査は未知の最上位キーを拒否するので、キーは検査・生成の対応と一緒に足す（作品だけに足すと全作品が不合格になる）。`license` は SPDX 識別子で、現在受け付けるのは `CC0-1.0` だけ（`scripts/lib.mjs` の `ALLOWED_LICENSES`）。CC0 以外の作品を受けるときは検査と LICENSE を直す。`kneiro_cli_min` は任意（CLI が版を出すようになったら必須化を再検討する）。

## 本体との apply 互換の確認（メンテナ専用）

```sh
node scripts/verify-apply.mjs   # 全作品を kneiro apply --dry-run に通す
```

`build-index` の検査は図形・効果音の spec を本体の関数に通すが、op 直下のキー・値の全部は見ない（line 系は構造のみ）。apply できることの最終確認はこちら。作品を足す・直したときは両方を実行する。このリポジトリには CI を置いていない（下記）。ここは手元（メンテナの環境）でだけ行う。

## 既知の限界

- `viewer/kit.js` は minify 済みで人が読めない。`build-index` は `kit.meta.json` の sha256 と照合する（差し替え検出）が、検査は `vm` で kit.js を実行する。そのため**外部の PR は受け付けず、CI も置かない**。受け付けるようにするときは、kit.js の変更を CODEOWNERS 管理にし、CI では信頼できるハッシュ固定の版だけを使うように設計し直す。
- 試聴の実再生（WebAudio）は未自動化（PCM 生成のみ自動確認）。
- 作品内の音は seed 固定でも、本体の生成アルゴリズムが変われば変わりうる（`kit.meta.json` の `a_projects_head` が生成元）。

## 収録基準

次をすべて満たす作品だけを収録する（人が判断して守る。検査では強制しない）。

1. 自作で、第三者の素材・個人情報・文字（台詞・字幕・宛先）を含まない。
2. 既存のキャラや作品の模写、ロゴ・ブランドのマスコット（KiraNeiro 自身のものを含む）、特定の自作小説などのキャラは入れない。
3. 特定の動画の外でも、単体で意味が通る。
4. 組み込みの図形・線・効果音を1つ呼ぶだけではない（部品1個の組み合わせは入れない。1部品を `repeat` で並べただけは部品1個）。このため効果音（`add_sound`）は当面収録しない。
5. CC0 で手放してよい。
6. 実際に取り込んだ結果を、人が見て（音は聴いて）確認した。

PNG・WAV は置かない（ops から再生成できる。サイズと権利のため）。

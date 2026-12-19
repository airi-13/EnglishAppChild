> このファイルは、公開リポジトリに置くための版です。パスワード・トークン・APIキー・本番のURL・他のプロジェクトの名前・問題集の内容は、書いていません。

# 引き継ぎ書：えいご道場（英単語・短文の学習Webアプリ）

作成日: 2026-12-10 ／ 対象: この作業を、別の場所（別のチャット・別の担当）で続ける人
※ **この書類には、パスワード・トークン・APIキーは書いていません。** 置き場所と、作り直し方だけを書いています（第9章）。

---

## クイックリンク（まず、ここを見てください）
| 用途 | リンク／場所 |
|---|---|
| **アプリ（生徒・先生共通）** | `https://english-app-child.（アカウントのサブドメイン）.workers.dev/`（正確なURLは、Cloudflareの「Workers & Pages」→ `english-app-child` で確認） |
| 管理者ログイン | 上のURLで、ID `admin`（パスワードは、利用者が決めたもの）。忘れた場合は、ログイン画面の下の「先生（管理者）でパスワードを忘れた方」 |
| 生徒ログイン | 上のURLで、先生が登録したID・パスワード |
| **GitHubリポジトリ** | https://github.com/airi-13/EnglishAppChild |
| コミット履歴（送信状況の確認） | https://github.com/airi-13/EnglishAppChild/commits/main |
| リポジトリの設定（Private化はここ） | https://github.com/airi-13/EnglishAppChild/settings |
| GitHubトークンの管理・削除 | https://github.com/settings/personal-access-tokens |
| Cloudflareダッシュボード | https://dash.cloudflare.com/ →「Workers & Pages」→ `english-app-child`（変数・シークレット・ビルド履歴）／「Storage & Databases」→「D1 SQL Database」→ `english_app_child`（データベース・コンソール） |
| Gemini APIキーの作成・削除 | https://aistudio.google.com/apikey |
| 取り込み用の問題データ | （管理者が、別に保管。リポジトリには、入れていない） |

## 1. 何を、なんのために作っているか
- **目的**: 小・中学生が、英単語と短文（英→日、日→英）を練習するWebアプリ。これまでは、NotebookLMで、先生が個別に対応していた学習を、Webシステムに移す。
- **要件**: 生徒は、先生が発行したID・パスワードでログイン。回答はすべて記録され、管理者（先生）が、正答率・間違えた問題・利用頻度を確認できる。AIは、Gemini。
- **学習の流れ**: 級・段（20級〜1級、初段〜15段の35個。各40問）と、方向（英日／日英）、開始番号を選ぶ → 5問を出題（全問に回答）→ 間違えた問題だけ、空欄補充 → 補足説明／やさしい解説と確認テスト → まとめ（覚える単語リスト）→ 続きの5問、級・段が終わったら次へ。
- **役割分担**: 出題の流れ・記録・集計・完全一致の判定は、プログラム。AIは、採点（意味の近さ）・補足・解説・確認テストの作成だけ。AIが失敗しても、学習は止まらない（かんたん採点に切り替わる）。生徒のID・氏名は、AIに送らない。
- **進め方の方針（利用者の希望）**: できるだけ無料・GitHub中心。操作は、できるだけ私（AI）が実行し、利用者には、どうしても本人しかできないことだけを依頼する。画面・説明は、日本語、子どもにもやさしく。

## 2. 現状のひとことまとめ
**アプリ本体は完成し、最新の変更まで、GitHubへ送信済み（公開も、ビルド成功を確認）。残っているのは、①問題データの登録、②安全面の仕上げ（トークン削除・Private化・Geminiキー）、③実際に使っての内容確認。**

### できていること
| 項目 | 状態 |
|---|---|
| アプリ本体（生徒の画面・管理者の画面・AI連携） | 完成。Cloudflare Workers + D1 で動作 |
| 公開 | GitHubに送ると、Cloudflareが自動で公開（Workers Builds）。最新の送信分は、**ビルド成功を確認済み**。公開後の最初のアクセスで、データベースが新形式へ自動変換される（問題0件のとき。同時アクセスにも強くした）。あわせて、使われていない16段〜20段の行も、自動で取り除かれる。**本番のD1での、実際の変換結果は、Cloudflareツールが使えず、未確認** |
| 管理者の初期設定 | 完了（管理者IDは `admin`。パスワードは、利用者が決めたもので、私は知らない） |
| 英日・日英で、別の問題集を持てる | 完了（データベースも、取り込みも、画面も） |
| 問題データ 2,740問 | 4つのPDFから作成。CSV完成（`questions_import.csv`）。検証済み |
| Gemini混雑（503）時の、別モデルへの自動切り替え | 完了・公開済み |
| 管理画面: 問題の確認・修正・追加・削除、問題のCSVダウンロード | 完了・公開済み |
| 管理画面: 生徒の登録・停止・再開・パスワード再発行・**削除**（IDの入力で確認） | 完了・公開済み |
| 先生用マニュアル | `docs/manual.md`（公開済み） |
| 自動テスト | Node 66件 合格。ブラウザ操作テスト（Chromium）全項目合格（管理者パスワードの追加機能を含む）。全2,740問の空欄生成チェックと、140セットの通し練習も合格 |

### まだ、できていないこと（優先順）
| # | 内容 | 担当 | 状態 |
|---|---|---|---|
| 1 | **問題データ（2,740問）を、本番のデータベースに登録** | 利用者（管理画面）または、Cloudflareツールが使えるときのAI | **未実施** |
| 2 | ~~手元にだけある最新の変更を、GitHubへ送る~~ | AI | **完了**（最新は、第3章のコミット）。今後、変更を送るときは、第7章の手順 |
| 3 | GitHubトークンの**削除**（チャットに貼られた2つ） | 利用者 | 未実施 |
| 4 | リポジトリを**Private**に変更 | 利用者（トークンの権限では、AIはできない） | 未実施（いまは Public） |
| 5 | Geminiの**新しいAPIキー**の確認と、有料プランの検討 | 利用者 | 未確認（過去に貼られたキーは、削除が必要） |
| 6 | 「AI接続チェック」の再実行（混雑時の自動切り替えの確認） | 利用者（管理画面） | 未実施（以前は、採点テストが503で失敗） |
| 7 | 管理者パスワードを忘れている場合の再設定 | 利用者 | パスワード不明（第6章） |
| 8 | 実際に、生徒として解いてみて、問題の内容（空欄の答え）を確認 | 利用者 | 未実施 |
| 9 | ~~追加機能（管理者パスワード再設定・変更）の、ブラウザ操作テストと、マニュアル追記~~ | AI | **完了** |

---

## 3. リンク・ID・置き場所（秘密ではないもの）
| 項目 | 値 |
|---|---|
| **アプリのURL（生徒・管理者共通）** | `https://english-app-child.（アカウントのサブドメイン）.workers.dev/`（正確なURLは、Cloudflareの「Workers & Pages」→ `english-app-child` で確認） |
| **GitHubリポジトリ** | https://github.com/airi-13/EnglishAppChild （所有者 `airi-13`、ブランチ `main`、**現在 Public**） |
| GitHubの最新コミット（送信済み） | `bf429e6`（2026-12-10）「16段〜20段を取り除く（初段〜15段までの35個の級・段に）」（Cloudflareのビルド成功を確認済み）。その前: `6f6eaa8`「データベース自動変換を、より確実に」、 `a2101ed`「管理者パスワードの再設定・変更、csv_to_sql.py」、 `03c3563`「生徒アカウントの削除、問題を1問ずつ追加、問題の確認・修正、先生用マニュアル、英日・日英の別問題、Gemini混雑時の自動切り替え」 |
| Cloudflare Worker名 | `english-app-child`（`wrangler.toml` の `name` と、Workers Buildsのプロジェクト名が、一致している必要がある） |
| D1データベース | 名前 `english_app_child`（アンダースコア）／ID `57fce339-ada7-4222-a5aa-85e03c165173`／バインド名 `DB` |
| 自動公開 | Cloudflare「Workers & Pages」→ `english-app-child` → Workers Builds（GitHub連携。pushするたびに、自動でビルド・公開）。ビルド結果は、GitHubのコミットの「Checks」にも出る |
| Cloudflareの変数（秘密） | Worker → Settings → Variables and secrets（**Production**）に、`GEMINI_API_KEY` と `SETUP_TOKEN` を、**Secret**として登録（値は、第9章） |
| Cloudflareの変数（公開してよい設定） | `wrangler.toml` の `[vars]`: `AI_MODE=gemini`、`GEMINI_MODEL=gemini-flash-latest`、`AI_TIMEOUT_MS=25000`、`AI_MAX_RETRIES=2`、`COOKIE_SECURE=1`、`SESSION_DAYS=30`、`TZ_OFFSET_HOURS=9`、`PBKDF2_ITERS=30000`。任意: `GEMINI_FALLBACK_MODELS`（切り替え先を固定。`off` で無効） |
| **触らないもの** | 同じCloudflareアカウント・同じGitHubアカウントにある、**このアプリ以外のプロジェクト**（Worker・D1・リポジトリ）。このアプリの名前（`english-app-child`、`english_app_child`）のものだけを扱う |

### ファイルの場所
このリポジトリの中身が、アプリ本体です（`wrangler.toml`、`src/`、`public/`、`test/`、`scripts/`、`docs/`、`python-version/`）。
| 名前 | 内容 |
|---|---|
| `docs/manual.md` | 先生用マニュアル |
| `docs/deploy.md` | 公開の手順 |
| `docs/design.md`・`docs/test_report.md`・`docs/er_diagram.mermaid` | 設計・テスト結果・データベースの図 |
| `python-version/` | 旧: Python/Flask版（手元のパソコンで動かす版。参考用。Cloudflare版とは別物） |
| **問題データ（CSV）と、その作成記録** | 問題集の内容にあたるため、**公開リポジトリには入れていません。** 管理者が、別に保管しています（取り込みは、管理画面の「問題データ」から）。形式は、`docs/manual.md` と `README.md` を参照 |

---

## 4. 作業環境の制約（ハマりやすい点）
- **作業フォルダが、頻繁に消える**: AIの作業環境の、一時フォルダ（`/tmp` など）は、ツール呼び出しの間でも、初期化されることがある。**永続する場所に、作業・保存すること。**
- **Cloudflareの操作ツール**（D1の実行、Workerの一覧など）は、ターンによって、「使えない」と返ることがある。使えるときに、まとめて行う。**Workerのデプロイ・シークレット登録のツールは、そもそも無い**（デプロイは、GitHubへのpushで行う）。
- **GitHubのコネクタは、使えない**（見つからない）。代わりに、実行環境から `git` で送る（`github.com` は、つながる）。`rsync` は、無い。
- **ネットワーク**: `github.com`・`api.github.com` は、つながる。`*.workers.dev`（本番アプリ）、Gemini API は、つながらない（確認できていない／名前解決に失敗）。したがって、AIが、本番の画面を直接テストすることは、できない。
- 一時ファイル `cut -c` など、バイト単位で文字を切るコマンドは、日本語を壊す。Pythonで切ること。
- GitHubへ送るには、**Contents: Read and write の権限のあるトークン**が必要（細かい権限のトークンは、作るときに、明示的に権限を追加しないと、読み取り専用になる）。

## 5. 技術構成と、設計の判断
```
ブラウザ ──▶ Cloudflare Workers（src/）──▶ D1（SQLite互換）
                  │  └──▶ Gemini API（採点・解説。失敗時は、かんたん採点）
                  └── 画面（public/）も同じWorkerが配信
```
- 依存ライブラリなし（`package.json` に依存なし）。Node 22以上でテストする。
- 主なソース: `src/index.js`（入口・API）、`engine.js`（出題フロー）、`ai.js`（Gemini連携・再試行・別モデル切り替え）、`stats.js`（集計）、`importer.js`（CSV取り込み）、`questions.js`（問題の確認・修正・追加・削除・書き出し）、`auth.js`、`schema.js`（テーブル定義と、旧形式からの自動変換）、`prompts.js`、`textnorm.js`（答えの照合）。画面: `public/app.js`。
- **データベース**: `questions` は、`(level_id, direction, seq)` が一意。`direction` は `en2ja`／`ja2en`（向きごとに別の問題集）。`levels` に、向きごとの件数（`total_en2ja` など）を保存。旧形式（`direction` なし）で、問題が空のデータベースは、**最初のアクセスで、自動で新形式へ変わる**（問題が入っている旧形式は、変えずに止まる）。
- **無料枠への配慮**: D1は、1日の読み取り・書き込み行数に上限（超えるとその日は失敗）。そのため、集計は直近N日（既定30日）に限る・索引は最小限・件数は保存。Workersの無料プランは、1リクエスト10ミリ秒のCPU時間 → パスワードのハッシュ（PBKDF2）は3万回（約5ミリ秒）。CSV取り込みは、1回250行まで（画面が200行ずつ送る）。
- **セキュリティ**: Origin/CSRF確認、ログイン失敗のロック（5回で10分）、セキュリティヘッダー、入力のエスケープ、AIへの入力は「データ」として渡す。初期設定は、`SETUP_TOKEN` を知る人だけ。
- **AIの採点**: 完全一致は、プログラムで判定。AIは、言い換えの許容など。`gemini-flash-latest` 既定。503/429/通信失敗のときは、同じキーで使える別のflash系モデルを探して試す（最大2つ）。それでも失敗したら、代替採点。

### 問題データ（2,740問）の作り方と、注意
- 元: 4つのPDF（OCRのテキスト層つき）。英日＝1周目（英文が出題、和文は空欄つき）、日英＝2周目（和文が出題、英文は空欄つき）。**PDFには、空欄の答えが書かれていない**ので、空欄に入る語と、もう一方の文の全体を、**AI（私）が補った**。本の解答と、違う語になっている問題が、ある可能性がある。
- 範囲: 20級〜1級、初段〜15段。本の索引（単語番号 1〜1370）とも一致しており、**この本の全単語**。**16段〜20段は、この本にないため、アプリからも削除した**（級・段は、全部で35個）。**8級・7級は、文ではなく、不規則動詞の表**（8級27問・7級23問。3つの活用形⇔意味）。
- 作業記録（`questions_work.zip`）: `parse_all.py`（PDF→文字位置から問題を取り出す）、`labels_*.txt`（空欄の答えのラベル）、`assemble.py`（組み立て・検証）、`irregular.py`、`make_csv.py`。**注意**: CSVは、その後、手で7問を直した（会話の区切り「―」、句点の欠け等）。ラベルには、反映されていない。直すときは、**CSVか、管理画面を、正とすること**。
- CSVの列: `級・段,方向,番号,英文,和文,英単語,日本語の単語,文法メモ`。英単語・日本語の単語は、**文の中にそのまま含まれる語**（空欄にする部分）。

## 6. 認証まわり（現状の注意）
- 管理者ID: `admin`。**パスワードは、利用者が決めたもので、AIは知らない。** 忘れている場合の再設定手段:
  1. **（実装済み・公開済み）** ログイン画面の「先生（管理者）でパスワードを忘れた方」→ `SETUP_TOKEN` と新しいパスワードで、再設定。GitHubへ送って、公開されたあとに使える。
  2. ログイン画面のリンクが使えない場合: CloudflareのD1コンソールで、次を実行 → アプリを開くと、初期設定画面が出る（`SETUP_TOKEN` が必要）。
     `DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role='admin'); DELETE FROM users WHERE role='admin';`
- `SETUP_TOKEN` も不明な場合: Cloudflare → Worker → Settings → Variables and secrets で、新しい長い文字列に、置き換えて保存。
- 生徒の本人によるパスワード変更は、**未実装**（管理者の「PW再発行」のみ）。

---

## 7. GitHubへの送信（手元の最新版と、GitHubは、**現在、一致**しています）
このリポジトリが、最新のソースです。今後の変更は、ここで行い、テスト（第8章）に通してから、次の手順で、送ります。

送信のしかた（AIが行う場合。トークンは、環境変数で渡し、保存しない）:
```
cd /tmp && rm -rf repo && git clone -q https://github.com/airi-13/EnglishAppChild.git repo && cd repo
GITHUB_TOKEN='（Contents: Read and write のトークン）' python3 scripts/publish_github.py --update --sync-from （新しい版のフォルダ） --yes --user-name "airi-13" --user-email "airi-13@users.noreply.github.com" --message "（変更の説明）"
```
このスクリプトは、新しいフォルダの中身をコピー（`.env`・`*.db` などは除外）→ 秘密情報の混入を確認（見つかれば、中止）→ commit → push を行う。送信後は、GitHubのコミットの Checks で、`Workers Builds: english-app-child` が success になるのを確認する（約1〜2分）。
**コミットのメールアドレス**: 利用者自身が作った最初の3コミットに、Gmailアドレスが載っている（Publicの間は、誰でも見える）。Privateにすれば、解決する。

## 8. 動作確認・開発コマンド（`eigo-dojo/` の中で。Node 22以上）
| 目的 | コマンド |
|---|---|
| 自動テスト（66件） | `node --test --test-concurrency=1 "test/*.test.mjs"`（または `npm test`） |
| ブラウザ操作テスト（Chromium） | `SHOTS=/tmp/shots python3 test/ui.py`（Playwright。約2分） |
| 問題CSVの検証（書き込まない） | `node scripts/validate-csv.mjs 問題.csv` |
| 全問題の空欄生成・全級段の通し練習 | `node scripts/check-real-data.mjs 問題.csv` |
| 公開スクリプトのテスト | `python3 scripts/test_publish.py` |
| 主な処理のCPU時間の目安 | `node scripts/measure-cpu.mjs` |
| 手元で動かす（簡易モード・AIなし） | `npm run dev`（http://127.0.0.1:5050） |
| 問題をSQLで直接投入（通常は不要） | `python3 scripts/csv_to_sql.py 問題.csv 出力フォルダ`（`00_migrate.sql` は、**旧形式のデータベース専用**。すでに新形式なら、実行しない。実行前に、`SELECT COUNT(*) FROM pragma_table_info('questions') WHERE name='direction'` で確認） |

## 9. 秘密情報の扱い（この書類には、書いていません）
| もの | どこにあるか／どうするか |
|---|---|
| Gemini APIキー | Cloudflareの `GEMINI_API_KEY`（Secret）。**過去にチャットへ貼られたキーは、漏えい扱い。** Google AI Studioで、削除して、新しいキーを作り、Cloudflareに登録し直す。生徒が使う本番では、**有料プラン**（課金を有効にしたもの）を推奨（無料枠は、回数が少なく、入力が改善に使われることがある） |
| `SETUP_TOKEN` | Cloudflareの Secret。利用者が決めた長い文字列。忘れた場合は、新しい値に置き換える |
| 管理者パスワード | 利用者が決めたもの。データベースには、ハッシュでしか入っていない |
| **GitHubトークン** | **チャットなどに、貼ったものは、すべて、GitHubの Settings → Developer settings → Personal access tokens で、削除すること。** 新しく渡すときは、Fine-grained token で、`EnglishAppChild` だけ・**Contents: Read and write**・有効期限を短く、にする |
| 生徒のパスワード | 登録時に、1度だけ画面に出る。再表示は、できない（「PW再発行」で作り直す） |

## 10. 引き継ぎ先の、最初の一手（チェックリスト）
1. リポジトリのルートで、`node --test --test-concurrency=1 "test/*.test.mjs"` を実行し、66件合格を確認（作業環境の確認）。
2. 利用者に、**GitHubのトークン（Contents: Read and write）**を、もらい、第7章の手順で、未送信の変更を送る。ビルド成功を確認。
3. 問題の登録: 利用者に、管理画面で `questions_import.csv` を取り込んでもらう（「問題データ」→「CSVファイル」→「取り込む」。1〜2分）。成功表示は、「2740問を取り込みました」。登録後の、各級・段の件数は、「英日40／日英40」（8級は27、7級は23）。Cloudflareツールが使えるときは、D1で件数を確認できる:
   `SELECT COUNT(*) FROM questions;`（2740）、`SELECT name,total_en2ja,total_ja2en FROM levels ORDER BY order_no;`
4. 管理画面の「AI接続チェック」→「AIにつながっています」の確認。
5. 利用者に、GitHubトークンの削除・リポジトリのPrivate化・Geminiキーの更新を依頼。
6. 生徒1人を登録して、実際に解いて、問題内容を確認 → 直すべき問題は、管理画面の「問題を確認・修正する」で直す。
7. （任意）追加機能のブラウザ操作テストと、マニュアルの追記。将来の案: 生徒の自分によるパスワード変更、問題の削除・追加の履歴。

## 11. 並行して進めるときの注意
- 複数の場所から、同じ `main` へ送ると、衝突する。**送信は、1か所に、まとめる**か、送る前に、必ず最新を取得（`git clone` し直す）すること。
- 問題データは、**本番の管理画面か、`questions_import.csv` を正**にする。ラベル（`questions_work.zip`）を直しても、本番には反映されない。
- 本番のデータベースへの直接操作（SQL）は、元に戻せない。実行前に、対象の件数を、確認する。他のプロジェクトのWorker・D1・リポジトリには、触れない。
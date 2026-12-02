<p align="center">
  <img src="../public/app.png" alt="Dory のロゴ" width="120" />
</p>

<h1 align="center">Dory</h1>

<p align="center">
  <a href="https://sourceforge.net/projects/dorystudio/">
    <img src="https://b.sf-syn.com/badge_img/4073857/oss-rising-star-white?achievement=oss-rising-star" alt="SourceForge Rising Star Award" width="125" />
  </a>
  <a href="https://sourceforge.net/projects/dorystudio/">
    <img src="https://b.sf-syn.com/badge_img/4073857/oss-users-love-us-white" alt="SourceForge Users Love Us Award" width="125" />
  </a>
</p>

<p align="center">
  <a href="../README.md">English</a> ·
  <a href="./readme-cn.md">简体中文</a> ·
  <a href="./readme-es.md">Español</a> ·
  <a href="./readme-jp.md">日本語</a>
</p>

**Dory は、人と AI エージェントが協力してデータを分析するワークスペースです。**

<p align="center">
  <a href="#macos-に-homebrew-でインストールする"><b>🍺 Homebrew でインストール</b></a> ·
  <a href="https://github.com/dorylab/dory/releases"><b>🍎 macOS 版をダウンロード</b></a> ·
  <a href="https://github.com/dorylab/dory/releases"><b>Windows 版をダウンロード</b></a> ·
  <a href="#クイックスタート"><b>📦 クイックスタート</b></a> ·
  <a href="https://www.getdory.dev/docs/deploy/self-hosting"><b>🏠 セルフホスティング</b></a> ·
  <a href="./mcp.md"><b>MCP ガイド</b></a> ·
  <a href="./github-knowledge-connector.md"><b>GitHub ナレッジコネクター</b></a> ·
  <a href="./contributing.md"><b>🤝 開発に参加</b></a> ·
  <a href="https://github.com/dorylab/dory"><b>⭐ GitHub でスターを付ける</b></a>
</p>

アカウントを作成せずに試せます。ログイン画面で **アカウントなしで Dory を試す** を選択してください。

![Dory の SQL IDE に表示されたデータテーブル、SQL エディター、クエリの実行結果](../public/actions.png)

Dory では、SQL を書いてデータベースの中身を調べ、結果を確認できます。チームの指標定義や検証済みの SQL を参照して、最初の分析をエージェントに任せることもできます。

レポートの結論をもう少し掘り下げたいときは、グラフから元の SQL と実行結果を開けます。使い慣れたエディターで集計条件を変えてクエリを再実行し、新しい結果を同じレポートに反映できます。

Dory は日常の SQL クライアントとして使えるほか、Claude Code、Codex CLI などの MCP 対応エージェントがデータベースを操作するための実行環境にもなります。

## Dory を使う理由

AI エージェントは SQL を書き、スキーマを調べ、データに関する質問に答えられます。実務では、チャットで回答を得たあとも分析が続きます。

チームが次に必要とするのは、たとえば次のような作業です。

- 実際に実行された SQL を読む
- クエリが返した結果セットを確認する
- 誤りのあるクエリを修正する
- 結果をグラフにしたり、エクスポートしたりする
- 複数のステップにわたる調査の経緯を残す
- SQL ワークスペースで分析の続きを進める

Dory はこうした一連の作業を支えます。

## Dory の仕組み

Dory の画面からも、エージェントからも、共通のデータベース機能を使えます。

- 人は Dory を SQL クライアントとして使い、SQL の作成、スキーマの参照、クエリの実行、結果の絞り込み、グラフの作成、クエリの保存を行います。
- エージェントは MCP 経由で接続先を一覧し、スキーマを調べ、読み取り専用の SQL を実行します。タブを作成してデータベース上の作業を整理することもできます。
- エージェントの作業は編集可能なワークスペースに保存されます。人はそこから該当するクエリと結果を開き、分析を引き継げます。

たとえば、Hacker News Rankings ナレッジベースでは、ドメインの順位をトップ 10 に入った投稿数で決めると定めています。同じ投稿が何度トップ 10 に入っても、1 件として数えます。

![Hacker News Rankings ナレッジベースに登録されたランキングの集計ルール](../public/readme/hn-knowledge.png)

レポートで「分析を続ける」を選ぶと、Work でグラフを見ながら追加の質問ができます。たとえば、最後の週に BBC が 2 位に上がったのなら、「その 7 日間にトップ 10 に入った BBC の投稿はどれですか？」と尋ねられます。

![Work の左側で BBC の投稿について質問を入力し、右側で Hacker News の最終週のドメイン別ランキングを確認している画面](../public/readme/hn-work.png)

<details>
<summary>例を見る：Hacker News のレポートから SQL を開き、結果をレポートに反映する</summary>

エージェントがすべてのスナップショットを集計し、ドメイン別ランキングのレポートを作ります。最後の週の順位を調べるには、グラフのもとになった SQL を開き、集計期間をデータセットの最後の 7 日間に変更します。再実行すると、GitHub は 19 件で引き続き首位、BBC は 5 件で、全期間の 5 位からその週の 2 位に上がりました。

![Hacker News の全スナップショットを集計したドメイン別ランキングのレポート](../public/readme/hn-report.png)

![SQL エディターで集計期間を最後の 7 日間に変更し、実行結果を確認している画面](../public/readme/hn-sql.png)

![同じレポートのグラフに最後の 7 日間のランキングを反映した画面](../public/readme/hn-updated.png)

</details>

## 一般的なデータベース MCP サーバーとの比較

| 機能 | 一般的なデータベース MCP サーバー | Dory |
| --- | ---: | ---: |
| エージェントによる SQL の実行 | ✅ 対応 | ✅ 対応 |
| スキーマの探索 | ✅ 対応 | ✅ 対応 |
| 編集可能な SQL タブ | ❌ 非対応 | ✅ 対応 |
| 結果セットの永続化 | ❌ 非対応 | ✅ 対応 |
| グラフとフィルター | ❌ 非対応 | ✅ 対応 |
| 人によるレビュー | 一部対応 | ✅ 対応 |
| クエリの保存とワークスペースの状態保持 | 一部対応 | ✅ 対応 |
| 日常の SQL クライアントとしての利用 | ❌ 非対応 | ✅ 対応 |

## ✨ 主な機能

### エージェントの作業を引き継げるワークスペース

エージェントがデータベースで行った作業は、チャットが終わってもワークスペースに残ります。

- エージェントが作成した SQL タブを開く
- SQL、結果セット、フィルター、グラフ、保存された作業内容を確認する
- 生成された SQL を自分で修正し、再実行する
- 同じワークスペースで Agent Run の途中から作業を再開する

### Claude Code・Codex CLI 向けの Desktop MCP

Dory Desktop はローカルの MCP エンドポイントを提供します。外部エージェントは、トークンを手動でコピーせずに Dory のデータベース接続を利用できます。

- Claude Code、Codex CLI などの MCP 対応クライアントを接続する
- 接続先の一覧表示、スキーマの探索、保存済みクエリの参照、読み取り専用 SQL の実行といった Dory の機能を使う
- Desktop MCP の認可は Dory に任せ、利用者はトークンを操作せずに接続する

### 人が使う SQL ワークスペース

- 複数の結果セットを扱えるタブ式の SQL エディター
- テーブル、列、データベースオブジェクトを参照できるスキーマブラウザー
- 分析の再利用に役立つクエリの保存機能
- クエリの実行履歴とワークスペースの作業状態の保持

### スキーマエクスプローラー

テーブルとその関連を示す対話型の図で、初めて使うデータベースの構造を確認できます。

- 主キー、外部キー、スキーマをまたぐテーブルの関連を表示できます。
- テーブルの検索やスキーマでの絞り込みができ、すべての列を表示するか、キーだけを表示するかを切り替えられます。
- 図を自動で配置し、ウィンドウに収まるように調整できます。図からテーブルを直接開くこともできます。
- スキーマ図全体を PNG または SVG として書き出せます。

![データベースのテーブル、列、テーブル間の関連を示したスキーマ図](../public/schema-graph.png)

### 結果セット、フィルター、グラフ

- クエリの実行結果を表形式で確認する
- 返されたデータを絞り込み、検索して内容を確認する
- ワークスペース内でクエリ結果をグラフにする
- 結果セットと、そのもとになった SQL の対応を保つ

### スキーマを理解する AI アシスタント

Dory の AI アシスタントは、実際のデータベースのスキーマと編集中のクエリを参照して動作します。

- 自然言語から SQL を生成する
- 現在のタブで SQL を書き換え、修正し、内容を説明する
- 接続中のデータベースのスキーマとクエリの文脈を参照する
- SQL ワークスペースで作業しながら AI の支援を受ける

### クエリの保存と分析の再利用

- 再利用したい SQL を保存する
- 接続先やワークスペースごとにクエリを整理する
- 人もエージェントも、過去の作業を引き継いで分析を進める
- チャットでのやり取りが終わっても調査の経緯を残す

### 対応データベース

Dory はさまざまなデータベースドライバーに対応する SQL クライアントです。一部のデータベースには専用の機能も用意しています。

| データベース | 対応状況 |
| --- | --- |
| <img src="../apps/web/public/images/logos/clickhouse.svg" alt="" width="18" height="18" /> ClickHouse | ✅ 専用の運用機能にも対応 |
| <img src="../apps/web/public/images/logos/postgresql.svg" alt="" width="18" height="18" /> PostgreSQL | ✅ 対応 |
| <img src="../apps/web/public/images/logos/neon.svg" alt="" width="18" height="18" /> Neon | ✅ 対応 |
| <img src="../apps/web/public/images/logos/supabase.svg" alt="" width="18" height="18" /> Supabase | ✅ 対応 |
| <img src="../apps/web/public/images/logos/cloudflare.svg" alt="" width="18" height="18" /> Cloudflare D1 | ✅ 対応 |
| <img src="../apps/web/public/images/logos/mysql.svg" alt="" width="18" height="18" /> MySQL | ✅ 対応 |
| <img src="../apps/web/public/images/logos/mariadb.svg" alt="" width="18" height="18" /> MariaDB | ✅ 対応 |
| <img src="../apps/web/public/images/logos/sqlite.svg" alt="" width="18" height="18" /> SQLite | ✅ 対応 |
| <img src="../apps/web/public/images/logos/duckdb.svg" alt="" width="18" height="18" /> DuckDB | ✅ 対応 |
| <img src="../apps/web/public/images/logos/sqlserver.svg" alt="" width="18" height="18" /> SQL Server | ✅ 対応 |
| <img src="../apps/web/public/images/logos/oracle.svg" alt="" width="18" height="18" /> Oracle | ✅ 対応 |
| <img src="../apps/web/public/images/logos/snowflake.svg" alt="" width="18" height="18" /> Snowflake | ✅ 対応 |

### ClickHouse 専用の運用機能

ClickHouse を運用するチーム向けに、監視や権限管理を行える専用画面を用意しています。

- スロークエリ、エラー、アクティブユーザー、レイテンシー、スループットを監視する
- ユーザー、データベース、クエリの種類、期間を組み合わせて絞り込む
- `GRANT` や `CREATE USER` を毎回手書きせずに、ユーザーとロールを管理する
- `ON CLUSTER` を使ってクラスタ全体の権限を操作する

![クエリの実行状況とレイテンシーを表示した ClickHouse の監視ダッシュボード](../public/monitor-overview.png)

<a name="クイックスタート"></a>

## 🚀 クイックスタート

### macOS に Homebrew でインストールする

```bash
brew install dorylab/dory/dory
```

### Docker で起動する

Docker をインストールした環境で、次のコマンドを実行して Dory Web を起動します。

```bash
docker run -d --name dory \
  -p 3000:3000 \
  -e DS_SECRET_KEY="$(openssl rand -base64 32 | tr -d '\n')" \
  -e BETTER_AUTH_SECRET="$(openssl rand -hex 32)" \
  -e BETTER_AUTH_URL="http://localhost:3000" \
  -e DORY_AI_PROVIDER=openai \
  -e DORY_AI_MODEL=gpt-4o-mini \
  -e DORY_AI_API_KEY=your_api_key_here \
  -e DORY_AI_URL=https://api.openai.com/v1 \
  -e NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=false \
  -e DORY_INIT_USER_EMAIL=admin@getdory.dev \
  -e DORY_INIT_USER_PASSWORD=admin \
  dorylab/dory:latest
```

デフォルトの管理者アカウントは次のとおりです。

ユーザー名：`admin@getdory.dev`

パスワード：`admin`

`DORY_INIT_USER_EMAIL` と `DORY_INIT_USER_PASSWORD` で初期管理者アカウントを設定します。メール認証を有効にするには、`NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=true` を設定し、`RESEND_API_KEY` と検証済みの送信元アドレスを `EMAIL_FROM` に設定してください。

### Docker Compose でセルフホストする

Docker Compose でセルフホストすると、Dory は専用の PostgreSQL インスタンスと永続ボリュームを使用します。

```bash
cp docker-compose.env.example .env
# .env を編集し、シークレットとパスワードの仮の値をすべて置き換えます。
docker compose up -d
```

セルフホストの手順は、[セルフホスティングガイド](https://www.getdory.dev/docs/deploy/self-hosting)を参照してください。

## 🧩 Dory Agent Skill

Codex、ChatGPT、Claude など、Agent Skills に対応したクライアントに Dory スキルをインストールできます。

```bash
npx skills add https://github.com/dorylab/skills --skill dory
```

このスキルは、Dory の使いどころや MCP ツールの呼び出し方、SQL・実行結果・分析で得た知見を編集可能なワークスペースに残す方法をエージェントに伝えます。実際のデータベースを利用するには、別途 MCP の設定が必要です。

## 🔗 Dory CLI と MCP

### Desktop MCP

Dory Desktop に組み込まれたローカル MCP を使うと、API トークンを手動でコピーせずに、エージェントから Dory の接続先を利用できます。

[Dory MCP ガイド](./mcp.md)では、次の接続方法を説明しています。

- **Desktop MCP** は Dory Desktop でローカルの HTTP エンドポイントを有効にする方法です。認可は Dory が自動で管理します。
- **CLI MCP** は `@getdory/cli` を使い、スタンドアロンの stdio またはヘッドレス環境の HTTP ランタイムで接続する方法です。
- **Hosted bridge** は `mcp login` と `mcp bridge` を使い、デプロイ済みの Dory Web に接続する方法です。

Desktop MCP を有効にする手順は次のとおりです。

1. Dory Desktop を開きます。
2. **Settings → Agent Access** を開きます。
3. **Enable** をオンにします。
4. 画面に表示されたローカルエンドポイントを MCP クライアントに追加します。

Desktop MCP のデフォルトのアドレスは次のとおりです。

```text
http://127.0.0.1:3318/api/mcp
```

Codex CLI には次のコマンドで追加します。

```bash
codex mcp add dory --url http://127.0.0.1:3318/api/mcp
codex mcp list
```

Claude Code には次のコマンドで追加します。

```bash
claude mcp add --transport http dory http://127.0.0.1:3318/api/mcp
claude mcp list
```

Desktop MCP の認可は Dory が自動で管理します。ローカルの MCP エンドポイントを介して、接続先の一覧表示、スキーマの参照、保存済みクエリの読み込み、テーブルのプレビュー、読み取り専用 SQL の実行ができます。これらの情報は、接続先のデータベースを分析する際に利用できます。

デスクトップ以外の環境やヘッドレス環境では [`@getdory/cli`](../packages/cli/README.md) を使ってください。設定手順は [Dory MCP ガイド](./mcp.md)にあります。

### CLI、ヘッドレス実行、Web ブリッジ

`@getdory/cli` を使うと、デスクトップアプリを開かずに MCP や Dory Actions を利用できます。stdio または HTTP で単独の MCP サーバーを起動し、`--data desktop` でデスクトップ版のデータを使うことも、既存の Dory Web にブリッジで接続することもできます。

MCP クライアントと Dory を同じマシンで使う場合は、stdio で接続できます。

```bash
codex mcp add dory -- npx -y @getdory/cli mcp serve --stdio --data standalone
codex mcp list
```

```bash
claude mcp add dory -- npx -y @getdory/cli mcp serve --stdio --data standalone
claude mcp list
```

ローカルの HTTP サービスを常時運用する場合は、トークンを発行してサーバーを起動します。

```bash
npx -y @getdory/cli mcp token create --data standalone --name "local-http"

export DORY_MCP_TOKEN="dory_mcp_..."

npx -y @getdory/cli mcp serve \
  --http \
  --host 127.0.0.1 \
  --port 3318 \
  --token "$DORY_MCP_TOKEN" \
  --data standalone
```

この HTTP サービスに Codex CLI を接続します。

```bash
codex mcp add \
  --url http://127.0.0.1:3318/api/mcp \
  --bearer-token-env-var DORY_MCP_TOKEN \
  dory
```

この HTTP サービスに Claude Code を接続します。

```bash
claude mcp add \
  --transport http \
  dory \
  http://127.0.0.1:3318/api/mcp \
  --header "Authorization: Bearer $DORY_MCP_TOKEN"
```

ブリッジを使って既存の Dory Web に接続します。

```bash
npx -y @getdory/cli mcp login --url https://your-dory-host
codex mcp add dory-hosted -- npx -y @getdory/cli mcp bridge --url https://your-dory-host
claude mcp add dory-hosted -- npx -y @getdory/cli mcp bridge --url https://your-dory-host
```

ヘッドレス実行とストレージの詳細は [CLI ガイド](../packages/cli/README.md) を参照してください。ホストへの接続には、単体の [MCP ブリッジパッケージ](../packages/mcp/README.md) も使えます。

## 🧠 対応 AI プロバイダー

Dory は AI プロバイダーを切り替えられる構成を採用しています。環境変数を設定するだけで、使うモデルの提供元を変更できます。

| プロバイダー | 環境変数 `DORY_AI_PROVIDER` | 説明 |
| --- | --- | --- |
| OpenAI | `openai` | 標準のプロバイダー。OpenAI 公式 API を利用 |
| OpenAI 互換 | `openai-compatible` | OpenAI 互換 API を提供するサービス |
| Anthropic | `anthropic` | Anthropic 公式の Claude モデル |
| Google | `google` | Google の Gemini モデル |
| Qwen（Alibaba） | `qwen` | DashScope の OpenAI 互換エンドポイント経由で Qwen を利用 |
| xAI | `xai` | xAI の Grok モデル |

## 🗺️ ロードマップ

- [Dory のロードマップ](../ROADMAP.md)
- [GitHub ディスカッション #35](https://github.com/dorylab/dory/discussions/35)

## ⚙️ 技術スタック

- Next.js + React + Tailwind
- Drizzle ORM
- AI SDK による複数モデルの統合
- PGlite
- Resend
- shadcn/ui
- Monaco Editor

## 🎯 対象ユーザー

- データエンジニア
- データアナリスト
- データベース基盤チーム
- データベースの実行環境を必要とするエージェント開発者
- ClickHouse の運用チーム

## データの保存先

Dory Desktop では、SQL タブや保存済みクエリなどのワークスペースデータを端末に保存します。Docker Compose でセルフホストした場合、ワークスペースデータはその環境の PostgreSQL に保存されます。AI リクエストは、ワークスペースまたはデプロイ先に設定されたプロバイダーに送信されます。

## 📄 ライセンス

Dory は [Apache-2.0 ライセンス](../LICENSE)で公開されているオープンソースソフトウェアです。

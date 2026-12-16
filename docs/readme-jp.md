<p align="center">
  <img src="../public/app.png" alt="Dory" width="96" />
</p>

<h1 align="center">Dory</h1>

<p align="center"><strong>人と AI エージェントが協力してデータを分析するワークスペース</strong></p>

<p align="center"><a href="../README.md">English</a> · <a href="./readme-cn.md">简体中文</a> · <a href="./readme-es.md">Español</a> · 日本語</p>

<p align="center">
  <a href="https://sourceforge.net/projects/dorystudio/"><img src="https://b.sf-syn.com/badge_img/4073857/oss-rising-star-white?achievement=oss-rising-star" alt="SourceForge Rising Star 賞" width="125" /></a>
  <a href="https://sourceforge.net/projects/dorystudio/"><img src="https://b.sf-syn.com/badge_img/4073857/oss-users-love-us-white" alt="SourceForge Users Love Us 賞" width="125" /></a>
</p>

Dory は、データベースの構造を調べ、クエリを実行し、結果をグラフにできる SQL クライアントです。Work では、チームで決めた指標の定義に沿って、AI エージェントにデータの分析とレポートの作成を依頼できます。

[🌐 オンラインで試す](https://app.getdory.dev/sign-in) · [💻 デスクトップ版をダウンロード](https://github.com/dorylab/dory/releases) · [📦 クイックスタート](#クイックスタート) · [🔗 Codex・Claude Code と接続](#外部エージェントとの接続) · [🏠 セルフホスト](https://www.getdory.dev/docs/deploy/self-hosting)

アカウント登録なしで試せます。ログイン画面で「**アカウントなしで Dory を試す**」（英語表示では **Try Dory without an account**）を選んでください。

## ✨ SQL Client

複数のタブで SQL を編集し、エディターの下で実行結果を確認できます。よく使うクエリは保存しておけます。レポートのグラフに使われた SQL も、同じエディターで開けます。

![Dory のデータベースエクスプローラー、タブ付きの SQL エディター、クエリの実行結果](../public/actions.png)

| 作業 | Dory でできること |
| --- | --- |
| データベースの構造を調べる | テーブル、列、その他のオブジェクトを参照し、主キー、外部キー、スキーマをまたぐテーブル間の関連を図で確認できます。 |
| クエリを書く | 複数のタブで SQL を編集できます。AI アシスタントに、現在のクエリとスキーマを踏まえた説明、書き換え、修正を依頼できます。 |
| 結果を分析する | 複数の結果セットを確認し、行の検索や絞り込み、グラフの作成、データのエクスポートができます。 |
| 過去の作業を活用する | 実行履歴を参照し、よく使うクエリを保存できます。エージェントが残した SQL タブや実行結果も開けます。 |

<details>
<summary>スキーマ図と ClickHouse 向けの機能を見る</summary>

スキーマ図では、テーブルの検索、スキーマによる絞り込み、キー列のみの表示ができます。図は PNG または SVG でエクスポートできます。

![テーブルの列とテーブル間の関連を示すスキーマ図](../public/schema-graph.png)

ClickHouse では、スロークエリ、エラー、レイテンシー、スループットを確認できます。クエリの実行状況をユーザーやデータベースで絞り込んだり、ユーザー、ロール、クラスター全体の権限を管理したりできます。

![ClickHouse のクエリ実行状況とレイテンシーを表示する監視画面](../public/monitor-overview.png)

</details>

## 🎯 Work → ナレッジベース → レポート

**Work** でサンプルデータソース **Hacker News Demo** を選び、エージェントに次のように質問します。

> 全期間を通じて、Hacker News のトップ 10 に入った投稿が多かったのはどのドメインですか？ 上位 5 ドメインとそれぞれの投稿数を棒グラフで示したレポートを作成してください。

エージェントはナレッジベース **Hacker News Rankings** の集計ルールを使います。同じ投稿が複数の時点でトップ 10 に入っていても、そのドメインの投稿として数えるのは 1 回だけです。

<details>
<summary>🧠 プロジェクトのナレッジベースで集計ルールを見る</summary>

![Hacker News Rankings のナレッジベースにある投稿の数え方とドメインの順位付けの定義](../public/readme/hn-knowledge.png)

</details>

全期間のレポートでは、GitHub が 110 件で首位、BBC が 5 位でした。

![全期間に Hacker News のトップ 10 に入った投稿を重複なく数えたドメイン別ランキング](../public/readme/hn-report.png)

**最後の 7 日間では順位が変わるでしょうか。** レポートで「**SQL Workspace を開く**」を選び、グラフの集計期間をデータセットの最後の 7 日間に絞ります。投稿の重複を除く条件はそのままで、クエリを再実行します。

![SQL エディターで最後の 7 日間に絞り込み、ドメイン別の投稿数を確認する画面](../public/readme/hn-sql.png)

新しい集計結果で同じレポートのグラフを差し替えます。「**レポートを更新**」を選び、要約とグラフの内容が一致していることを確認してから保存します。GitHub は 19 件で首位を維持し、BBC は 5 件で 2 位に上がりました。

![最後の 7 日間で GitHub が 1 位、BBC が 2 位になったことを示す更新後のレポート](../public/readme/hn-updated.png)

BBC の 5 件はどんな投稿だったのでしょうか。レポートで「**分析を続ける**」を選ぶと **Work** に戻り、レポートを見ながらエージェントに質問できます。

<details>
<summary>Work で追加の質問をする画面を見る</summary>

![Work の左側に BBC の投稿についての質問、右側に現在のレポートが表示されている画面](../public/readme/hn-work.png)

</details>

<a name="クイックスタート"></a>

## 🚀 クイックスタート

🍺 **macOS** では Homebrew でインストールできます。

```bash
brew install dorylab/dory/dory
```

**macOS と Windows** では[インストーラーをダウンロード](https://github.com/dorylab/dory/releases)することもできます。Dory を開き、ログイン画面で「**アカウントなしで Dory を試す**」を選び、データベース接続を追加します。

接続したら、SQL ワークスペースで最初のクエリを実行してみてください。Work でデータソースを選び、普段 SQL で調べていることをエージェントに質問することもできます。チーム独自の指標の定義は、プロジェクトのナレッジベースに登録しておくと分析に使えます。

### 対応データベース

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

<a name="外部エージェントとの接続"></a>

## 🔗 外部エージェントとの接続

Codex CLI、Claude Code などの MCP 対応クライアントから、Dory に設定済みのデータベース接続を利用できます。エージェントはスキーマの確認、保存済みクエリの参照、読み取り専用 SQL の実行ができ、後から開けるようにクエリをデスクトップのワークスペースに残せます。

1. Dory Desktop の「**設定 → MCP**」を開き、「**有効化**」をオンにします。
2. 表示されたローカル MCP アドレスをコピーします。以下のコマンドは既定のアドレスを使っています。
3. 利用するクライアントのコマンドを実行します。

**Codex CLI**

```bash
codex mcp add dory --url http://127.0.0.1:3318/api/mcp
codex mcp list
```

**Claude Code**

```bash
claude mcp add --transport http dory http://127.0.0.1:3318/api/mcp
claude mcp list
```

接続できたら「Dory で利用できる接続の一覧を見せてください。そこから 1 つ選ぶので、どんなテーブルがあるか教えてください」と尋ねてみてください。

**🧩 Dory Agent Skill のインストール（任意）。** このスキルは、Dory のツールの使い方をエージェントに伝えます。データベースにクエリを実行するには MCP 接続の設定も必要です。

```bash
npx skills add https://github.com/dorylab/skills --skill dory
```

スタンドアロン CLI、ヘッドレス実行、既存の Web 環境へのブリッジ接続については、[MCP ガイド](./mcp.md)と [CLI ドキュメント](../packages/cli/README.md)を参照してください。

## Dory アプリの開発

[エージェントで開発](./apps/guide/ja/agent.md) · [初めてのアプリ](./apps/guide/ja/quickstart.md) · [SDK と開発ガイド](./apps/guide/ja/index.md)

## ⚙️ セルフホストとデータの保存先

Dory Desktop は SQL タブや保存済みクエリなどのワークスペースデータを端末内に保存します。Docker Compose でセルフホストする場合、保存先はデプロイ先の PostgreSQL です。AI へのリクエストは、ワークスペースまたはデプロイ先で設定したモデルプロバイダーが処理します。

リポジトリのルートで設定ファイルをコピーし、シークレットとパスワードを設定してからサービスを起動します。

```bash
cp docker-compose.env.example .env
# .env を編集し、シークレットとパスワードの仮の値を置き換えます。
docker compose up -d
```

`DORY_AI_PROVIDER` で OpenAI、Anthropic、Google Gemini、Qwen、xAI、OpenAI API 互換サービスを選べます。デプロイの手順と環境変数の設定は[セルフホストガイド](https://www.getdory.dev/docs/deploy/self-hosting)を参照してください。

## 🤝 プロジェクトとコミュニティ

[公式サイト](https://www.getdory.dev) · [GitHub ナレッジコネクター](./github-knowledge-connector.md) · [🗺️ ロードマップ](../ROADMAP.md) · [ディスカッション](https://github.com/dorylab/dory/discussions) · [コントリビューションガイド](./contributing.md)

📄 Dory は [Apache-2.0 ライセンス](../LICENSE)のオープンソースソフトウェアです。

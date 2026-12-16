# ツールチェーン仕様

Kit は `dory.config.json` の `backend.language` を読みます。現在登録されているのは `typescript` だけです。他の言語は `UNSUPPORTED_BACKEND_LANGUAGE` で終了します。

アダプターは環境検出、ソース検査、契約生成、ビルド、監視対象の列挙を担当します。隔離環境で Zod を評価し、JSON Schema 2020-12 の制限された形式で `contractVersion: 1` の契約を出力します。大きな整数は文字列にします。将来のコンパイラーも同じ契約と型生成を使えます。

[architecture.runtime](architecture.runtime.md) · [backend.generated](backend.generated.md) · [backend.contracts](backend.contracts.md)

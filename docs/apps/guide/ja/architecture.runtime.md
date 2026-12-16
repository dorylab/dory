# ランタイム仕様

ホストは配布マニフェストのランタイムと ABI を確認します。現在は `javascript` ABI 1 のみ対応し、別プロセスの QuickJS が呼び出しごとに新しいメモリを使います。未知の ABI は有効化前に拒否されます。

`backend/index.js` は最大 4 MiB、`backend/contract.json` は最大 1 MiB です。ダイジェストはファイルの内容、パス、ランタイム、ABI、正規化した契約を対象とします。モックは開発時のみ影響します。Python、Rust、Go は将来の設計候補です。アプリから処理系をインストールできません。

[architecture.capabilities](architecture.capabilities.md) · [backend.runtime](backend.runtime.md) · [backend.packaging](backend.packaging.md)

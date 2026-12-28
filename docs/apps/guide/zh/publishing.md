# 审核与发布

数据源正式发布前，选择非 `local.*` 的稳定 ID，填写发布者和 `package.json` 的 `description`，将两份锁文件与新版本号提交到 `main`。获得发布授权后再执行工作流。

```bash
gh workflow run ci.yml --ref main -f publish=true
```

工作流测试并打包 macOS arm64、Linux x64 和 Linux arm64，生成校验和与来源证明并发布到 GitHub。首次上架时，将生成的 `<id>.registration.json` 和 `<id>.manifest.json` 提交到 [dorylab/dory-apps](https://github.com/dorylab/dory-apps) 的 `catalog/requests/`。维护者审核仓库、工作流、清单和权限。

审核通过后由 App Center 集中签署目录。常规版本校验通过后自动上架。变更权限、来源、工作流或其他审核项需重新提交。校验失败保留上一版目录。保持旧通道不变，插件仓库不保存目录私钥。

相关文档 · [packaging](packaging.md) · [permissions](permissions.md)

# SQL 交还与知识回写验收

Desktop 和自托管 Web 共用 Work 与 Report。验收使用独立工作区、可丢弃的数据库和测试模型。不要把生产查询、真实个人信息或访问令牌放入样本。

## 从一次纠正到新工作

1. 让 Agent 按仓库分析 30 天的 PR 作者人次。在 Work 的查询结果旁编辑 SQL，先按天去重再求和，随后改为按整个观察期去重。以仓库清单为左表，保留零值仓库。运行修改版。
2. 点击「交给 Agent」，检查目标对话、新旧 SQL 和结果集。此时不应调用提炼模型。移除附件后，用户已写的内容仍然保留。重新在修改版上交还，输入「按这版继续」并发送。
3. 核对用户消息中的 SQL 修改附件默认收起。展开后检查修改行和完整 SQL，刷新后仍可重新展开。查看回答下的建议。核对字段依据、定义、适用范围和推断标记。刷新后能重新找到建议。此时其他 Work 仍检索不到草稿。选择「仅本次使用」也不应增加知识版本。
4. 审阅另一条建议。一个匹配库时预选，多个时手选。没有匹配库时可从有权操作的工作区创建或关联，再返回刷新。检查所选数据源与文档范围。第一次不勾选 SQL，预览后确认。保存回执能打开相应版本。
5. 新建 Work，只问「截至 2026 年 12 月 1 日的最后 7 天，每个仓库有多少位 PR 作者？请保留所有仓库。」不传原报告、SQL 或旧对话。核对执行语句、时间范围、结果集和引用版本。
6. 在 Report 的 SQL 修改面板重新做一次。交还独立于更新报告。保存知识时勾选 SQL，然后手动修改文档并恢复旧版。确认恢复会追加版本，SQL 示例和正文一起恢复，原报告的引用仍能打开原版。

| 检查项 | OpenClaw | llama.cpp | Ollama |
| --- | --- | --- | --- |
| 30 天按日累加的人次 | 80 | 12 | 3 |
| 30 天全期去重的人数 | 36 | 10 | 3 |
| 最后 7 天全期去重的人数 | 14 | 4 | 0 |

最后 7 天按日累加的 OpenClaw 对照值为 25。结果正确但缺少采用声明、引用版本或结果集绑定，仍算验收失败。只读过的资料不应标为「已应用」。

## 异常和权限

- 先运行 A 再改为 B，未运行 B 时不能交还为 B。多语句仅选择第二个结果，确认引用不会指向第一个。跨库、跨会话、过期或不可验证时应拒绝。
- 用户发送失败时保留附件和输入。提炼失败只重试建议。若后台恢复时登录已失效，重新登录后再试，队列不保存请求令牌。
- 审阅期间让另一个窗口更新或恢复文档。旧请求应返回 409，保留草稿并要求按最新版本重新预览。篡改预览内容、撤销权限、改项目范围后不能写入。重复确认同一请求只返回原回执。
- 连接器来源保持只读。SQL 带敏感内容或插件结果缺少可验证的快照版本时只允许保存业务规则。保存前仍需人工检查示例中的值。
- 将数据库从上一版迁移至 0078，比较原文、连接和查询关系。重复启动不会重复创建基线。迁移异常时保留原库，修复后再启动。升级之前已丢失的历史无法重建。

## 自动化入口

在仓库根目录执行以下检查。数据库测试默认使用 PGlite，设置 `DORY_GENERATION_TEST_POSTGRES_URL` 后用独立 PostgreSQL 复跑。Web 层的 PostgreSQL 测试读取 `DORY_TEST_POSTGRES_URL`。测试账号需要有创建和删除临时测试库的权限。

```sh
yarn workspace @dory/shared run typecheck
yarn workspace @dory/database run typecheck
yarn workspace web run typecheck
TSX_TSCONFIG_PATH=packages/database/tsconfig.json node_modules/.bin/tsx --test packages/database/scripts/tests/knowledge-writeback.test.ts
yarn test:e2e tests/e2e/work-sql-handoff.spec.ts tests/e2e/report-run-updates.spec.ts tests/e2e/knowledge-proposal.spec.ts tests/e2e/knowledge-history.spec.ts --workers=1
yarn test:e2e:desktop tests/desktop/knowledge-writeback.spec.ts
```

以下命令从 `apps/web` 执行。真实模型测试只接受本机测试服务，会创建临时匿名用户并调用已配置的模型。模型输出可能变化，测试会检查实际执行记录。未设置测试地址和样本时只跑确定性检查。

```sh
yarn tsx --test --test-concurrency=1 scripts/tests/{chat-analysis,chat-context,work-project-scope,role-source-access,knowledge-definition-review,agent-assets,work-documents,work-document-service,knowledge-proposal,sql-handoff}.test.ts
DORY_KNOWLEDGE_TEST_URL=http://127.0.0.1:3186 DORY_WRITEBACK_FIXTURE=sample yarn tsx --test scripts/tests/knowledge-writeback.live.test.ts
DORY_WRITEBACK_ENTRY=report DORY_KNOWLEDGE_TEST_URL=http://127.0.0.1:3186 DORY_WRITEBACK_FIXTURE=sample yarn tsx --test scripts/tests/knowledge-writeback.live.test.ts
```

`sample` 使用内置合成行。也可以将 `DORY_WRITEBACK_FIXTURE` 指向匿名化的 JSON 数组，每行依次包含仓库名、ISO 日期和匿名作者编号。本轮用 GitHub 样本导出的匿名记录。测试结束时清理临时 SQLite 文件。匿名用户、对话、知识及连接元数据会留在服务端测试库，应使用独立的临时应用数据库。

## 本轮验证范围

开发基线为 `b0df86b5`，分支为 `codex/sql-knowledge-writeback`。PGlite 与 PostgreSQL 都执行了知识回写迁移（独立体验版为 0077，合入主分支后为 0078）和数据库层用例。浏览器交互测试覆盖 Work 和 Report 的入口、选库和并发冲突、打开历史引用、恢复旧版。Desktop 离线测试额外用真实应用存储验证并发修改与过期恢复。

真实模型验收通过本机应用接口发起。Work 只存正文，Report 通过 SQL Console 的流式接口执行修订版并保存带 SQL 的版本。两条路径都检查确认前的知识列表、篡改预览被拒、重复确认返回同一回执，以及新对话的执行结果和引用版本。Report 还核对交还后报告版本保持不变。

实测使用 Qwen Plus。Web 读取隔离服务的模型配置。Desktop 在临时用户下通过 OpenAI-compatible 接口配置同一模型。Desktop 运行时用本地开发服务和 Chromium 验证，未安装或打包 Electron。界面测试与模型调用分层执行。若模型选择跳过建议或声明未采用，保留真实状态，不补造引用。

| 检查层次 | 本轮结果 |
| --- | --- |
| Shared、Database、Web | 三个工作区的类型检查通过，Web 改动文件的 ESLint 通过 |
| 数据库 | PGlite 和 PostgreSQL 各 5 项，另有 3 项 PGlite 迁移保护测试通过 |
| 服务和集成 | 93 项通过，覆盖执行校验、范围变化、提炼、确认、并发修改及版本引用 |
| Chromium | 5 项核心交互通过，另行验证 Desktop 离线并发与历史恢复 |
| 真实 Qwen Plus | Web 与 Desktop 两个运行时各完成 Work、Report 两条路径，7 天结果为 14、4、0，成功查询带 v1 引用 |

复验期间曾出现跳过建议和算对结果却漏报引用。现按执行记录定位原问题，多个来源不能唯一匹配时不猜测。模型未说明是否采用时只提醒一次，允许显式不采用。最新样本复验通过，一次成功不能推算其他模型或其他问题的采纳率。

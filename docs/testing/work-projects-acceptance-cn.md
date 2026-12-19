# Work 项目验收

在 Desktop 或自托管 Web 中打开 Work，从侧栏「项目」右侧新建个人项目。项目只对当前工作区的创建者可见。已有会话默认在「未分组」。

## 用两个项目检查资源范围

1. 创建「收入复盘」，选择订单和广告两个数据源。将订单限制到指定数据库，选择财务、营销两个知识库，填写项目指令「使用上海时区，按自然周汇总收入」。刷新页面并重新打开项目设置，核对资源和指令。
2. 点击项目名新建工作。默认使用项目的全部资源。仅保留订单和财务后发起一次分析，再点击「恢复项目范围」。其他工作仍使用各自的选择。
3. 在已产生查询结果的会话中选择「不使用数据源」，保留财务知识库并继续提问。检查旧消息仍可查看，新消息前有上下文分隔提示，模型请求不包含旧查询结果，也不能调用 SQL 工具。知识库关联的连接不会自动加入查询范围。
4. 新建同项目工作，用 `@` 引用先前的报告和查询结果。确认可以引用范围内的成果，其他会话的附件不可用。将原工作移到同样使用订单数据源的「审计」项目。再次打开引用菜单，原成果应已消失。继续提问时不应重放原引用。
5. 让项目引用的一个资源不可用。发送应被阻止，直到明确排除该资源或修复项目设置。若另一个窗口已更新项目，旧版本的保存请求应被拒绝。
6. 在执行期间尝试移动当前工作或删除所在项目。操作应被阻止。执行结束后删除项目，确认会话及成果仍在「未分组」。切换账号或工作区，确认不能查看原账号的个人项目。

## 回归测试

从仓库根目录执行。浏览器测试使用项目的 Playwright 演示环境，界面用例模拟资源与聊天接口，API 用例通过真实服务创建并清理测试资源。

```sh
node --import tsx --test packages/database/scripts/tests/work-projects.test.ts
(cd apps/web && node --import tsx --test scripts/tests/work-project-scope.test.ts scripts/tests/work-document-service.test.ts scripts/tests/chat-analysis.test.ts)
yarn playwright test tests/e2e/work-projects.spec.ts tests/e2e/work-project-api.spec.ts --project=chromium --workers=1
```

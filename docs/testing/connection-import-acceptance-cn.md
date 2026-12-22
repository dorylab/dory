# 从其他应用导入连接的桌面验收

入口在「数据源」列表工具栏和空状态。macOS 与 Windows 的 Electron 主窗口需要有创建连接权限。自托管 Web 不提供本机发现。使用隔离的操作系统账号和测试工作区，样本只用虚构的主机、身份和测试密码。

## 兼容性记录

在 macOS 上用 Dory 的自动发现和预览逻辑只读核对了三种实际配置。TablePro 0.63.0 的预览已关闭「包含密码」，按来源、连接名称或主机地址及数据库类型逐条对应。没有执行导入、测试连接或验证密码。

| 来源 | TablePro / Dory | 预览结果 |
| --- | --- | --- |
| TablePlus 6.8.2 | 3 / 3 | SQLite、ClickHouse、PostgreSQL 各一条。连接内的 Favorites 是收藏数据，无名称时用主机和端口显示 |
| DBeaver 26.0.0 | 7 / 7 | SQLite 一条，MySQL 和 ClickHouse 各三条。六条网络连接都启用了保存密码，普通配置里均无可填入的用户名或密码。ClickHouse 主机可能包含协议或端口 |
| DataGrip 项目配置 | 3 / 3 | ClickHouse、MySQL、PostgreSQL 各一条。已按项目配置读取用户名，客户端具体版本未核实 |

以上为单台机器的结果。两条 SQLite 记录都需要重新选择文件。Windows 列使用模拟的目录布局，macOS 原生写入测试另用独立临时目录、虚构数据与本地 PGlite。手动选择文件不能证明自动发现成功。

| 来源 | macOS | Windows | 应核对的字段与边界 |
| --- | --- | --- | --- |
| TablePlus | Application Support 下的应用目录，含 `Data/Connections.plist` | 在 Roaming 和 Local 的候选应用目录查找 Connections 配置，实际路径及格式待验证 | 二进制及 XML plist、JSON、分组、驱动名、SSH 开关、环境标签。Windows 需要原生样本 |
| Sequel Ace | 应用容器或 Application Support 下的 `Sequel Ace/Data/Favorites.plist` | 不显示 | 收藏分组、SSH、Socket、容器读取权限 |
| DBeaver | `~/Library/DBeaverData/workspace*` | `%APPDATA%/DBeaverData/workspace*` | 项目中的 `.dbeaver/data-sources*.json`、自定义工作区、缺失用户名和网络配置 |
| DataGrip | `~/DataGripProjects` | 用户主目录下的 `DataGripProjects` | 项目中的 `.idea/dataSources.xml` 及同目录的 `dataSources.local.xml`，按 UUID 配对。另可直接选择 XML |
| Beekeeper Studio | `~/Library/Application Support/Beekeeper Studio/app.db` | `%APPDATA%/beekeeper-studio/app.db` | SQLite 只读，核对表名、列名、锁定、WAL 和隧道字段 |
| Navicat | 手选 .ncx | 手选 .ncx | XML 编码、连接类型、证书字段、损坏或受保护文件 |

复核路径可参考 [DBeaver 工作区](https://dbeaver.com/docs/dbeaver/Workspace-Location/)、[Beekeeper Studio 数据位置](https://docs.beekeeperstudio.io/support/data-location/) 和 [DataGrip 数据源设置](https://www.jetbrains.com/help/datagrip/data-sources-and-drivers-dialog.html)。每次实机验收记录系统、客户端版本、安装渠道、发现条数、可保存条数、无法映射的字段和复现步骤。不要提交原始配置文件。

## DBeaver 凭据预览

另在 TablePro 0.63.0 打开和关闭「包含密码」分别预览同一工作区。七行可见字段一致，未显示逐条用户名或密码读取结果。两次均未导入。保存选项和连接数量不能证明密码存在或有效。

Dory 按 [DBeaver 原生认证模型](https://dbeaver.com/docs/dbeaver/Auth-Model-Reference/) 读取预配置里的用户名。仅在用户通过 JSON 按钮直接选择 `data-sources*.json`、启用「包含密码」并确认导入时，才允许为选中的原目标使用预配置的明文密码。选择工作区、改变主机或身份、关闭密码选项时都不能自动带入。手填密码优先。预览仅传递状态和非敏感配置。Dory 不打开 DBeaver 的加密凭据文件。

## 自动化回归

在仓库根目录运行。原生测试需要先编译 Electron。测试夹具将 Electron 的主目录和应用数据目录指向临时目录，使用 Playwright 的桌面测试服务器，不连接外部数据库。

```sh
node --import tsx --test tests/unit/connection-import.test.ts
yarn playwright test --config tests/desktop/playwright.config.ts -g 'DBeaver credential preview'
yarn workspace dory run compile
DORY_TEST_ELECTRON_IMPORT=1 yarn playwright test --config tests/desktop/playwright.config.ts -g 'desktop import reviews|native Electron import'
```

在 PowerShell 中用 `$env:DORY_TEST_ELECTRON_IMPORT = '1'` 设置同一个开关，再运行上述 Playwright 命令。

## 发布前复核

1. 在空工作区首次导入，检查默认勾选「包含密码」。选择多个应用，确认单个损坏文件不会挡住其他来源。取消后列表不变，断网也能查看本机预览。
2. 给同一目标配置两种 TLS 模式。两条应展示差异且默认不选。选择一份或分别保留，检查唯一名称、身份、SSH 跳板、TLS 和驱动选项。重开编辑器确认字段保留。无法保留已识别的安全设置时，应阻止该条。导入期间不发起数据库测试或连接。
3. 补填用户名后重新判断重复。再打开导入时，已有连接默认跳过。预览期间修改源文件、替换已确认的证书或切换组织，旧选择不可继续写入。未明确选择的本地数据库文件、私钥和证书不得被自动读取。
4. 自动发现和目录扫描只迁移配置。直接选择 DataGrip XML 时，仅匹配目标的 PostgreSQL、MySQL、MariaDB 明文 JDBC 地址可带入密码。TablePlus 和 Navicat 仅识别显式的 `PlainTextPassword` 和 `PlainTextSSHPassword` 字段，这两类字段只用合成样本验证过。系统钥匙串、凭据管理器、加密密码和常规 `Password` 属性均不读取为密码。用户可在预览中填入密码。关闭开关、修改目标、切换来源后检查旧密码不会被提交。预览、日志和同步队列中不应出现测试密码或密钥正文。
5. 注入一次保存失败，确认其他条目继续写入，重试只处理失败项。若创建已提交但未收到响应，检查列表后再决定是否重试。验证没有重复写入。
6. 在两端的实际安装包中复核原生文件选择、只读 SQLite、权限拒绝、主窗口退出、登录状态变化和取消操作。自托管 Web 与无创建权限的账号均不应显示入口。

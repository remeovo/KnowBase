# 运行时端口与凭据

主 Compose 的数据服务仅通过本机回环端口供宿主机访问。API 也默认绑定 `127.0.0.1`。远程接入时应通过部署所用的 HTTPS 网关，并限制 API 和数据服务的直接网络访问。Elasticsearch 客户端优先使用 `ELASTICSEARCH_API_KEY`，也支持为本机启动配置 `ELASTICSEARCH_USERNAME` 和 `ELASTICSEARCH_PASSWORD`。

## 初始化或升级

1. 新安装运行 `node deploy/init-local-env.cjs`。脚本生成独立凭据，将仓库根目录的 `.env` 和 `apps/api/.env` 以仅当前用户可读写的权限保存。
2. 已有安装先备份数据卷和当前配置。用 `KNOWBASE_COMPOSE_ENV_FILE=/absolute/path/to/candidate.env node deploy/init-local-env.cjs --compose-only` 生成候选配置。保留数据卷和 RabbitMQ 节点名。为现有 PostgreSQL、MongoDB、RabbitMQ、Neo4j、对象存储及 Elasticsearch 分别轮换凭据，并同步 API 配置。已有 Langfuse 的加密密钥按其迁移流程单独处理。
3. 将管理员自选密码写入仅本人可读的文件，再按 README 执行 `bootstrap:admin`。如需轮换历史管理员，使用原用户名。轮换 JWT 签名密钥后重新登录。已有账号启用评测管理时，按[后台评测权限](rag-offline-regression.md#后台评测权限)显式指定超级管理员。
4. 启动服务后核对监听地址。确认 Elasticsearch 在无凭据时返回 401，使用新凭据能登录、搜索并下载原件，旧服务凭据已失效。

升级 API 前先执行 PostgreSQL 迁移，创建登录与问答配额表。活跃账号每个 15 分钟窗口允许 10 次待验证或失败的登录尝试，验证成功后退回本次额度。问答按账号和 UTC 日期计数，`ANSWER_DAILY_REQUESTS_PER_USER` 默认 120 次。进入问答执行的请求会占用额度，超过限制时接口返回 HTTP 429。[升级操作单](ingestion-release-runbook.md#先备份再迁移)

# RootLink 部署说明

更新：2026-12-04。团队仓库 getRootLink/RootLink，网站运行在 Vercel；AI 使用 Dify，登录和档案使用团队 Supabase。

## 文件

- public/index.html：首页及邮件登录。根目录 index.html 为保留副本，修改时同步。
- public/agent.html：寻根对话、档案和行动清单。
- public/institutions.html、public/institutions.js：公开机构目录与地区匹配，从助手顶部“查找机构”进入。用户手动填写已确认祖籍，浏览器本地匹配，不保存或发送输入。
- api/chat.js：选择 AI 后端；lib/dify-route.js、lib/dify-chat.js：验证登录并调用 Dify。
- api/save.js、api/load.js、lib/archive-auth.js：验证身份后保存或读取当前用户档案。
- vercel.json：发布 public 目录并配置 API 路由。

## 环境变量

在 Vercel 项目 Settings → Environment Variables 配置。高权限密钥只放服务端，不提交到 GitHub。

| 名称 | 内容 |
| --- | --- |
| CHAT_BACKEND | 生产为 dify |
| DIFY_API_URL | 团队 Dify API 基础地址，含 /v1 |
| DIFY_API_KEY | 已发布助手 API 密钥，仅服务端 |
| SUPABASE_URL | 团队项目 URL |
| SUPABASE_SERVICE_KEY | service_role 密钥，仅服务端 |
| COZE_TOKEN | 旧扣子通道凭据，Dify 通道不依赖它 |

网页另有公开的 Supabase URL、publishable key。更换项目时核对首页、助手和服务端变量是否指向同一项目。

## 更新与回滚

1. 先与远程最新代码同步，保留本地尚未提交的改动，再在分支修改。
2. 执行 node --test tests/*.test.mjs。本地测试不访问线上数据库。
3. 提交 PR，检查后合并。核对 Vercel 部署的分支、提交以及 Ready 状态。
4. 用获授权测试账号检查邮件登录、对话、保存和刷新恢复；双账号隔离单独验收。
5. 故障时在 Vercel 选择此前验收通过的部署回滚并复验。代码回滚不能恢复数据库或 Dify 配置，需单独保留备份。

环境变量修改后需重新部署才生效。

公开机构目录不需要额外密钥，提供官方入口、来源和服务说明。未覆盖地区显示全国查询起点，不表示找到家谱或机构承诺受理。它独立于 Dify 自动回复，也不执行实时网页搜索。目录来源变化时更新 public/institutions.js；实时搜索供应商需另行选择，Tavily 仅是候选方案。

## 登录与验收

官网可公开浏览。点击寻根入口后，已登录的用户在首页打开独立维护的助手界面，访客先进入登录表单。项目、对话和档案继续由现有 Supabase 和 Vercel API 保存。

首页只提供邮件链接登录。在 Supabase Auth 检查 Magic Link 和新用户确认邮件使用可点击的登录链接，并确认 Site URL 和 Redirect URLs 允许实际站点的首页及 `/?workspace=1` 登录回跳。用团队测试邮箱确认邮件返回首页并打开工作区。

Dify 回答根据本轮提问选择中英文。明确指定回答语言时优先按指定语言，无法判断时沿用界面语言。

档案接口依服务端核验的邮箱读取旧档案，不信任客户端 owner。本地双账号模拟通过不等于生产隔离、RLS 或 Storage 权限验收。

多寻根项目、多独立对话及重命名、删除已实现。团队数据库已于 2026-12-04 建立工作区结构；网页和 API 的发布状态以实际 Vercel 部署为准。腾讯云后端、正式域名交接另行核对。

## 多项目版本上线顺序

1. 在目标团队数据库演练 `migrations/20261204_workspace.sql`，回滚后核对结果，再正式执行。工作区需要新建两张表和两个事务函数，不能先只发布网页。
2. 两张表启用并强制 RLS，登录用户只能访问自己的行；事务函数仅授权服务端 service_role。原 archives 表保留，首个工作区由服务端原子导入旧档案，不删除旧记录。
3. 发布 `api/workspace.js`、`lib/workspace.js`、新的 Dify 路由、`public/workspace.js`、助手页面和更新后的 `vercel.json`。
4. 在测试部署确认创建两个项目、项目间切换、同项目两个独立对话、重命名与删除、任务勾选后刷新恢复。账号隔离本地模拟已通过，生产仍需获授权的两个账号执行。
5. 团队数据库建表已演练通过并正式提交；两张表的 RLS、FORCE RLS 已开启，原有 9 个用户、18 份档案数量未变。本地测试不等同于真实账号的线上操作检查。

回滚到旧版网页/API 时保留新表和旧 archives，避免通过删表回滚丢失新会话。工作区的新数据不会自动同步回旧 archives；回滚前应导出新对话，或修复后继续使用新版本。

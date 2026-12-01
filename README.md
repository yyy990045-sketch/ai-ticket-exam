# AI Ticket 智能工单管理与自动化系统

面向《AI Ticket 智能工单管理与自动化系统》考题的独立实现。**客户提交问题 → 真实 AI 分析（自主调用只读工具） → 自动分组派工 → 高优先级飞书通知 → 管理员处理 → 客户查询进度**。全部业务数据为虚构数据，不操作真实支付或退款。

## 一、启动

```bash
cp .env.example .env     # 按实际模型修改三项 MODEL_* 配置
docker compose up --build
```

- 用户端 / 管理端（同一站点，页签切换）：`http://localhost:4318/`
  - 用户端：`http://localhost:4318/`（提交与查询）
  - 管理端：`http://localhost:4318/#admin`（工单列表、详情、重分析、通知重试）
- 后端 API：`http://localhost:4318/api/health`
- 飞书 Mock 消息查看：`http://localhost:9000/messages`
- 停止：`docker compose down`（**不要加 `-v`**，否则会删除持久化卷）

**飞书 Mock 已对宿主机暴露 9000 端口，可直接用 curl 调用**（无需任何密钥）：

```bash
curl http://localhost:9000/messages                                  # 查看全部收到的消息（含时间与内容）
curl -X POST http://localhost:9000/mode -H 'Content-Type: application/json' -d '{"mode":"fail"}'     # ok / fail / timeout
curl -X POST http://localhost:9000/webhook -H 'Content-Type: application/json' -d '{"msg_type":"text","content":{"text":"测试"}}'
```

`ok` 正常接收并返回 `{"code":0,"msg":"success"}`；`fail` 不保存、返回 HTTP 500；`timeout` 先保存消息、30 秒后才返回（模拟"已送达但结果未知"）。验收结束记得切回 `{"mode":"ok"}`。Mock 是独立模拟服务，只接收通知，不提供模型调用；模型密钥只由后端通过 `.env` 的 `MODEL_API_KEY` 使用，前端和 Mock 都没有密钥。

**运行前提**：电脑需装 Docker Desktop（含 Compose）。模型需二选一：本机 Ollama 拉好 `qwen3:14b`，或按下方说明把 `.env` 的三项 `MODEL_*` 改成自己的 OpenAI 兼容 API。**仅 `cp .env.example .env` 而不配模型时，网页/API/Mock 仍能启动，工单也能保存，但 AI 分析会记为失败（错误码 `MODEL_NETWORK_ERROR`）——这是考题要求的失败保留路径，配置好模型后对该工单点「重新分析」即可。**

### 调试所用模型与服务

本机调试与全部验收均使用 **DeepSeek `deepseek-chat`**（OpenAI 兼容 API，`https://api.deepseek.com/v1`），单次分析约 2–12 秒。考官验收时只需在 `.env` 配置自己的兼容服务即可，例如 Ollama：

```env
MODEL_BASE_URL=http://host.docker.internal:11434/v1
MODEL_API_KEY=ollama
MODEL_NAME=qwen3:14b
```

本地 Ollama 的 qwen3:14b 单次调用约 60 秒（CPU 推理），qwen3:8b 约 27–35 秒，因此调试改用 API 模型以节省时间。密钥只存在于后端环境变量（`.env` / 运行进程环境），**不出现在前端或源码中**；`.env` 已加入 `.gitignore`，仓库只提交 `.env.example` 占位值。

### 环境变量

| 变量 | 说明 | 默认 |
|---|---|---|
| `MODEL_BASE_URL` | OpenAI 兼容 API 根地址（末尾 `/v1`） | `http://host.docker.internal:11434/v1` |
| `MODEL_API_KEY` | 模型密钥（仅后端） | `ollama` |
| `MODEL_NAME` | 模型名 | `qwen3:14b` |
| `MODEL_TIMEOUT_MS` | 模型调用超时 | `60000` |
| `FEISHU_WEBHOOK_URL` | 通知发送地址；换真实飞书机器人地址即可真实发送 | `http://feishu-mock:9000/webhook` |
| `NOTIFY_TIMEOUT_MS` | 通知超时（硬上限 10000） | `8000` |
| `TECH_DEPARTMENT` / `TECH_ASSIGNEE` | 技术问题 → 技术组负责人 | 技术组 / 张工 |
| `PAYMENT_DEPARTMENT` / `PAYMENT_ASSIGNEE` | 支付与退款 → 售后组负责人 | 售后组 / 李敏 |
| `OTHER_DEPARTMENT` / `OTHER_ASSIGNEE` | 其他 → 客服组负责人 | 客服组 / 王芳 |

## 二、使用方式

**用户端**：填写姓名、邮箱、问题描述（订单号可单独填，也可直接写在描述里，如“订单 A1002 被扣款两次”），提交后得到唯一工单编号（形如 `TK-20261201-000001`）。提交按钮在请求期间禁用，避免重复点击建两张单。凭「工单编号 + 提交邮箱」查询自己的问题、状态与管理员公开回复；**AI 分类、优先级、摘要、建议只在管理端显示**。用正确编号 + 错误邮箱查不到工单。

**管理端**：可查看原始问题、AI 分类/优先级/摘要/建议、负责人、工具调用记录和通知结果；可调整负责人、修改状态（待处理 → 处理中 → 已解决）、填写公开回复、对任意工单重新分析、对失败或结果未知的通知人工确认重试。刷新及重启后数据保留。

**预置模拟数据**：`A1001` 已发货、1 笔成功支付 ¥199；`A1002` 待发货、2 笔成功支付各 ¥299；`A9999` 不存在。两个只读工具只从这些 SQLite 记录查询，不编造订单/支付/退款。

**通知结果语义**：成功 → 记录成功，之后重新分析或重试都不再发送；明确失败 → 记录原因，管理员可重试；超时/结果未知 → 显示“结果未知”，不当作成功、不自动重发，由管理员确认后再重试。仅高优先级工单发送通知，内容含编号、摘要、优先级、部门、负责人，后端超时 8 秒（<10 秒）。

## 三、测试

```bash
npm test        # 10 个自动化测试（无需模型/网络）
```

结果：`10/10 通过`。覆盖工具只读、幂等、编号+邮箱联合查询、状态持久化、模型失败保留与重分析，以及通知三种结果——成功不重发、失败可重试、超时记为结果未知。

## 四、修复过的问题

- **顶部页签被裁切**：原视觉体系的 `.app-shell` 是侧栏栅格布局，套到顶部页签后只显示单字。在 `frontend/src/styles.css` 末尾追加 flex 布局覆盖，并复测通过。
- **飞书通知显示部门/负责人为空**：通知使用的是分析前工单快照。改为分析成功后重新读取工单再派发通知。
- **SQLite 缺列 `actual_model`**：新增 `002_analysis_metadata.sql` 迁移补齐分析元数据列。
- **验收脚本误判"发起退款"为"已退款"**：收紧完成态退款正则，只禁止"已退款/退款成功/已退回/已打款/退款到账"等表述，合规的后续建议不再误报。
- **模型端点偶发 TLS 抖动**：模型网关增加 3 次有界重试，仅对网络/超时/限流/不可用错误重试。

## 五、实际投入时间与未完成项

- 实际投入时间：约 1 小时 40 分钟。
- 未完成项：无。

---
kind: reference
description: 原生鸿蒙客户端开发、离线检查与当前验收资格。
---

# DSH 鸿蒙手机客户端实验

[English](README.md) | 中文

[rc2.30 固定设备候选](docs/paired-connection-rc2.30.md)已接入已配对自动连接，保留深色界面。原手机、桌面插件及常驻中继已更新，原机自动连接及真实会话列表通过，本轮零自动消息；先前清理失败后的恢复和长期续接尚未验收。下列 MVP 记录为历史验收。

已安装的桌面 rc2.23 与手机 rc2.27 [通过原机 MVP 验收](docs/mvp-rc227-a2-20261101.md)：手机选择真实会话、收到新回复、停止下一次运行中的生成，并完成 181.8 秒连续连接观察。严格仅发送两条手机消息，未重装或清除配对／数据。双端已停止，临时路由已撤销，中继／代理原字节及原屏幕超时均已恢复。回复和取消确认仍有明显等待；这次有限实测不能替代长期稳定性验收，临时连接现已关闭。

下方基线描述 2026-10-18，当时现场部署与激活已停止。[开发者交接](docs/HANDOFF-2026-10-18.md)记录手机和桌面包已安装、未激活、原身份保留、授权窗口未开始及剩余工作。当时安装的原证书HAP为历史默认禁用构建，不是该轮候选。独立的[离线连接候选](docs/connection-candidate.md)已完成一次官方API26 unsigned编译：[候选证据](evidence/connection-candidate/2026-10-18T08-25-35-312Z-facc28ee.json)记录exit0、70个输入文件、5,219,694字节unsigned HAP（SHA-256 `8671f7fdfcba320739e15d2e0fc0309faa176137f5d2a2dbbaddf3bc1c7ded02`）；[构建报告](evidence/native-build/2026-10-18T08-25-38-344Z.json)与[日志](evidence/native-build/2026-10-18T08-25-38-344Z.log)保留。该候选未签名、未安装、未配对、未经真机API确认；只读复核命令为`node scripts/check-connection-candidate.mjs --audit=evidence/connection-candidate/2026-10-18T08-25-35-312Z-facc28ee.json`。其原生界面与HUKS证据不能证明真实链路通过。

## 概述

开发原生 ArkUI 手机客户端，控制由桌面执行的 DSH Session。ArkWeb 通过共享 rich-inline guest SDK 渲染限定范围的 HTML/CSS/JS。Guest 不获得 Electron 或任意宿主执行桥。源码配置默认禁用；测试使用固定回放、合成身份与隔离 world。

[phase76单窗口收尾](docs/phase76.2-field-closeout.md)记录原HUKS证明及grant9成功，六公开字段上传被自动审批两次拒绝后，核验撤销10/活动0。控制/数据认证及任务均未开始；原签名已安装应用与冻结候选保留。

## 内容

- 架构与范围
- 离线检查
- 验收资格与安全

## 架构与范围

[普通 profile 产品入口](docs/normal-product-entry.md)支持对一个既有 Session 进行本地首次配对，并通过8项针对性测试，包括签名范围传递、原生公开记录及桌面 Session 重载、流式、持久去重和审批等待。模型及 SDK 签名均由测试注入。其 ESM 输入没有 replay fixture；已安装手机与真实连接尚未获得此入口的验收资格。

ArkUI 管理选择、输入、任务状态与取消。原生 owner 提供生命周期、存储、原 HUKS 身份和 NetworkKit/CryptoArchitectureKit 适配。共享 TypeScript 处理 control、E2E、设备证明、回执与 rich 状态；桌面 Session/Rich 服务执行任务。参见[架构](docs/design.md)、[真实服务](docs/real-services.md)、[原生平台](docs/native-platform.md)及[受保护存储](docs/phase52-protected-world.md)。

原生聊天在本轮运行时显示执行过程。本轮结束后，执行过程自动收起，最终文字或已挂载的富交互结果显示在所属轮次。富交互区域占满固定顶部栏和会话操作区之间的可用高度，长内容可在区内滑动阅读。新一轮开始时自动收起历史消息。在聊天顶部下拉可恢复已收起的消息，再次下拉可加载更早的页面。参见[真机验收范围](docs/workspace-review.md#当前日常部署与真机边界)。

启用地址交换后，手机通过局域网发现、电脑签名发布的地址和已保存的配对建立连接。每条数据连接都需要重新完成加密握手。WLAN 探测和已配对中继的回退条件、重试行为及桌面和中继要求见[桌面配置](desktop-plugin/README.zh.md)。

所有客户端写入均限于此目录。`source.json` 是只读依赖定位文件。保留已安装 DSH、仓库无关更改、旧 HAP、清单、公开代次与回执。复用既有依赖和已获批的 API26 工具链；新候选与冻结的 phase69 包分开。

若 `projection-source.json` 指定的历史目录不存在，固定版本可使用 `scripts/retained-projections/` 下的三份移动端解释器。构建校验解释器的 SHA-256 和共享源码，继续使用当前 guest SDK。历史目录不完整或输入有变动时，构建会停止。

## 离线检查

在此目录运行 `node --run test:offline`，复查 Harmony 历史集成和 Node 用例。该命令检查客户端、构建共享核心、验证路由恢复并生成资源，再分组运行隔离测试。启动器逐一核对发现的文件和实际结果，包括两份额外的富文本客户端测试。用例失败、整组为空、重复执行或跳过都会导致检查失败。网络测试先用四次固定响应创建并重开已取消的 Phase11 会话。Phase26 在新进程中再次打开同一份数据，核对首次重置且不新增模型调用。Phase26 历史复现入口仍要求原始服务文件。只有两个模拟器场景另行验收。报告保存在 `.build/integration-*/`。该命令不涵盖独立的归档审计、模拟器和真机验收。

在 Windows 上需要保留本地 `evidence/` 和 `handoff/standard-plugin-workspace/` 输入，并准备 Chrome、桌面构建依赖和两个指定的 Git 版本。若原始无签名桌面版 0.2.1-rc.2.20261028.1 位于桌面构建目录以外，将 `DSH_HARMONY_RC2_RESOURCES` 指向它的 resources 目录。启动器先校验归档、导航修复和 rc2.16 配套包，再运行历史外壳。当前设置页仍用当前运行时。输入缺失或内容变化会中止检查。此过程不下载或安装归档。

手机连接禁用时，只有用户明确选择的记录与当前范围的本地文件一致，才会显示已撤销。连接选择仍被拒绝，连接保持关闭，下次选择前会释放文件句柄。

在此目录运行。以下命令准备测试 bundle，并用合成 SDK 适配检查实际源码；不会安装或配对应用。

```powershell
node scripts/phase35-native-substitute.mjs
node scripts/phase73-transport-build.mjs
node scripts/phase73-port-build.mjs
node --test tests/phase35-native-crypto.test.mjs tests/phase73-agreement-vector.test.mjs tests/phase73-transport.test.mjs tests/phase73-diagnostic-lines.test.mjs tests/phase73-port-order.test.mjs
node scripts/product-check.mjs
pnpm run test:control
pnpm run test:route-restore
pnpm run test:session-json
```

`node scripts/phase73-integration.mjs --ordered` 使用新的合成 world、清理后的环境和原四响应限制。每次运行保留独立报告。其回环/浏览器 fixture 不能建立真实 NetworkKit TLS、HUKS、ArkWeb 或手机资格。先记录沙箱失败，再对同一检查进行最窄宿主提权。已编译的连接候选通过`node scripts/check-connection-candidate.mjs --audit=evidence/connection-candidate/2026-10-18T08-25-35-312Z-facc28ee.json`只读复核，不重新编译；plan、compile和audit语义见[离线连接候选](docs/connection-candidate.md)。参见[验收](docs/acceptance.md)和[任务](docs/tasks.md)。

## 验收资格与安全

修复选用文档规定的 `ECC256` agreement 参数，并报告不含载荷的固定握手阶段。RFC5903 向量和 Node/WebCrypto 检查不能证明真实现场首次故障。参数、帧、超时与 HTTP503 失败分别保留离线证据。没有增大限流、放宽 Origin 白名单、跳过证书检查或改变 grant 策略。

真机操作遵循[已记录批准和部署状态](docs/normal-controls-deployment.md)。保留原HUKS/DPAPI身份、已撤销范围和历史证据。不得删锁、清数据、重置身份、重放旧证明或复用固定到已消耗grant的脚本。超出已记录目标或范围的变化需要另行授权。

原生编译、SDK替身、浏览器fixture和真实设备行为属于不同证据层级。任务/流式/ArkWeb/action/去重/重连/取消全流程，仍须在已批准的真机窗口中通过后才能验收。

[本地日志自检](docs/local-log-selfcheck-rc2.15.md)提供固定原生日志探针；真机采集与编译分别验收。

共享原生 JavaScript 显式导入 SDK 文本编解码器和 URL 解析器。[标准插件审查](docs/workspace-review.md)集中记录独立模拟器应用、安装版运行时回放、原生加密载体及其尚未覆盖的验收范围。

原生聊天会合并约 16 毫秒内收到的文字片段一起显示。任务结束等会话事件到达时立即刷新。

应用回到前台时，先等上一次工作区和原生连接清理完成。原生页在内存保留最后一次成功打开的会话。配对核验通过且新目录仍包含该会话时，会恢复原生聊天。更换加密连接后，打开工作区需要桌面重新授权。

连接有效时，关闭工作区会刷新原生会话列表，并读取选中会话中已挂载 Rich 表单的最新快照。返回同一会话时会保留原生历史订阅。

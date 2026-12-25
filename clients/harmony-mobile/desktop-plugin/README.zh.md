当前公开历史校验：[完整签名历史](../docs/phase75-complete-history.md)。续期预检在发出新挑战前，通过共享协议验证每条保留记录的签名和摘要；验证不会创建传输或授权。

当前首次使用范围：[显式后继候选](../docs/phase69-successor-candidate.md)。初次注册拒绝已有授权历史。过期延续在发出挑战前，预检原有耐久撤销标记、精确固定范围、保留的公开历史和新的配对命名空间；授权提交后若回执失败，会耐久撤销该授权。此预检不安装提供方。

当前 alpha.4 状态：[阶段 66](../docs/phase66-progress.md)。独立运行时和八项恢复用例通过；原有环境确认与新的真实注册仍待完成。

# 私有 Harmony 手机桌面 Bundle

[English](README.md) | 中文

DSH 0.3.0-rc.1 通过 `modelController.catalog()` 提供模型目录。手机仍只为新建会话提交选模。离线配置使用原生工具注册表和持久化会话数据。浏览器与 Host 使用同一套窗口化历史读取和保留的富文本投影，浏览器构建不加载 Node 会话头校验。本次升级不改变配对和事件格式。

当前标准插件工作见[工作区实现](../docs/workspace-prototype.md)。原生新建任务选项使用桌面 preset／模型目录，明确选择的模型只写入新 Session。设备入口的可选 `workspace` 配置增加 `workspace-status`、`workspace-allow` 与 `workspace-stop`，标准 API 权限须限时单独确认。完成设备注册后，工作区访问仍需单独开启。未授权或授权已失效时，打开工作区会在调用标准 API 前收到明确拒绝。查询和停止只操作当前内存中的授权，无需打开桌面身份。允许操作经确认后才可打开身份。启用 `workspace` 时，命令与工作区所有者声明 `clientModules` 依赖。仅原生操作可在没有 Web 模块服务时运行。资源、双向流和标准插件图更新使用现有加密设备协议。桌面将准备好的结果交给加密发送器之前，会检查当前工作区授权。设备验票期间已取消或所属连接已失效的工作区请求不会进入执行。撤销工作区不取消桌面已接受的任务。`workspace.wire.maxBodyBytes` 在读取资源前预留容量，须覆盖 `channel.maxResponseBytes`，且不能超过 `wire.maxBufferedBytes`。已验证的环境与待验收项见[审查证据](../docs/workspace-review.md)。

准备桌面包前先构建 DSH 产物。桌面包构建会把同一版本的 Web 前端放入 `workspace-shell/`。将 `workspace.shell.distIndex` 指向已安装包内的 `workspace-shell/index.html`；归档缺少此文件时，手机工作区无法打开。

在手机工作区，标准插件页可以显示它已读取的安装包详情文档所引用的图片。Host 再次检查原设备读取该文档的权限，并核对文档当前内容，再从包内返回图片。每个工作区最多保留 24 份文档回执，每份文档最多记录 256 个图片路径。这条路径只读取本地包文件。其他桌面专属路由继续使用原访问规则。

同一工作区的并发权限检查可以共用尚未开始的目录读取。读取期间到达的检查会等下一次读取。Host 在每次读取前后校验原授权和连接。

桌面 WSS 将不超过 8 MiB 的数据消息拆成至多 64 KiB 的帧。更大的消息使用更长的帧，以满足中继每条消息最多 128 帧的限制。中继重组消息后转发相同的加密字节。消息大小和发送队列的字节预算仍按整条消息计算。

手机历史默认预算为 4 MiB、512 条记录和 50 条消息。设备绑定还会按桌面配置的明文、加密帧和套接字上限缩小快照预算，并预留传输字段所需空间。`snapshotMaxBytes`、`snapshotMaxRecords` 与 `snapshotMaxMessages` 可配置 profile 的限制。首帧超限时，将原生会话分页的消息窗口减半后重新读取。单条记录保持完整，`hasMore` 保留更早历史的原生标记，最小窗口仍超限则报告 `history-too-large`。见[历史容量与验证](../docs/history-capacity-rc2.33.md)。

rc2.30 的 `/device` 组件默认使用 `connectionMode: paired`，自动等待已配对手机，掉线后重试。`connectionMode: window` 保留显式临时窗口流程。双端和中继的一次更新见[已配对自动连接](../docs/paired-connection-rc2.30.md)，原双端及常驻中继已更新，手机自动连接及真实会话列表已核验。下列版本记录为历史。

要让已配对手机同时使用局域网和中继，在桌面 `/device` 条目保留原 `wss` 配置并加入 `lan: { port: 17847 }`。用 `node scripts/prepare-device-native.mjs --version <version> --lan-port 17847` 准备配套手机候选。原位升级时用 `--version-code <code>` 指定递增的应用版本号。手机在 Wi-Fi 下用 UDP 发现电脑的当前地址，再在相同端口连接 WebSocket。广播受限时可用同网段的 `--lan-address` 地址提示。发现与 WebSocket 升级默认合计最多等待 1.5 秒，可用 `--lan-probe-ms` 调整。超时、电脑不可达或使用蜂窝网络时，手机连接配对记录指定的中继。

首条完成公钥校验和加密握手的通道接管连接。桌面关闭另一条候选通道，验证设备证明后签发票据。两条路径复用原绑定，其签名中的 audience 必须与 `wss.host` 一致。桌面保留 Tailnet 入站限制以兼容旧手机。

要使用签名地址发布，设置 `lan.rendezvous: {}` 或指定 `lan.rendezvous.wlanInterface`，准备手机候选时传入 `--lan-port 17847 --rendezvous`。桌面依次检查首选网卡、有线网卡和无线网卡。本地发现未连通时，手机通过中继取得已配对桌面的私网 IPv4 地址，验证签名后在 Wi-Fi 下尝试连接配置的端口，支持路由可达的不同子网。直连成功后，加密会话数据走直连。正向连接和反连均未在时限内建立时，手机通过配对中继传输数据。此模式默认每 30 秒重连，可用 `--reconnect-ms` 调整。

启用签名地址发布时，广播发现使用探测时限的十二分之一，每次正向升级最多用六分之一。启用中继探活后，手机通过 Wi-Fi 检查选定的局域网端口，关闭探测连接后才打开 WebSocket。首次反向连接失败时，手机等待探测时限的九分之一并复核 Wi-Fi 网络和地址。两者都未变时，可在原时限内再试一次签名地址和新的反向连接。

手机在前台启用自动连接时，按重连间隔检查 Wi-Fi 变化。网络变化后先释放旧通道，再在下一轮尝试连接。手动断开会停止检查。可用 `--relay-upgrade-ms` 分别限制中继控制通道和数据通道打开 WebSocket 的等待时间。可用 `--relay-first-frame-ms` 限制各中继通道打开后等待首帧的时间。两项默认均不单独限时，握手总时限仍然生效。启用网络检测时，从 Wi-Fi 切到蜂窝默认先等 5 个重连周期。连接失败后依次等待 3、6、12 个周期，此后每次等待 24 个周期。设置 `--relay-attempt-ms` 后，首次等待缩短到 4 个周期，蜂窝拨号失败后按两次 WebSocket 拨号开始时间的最短间隔重试。仅当默认网络为纯蜂窝、未设置代理且配对域名只解析到一个 IPv4 地址时，手机先尝试连接 TCP 443 端口，不发送应用数据。连接超时为一个重连周期，最长 1.2 秒。连续 5 次未通后，下一轮直接交给系统 WebSocket 客户端尝试。端口可达后仍需验证 TLS 证书和对端身份。选择间隔时应计入控制和数据两个通道的升级额度。检测到新的 Wi-Fi 时清除等待。仅当手机定期请求会话目录时，才设置 `lan.peerIdleMs` 回收长期未收到手机请求的直连或中继通道。时限需覆盖刷新间隔、请求超时和网络延迟。未设置时，桌面不按空闲时间断开连接。

先升级桌面插件。启用配对签名地址发布时，手机可设置 `--relay-heartbeat-ms 1000`，桌面设置 `lan.relayHeartbeatTimeoutMs: 8000`。手机取得连接凭据后才通过中继发送加密探活。桌面收到首个探活后才启用较短的空闲时限，收到已认证数据时续期。旧手机沿用原空闲时限，网络延迟过大可能触发重连。

设置 `lan.pingIntervalMs` 后，桌面仅对手机主动建立的局域网 WebSocket 定期发送 ping。手机升级到 rc2.118 或更高版本后，可用 `lan.reversePingIntervalMs` 单独启用反向 TCP 探活。旧版手机应保持此项未设置。到下个周期仍未收到匹配的 pong 时，桌面释放该连接。周期设为 2000 毫秒时，通常需要 2～4 秒发现断线。响应延迟也可能触发重连。

较慢的连接可以在构建手机包时用 `--request-timeout-ms` 延长请求等待时间，用 `--catalog-refresh-ms` 降低会话目录的刷新频率。请求超时默认 10000 毫秒，刷新间隔默认 5000 毫秒。选项对该手机包的所有连接生效，包括局域网。每次目录请求都附带手机上次收到的目录摘要。会话和项目列表未变时，支持目录复用的桌面只返回摘要，不再发送完整目录。旧版桌面会拒绝首个带摘要的请求，手机在该连接的剩余时间改发原格式请求。在发送加密探活的中继连接上，每次刷新发现目录未变，间隔就加倍，上限为 `--catalog-idle-refresh-ms`，默认取 30000 毫秒与刷新间隔中的较大值。目录变化、手动刷新、会话操作或重新连接后恢复原刷新间隔。局域网连接和未发送探活的连接保持原刷新间隔，因为桌面靠这些目录请求为 `lan.peerIdleMs` 续期。

要启用原生聊天分页，在桌面设置 `historyPage: { openingMaxMessages: 3, maxMessages: 50, targetBytes: 524288, turnWindow: { minMessages: 10, minTurns: 1 } }`，并在准备配套手机包时加上 `--paged-history`。首屏保持较小；每页旧消息尽量包含至少一个完整的更早对话轮，内容较短时可包含多轮。消息数和字节数限制可能拆分较长的对话轮；页面超过目标大小时，桌面会在现有硬上限内减少消息数后重试。滚到会话顶部后下拉一次，读取一页旧消息。

桌面插件支持历史缓存校验时，准备手机包可加上 `--history-cache`。已缓存的会话和已下载的页面可以离线只读查看，也包括已经加载并缓存的富交互内容。连接后，桌面校验会话，手机复用连续的本地记录；未缓存的历史需要联网。应用在私有存储中最多缓存八个会话，总计 12 MiB；空间不足时先丢弃最早的缓存页。本地撤销配对会清除缓存；桌面目录刷新成功后，不再可访问的会话会被隐藏。

本地停止成功后，先点击「配对状态」，再在面板确认原配对可用时点击「连接」。已配对模式下，Host 查到未撤销的配对且当前没有本地传输时，返回 `savedConnectionReady: true`。临时窗口模式仍须先准备可用路由。工作区操作结果不确定时，点击「停止工作区授权」，Host 确认授权已关闭后面板解锁。连接操作结果不确定时，须点击「停止本地连接」。两种停止操作均先取消未决工作区授权，再返回完成结果。手机已连接时，工作区授权取配置时长、加密房间截止时间和设备票据截止时间三者中最早的一项。Host 拒绝已换代连接上的确认。 「手机连接」面板显示上次工作区授权回执的截止时间，到期后提示重新查询授权状态。恢复连接后的标准工作区须单独授权。

诊断工作区超时时，在桌面设备配置的 `workspace` 下设置 `traceRequests: true`。从 Host 标准输出采集 `DSH_WORKSPACE_TRACE` 行，可获取 UTC 时间、加密连接阶段和工作区 RPC 阶段。RPC 记录包含本次中继挂载内的序号与毫秒耗时。操作名取自固定列表，日志省略请求 ID、URL、正文和凭据。`received` 表示路由检查和请求解析完成。`socket-submitted` 表示本地套接字的发送调用已返回。用手机的 `DSH_WORKSPACE_RPC` 日志核对同一时段的超时。省略该设置或设为 `false` 时关闭诊断。

对 `session/page`，`Workspace page` 行沿用同一本地序号，记录固定结果分类、HTTP 状态和响应字节数。识别到分页结果时，还会记录条目数及是否有更早历史。Host 检查返回范围是否到达请求的分页边界，日志省略事件序号值与 Gateway 原始错误。`Workspace page-chunk` 用该本地序号关联每个已备好或已提交给本地套接字的分块，并记录字节偏移、长度及是否为末块。响应在组装前被拒时，沿用普通 RPC 失败记录。送达和渲染需结合手机证据确认。

最后核实的桌面运行版本为 rc2.12。rc2.16 控制面板是离线候选，构建与验证方式见[控制面板参考](../docs/control-panel-rc2.16.md)。安装和实机测试仍为独立操作。[交接](../docs/HANDOFF-2026-10-28.md)保留原配对和已关闭窗口的证据。

本包是默认禁用的实验性 Profile Bundle。安装与激活分别进行。通过受管桌面插件管理器安装时设置 `enabled: false`，保持该 Bundle 未选中。其自身条目也设置 `disabled: true` 和 `config.enabled: false`。导入或加载禁用插件不会打开日志、创建服务/描述符/Peer，也不会启动传输。

版本 `0.0.0-normal-controls.1` 仅面向已验证安装的 `0.2.1-alpha.4` Host、protocol4、Cordis `4.0.5-alpha.2` 和 Schemastery `3.18.5-alpha.2`。全部 29 个 peer 都固定为实际安装版本，不声明兼容旧版本。安装版 API 检查在临时 Profile 中加载实际公开 Host 模块，注册 `/harmony-pair`，并通过三个合成响应执行普通产品任务和富交互完成流程。它不重载正在运行的桌面，也不证明实体手机通过验收。本地产物路径和哈希见[产物记录](../evidence/normal-controls-artifacts.json)。

新增的 `@deepseek-ai/dsh-experimental-harmony-mobile/product` Cordis 入口绑定当前 Profile 中一个明确且已存在的 `sessionId`。`profileId` 必须等于 dsh 启动器的 `profileContext.name`。它使用该 Profile 的 SessionController、Agent、选模、工具、rich-inline 和审批应答器。禁用时不创建 Context、Session、模型提供方或配对授权，也不导入回放夹具。启用时，缺少或不存在的 Session 会在打开准入日志前被拒绝；元数据和每项操作都取设备授权与配置的 Profile、Session 的交集。省略 `sessionId` 时，通用包入口保留原来的授权范围行为。

同一入口还导出仅本地可用的 `createPairing` 和既有 `DesktopIdentitySigner`。本地所有者提供已选定的受保护签名器、配对限制和相同产品选项；`createPairing` 检查启动器 Profile 并查看持久化 Session，不恢复 Agent。返回的原有 `DesktopFirstUse` 发出单 Session 的签名要约、验证手机证明，并使用原有授权流程。显式确认后，`install` 提供现有设备/中继所有者，`productOptions(authority, journalMode)` 从已提交授权推导激活配置。这些库方法都不是 Remote 导出。桌面冷启动仍会拒绝存储的授权，直至本地确认；续期保留精确 Profile/Session，并要求原有过期历史和撤销标记。

配对命令等待 Host 的 `sessionQuery` 服务就绪后才注册。配对方在准备邀请前通过该服务读取所选会话。

默认禁用的 `/pairing` 入口在现有 Host 中注册可发现的 `/harmony-pair` 命令。[未应用的设置示例](pairing.enabled.example.json)提供公开部署限制。在选定的真实根会话中，`status` 报告当前 Profile/Session；`start <phone public identity JSON>` 在签名前请求本地审批，`confirm <signed phone reply JSON>` 使用原有授权问题。结果包含手机公开记录和中继配对字段。只有另行确认的 `connect` 才会在手机和获批中继就绪后启动出站传输；`stop` 撤销桌面授权并关闭其拥有的服务。`identity-create` 需要显式批准，且拒绝已有别名。这些命令不会创建另一运行时、调用模型或授权远程设备自行配对。加载该入口不会激活已保存授权。

手机原生已存范围管理器在列出或选择范围前停止当前连接。每个范围有独立公开记录和锁；旧文件及其完整签名历史保持不变。选择只打开预览，仍需显式比对与连接确认。保存新范围不能克隆旧范围或替换同范围的已撤销记录。源码命令/SDK 替身检查和官方编译不能证明安装版 Host 或手机执行通过，见[当前验收范围](../docs/normal-product-entry.md)。

独立且默认禁用的 `/test-session` 入口用于一个新建的普通根 Session，该 Session 必须显式选择其非默认预设；`/product` 和 `/pairing` 均不导入它。应用[未应用的测试设置](test-session.enabled.example.json)后，在本地普通根会话中运行 `/harmony-test new`。它在该会话工作目录创建一个使用测试预设的新 Session；重复命令返回同一 SessionId。打开该 Session，运行 `/harmony-test status` 查看精确路由、期限和响应数。适配器最多允许三个固定响应（表单、完成工具调用、完成文本），且只允许 `rich_inline_complete`；不执行提供方 IO、上传或回退。模型准备和原生工具呈现仅作用于该 Agent。其他 Session 保持其提供方、默认值和工具呈现，不安装全局离线策略。非空 rich-inline `activePresets` 列表必须已包含该测试预设，并保留所有原有项。缺少富交互创作能力会在消耗响应前拒绝。

只有在测试入口激活后新建的空白 Session 可以绑定；已有或恢复的 Session，以及第二个测试 Session 都会被拒绝。无效提交也会消耗本次尝试的响应名额。到期、预算耗尽、取消选择预设或卸载入口均不能选择真实提供方。卸载仅取消合成 Agent，并保留 Agent 所有的拒绝监听器，直至该 Agent 销毁；重新打开其持久化测试预设不能重置响应预算。将该 Session 保留为测试历史，后续运行另行创建获批测试 Session。[五项合成行为检查](../evidence/normal-controls-tests.json)包含已使用的独立提供方、冷重载、重复 id、缺失创作能力、到期和显式新建 Session 去重；[首台设备清单](../docs/first-device-acceptance.md)负责实际部署步骤。

以下产品条目示例尚未应用。仅此条目不能注册手机。`journalMode: reopen` 保留已有回执；首次创建是另一项显式本地激活决定。源码首次使用流程现已支持普通 Session；安装中的冻结手机/插件尚未替换，也未就此验收。见[集成证据与最小部署工作](../docs/normal-product-entry.md)。

```yaml
- id: harmony-mobile-product
  name: '@deepseek-ai/dsh-experimental-harmony-mobile/product'
  disabled: true
  config:
    enabled: false
    desktopId: OWNER_SELECTED_DESKTOP
    profileId: EXACT_DSH_PROFILE_NAME
    sessionId: EXISTING_AUTHORIZED_SESSION
    relayEnabled: false
    journalMode: reopen
```

启用时需要现有 Connection、Gateway/Typert、SessionController、SessionPersistence、RichInline、Agent registry、WorkspaceRegistry、StorageDomain 服务，以及独立的 `harmonyAuthenticatedDevices` 提供方。该提供方必须先认证通道，再解析精确 Peer 对象，限制 Session/操作/epoch/到期时间，并负责撤销。操作者身份、复制的 Cookie、JSON id、未知或克隆的 Peer 均不能授权该服务。本包不创建设备凭据、配对或持久授权。

仅 Host 使用的准入和窄范围传输导出是库，不是 Remote 方法。固定的 `harmonyDesktop` 元数据/请求/跟随分发器不会给予手机通用 Gateway/操作者访问。可选 `relayEnabled` 默认 false，且在打开存储前要求本地 `harmonyRelayLifecycle` 提供方。PairedDesktopRelay 仅在插件挂载时打开端口，复用控制/E2E 运行时，验证原设备证明，将每个请求/跟随者绑定到精确加密代次和已认证 Peer。配置的到期 watchdog 与插件 effect 关闭订阅、密钥和出站套接字，保留已受理桌面工作和回执历史。具体 Node 端口验证 TLS、主机和身份，拒绝重定向/压缩，只生成房间内临时密钥协商材料；必须由本地提供既有签名器。本包不注册监听端口、不改防火墙/TLS 设置，也不启动应用。

规范 Session 与富交互所有者继续负责执行、耐久 Session 事件、CAS 和动作台账。独立 StorageDomain `harmony_mobile_admission` v1 在派发前存储命令回执 id/指纹，以及绑定 desktop/profile id 的 ready 标记；其中没有访问凭据或授权。`journalMode` 默认为 `reopen`，拒绝缺失、未初始化或不同所有者。获批的首次激活必须显式选择 `create`；它拒绝已有初始化，不覆盖回执。无效记录令整个打开操作失败，不会跳过或回退迁移。此新存储代次不改变任何已发布 Session 或 SQLite schema。

状态不可读或缺少回执证据时，不会自动重新派发。卸载会关闭跟随者/挂载和写入器，但保留不确定回执记录，不取消已受理桌面任务。激活后移除包/Bundle 时，应保留准入域和 Session 数据，直至另行审查；删除回执历史不是回滚。

已认证元数据包含按原有授权过滤的项目/Session 目录，不含宿主路径。每个新认证 Peer 都有新的 wire 实例，服务元数据描述挂载的插件代次。审批列表/应答和图片扩展不可用，并明确拒绝。原桌面审批仍由既有应答器负责。Profile 帧携带 `mode: desktop-profile`；当前手机传输/设备验收另行进行。当前源码验收范围及剩余构建阻塞记录于阶段 62；既有签名运行时封存产物保留原兼容声明。

`installDesktopPairingProvider` 是本地库，要求精确的同进程授权来源和既有授权所有者/连接方案。它通过受所有权管理的 Context 贡献注册两个必需提供方服务，在另行启用的插件挂载前不拨号。其可选显式恢复策略仅在原授权仍本地有效时重建有限控制代次；普通连接退役保留授权，实际撤销则停止恢复。它不会重新派发命令或创建监听端口。冷启动授权仍需本地确认。

`DesktopIdentitySigner` 打开一个明确选定的 credentials-local 身份，提供现有 P256 签名接口。`DesktopFirstUse` 导入手机公钥、签署严格首次使用要约、提交原有本地 Authorization 授权，并仅在本地批准后安装两个既有提供方。受支持的隔离现场 Profile 负责终端决定和已验证的出站 WSS；签名器、授权及 Host 方法都不会交给富交互 guest。其 identity /2 所有者数据要求显式 Windows 当前用户 DPAPI 保护；保留并拒绝旧明文记录。规范 Session 耐久写入先于已受理准入回执，证据不可用时提交中的记录保持未知。创建真实持久身份仍需另行批准。见[受保护存储、稳定环境与验收](../docs/phase52-protected-world.md)。

当前源码的合成 Gateway/插件测试与使用 SDK 替身的实际 ETS 所有者执行完整固定回放产品流程，包含任务/流/富交互表单、重复回执、控制恢复、取消和撤销。实际安装的 Profile/身份材料、原生 HUKS/TLS、已签名手机及真实用户桌面执行仍未验证。不提供新的安装脚本、二进制或持久密钥材料；已安装用户 Bundle 保持禁用且未变。见[当前证据与剩余验收](../docs/offline-product-acceptance.md)。

## Harmony 命令反馈

被动反馈组件在原 retained Session 中显示经过审查的公开结果和安全错误；缺少 Session 时不会发送替代通知。源码中的控制入口位于“设置 → 手机连接”，聊天输入框上方不显示面板。没有 retained Session 时，设置页提示先打开会话，不创建 Session。控制使用正式命令 API 并保留 Host 校验；需要确认的操作会关闭设置，让会话显示原有确认界面，重新打开「手机连接」可查看结果。挂载不授予权限，也不发送命令。见[早期控制面板验收与限制](../docs/control-panel-rc2.16.md)和[反馈验收](../docs/rc2-alignment.md)。

## 桌面关注事件

`ctx.harmonyDesktop.onAttention(listener)` 向同进程的配对传输消费方提供桌面自身的关注类 Session 变化；它是进程内读取面，不是 Remote 方法，不打开监听或发送器。来源仅为现有的规范 Session 事件：`approval/asked` 与 `approval/decided`（权限请求），`ask_user_question` 工具的 `tool/call` 与 `tool/result`（提问），以及 `turn/end`（真实终态）。`turn.ended` 通知携带真实的 `reason`：`completed`、带原因的 `cancelled`、带失败代码的 `error`、`blocked`、`max-tokens`、`interrupted` 或 `forked`；未知原因按错误上报，绝不报为完成。每个权限请求、提问和轮次结束在单个 Session 内只发一次；开启时的快照仅用于去重和记录当前轮次，因此回放的历史不产生通知。在配对端的规范订阅打开之前，Session 不发出任何事件；撤销关闭该运行时后也不发出。通知和 `attentionState(sessionId)` 只携带标识符、工具名和结果代码；问题文本、工具参数、回答、失败消息和原因绝不离开桌面，也不改变现有权限决策。`node scripts/desktop-attention-test.mjs` 运行离线覆盖。

## 推送令牌注册

device carrier 新增一个封闭 method `push-register`，请求体仅为 `{ token }`。它不在 `deviceGrantOperations` 之内，已有配对无需新签名。桌面把令牌绑定到送达它的已认证注册记录，存入已有 credentials provider（scope `harmony-device-push-v1`）；`DevicePushRegistration.resolve(binding)` 仅在身份、epoch 与双方 credentialId 仍一致时返回令牌，因此换绑后的设备读不到旧令牌，设备 `revoke` 命令会清除该记录。手机在用户授权通知后只发送一次令牌，不记录、不展示、不保留。`harmony-device push-smoke {"projectId","bearer"}` 在本地审批后用已存令牌向已配对手机发送一条无内容测试通知；项目 id 与服务账号令牌只在本次调用内使用，回复只含固定结果、HTTP 状态或 Push Kit code。`scripts/probe-system-push.mjs` 复用 `src/system-push-send.ts` 提供 stdin 驱动的 smoke。

## 手机应答授权

在桌面根会话运行 `/feijian-device interaction-status`，可查看配对状态、Host 支持情况、已保存的授权以及命令加载后的最近一次手机轮询。命令不会弹出授权窗口，也不会返回凭据值或交互内容。

桌面命令 `interaction-allow` 请求授权，让已配对手机显示并处理 Agent 当前的普通提问和单次工具审批。该功能要求使用持久配对连接模式，有限时路由窗口不支持手机应答。授权仅适用于对应签名的配对记录，以及已认证连接当前选中的会话。`interaction-stop` 撤回授权。桌面或手机先提交的有效决定生效。计划审阅、长期授权和桌面配置确认由桌面处理。

## 自动关注通知

任务结束、新提问和权限申请在飞简前台显示应用内提示，后台显示系统通知。点击系统通知会打开对应会话。

`harmony-device push-configure` 的 `serviceAccountFile` 接受本机绝对路径。经本地审批后，桌面在凭据服务中保存路径和项目 ID，并在每次发送时签发一小时有效的 JWT。仍可用 `projectId` 和 `bearer` 提供固定令牌。无参数的 `push-smoke` 使用已配置的发送端。`push-clear` 清除发送配置，`revoke` 同时清除发送配置和手机令牌。通知服务关注手机选中的会话，并在桌面进程运行期间跨传输自动重连保留订阅。撤销绑定或执行 `stop` 会结束订阅。通知服务折叠与配对传输相同的规范 follow 流，按持久 `seq` 去重（相邻 prompt 的 turn id 可重复），断线重开后从 opening 快照补查关注事件，每次发送前重新校验绑定签名、关注成员和 Session 可见性。新的权限请求、新的提问或轮次终态各推送一条无正文通知，复用同一个 `sendSystemPush` 客户端且 `testMessage: false`；已处理的请求和提问不打扰。完成的轮次在短暂静默窗内等待，若目标先开启新轮次则取消该完成通知，因此自动续轮的目标不会每轮误报整个目标完成；错误、取消、阻止、中断和超上限立即按分类上报。`node scripts/desktop-notifier-test.mjs` 运行离线覆盖。

## 设备路由窗口

`harmony-device` 将原有持久设备绑定与双方签名的限时路由分开保存。`route-start`、手机批准和签署、`route-confirm` 共同准备一个窗口；`directory` 返回对应公开路由，中转公开登记仍须单独批准。`connect` 和 `reconnect` 要求当前路由有效，签发绑定到新通道的证明，不延长截止时间。`stop` 关闭本地窗口并保留设备绑定；中转撤销仍须持久化并验证。持久化结果不明时拒绝操作。离线验证期间不安装源码和候选。参见[迁移、清理与回退参考](../docs/device-route-rc2.7.md)。

在「手机连接」设置中选择「长期允许当前手机」(`workspace-remember`)，确认一次即可保存对当前签名配对的授权。重连或桌面重启后仍可使用，每次打开工作区都需要有效的加密连接。「停止工作区授权」清除限时和长期授权，原生聊天仍可使用。撤销配对也会结束长期授权。原有「允许手机工作区」继续提供限时授权。

rc2.8 桌面候选使用字母前缀的路由凭据 ID，在原位保留合法的无前缀历史。重复命名空间和待决写入会被拒绝；构建不会迁移真实授权。安全命令错误仅显示固定的准备与存储状态。手机和中转线协议继续兼容 rc2.7。

rc2.9 诊断候选显示固定的连接阶段、身份／存储／journal／链路拒绝类别和清理失败标记。顺序清理保留首个异常，不显示任意异常文本、堆栈、密钥材料或提供方输出。journal 新建／重开仍须明确选择；诊断不会修改真实恢复策略，也不证明原生连接成功。

rc2.10 桌面后继版修正设备连接的 admission 日志生命周期，不改变 rc2.7 手机或中转协议。设备入口的 `journalMode: create` 允许首次初始化，但每次激活明确解析为 `create-or-reopen`：只初始化空且未初始化的域；已有 v1 ready 域必须匹配原 desktop/profile、逐条验证并保留全部回执。设备入口的 `reopen` 仍拒绝缺失状态。通用适配器保留严格 `create` 和 `reopen`；错误后均不隐式切换模式重试。

不同归属、损坏或版本不匹配、非法记录身份及域占用会在挂载通信通道前拒绝。原域独占机制及串行写入保持不变。关闭失败保留首个错误并报告清理不完整，不允许另开写入者。没有删除、修复、迁移文件或更改授权。候选测试不代表真机连通。

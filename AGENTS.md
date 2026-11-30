# AGENTS.md — pi-config

## Change memory

- [目的] 按 computer-use 计划补可测的观察和 macOS 动作，不新增依赖。
  做法：离线测试分级/坐标/滚动方向/渲染上限；wait until stable 超时失败；拖拽、悬停、中键、滚进视野；窗口和显示器截图不改主屏点击坐标。
  - issue: Windows 仍没有这些新动作和控件树，调用会明确失败。Linux 仍是 stub。

- [目的] 按 AI 审查指导书对 TestPort 三份报告做一致性检查并交可见修订。
  做法：原件不改，副本在 实验-AI审查/修订稿/；Word 审阅修订写入已核对改动，提交表为待确认小组_待确认学号_待确认姓名_一致性检查提交表.docx。
- issue: 小组名单、2026年3月截止日期、概念类字段表未改，因为三份原文不能核实；打开修订稿若为无标记，需在审阅中改成所有标记。

- [目的] 收紧已有同步和扩展加载，不新增看图或群聊。
  做法：`/git-sync` 遇未提交改动即停止，不再 `git add -A`；删除空的 `tool-awareness`；旧 inner-loop 原型移到 `experiments/inner-loop/tui-legacy/`。
  - issue: `maintain.py install` 仍要求 Pi 1.4.0，本机已是 1.7.0，隔离安装测试会在预检失败，不是这次删除扩展造成的。

- [目的] 按现状记下版本漂移、终端看图和 WSL 未实测边界，不改运行代码。
  做法：README / MULTI-MACHINE / MAINTENANCE 区分“文档钉 1.4.0”与“这台 macOS 实测 1.7.0”；写明 Apple Terminal 不能内联图、公开插件只能看不能批注、WSL 取决于 Windows Terminal 且本次未登录那台机器。

- [目的] 按老师要求把 01/02/03 三份 docx 与答辩 PPT 整理成第14组提交文件夹（命名、分工、姓名学号）。
  做法：scripts/prepare_submission.py 用 python-docx/python-pptx 生成 提交/ 下 8 个文件：01 一份（编写单位→第14组、修订履历→第14组、4.8 人员分工表填三人）、02/03 各三份（2024081105 胡有绪 / 2024081108 陈锐 / 2024081118 朱宇航，改编写单位+修订人，在“密级”后插入“本文分工”段）、PPT 只改第X组→第14组与封面组员/汇报人。分工：胡（计划+功能）、陈（接口+GUI+性能）、朱（安全+兼容+库核对与缺陷）。
- issue: 用户要求 PPT 不过度处理，故未替换第4页“角色分工（人员待填）”截图、也未改卡片文字；三份 02/03 正文相同，只差封面/修订人/分工段；python-docx 回写后图片仍为 18/12 张、zip 完整性 ok。

- [目的] 评估 ~/project/存档修复 里能否用 单.db 的一行替换「烟雨江湖存档_20261115_1814.zip」内的对应档，先出计划，再按用户选定口径生成候选包（只改 slot2 + dat.db）。
  做法：解包核对，zip 内 4 个 db（slot1/slot2/before_load/dat）与 单.db 同为 `save(id,content,player)` 单行、page_size 1024、integrity ok；content 为每写一次即随机化的密文（zip 侧 6 字节 magic 9a48df75e778，单.db 侧明文 8 位版本 00071620 前缀），熵 7.999、stdlib 解压全失败、xor 后 0 值占比 0.004 → 不能也不需离线解密，只能整行原样搬；manifest 8 个 sha256 与文件全一致（需重算）；产出 PLAN-单db移植.md、scripts/build_candidates.py（抽行+打 A/B 包+重算 manifest）、scripts/verify_save.py（29 项校验），out/ 下两个候选 zip 均 FAIL 0，原 zip/单.db 未改（backup/BASELINE.sha256 存基线）。
- issue: 未验证项必须先讲清：容器格式不同（版本前缀 vs magic）、row id 不同（500c0934 vs c663bd38，已排除 id=content 哈希；基线 dat.db 的 player 是 云烨 lev71，单.db 是 lev100 → 同号接力，故先试方案 B 保 id）、版本 71620>71344 客户端可能拒收；slotN.txt 的 map/coord 在单.db 里不存在，只能沿用旧值。manifest 重写要复现原格式：indent=1、`\/` 转义、无末尾换行。

- [目的] 以 engprac3-plan.pptx（工程实践3 规划汇报，9 页 16:9 卡片风）为底，补每类测试的用例举例、逐条结果、测试出的问题与报错现场。
  做法：scripts/enhance_plan_ppt.py 用 python-pptx 在原版式上加 9 页（环境基线 fig1_env、功能+GUI 结果、接口结果、性能结果、安全+兼容结果、错误现场截图、错误现场日志、六类汇总 fig6_cases、9 个缺陷），共 18 页；数字取自 02 用例表/03 缺陷表/04 总表/summary.csv/.jtl，证据截图另存裁切小图 fig7_bug05_cart、fig8_bug09_500、fig9_bug04_500、fig10_bug07_500、fig11_bug06_flash；重排 sldIdLst、统一页码与“规划与结果汇报”标题，PowerPoint AppleScript 导 PDF + read_pdf 逐页核对。
- issue: 04 总表口径与 02 逐条结论差 1~2 条（JK-009 的 BUG-01 计安全类、部分通过/说明类计入通过），页面按 04 报数并注明口径；BUG-07 证据实为 HTTP 500 ClassNotFoundException（旧文写 404），只写“类名大小写不一致”；python3 需 pip --user 装 python-pptx；表格行高会被 PowerPoint 自动撑高，放卡片前留 0.5cm 以上余量，长描述字号降10pt 否则卡边。

- [目的] 按现有代码与文档重写大创中期检查报告并套用学校模板。
  做法：正文源文 docs/中期检查报告-正文.md + scripts/fill_midterm_report.py 按 w:p/w:tc 定点改写，生成 中期检查报告-胡有绪.docx；宋体小四、行距单倍、首行缩进 2 字符，勾选保留模板原生 w:sym Wingdings 2（仅 00A3→00FE 两处，用户确认），左列标题与段间距严格保留模板值（HEADING_VALIGN 常量可切 top）、承诺标题 keepNext；逐段核对 128 段，正文去分号并删实现细节、脚本断言无“；”，Pages 转 PDF 看字体与表格，普通 pytest/前端验证未跑（无代码改动）。
- issue: 模板勾选框是 Wingdings 2 的 w:sym，按用户要求保留原符号，只改 char；生成的段落属性若再包一层 w:pPr 会被忽略且行距错乱；Pages 预览在表格行跨页时会截断该行剩余内容，不能用它判断完整性；缺 Wingdings 2 的预览器会把模板勾选框显示成字母 p/£，但 Word 正常。

- [目的] 落实独立TUI助手的来源记忆、64k/128k原生压缩调度、受限联网/读写与工具沙盒，游戏测试暂缓。
  做法：文件校验日志+Orama中文检索、事件筛选/长文待办/遗忘屏障、按用途预算与摘要输出、结构化OS沙盒worker复用pi-web-access；真实PTY/内核/SDK压缩/公网和有限真实模型验证，沿用累计账本129次，普通聊天另计。见 experiments/inner-loop/upgrade-report.md。
- issue: npm安装必须用助手目录绝对--prefix；错误cwd曾移除根下六个SDK软链，已恢复并全量回归。fake-IP抓取用固定DoH+私网校验+连接IP固定，worker单独设置私有TMPDIR；PTY须等InteractiveMode.init完成再输入，页脚出现不是就绪信号。

- [目的] 按用户64k/128k偏好规划复用Pi原生压缩，替换总plan的12k/9k起点。
  做法：核对原生增量摘要、近期原文切点、split-turn前缀和失败提交语义，设计本地容量调度+记忆补查+用途费用路由；仅计划，无运行改动。
- issue: 助手全局maxTokens<=512会误伤原生压缩；split-turn可能发生两次摘要请求。reserveTokens是模型窗口预留，不是摘要长度；手动compact会先abort当前运行，须在安全边界调度。

- [目的] 汇总独立TUI助手的长期记忆、上下文压缩、联网、read/write与沙盒复用总plan。
  做法：核对已装pi-web-access 0.46.0的无界面core、Pi工具operations/压缩hook及现有sandbox边界，提出文件记忆+Orama、事件晋升、压缩前补查和受限工具worker；仅文档，未启用新权限或花费。
- issue: 现有sandbox只包装bash，不能替宿主Node读写/fetch自动提供内核隔离；原插件初始化失败可回落未沙盒执行及GUI例外不能照搬到助手。minepi插件总览版本已旧，以实际安装源码为准。

- [目的] 按用户轻量化偏好补充现代记忆后端选型，修订主候选为文件日志+Orama，LanceDB备选。
  做法：核对Letta/Mem0/Orama/LanceDB官方资料与npm元数据，区分TS核心和平台原生包体积；补中文分词、可重建索引和文件崩溃恢复设计，仅文档，无安装或付费模型调用。

- [目的] 调研独立助手长期记忆与主动发言预算，提交供审阅的结构设计，不改运行行为。
  做法：审计会话/活动短记忆与119次累计账本，核对论文和官方价格；提出有来源的压缩事实+原文回溯+SQLite轻量RAG、分阶段审查优化及保持US$1的调用扩容；详见 docs/design/inner-memory-and-budget.md，无新增付费请求。
- issue: 本机 FTS5 trigram 的 MATCH“杯子”不命中而“单材料”命中；中文短词须另设检索项，不能直接采用英文默认分词。Node 22 内置 SQLite 可用但提示实验特性，落地前须适配和固定版本。

- [目的] 将独立聊天 demo 简化为默认自主活动，取消固定探索步数与单条主动消息限制。
  做法：限域文字 playground + 动作/实际证据审查动态循环 + 多文件观察、去重/未回应文本与总预算门；真实 PTY 6 动作/2消息和改写/约束语义例子，全量离线回归与 23 模块 LSP；累计 119 次。只改 pi-config，不处理 GUI/定时器。
- issue: 纯主动消息首次落盘后须用公开 SessionManager.setSessionFile 同步 Pi 首次刷盘状态，否则首个用户消息 EEXIST；近期实际观察须持续进入后续上下文，不能只留摘要导致反复读文件。单次384输出额度下动作须短，不重试截断 JSON。

- [目的] 达到“自行判断并开口”，并按用户新要求独立为 TUI 对话助手。
  做法：公开 Pi SDK 的独立运行时/配置/会话/persona/显式记忆，零工具+Shell 拦截；复用有界探索、来源/输入/焦点取消和真实自动投递，安装 pi-chat；真实终端 regular/fullscreen、真实 DeepSeek、全量回归及 21 模块 LSP 验证，累计预算 83 次，GUI/定时器不处理。
- issue: /reload 的 jiti/native .mjs 缓存实测会保留旧逻辑，查询串也无效；独立助手新进程加载源码，更新重启，不 patch 核心。fullscreen 焦点序列需在 stdin 层被动观察；不记录按键，不把不支持上报的终端说成可可靠检测焦点。

- [目的] 按用户最新要求只在 TUI 推进“更自然的主动想法”，不处理 GUI。做法：撤回本轮 Web 源码和构建产物；新增事件驱动 shadow、显式后续材料授权、自然表达规则和 prepare/show/say 一次确认发送；真实交互式 Pi TUI（regular/fullscreen）、SDK 事件/取消/持久化验证，累计预算 80 次。
- issue: TUI fullscreen 在扩展前消费焦点及部分滚动事件，不能把空编辑器当可靠注意力；自动探索只保留候选，say 的当前用户命令确认投递。sendMessage 返回 void，需检查本次新追加字节才能报告保存；新事件须等旧请求取消结束，不能并发争抢预算锁。

- [目的] 明确新空会话中 shadow 预览的落盘边界。做法：README/report 记录 SDK 首条 assistant 才首次刷盘；重开测试用合成记录触发，生产扩展不伪造 assistant，不能宣称仅有 shadow 时已具崩溃持久化保证。

- [目的] 将 Inner Loop 从独立实验接入默认关闭的 TUI 手动 shadow，并完成离线回归与研究收尾。
  做法：显式卡片授权/有界探索/普通判断/取消与会话失效 + 公开自定义消息预览；真实 SDK 持久化与原生 TUI 渲染、两次 DeepSeek 新接入验证，预算继承累计为 76 次；保留冻结证据，不启用 active，不处理定时器。
- issue: Pi 1.4.0 会话替换走 AgentSessionRuntime，旧 ctx 在替换后连错误通知也不可访问；迟到结果及错误均需先检查 epoch。机器配置与 token-confidence 成果不得混入提交。

- [目的] 实现 Inner Loop 主动聊天方向的 P0–P2 隔离原型，不启用真实聊天主动发言。
  做法：有界探索/候选测量/硬门/预算器 + 34 项单测 + 48 场景注入实验；完整交接见 `experiments/inner-loop/HANDOFF.md`，真实接入、全量回归与提交仍待外部 Codex 继续。
- issue: JSON 模式提示需包含 JSON 字样；预算上界须计入嵌套 JSON 转义；错误响应零 usage 不当作可信结算。失败尝试与保守预留已保留。用户已取消定时器事项，不再处理。

- [目的] 按用户要求把 ~/Downloads/期末考查报告-胡有绪.docx 的正文改写通顺并去掉全部分号。
  做法：用正则按 w:p 定位正文段落在首个含 eastAsia hint 的 run 写入新文本、清空其余 run 的 w:t，其余块保持字节不变；改 57 段（含 13 个表格单元格），原文备份为 期末考查报告-胡有绪-原文备份.docx，textutil 校验可打开且无残留分号。
- issue: 代码 4-1/4-2 的 Java 语句分号是语法，必须保留；文档中没有 python-docx，改用 stdlib 正则改 document.xml 再重打包，别对整段做 ElementTree 回写以免丢命名空间前缀。

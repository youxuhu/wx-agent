/**
 * ui.ts — result rendering + image pipeline helpers (PLAN v2 §3.3 + v3.1 §1/§4).
 * formatObservation() emits the tiered observation templates (full/tree/minimal, PLAN §1.3);
 * BRIEFING (§4.3, L1) and MANUAL (§4.4, L2) implement prompt progressive disclosure.
 */

import { treeSample, type Observation } from "./gate";
import type { WindowInfo } from "./platform";

const MAX_TREE_LINES = 197; // PLAN v2 §5.4 hard cap (200 lines incl. head/focus/blocked lines)
const MAX_TREE_NODES = 400;

/** L1 (PLAN §4.3): one-time briefing prepended to the first computer result of a task. */
export const BRIEFING = `── computer 操作手册（首次调用附赠，此后不再重复）──
观察分级: tree(默认,纯文本控件树,0图像成本) | full(截图+树,关键节点自动触发) | minimal
截图时机: 任务开始/焦点切换/页面跳转/blocked/每10动作心跳；其余时刻用控件树定位
多步任务: 先用 todo 建立结果态意图；动作后 fresh 观察并核验成功条件，再更新对应 todo；ok/hash 变化不等于完成
minimal/stale 观察不能判定结果，必要时显式 screenshot
坐标: element index 优先；pixel 仅兜底，须落在最近截图 raster 内
聚焦: action:"activate" + app 打开/置顶目标 App 一步到位（未运行自动启动；防遮挡/防输入错窗）
停止: 连续3次无变化或 blocked 时必须换路径或向用户汇报，勿重复同一动作
权限: ask 模式每动作弹确认；/cua bypass 免确认
更多: action:"help"`;

/** L2 (PLAN §4.4): on-demand manual returned by action:"help". */
export const MANUAL = `[manual] computer — 桌面 GUI 自动化完整手册 (v3.1)

== 动作语义 ==
screenshot            显式截图；返回 full 观察（截图+控件树+窗口清单）
left_click            左键单击目标（element index 优先，x/y 兜底）
double_click          左键双击
right_click           右键单击
type   + text         键入文本，产生真实键盘事件（CGEvent 通道，IME 免疫，与物理输入等效）；换行=Return
key    + text         组合键，如 "cmd+c" / "enter" / "tab"
scroll + up|down      滚轮滚动，amount 默认 3
wait   + ms           等待 100..10000 毫秒。until:"stable" 时控件树指纹连续两次相同才返回，超时是失败不是成功
drag                  从 element/x,y 拖到 toElement/toX,toY
hover / middle_click  悬停或中键。Windows 没有这两项时会明确失败
scroll_into_view      目标在主屏外时最多滚 3 次；左右出界会失败
screenshot + window   按 list_windows 的窗口号截窗口。这张图不能当点击坐标
screenshot + display  按显示器编号截图，1 是主屏
list_windows          仅窗口清单（不截图）
activate + app        打开/切换 App 一步到位：未运行自动启动，最小化自动恢复，置顶；返回 full 观察。
                      名字解析失败时，错误返回值直接内嵌全部已安装应用名单——当场匹配
                      （如 音乐→Music）后用英文名/bundleId 重试即可，无需再调 list_apps
list_apps             已安装应用名单（名称/bundleId/路径），纯文本；语义匹配（如 音乐→Music）自己做
help                  返回本手册

== 观察分级 (§1) ==
full    = 截图 + 控件树 + 窗口清单。自动触发：任务首个观察 / activate / 焦点切换 /
          控件树指纹变化>30%（页面跳转）/ blocked 命中 / 每 10 个动作心跳。
tree    = 控件树 + 窗口清单，纯文本 0 图像 token（默认）。
minimal = 一行状态回执（hash + 焦点窗口），用于 3 秒内重复的 (action,target)。

== 定位优先级 (v3.2) ==
1. elementName:按控件名匹配（精确>前缀>包含，可点优先）——首选，免索引免坐标；
   例: left_click elementName:"确定"
2. element index:树里的编号（elementName 找不到或同名多个时用）
3. x/y 像素:最后手段，只能用于最近截图 raster 系
自动置顶:动作前若焦点漂移到别的 App，扩展会自动把上次观察的 App 调回前台（防遮挡/防点错窗）。

== 动态内容观察 ==
状态随时间变化的界面（计数/时间戳/进度类文本）：两次观察比对 stateHash / 树指纹 /
时间戳类文本即可确认是否变化；wait 动作 0 成本。type 产生真实键盘事件（v3.5 起统一
CGEvent 通道，中文输入法开启时同样可靠），app 侧依赖键事件的机制自然触发；
观察是否生效同样用两次观察比对。

== 坐标系 (§3) ==
full 观察的截图坐标 = raster 系（图片实际像素）；tree 观察的控件坐标 = logical 系
（屏幕点）。element index 自动对应正确坐标系；手写 x/y 时只能用于 raster（最近截图）。
widget index 为深度优先 1-based；tree 上限 400 节点 / 200 行。

== 窗口与焦点 ==
焦点判定以前台应用 pid 为准（frontmostApplication 交叉核验）。
被遮挡时先 activate 目标 App 再点击，避免动作进错窗口。

== Intent 与轨迹记忆（多步任务） ==
用现有 todo 工具记录状态型子目标，不建第二套任务库；仅更新 metadata.kind="computer-intent" 的本轮条目。
动作回执 ok / 页面变化 / 模型 goal_completed 都不是完成证据。动作后先核对新观察与 todo success criterion：satisfied+证据才 completed；progress 留 in_progress；neutral 记录失败边并换路；blocked/uncertain 记原因或补观察。
todo metadata 只存短 evidence/verdict 与有界的状态→动作→状态边；只有有证据的 progress/satisfied 才算正向经验；同状态不重试 neutral/regression 边。不存截图、密码或完整敏感输入。原始目标和约束不可被自动重写；只调整未完成路线。发送/删除/付款/提交等最终副作用先向用户确认。
无障碍树不可用或 observation 为 minimal 时，动作后显式 screenshot 获取新证据再判定。详细模板由 computer-use Skill 按需提供。

== 阻塞与停止 ==
结果尾行 blocked: popup|focus-change|no-progress 给出事实性观察描述（含可观测信号）。
连续 3 次无变化或重复循环会被控制器硬停，此时必须换路径或向用户汇报。

== /cua 命令 ==
/cua status   能力矩阵 + 模式 + 动作计数
/cua ask      每个变更动作弹确认（默认）
/cua bypass   免确认（信任环境）
/cua clear    清空 alwaysAllowed 并回到 ask
/cua doctor   授权（辅助功能/屏幕录制）与后端自检

== 权限 ==
配置持久化于 ~/.pi/agent/computer-use.json；动作可 "Always allow" 进白名单。`;

/** Renders the widget tree in the PLAN §1.3 `widgets` block format (logical space). */
export function renderWidgetTree(obs: Observation): string {
	const root = obs.widgetTree;
	if (!root) return "";
	const { count } = treeSample(root);
	const lines: string[] = [
		obs.coordSpace === "logical"
			? "widgets (logical 系):"
			: "widgets (raster 系):",
	];
	const walk = (n: Observation["widgetTree"] & object, depth: number): boolean => {
		if (lines.length > MAX_TREE_LINES) return false;
		const node = n as NonNullable<Observation["widgetTree"]>;
		const pad = " ".repeat(depth + 1);
		const label = node.label.length > 80 ? `${node.label.slice(0, 80)}…` : node.label;
		const value = node.value ? ` "${node.value}"` : "";
		const focused = node.focused ? " [focused]" : "";
		lines.push(
			`${pad}${node.index} ${node.role} "${label}"${value} center(${node.center.x},${node.center.y})${focused}`,
		);
		for (const c of node.children) if (!walk(c, depth + 1)) return false;
		return true;
	};
	walk(root, 0);
	if (lines.length >= MAX_TREE_LINES) lines.push("(树超过行数上限，已截断)");
	return lines.join("\n");
}

function formatFocused(windows: WindowInfo[]): string {
	const f = windows.find((w) => w.isFocused);
	if (!f) return "none";
	return `${f.appName} — ${f.title || "(no title)"}`;
}

/**
 * formatObservation — tiered templates (PLAN v3.1 §1.3):
 *
 * tree:    [computer] <action> <target> → ok (round N/max) | obs: tree
 *          focus: App | hash: xxxxxxxx(tree)
 *          widgets (logical 系): ...
 *          共 N 节点，截图省略（action:"screenshot" 可随时获取）
 * full:    same head with obs: full + raster state line + widgets + screenshot attached
 * minimal: one-line status receipt (hash + focused window)
 */
export function formatObservation(opts: {
	action: string;
	target: string;
	ok: boolean;
	round: number;
	maxRounds: number;
	obs: Observation;
}): string {
	const { action, target, ok, round, maxRounds, obs } = opts;
	const head = `[computer] ${action} ${target} → ${ok ? "ok" : "failed"} (round ${round}/${maxRounds}) | obs: ${obs.level}`;

	if (obs.level === "minimal") {
		const focusShort = obs.windows.find((w) => w.isFocused)?.appName ?? "none";
		return `${head}\nhash: ${obs.stateHash.slice(0, 8)} | focus: ${focusShort}`;
	}

	const focusApp = obs.frontApp?.appName ?? formatFocused(obs.windows).split(" — ")[0] ?? "none";
	const hashLabel = obs.level === "tree" ? `${obs.treeFingerprint ?? obs.stateHash.slice(0, 8)}(tree)` : obs.stateHash.slice(0, 16);
	const focusLine = `focus: ${focusApp} | hash: ${hashLabel}`;
	const widgets = renderWidgetTree(obs);
	const blocked = obs.blocked
		? `blocked: ${obs.blocked.kind} — ${obs.blocked.detail}. hint: ${obs.blocked.hint}`
		: "blocked: none";
	const parts = [head, focusLine];
	if (widgets) parts.push(widgets);
	if (obs.level === "tree") {
		parts.push(`共 ${obs.treeNodeCount ?? 0} 节点，截图省略（action:"screenshot" 可随时获取）`);
	} else {
		if (obs.screenshot) parts.push(`screenshot: ${obs.screenshot.width}x${obs.screenshot.height} raster 系（x/y 参数以此为权威）`);
		parts.push(`windows: ${obs.windows.map((w) => `${w.appName}${w.windowId !== undefined ? "#" + w.windowId : ""}${w.isFocused ? "*" : ""}`).join(", ") || "none"}`);
	}
	parts.push(blocked);
	if (typeof obs.pendingVerification === "boolean") parts.push(`pendingVerification: ${obs.pendingVerification}`);
	if (obs.captureNote) parts.push(`capture: ${obs.captureNote}`);
	if (obs.wait) parts.push(`wait: stable=${obs.wait.stable} polls=${obs.wait.polls} fingerprint=${obs.wait.fingerprint || "none"}`);
	return parts.join("\n");
}

/** Plain text notice block (parameter errors, platform-unsupported, gate denials). */
export function formatNotice(text: string): string {
	return `[computer] ${text}`;
}

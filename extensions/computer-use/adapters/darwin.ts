/**
 * adapters/darwin.ts — macOS backend (PLAN §4/§5.1).
 *
 * Input injection (mouse/keyboard) via @nut-tree-fork/nut-js (libnut prebuilt binaries).
 * Screenshots via nut.js `screen.capture` (PNG temp file) + jimp (bundled dependency of
 * nut-js, NOT a new npm dependency) for scale-to-width<=1280 + JPEG q60 encoding.
 * Window listing and permission (doctor) checks via small embedded Swift snippets,
 * spawned with `swift -` + stdin, always with a 3s timeout (read-pdf pattern, no temp files).
 *
 * Coordinate note (Retina): the raster returned by screenshot() is authoritative for x/y
 * parameters; callers convert raster -> logical via screenSize(). raster/logical.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	DoctorReport,
	FrontAppInfo,
	PlatformAdapter,
	PlatformCapabilities,
	Point,
	ScreenshotResult,
	WindowInfo,
} from "../platform";
import { mergeRawAx, type RawAxNode } from "../gate";

const SWIFT_TIMEOUT_MS = 3_000;
const AX_TIMEOUT_MS = 2_000; // PLAN §3: AX snippet hard timeout

const DOCTOR_SWIFT = `
import Foundation
import ApplicationServices
import CoreGraphics
let ax = AXIsProcessTrusted()
let screen = CGPreflightScreenCaptureAccess()
let b = CGDisplayBounds(CGMainDisplayID())
let result: [String: Any] = [
  "ax": ax,
  "screenRecording": screen,
  "logicalWidth": Double(b.width),
  "logicalHeight": Double(b.height),
]
let d = try! JSONSerialization.data(withJSONObject: result)
print(String(data: d, encoding: .utf8)!)
`;

/**
 * B3 (PLAN §2.3): one-shot probe returning the front application (frontmostApplication —
 * authoritative) plus the layer-0 on-screen window list. isFocused is decided by the
 * CALLER from pid === frontPid; the Swift side no longer uses CGWindowList order heuristics.
 */
const WINDOWS_SWIFT = `
import Foundation
import AppKit
let front = NSWorkspace.shared.frontmostApplication
let frontPid = front?.processIdentifier ?? -1
let frontApp = front?.localizedName ?? ""
let frontBundleId = front?.bundleIdentifier ?? ""
let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
let list = (CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]]) ?? []
  var out: [[String: Any]] = []
  for w in list {
    guard (w[kCGWindowLayer as String] as? Int) == 0 else { continue }
    guard let b = w[kCGWindowBounds as String] as? [String: CGFloat],
          let x = b["X"], let y = b["Y"], let wd = b["Width"], let ht = b["Height"] else { continue }
    guard wd >= 60 && ht >= 40 else { continue }
    let owner = w[kCGWindowOwnerName as String] as? String ?? ""
    let title = w[kCGWindowName as String] as? String ?? ""
    let pid = w[kCGWindowOwnerPID as String] as? Int ?? -1
    let wid = w[kCGWindowNumber as String] as? Int ?? -1
    out.append([
      "pid": pid, "id": wid, "title": title, "appName": owner,
      "x": Double(x), "y": Double(y), "width": Double(wd), "height": Double(ht),
    ])
  }
let result: [String: Any] = [
  "frontPid": frontPid, "frontApp": frontApp, "frontBundleId": frontBundleId, "windows": out,
]
let d = try! JSONSerialization.data(withJSONObject: result)
print(String(data: d, encoding: .utf8)!)
`;

interface WindowsProbe {
	frontPid: number;
	frontApp: string;
	frontBundleId: string;
	windows: Array<{ pid: number; id?: number; title: string; appName: string; x: number; y: number; width: number; height: number }>;
}

/**
 * §3: AX widget-tree dump. Reads the target pid embedded at template time
 * (omitted pid → frontmost app). Depth <=12 / nodes <=400 enforced here;
 * the caller additionally enforces the 2s spawnSync timeout.
 */
const AX_SWIFT = (pid: number) => `
import Foundation
import AppKit
import ApplicationServices
let MAX_DEPTH = 12
let MAX_NODES = 400
let targetPid: pid_t = ${Number.isInteger(pid) && pid > 0 ? pid : "NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1"}
var nodeCount = 0
func axString(_ el: AXUIElement, _ attr: String) -> String {
  var v: CFTypeRef?
  guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success, let s = v as? String else { return "" }
  return s
}
func axBool(_ el: AXUIElement, _ attr: String) -> Bool {
  var v: CFTypeRef?
  guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success, let b = v as? Bool else { return false }
  return b
}
func axGeom(_ el: AXUIElement, _ attr: String) -> [String: Double]? {
  var v: CFTypeRef?
  guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success, v != nil, CFGetTypeID(v!) == AXValueGetTypeID() else { return nil }
  let av = v! as! AXValue
  let t = AXValueGetType(av)
  if t == .cgPoint {
    var p = CGPoint.zero
    guard AXValueGetValue(av, .cgPoint, &p) else { return nil }
    return ["x": Double(p.x), "y": Double(p.y)]
  }
  if t == .cgSize {
    var s = CGSize.zero
    guard AXValueGetValue(av, .cgSize, &s) else { return nil }
    return ["w": Double(s.width), "h": Double(s.height)]
  }
  return nil
}
func walk(_ el: AXUIElement, _ depth: Int) -> [String: Any]? {
  if depth > MAX_DEPTH || nodeCount >= MAX_NODES { return nil }
  nodeCount += 1
  let role = axString(el, kAXRoleAttribute as String)
  let title = axString(el, kAXTitleAttribute as String)
  var value = axString(el, kAXValueAttribute as String)
  if value.count > 80 { value = String(value.prefix(80)) }
  let pos = axGeom(el, kAXPositionAttribute as String)
  let size = axGeom(el, kAXSizeAttribute as String)
  let focused = axBool(el, kAXFocusedAttribute as String)
  var children: [[String: Any]] = []
  if depth < MAX_DEPTH, nodeCount < MAX_NODES {
    var v: CFTypeRef?
    if AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &v) == .success,
       let arr = v as? [AXUIElement] {
      for c in arr {
        if let n = walk(c, depth + 1) { children.append(n) }
        if nodeCount >= MAX_NODES { break }
      }
    }
  }
  var d: [String: Any] = ["role": role, "title": title, "value": value, "focused": focused]
  if let p = pos { d["x"] = p["x"] ?? 0; d["y"] = p["y"] ?? 0 }
  if let s = size { d["w"] = s["w"] ?? 0; d["h"] = s["h"] ?? 0 }
  if !children.isEmpty { d["children"] = children }
  return d
}
let app = AXUIElementCreateApplication(targetPid)
var root: [String: Any] = [:]
if let tree = walk(app, 0) { root = tree }
let result: [String: Any] = ["ok": nodeCount > 0, "pid": targetPid, "nodes": nodeCount, "tree": root]
let d = try! JSONSerialization.data(withJSONObject: result)
print(String(data: d, encoding: .utf8)!)
`;

interface RawAxNode {
	role: string;
	title: string;
	value: string;
	focused: boolean;
	x?: number;
	y?: number;
	w?: number;
	h?: number;
	children?: RawAxNode[];
}

/**
 * B2/B4 (PLAN §2.2/§2.4): activate by pid (NSRunningApplication) → open -b → open -a.
 * The target (name or bundleId) is passed via the CUA_TARGET env var; the Swift side
 * resolves it against NSWorkspace.runningApplications and activates by pid.
 */
const ACTIVATE_SWIFT = `
import Foundation
import AppKit
import ApplicationServices
let target = ProcessInfo.processInfo.environment["CUA_TARGET"] ?? ""
var best: NSRunningApplication? = nil
if !target.isEmpty {
  let t = target.lowercased()
  for a in NSWorkspace.shared.runningApplications {
    guard a.activationPolicy == .regular else { continue }
    let name = a.localizedName?.lowercased() ?? ""
    // exact match first; then prefix/contains so lowercase input hits localized names
    if a.bundleIdentifier == target || a.localizedName == target || name == t
       || name.hasPrefix(t) || name.contains(t) { best = a; break }
  }
}
var ok = false
var pid: Int32 = -1
var appName = ""
var bundleId = ""
var winCount = 0
if let a = best {
  var opts: NSApplication.ActivationOptions = [.activateAllWindows]
  ok = a.activate(options: opts)
  pid = a.processIdentifier
  appName = a.localizedName ?? ""
  bundleId = a.bundleIdentifier ?? ""
  // Un-minimize: a minimized frontmost app reports focus but has no on-screen
  // window (the trap hit in earlier testing) — restore via AX so clicks land.
  if pid > 0 {
    let appEl = AXUIElementCreateApplication(pid)
    var winsRef: CFTypeRef?
    let axErr = AXUIElementCopyAttributeValue(appEl, kAXWindowsAttribute as CFString, &winsRef)
    if axErr == .success, let wins = winsRef as? [AXUIElement] {
      for w in wins {
        // v3.5: count on-screen (non-minimized) windows so the TS side can
        // distinguish "frontmost but windowless" (needs launch) from ready.
        var minRef: CFTypeRef?
        let mErr = AXUIElementCopyAttributeValue(w, kAXMinimizedAttribute as CFString, &minRef)
        let isMin = (mErr == .success) && ((minRef as? Bool) == true)
        if !isMin { winCount += 1 }
        AXUIElementSetAttributeValue(w, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
      }
    }
  }
}
let result: [String: Any] = ["ok": ok, "pid": pid, "appName": appName, "bundleId": bundleId, "windows": winCount]
let d = try! JSONSerialization.data(withJSONObject: result)
print(String(data: d, encoding: .utf8)!)
`;

function runSwift(script: string, timeoutMs = SWIFT_TIMEOUT_MS, env?: NodeJS.ProcessEnv): string {
	const r = spawnSync("swift", ["-"], { input: script, encoding: "utf8", timeout: timeoutMs, env: env ? { ...process.env, ...env } : undefined });
	if (r.error) throw new Error(`swift failed to run: ${r.error.message}`);
	if (r.status !== 0) {
		throw new Error(`swift exited ${r.status}: ${(r.stderr || r.stdout || "").trim().slice(0, 200)}`);
	}
	return r.stdout;
}

/**
 * v3.5 §2.1: list installed apps (name/bundleId/path) — pure fact for the model.
 * Localized display names are NOT statically in the bundles (e.g. only LaunchServices
 * knows "音乐"→Music at runtime), so semantic matching of a user's localized name to
 * an entry is the LLM's job (world knowledge), not code's. Feeds the list_apps action
 * and the activate-failure factual hint.
 */
const LIST_APPS_SWIFT = `
import Foundation
let fm = FileManager.default
var out: [[String: String]] = []
let dirs = ["/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities", NSString("~/Applications").expandingTildeInPath]
for dir in dirs {
  for e in (try? fm.contentsOfDirectory(atPath: dir)) ?? [] where e.hasSuffix(".app") {
    let path = dir + "/" + e
    let b = Bundle(path: path)
    let name = (b?.object(forInfoDictionaryKey: "CFBundleName") as? String) ?? ((e as NSString).deletingPathExtension)
    let bid = b?.bundleIdentifier ?? ""
    out.append(["name": name, "bundleId": bid, "path": path])
  }
}
let d = try! JSONSerialization.data(withJSONObject: ["ok": true, "apps": out])
print(String(data: d, encoding: .utf8)!)
`

/**
 * v3.4 §1.1: typeUnicode — real keyboard events for arbitrary Unicode text (CJK, emoji…).
 * Per-character CGEvent keyDown/keyUp with keyboardSetUnicodeString (UTF-16), posted at
 * .cghidEventTap — indistinguishable from physical typing, so app-side key-event
 * mechanisms fire naturally (unlike clipboard paste). Text arrives via CUA_TEXT env;
 * stdout {"ok":true,"posted":N}. >80 chars is refused (caller should split or fall
 * back); total injection time hard-capped at 2s; spawnSync timeout 3s.
 */
const TYPE_UNICODE_SWIFT = `
import Foundation
import CoreGraphics
let MAX_CHARS = 80
let MAX_MS = 2000.0
let text = ProcessInfo.processInfo.environment["CUA_TEXT"] ?? ""
func fail(_ msg: String) -> Never {
  let d = try! JSONSerialization.data(withJSONObject: ["ok": false, "error": msg])
  print(String(data: d, encoding: .utf8)!)
  exit(0)
}
guard !text.isEmpty else { fail("missing text") }
guard text.count <= MAX_CHARS else { fail("text too long (>\(MAX_CHARS) chars); split it") }
let start = Date()
let src = CGEventSource(stateID: .hidSystemState)
var posted = 0
let chars = Array(text)
for (i, ch) in chars.enumerated() {
  if Date().timeIntervalSince(start) * 1000 > MAX_MS { break }
  let s = String(ch) as CFString
  let down = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true)
  down?.keyboardSetUnicodeString(stringLength: s.length, unicodeString: s)
  down?.post(tap: .cghidEventTap)
  let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)
  up?.keyboardSetUnicodeString(stringLength: s.length, unicodeString: s)
  up?.post(tap: .cghidEventTap)
  posted += 1
  if i < chars.count - 1 { usleep(20_000) }
}
let result: [String: Any] = ["ok": true, "posted": posted]
let d = try! JSONSerialization.data(withJSONObject: result)
print(String(data: d, encoding: .utf8)!)
`;

function runSwiftJSON<T>(script: string, timeoutMs = SWIFT_TIMEOUT_MS, env?: NodeJS.ProcessEnv): T {
	const out = runSwift(script, timeoutMs, env).trim();
	const line = out.split("\n").pop() ?? "";
	return JSON.parse(line) as T;
}

type NutModule = typeof import("@nut-tree-fork/nut-js");
let KeyEnum: NutModule["Key"] | null = null;   // resolved on first nut() call

let nutPromise: Promise<NutModule> | null = null;
async function nut(): Promise<NutModule> {
	if (!nutPromise) {
		nutPromise = import("@nut-tree-fork/nut-js").then((m) => {
			KeyEnum = m.Key;
			m.screen.config.autoHighlight = false;
			m.mouse.config.autoDelayMs = 50;
			m.mouse.config.mouseSpeed = 3000;
			return m;
		});
	}
	return nutPromise;
}

/**
 * Map a "cmd+c"-style combo part to a nut.js Key enum VALUE.
 * Key is a NUMERIC enum (Key.C === 90) — the string form "Key.C" is invalid.
 * Top-row digits have no enum member; combos map them to the numpad twin
 * (Num0..Num9), which emits the same character for modifier shortcuts.
 */
function mapKey(name: string): import("@nut-tree-fork/nut-js").Key | null {
	const n = name.toLowerCase();
	const K = KeyEnum;
	const named: Record<string, string> = {
		cmd: "LeftCmd", command: "LeftCmd", meta: "LeftCmd",
		ctrl: "LeftControl", control: "LeftControl",
		alt: "LeftAlt", option: "LeftAlt", opt: "LeftAlt",
		shift: "LeftShift",
		enter: "Return", return: "Return",
		esc: "Escape", escape: "Escape",
		tab: "Tab", space: "Space",
		backspace: "Backspace", delete: "Delete",
		up: "Up", down: "Down", left: "Left", right: "Right",
	};
	const direct = named[n] ?? (/^f([1-9]|1[0-2])$/.exec(n) ? `F${n.slice(1)}` : null);
	const member = direct ?? PUNCT[n] ?? (/^[a-z]$/.test(n) ? n.toUpperCase() : /^[0-9]$/.test(n) ? `Num${n}` : null);
	if (!member) return null;
	const value = (K as unknown as Record<string, unknown>)[member];
	return typeof value === "number" ? (value as unknown as import("@nut-tree-fork/nut-js").Key) : null;
}

/** ASCII printable single characters mappable to nut.js Key enum members (B1 extension). */
const PUNCT: Record<string, string> = {
	".": "Period", ",": "Comma", "/": "Slash", ";": "Semicolon", "'": "Quote",
	"-": "Minus", "=": "Equal", "[": "LeftBracket", "]": "RightBracket",
	"\\": "Backslash", "`": "Grave",
};

export function createAdapter(): PlatformAdapter {
	let lastRaster: { width: number; height: number } = { width: 0, height: 0 };
	let lastLogical: { width: number; height: number } = { width: 0, height: 0 };
	let frontCache: { at: number; value: WindowsProbe } | null = null;

	/**
	 * Screenshot pipeline (PLAN §3.1/§3.3): capture PNG, scale to width ≤ 1280,
	 * hash + report the SCALED raster dims — the model's coordinate system is the
	 * returned image, so width/height must describe what the model actually sees.
	 */
	async function takeScreenshot(opts?: { windowId?: number; display?: number }): Promise<ScreenshotResult> {
		const m = await nut();
		// Logical main-display size (nut.js reports points on macOS, not pixels).
		let logicalW = 0;
		let logicalH = 0;
		try {
			logicalW = await m.screen.width();
			logicalH = await m.screen.height();
		} catch {
			/* fall through to doctor-time values */
		}
		const dir = mkdtempSync(join(tmpdir(), "cua-shot-"));
		try {
			let file: string;
			const targeted = Boolean(opts?.windowId || opts?.display);
			try {
				if (targeted) throw new Error("use screencapture for a named window or display");
				file = await m.screen.capture("shot", m.FileType.PNG, dir);
			} catch {
				// macOS 15+ obsoleted CGDisplayCreateImage, which libnut uses — fall back to
				// the system screencapture(1) CLI (same Screen Recording permission).
				file = join(dir, "shot.png");
				const args = ["-x", "-t", "png"];
				if (opts?.windowId) args.unshift("-o", "-l", String(Math.floor(opts.windowId)));
				else if (opts?.display) args.unshift("-D", String(Math.floor(opts.display)));
				args.push(file);
				const cap = spawnSync("screencapture", args, { timeout: SWIFT_TIMEOUT_MS });
				if (cap.status !== 0) throw new Error(`screenshot failed: nut.capture + screencapture both unavailable`);
			}
			const { default: Jimp } = await import("jimp");
			const img = await Jimp.read(file);
			const rawW = img.bitmap.width;
			const rawH = img.bitmap.height;
			const scale = rawW > 1280 ? 1280 / rawW : 1;
			if (scale < 1) img.resize(Math.round(rawW * scale), Math.round(rawH * scale));
			const { width: outW, height: outH, data } = img.bitmap;
			const { stateHash } = await import("../gate");
			const hash = stateHash(data, outW, outH);
			const jpeg = await img.quality(60).getBufferAsync("image/jpeg" as never);
			lastRaster = { width: outW, height: outH };
			lastLogical = { width: logicalW, height: logicalH };
			return { width: outW, height: outH, jpeg, hash };
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	const capabilities: PlatformCapabilities = {
		platform: "darwin",
		screenshot: true,
		mouseKeyboard: true,
		a11y: true, // §3 Swift AX widget tree (logical screen coordinates)
		clipboard: true,
		notes: ["Default screenshot is the main display only. Use screenshot display:N or window:<id> from list_windows for another surface. Window images are not the click coordinate space."],
	};

	return {
		capabilities,

		/** Cached (500ms) WINDOWS_SWIFT probe — avoids re-spawning swift between listWindows + frontmostApp. */
		async frontProbe(): Promise<WindowsProbe> {
			const now = Date.now();
			if (frontCache && now - frontCache.at < 500) return frontCache.value;
			const value = runSwiftJSON<WindowsProbe>(WINDOWS_SWIFT);
			frontCache = { at: now, value };
			return value;
		},

		async screenSize() {
			return { raster: { ...lastRaster }, logical: { ...lastLogical } };
		},

		async screenshot(opts?: { windowId?: number; display?: number }): Promise<ScreenshotResult> {
			return takeScreenshot(opts);
		},

		async listWindows(): Promise<WindowInfo[]> {
			const probe = await this.frontProbe();
			return probe.windows.map((r) => ({
				pid: r.pid,
				title: r.title,
				appName: r.appName,
				windowId: typeof r.id === "number" && r.id >= 0 ? r.id : undefined,
				bounds: { x: r.x, y: r.y, width: r.width, height: r.height },
				// B3 (PLAN §2.3): focus is decided ONLY by pid === frontPid.
				isFocused: r.pid === probe.frontPid,
			}));
		},

		async frontmostApp(): Promise<FrontAppInfo | null> {
			const probe = await this.frontProbe();
			if (probe.frontPid < 0 && !probe.frontApp) return null;
			return { pid: probe.frontPid, appName: probe.frontApp, bundleId: probe.frontBundleId };
		},

		/**
		 * B2/B4 (PLAN §2.2/§2.4) + v3.5 §2 (B6 closed): activate = open + foreground in one step.
		 * Loop: ACTIVATE_SWIFT (frontmost + un-minimize + on-screen window count).
		 * ok && windows>0 → done. First miss (not running / windowless) → launch via
		 * `open -a <name>` (or osascript activate — LaunchServices resolves localized
		 * names that open(1) rejects, e.g. "音乐"), then keep polling ≤ ~6s.
		 * Final fallbacks: open -b <bundleId>.
		 */
		async activateApp(target: string): Promise<void> {
			const t = target.trim();
			if (!t) throw new Error("activateApp: empty target");
			const launch = (): boolean => {
				if (spawnSync("open", ["-a", t], { timeout: SWIFT_TIMEOUT_MS }).status === 0) return true;
				// open(1) rejects localized names ("音乐") — try LaunchServices via osascript.
				return spawnSync("osascript", ["-e", `tell application "${t}" to activate`], { timeout: SWIFT_TIMEOUT_MS }).status === 0;
			};
			let launched = false;
			for (let i = 0; i < 10; i++) {
				try {
					const r = runSwiftJSON<{ ok: boolean; pid: number; windows: number }>(ACTIVATE_SWIFT, SWIFT_TIMEOUT_MS, {
						CUA_TARGET: t,
					});
					if (r.ok && r.windows > 0) return;
				} catch {
					break; // swift itself failed (compile/runtime) — open(1) fallbacks
				}
				if (!launched) {
					launched = true;
					if (!launch()) throw new Error(`activateApp: no running app matched '${t}' and launch failed (open -a / osascript). The name may be a localized display name — match it against the installed-app list and retry with the English name or bundleId.`); // fail fast + factual pointer
				}
				await new Promise((res) => setTimeout(res, 500));
			}
			const tryOpen = (args: string[]): boolean => {
				const r = spawnSync("open", args, { timeout: SWIFT_TIMEOUT_MS });
				return r.status === 0;
			};
			if (t.includes(".") && tryOpen(["-b", t])) return;
			if (!launched && launch()) return;
			if (tryOpen(["-a", t])) return;
			if (!t.includes(".") && tryOpen(["-b", t])) return;
			throw new Error(`activateApp: could not activate '${t}'`);
		},

		/** v3.5 §2.1: installed app list (pure fact; LLM matches localized names itself). */
		async listApps(): Promise<{ name: string; bundleId: string; path: string }[]> {
			const r = runSwiftJSON<{ ok: boolean; apps: { name: string; bundleId: string; path: string }[] }>(LIST_APPS_SWIFT, SWIFT_TIMEOUT_MS);
			return r.apps ?? [];
		},

		/** §3: Swift AX dump → raw JSON tree (logical screen coordinates). */
		async a11yTree(): Promise<import("../gate").WidgetNode | null> {
			let pid = -1;
			try {
				const front = await this.frontmostApp();
				pid = front?.pid ?? -1;
			} catch {
				/* frontmost probe failed — let Swift resolve the front app itself */
			}
			const script = AX_SWIFT(pid > 0 ? pid : 0);
			const r = spawnSync("swift", ["-"], { input: script, encoding: "utf8", timeout: AX_TIMEOUT_MS });
			if (r.error || r.status !== 0) return null; // AX unavailable/slow → caller degrades the level
			try {
				const parsed = JSON.parse((r.stdout || "").trim().split("\n").pop() ?? "") as { ok: boolean; tree: RawAxNode };
				if (!parsed.ok || !parsed.tree) return null;
				return mergeRawAx(parsed.tree);
			} catch {
				return null;
			}
		},

		async moveAndClick(p: Point, button: "left" | "right", double?: boolean): Promise<void> {
			const m = await nut();
			await m.mouse.setPosition(new m.Point(Math.round(p.x), Math.round(p.y)));
			const btn = button === "right" ? m.Button.RIGHT : m.Button.LEFT;
			if (double) await m.mouse.doubleClick(btn);
			else await m.mouse.click(btn);
		},

		async hover(p: Point): Promise<void> {
			const m = await nut();
			await m.mouse.setPosition(new m.Point(Math.round(p.x), Math.round(p.y)));
		},

		async middleClick(p: Point): Promise<void> {
			const m = await nut();
			await m.mouse.setPosition(new m.Point(Math.round(p.x), Math.round(p.y)));
			await m.mouse.click(m.Button.MIDDLE);
		},

		async drag(from: Point, to: Point): Promise<void> {
			const m = await nut();
			const start = new m.Point(Math.round(from.x), Math.round(from.y));
			const end = new m.Point(Math.round(to.x), Math.round(to.y));
			await m.mouse.setPosition(start);
			await m.mouse.drag(m.straightTo(end));
		},

/**
 * v3.5 §1: ALL text goes through typeUnicode — per-character pressKey is
 * unreliable under CJK IMEs (virtual-key events get swallowed into the IME
 * composition buffer; live evidence: an ASCII query was lost entirely /
 * reduced to a stray space while CGEvent unicode events landed verbatim).
 * typeUnicode failure routes the WHOLE text through the clipboard fallback
 * (paste + cmd+v, clipboard saved/restored) to avoid partial double-typing.
 * Segments split on "\n" (Return pressed between); any segment >80 chars goes
 * straight to the clipboard fallback.
 */
		async typeText(t: string): Promise<void> {
			const clipboardFallback = async (): Promise<void> => {
				const prev = spawnSync("pbpaste", { encoding: "utf8", timeout: 3_000 }).stdout ?? "";
				const copy = spawnSync("pbcopy", { input: t, timeout: 3_000 });
				if (copy.status !== 0) throw new Error("typeText: pbcopy failed");
				await this.pressKey("cmd+v");
				await new Promise((r) => setTimeout(r, 150));
				if (prev) spawnSync("pbcopy", { input: prev, timeout: 3_000 });
			};
			const segments = t.split("\n");
			if (segments.some((s) => [...s].length > 80)) {
				await clipboardFallback();
				return;
			}
			for (let i = 0; i < segments.length; i++) {
				if (i > 0) await this.pressKey("enter");
				if (segments[i].length === 0) continue; // "\n\n" ⇒ consecutive Return
				let posted = -1;
				try {
					const r = runSwiftJSON<{ ok: boolean; posted: number }>(TYPE_UNICODE_SWIFT, SWIFT_TIMEOUT_MS, {
						CUA_TEXT: segments[i],
					});
					if (r.ok) posted = r.posted;
				} catch {
					/* swift failed to spawn/compile — clipboard fallback below */
				}
				if (posted === [...segments[i]].length) continue;
				if (posted > 0) {
					// Partial injection (2s cap): real keys already went out — a
					// paste would double-type the remainder. Surface it instead.
					throw new Error(`typeText: typeUnicode partially posted ${posted}/${segments[i].length} chars`);
				}
				await clipboardFallback(); // typeUnicode produced nothing → paste
				return;
			}
		},

		async pressKey(combo: string): Promise<void> {
			const m = await nut();
			const parts = combo.split("+").map((s) => s.trim()).filter(Boolean);
			const keys = parts.map((p) => mapKey(p));
			if (keys.length > 0 && keys.every((k) => typeof k === "number")) {
				// All parts resolved to enum values — press the combo atomically.
				await m.keyboard.pressKey(...(keys as import("@nut-tree-fork/nut-js").Key[]));
				return;
			}
			// Unresolvable combo: fall back to typing the literal text (minus separators).
			await m.keyboard.type(parts.join(""));
		},

		async scroll(d: "up" | "down", amount: number, at?: Point): Promise<void> {
			const m = await nut();
			if (at) await m.mouse.setPosition(new m.Point(Math.round(at.x), Math.round(at.y)));
			if (d === "up") await m.mouse.scrollUp(amount);
			else await m.mouse.scrollDown(amount);
		},

		async doctor(): Promise<DoctorReport> {
			const items: DoctorReport["items"] = [];
			let logical: { width: number; height: number } | null = null;
			try {
				const r = runSwiftJSON<{ ax: boolean; screenRecording: boolean; logicalWidth: number; logicalHeight: number }>(
					DOCTOR_SWIFT,
				);
				logical = { width: r.logicalWidth, height: r.logicalHeight };
				items.push({
					ok: r.ax,
					label: "Accessibility permission (AXIsProcessTrusted)",
					detail: r.ax ? "granted" : "not granted",
					fix: r.ax
						? undefined
						: "System Settings → Privacy & Security → Accessibility → enable the terminal/pi host process.",
				});
				items.push({
					ok: r.screenRecording,
					label: "Screen Recording permission (CGPreflightScreenCaptureAccess)",
					detail: r.screenRecording ? "granted" : "not granted",
					fix: r.screenRecording
						? undefined
						: "System Settings → Privacy & Security → Screen Recording → enable the terminal/pi host process, then restart it.",
				});
			} catch (e) {
				items.push({
					ok: false,
					label: "Swift doctor probe",
					detail: e instanceof Error ? e.message : String(e),
					fix: "Ensure Xcode Command Line Tools are installed (xcode-select --install).",
				});
			}
			try {
				const m = await nut();
				const w = await m.screen.width();
				const h = await m.screen.height();
				items.push({ ok: true, label: "nut.js input backend", detail: `main display ${w}x${h} (logical)` });
			} catch (e) {
				items.push({
					ok: false,
					label: "nut.js input backend",
					detail: e instanceof Error ? e.message : String(e),
					fix: "Run: npm i --prefix ~/.pi/agent @nut-tree-fork/nut-js",
				});
			}
		if (logical) {
			items.push({ ok: true, label: "Main display (logical)", detail: `${logical.width}x${logical.height}` });
		}
		// Content check: with Screen Recording missing-but-granted races (needs host
		// restart), captures still "succeed" but contain no window content — the
		// dHash collapses to a degenerate value. Catch that case explicitly.
		try {
			const shot = await takeScreenshot();
			const degenerate = /^([0-9a-f])\1+$/.test(shot.hash);
			items.push({
				ok: !degenerate,
				label: "Screenshot content check",
				detail: degenerate
					? `degenerate hash ${shot.hash} — window contents likely missing`
					: `ok (${shot.width}x${shot.height}, hash ${shot.hash.slice(0, 8)}…)`,
				fix: degenerate
					? "Screen Recording permission needs the pi host process to restart to take effect."
					: undefined,
			});
		} catch (e) {
			items.push({
				ok: false,
				label: "Screenshot content check",
				detail: e instanceof Error ? e.message : String(e),
			});
		}
		return { items };
		},
	};
}

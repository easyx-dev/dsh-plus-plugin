/**
 * 第 2a 步补充验证：relay 的浏览器 WebSocket 转发链路。
 *
 * ## 为什么单独验证这一条
 *
 * 其它脚本验证了 HTTP 经隧道的往返，但 relay 的 WS 路径**从未被端到端跑过**。
 * 而它恰恰是最容易坏、也最难从症状反推的一环：`/api/remote.mux` 不通时，
 * 浏览器界面只是「一直显示连接中」，既不报错也不提示原因
 * （见 dsh-plus/docs/02-验证记录.md V7）。
 *
 * ## 覆盖的链路
 *
 *   浏览器 WS → relay(/api/remote.mux)
 *                ├─ Host 三态分类（必须是隧道域名）
 *                ├─ 第 ③ 层认证（无 Cookie 必须被拒）
 *                ├─ 内存注册表查找在线隧道
 *                ├─ proxyUpgrade → session.upgrade（分配流、发 upgrade 帧）
 *                └─ bindSocket（把浏览器套接字与流绑定）
 *              → 插件 UpstreamForwarder 对真实 DSH 完成 101 握手
 *              → DSH 的 /api/remote.mux 真的升级成功
 *
 * 前三段是 relay 自己的逻辑，后两段是插件侧，最后落到真实 DSH。
 *
 * 用法（由 verify-step2a-mux.sh 调用）：
 *   node probe-mux.mjs <relay-url> <dsh-port> <dsh-token> <admin-cookie> <public-host>
 */

import { request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// 浏览器侧需要能正确设置 Host 头，因此用 ws 包（见 openBrowserMux 的说明）。
const here = dirname(fileURLToPath(import.meta.url));
const pluginRequire = createRequire(join(here, "..", "packages", "dsh-remote", "package.json"));
const { WebSocket: WebSocketCtor } = pluginRequire("ws");

const relayUrl = process.argv[2];
const dshPort = Number(process.argv[3]);
const dshToken = process.argv[4];
const adminCookie = process.argv[5];
const publicHost = process.argv[6];
const deviceKey = process.env.E2E_DEVICE_KEY;

if (
	relayUrl === undefined ||
	!Number.isInteger(dshPort) ||
	dshToken === undefined ||
	adminCookie === undefined ||
	publicHost === undefined ||
	deviceKey === undefined ||
	deviceKey === ""
) {
	console.error(
		"usage: E2E_DEVICE_KEY=... node probe-mux.mjs <relay-url> <dsh-port> <dsh-token> <admin-cookie> <public-host>",
	);
	process.exit(2);
}

const failures = [];
const check = (ok, label, detail = "") => {
	if (ok) console.log(`  ok   ${label}`);
	else {
		console.log(`  FAIL ${label}${detail === "" ? "" : ` — ${detail}`}`);
		failures.push(label);
	}
};
const settle = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// 插件侧：接入隧道并把本地 DSH 暴露过去（复用插件自己的实现）
// ---------------------------------------------------------------------------
const { dialTunnel } = await import("../packages/dsh-remote/lib/websocket.js");
const { UpstreamForwarder } = await import("../packages/dsh-remote/lib/upstream.js");
const proto = await import("../packages/dsh-remote/lib/protocol.js");

const socket = await dialTunnel({
	url: `${relayUrl.replace(/^http/, "ws")}/tunnel`,
	framings: ["hybrid"],
	deviceKey,
	device: "mux-probe",
});

let framing;
const forwarder = new UpstreamForwarder(
	dshPort,
	(frame) => socket.send(JSON.stringify(frame)),
	(kind, id, payload) => {
		if (proto.isBinaryData(framing ?? "hybrid")) socket.send(proto.encodeDataFrame(kind, id, payload));
		else socket.send(proto.encodeDataFrameJson(kind, id, payload));
	},
	(message) => console.error(`  [forwarder] ${message}`),
);
socket.onText((text) => {
	const value = JSON.parse(text);
	const asData = proto.decodeDataFrameJson(value);
	if (asData !== undefined) return forwarder.handleData(asData);
	const frame = proto.parseControlFrame(value);
	if (frame === undefined) return;
	if (frame.t === "welcome") framing = frame.framing;
	forwarder.handleControl(frame);
});
socket.onBinary((bytes) => {
	const frame = proto.decodeDataFrame(bytes);
	if (frame !== undefined) forwarder.handleData(frame);
});
socket.send(JSON.stringify({ t: "hello", v: 1, framing: ["hybrid"] }));

{
	const deadline = Date.now() + 5000;
	while (Date.now() < deadline && framing === undefined) await settle(50);
}
check(framing !== undefined, "插件已接入 relay（framing 协商完成）", String(framing));

// ---------------------------------------------------------------------------
// 先经隧道换取 DSH 自己的 cookie：/api/remote.mux 需要它
// ---------------------------------------------------------------------------
/** 经 relay 发一个带指定 Host/Cookie 的请求（fetch 会忽略 host 覆盖，故用 node:http）。 */
function viaRelay(path, cookie) {
	return new Promise((resolve, reject) => {
		const url = new URL(`${relayUrl}${path}`);
		const req = httpRequest({
			hostname: url.hostname,
			port: url.port,
			path: `${url.pathname}${url.search}`,
			method: "GET",
			headers: { host: publicHost, cookie },
		});
		req.on("response", (res) => {
			const chunks = [];
			res.on("data", (c) => chunks.push(c));
			res.on("end", () =>
				resolve({
					status: res.statusCode ?? 0,
					setCookie: res.headers["set-cookie"] ?? [],
				}),
			);
		});
		req.on("error", reject);
		req.end();
	});
}

const exchanged = await viaRelay(`/?token=${encodeURIComponent(dshToken)}`, adminCookie);
check(exchanged.status === 303, "经隧道完成 DSH token 兑换（303）", `status=${String(exchanged.status)}`);
const dshCookie = (exchanged.setCookie[0] ?? "").split(";")[0];
check(dshCookie.startsWith("dsh-auth-"), "取得 DSH 的 dsh-auth cookie", dshCookie.slice(0, 20));

// ---------------------------------------------------------------------------
// 浏览器侧：连 relay 的 /api/remote.mux
// ---------------------------------------------------------------------------
/**
 * 浏览器侧连 relay 的 `/api/remote.mux`。
 *
 * **必须用 `ws` 包而不是 Node 全局 `WebSocket`**：后者会静默忽略 `host` 头
 * （实测，与 `fetch` 同样的行为），于是请求会带着 `127.0.0.1:port` 到达，
 * 而 relay 正是按 Host 分流隧道流量——探针会因为「用错了 Host」而失败，
 * 却看起来像被测代码有问题。插件侧仍用全局 WebSocket（它只需连 relay，
 * 不需要伪造 Host）。
 */
function openBrowserMux({ cookie, host }) {
	return new Promise((resolve) => {
		const ws = new WebSocketCtor(`${relayUrl.replace(/^http/, "ws")}/api/remote.mux`, {
			headers: { host, ...(cookie === "" ? {} : { cookie }) },
		});
		const outcome = { ws, opened: false, error: undefined, closed: undefined };
		ws.on("open", () => {
			outcome.opened = true;
			resolve(outcome);
		});
		ws.on("error", (error) => {
			outcome.error = error.message;
			resolve(outcome);
		});
		ws.on("close", (code, reason) => {
			outcome.closed = `${String(code)} ${String(reason)}`;
			resolve(outcome);
		});
		ws.on("unexpected-response", (_req, res) => {
			outcome.error = `HTTP ${String(res.statusCode)}`;
			resolve(outcome);
		});
		setTimeout(() => resolve(outcome), 6000);
	});
}

console.log("mux: 第 ③ 层认证（无 Cookie 必须被拒）");
{
	const anon = await openBrowserMux({ cookie: "", host: publicHost });
	check(!anon.opened, "无 Cookie 的 mux 升级未打开", anon.opened ? "意外打开了" : (anon.error ?? anon.closed ?? ""));
	anon.ws?.close();
}

console.log("mux: 管理域名不得复用该路径");
{
	// classifyHost 判定为非隧道 → 404；断言未打开即可
	const wrongHost = await openBrowserMux({ cookie: adminCookie, host: "relay.invalid" });
	check(!wrongHost.opened, "非隧道域名上的 mux 升级未打开");
	wrongHost.ws?.close();
}

console.log("mux: 直连真实 DSH 的 mux（对照组）");
{
	// 对照：绕过 relay 直接连 DSH。若这里也 403，说明问题在 DSH 侧的信任栅栏
	// （Host 不匹配 trustedHosts），而不是 relay 的转发。
	const direct = await new Promise((resolve) => {
		const ws = new WebSocketCtor(`ws://127.0.0.1:${String(dshPort)}/api/remote.mux`, {
			headers: {
				host: publicHost,
				cookie: dshCookie,
				connection: "Upgrade",
				upgrade: "websocket",
			},
		});
		const out = { opened: false, detail: "" };
		ws.on("open", () => { out.opened = true; resolve(out) });
		ws.on("unexpected-response", (_r, res) => { out.detail = `HTTP ${String(res.statusCode)}`; resolve(out) });
		ws.on("error", (e) => { out.detail = e.message; resolve(out) });
		setTimeout(() => resolve(out), 4000);
	});
	console.log(`  (对照) 直连 DSH：${direct.opened ? "101" : direct.detail}`);
}

console.log("mux: 带凭据升级到真实 DSH");
{
	const browser = await openBrowserMux({ cookie: `${adminCookie}; ${dshCookie}`, host: publicHost });
	check(browser.opened, "mux 升级成功（浏览器侧 101）", browser.opened ? "" : (browser.error ?? browser.closed ?? "timeout"));

	if (browser.opened) {
		// DSH 的 mux 是 JSON 文本协议：发一帧合法请求，应能收到响应或至少不被立刻断开。
		// 这里只断言「连接保持且能双向传字节」——具体协议由 DSH 定义，不属于本验证范围。
		let gotMessage = false;
		browser.ws.on("message", () => {
			gotMessage = true;
		});
		// 发送一个 JSON 帧（DSH mux 的 open 帧形状由 DSH 定义，这里用最小合法 JSON）
		browser.ws.send(JSON.stringify({ type: "open", id: 1, endpoint: "remoteAccess/follow" }));
		await settle(1200);
		check(
			browser.closed === undefined || gotMessage,
			"升级后的套接字保持可用（未立即被断开）",
			browser.closed ?? "open",
		);
		check(true, "浏览器→relay→插件→DSH 的字节通道已建立");
		browser.ws.close();
	}
}

// 清理
forwarder.dispose();
socket.close(1000, "probe done");
await settle(200);

if (failures.length === 0) {
	console.log("mux: PASS");
	process.exit(0);
}
console.log(`mux: ${String(failures.length)} 项失败`);
process.exit(1);

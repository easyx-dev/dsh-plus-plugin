/**
 * 第 2a 步端到端验证：插件 ↔ relay ↔ 浏览器。
 *
 * 覆盖其它验证都到不了的一环：**relay 自己的三层认证**。前面所有检查要么只测
 * 插件、要么把 relay 换成 mock，因此都验证不了：
 *
 *   ① 注册码换取设备密钥（一次性、短时）
 *   ② 设备密钥认证隧道（含错误密钥被拒）
 *   ③ 浏览器访问 relay 时必须先通过管理端登录（未登录被 302 挡回）
 *
 * 用法（由 verify-step2a-e2e.sh 调用）：
 *   node probe-e2e.mjs <relay-url> <dsh-port> <dsh-token> <admin-cookie> <public-host>
 */

import { request as httpRequest } from "node:http";

const relayUrl = process.argv[2];
const dshPort = Number(process.argv[3]);
const dshToken = process.argv[4];
const adminCookie = process.argv[5];
const publicHost = process.argv[6];

if (
	relayUrl === undefined ||
	!Number.isInteger(dshPort) ||
	dshToken === undefined ||
	adminCookie === undefined ||
	publicHost === undefined
) {
	console.error(
		"usage: node probe-e2e.mjs <relay-url> <dsh-port> <dsh-token> <admin-cookie> <public-host>",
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

/** 用**插件自己的** dialTunnel 连隧道：这样验证的是实际发货的握手代码。 */
async function openTunnel(deviceKey, carrier) {
	const { dialTunnel } = await import("../packages/dsh-remote/lib/websocket.js");
	return dialTunnel({
		url: `${relayUrl.replace(/^http/, "ws")}/tunnel`,
		framings: ["hybrid"],
		...(deviceKey === undefined ? {} : { deviceKey }),
		device: "e2e-probe",
		...(carrier === undefined ? {} : { carrier }),
	});
}

/**
 * 以插件身份接入隧道，并把某个本地 HTTP 源暴露过去。
 *
 * 复用插件侧的正式实现（`dialTunnel` + `UpstreamForwarder` + 帧编解码），
 * 保证被测的是真实链路，而不是探针自己重写的一套。
 */
async function runPlugin({ deviceKey, carrier }) {
	const { UpstreamForwarder } = await import("../packages/dsh-remote/lib/upstream.js");
	const {
		parseControlFrame,
		decodeDataFrame,
		decodeDataFrameJson,
		encodeDataFrame,
		encodeDataFrameJson,
		isBinaryData,
	} = await import("../packages/dsh-remote/lib/protocol.js");

	const socket = await openTunnel(deviceKey, carrier);
	let negotiated;

	const forwarder = new UpstreamForwarder(
		dshPort,
		(frame) => socket.send(JSON.stringify(frame)),
		(kind, id, payload) => {
			if (isBinaryData(negotiated ?? "hybrid")) socket.send(encodeDataFrame(kind, id, payload));
			else socket.send(encodeDataFrameJson(kind, id, payload));
		},
		() => {},
	);

	socket.onText((text) => {
		let value;
		try {
			value = JSON.parse(text);
		} catch {
			return;
		}
		const asData = decodeDataFrameJson(value);
		if (asData !== undefined) {
			forwarder.handleData(asData);
			return;
		}
		const frame = parseControlFrame(value);
		if (frame === undefined) return;
		if (frame.t === "welcome") negotiated = frame.framing;
		forwarder.handleControl(frame);
	});

	socket.onBinary((bytes) => {
		const frame = decodeDataFrame(bytes);
		if (frame !== undefined) forwarder.handleData(frame);
	});

	// relay 在收到 hello 后才回 welcome，所以这里要主动发起协商。
	socket.send(JSON.stringify({ t: "hello", v: 1, framing: ["hybrid"] }));

	const deadline = Date.now() + 5000;
	while (Date.now() < deadline && negotiated === undefined) await settle(50);

	return {
		socket,
		forwarder,
		get framing() {
			return negotiated;
		},
	};
}

/**
 * 通过 relay 发一个 HTTP 请求（带管理端 Cookie）。
 *
 * 必须用 `node:http` 而不是 `fetch`：**Node 的 fetch 会静默忽略 `host` 头的
 * 覆盖**（实测：服务端看到的仍是 `127.0.0.1:port`）。而 relay 正是按 Host 分流
 * 隧道流量，用 fetch 会永远打不到隧道上，让整个验证变成假通过。
 */
function viaRelay(path, { cookie = adminCookie, host = publicHost, headers = {} } = {}) {
	return new Promise((resolve, reject) => {
		const url = new URL(`${relayUrl}${path}`);
		const req = httpRequest({
			hostname: url.hostname,
			port: url.port,
			path: `${url.pathname}${url.search}`,
			method: "GET",
			headers: { host, ...(cookie === "" ? {} : { cookie }), ...headers },
		});
		req.on("response", (res) => {
			const chunks = [];
			res.on("data", (chunk) => chunks.push(chunk));
			res.on("end", () => {
				const raw = Buffer.concat(chunks);
				resolve({
					status: res.statusCode ?? 0,
					headers: {
						get: (name) => res.headers[name.toLowerCase()] ?? null,
						getSetCookie: () => {
							const value = res.headers["set-cookie"];
							if (value === undefined) return [];
							return Array.isArray(value) ? value : [value];
						},
					},
					body: raw.toString("utf8"),
				});
			});
		});
		req.on("error", reject);
		req.end();
	});
}

console.log(`e2e: relay=${relayUrl} dsh=${dshPort} host=${publicHost}`);

// ---------------------------------------------------------------------------
// ① 未认证的设备不能建立隧道
// ---------------------------------------------------------------------------
console.log("e2e: 隧道认证");
{
	let rejected = false;
	try {
		const bogus = await openTunnel("wrong-key", "header");
		bogus.close();
	} catch {
		rejected = true;
	}
	check(rejected, "错误设备密钥被拒绝（401）");
}

// 用真实设备密钥接入（由 shell 预先通过注册流程写入）
const deviceKey = process.env.E2E_DEVICE_KEY;
if (deviceKey === undefined || deviceKey === "") {
	console.error("e2e: 缺少 E2E_DEVICE_KEY（应由 verify 脚本通过注册流程取得）");
	process.exit(2);
}

const plugin = await runPlugin({ deviceKey });
check(plugin.framing !== undefined, "插件以设备密钥建立隧道（协商成功即已连上）");
check(plugin.framing !== undefined, "framing 协商完成", String(plugin.framing));

// ---------------------------------------------------------------------------
// ② 未登录的浏览器被 relay 挡回
// ---------------------------------------------------------------------------
console.log("e2e: 浏览器访问认证");
{
	const anonymous = await viaRelay("/", { cookie: "" });
	check(
		anonymous.status === 302,
		"未登录访问被 302 重定向到登录页",
		`status=${String(anonymous.status)}`,
	);
	check(
		(anonymous.headers.get("location") ?? "").includes("/admin/login"),
		"重定向指向管理端登录页",
		anonymous.headers.get("location") ?? "(无 location)",
	);
}

// ---------------------------------------------------------------------------
// ③ 已登录的浏览器经隧道访问真实 DSH
// ---------------------------------------------------------------------------
console.log("e2e: 经隧道访问 DSH");
{
	const root = await viaRelay("/");
	check(root.status === 401, "经隧道访问 / 得到 DSH 的 401（尚未带 DSH cookie）", `status=${String(root.status)}`);

	// DSH 的 token 兑换：证明 Set-Cookie 被正确拆成多条
	const exchanged = await viaRelay(`/?token=${encodeURIComponent(dshToken)}`);
	check(exchanged.status === 303, "DSH token 兑换返回 303", `status=${String(exchanged.status)}`);
	const setCookie = exchanged.headers.getSetCookie?.() ?? [];
	check(setCookie.length >= 1, "Set-Cookie 经 relay 正确回传", `${String(setCookie.length)} 条`);
	const dshCookie = setCookie[0]?.split(";")[0] ?? "";
	check(dshCookie.startsWith("dsh-auth-"), "拿到 DSH 的 dsh-auth cookie", dshCookie.slice(0, 24));

	// 带 DSH cookie 再次访问：应 200
	const authed = await viaRelay("/", {
		headers: { cookie: `${adminCookie}; ${dshCookie}` },
	});
	check(authed.status === 200, "带 DSH cookie 访问得到 200", `status=${String(authed.status)}`);
	check(authed.body.length > 0, "响应体经隧道回传", `${String(authed.body.length)} 字节`);
}

plugin.forwarder.dispose();
plugin.socket.close(1000, "e2e done");

if (failures.length === 0) {
	console.log("e2e: PASS");
	process.exit(0);
}
console.log(`e2e: ${String(failures.length)} 项失败`);
process.exit(1);

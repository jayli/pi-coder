/**
 * connect — pi-intercom 的最简平替：关联另一个同机 pi 会话，显式发送消息、等回复，
 * 再让本地会话带着对端返回继续动作。
 *
 * 每个加载了本扩展的会话在 `~/.pi/agent/connect/<sessionId>.sock` 监听一个 Unix socket
 * （`PI_CONNECT_DIR` 可覆盖）。`/link <sessionID>` 直接连对方 socket，不经过 broker、
 * 无离线邮箱、无心跳/重连：对方退出（内核关闭 socket）就立刻断开；`/link` 不带参数列出
 * 当前目录正在运行的其他会话供选择，`/unlink` 断链。
 *
 * 显式发送（普通输入框文字始终留给本会话，不做任何拦截）：
 *   - `/send <消息>`：发给当前 link 的会话；
 *   - `@<sessionID> <消息>`：发给指定会话（未连接时按需打开 socket，需目标在线）。
 *
 * 协议是 NDJSON（一行一个 JSON 对象），六类消息见 protocol.ts：
 *   - hello：建连后互发，确认彼此 session id；
 *   - message：把显式发送的文本发给对端；
 *   - reply：对端在 agent_settled 时取最后一条有效 assistant 文本回传；
 *   - reject：接收方拒收（未建链 / 发送者身份不符）时回给发送方；
 *   - linkcheck / linkok：接收方**反连发送方自报的 socket**核实「你自己有没有一条指向我的活连接」。
 *
 * **接收侧授权（2026-12-23）**：任何同机进程都能连上这个 0600 socket（包括 agent 自己 spawn 的
 * bash 脚本），所以「连得上」不等于「有权发消息」。入站 message 必须同时过三道门才投递：
 * ① 已完成 hello 握手；② `message.from` 与 hello 报的 id 一致；③ 反连 `from` 的 socket 问
 * linkcheck，对方答 linkok(linked=true) —— 即发送方进程**真的 /link 过本会话**。裸脚本能伪造
 * 前两样，但它无法让发送方 pi 进程持有那条出站连接，第三样过不去。任一门不过：丢弃 + 回
 * reject + 给接收方一条警告，绝不注入、绝不 triggerTurn。
 *
 * 连接期间输入框边框改为固定优先级颜色（见 colors.ts / border.ts）：warning → syntaxString
 * → thinkingHigh → accent，发起方从全局登记表（`<socket dir>/colors.json`）依次取第一个
 * 未被占用的候选槽位，随 hello 可选 `color` 字段告知对端，两端同色；断开即释放恢复。
 * 多连接同屏时显示最近建立那条连接的色；候选全被占用时才复用占用最少的颜色。
 *
 * 本文件的接线全部包在 try/catch 里（stale ctx / 宿主差异），不把异常漏给宿主。
 */

import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import {
	createLineDecoder,
	encodeWireMessage,
	isValidSessionId,
	lastAssistantReply,
	parseAtTargetInput,
	parseWireMessage,
	resolveSocketDir,
	socketPathFor,
	type HelloWireMessage,
	type LineDecoder,
	type LinkOkWireMessage,
	type ReplyWireMessage,
	type WireMessage,
} from "./protocol.ts";
import { buildColorPool, releaseColor, reserveColor } from "./colors.ts";
import { installBorderOverride, type BorderEditorLike, type BorderThemeLike } from "./border.ts";
import { listOnlineSessions, removeSessionMetadata, sessionMetadataPath, writeSessionMetadata } from "./sessions.ts";
// link 标记的 status key 单一来源：statusline 那边 import 同一份常量来识别「有后台任务时让位」。
import { STATUS_KEY } from "./status.ts";

const CONNECT_CUSTOM_TYPE = "connect";

/** 反连核实对端建链的超时（本地 Unix socket 正常亚毫秒级；超时按未建链拒收）。 */
const LINK_CHECK_TIMEOUT_MS = 2000;

/** 拒收理由（发给发送方的 reason，措辞进 pi 的错误帧，改动前复核重试词表）。 */
const REJECT_NOT_LINKED = "not linked: peer has no outbound link to this session";
const REJECT_SENDER_MISMATCH = "sender mismatch: message.from differs from hello session id";

type Connection = {
	socket: net.Socket;
	decoder: LineDecoder;
	peerSessionId?: string;
	initiatedByUs: boolean;
	/** 建连成功 / 已收到过对端数据之后才算 established；connect 失败本身不弹「已断开」。 */
	established: boolean;
	/**
	 * 这条连接是否已握手、可以承载消息。出站：connect 成功即 true（主动 /link 就是授权动作）；
	 * 入站：accept 时 false，收到对端 hello 才 true。探活连上就断、不发 hello ⇒ 永远 false。
	 */
	authorized: boolean;
	closed: boolean;
	/** 建立顺序（自增）：多条连接同屏时「最近建立」的那条决定边框色。 */
	order: number;
	/** 连接期间占用的主题主色槽位（发起方申请或从对端 hello 采用）；无颜色时 undefined。 */
	colorSlot?: string;
};

type PendingOutbound = {
	connection: Connection;
	to: string;
};

type InboundPending = {
	id: string;
	connection: Connection;
	from: string;
	/** 收到消息时当前分支的条目数：settled 时只在这个边界之后找回复，避免误拿旧回合的 assistant 文本。 */
	branchLengthAtReceipt: number;
};

function notify(ctx: ExtensionContext | undefined, message: string, level: "info" | "warning" | "error" = "info"): void {
	try {
		ctx?.ui?.notify(message, level);
	} catch {
		// stale ctx / 无 UI
	}
}

function sendMessageSafe(
	pi: ExtensionAPI,
	content: string,
	details: Record<string, unknown>,
	ctx: ExtensionContext | undefined,
): void {
	let idle = true;
	try {
		if (ctx && typeof ctx.isIdle === "function") idle = ctx.isIdle();
	} catch {
		idle = true;
	}
	try {
		pi.sendMessage(
			{ customType: CONNECT_CUSTOM_TYPE, content, display: true, details },
			{ triggerTurn: true, deliverAs: idle ? undefined : "followUp" },
		);
	} catch {
		// 宿主不支持 / stale：忽略
	}
}

/** 取当前皮肤（`ctx.ui.theme` 是活 Proxy，换肤后跟随）；旧 ctx 作废时返回 undefined，永不抛。 */
function liveTheme(ctx: ExtensionContext | undefined): BorderThemeLike | undefined {
	try {
		const theme = (ctx as { ui?: { theme?: unknown } } | undefined)?.ui?.theme;
		if (theme && typeof theme === "object") return theme as BorderThemeLike;
	} catch {
		// stale ctx / 非 TUI 模式
	}
	return undefined;
}

/** 取当前皮肤的角色表（配色池来源），拿不到返回 undefined。 */
function liveThemeColors(ctx: ExtensionContext | undefined): unknown {
	try {
		return (ctx as { ui?: { theme?: { colors?: unknown } } } | undefined)?.ui?.theme?.colors;
	} catch {
		return undefined;
	}
}

/** 编辑器工厂的幂等标记（同一工厂不重复嵌套包装）。 */
const EDITOR_WRAPPER = Symbol.for("pi.connect.editorWrapper");

type EditorFactoryLike = (tui: unknown, theme: unknown, keybindings: unknown) => BorderEditorLike | undefined;

type DefaultEditorCtor = new (tui: unknown, theme: unknown, keybindings: unknown) => BorderEditorLike;

/** 动态 import 的默认编辑器构造器（仅在没有任何自定义编辑器工厂时用）。 */
let defaultEditorCtor: DefaultEditorCtor | null | undefined;

async function loadDefaultEditorCtor(): Promise<DefaultEditorCtor | undefined> {
	if (defaultEditorCtor !== undefined) return defaultEditorCtor ?? undefined;
	try {
		const mod = (await import("@earendil-works/pi-coding-agent")) as { CustomEditor?: DefaultEditorCtor };
		defaultEditorCtor = typeof mod.CustomEditor === "function" ? mod.CustomEditor : null;
	} catch {
		// 直接 node import 的测试环境 / 老版本 pi：拿不到构造器
		defaultEditorCtor = null;
	}
	return defaultEditorCtor ?? undefined;
}
export default function connectExtension(pi: ExtensionAPI): void {
	let generation = 0;
	let sessionId: string | undefined;
	let socketDir = "";
	let listenerPath: string | undefined;
	let metadataPath: string | undefined;
	/** 本次监听的会话元数据起点（session_info_changed 重写时沿用，不重置排序）。 */
	let sessionStartedAt: number | undefined;
	let server: net.Server | undefined;
	let activeConnection: Connection | undefined;
	let lastCtx: ExtensionContext | undefined;
	const connections = new Set<Connection>();
	const pendingOutbound = new Map<string, PendingOutbound>();
	let inboundPending: InboundPending[] = [];
	/** 连接建立序号：每条连接自增，用于「最近建立」判定。 */
	let connectionSeq = 0;
	/** 当前输入框边框应显示的槽位（最近建立且带颜色的连接）；无连接色时 undefined。 */
	let currentBorderSlot: string | undefined;
	let activeTui: { requestRender?: () => void } | undefined;

	const refreshBorder = (): void => {
		let best: Connection | undefined;
		for (const connection of connections) {
			if (connection.closed || !connection.colorSlot) continue;
			if (!best || connection.order > best.order) best = connection;
		}
		currentBorderSlot = best?.colorSlot;
		try {
			activeTui?.requestRender?.();
		} catch {
			// stale tui
		}
	};

	/** 连接断开时释放它占用的配色登记（同一 peer 还有别的存活连接时保留）。 */
	const releaseConnectionColor = (connection: Connection): void => {
		const slot = connection.colorSlot;
		if (!slot) return;
		connection.colorSlot = undefined;
		if (!sessionId || !connection.peerSessionId) return;
		const stillUsedByPeer = [...connections].some(
			(item) => item !== connection && !item.closed && item.peerSessionId === connection.peerSessionId,
		);
		if (stillUsedByPeer) return;
		try {
			const dir = socketDir || resolveSocketDir();
			releaseColor(dir, [sessionId, connection.peerSessionId]);
		} catch {
			// 登记表不可写：不影响断开
		}
	};

	const updateStatus = (): void => {
		if (!lastCtx) return;
		try {
			if (!lastCtx.hasUI) return;
			const peer = activeConnection && !activeConnection.closed ? activeConnection.peerSessionId : undefined;
			if (!peer) {
				lastCtx.ui.setStatus(STATUS_KEY, undefined);
				return;
			}
			const waiting = [...pendingOutbound.values()].some((item) => item.connection === activeConnection);
			lastCtx.ui.setStatus(STATUS_KEY, waiting ? `→ ${peer} (waiting)` : `→ ${peer}`);
		} catch {
			// stale ctx
		}
	};

	/** 发起方为连接申请一个全局未占用的主色槽位（失败/池耗尽时不改色）。 */
	const reserveConnectionColor = (connection: Connection, peerId: string, ctx?: ExtensionContext): void => {
		if (connection.colorSlot) return;
		if (!sessionId) return;
		try {
			const dir = socketDir || resolveSocketDir();
			const pool = buildColorPool(liveThemeColors(ctx ?? lastCtx));
			if (pool.length === 0) return;
			const allocation = reserveColor(dir, pool, [sessionId, peerId]);
			if (!allocation) return;
			connection.colorSlot = allocation.slot;
			refreshBorder();
		} catch {
			// 配色失败不影响连接
		}
	};

	const installEditorWrapper = (ctx: ExtensionContext, ctor?: DefaultEditorCtor): boolean => {
		try {
			if (!ctx.hasUI) return false;
			const ui = ctx.ui as unknown as {
				getEditorComponent?: () => EditorFactoryLike | undefined;
				setEditorComponent?: (factory: EditorFactoryLike | undefined) => void;
			};
			if (typeof ui.setEditorComponent !== "function") return false;
			const previous = typeof ui.getEditorComponent === "function" ? ui.getEditorComponent() : undefined;
			if (previous && (previous as unknown as Record<symbol, unknown>)[EDITOR_WRAPPER]) return false;
			if (!previous && typeof ctor !== "function") return false;
			const factory: EditorFactoryLike = (tui, theme, keybindings) => {
				activeTui = tui as { requestRender?: () => void } | undefined;
				let editor: BorderEditorLike | undefined;
				if (previous) editor = previous(tui, theme, keybindings);
				else if (ctor) editor = new ctor(tui, theme, keybindings);
				if (!editor) return undefined;
				installBorderOverride(
					editor,
					() => currentBorderSlot,
					() => liveTheme(lastCtx),
				);
				return editor;
			};
			(factory as unknown as Record<symbol, unknown>)[EDITOR_WRAPPER] = true;
			ui.setEditorComponent(factory);
			refreshBorder();
			return true;
		} catch {
			return false;
		}
	};

	const isEditorWrapped = (ctx: ExtensionContext): boolean => {
		try {
			const ui = ctx.ui as unknown as { getEditorComponent?: () => unknown };
			const previous = typeof ui.getEditorComponent === "function" ? ui.getEditorComponent() : undefined;
			return Boolean(previous && (previous as Record<symbol, unknown>)[EDITOR_WRAPPER]);
		} catch {
			return false;
		}
	};

	const clearConnection = (connection: Connection, reason: string): void => {
		if (connection.closed) return;
		const wasActive = activeConnection === connection;
		connection.closed = true;
		connections.delete(connection);
		if (wasActive) activeConnection = undefined;
		// 该连接上还没回的请求：给本会话注入一条错误回复，避免永久等待。
		const failed = [...pendingOutbound.entries()].filter(([, pending]) => pending.connection === connection);
		for (const [id, pending] of failed) {
			pendingOutbound.delete(id);
			sendMessageSafe(
				pi,
				`**Reply from session ${pending.to} failed**: ${reason}`,
				{ kind: "reply-error", id, from: pending.to },
				lastCtx,
			);
		}
		// 该连接上没回出去的入站消息：丢弃（对端已断开，无从回传）。
		inboundPending = inboundPending.filter((item) => item.connection !== connection);
		releaseConnectionColor(connection);
		refreshBorder();
		if (wasActive && connection.established) {
			const peer = connection.peerSessionId ?? "peer";
			notify(lastCtx, `与 ${peer} 的连接已断开（${reason}）`, "warning");
		}
		updateStatus();
	};

	/** 本进程有没有一条指向 target 的、已握手的活出站连接（linkcheck 的判据）。 */
	const hasOutboundLinkTo = (target: string): boolean => {
		for (const item of connections) {
			if (item.closed || item.socket.destroyed) continue;
			if (!item.initiatedByUs || !item.authorized) continue;
			if (item.peerSessionId === target) return true;
		}
		return false;
	};

	/**
	 * 反连发送方自报的 socket，问它「你自己有没有一条指向我的活连接」。
	 * 只有拿到 linkok(linked=true) 才算授权；连不上 / 超时 / 答 false 一律拒收。
	 * 这条反连只发 linkcheck、不发 hello，所以对端不会把它当成建链。
	 */
	const verifyPeerLink = (peerId: string): Promise<boolean> => {
		if (!sessionId || !isValidSessionId(peerId)) return Promise.resolve(false);
		const dir = socketDir || resolveSocketDir();
		const file = socketPathFor(dir, peerId);
		if (!fs.existsSync(file)) return Promise.resolve(false);
		return new Promise((resolve) => {
			let settled = false;
			let buffer = "";
			const id = randomUUID();
			const socket = net.createConnection({ path: file });
			const finish = (ok: boolean): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				try {
					socket.destroy();
				} catch {
					// ignore
				}
				resolve(ok);
			};
			const timer = setTimeout(() => finish(false), LINK_CHECK_TIMEOUT_MS);
			timer.unref?.();
			socket.on("data", (chunk) => {
				buffer += chunk.toString("utf8");
				let index = buffer.indexOf("\n");
				while (index >= 0) {
					const line = buffer.slice(0, index);
					buffer = buffer.slice(index + 1);
					const wire = parseWireMessage(line);
					if (wire?.type === "linkok" && wire.id === id) return finish(wire.linked === true);
					index = buffer.indexOf("\n");
				}
			});
			socket.once("connect", () => {
				try {
					socket.write(encodeWireMessage({ type: "linkcheck", id, from: sessionId!, target: sessionId! }));
				} catch {
					finish(false);
				}
			});
			socket.once("error", () => finish(false));
			socket.once("close", () => finish(false));
		});
	};

	/** 拒收一条入站消息：回 reject 帧 + 给接收方警告，绝不注入。 */
	const rejectInbound = (connection: Connection, id: string, from: string, reason: string): void => {
		try {
			connection.socket.write(encodeWireMessage({ type: "reject", id, from: sessionId ?? "", reason }));
		} catch {
			// 对端已断开
		}
		notify(lastCtx, `connect: 拒收来自 ${from || "(unknown)"} 的消息（${reason}）`, "warning");
	};

	/**
	 * 入站连接被核实为真建链后才登记：状态栏 / activeConnection / 通知。
	 * 不能光凭 hello 就登记 —— 裸客户端只发一个 hello 就能占住 activeConnection，
	 * 让随后真对端的 /link 抢不到位置，/send 发到假连接上（实测）。
	 */
	const adoptInboundConnection = (connection: Connection): void => {
		if (connection.closed) return;
		const peer = connection.peerSessionId ?? "peer";
		if (!activeConnection || activeConnection.closed || activeConnection.socket.destroyed) {
			activeConnection = connection;
		}
		notify(lastCtx, `link: ${peer} 已连接到本会话`, "info");
		updateStatus();
	};

	/** 入站消息投递（三道门全过之后才跑到这里）。 */
	const deliverInbound = (connection: Connection, wire: { id: string; from: string; text: string }): void => {
		let branchLengthAtReceipt = 0;
		try {
			const branch = lastCtx?.sessionManager?.getBranch?.();
			if (Array.isArray(branch)) branchLengthAtReceipt = branch.length;
		} catch {
			// stale ctx
		}
		inboundPending.push({ id: wire.id, connection, from: wire.from, branchLengthAtReceipt });
		sendMessageSafe(
			pi,
			`**From session ${wire.from}**\n\n${wire.text}`,
			{ kind: "message", id: wire.id, from: wire.from },
			lastCtx,
		);
	};

	const handleLine = (connection: Connection, line: string): void => {
		const wire: WireMessage | undefined = parseWireMessage(line);
		if (!wire) return;
		if (wire.type === "hello") {
			connection.peerSessionId = wire.sessionId;
			connection.established = true;
			connection.authorized = true;
			if (wire.color && connection.colorSlot === undefined) {
				// 发起方申请并随 hello 带来的槽位（或双方同时发起时对方先登记的那个）
				connection.colorSlot = wire.color;
				refreshBorder();
			}
			if (!connection.initiatedByUs) {
				// 入站握手：先反连核实对端真的 /link 过本会话，通过才登记。
				// 不能光凭 hello 就登记 —— 裸客户端只发一个 hello 就能占住 activeConnection，
				// 让随后真对端的 /link 抢不到位置，/send 发到假连接上（实测）。
				const peerId = wire.sessionId;
				void verifyPeerLink(peerId).then((linked) => {
					if (connection.closed || !linked) return;
					adoptInboundConnection(connection);
				});
				return;
			}
			updateStatus();
			return;
		}
		if (wire.type === "linkcheck") {
			// 对端在核实「本进程有没有指向它的活出站连接」。只答事实，不建链、不注入。
			const answer: LinkOkWireMessage = {
				type: "linkok",
				id: wire.id,
				from: sessionId ?? "",
				linked: hasOutboundLinkTo(wire.from),
			};
			try {
				connection.socket.write(encodeWireMessage(answer));
			} catch {
				// ignore
			}
			return;
		}
		if (wire.type === "message") {
			if (!connection.authorized) {
				rejectInbound(connection, wire.id, wire.from, REJECT_NOT_LINKED);
				return;
			}
			if (wire.from !== connection.peerSessionId) {
				rejectInbound(connection, wire.id, wire.from, REJECT_SENDER_MISMATCH);
				return;
			}
			// 出站连接（本会话主动 /link 的）无需再核实；入站必须反连确认对端真的 link 过本会话。
			if (connection.initiatedByUs) {
				deliverInbound(connection, wire);
				return;
			}
			const peerId = wire.from;
			void verifyPeerLink(peerId).then((linked) => {
				if (connection.closed) return;
				if (!linked) {
					rejectInbound(connection, wire.id, peerId, REJECT_NOT_LINKED);
					return;
				}
				deliverInbound(connection, wire);
			});
			return;
		}
		if (wire.type === "reject") {
			const pending = pendingOutbound.get(wire.id);
			if (!pending) return;
			pendingOutbound.delete(wire.id);
			const from = wire.from?.trim() || pending.to;
			sendMessageSafe(
				pi,
				`**Reply from session ${from} failed**: ${wire.reason}`,
				{ kind: "reply-error", id: wire.id, from },
				lastCtx,
			);
			updateStatus();
			return;
		}
		if (wire.type === "reply") {
			const pending = pendingOutbound.get(wire.id);
			if (!pending) return;
			pendingOutbound.delete(wire.id);
			const from = wire.from?.trim() || pending.to;
			if (wire.error) {
				sendMessageSafe(
					pi,
					`**Reply from session ${from} failed**: ${wire.error}`,
					{ kind: "reply-error", id: wire.id, from },
					lastCtx,
				);
			} else {
				sendMessageSafe(
					pi,
					`**Reply from session ${from}**\n\n${wire.text ?? ""}`,
					{ kind: "reply", id: wire.id, from },
					lastCtx,
				);
			}
			updateStatus();
		}
	};

	const attachConnection = (socket: net.Socket, initiatedByUs: boolean): Connection => {
		const connection: Connection = {
			socket,
			decoder: createLineDecoder(
				(line) => {
					if (connection.closed) return;
					handleLine(connection, line);
				},
				() => {
					clearConnection(connection, "对端消息过长");
					try {
						socket.destroy();
					} catch {
						// ignore
					}
				},
			),
			initiatedByUs,
			established: !initiatedByUs,
			authorized: initiatedByUs,
			closed: false,
			order: ++connectionSeq,
		};
		connections.add(connection);
		socket.on("data", (chunk) => {
			if (connection.closed) return;
			connection.decoder.push(chunk);
		});
		socket.on("error", (error: NodeJS.ErrnoException) => {
			clearConnection(connection, error?.code ?? error?.message ?? "连接出错");
		});
		socket.on("close", () => {
			clearConnection(connection, "对端已退出");
		});
		return connection;
	};

	const sendHello = (connection: Connection): void => {
		if (!sessionId) return;
		const hello: HelloWireMessage = { type: "hello", sessionId };
		if (connection.colorSlot) hello.color = connection.colorSlot;
		try {
			connection.socket.write(encodeWireMessage(hello));
		} catch {
			// ignore
		}
	};

	const closeActiveConnection = (reason: string): void => {
		const connection = activeConnection;
		if (!connection) return;
		clearConnection(connection, reason);
		try {
			connection.socket.destroy();
		} catch {
			// ignore
		}
	};

	const shutdownSession = (): void => {
		generation += 1;
		for (const connection of [...connections]) {
			connection.closed = true;
			releaseConnectionColor(connection);
			try {
				connection.socket.destroy();
			} catch {
				// ignore
			}
		}
		connections.clear();
		activeConnection = undefined;
		pendingOutbound.clear();
		inboundPending = [];
		currentBorderSlot = undefined;
		refreshBorder();
		if (server) {
			try {
				server.close();
			} catch {
				// ignore
			}
			server = undefined;
		}
		if (listenerPath) {
			try {
				fs.unlinkSync(listenerPath);
			} catch {
				// 已删 / 不存在
			}
			listenerPath = undefined;
		}
		if (metadataPath) {
			if (sessionId) removeSessionMetadata(socketDir || resolveSocketDir(), sessionId);
			metadataPath = undefined;
		}
		try {
			if (lastCtx?.hasUI) lastCtx.ui.setStatus(STATUS_KEY, undefined);
		} catch {
			// stale ctx
		}
		lastCtx = undefined;
	};

	const startListener = (ctx: ExtensionContext): void => {
		const myGeneration = generation;
		sessionId = ctx.sessionManager.getSessionId();
		socketDir = resolveSocketDir();
		if (!isValidSessionId(sessionId)) {
			notify(ctx, `connect: 当前 session id 不合法（${sessionId}），不监听`, "error");
			return;
		}
		try {
			fs.mkdirSync(socketDir, { recursive: true, mode: 0o700 });
			try {
				fs.chmodSync(socketDir, 0o700);
			} catch {
				// 非致命
			}
		} catch (error) {
			notify(ctx, `connect: 无法创建 socket 目录 ${socketDir}：${String(error)}`, "error");
			return;
		}
		const path = socketPathFor(socketDir, sessionId);
		// macOS 的 sun_path 约 104 字节：超了 listen 会直接报 ENAMETOOLONG，提前给清楚提示。
		if (Buffer.byteLength(path, "utf8") > 100) {
			notify(ctx, `connect: socket 路径过长（${path}），无法监听`, "error");
			return;
		}
		try {
			if (fs.existsSync(path)) {
				const stat = fs.lstatSync(path);
				if (stat.isSocket()) {
					fs.unlinkSync(path);
				} else {
					notify(ctx, `connect: ${path} 已存在且不是 socket，跳过监听`, "error");
					return;
				}
			}
		} catch (error) {
			notify(ctx, `connect: 清理旧 socket 失败：${String(error)}`, "warning");
		}
		const created = net.createServer((socket) => {
			if (generation !== myGeneration) {
				try {
					socket.destroy();
				} catch {
					// ignore
				}
				return;
			}
			const connection = attachConnection(socket, false);
			sendHello(connection);
		});
		created.on("error", (error) => {
			notify(lastCtx, `connect: 监听 ${path} 失败：${error.message}`, "error");
		});
		const writeMetadata = (): void => {
			if (!sessionId) return;
			try {
				const startedAt = sessionStartedAt ?? Date.now();
				sessionStartedAt = startedAt;
				writeSessionMetadata(socketDir, {
					sessionId,
					cwd: currentCwd(ctx),
					pid: process.pid,
					name: currentSessionName(ctx),
					startedAt,
				});
				metadataPath = sessionMetadataPath(socketDir, sessionId);
			} catch {
				// metadata 写失败不影响监听
			}
		};
		created.listen(path, () => {
			if (generation !== myGeneration) {
				try {
					created.close();
				} catch {
					// ignore
				}
				return;
			}
			try {
				fs.chmodSync(path, 0o600);
			} catch {
				// 非致命
			}
			writeMetadata();
		});
		server = created;
		listenerPath = path;
	};

	const currentCwd = (ctx: ExtensionContext | undefined): string => {
		try {
			return ctx?.cwd ?? ctx?.sessionManager?.getCwd?.() ?? "";
		} catch {
			return "";
		}
	};

	const currentSessionName = (ctx: ExtensionContext | undefined): string | undefined => {
		try {
			const name = ctx?.sessionManager?.getSessionName?.();
			return typeof name === "string" && name.trim() !== "" ? name.trim() : undefined;
		} catch {
			return undefined;
		}
	};

	const relinkMetadata = (ctx: ExtensionContext): void => {
		if (!sessionId || !socketDir || !listenerPath) return;
		try {
			const startedAt = sessionStartedAt ?? Date.now();
			sessionStartedAt = startedAt;
			writeSessionMetadata(socketDir, {
				sessionId,
				cwd: currentCwd(ctx),
				pid: process.pid,
				name: currentSessionName(ctx),
				startedAt,
			});
			metadataPath = sessionMetadataPath(socketDir, sessionId);
		} catch {
			// metadata 写失败不影响连接
		}
	};

	const connectToPeer = (targetId: string, ctx: ExtensionCommandContext | ExtensionContext): Promise<Connection | undefined> => {
		if (!isValidSessionId(targetId)) {
			notify(ctx, `link: 不合法的 session id：${targetId}`, "error");
			return Promise.resolve(undefined);
		}
		if (targetId === sessionId) {
			notify(ctx, "link: 不能连接到自己", "warning");
			return Promise.resolve(undefined);
		}
		if (activeConnection && !activeConnection.closed) {
			if (activeConnection.peerSessionId === targetId) {
				return Promise.resolve(activeConnection);
			}
			closeActiveConnection("重新连接");
		}
		if (!socketDir) socketDir = resolveSocketDir();
		const path = socketPathFor(socketDir, targetId);
		const socket = net.createConnection({ path });
		const connection = attachConnection(socket, true);
		connection.peerSessionId = targetId;
		activeConnection = connection;
		updateStatus();
		return new Promise((resolve) => {
			let settled = false;
			const finish = (ok: boolean): void => {
				if (settled) return;
				settled = true;
				resolve(ok && !connection.closed ? connection : undefined);
			};
			socket.once("connect", () => {
				if (connection.closed) return finish(false);
				connection.peerSessionId = targetId;
				connection.established = true;
				connection.authorized = true;
				reserveConnectionColor(connection, targetId, ctx as ExtensionContext);
				sendHello(connection);
				notify(ctx, `link: 已连接到 ${targetId}`, "info");
				updateStatus();
				finish(true);
			});
			socket.once("error", (error: NodeJS.ErrnoException) => {
				const reason =
					error?.code === "ENOENT" || error?.code === "ECONNREFUSED"
						? `会话 ${targetId} 不在线（未监听 socket）`
						: `连接 ${targetId} 失败：${error?.message ?? error}`;
				if (activeConnection === connection) activeConnection = undefined;
				notify(ctx, `link: ${reason}`, "error");
				clearConnection(connection, reason);
				finish(false);
			});
		});
	};

	const peerSocketExists = (targetId: string): boolean => {
		if (!socketDir) socketDir = resolveSocketDir();
		try {
			return fs.existsSync(socketPathFor(socketDir, targetId));
		} catch {
			return false;
		}
	};

	/** 把一条显式发送的消息写到指定连接并登记等待回复；失败时清理并返回 false。 */
	const sendMessageToConnection = (connection: Connection, text: string, ctx: ExtensionContext | undefined): boolean => {
		if (connection.closed || connection.socket.destroyed || !connection.authorized) return false;
		const id = randomUUID();
		pendingOutbound.set(id, { connection, to: connection.peerSessionId ?? "peer" });
		try {
			connection.socket.write(encodeWireMessage({ type: "message", id, from: sessionId ?? "", text }));
		} catch {
			pendingOutbound.delete(id);
			clearConnection(connection, "发送失败");
			return false;
		}
		if (ctx) lastCtx = ctx;
		updateStatus();
		return true;
	};

	/**
	 * `@<sessionID>` 直发需要的连接：已连着目标就直接用，否则按需连上
	 * （目标 socket 不存在则返回 undefined，调用方当作普通输入放行）。
	 */
	const connectForAtTarget = async (targetId: string, ctx: ExtensionContext): Promise<Connection | undefined> => {
		if (!isValidSessionId(targetId) || targetId === sessionId) return undefined;
		const existing = activeConnection;
		if (existing && !existing.closed && !existing.socket.destroyed && existing.peerSessionId === targetId) {
			return existing;
		}
		if (!peerSocketExists(targetId)) return undefined;
		return connectToPeer(targetId, ctx);
	};

	pi.registerCommand("link", {
		description: "链接到另一个 pi 会话（/link <sessionID>；不带参数时列出当前目录正在运行的会话），用 /send <消息> 或 @<sessionID> <消息> 发给它，/unlink 断链",
		handler: async (args, ctx) => {
			let target = args.trim();
			if (!target) {
				const dir = socketDir || resolveSocketDir();
				const sessions = await listOnlineSessions(dir, currentCwd(ctx), sessionId);
				if (sessions.length === 0) {
					const peer = activeConnection && !activeConnection.closed ? activeConnection.peerSessionId : undefined;
					const state = peer ? `已连接到 ${peer}` : "未连接";
					notify(ctx, `当前目录没有其他正在运行的会话（当前会话：${sessionId ?? "(unknown)"} · ${state}）`, "info");
					return;
				}
				const ui = ctx.ui as unknown as { select?: (title: string, options: string[]) => Promise<string | undefined> };
				if (!ui || typeof ui.select !== "function") {
					notify(ctx, `可链接的会话：${sessions.map((item) => item.sessionId).join(", ")}`, "info");
					return;
				}
				const labels = sessions.map((item) => (item.name ? `${item.sessionId} — ${item.name}` : item.sessionId));
				const chosen = await ui.select("Link to session (current directory)", labels);
				if (!chosen) return;
				const index = labels.indexOf(chosen);
				if (index < 0) return;
				target = sessions[index]!.sessionId;
			}
			await connectToPeer(target, ctx);
		},
	});

	pi.registerCommand("send", {
		description: "向已链接的会话发消息并等回复（/send <消息>）",
		handler: async (args, ctx) => {
			const text = args.trim();
			if (!text) {
				notify(ctx, "用法：/send <消息>（先 /link <sessionID>）", "warning");
				return;
			}
			const connection = activeConnection;
			if (!connection || connection.closed || connection.socket.destroyed) {
				notify(ctx, "link: 当前未连接（先 /link <sessionID>）", "warning");
				return;
			}
			if (!sendMessageToConnection(connection, text, ctx)) {
				notify(ctx, "link: 发送失败", "error");
			}
		},
	});

	pi.registerCommand("unlink", {
		description: "断开与另一个 pi 会话的 link 连接",
		handler: async (_args, ctx) => {
			const targets = [...connections].filter((connection) => !connection.closed);
			if (targets.length === 0) {
				notify(ctx, "link: 当前未连接", "info");
				return;
			}
			const peers = targets.map((connection) => connection.peerSessionId ?? "peer");
			if (activeConnection && !activeConnection.closed) {
				closeActiveConnection("主动断开");
			} else {
				for (const connection of targets) {
					clearConnection(connection, "主动断开");
					try {
						connection.socket.destroy();
					} catch {
						// ignore
					}
				}
			}
			notify(ctx, `link: 已断开与 ${peers[0]} 的连接`, "info");
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		shutdownSession();
		lastCtx = ctx;
		sessionStartedAt = undefined;
		startListener(ctx);
		let ctor: DefaultEditorCtor | undefined = defaultEditorCtor ?? undefined;
		const installed = installEditorWrapper(ctx, ctor);
		if (!installed && !isEditorWrapped(ctx)) {
			ctor = await loadDefaultEditorCtor();
			installEditorWrapper(ctx, ctor);
		}
		// 其他扩展（如 prompt-editor）可能在本 handler 之后覆盖工厂：下一个宏任务再包一次
		const timer = setTimeout(() => {
			try {
				installEditorWrapper(ctx, ctor);
			} catch {
				// ctx 可能已失效
			}
		}, 0);
		timer.unref?.();
	});

	pi.on("session_shutdown", () => {
		shutdownSession();
	});

	pi.on("session_info_changed", (_event, ctx) => {
		relinkMetadata(ctx);
	});

	pi.on("input", async (event, ctx) => {
		if (event.source !== "interactive") return { action: "continue" as const };
		const parsed = parseAtTargetInput(event.text ?? "");
		if (!parsed) return { action: "continue" as const };
		const connection = await connectForAtTarget(parsed.target, ctx);
		if (!connection) return { action: "continue" as const };
		if (!sendMessageToConnection(connection, parsed.message, ctx)) return { action: "continue" as const };
		return { action: "handled" as const };
	});

	pi.on("agent_settled", async (_event, ctx) => {
		if (inboundPending.length === 0) return;
		const entries = (ctx.sessionManager?.getBranch?.() ?? []) as unknown[];
		const batch = inboundPending;
		inboundPending = [];
		for (const item of batch) {
			if (item.connection.closed || item.connection.socket.destroyed) continue;
			const payload = lastAssistantReply(entries.slice(item.branchLengthAtReceipt));
			const wire: ReplyWireMessage = {
				type: "reply",
				id: item.id,
				from: sessionId ?? "",
				...(payload.text !== undefined ? { text: payload.text } : {}),
				...(payload.error !== undefined ? { error: payload.error } : {}),
			};
			try {
				item.connection.socket.write(encodeWireMessage(wire));
			} catch {
				// 对端已断开：忽略
			}
		}
	});
}

// dsh-queue-send-now — client half（预构建 CJS，只依赖平台 seed react）
//
// 官方队列行上的箭头是「插话发送」，代理没在跑时禁用。
// 本插件在同一行补上「立即发送」：
//   - 代理空闲：直接启用那枚被禁用的箭头，点击马上发出这条
//   - 代理正在回复：保留插话，旁边再加一枚箭头，点击先打断当前轮再发这条
window.__ModuleLoader__.load({
    id: "dsh-queue-send-now",
    factory: (require) => {
        var module = { exports: {} };
        var exports = module.exports;
        Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
        const react = require("react");
        const { createElement: h, useEffect, useRef } = react;

        if (
            typeof document !== "undefined" &&
            document.querySelector('style[data-plugin-css="dsh-queue-send-now"]') === null
        ) {
            const tag = document.createElement("style");
            tag.setAttribute("data-plugin-css", "dsh-queue-send-now");
            tag.textContent = [
                'button[data-queue-send-now="button"]{color:var(--dsw-alias-label-primary)}',
                'button[data-queue-send-now="button"]:hover{background:var(--dsw-alias-interactive-bg-hover)}',
                'button[data-queue-send-now="button"][aria-busy="true"]{opacity:0.6;cursor:progress}',
            ].join("\n");
            document.head.appendChild(tag);
        }

        const NS = "queueSendNow";
        const zh = {
            sendNow: "立即发送",
            "sendNow.title": "立即发送这条排队消息。正在回复时会先打断当前这一轮。",
            "sendNow.failed": "立即发送失败",
        };
        const en = {
            sendNow: "Send now",
            "sendNow.title": "Send this queued message now. Interrupts the current reply when one is running.",
            "sendNow.failed": "Send now failed",
        };

        /** Same filter as queue-ids.js. A transcript echo is not a queue row. */
        function queuedTurnIds(inbox, pendingSubmissions) {
            const rows = (inbox && inbox["next-turn"]) || [];
            const pending = Array.isArray(pendingSubmissions) ? pendingSubmissions : [];
            const inChat = new Set(
                pending
                    .filter((item) => item && item.placement === "transcript" && typeof item.requestId === "string")
                    .map((item) => item.requestId),
            );
            const queue = inChat.size === 0
                ? rows
                : rows.filter((row) => {
                    const source = row && row.source;
                    return !source || source.kind !== "user" || !("rpcId" in source) || !inChat.has(source.rpcId);
                });
            return queue
                .map((row) => row && row.id)
                .filter((id) => typeof id === "string" && id.length > 0);
        }

        const inflight = new Set();

        function sendNow(sessionId, itemId, button, failedLabel) {
            const key = sessionId + "\0" + itemId;
            if (inflight.has(key)) return;
            inflight.add(key);
            button.setAttribute("aria-busy", "true");
            fetch("/api/dsh-queue-send-now", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ sessionId: String(sessionId), itemId: String(itemId) }),
            })
                .then(async (res) => {
                    let data = {};
                    try {
                        data = await res.json();
                    } catch (_error) {
                        data = {};
                    }
                    if (!res.ok || !data.ok) {
                        throw new Error(data.error || "HTTP " + res.status);
                    }
                })
                .catch((error) => {
                    const message = error instanceof Error ? error.message : String(error);
                    button.title = failedLabel + ": " + message;
                    console.warn("[dsh-queue-send-now]", message);
                })
                .finally(() => {
                    inflight.delete(key);
                    button.removeAttribute("aria-busy");
                });
        }

        function bindClick(button, sessionId, itemId, failedLabel) {
            button.onclick = (event) => {
                event.preventDefault();
                event.stopPropagation();
                if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
                sendNow(sessionId, itemId, button, failedLabel);
            };
        }

        function actionsOf(row) {
            let best = null;
            let count = 0;
            for (const div of row.querySelectorAll("div")) {
                const n = div.querySelectorAll("button").length;
                if (n > count) {
                    count = n;
                    best = div;
                }
            }
            return best;
        }

        function officialButtons(actions) {
            return [...actions.querySelectorAll("button")].filter(
                (button) => button.getAttribute("data-queue-send-now") !== "button",
            );
        }

        function unpatch(button) {
            if (button.getAttribute("data-queue-send-now") !== "patched") return;
            button.onclick = null;
            button.removeAttribute("data-queue-send-now");
            button.removeAttribute("data-queue-item-id");
        }

        function patchSteer(button, sessionId, itemId, label, title, failedLabel) {
            if (
                button.getAttribute("data-queue-send-now") === "patched" &&
                button.getAttribute("data-queue-item-id") === itemId &&
                button.getAttribute("aria-label") === label &&
                button.disabled === false
            ) {
                return;
            }
            button.disabled = false;
            button.setAttribute("data-queue-send-now", "patched");
            button.setAttribute("data-queue-item-id", itemId);
            button.setAttribute("aria-label", label);
            button.title = title;
            bindClick(button, sessionId, itemId, failedLabel);
        }

        function ensureButton(actions, steer, sessionId, itemId, label, title, failedLabel) {
            let button = actions.querySelector('button[data-queue-send-now="button"]');
            if (!button) {
                button = document.createElement("button");
                button.type = "button";
                button.setAttribute("data-queue-send-now", "button");
                button.className = steer.className;
                const icon = steer.querySelector("svg");
                if (icon) button.appendChild(icon.cloneNode(true));
                actions.appendChild(button);
            } else if (button.parentElement !== actions || actions.lastElementChild !== button) {
                actions.appendChild(button);
            }
            button.setAttribute("aria-label", label);
            if (!button.getAttribute("aria-busy")) button.title = title;
            if (button.getAttribute("data-queue-item-id") !== itemId) {
                button.setAttribute("data-queue-item-id", itemId);
            }
            bindClick(button, sessionId, itemId, failedLabel);
        }

        function syncDock(dock, ids, sessionId, running, mutable, label, title, failedLabel) {
            const claimed = dock.getAttribute("data-queue-send-now-session");
            if (claimed && claimed !== sessionId) return;
            dock.setAttribute("data-queue-send-now-session", sessionId);
            const list = dock.querySelector("ul");
            const rows = !list || list.hidden
                ? []
                : [...list.children].filter(
                    (node) => node.tagName === "LI" && !node.hasAttribute("data-submission-echo"),
                );
            if (!mutable || rows.length !== ids.length) {
                dock.querySelectorAll('[data-queue-send-now="button"]').forEach((button) => button.remove());
                dock.querySelectorAll('[data-queue-send-now="patched"]').forEach((button) => unpatch(button));
                return;
            }
            const seen = new Set();
            rows.forEach((row, index) => {
                const itemId = ids[index];
                const actions = actionsOf(row);
                if (!actions || row.querySelector('[contenteditable="true"], textarea')) return;
                const official = officialButtons(actions);
                if (official.length !== 3) {
                    actions.querySelectorAll('[data-queue-send-now="button"]').forEach((button) => button.remove());
                    return;
                }
                const steer = official[2];
                seen.add(steer);
                const idleArrow = steer.disabled || steer.getAttribute("data-queue-send-now") === "patched";
                if (!running && idleArrow) {
                    actions.querySelectorAll('[data-queue-send-now="button"]').forEach((button) => button.remove());
                    patchSteer(steer, sessionId, itemId, label, title, failedLabel);
                    return;
                }
                unpatch(steer);
                ensureButton(actions, steer, sessionId, itemId, label, title, failedLabel);
            });
            dock.querySelectorAll('[data-queue-send-now="patched"]').forEach((button) => {
                if (!seen.has(button)) unpatch(button);
            });
        }

        function findDock(anchor, sessionId) {
            let node = anchor.parentElement;
            for (let depth = 0; depth < 8 && node && node !== document.body; depth += 1) {
                const docks = [...node.querySelectorAll("[data-queue-dock]")];
                if (docks.length === 1) {
                    const owner = docks[0].getAttribute("data-queue-send-now-session");
                    if (owner && owner !== sessionId) return null;
                    return docks[0];
                }
                if (docks.length > 1) return null;
                node = node.parentElement;
            }
            return null;
        }

        function QueueSendNow({ sessionId, useSession, useProjection, t }) {
            const inbox = useProjection("inbox");
            const pending = useSession((state) => state.pendingSubmissions);
            const running = useSession((state) => state.running);
            const mutable = useSession((state) => (
                state.subagent === null || state.subagent?.address?.mode === "continuable"
            ));
            const ids = queuedTurnIds(inbox, pending);
            const idsKey = ids.join("\0");
            const marker = useRef(null);
            const snapshot = useRef({});
            snapshot.current = {
                ids,
                sessionId: String(sessionId),
                running: running === true,
                mutable: mutable !== false,
                label: t("sendNow"),
                title: t("sendNow.title"),
                failed: t("sendNow.failed"),
            };

            useEffect(() => {
                const anchor = marker.current;
                if (!anchor || !document.body) return undefined;
                let frame = 0;
                const tick = () => {
                    frame = 0;
                    const current = snapshot.current;
                    const dock = findDock(anchor, current.sessionId);
                    if (!dock) return;
                    syncDock(
                        dock,
                        current.ids,
                        current.sessionId,
                        current.running,
                        current.mutable,
                        current.label,
                        current.title,
                        current.failed,
                    );
                };
                const schedule = () => {
                    if (frame) return;
                    frame = window.requestAnimationFrame(tick);
                };
                schedule();
                const observer = new MutationObserver(schedule);
                observer.observe(document.body, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ["disabled", "hidden"],
                });
                return () => {
                    observer.disconnect();
                    if (frame) window.cancelAnimationFrame(frame);
                };
            }, [idsKey, running, mutable, sessionId]);

            return h("span", {
                ref: marker,
                "data-queue-send-now-anchor": String(sessionId),
                style: { display: "none" },
            });
        }

        const inject = ["slots", "locale"];

        function apply(ctx) {
            ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-queue-send-now: dictionaries");
            ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({
                name: "conversation.input.dock",
                id: "dsh-queue-send-now",
                locale: NS,
                order: 21,
            }, QueueSendNow));
        }

        exports.apply = apply;
        exports.inject = inject;
        return module.exports;
    },
});

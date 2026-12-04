# dsh-queue-send-now

DeepSeek Harness 插件：队列里的一条消息可以立即发送。

官方队列行上的箭头是「插话发送」，只有代理正在跑的时候才能点。停掉当前回复之后，排着的消息还在，但这枚箭头是灰的，发不出去。正在回复时，这枚箭头也只是把消息插进当前这一步，不会马上另开一轮。

## 行为

- 代理空闲：原来那枚被禁用的发送箭头变成「立即发送」，点击后马上把这条发出去。
- 代理正在回复：插话箭头保留。旁边多一枚「立即发送」。点击会先打断当前这一轮，再把这条作为下一轮马上发出。排在它后面的其他消息仍留在队列里。
- 只动点中的那一条。找不到、会话没挂上、或代理正在维护时，接口返回错误，不改队列。
- 发送失败时把队列恢复成点击前的样子。

## 安装

开发期：

```json
"dsh-queue-send-now": "file:/Users/kodyqywang/dsh-plugins-dev/dsh-queue-send-now"
```

`dsh.profile.bundles` 追加 `"dsh-queue-send-now"`，然后在 `~/.dsh/profiles/web` 执行 `pnpm update dsh-queue-send-now`。重启 `dsh web`，浏览器硬刷新（Cmd+Shift+R）。

## 验证

```bash
node --test test/send-now.test.mjs
node --check index.js && node --check client.js && node --check queue-ids.js
```

队列里留一条消息。代理没在跑时，点那枚箭头应马上开一轮。代理正在回复时，点「立即发送」应先停掉当前回复，再发出点中的那条。

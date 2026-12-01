# Cozy Read Aloud 1.8.4

- Starting another reading session while the old one finishes or saves its position no longer lets the old session stop the new audio or cancel its requests.
- Automatic retries recheck pause, stop and the current rate-limit cooldown before resending. The 15-second / 60-second manual retry rules are unchanged.
- Background PDF parsing no longer overwrites playback progress or disables pause while the first audio is being prepared. Body text, footnotes and formulas reuse the page layout.
- Local long-wait diagnostics can report the first nonempty data latency, observed bytes and longest interval between nonempty chunks. No document text or credentials are included.
- A fresh install follows Obsidian's interface language when supported. On Linux, choose a speech engine explicitly; an online service is not enabled automatically. Existing preferences are preserved.

## 中文

- 上一篇结束、出错或保存进度时开始读另一篇，旧会话不再中断新音频或取消新请求。
- 自动重发前重新检查暂停、停止和最新限流期限；手动重试的 15 秒／60 秒规则不变。
- PDF 后台解析不再覆盖朗读进度，首段合成期间仍可暂停。正文、脚注和公式共用同一份页面布局。
- 本地长等待诊断增加首批非空数据耗时、已收字节数和最长接收间隔，不包含正文或密钥。
- 全新安装时优先使用受支持的 Obsidian 界面语言。Linux 需手动选择引擎，不自动启用在线服务；已有偏好保持不变。

# Cozy Read Aloud 1.8.3

- For MiMo, OpenRouter and Azure, the retry control remains visible during a long foreground wait and explains when it is unavailable.
- Confirm a retry after 15 seconds without progress or after the same request has waited in the foreground for 60 seconds, even if data is still arriving. Paused time, prefetching and earlier attempts do not count towards the 60 seconds. Rate limits continue to apply.
- A retry resends only the current audio part, after confirmation. Received data is discarded; retrying may not be faster, and paid providers may charge for both requests.

## 中文

- MiMo、OpenRouter 和 Azure 的长等待提示会显示“重试当前段”；按钮暂不可用时说明原因。
- 连续 15 秒无进展，或同一请求在前台等待满 60 秒，即可确认手动重试。暂停、后台预取和之前请求的时间不计入 60 秒；限流期间仍不可重试。
- 重试会放弃已接收的数据，只重新请求当前音频。重试不一定更快，收费接口可能对两次请求都计费。

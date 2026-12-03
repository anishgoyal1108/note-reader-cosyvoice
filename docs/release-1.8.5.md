# Cozy Read Aloud 1.8.5

- Browse away from the reading position without pausing auto-follow in the next document. Returning to a reliably located passage can resume follow for the current session.
- The mini outline now shows an ongoing audio wait and offers the same confirmed retry as the main controls. Nothing is resent simply because the outline is open.
- With device audio reuse enabled, resume within a segment only when both the original audio and the text match. Otherwise resume at the segment start. **Replay current sentence** seeks existing audio when reliable sentence timing is available.
- In a PDF, open **More controls → Preview the current PDF page for reading** or the corresponding command to inspect the current page locally, without starting speech. Smart math filtering now handles a right-aligned equation number between two aligned formula rows without reading the number or both formulas separately.
- The new [18-second toolbar walkthrough](https://github.com/laginae/note-reader-cosyvoice/blob/1.8.5/docs/media/toolbar-quick-start.mp4) shows selection-only reading, highlighting, pause and resume. The English and Chinese quick starts distinguish installed system voices from engines that need setup.

**Known limitation:** In a Windows system-speech test under high CPU load, playback paused between audio parts and recovered on its own. This release does not address that delay.

## 中文

- 手动浏览只暂停当前朗读会话的自动跟随，不影响下一篇。返回可靠定位的朗读位置后可以继续跟随。
- 迷你目录现在也会显示音频等待状态，并在满足条件时提供“重试当前段”；只有确认后才会手动重发。
- 开启本机音频复用后，能核对原文和原音频时从上次段内位置继续，否则从段首朗读。音频含可靠的句子时间时，可用“重听本句”直接回听，不重新合成。
- PDF 工具栏的“更多控制”和命令面板新增本页朗读文本预览，不联网、不播放、不改写文件。修复两行对齐公式之间的右侧编号导致智能跳过失效的问题。
- 中英文 README 更新了操作动图和快速开始说明，演示直接从播放键旁选择“仅选中文字”。

**已知限制：** Windows 系统语音在一次高 CPU 负载测试中出现较长段间等待，随后自行恢复。本版未针对这次延迟做性能改动。

[Desktop acceptance and public PDF samples / 桌面验收与公开样例](https://github.com/laginae/note-reader-cosyvoice/blob/1.8.5/docs/desktop-acceptance-1.8.5.md)

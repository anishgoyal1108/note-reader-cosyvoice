# Desktop acceptance: 1.8.5

**Result (December 3, 2026):** The controls and PDF checks passed. Long listening did not pass the continuity check under high CPU load. This remains a known limitation in 1.8.5, not a claimed performance fix.

## Long-listening result

An isolated Windows Obsidian vault used an installed system voice, the public walking-tour note and real HTML audio at **1.75x**. The observer counted advancing media time divided by the actual playback rate, not a potentially idle wall clock. This checks the playback pipeline, not subjective voice quality or physical speaker output. No external speech provider or credential was used.

| Observation | Result |
| --- | --- |
| Advancing playback / wall clock | 1,800.6 s / 2,463 s (41 min 03 s); 176 observed audio parts |
| Pause / resume | Paused audio time remained stationary; the same session resumed |
| Switch files and return | The session survived opening the second public note and returning to locate the passage |
| Change section during playback | The outline's section action started **Walk 5** in a new playing session |
| Continuity | First 119 measured boundaries: median 69 ms, maximum 485 ms. Final rolling window of 128: median 70 ms, 95th percentile 25.16 s, longest 84.52 s. The two windows overlap. |
| Independent renderer observation | In the last 126 observed parts: no repeated part keys, backwards part transitions or media errors; one media-stalled event. The measured longest boundary was also 84.52 s. |

The long gaps coincided with late audio preparation. During the slowdown, a system CPU sample reached 100% with memory still available. A separate short CPU sample attributed most measured usage to processes outside the monitored reader and speech tools. These are snapshots, not proof of causation. In an isolated comparison **without Obsidian's playback queue**, the same local helper took **9.01 s and 2.32 s** to generate the same 12.10 s clip twice. At 1.75x this clip plays for about 6.91 s. Preparation can miss that deadline, but the comparison alone does not explain an 84-second gap.

A concurrent CPU-intensive workload is a plausible contributor. This run does not establish that the stall occurs under ordinary load, and no playback code was changed in response. If a similar stall recurs under ordinary load, repeat the public sample and time helper startup, synthesis and WAV loading separately. This local result is not a measurement of MiMo or OpenRouter. The playing-session code under test was unchanged by the subsequent PDF-only formula fix; the final candidate bundle was used for the native PDF checks and recording.

## Reproduce with public samples

From a development checkout, run:

```sh
npm ci
npm test
node scripts/create-public-listening-lab.cjs public-listening-lab
```

The last command requires a **new** directory. It creates two original Markdown notes and four synthetic PDFs; it does not read a vault or install anything. Open the directory as a separate Obsidian vault. Do not copy personal settings or API credentials into it.

On Windows with an installed system voice, select **System speech**, then **1.75x**. Start `City walks.md`, pause and verify that audio time stops, then resume. While it plays, open `The reading room.md`, return, and locate the current passage. Start reading from **Walk 5** through the outline and continue listening. Count *advancing playback*, not time with the app open.

## PDF files

| File | Expected result |
| --- | --- |
| `columns.pdf` | Two pages. Although the PDF draws the right-hand lines first, the text is read down the left column and then down the right. Line coordinates point into the correct column; no missing or duplicated stops at the page break. |
| `math.pdf` | In smart mode with the English omission notice, retain the opening and closing prose and the inline variable. Omit the two aligned display rows and their intervening right-hand number as **one** formula. Explicit formula mode still reads the equations. |
| `headings.pdf` | No embedded bookmarks. Infer the two section headings and their two subsections, with the correct pages, levels and destinations. |
| `scan.pdf` | The printed line is a bitmap, not selectable text. The local page preview reports no readable text; it does not start speech or silently run OCR. This is not an OCR accuracy test. |

The automated tests generate PDF bytes and parse them with a pinned **development-only** PDF.js. The installed plugin continues to use Obsidian's PDF.js. The same four files were also checked in a separate Obsidian desktop vault using the real local preview and outline. The new opening guide uses only public material: [GIF](images/toolbar-quick-start.gif) · [MP4](media/toolbar-quick-start.mp4).

# VP Master Reviewer

把受審文件和參考文件的本機路徑交給 Codex 或 Claude Code，即可產生單檔 HTML 審查報告。每個問題列出受影響的完整識別碼（如設備 Tag、管線號、零件號或文件編號）、雙方文件位置、可放大的局部截圖、可一鍵複製的英文廠商 comment，以及核對要點。

**首次使用**可下載並在瀏覽器開啟 [HTML 報告範例](vp-master-reviewer/examples/review-demo.html)。這份範例使用虛構資料，供預覽排版、截圖及複製功能。

## 安裝共用 Skill

下載或 clone 本 repo，將 [`vp-master-reviewer/`](vp-master-reviewer/) 整個資料夾複製到下列任一對應位置。

| 本機代理 | 個人安裝位置 | 在對話中呼叫 |
| --- | --- | --- |
| Codex | `~/.agents/skills/vp-master-reviewer/` | `$vp-master-reviewer` |
| Claude Code | `~/.claude/skills/vp-master-reviewer/` | `/vp-master-reviewer` |

也可以將同一資料夾放在工作區的 `.agents/skills/` 或 `.claude/skills/`。已開啟的會話若沒有看到新 Skill，可重新開啟會話。 [Codex Skills 文件](https://learn.chatgpt.com/docs/build-skills) · [Claude Code Skills 文件](https://code.claude.com/docs/en/skills)

本機 PDF 工具需要 Python 3.10+、pypdfium2 和 Pillow。套件清單和離線安裝方式見 [工具說明](vp-master-reviewer/references/report-input.md)。

## 使用方式

呼叫 Skill 後提供實際本機路徑即可。可一併指定設備、必查項目或輸出位置。

```text
檢查「D:\Review\Valve_Test_Report.pdf」。
參考「D:\Review\Valve_Data_Sheet.pdf」和「D:\Review\Vendor_Selection.pdf」。
```

請在可存取文件的本機工作區執行。原件與產出的 HTML 都留在本機。報告內的證據是支持各結論的局部截圖，頁碼連回本機來源。

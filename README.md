# VP Master Reviewer

在 VS Code 裡用 Codex 或 Claude Code 呼叫 Skill，即可選取本機受審文件和參考文件，產生離線 HTML 審查報告。左欄可切換主線、支線或正式 Vendor Comment。每則正式 comment 都有建議貼文頁碼與雙語複製。點文件代號或頁碼可查看完整檔名，再開啟原件。

「AI 已檢查／無需處理」收合顯示已釐清的項目。AI 填寫審查結果，HTML 由同一份樣板與欄位驗證產生。

**首次使用**可在瀏覽器開啟 [HTML 報告範例](vp-master-reviewer/examples/review-demo.html)試用。逐項勾選會即時儲存，展開「我的 comment」可輸入並儲存個人備註。用同一瀏覽器重開同一路徑的報告可接續審查。

## 安裝共用 Skill

下載或 clone 本 repo，將 [`vp-master-reviewer/`](vp-master-reviewer/) 整個資料夾複製到下列任一對應位置。

| 本機代理 | 個人安裝位置 | 在對話中呼叫 |
| --- | --- | --- |
| Codex | `~/.agents/skills/vp-master-reviewer/` | `$vp-master-reviewer` |
| Claude Code | `~/.claude/skills/vp-master-reviewer/` | `/vp-master-reviewer` |

也可以將同一資料夾放在工作區的 `.agents/skills/` 或 `.claude/skills/`。已開啟的會話若沒有看到新 Skill，可重新開啟會話。 [Codex Skills 文件](https://learn.chatgpt.com/docs/build-skills) · [Claude Code Skills 文件](https://code.claude.com/docs/en/skills)

本機 PDF 工具需要 Python 3.10+、pypdfium2 和 Pillow。套件清單和離線安裝方式見 [工具說明](vp-master-reviewer/references/report-input.md)。

## 在 Windows 的 VS Code 呼叫

安裝 Skill 後，在 VS Code 開啟相應的 AI 對話面板，把其中一行貼到對話輸入框並送出。

**Codex 對話**

```text
$vp-master-reviewer 幫我開啟選檔視窗。
```

在 Codex 輸入 `$` 時，也可從選單選 `vp-master-reviewer`，再加上「幫我開啟選檔視窗」。

**Claude Code 對話**

```text
/vp-master-reviewer 幫我開啟選檔視窗。
```

1. 等 Windows 選檔視窗開啟。把檔案從檔案總管拖到「要 comment 的文件」或「參考文件」欄，也可以貼上路徑，每行一個。
2. 按「開始審查」，回到同一個 VS Code 對話。AI 會讀取選好的本機路徑，完成審查後提供 HTML 報告的本機連結。
3. 用瀏覽器打開報告。左欄點「主線」或「支線」切換問題，點「正式 Vendor Comment」可直接找到需回覆的項目。展開「AI 已檢查／無需處理」查看已釐清的項目。

如果已經有路徑，也可以在同一個 AI 對話一次送出。以下是 Codex 的範例。

```text
$vp-master-reviewer 幫我審查以下本機文件。
檢查「D:\Review\Valve_Test_Report.pdf」。
參考「D:\Review\Valve_Data_Sheet.pdf」和「D:\Review\Vendor_Selection.pdf」。
```

預設使用目前的 VS Code 對話。若選擇 DeepSeek，工具會先在本機取證，再請你預覽並確認要傳出的必要文字摘錄。API key 只輸入在本機遮蔽欄位，使用後清除，原始文件與路徑清單留在本機。

# reviewer_Owl

<img src="reviewer-owl/assets/logo.png" alt="reviewer_Owl 貓頭鷹 Logo" width="112">

在 Windows 開啟本機 HTML 啟動器，選取受審文件、參考資料及分析工具後，可用 GPT (codex) 或 Claude (Claude Code) 產生離線 HTML 審查報告。也可以在兩個工具的對話直接提供本機路徑。報告左欄可篩選比對問題、受審文件本身的問題及參考文件本身的問題。點文件代號可查完整檔名，點覆蓋總覽的 Tag 數字可查核對清單。

獨立的 Windows x64 可攜版及其建置方式見 [portable](portable/README.md)。[設計與驗收紀錄](portable/DESIGN.md) 說明本機取證、ChatGPT 訂閱登入和續問。

「AI 已檢查／無需處理」收合顯示已釐清的項目。AI 填寫審查結果，HTML 由同一份樣板與欄位驗證產生。

**首次使用**可在瀏覽器開啟 [HTML 報告範例](reviewer-owl/examples/review-demo.html)試用。逐項勾選會即時儲存，展開「我的 comment」可輸入並儲存個人備註。用同一瀏覽器重開同一路徑的報告可接續審查。

Agent 依[輸入格式](reviewer-owl/references/report-input.md#報告-json)填寫審查資料。當中的虛構案例示範 Tag、紅框證據與核對範圍的寫法，正式 HTML 由共用產生器輸出。

## 安裝共用 Skill

下載或 clone 本 repo，將 [`reviewer-owl/`](reviewer-owl/) 整個資料夾複製到下列任一對應位置。外層資料夾可命名為 `reviewer_Owl`。實際安裝的技能資料夾與呼叫名稱使用 `reviewer-owl`。

| 本機代理 | 個人安裝位置 | 在對話中呼叫 |
| --- | --- | --- |
| Codex | `~/.agents/skills/reviewer-owl/` | `$reviewer-owl` |
| Claude Code | `~/.claude/skills/reviewer-owl/` | `/reviewer-owl` |

也可以將同一資料夾放在工作區的 `.agents/skills/` 或 `.claude/skills/`。已開啟的會話若沒有看到新 Skill，可重新開啟會話。 [Codex Skills 文件](https://learn.chatgpt.com/docs/build-skills) · [Claude Code Skills 文件](https://code.claude.com/docs/en/skills)

HTML 啟動器需要 Windows、Edge WebView2 Runtime、Node.js 18 以上、桌面版 VS Code，以及所選的 Codex 或 Claude Code 擴充套件。Claude Code 透過 Git for Windows 的 Git Bash 呼叫本機取證工具。本機 PDF 工具需要 Python 3.10 以上、pypdfium2 和 Pillow。套件清單和離線安裝方式見 [工具說明](reviewer-owl/references/report-input.md)。自備 Python 環境可在啟動前將 `REVIEWER_OWL_PYTHON` 設為 Python 執行檔路徑。

### 換電腦時讓 Agent 安裝

給 Agent 新版 repo、下載後解壓縮的套件，或整個 `reviewer-owl` 本機資料夾。來源應含 `SKILL.md`、`scripts/`、`assets/`、`references/` 與 `agents/`。如果提供 GitHub 連結，請指定包含 `reviewer-owl/SKILL.md` 的分支或版本。

可把下面這段貼到新電腦的 AI 對話，將來源換成實際連結或本機路徑。

```text
請從「<repo 連結或本機資料夾路徑>」安裝 reviewer-owl。
把含有 SKILL.md 的整個 reviewer-owl 資料夾裝到 Codex 和 Claude Code 的個人技能目錄。
保留其中的 scripts、assets、references 與 agents。
請確認 Windows PowerShell、Node.js、Python 3.10+、pypdfium2、Pillow 及預計使用的 VS Code 擴充套件可用，再用虛構資料驗證啟動器與 HTML 產出。
```

安裝完成後，在 Codex 的 `$` 或 Claude Code 的 `/` 選單確認有 `reviewer-owl`，再使用下方的對話指令。如果清單尚未更新，重新開啟 VS Code 的 AI 對話。

## 在 Windows 開啟啟動器

直接雙擊 [Reviewer Owl.cmd](reviewer-owl/Reviewer%20Owl.cmd)。也可以在 Codex 對話輸入 `$reviewer-owl 幫我開啟啟動器`，在 Claude Code 對話輸入 `/reviewer-owl 幫我開啟啟動器`。本機視窗開啟後可獨立操作，原本的對話可以結束。

1. 將檔案拖曳至受審或參考欄位，也可選檔或逐行貼上本機路徑。拖曳只取得原檔路徑。
2. 選 GPT (codex)、Claude (Claude Code) 或 DeepSeek API，直接在下方選擇模型與推理。點選 Claude 時會顯示 OAuth 使用提醒。DeepSeek 的金鑰在遮蔽欄位驗證，本機只檢查有文字的 PDF，支援跨文件壓力欄位比對和同一份文件內重複壓力欄位的差異。點「開始審查」後，頁面頂端顯示估計進度及已用時間。按「停止審查」可結束本次作業，調整文件或設定後重跑。
3. 完成後顯示總耗時，可開啟或下載 HTML 報告。GPT 審查另有「在 VS Code 開啟原對話」，可以沿用本機對話紀錄續問。原報告留在工作區的 `Reviewer Owl Reports`。若從檔案總管開啟，啟動器會由目前資料夾向上找含有 `AGENTS.md` 的工作區。

選 GPT (codex) 時，可勾選「審查完成後自動續留 GPT 原對話」，也可在完成後按「開始續留」。啟用後預設每 20 分鐘在同一段對話發送簡短等候訊息，可另選間隔。每輪最多續留 30 分鐘。可查看下次發送時間、已送次數和最近一次的快取命中量。開啟 VS Code 原對話後，續留會照原排程執行。可按「停止續留」，關閉啟動器或開始新審查也會停止。Codex 未公布固定快取期限。每次發送仍會使用 GPT 用量，最近一次完全沒命中時會自動停止。

報告上方點「比較各文件 Tag」可展開對照表。每個 Tag 一列，文件各佔一欄。綠色表示有列出，紅色表示完整盤點後未列出，黃色表示待確認。點個別文件的 Tag 數字可直接定位該欄，也能篩出未列出、待確認或受影響的項目。

要試用功能，可在右上角「介面設定」的「開發者選項」按「套用測試 PDF 並執行」。工具會產生三份虛構 PDF，檢查每份文件並比對壓力欄位，再用同一個產生器輸出報告。可試用 Tag 對照、三類問題篩選、中英文意見、證據放大，以及 PDF 副本註解。生成的 PDF 位於本次報告資料夾的 `demo-inputs`，可直接選作註解的輸入檔。

打開 HTML 後可逐項選「同意」或「不需要」。按「開始註解」可選框線形狀與顏色，預設為紅色方框。選取要加註的 PDF 後，瀏覽器在本機核對頁數並產生副本。用去敏版審查再對完整版本加註時，請確認頁序與版面一致。需要確認是同一份 PDF 時，可勾選 SHA-256 嚴格比對。

如果已經有路徑，也可以在 AI 對話直接送出。以下是 Codex 的範例。

```text
$reviewer-owl 幫我審查以下本機文件。
檢查「D:\Review\Valve_Test_Report.pdf」。
參考「D:\Review\Valve_Data_Sheet.pdf」和「D:\Review\Vendor_Selection.pdf」。
```

使用 DeepSeek 時，在啟動器選擇「DeepSeek API」，並將金鑰輸入本機遮蔽欄位。本機先比對文件，API 只接收差異欄位與高低方向等匿名資訊。原件、檔名、數值和取證畫面都留在本機。關閉視窗後會清除金鑰。

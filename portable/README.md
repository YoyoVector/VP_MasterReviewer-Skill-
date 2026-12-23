# Reviewer Owl 可攜版

Windows x64 的獨立執行套件。先支援 GPT 審查本機 PDF。解壓後雙擊 `Start Reviewer Owl.cmd`，在瀏覽器登入 ChatGPT、授權使用訂閱額度、選擇模型和文件，再按「開始審查」。請在審查或續留期間保持啟動視窗開啟。

成品附 Node.js、嵌入式 Python、PDF 工具及官方 Codex Windows 執行檔。啟動時使用 ZIP 裡的執行檔。檔案選擇使用 Windows 內建 PowerShell 和檔案對話框。瀏覽器使用本機 `127.0.0.1`。目前用 `.cmd` 做雙擊入口，適用於公司允許執行本機程式的 Windows x64 電腦。

## 使用

1. 先按「登入 ChatGPT」，在 OpenAI 頁面允許使用自己的訂閱額度。
2. 選擇模型，加入至少一份受審 PDF。參考 PDF 可以留空。也可先用「載入虛構測試 PDF」。
3. 開始審查。可開啟或另存離線 HTML。瀏覽器直接開啟本機報告時可連到原件頁碼、編輯文件簡稱與廠商意見，並在本機產生加註副本。
4. 在「繼續這次審查」追問。程式開著時會在同一段 Codex 對話回答。關閉再開啟會載入最近一次的本機審查紀錄與問答，並在隔離的對話中接著答。報告和取證索引都在套件的 `data/`，保留整個目錄及原文件位置才能續查原件。
5. 選用自動續留時，預設 20 分鐘，單輪上限 30 分鐘。使用者也可手動開始或停止。續留使用訂閱額度。

## 從 repo 建置

在 Windows PowerShell 執行：

```powershell
powershell.exe -NoProfile -File .\portable\build.ps1
```

建置器依 [runtime-lock.json](runtime-lock.json) 下載並核對 SHA-256。所選共用報告資源會在建置時複製進成品 `payload/`，複製清單及校驗值寫在 `payload-hashes.json`。使用 `-Offline` 可重用已準備好的 `.cache/`；`-NoZip` 只輸出成品目錄；`-OutputDirectory` 可指定新的輸出位置。所有使用者資料和 ZIP 成品留在本機。

解壓成品後，可在 PowerShell 驗證內附執行環境：

```powershell
& .\runtime\node\node.exe .\src\server.mjs --check-runtime
```

目前的設計、調查結論、範圍及驗收步驟見 [DESIGN.md](DESIGN.md)。套件來源及授權見 [THIRD-PARTY.md](THIRD-PARTY.md)。

# Reviewer Owl 可攜版計畫與調查

更新日期為 2026-12-23。目標是讓其他公司同事在沒有 VS Code、Codex CLI、Node.js 或 Python 的 Windows x64 電腦，解壓後雙擊，透過自己的 ChatGPT 訂閱完成 PDF 審查及續問。

## 方案與原型結果

| 接法 | 使用者體驗與範圍 |
| --- | --- |
| 純 HTML 檔 | 可以提供介面。官方本機訂閱登入需要一個程式接收 `127.0.0.1` 的授權回呼。 |
| 本機可攜版 | ZIP 內含本機程式、Codex、Node.js 與 Python。ChatGPT 登入在預設瀏覽器完成，取證和報告留在本機。 |
| 對外託管網站 | 使用者靠網址進入。官方網站整合需要登入後端，使用訂閱額度也須具備相應的網站授權。若未來走這條路，文件仍須在瀏覽器內處理。 |

獨立計算機原型已由使用者以自己的帳號實測登入與訂閱推論。在模擬端點測過更換模型、顯示回報模型和自由提問。可攜版沿用已驗證的官方 OAuth 流程，自行向 OpenAI 以 `Reviewer-Owl-Portable` 名稱請求授權及讀取該帳號的可用模型。原型的認證檔、程式與執行目錄均與可攜版分開。

參考 [本機應用程式登入](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)、[模型與推論](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) 與 [網站登入](https://developers.openai.com/siwc/website)。

## 文件審查流程

1. 選擇受審 PDF 與參考 PDF。Windows 檔案選擇器只把路徑帶回本機程式。
2. 內附 Python 在本機解析 PDF。沒有文字層時使用 Windows 本機 OCR，缺少辨識語言或無法辨識的頁面會標待人工核對。
3. 以開源 Codex App Server 驅動審查。子程序在套件的隔離資料目錄及空工作目錄執行。本機實測顯示，普通啟動可能帶入主機工具。這版採用 `isolatedDynamicTools`，用明確指令及兩個本機工具建立暫存對話，並在確認引擎啟用隔離後才送出審查。模型只能要求來源清單、欄位類型及有界的短證據。工具拒絕任意路徑、檔案上傳、外部工具與任意命令。
4. 本機以同一檔案指紋記錄跨輪累計已提供的文字範圍。對同一份文件的短證據有每頁及全檔上限，OCR 或索引內容在同一檔案指紋下出現變化時暫停提供片段。完整文字層、掃描影像與 PDF 原件都留在本機。
5. Codex 依證據評估比對問題、受審文件自查及參考文件自查。程式用本機證據 ID 連結頁碼與裁圖，然後用既有 `review.py render --strict` 產出 HTML。報告沿用分類篩選、文件簡稱、雙語意見、Tag 覆蓋、複製和 PDF 加註。欠缺證據的範圍要標示清楚。

建置時只從既有審查資料夾複製列出的報告、OCR 和測試資源。成品的入口與所有執行期查找均以解壓後目錄為準。PDF、`data/`、憑證、下載的官方套件以及 ZIP 產物都排除在原始碼發布範圍。OAuth 權杖只保留在執行期記憶體。重新啟動或權杖到期後，需要在瀏覽器重新登入。

## 續問、快取與模型

- 瀏覽器負責授權。審查對話由本機 Codex 建立。打包時使用的 v0.180.0 要求明確隔離模式採用新的暫存對話。程式開著時，在同一個 `threadId` 呼叫 `turn/start` 追問和續留。重開時讀取本機摘要及近期問答，在新的隔離對話接續同一份審查。舊版 VS Code 對話仍由既有入口開啟。可攜版不會從 ChatGPT 網頁版同步聊天紀錄。[Codex App Server](https://learn.chatgpt.com/docs/app-server) · [訂閱版 App Server 整合](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server)
- 沿用原本預設 20 分鐘、單輪最多 30 分鐘的計時器。使用者主動同意後，計時器在原對話送等候訊息。等候回合關閉本機取證。完全沒有快取命中、缺少數據、頁面中斷或時間到時停止。對話繼續可開與快取保留時間是不同的能力，續留仍會使用訂閱額度。[OpenAI 快取文件](https://developers.openai.com/api/docs/guides/prompt-caching) · [訂閱授權條款](https://openai.com/policies/sign-in-with-chatgpt-terms/)
- OpenCode、Pi 與 OpenClaw 提供 ChatGPT 訂閱登入的接法。Aider 對 OpenAI 和 Anthropic 的文件採 API 金鑰。OpenCode 和 OpenClaw 的 Claude 模式可以呼叫本機 Claude Code。Claude 的訂閱接法要由 Anthropic 的原版工具處理登入。對外隨產品發行時再核對適用的商業條件。DeepSeek 可以沿用既有 API 模式，第一階段先完成 GPT 主流程。[OpenCode](https://opencode.ai/docs/providers/) · [Pi](https://docs.earendil.com/pi/latest/subscriptions) · [OpenClaw](https://docs.openclaw.ai/providers/openai/authentication) · [Aider](https://aider.chat/docs/config/api-keys.html) · [Anthropic 認證及商業條件](https://code.claude.com/docs/en/legal-and-compliance)

## 驗收

本機已將成品建置到 repo 外的獨立路徑，確認使用包內的 Node.js 24.19.0、Python 3.14.8、Pillow 與 Codex 0.180.0。使用測試授權及三份虛構 PDF，已驗證模型清單、文字取證、三類審查結果、頁碼、局部證據圖、HTML、續問與續留開關。

已用實際打包的 Codex 連接本機模擬 Responses 端點，確認隔離模式能呼叫指定取證工具，送出的請求設為 `store: false`，可以在同一段存活對話繼續提問，也能從本機紀錄重建接續。這和使用者先前實測通過的計算機訂閱登入是不同項驗收。用實際 ChatGPT 帳號跑完可攜版審查，以及第二台乾淨 Windows 的驗收，目前仍待完成。

- 把發行套件解壓到完全獨立的路徑。用內附 Node、Python、PDF 工具及 Codex 自我檢查。測試程序只應透過套件內容運作，並以原 repo 和 VS Code 關閉作為乾淨 Windows 電腦的最終驗收條件。
- 用「載入虛構測試 PDF」跑實帳審查。核對跨文件差異、受審文件缺項或差異及參考文件問題，逐項確認來源頁碼、英文和繁體中文意見、分類與報告互動。
- 用影像 PDF 測試本機 OCR 及語言不可用時的標示。檢查取證工具只傳來源代號、頁碼與有限文字，並持久記錄已提供的區段。
- 開著程式時續問並確認在同一段 Codex 對話。關掉程式後重新登入，確認頁面能從本機審查紀錄接續回答。啟用續留，核對實際的快取數字和停止條件。
- 完成一階段實帳驗收後，再加入 Claude 和 DeepSeek 模式，並另外測 Windows ARM64 和限制執行政策的公司電腦。

本機模擬測試位於 `portable/tests/`。在 repo 根目錄提供獨立解壓成品的絕對路徑，在成品外執行這兩個測試。它們會在測試成品中建立獨立的樣本和對話資料。

```powershell
& "$portableFixture\runtime\node\node.exe" .\portable\tests\portable-smoke.mjs $portableFixture
& "$portableFixture\runtime\node\node.exe" .\portable\tests\agent-smoke.mjs $portableFixture
```

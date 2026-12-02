# 本機工具與 HTML 輸入

`scripts/review.py` 需要 Python 3.10+ 與 [requirements.txt](../scripts/requirements.txt) 內兩個套件。先使用本機已安裝的環境。需要新環境而有本機 wheels 時，可用 `python -m pip install --no-index --find-links <wheels-folder> -r scripts/requirements.txt`。這些命令由 Skill 資料夾執行，或將工具腳本改成絕對路徑。

## 盤點及裁圖

```text
python scripts/review.py inspect target.pdf reference.pdf
python scripts/review.py inspect target.pdf --pages 8,10-13 --find "Test Pressure" --limit 20
python scripts/review.py extract target.pdf 8 --region 0.10,0.22,0.90,0.35 --limit 1000
python scripts/review.py render --strict review.json review.html
```

`inspect` 預設列頁數及有無嵌入文字。`--find` 僅回傳命中的頁碼及文字座標；可重複指定。掃描件、印章、符號、表格、模糊數字或線上保密文件的欄位，需要用本機渲染或已安裝的離線 OCR 補核。`crop` 可以預覽，但交付可直接由 `render` 裁圖，避免重複建立中間 PNG。

```text
python scripts/review.py crop target.pdf 8 excerpt.png --region 0.10,0.22,0.90,0.35 --highlight 0.48,0.24,0.77,0.28
```

所有矩形用 `[left, top, right, bottom]` 的頁面比例，從左上角起算，值介於 `0` 和 `1`，頁碼從 `1` 起算。可指定同頁多個 `--region` 或 `--highlight`。窄幅取證時保留對應 tag／欄名，避免框線遮字。`--find` 的 `box` 可當定位起點，視版面加邊界。

## 報告 JSON

`review.json` 為 UTF-8。檔案路徑可用絕對路徑，或相對於 JSON 檔的位置。`issues` 可以是空陣列。此例的內容為虛構，供說明欄位。

新報告用 `render --strict` 驗證分類、結構化的 `finding` 和正式 comment 的英文、繁體中文及貼文位置，再使用共用 HTML 樣板。舊 JSON 可用 `render` 預覽。驗證錯誤會阻止覆寫輸出。

```json
{
  "title": "設備試驗報告審查",
  "document": "TEST-REPORT · Rev. 2",
  "summary": "已核對 2 顆閥的設定值與試驗條件，1 項待確認。",
  "identifier_label": "設備 Tag",
  "item_types": {"PSV-01": "PSV", "PCV-01": "PCV"},
  "sources": [
    {"id": "CC", "role": "target", "label": "CC 試驗報告", "path": "target.pdf", "items": ["PSV-01", "PCV-01"]},
    {"id": "DS", "role": "reference", "label": "閥門 DS", "path": "reference.pdf", "items": ["PSV-01", "PCV-01"]}
  ],
  "issues": [
    {
      "id": "set-pressure",
      "title": "設定壓力待確認",
      "classification": "clarification-required",
      "track": "main",
      "scope": "PSV",
      "affected_items": ["PSV-01"],
      "target_location": "CC p. 8，Set Pressure",
      "reference_location": "DS p. 3，Set Pressure",
      "finding": {
        "confirmed": "CC 與 DS 的設定壓力欄均使用 bar-g。",
        "issue": "CC 列 10 bar-g，DS 列 9 bar-g。請核對核准設定值。"
      },
      "comment": "Confirm the approved set pressure for PSV-01 and reconcile the set pressure on CC p. 8 with DS p. 3.",
      "comment_zh": "請確認 PSV-01 的核准設定壓力，並核對 CC 第 8 頁和 DS 第 3 頁的設定值。",
      "comment_placement": {"source": "CC", "page": 8},
      "lesson": "先確認兩份文件的壓力欄位與單位，再比較數值。",
      "evidence": [
        {"source": "CC", "page": 8, "caption": "試驗證書的設定值", "regions": [[0.10, 0.22, 0.90, 0.35]], "highlights": [[0.48, 0.24, 0.77, 0.28]]},
        {"source": "DS", "page": 3, "caption": "資料表的設定值", "regions": [[0.12, 0.17, 0.91, 0.28]]}
      ]
    }
  ]
}
```

- `id` 使用小寫英文字母、數字和連字號。每份來源和每項發現各自使用唯一 ID。來源 ID 也可用大寫英文字母或底線，會作為文件代號。`sources[].aliases` 可列其他文件短稱。`role` 可用 `target` 或 `reference`，供檔名明細辨識角色。
- `identifier_label` 為報告盤點使用的識別欄位名稱，例如設備 Tag、管線號或零件號。各來源的 `items` 要列出該文件中的全部識別碼，含未受影響項目。總數去重，受影響數是來源清單與全報告受影響清單的交集。同一識別碼可在不同文件各計一次。完整且沒有適用項目時填 `[]`。僅能盤點部分時填已知清單和 `"inventory_complete": false`，兩項數字會顯示為下限。省略 `items` 時顯示「待確認」。
- `item_types` 以正式識別碼對應設備類型，`scope` 可另填顯示用的範圍說明。各發現的 `affected_items` 至少列一筆完整識別碼。文件層級的發現可設定 `"identifier_label": "文件編號"` 並填文件編號。總覽的逐文件受影響數只計需要正式 comment 且符合預設識別欄位的發現。
- 每項填寫 `title`、`classification`、`target_location`、`reference_location`、`finding`。分類值為 `non-compliance`、`clarification-required`、`internal-note` 或 `no-issue`。`finding.issue` 寫該分類的結論及依據。`finding.confirmed` 可選填，寫已核對的相符資訊或文件明確記載的內容。舊的字串型 `finding` 維持一般文字顯示。舊資料缺分類時，可預覽為「待分類」。
- `track` 預設 `main`，受審文件和參考文件的差異歸主線。`reference` 表示參考文件自身的支線發現。主線可在 `related_findings` 列支線 ID，報告會建立雙向連結。
- `non-compliance` 與 `clarification-required` 填英文 `comment`、繁體中文 `comment_zh` 與 `comment_placement`，其他分類只填發現與依據。舊資料省略 `comment_zh` 仍可渲染。任一語言若省略部分識別碼，工具會在該則末尾附上完整清單。
- `comment_placement.source` 填建議貼文文件 ID，PDF 用 `page` 指定一頁的實際檔案頁序；其他格式填可定位的 `location`，例如頁碼或工作表及儲存格。多 Tag 共用一則時，選最早相關頁，另填 `"general_for": "7 LESER PSV tags"`。工具會把 `[general comment for 7 LESER PSV tags]` 加到兩種語言的正文和複製文字開頭。
- 只有使用者的條件可供比對時，在 `reference_location` 寫明該條件。`lesson` 可省略。`evidence` 可留空，發現說明須交代依據與缺件或讀取限制。
- PDF 證據需有 `source`、`page`、`caption`、`regions`。可用多個裁切區塊聚焦相距較遠的欄位。`wide: true` 適合欄位多的表格。
- 已在本機裁切的證據可用 `{"source":"DS","location":"Sheet 1!B15:F15","image":"excerpt.png","caption":"工作表規格值"}`。附 `page` 時會連到該 PDF 頁面。請先裁去與當前問題無關的內容。
- `render` 會把局部圖嵌入單檔 HTML。證據下方的連結仍指向原件的本機路徑。將 HTML 移到其他電腦後，嵌圖可離線使用，原件連結須能在該電腦解析。
- 左欄可切換主線、支線和正式 Vendor Comment，也可由索引跳到每則 comment。No Issue 集中在「AI 已檢查／無需處理」，相關連結會自動展開該區。各則語言切換和複製在同一區塊。批次複製依語言複製指定路線的全部正式廠商 comments。舊輸入的待分類 comment 保留為草稿。
- 點文件代號或證據頁碼可查看完整檔名並開啟原件。勾選會即時儲存，個人 comment 要按「儲存」。同一瀏覽器重開同一路徑可繼續審查。沿用的發現 `id` 應保持穩定。

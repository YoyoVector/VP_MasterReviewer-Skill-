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

`review.json` 為 UTF-8。檔案路徑可用絕對路徑，或相對於 JSON 檔的位置。`issues` 可以是空陣列。

新報告用 `render --strict` 驗證分類、結構化的 `finding` 和正式 comment 的英文、繁體中文及貼文位置，再使用共用 HTML 樣板。舊 JSON 可用 `render` 預覽。驗證錯誤會阻止覆寫輸出。

以下案例用虛構資料示範證據與查核範圍。實際報告的 Tag、數值、來源、座標與結論，都取自本次審查。

```json
{
  "title": "設備試驗報告審查",
  "document": "TEST-REPORT · Rev. 2",
  "summary": "受審文件共 3 個 Tag。PSV-01 的設定壓力和資料表不一致。受審文件的 PCV-01 有日期和序號。參考文件已檢查版次與設定壓力欄，本次沒有發現文件自身的問題。PSV-02 目前只列入清單。",
  "identifier_label": "設備 Tag",
  "item_types": {"PSV-01": "PSV", "PSV-02": "PSV", "PCV-01": "PCV"},
  "sources": [
    {"id": "CC", "role": "target", "label": "CC 試驗報告", "path": "target.pdf", "items": ["PSV-01", "PSV-02", "PCV-01"]},
    {"id": "DS", "role": "reference", "label": "閥門 DS", "path": "reference.pdf", "items": ["PSV-01"]}
  ],
  "review_coverage": [
    {"item": "PSV-01", "references": ["DS"]},
    {"item": "PCV-01", "references": []}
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
        "issue": "試驗報告第 8 頁寫 10 bar-g，資料表第 3 頁寫 9 bar-g。",
        "impact": "目前無法確認試驗是否用核准的設定值。",
        "next_step": "請廠商確認這台閥應用哪個值，並修正相關頁面。"
      },
      "comment": "Page 8 of this document lists 10 bar-g for PSV-01. [[DS]] (p. 3) lists 9 bar-g. Confirm which set pressure applies and correct the affected pages.",
      "comment_zh": "本文件第 8 頁寫 PSV-01 的設定壓力是 10 bar-g，[[DS]] 第 3 頁寫 9 bar-g。請確認這台閥應用哪個值，並修正相關頁面。",
      "comment_references": ["DS"],
      "comment_placement": {"source": "CC", "page": 8},
      "lesson": "先確認兩份文件的壓力欄位與單位，再比較數值。",
      "evidence": [
        {"source": "CC", "page": 8, "caption": "PSV-01 · 試驗證書的設定值", "regions": [[0.10, 0.12, 0.90, 0.19], [0.10, 0.22, 0.90, 0.35]], "highlights": [[0.48, 0.24, 0.77, 0.28]]},
        {"source": "DS", "page": 3, "caption": "PSV-01 · 資料表的設定值", "regions": [[0.12, 0.17, 0.91, 0.28]], "highlights": [[0.52, 0.20, 0.68, 0.24]]}
      ]
    }
  ]
}
```

CC 第 8 頁的兩段 `regions` 分別擷取頁首 Tag 和設定壓力列，產生器將它們拼成一張圖，再與 DS 的對照圖並列。`highlights` 框住要核對的值與單位。這個案例會把 PSV-01 列在「有參考資料對照」、PCV-01 列在「僅受審文件核對」、PSV-02 列在「未記錄逐項核對」。受審文件的盤點分母為三個 Tag。

- `id` 使用小寫英文字母、數字和連字號。每份來源和每項發現各自使用唯一 ID。來源 ID 也可用大寫英文字母或底線，會作為文件代號。`sources[].aliases` 可列其他文件短稱。`role` 可用 `target` 或 `reference`，供檔名明細辨識角色。
- `identifier_label` 為報告盤點使用的識別欄位名稱，例如設備 Tag、管線號或零件號。各來源的 `items` 要列出該文件中的全部識別碼，含未受影響項目。總數去重，受影響數是來源清單與全報告受影響清單的交集。同一識別碼可在不同文件各計一次。完整且沒有適用項目時填 `[]`。僅能盤點部分時填已知清單和 `"inventory_complete": false`，兩項數字會顯示為下限。省略 `items` 時顯示「待確認」。
- `item_types` 以正式識別碼對應設備類型，`scope` 可另填顯示用的範圍說明。各發現的 `affected_items` 至少列一筆完整識別碼。文件層級的發現可設定 `"identifier_label": "文件編號"` 並填文件編號。總覽的逐文件受影響數只計需要正式 comment 且符合預設識別欄位的發現。
- `review_coverage` 每筆填實際核對的目標 `item` 和使用過的 `references`。`references` 列出對照來源 ID，單靠受審文件完成核對時填 `[]`。只盤點的 Tag 保留在 `sources[].items`，由總覽列為未記錄逐項核對。一個 Tag 對照多份文件時，各來源明細皆會列出該 Tag，總覽去重。
- 每項填寫 `title`、`classification`、`track`、`target_location`、`finding`。分類值為 `non-compliance`、`clarification-required`、`internal-note` 或 `no-issue`。`target_location` 填主要問題在受審或參考文件的頁碼及欄位。`main` 必填 `reference_location`，放參考依據或指定條件。`target` 和 `reference` 可用 `reference_location` 補上另一處位置或依據，同一處證據時可省略。
- `track` 的 `main` 代表比對問題，`target` 代表受審文件本身的問題，`reference` 代表參考文件本身的問題。三種來源都可記錄查核後的 `no-issue`。比對問題可在 `related_findings` 列出相關文件問題的 ID，報告會建立雙向連結。舊資料省略 `track` 時沿用 `main`。
- `finding.issue` 用短句說哪個 Tag、頁碼或欄位出了什麼問題。數值差異列出實際值和單位。可選填 `finding.impact` 說明卡在哪個判定、`finding.next_step` 交代誰要確認或補什麼、`finding.confirmed` 補充必要的已核對資訊。舊的字串型 `finding` 維持一般文字顯示。舊資料缺分類時，可預覽為「待分類」。
- `non-compliance` 與 `clarification-required` 填英文 `comment`、繁體中文 `comment_zh` 與 `comment_placement`，其他分類只填發現與依據。舊資料省略 `comment_zh` 仍可渲染。任一語言若省略部分識別碼，工具會在該則末尾附上完整清單。
- `comment_references` 列出這則意見引用的其他文件 ID。正文點名其他來源時，用 `[[DS]]` 這種代號。放在正文的來源會直接顯示名稱，其餘會列在意見末尾。到報告上方「廠商意見的參考文件名稱」可改成 `DS rev.GG` 等簡稱。中文、英文、複製與 PDF 註解共用該名稱，留空會用完整檔名。這項設定儲存在開啟同一份報告的瀏覽器。沒有其他文件可填 `[]`，舊資料省略時會從位置和證據取用已知來源。
- `comment_placement.source` 填建議貼文文件 ID，PDF 用 `page` 指定一頁的實際檔案頁序，其他格式填可定位的 `location`，例如工作表及儲存格。正文稱這份文件為 `this document` 或「本文件」。多 Tag 共用一則時，選最早相關頁，另填 `"general_for": "7 LESER PSV tags"`。工具會把 `[general comment for 7 LESER PSV tags]` 加到兩種語言的正文和複製文字開頭。
- 只有使用者的條件可供比對時，在 `reference_location` 寫明該條件。`lesson` 可省略。`evidence` 可留空，發現說明須交代依據與缺件或讀取限制。
- PDF 證據需有 `source`、`page`、`caption`、`regions`。caption 或截圖需可對到相應 Tag。可用多個裁切區塊並排比較來源，或拼接同一頁相距較遠的 Tag、欄名、值和單位。`wide: true` 適合欄位多的表格。`highlights` 填原始頁面的比例座標，由產生器畫 `#C62828`、3 像素線寬的紅色圓角框。正式發現需要可見紅框，每個紅框須完整落在至少一個裁切區內。無法取得足夠證據時填 `evidence_limit`，簡述查核過的範圍和限制。
- 已在本機裁切的未標註證據可用 `{"source":"DS","location":"Sheet 1!B15:F15","image":"excerpt.png","caption":"工作表規格值"}`。`highlights` 此時改用該圖片的比例座標，繪製相同樣式。附 `page` 時會連到該 PDF 頁面。
- `render` 會把局部圖嵌入單檔 HTML。證據下方的連結仍指向原件的本機路徑。將 HTML 移到其他電腦後，嵌圖可離線使用，原件連結須能在該電腦解析。
- 左欄可篩選比對問題、受審文件本身的問題或參考文件本身的問題，並由索引跳到各項發現。各組可收合。點「AI 已檢查／無需處理」會同時展開內容和左側索引。批次複製可依問題來源與語言複製正式廠商意見。舊輸入的待分類 comment 保留為草稿。
- 點總覽的數字可查看該文件的識別碼明細。點文件代號或證據頁碼可查看完整檔名並開啟原件。勾選會即時儲存，個人 comment 要按「儲存」。同一瀏覽器重開同一路徑可繼續審查。沿用的發現 `id` 應保持穩定。

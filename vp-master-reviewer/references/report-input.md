# 本機工具與 HTML 輸入

`scripts/review.py` 需要 Python 3.10+ 與 [requirements.txt](../scripts/requirements.txt) 內兩個套件。先使用本機已安裝的環境。需要新環境而有本機 wheels 時，可用 `python -m pip install --no-index --find-links <wheels-folder> -r scripts/requirements.txt`。這些命令由 Skill 資料夾執行，或將工具腳本改成絕對路徑。

## 盤點及裁圖

```text
python scripts/review.py inspect target.pdf reference.pdf
python scripts/review.py inspect target.pdf --pages 8,10-13 --find "Test Pressure" --limit 20
python scripts/review.py extract target.pdf 8 --region 0.10,0.22,0.90,0.35 --limit 1000
python scripts/review.py render review.json review.html
```

`inspect` 預設列頁數及有無嵌入文字。`--find` 僅回傳命中的頁碼及文字座標；可重複指定。掃描件、印章、符號、表格、模糊數字或線上保密文件的欄位，需要用本機渲染或已安裝的離線 OCR 補核。`crop` 可以預覽，但交付可直接由 `render` 裁圖，避免重複建立中間 PNG。

```text
python scripts/review.py crop target.pdf 8 excerpt.png --region 0.10,0.22,0.90,0.35 --highlight 0.48,0.24,0.77,0.28
```

所有矩形用 `[left, top, right, bottom]` 的頁面比例，從左上角起算，值介於 `0` 和 `1`，頁碼從 `1` 起算。可指定同頁多個 `--region` 或 `--highlight`。窄幅取證時保留對應 tag／欄名，避免框線遮字。`--find` 的 `box` 可當定位起點，視版面加邊界。

## 報告 JSON

`review.json` 為 UTF-8。檔案路徑可用絕對路徑，或相對於 JSON 檔的位置。`issues` 可以是空陣列。此例的內容為虛構，供說明欄位。

```json
{
  "title": "設備試驗報告審查",
  "document": "TEST-REPORT · Rev. 2",
  "summary": "已核對 2 顆閥的設定值與試驗條件，1 項待確認。",
  "identifier_label": "設備 Tag",
  "sources": [
    {"id": "CC", "label": "CC 試驗報告", "path": "target.pdf"},
    {"id": "DS", "label": "閥門 DS", "path": "reference.pdf"}
  ],
  "issues": [
    {
      "id": "set-pressure",
      "title": "設定壓力待確認",
      "scope": "PSV",
      "affected_items": ["PSV-01"],
      "target_location": "CC p. 8，Set Pressure",
      "reference_location": "DS p. 3，Set Pressure",
      "finding": "CC 列 10 bar-g，DS 列 9 bar-g。請核對核准值。",
      "comment": "Confirm the approved set pressure for PSV-01 and reconcile the set pressure on CC p. 8 with DS p. 3.",
      "lesson": "先確認兩份文件的壓力欄位與單位，再比較數值。",
      "evidence": [
        {"source": "CC", "page": 8, "caption": "試驗證書的設定值", "regions": [[0.10, 0.22, 0.90, 0.35]], "highlights": [[0.48, 0.24, 0.77, 0.28]]},
        {"source": "DS", "page": 3, "caption": "資料表的設定值", "regions": [[0.12, 0.17, 0.91, 0.28]]}
      ]
    }
  ]
}
```

- `id` 使用小寫英文字母、數字和連字號。每份來源和每項問題各自使用唯一 ID。來源 ID 也可用大寫英文字母或底線。
- `identifier_label` 為報告預設的識別欄位名稱，例如設備 Tag、管線號、零件號或文件編號。個別問題可用同名欄位覆蓋。`affected_items` 列出該問題的完整識別碼，每項問題至少一筆。問題適用整份文件時，使用文件編號作為識別碼。若 comment 省略部分識別碼，HTML 工具會在可複製文字末尾附上完整清單。
- `scope`、`lesson` 和 `highlights` 可省略。每項至少填寫 `title`、`target_location`、`reference_location`、`finding`、`comment`；只有使用者的條件可供比對時，在 `reference_location` 寫明該條件。`evidence` 可留空，問題說明必須能交代依據與缺件或讀取限制。
- PDF 證據需有 `source`、`page`、`caption`、`regions`。可用多個裁切區塊聚焦相距較遠的欄位。`wide: true` 適合欄位多的表格。
- 已在本機裁切的證據可用 `{"source":"DS","location":"Sheet 1!B15:F15","image":"excerpt.png","caption":"工作表規格值"}`。附 `page` 時會連到該 PDF 頁面。請先裁去與當前問題無關的內容。
- `render` 會把局部圖嵌入單檔 HTML。證據下方的連結仍指向原件的本機路徑。將 HTML 移到其他電腦後，嵌圖可離線使用，原件連結須能在該電腦解析。

# 🍓 匿名抽籤網站（多人即時同步水果代號版）

免登入匿名抽籤：參加者輸入想參加的內容、心願或匿名留言，送出立即配發水果代號；主辦人輸入代號解鎖後抽獎，一次抽一位、不重複中獎，中獎紀錄可一鍵複製。

## 同步模式（自動切換，介面一致）

資料層 `db.js` 依下列優先序自動選擇，`app.js` 不需修改：

1. **Firebase 模式**：`firebase-config.js` 有有效設定時，使用 Firebase Realtime Database + 匿名驗證即時同步，主辦人代號由資料庫規則保護。
2. **MQTT 模式（預設，免註冊）**：未設定 Firebase 時，使用公開 MQTT over WebSocket broker **HiveMQ**（`wss://broker.hivemq.com:8884/mqtt`，MQTT.js CDN）即時同步；連不上時自動改連備援公開 broker **EMQX**（`wss://broker.emqx.io:8084/mqtt`）。注意：若不同手機連到不同 broker，名單不會互通，聚會前建議先用兩台手機確認能互看名單。房間 topic 為 `fruit-lottery/v1/rooms/{房間代號}/...`，`meta`、每筆參加名單與中獎紀錄都以 retained 訊息保存，晚加入的人一進來就能看到目前名單與中獎紀錄。開箱即用，適合聚會當天直接用。
3. **單機模式**：MQTT 連不上時自動退回 `localStorage`，頁首會顯示「單機模式」。

### ⚠️ 公開 MQTT broker 的限制（重要）

- 公開 broker **無隱私保障**：知道房間代號的人都能看到名單與心願內容，理論上也能偽造訊息。僅適合聚會娛樂，**請勿輸入敏感內容**（頁面下方也有小字提醒）。
- MQTT 模式下主辦人代號**只做前端解鎖**（房間 meta 只存代號的 SHA-256 雜湊），懂技術的人可繞過；需要規則保護請改用 Firebase 模式。
- 心願內容預設**所有拿到房間代號的人都看得到**（Firebase 模式亦然）。若想改成只有主辦人看得到，需要調整資料結構與規則，尚未實作。
- 匿名驗證/本機身分擋不了清除瀏覽器資料後重複參加。

## 使用方式

1. 主辦人打開網站（網址不帶 `room` 參數），會自動建立房間並顯示 12 碼主辦人代號（只顯示給開房者，請保存好；換裝置開獎時用「我是主辦人？輸入代號解鎖」）。
2. 按「🔗 複製加入網址」，貼到 LINE 分享。加入網址格式：`?room=XXXXXXXX&openExternalBrowser=1`（房間代號 8 碼，排除易混淆的 0/O/1/I）。
3. 參加者點開連結，輸入內容送出，立即配發水果代號（每房上限 60 人，代號 f0–f59）。
4. 主辦人按「🎲 開始抽獎」逐位抽出，中獎紀錄即時同步給所有人，可按「📋 複製紀錄」分享。

### LINE 注意事項

LINE 內建瀏覽器與手機瀏覽器會被視為不同身分，同一人可能領到兩個代號。分享網址已加上 `&openExternalBrowser=1`，會統一用外部瀏覽器開啟，請大家都從同一個瀏覽器參加。

## 檔案結構

```
/
├── index.html            # 頁面結構
├── style.css             # 馬卡龍粉紫風格、深淺色、手機優先響應式
├── app.js                # 畫面與事件、水果代號表
├── db.js                 # 資料層（Firebase / MQTT / 單機自動切換）
├── firebase-config.js    # Firebase 設定（placeholder，填了才啟用 Firebase 模式）
├── database.rules.json   # Realtime Database 安全規則（Firebase 模式用）
└── README.md
```

## 部署到 GitHub Pages

1. 把本資料夾推上 GitHub repo（免費方案要用 Pages，repo 需公開）。
2. Repo → Settings → Pages → Source 選「Deploy from a branch」，分支 `main`、目錄 `/ (root)`。
3. 部署完成後網址為 `https://<帳號>.github.io/<repo>/`，主辦人打開這個網址即可開房分享。

不填 Firebase 設定也能直接用（MQTT 模式）。以下 Firebase 步驟是之後想升級成有規則保護時才需要。

## 升級 Firebase 模式（選用）

1. 到 [Firebase Console](https://console.firebase.google.com/) 建專案（建議開新專案，避免規則影響其他 app），新增 Web App，複製 `firebaseConfig` 貼到 `firebase-config.js`。
   - `firebaseConfig` 的 `apiKey` 可以公開（前端設定），保護靠資料庫規則；**service account 私鑰絕對不要上傳**到 GitHub。
2. Authentication → Sign-in method → 啟用「匿名」。
3. 建立 Realtime Database（位置建議選新加坡 `asia-southeast1`），到「規則」頁籤貼上 `database.rules.json` 內容並發布。
   - ⚠️ 這份規則尚未實測，發布前請先在 Firebase Console 的 **Rules Playground** 驗證：參加寫入、撞號拒絕、非主辦人開獎被拒、主辦人解鎖與開獎成功。
4. Authentication → Settings → 授權網域，加入 `<帳號>.github.io`。
5. 重新部署後，頁首顯示「多人即時同步」即為 Firebase 模式（與 MQTT 模式顯示相同，可用瀏覽器主控台確認無錯誤）。

規則設計重點：參加者只能在空格寫入一筆心願（≤100 字）且一人一格；`members/{uid}` 只有本人可讀，公開名單不存 uid；主辦人代號存在不可讀的 `secrets/{room}`，解鎖時寫入 `hosts/{room}/{uid}` 由規則比對，`winners` 只有 host 能寫。注意：Firebase 專案擁有者在後台仍看得到全部資料，文案請勿寫「完全匿名」。

## 測試清單（雙裝置）

- [ ] 主辦人開房，看到主辦人代號；複製加入網址傳到另一台手機
- [ ] 第二台手機點開連結，看到相同房間代號與「多人即時同步」
- [ ] 兩台各自參加，名單即時同步、代號不重複
- [ ] 晚加入的第三台（或重新整理）能看到既有名單與中獎紀錄
- [ ] 非主辦人按不到抽獎按鈕；輸入錯誤主辦人代號解鎖失敗
- [ ] 主辦人抽獎，兩台同時看到中獎水果代號；剩餘可抽人數正確遞減、不重複中獎
- [ ] 複製紀錄內容正確；深淺色切換正常
- [ ] （Firebase 模式）重複參加被擋、非主辦人寫 winners 被規則拒絕

## 本機開發

```sh
python3 -m http.server 8000
# 開 http://localhost:8000
```

注意：ES module 與 MQTT 連線需要透過 http(s) 開啟，直接開 `file://` 可能被瀏覽器擋下。

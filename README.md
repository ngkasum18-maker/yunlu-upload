# 雲路 Yunlu — 相片同 Word 上載

簡單嘅雲端檔案網站：拖放或揀相片／Word 文件，即刻保存，並喺檔案庫瀏覽、閱讀、改名、下載同刪除。

## 快速開始（本機）

```bash
npm install
npm start
```

開瀏覽器去 [http://localhost:3000](http://localhost:3000)。

## 正式網站（永久）

**https://yunlu-upload.onrender.com**

呢個係永久網址：可以上載相片／Word、瀏覽、閱讀、下載、刪除，並可「安裝 App」。  
資料存在 Render 永久磁碟（`DATA_DIR=/var/data`）。

## GitHub 設定

詳細步驟見 [`GITHUB_SETUP.md`](./GITHUB_SETUP.md)。

- Repo：https://github.com/ngkasum18-maker/yunlu-upload （Public）
- Railway 一鍵部署見下方（可選）

## 永久雲端部署（推薦 Railway 一鍵）

臨時試用連結（trycloudflare）會過期。要**永久上載同保存資料**，請用 Railway：

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template?template=https%3A%2F%2Fgithub.com%2Fngkasum18-maker%2Fyunlu-upload%2Ftree%2Fcursor%2Frailway-one-click-deploy-94c0&envs=DATA_DIR%2CNODE_ENV&DATA_DIRDefault=%2Fdata&NODE_ENVDefault=production)

**一鍵連結：**  
https://railway.com/new/template?template=https%3A%2F%2Fgithub.com%2Fngkasum18-maker%2Fyunlu-upload%2Ftree%2Fcursor%2Frailway-one-click-deploy-94c0&envs=DATA_DIR%2CNODE_ENV&DATA_DIRDefault=%2Fdata&NODE_ENVDefault=production

### Railway 步驟

1. 撳上面 **Deploy on Railway**
2. 用 GitHub 登入並授權 repo
3. 確認環境變數：`DATA_DIR=/data`、`NODE_ENV=production`
4. 部署後：**Settings → Volumes → Add Volume**，Mount Path 填 `/data`
5. **Settings → Networking → Generate Domain** 產生永久網址
6. 用呢個網址上載／瀏覽／下載；手機亦可「安裝 App」

詳細說明見 [`RAILWAY.md`](./RAILWAY.md)。

亦可選 [Deploy to Render](https://render.com/deploy?repo=https://github.com/ngkasum18-maker/yunlu-upload)。

環境變數：

| 變數 | 說明 | 預設 |
|------|------|------|
| `PORT` | 服務埠（Railway 會自動注入） | `3000` |
| `DATA_DIR` | 上載資料永久目錄 | `uploads/`（本機）／`/data`（Railway） |
| `NODE_ENV` | 執行環境 | `production` |

## 功能

- 拖放 / 點選 /「貼上」掣或 Ctrl/⌘ + V 上載相片（JPG、PNG、WebP、GIF 等）同 Word（DOC、DOCX）
- 上載進度顯示
- 雲端檔案庫：篩選全部／相片／Word，顯示檔案總數
- 顯示預覽人數：網站訪客、瀏覽次數、每個檔案被打開幾多次
- 相片預覽放大；Word（.docx）撳開即可閱讀；相片同 Word 都可下載（保留中文檔名）
- Word 顯示完整檔名標題
- 撳「改名」可以改檔案顯示名稱（新檔同舊檔都得，保留副檔名，唔改實體檔）
- 刪除記錄需輸入密碼（1014）後先可以拆除（同步刪除實體檔案）
- 可安裝 App（PWA）：手機／電腦加到主畫面
- 部署後檔案存喺永久磁碟（`DATA_DIR`）

## 安裝成 App

### 網站 PWA

1. 用手機或電腦瀏覽器打開**永久網站**（需 HTTPS）
2. 撳右上角 **安裝 App**
3. 或者：
   - **Android / Chrome**：選單 → 安裝應用程式
   - **iPhone / iPad（Safari）**：分享 → 加到主畫面
   - **桌面 Chrome / Edge**：網址列右側安裝圖示

### Apple App Store（iOS 原生 App）

專案已包含 Capacitor iOS 殼、相機／相簿、私隱政策同上架文案。完整步驟見 [`APP_STORE.md`](./APP_STORE.md)。

```bash
npm install
npx cap sync ios
npx cap open ios   # 需 macOS + Xcode
```

上架前請先 Render 部署，並把 HTTPS 網址寫入 `public/native-config.js`。

## API

| Method | Path | 說明 |
|--------|------|------|
| `GET` | `/api/health` | 健康檢查 |
| `GET` | `/api/stats` | 預覽人數（訪客、瀏覽、檔案預覽） |
| `POST` | `/api/stats/visit` | 記錄一次網站瀏覽 |
| `POST` | `/api/stats/preview` | 記錄一次檔案預覽（`{ id }`） |
| `GET` | `/api/files` | 列出所有檔案 |
| `POST` | `/api/files` | 上載檔案（`multipart/form-data`，欄位名 `files`） |
| `GET` | `/api/files/:id/download` | 下載檔案（保留中文檔名） |
| `GET` | `/api/files/:id/thumb` | 相簿縮圖（避免手機一次過載入原圖） |
| `GET` | `/api/files/:id/preview` | 相片放大預覽（較細嘅 JPEG） |
| `POST` | `/api/files/:id/rename` | 改檔名（`{ name }`，無需密碼） |
| `DELETE` | `/api/files/:id` | 刪除檔案（需密碼 `1014`） |
| `GET` | `/api/photos` | 只列出相片（相容舊版） |
| `POST` | `/api/photos` | 上載相片（欄位名 `photos`） |
| `DELETE` | `/api/photos/:id` | 刪除相片 |

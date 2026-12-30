# Session Office

[English](README.md)

![每個 Claude Code session 都是一位坐在桌前的同事；一位正走來匯報，窗外的哥吉拉對著天際線噴光束](docs/office.gif)

給 Claude Code session 用的像素辦公室。每個在跑的 session 是辦公室裡的一位同事，坐在自己的桌子前；做完一輪就走到你桌前匯報。在頁面上可以回覆、按收到、`/clear`、`/compact`、幫它改名、開除它，或開一個新 session。工作大一點時開一個專案：組長負責規劃、找成員 session 分工，只把卡住的事和要你決定的事帶回來。

每個版本改了什麼：[CHANGELOG.md](CHANGELOG.md)。

## 運作方式

```
session ─(office mod)→ ~/.claude/office/desks/<id>.json
                                   │
              bridge session（只有一個，在自己的 iTerm2 分頁）
                                   │ ArtifactData
                                   ▼
                    Session Office 頁面（claude.ai artifact）
```

- **mod/**：Claude Code 的 mod。每個 session 把自己的桌卡寫成本機檔案；工作中的 session 不會呼叫任何工具，所以你用什麼權限模式都不受影響。
- **bridge**：用 `CLAUDE_OFFICE_BRIDGE=1` 啟動的一個 session，負責把桌卡同步進頁面的資料庫，再把頁面上下的指令寫回檔案給各 session。它以 `--dangerously-skip-permissions` 執行（寫入 artifact 資料的同意沒有其他方式能預先允許），所以**不要在 bridge 分頁裡交辦任何工作**。頁面右上角的燈號顯示它最後一次同步的時間，斷線時會轉紅；斷的是你自己的網路時會直接寫明，網路回來頁面會自己接上。bridge 照頁面資料庫的內容做事（在某個資料夾開 session、轉交指令、回答權限視窗），不會檢查是誰寫的：**能寫入頁面資料的人，就能在你的 Mac 上執行工作**，所以不要把頁面的寫入權給任何人。
- **休眠**：一張桌子等你超過 30 分鐘、什麼都沒在跑，就會休眠：程序結束、分頁關掉，桌卡留在頁面上標成「休眠」，對話整段保留。頁面對它下指令或隊友 SendMessage 找它就會醒來：bridge 用 `claude --resume <id>` 在新分頁接回同一段對話，不用人工交接。組長只在所有成員都不在醒著時才休眠；送給休眠桌的訊息會排隊，醒了就交給它。
- **page/**：artifact 頁面本身。
- **install/**：讓 bridge 保持運作的 watchdog、它的 LaunchAgent，以及 `office-hook.sh`：安裝程式會把兩個 hook 加進 `~/.claude/settings.json`（旁邊留一份備份），在 session 等權限確認時通知頁面，以及回合結束時告訴頁面還有哪些背景工作在跑；mod 自己的這種 hook 可能被其他外掛擋掉。成員的權限確認也會出現在它組長的桌卡上，你在那裡按允許即可。被 auto mode 擋下的指令沒有權限視窗可按：成員的會出現在組長桌，有「允許重跑」；單桌的只能在那桌用自己的話回（例如「允許重跑那一步」）。想在頁面核准這類指令，把它們加進設定的 `ask` 規則（例如 `"permissions": {"ask": ["Bash(gh pr merge:*)"]}`），auto mode 就會在自己的檢查之前先跳出頁面回答得了的權限視窗。

## 使用手冊

以截圖為主的操作手冊：<https://jacobintern.github.io/session-office/manual/>（GitHub Pages，原始檔在 [docs/manual/](docs/manual/)，推上 main 幾分鐘後就會更新）。

## Token 用量

每月約 US$2（估算），不是燒 token 的工具：同步和桌卡都由 mod 直接處理，不經過模型；會花 token 的是每次提問附上的匯報格式說明（約 350 token），以及專案小組的角色規則（每個 session 只附一次）。細節見 [docs/token-cost.md](docs/token-cost.md)。

## 行前準備

| | 必要 | 要錢嗎 | 怎麼確認 |
|---|---|---|---|
| macOS + [iTerm2](https://iterm2.com)，或 Docker | 是 | 免費 | bridge 跑在 iTerm2 分頁裡，由 launchd 維持運作；用 Docker（Linux、Windows 或 Mac）的話改看〈容器版〉 |
| 含 Claude Code 的 claude.ai 方案：Pro、Max、Ultra、Team 或 Enterprise | 是 | **付費**。Free 方案沒有 Claude Code、沒有 artifact 資料庫（`db`）、也不能從 Claude Code 發佈 | `claude --version`（2.1.311 測試過） |
| Pipoya 人物素材包 + node | 是，只需一次 | 免費（素材包不可轉散布） | 見〈人物圖〉 |
| Jira Cloud API token | 否 | 你自己的 Jira 帳號 | 工作清單的票號要連到 Jira、要從 Jira 匯入票才需要 |
| Codex CLI | 否 | 你自己的 ChatGPT 方案（要含 Codex） | Codex 秘書才需要 |

跑起來每月在你的方案裡花不到 US$1（見〈Token 用量〉）；英文小老師用的是打開頁面那個人自己的額度，不是發佈者的。

`install/install.sh --check` 會逐項檢查上面這些（以及 bridge），失敗的項目會附上修法。

## 安裝

1. 取得 repository 並安裝 mod：

   ```sh
   git clone git@github.com:jacobintern/session-office.git && cd session-office
   claude plugin marketplace add jacobintern/session-office
   claude plugin install office@session-office
   ```

2. 產生人物圖（見〈人物圖〉）：

   ```sh
   node install/build-sprites.mjs ~/Downloads/"PIPOYA FREE RPG Character Sprites 32x32.zip"
   ```

3. 發佈你自己的頁面。每個人都要有自己的一份，因為頁面的資料庫存的是你的 session。在這個資料夾開一個 Claude Code session，貼上：

   > Publish `page/session-office.html` as a new artifact with the `db`,
   > `user` and `sample` capabilities, and publish every file in `page/chars/` alongside it
   > at `chars/<file name>`. Give me the artifact's URL.

4. 執行安裝程式，再把網址填進設定檔：

   ```sh
   ./install/install.sh          # --no-launchd 不裝 LaunchAgent，--jira 之後再設 Jira，--uninstall 移除
   ```

   安裝程式會問頁面網址。Jira 是選填，之後用 `--jira` 設（Jira 的 email 和 token 只存在你的電腦）。選填功能（Codex 秘書、英文小老師、用量分析師、城市、新 session 的資料夾）在頁面上選：第一次打開頁面會跳出「設定」，之後按頁首的 ⚙ 可以再改。

5. 等 bridge 起來（不用自己開）。一分鐘內 watchdog 會開一個 iTerm2 分頁跑 bridge。第一次會有三個確認，全部按完 bridge 才會開始運作：
   - macOS：允許 watchdog 控制 iTerm2（自動化權限）；
   - Claude Code：接受 `--dangerously-skip-permissions`；
   - Claude Code：信任 bridge 的資料夾（`bridgeCwd`）。

   之後 watchdog 會自己把 bridge 顧好：iTerm2 沒開（例如重開機後）會先把它開起來；bridge 超過 3 分鐘沒同步（卡在確認視窗）會把它換掉。

6. 檢查：在終端機跑 `./install/install.sh --check`，或在任一個 session 打 `/office doctor`。接著開一個新的 `claude` session，它就會出現在頁面的桌子上。

## 容器版

同一套辦公室，跑在一個 Linux 容器裡。適合 Linux、Windows（Docker Desktop 或 WSL），
或想把 session 關在容器裡的 Mac。不需要 iTerm2：session 跑在容器裡的 tmux 視窗，
關掉終端機它們也會繼續跑。設計說明與細節見
[docs/container-edition.md](docs/container-edition.md)。

1. 發佈你自己的頁面（〈安裝〉第 3 步），已經有的話直接用。
2. 帶著你的專案資料夾啟動：

   ```sh
   install/container/run.sh <發佈好的頁面網址> ~/projects [其他資料夾…]
   ```

   容器用的是你自己的 `HOME` 路徑，每個資料夾都掛在跟你電腦上一樣的位置；
   `~/.claude` 裡的規則、skill、hook、設定以唯讀方式帶進去，專案的 memory 可讀寫。
   所以 session 在裡面的行為跟在外面一樣。第一次啟動時會在你的終端機跑
   `office-setup`：Claude 登入、Jira、Codex 登入。
3. 之後：

   | 要做的事 | 指令 |
   |---|---|
   | 再次啟動（沿用資料夾和登入） | `install/container/run.sh` |
   | 改登入或 Jira，不用重開 | `docker exec -it session-office office-setup`（只改 Jira 就加 `jira`） |
   | 進去看 | `docker exec -it session-office tmux attach`：點分頁名稱切換，`Ctrl+b d` 離開 |
   | 更新 Claude Code 或 image | 再跑一次 `install/container/run.sh`（會用 npm 上最新的 Claude Code 重建；用 `CLAUDE_CODE_VERSION=<版號>` 指定版本）。它會換掉整個 container，裡面的 session 全部結束，之後各自用 `claude --resume <id>` 接回 |

4. 你自己的工具和登入放在你電腦的 `~/.config/session-office`，不會進這個 repo
   （範例在 `install/container/examples`）：

   | 檔案 | 用途 |
   |---|---|
   | `Dockerfile` | session 要用的工具（gh、glab、Codex、資料庫用戶端…），以 `session-office` 為底建置 |
   | `mounts` | 這些工具存登入資料的檔案或資料夾，掛在一樣的路徑；加 `/var/run/docker.sock` 就能跑 `docker compose` 的測試 |
   | `env` | 環境變數 |
   | `env.sh` | 每次啟動時執行，印出的 `KEY=value` 會變成環境變數：用在只存在 macOS 鑰匙圈的登入 |
   | `keychain` | skill 用 `security find-generic-password` 讀的鑰匙圈項目；容器裡照同樣的方式回答 |

一個頁面只能接一台 bridge：Mac 和容器（或兩台電腦）接同一個頁面時，後開的那台會待命，
頁面上會顯示警告。兩台都要用，就替其中一台另外發佈一個頁面。

## 更新

`git pull` 之後，三個部分各自更新：

| 改了什麼 | 怎麼更新 |
|---|---|
| `mod/`（office mod） | `claude plugin update office@session-office`，再重開 session 和 bridge 分頁（關掉分頁，watchdog 一分鐘內會重開）。如果你用 `CLAUDE_CODE_PLUGIN_DIRS` 指向這個 repo 的 `mod/`，只要重開 session |
| `page/`（頁面） | 在這個資料夾開 session，請它把 `page/session-office.html` 發佈到你原本的網址（`officeUrl`），資料庫和角色圖都會保留 |
| `install/`（watchdog、hook） | 再跑一次 `./install/install.sh`，既有的 `config.json` 不會被覆蓋 |

## 指令

| | |
|---|---|
| `/office` | 頁面網址、這個 session 的桌卡，以及設定檢查是否全部通過 |
| `/office doctor` | 檢查設定、這個 session 的桌卡、bridge，以及這個 mod 的 hook 有沒有跑到（更高層的 plugin 可能跳過它） |
| `/office name <文字>` | 設定桌牌（留空就清掉），session 標題會跟著換（它會執行 `/rename`；你自己打 `/rename` 桌牌也會跟著換）。也可以在頁面的回覆框打，或直接叫 session 自己改名 |
| `/office project <文字>` | 這張桌子屬於哪個專案／話題（留空改回分支票號或 repo），同專案的 session 共用公佈欄。頁面上只有專案小組的桌子有「專案」列、✎ 和公佈欄 |
| `/office status` | bridge 最近一輪的狀況 |
| `/office bridge` / `/office bridge off` | 讓這個 session 當 bridge，或取消 |

每個 session 啟動 15 秒後會跑一次同樣的檢查，只有失敗時才跳出一行提示。

## 設定：`~/.claude/office/config.json`

頁面的「設定」（⚙）會幫你把選填功能寫進這個檔案；你也可以照舊手動改，改完重開橋接分頁。

| 欄位 | 意義 |
|---|---|
| `officeUrl` | 你發佈的頁面網址 |
| `bridgeCwd` | bridge session 執行的資料夾 |
| `jira` | `null`，或 `{ "site", "email", "tokenFile"? }`。設了之後，工作清單上的票號會連到 Jira，session 的 `work import` 會抓指定的票（token 從 `tokenFile`，預設 `~/.jira_api_token`，讀取，透過 stdin 交給 curl，不會出現在指令參數裡）；沒設時清單照常用，票號只是文字。`jql`（預設：你未關閉的票）是 `work inbox` 查的範圍，列出還沒在清單上的票；不會排程用查詢整批抓 |
| `codex` | 設成 `false` 會隱藏 Codex 秘書和問 Codex |
| `tutor` | 設成 `false` 會隱藏英文小老師 |
| `analyst` | 設成 `false` 會隱藏用量分析師 |
| `city` | `{ "lat", "lng" }`，用來計算窗外的日出日落 |
| `newSessionDirs` | 從頁面開新 session 時可選的資料夾 |
| `sleepAfterMin` | 桌子等你幾分鐘後休眠（預設 30）；`0` 關掉休眠 |
| `language` | `"zh-TW"`（預設）或 `"en"`：在有人按過頁面右上角的中 / EN 之前，session 回覆用的語言與標題（`## 要你決定` / `## Decisions for you`）。按過之後由那個切換決定，所有桌一起換。頁面本身在按切換前跟隨瀏覽器語言 |

只有 `jira.site`、`codex`、`tutor`、`analyst`、`city`、`newSessionDirs` 會送到頁面（存在 `meta/config`）；Jira 的 email 和 token 只留在你的電腦上。

## 人物圖

角色來自 Pipoya 的免費素材包 **PIPOYA FREE RPG Character Sprites 32x32**（https://pipoya.itch.io/pipoya-free-rpg-character-sprites-32x32）。它的授權允許使用和修改，但不允許轉散布，所以圖片不放在這個 repository 裡。請從上面的連結下載素材包（免費），再用 `install/build-sprites.mjs` 產生頁面用的人物圖（〈安裝〉第 2 步）。產出會寫到 `page/chars/`（你、Codex 秘書和四組角色），要跟頁面一起發佈。

## 英文小老師

坐在你辦公室外左下、有自己桌子的老師會把你貼上的文字逐段翻譯，原文和譯文對照列出：中文翻成英文，其他翻成繁體中文。對翻譯有疑問、或想知道某句話英文怎麼說，按「問老師」。她是從頁面直接問 Claude（`sample` 權限，用你自己的 claude.ai 用量），所以不需要橋接視窗；第一次用時 claude.ai 會問你要不要允許。

她每天也會介紹一個字：台灣工程師常用錯的英文，附意思、工作情境的例句和常見誤用。當天還沒點開她之前，名牌會寫「今日一字」；當天第一次點開時才挑字，只問 Claude 一次、很短。介紹過的字存在 `words` 集合，新挑的字由頁面自己比對避開重複，不會把歷史送給 Claude，所以用多久問的內容都一樣長。

## 用量分析師

點你自己會看到 5 小時和一週額度還剩多少、各自什麼時候重置。英文小老師隔壁桌的分析師看得更多：她用橋接視窗記的用量歷史（`meta/usage`，每分鐘一筆、保留 8 天），照最近的消耗速度預估每個額度什麼時候用完、列出在線上的 session 依花費排行，也能回答相關問題（跟小老師一樣從頁面問 Claude）。

## 工作秘書

分析師隔壁那桌是工作秘書，看著工作清單。點她打開面板：清單狀況（各狀態幾張、等人的在等誰）；接了 Jira 的話，還有指派給你、未關、還沒列進清單的票，開面板時查一次（「再查一次」會再查；不排程），每張一個「匯入」鈕。問她清單的事（「PROJ-42 底下還有哪些沒做」「有什麼在等人」），她跟分析師一樣從頁面問 Claude 回答。沒接 Jira 時只有清單狀況和問答。

## 問 Codex

點 Codex 秘書（手機版在清單上方的「問 Codex」），可以針對某個資料夾問 Codex。頁面把問題寫進 `codexAsks`，橋接視窗在背景用唯讀模式在那個資料夾跑 `codex exec`（不會開 terminal 分頁），再把答案寫回頁面。同一個資料夾的追問會接續同一段 Codex 對話，按「新對話」才重新開始。一次只跑一題，最多 10 分鐘，按「停止」可以中斷。答案三天後自動清掉。

## 專案小組

在頁面的「新開」表單選「專案」，填目標、限制、資料夾和成員上限（預設 3 位），開出來的是**組長**：

- 組長先規劃（任務、範圍、順序、哪些自己決定），你核准計畫前不找人。核准後用 `hire` 工具開**成員**，派工單寫明定位（實作、驗收、查證）、範圍和完成條件；做的人不驗收自己做的。
- 你只跟組長講話。成員寫在自己回報裡的問題會轉給組長；組長在題號那行結尾標 `→ 成員桌名` 的題目，你的回答會直接送進那位成員的 session，算你本人的話。
- 每個專案有任務清單（`task` 工具），名單上方的專案總覽一列一個專案：完成幾件、卡在哪、等你回的題目，以及只有你在電腦前才能做的事。
- 組長把拍板的事和查證結論寫進專案的交接檔（`~/.claude/office/handoffs/<專案>.md`）。組長自己的對話超過 30 萬 token（視窗較小時是 80%）時，會先更新交接檔，再自己開一位同名的接班組長（`handover` 工具）：接班組長照已核准的計畫接著做、接手待辦，並關掉舊組長，不用你動手。成員超過 30 萬 token（或 60%）時，組長會請它寫交接、換新成員接手。
- 專案總覽的「收尾」請組長盤點、把沒做完的寫進交接、跑回顧、解散成員。

## 匯報格式

mod 會在每次送出的提問附上一段說明，要求模型需要你決定時，在回答最後加一段 `## 要你決定`：一題一個編號，選項用 (a) (b) (c)，推薦的標「（建議）」。頁面把這一段顯示成獨立的區塊。照編號回（`1. a 2. b`），只有一題時直接回字母也行。沒回的題目會逐題保留到你回答；你還沒看過的回報會留在最新那則上面，直到你打開。只有你在電腦前才能做的事，改列在待處理，標〔等你・電腦〕。

## 授權

repository 裡的程式碼採 MIT 授權。人物圖屬於 Pipoya，依 Pipoya 自己的條款使用。

# CampWatch · Recreation.gov 营地余位监控

免费、不用电脑开机、不用买云服务器的 Recreation.gov 营地余位监控与邮件提醒工具，附带一个**手机/电脑都能打开的网页控制面板（像 App 一样点两下切换营地和日期）**。

## 核心特点

- **零服务器成本**：后台用 **GitHub Actions** 定时扫描；控制面板部署在 **GitHub Pages**，手机浏览器可以「添加到主屏幕」当 App 用。
- **默认监控整个营地 + 邮件直达放出的具体营位**：不用提前挑特定营位号，默认扫描整个营地的全部可用营位；一旦有人退订或放出空位，邮件里会直接附上**那个具体营位的直达预约链接**（`recreation.gov/camping/campsites/{id}`）。
- **任意营地 + 优胜美地预设**：内置优胜美地常用营地预设（Upper Pines、Lower Pines、North Pines、Camp 4、Tuolumne Meadows、Crane Flat、Hodgdon Meadow、Wawona、Bridalveil Creek、White Wolf），也支持粘贴**任意** Recreation.gov 营地网址或数字 ID。
- **可选高级筛选**：默认留空监控整个营地；如需只看帐篷/RV、排除无障碍/团体、指定 Loop 或死盯特定营位号，点开「高级筛选」即可。
- **隐私安全**：邮箱账号、Gmail 应用专用密码、收件邮箱全部放在 **GitHub Secrets** 中，不会写入 `config.json`（即使公开仓库也没人能看到你的邮箱）。
- **纯 Python 标准库**：无需 `pip install` 任何依赖，启动极快。

> 说明：本工具只做**公开余位只读查询与邮件提醒**，不做自动下单、自动登录或绕过验证码。收到邮件后点直达链接自己加购物车下单（加进购物车会锁定 15 分钟）。

---

## 保姆级上线步骤（约 5 分钟）

### 第 1 步：把项目上传到你自己的 GitHub 仓库

1. 注册并登录 [GitHub](https://github.com)。
2. 点击右上角 `+` → **New repository**，仓库名填例如 `recreation-camp-watch`。
3. 仓库可见性建议选 **Public（公开）**：
   - Public 仓库 GitHub Actions 免费额度**无上限**，可每 **5～10 分钟** 自动扫一次；
   - Private 仓库每月只有 2,000 分钟免费额度（每次任务按至少 1 分钟计费），如果选 Private 请把 `.github/workflows/monitor.yml` 里的 `*/10 * * * *` 改成 `*/30 * * * *`。
4. 把本项目的所有文件上传到该仓库（确保 `.github/workflows/`、`docs/`、`state/`、`config.json`、`monitor.py` 都在仓库根目录）。

### 第 2 步：配置邮箱提醒（以 Gmail 为例）

1. 打开你的 Google 账号安全设置 → 开启 **两步验证（2-Step Verification）**。
2. 搜索并进入 **应用专用密码（App passwords）**，新建一个（名字随便填，比如 `CampWatch`），复制生成的 **16 位密码**（去掉空格）。
3. 回到你的 GitHub 仓库 → **Settings** → 左侧 **Secrets and variables** → **Actions** → **New repository secret**，依次添加以下 Secret：

| Name | Value | 必填 |
| --- | --- | --- |
| `SMTP_USER` | 你的发件邮箱（如 `you@gmail.com`） | 必填 |
| `SMTP_PASS` | 刚才生成的 16 位 Gmail 应用专用密码 | 必填 |
| `EMAIL_TO` | 接收提醒的邮箱（可以和发件邮箱相同，多邮箱用逗号分隔） | 必填 |
| `SMTP_HOST` | 默认 `smtp.gmail.com`（用其他邮箱时再填） | 选填 |
| `SMTP_PORT` | 默认 `465`（SSL；用 587 STARTTLS 时再填） | 选填 |

### 第 3 步：验证邮件是否能正常收到

1. 点仓库顶部 **Actions** → 左侧选 **CampWatch Monitor**。
2. 点右侧 **Run workflow**，勾选 **「仅发送一封测试邮件」**，点绿色的 **Run workflow**。
3. 等约 20 秒，检查邮箱（首次可能进垃圾箱，记得点“非垃圾邮件”并设强提醒）。

### 第 4 步：开启网页控制面板（GitHub Pages）

1. 点仓库 **Settings** → 左侧 **Pages**。
2. 在 **Build and deployment → Source** 里选择 **GitHub Actions**。
3. 点仓库顶部 **Actions** → 左侧选 **Deploy Control Panel (GitHub Pages)** → **Run workflow**（或等它自动跑完）。
4. 完成后你会得到一个专属网址：`https://你的用户名.github.io/recreation-camp-watch/`。
5. **手机上当 App 用**：用 Safari（iPhone）或 Chrome（Android）打开该网址 → 点「分享 / 菜单」→ **添加到主屏幕**。

### 第 5 步：连接 Token（以后改营地/日期只需点两下）

1. 在 GitHub 右上角头像 → **Settings** → 拉到最下面 **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**。
2. 关键设置：
   - **Repository access**：选 `Only select repositories` → 只勾选你的 `recreation-camp-watch`。
   - **Permissions → Repository permissions**：
     - `Contents`：**Read and write**（用于在网页里直接保存 `config.json`）
     - `Actions`：**Read and write**（选填，用于网页里点「立即扫描一次 / 发送测试邮件」）
3. 复制生成的 `github_pat_...` token。
4. 打开你的控制面板网页 → 点右上角 **「连接 GitHub」** → 粘贴 Token → **「连接并同步」**。
   - Token **只保存在你当前浏览器本地**，不会上传到任何第三方，也不会写进仓库。
5. 以后你只需要在网页上**打开开关、点选营地、改日期 → 点「保存到 GitHub」**，后台就会自动按新条件监控！

---

## 本地测试命令（可选）

```bash
# 运行单元测试
python3 -m unittest discover -s tests -v

# 试跑一次但不发邮件、不改状态
python3 monitor.py --dry-run
```

## 常见问题

- **为什么定时任务不是精准每 10 分钟整？**  
  GitHub Actions 免费计划在高负载时会有几分钟调度延迟，属正常现象。适合日常捡漏别人退订的营位。
- **优胜美地放票日（每月 15 日美西 7:00 AM）能用这个抢吗？**  
  放票日往往几秒钟就没了，定时扫描间隔赶不上；放票日建议定闹钟提前登录官网手动抢，之后再用 CampWatch 蹲退订捡漏。
- **会不会 60 天后自动停掉？**  
  不会，每次扫描后自动更新 `state/last_run.json` 可保持仓库活跃。如果长时间不想用，只需在网页上关闭任务开关即可。
- **如果 Recreation.gov 偶尔返回 403 / 429？**  
  脚本已内置礼貌间隔与退避重试，异常信息会显示在控制面板的「运行与设置」页中。

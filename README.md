# <img src="web/icon.svg" width="48" align="center" alt=""> 随机饭店

站在街上不知道吃什么的时候用的小工具：按你的位置找附近的饭店，筛一遍，随机抽一家，说清为什么是它。

Random Restaurant finds places to eat near you, draws one at random and says why. It runs on your own computer, with your own map keys and your own AI. Docs are in Chinese.

[快速试抽](#十分钟抽出第一家) · [网页版](#网页) · [地图钥匙](#换成真的店两把地图钥匙) · [设置](#设置) · [四种 AI](#ai四种用法默认关着) 与 [MCP](#三让你自己的-ai-通过-mcp-来调) · [隐私](#你的资料去了哪儿)与[限制](#哪些没有真的验证过)

- 程序跑在你自己的电脑上，用你自己的地图钥匙、你自己的 AI。没有账号，没有服务器。
- 三个入口，背后是同一套抽签：**命令行**、**网页**（电脑和手机都能用）、**MCP**（让 Claude Code、Codex 这类 AI 来调它）。
- 找店：坐标在中国大陆用高德，其余用 Google。这样分只是为了挑用哪家地图。
- 一句话的分工：**随机交给程序，判断交给 AI。** 不用 AI 也能抽，理由由程序照资料写。

## 十分钟抽出第一家

要 Node 22.18 或更新（`node -v` 看一下）。不用装别的，不用钥匙。

```sh
git clone https://github.com/Flora-Alex/random-restaurant-app.git
cd random-restaurant-app
node src/cli.ts pick
```

没配钥匙时，抽的是仓库里编的样例店，名字一看就是编的。每次抽到的不一样，大概是这个样子：

```text
注意：这次用的是编的样例数据，不是真的店
注意：还没配地图的钥匙，所以没按你的位置找；配了钥匙才是你附近的店

就去这家：梦里没有的本帮菜
  本帮菜，150 米，人均 110 元，评分 4.4，营业到 14:00

为什么是它
  - 评分 4.4
  - 离你 150 米，走路约 3 分钟
  - 特色：红烧肉、油爆虾

备选
  - 并不存在的披萨：西餐，740 米，人均 92 元，评分 4.1，营业到 22:00
  - 假装很辣火锅：火锅店，320 米，人均 118 元，评分 4.6，营业到 02:00

找到 29 家，筛完剩 19 家，抽了 6 家细看，种子 1
```

店名下面还会有一行“小红书：……”，是在手机上点了能跳到小红书搜这家店的链接。

看到 `ERR_UNKNOWN_FILE_EXTENSION ".ts"` 这样的英文报错，是 Node 太旧了。

`node src/cli.ts` 不带参数会列出所有子命令和参数。常用的几条：

```sh
node src/cli.ts pick --address 上海人民广场 --budget 100 --avoid 火锅,烧烤
node src/cli.ts nearby --lat 31.2304 --lng 121.4737
node src/cli.ts where --address 上海人民广场
node src/cli.ts status
```

- `pick`：抽一家。
- `nearby`：只列出合适的店，不抽。
- `where`：这个地址查到的是哪里、会用哪家地图。
- `status`：哪家地图能用、AI 开没开。

觉得找来的店不在你附近，先用 `where` 看一眼。它收一段地址，或者一对 `--lat`、`--lng`，告诉你三件事：地址查到的是哪个地方、坐标算中国大陆还是其余、会用高德还是 Google。它不找店。查地址要用地图钥匙；一把都没配的时候，地址不会真的去查，出来的是样例的中心点，来源也只写“编的样例”。

三个入口在 `package.json` 里也各有一个短名字，效果一样：

| 短的 | 等于 |
|---|---|
| `npm run fandian -- pick --budget 100` | `node src/cli.ts pick --budget 100`（参数前面要多写一个 `--`） |
| `npm run serve` | `node src/server.ts` |
| `npm run mcp` | `node src/mcp.ts` |

命令行不会自己定位。没配钥匙时不给位置也能抽（用的是样例）；配了钥匙以后，要用 `--lat`、`--lng` 或者 `--address` 告诉它你在哪。

## 网页

先起后台，让它一直开着：

```sh
node src/server.ts
```

再另开一个终端窗口，打出一条带令牌的网址：

```sh
node src/cli.ts link --base http://127.0.0.1:8787
```

把打出来的网址贴进浏览器。页面上有一只饭碗和一个“抽一家”的按钮；窗口宽的时候左边是条件、右边是抽出来的店，窄的时候是手机的样子。

- 后台默认只听本机（`127.0.0.1`），别的电脑连不进来。8787 被别的程序占了，就换一个：`RR_PORT=18787 node src/server.ts`，`link` 的 `--base` 里的数字跟着换。
- `/api/` 开头的那几个地址只给自带的网页用，请求头里要带令牌。
- 那条网址里带着令牌，谁拿到谁就能用你的后台，不要发给别人。
- 想在手机上用，见 [docs/上手.md](docs/上手.md)：用 Tailscale 把手机和家里的电脑连成一个只有你自己进得来的小网络。

## 换成真的店：两把地图钥匙

两家各管一边，只办一家也能用。钥匙要你自己去办，办法和每一步看到什么算对，写在 [docs/上手.md](docs/上手.md)。

| | 管哪儿 | 钥匙写在 |
|---|---|---|
| 高德开放平台（Web 服务） | 中国大陆 | 设置文件的 `amap_key`，或环境变量 `AMAP_KEY` |
| Google Places API (New) | 其余地方 | 设置文件的 `google_maps_key`，或环境变量 `GOOGLE_MAPS_KEY` |

**用之前请自己看一遍两家的条款，用不用、怎么用由你定。** 下面是写这个程序时查到的几条（2026-12-29、30 看的官方页面，会变，以官方为准）：

- 高德：个人开发者的免费额度是给“个人研究学习目的”用的，别的目的要另办许可（[服务协议](https://lbs.amap.com/pages/terms/) 3.1）。开发者或服务器在中国大陆以外的，协议要求先书面通知它（14.1）。
- Google：周边搜索按用到的字段分档收费，带评分的那一档每月有 1,000 次免费，之后按次收钱（[价格表](https://developers.google.com/maps/billing-and-pricing/pricing)）。有一种不用绑卡的[试用钥匙](https://developers.google.com/maps/demo-key)，它的条款只许评估和测试。
- **Google 的条款没有许可把它普通接口拿到的资料交给大模型**：它的[条款](https://cloud.google.com/maps-platform/terms)不许依据地图内容另创内容，[服务专项条款](https://cloud.google.com/maps-platform/terms/maps-service-terms)只对它专门给 AI 用的那套工具开了口子。所以这个程序默认**不把 Google 找来的店交给 AI**：内置的 AI 不看它们；通过 MCP 出去时，这些店只留编号、距离和地图链接。要改，见下面的 `ai_sees_google`。
- 两家都不许把资料存下来另作他用：高德的[服务协议](https://lbs.amap.com/pages/terms/)不许未经许可存储、缓存；Google 的[条款](https://cloud.google.com/maps-platform/terms)只许长期保存地点的编号。这个程序不存：店名、评分、地址只在这一次运行的内存里，不写进任何文件。唯一落盘的是“小本子”，只记最近抽到过的店的编号和时间，好让同一家别老被抽中。

## 设置

设置文件是 `~/.random-restaurant/config.json`。头一次建，照 [example.config.json](example.config.json) 抄一份过去：

```sh
mkdir -p ~/.random-restaurant
cp -n example.config.json ~/.random-restaurant/config.json
chmod 600 ~/.random-restaurant/config.json
```

`cp` 的 `-n` 是已经有了就不盖。`chmod 600` 是只许你自己读写，因为里面要放钥匙。

**已经有这个文件了就别抄，直接打开往里加。** 起过服务或者跑过 `link` 的话，里面有一行 `api_token`，是网页的令牌，盖掉了网页就要重新连。

改了不用重起，下一次就算数（令牌除外，换令牌要重起服务）。

| 设置文件里 | 环境变量 | 是什么 | 不写的时候 |
|---|---|---|---|
| `amap_key` | `AMAP_KEY` | 高德的钥匙 | 没有 |
| `google_maps_key` | `GOOGLE_MAPS_KEY` | Google 的钥匙 | 没有 |
| `ai` | `RR_AI` | 用哪种 AI：`off`、`local`、`anthropic`、`openai`、`claude-code` | `off` |
| `ai_timeout_s` | | 一次最多等 AI 几秒，1 到 120 的整数 | `local` 60，别的 45 |
| `ai_sees_google` | | Google 找来的店给不给 AI，`true` 或 `false` | `false` |
| `local_ai_model`、`local_ai_url` | | `local` 用的型号和地址 | 型号必须写；地址是 `http://127.0.0.1:11434` |
| `anthropic_api_key` | | `anthropic` 用的钥匙 | 必须写 |
| `ai_model` | | `anthropic` 和 `claude-code` 用的型号 | `claude-sonnet-5-6` |
| `openai_base_url`、`openai_model`、`openai_api_key` | | `openai` 用的地址、型号、钥匙 | 地址和型号必须写 |
| `openai_json` | | `openai` 怎么要它只回 JSON：`object`、`schema`、`none` | `object` |
| `api_token` | | 网页用的令牌，起服务或 `link` 时自动生成 | 自动生成 |
| | `RR_AI_MODEL` | 只给 `claude-code` 换型号，盖过 `ai_model` | 照 `ai_model` |
| | `RR_AI_COMMAND` | `claude-code` 去运行哪条命令。`claude` 不在默认的位置，或者查问题时想换成假的 AI，才用得上 | `claude` |
| | `RR_HOST`、`RR_PORT` | 后台听哪里 | `127.0.0.1`、`8787` |
| | `RR_HOME` | 放设置和小本子的文件夹 | `~/.random-restaurant` |

- 两处都写了时用环境变量的。AI 的钥匙只认设置文件，不看环境变量。
- `ai` 这几项写了不认识的值，程序不会猜：它不干活，告诉你哪一项写错了、该写成什么。项的名字打错了它也会说（`node src/cli.ts status` 看得到）。
- 钥匙和令牌不会出现在任何输出里。

## AI：四种用法，默认关着

不写 `ai` 就是不用 AI：抽签照常，理由由程序照评分、距离、预算写。开了 AI，它会看抽出来的几家的资料，再说说它怎么看；AI 出了任何岔子，店照样抽得出来，前面会多一行说为什么没用上。

**设置里开了 AI 以后：网页上直接就用；命令行要加 `--ai` 才用**，比如 `node src/cli.ts pick --ai --want '想吃点热乎的'`。

### 一、跑在你电脑上的模型（`local`）

资料不出你的电脑，不花钱。用的是 [Ollama](https://ollama.com/download)（macOS 14 以上）。

```sh
ollama pull qwen3.5:9b
```

```json
{ "ai": "local", "local_ai_model": "qwen3.5:9b" }
```

16 GB 内存的电脑可以先试上面这一档（下载约 7 GB），嫌慢换小的。头一次要先把模型读进内存，会慢；老是等不到，把 `ai_timeout_s` 调大。

### 二、自己的 API 钥匙

**Claude（`anthropic`）**：用 Anthropic 官方的开发包直接调它的接口。这是整个项目唯一的依赖，只有用这一种才要装：

```sh
npm install
```

```json
{ "ai": "anthropic", "anthropic_api_key": "你的钥匙" }
```

钥匙在 [Claude Console](https://platform.claude.com/) 办，按量付费，和 Claude 的订阅是两本账。**钥匙只写在设置文件里，不要写进环境变量**：同一台电脑上的 Claude Code 一看到 `ANTHROPIC_API_KEY`，也会改用它、按量扣钱（[官方的凭据先后顺序](https://code.claude.com/docs/en/authentication)）。请求里带着接口的一个保险（`fallbacks`）：它的安全检查误拦时会自动换一个型号再答，那一次按换过去的型号收钱。

**通用的（`openai`）**：凡是认 OpenAI 那种对话接口格式的都能接，不装任何东西。

```json
{
  "ai": "openai",
  "openai_base_url": "https://api.deepseek.com",
  "openai_model": "型号",
  "openai_api_key": "你的钥匙"
}
```

| 服务 | `openai_base_url`（2026-12-30 各家文档里写的，以它们的文档为准） |
|---|---|
| OpenAI | `https://api.openai.com/v1` |
| DeepSeek | `https://api.deepseek.com` |
| Kimi（月之暗面） | `https://api.moonshot.cn/v1` |
| 阿里云百炼（通义） | 按地域和工作空间不同，见[它的文档](https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions) |
| Ollama（本机） | `http://localhost:11434/v1`，不用钥匙 |
| LM Studio（本机） | `http://localhost:1234/v1`，默认不用钥匙 |

- 地址后面会自动接一次 `/chat/completions`，不会替你补 `/v1`。
- 各家对“只回 JSON”认的写法不一样，用 `openai_json` 选：不写是 `object`，最多家认；对面报错说不认 `response_format` 时，换成 `schema` 或 `none`。LM Studio 的文档只写了 `schema`。
- 默认就会先“想”一阵的型号，45 秒可能不够，把 `ai_timeout_s` 调大，或者换快的型号。

### 三、让你自己的 AI 通过 MCP 来调

这一种不用配上面的 `ai`：你在 Claude Code、Codex 或别的支持 MCP 的客户端里问“附近吃什么”，它来调这个程序找店、抽签，再由它自己讲给你听。

```sh
claude mcp add --scope user --transport stdio random-restaurant -- node "$(pwd)/src/mcp.ts"
codex mcp add random-restaurant -- node "$(pwd)/src/mcp.ts"
```

别的客户端，照它的办法加这一段（路径写完整的）：

```json
{ "mcpServers": { "random-restaurant": { "command": "node", "args": ["/完整路径/random-restaurant-app/src/mcp.ts"] } } }
```

- 接到客户端里要像上面这样直接写 `node`，别写 `npm run mcp`：它要在项目文件夹里跑才认得，有的版本的 npm 还会先多打几行字，客户端读不懂。
- 桌面上的客户端常常找不到用版本管理工具装的 `node`，那就把 `node` 也写成完整路径（`which node` 看）。
- 地图的钥匙写进设置文件，别指望客户端把环境变量带过来。改完要重开客户端。
- 三个工具：`recommend_restaurant`（抽一家）、`list_nearby_restaurants`（列出附近合适的）、`service_status`（现在用的是不是真的地图）。
- 通过 MCP 用的时候，对面的客户端会照它自己的规矩把对话连同工具的结果存在本机，这个程序管不了。

### 四、你电脑上登录着的 Claude Code（`claude-code`）

```json
{ "ai": "claude-code" }
```

后台会去运行你电脑上的 `claude` 命令，用的是**你自己登录着的那个账号**，只适合给自己用。型号用 `ai_model`，临时想换一个就用环境变量 `RR_AI_MODEL`。Anthropic 的[说明](https://code.claude.com/docs/en/legal-and-compliance)写的是：做给别人用的产品和服务应该走 API 钥匙，不许把别人的请求经订阅的登录转过去。所以这一种默认关着，也不要拿它给别人提供服务。

## 你的资料去了哪儿

- **你的位置**：发给找店的那一家地图平台（高德或 Google）。用地址而不是定位时，地址也发给它去查坐标。
- **店的资料和你写的“想吃什么”**：开了 AI 才会发，发给你选的那一种。`local` 不出你的电脑。喂给 AI 的东西里没有你的坐标和地址。
- **存在你电脑上的**：设置文件（钥匙、令牌，只有你自己能读写）和小本子（最近抽到过的店的编号和时间）。没有访问记录。
- 这个程序自己不往任何别的地方发东西。

## 在哪些系统上做的

在 macOS 上做的、试的。Linux 应该能用。Windows 没试过，`claude-code` 那一种和文档里的几条命令多半要改。

## 哪些没有真的验证过

写在这里，免得你以为都试过：

- 高德：拿真钥匙连过，找店、评分、人均、营业时间都对。只试过一个城市。
- Google：没有拿真钥匙连过，只照官方文档和编的数据核对过。
- 内置的几种 AI 里，只有 `claude-code` 接过真的。`local`、`anthropic`、`openai` 都只拿假的对面把这一头跑通过，没有连过真的 Ollama、真的接口。
- 手机上的网页没有在真手机上看过。

碰到对不上的，欢迎到问题页说一声。

## 想改代码

- 没有成套的测试，也不用打包：Node 22 直接跑 TypeScript。改完跑一下这条，用的是样例，种子和时间都定住了，定下来的应该还是“梦里没有的本帮菜”：

  ```sh
  node src/cli.ts pick --seed 1 --now 2026-12-29T12:10:00+08:00 --source sample
  ```

- 不想花额度，也能把“让 AI 看资料”这一步跑一遍，用仓库里那个假的 AI：

  ```sh
  RR_AI=claude-code RR_AI_COMMAND="node samples/fake-ai.mjs" node src/cli.ts pick --ai --source sample
  ```

- 查问题用的两个子命令都不联网：`request` 只看会发什么请求，`parse` 把一份存好的返回读成店的列表。
- `samples/` 里的店全是编的。请不要把真的店的资料放进仓库。
- `package.json` 里的 `"private": true` 只是防止误发到 npm，和仓库公不公开没关系。

| 文件 | 干什么 |
|---|---|
| `src/cli.ts`、`src/server.ts`、`src/mcp.ts` | 三个入口：命令行、给网页用的后台、MCP |
| `src/engine/` | 筛、底分、加权随机、一次推荐的整个流程 |
| `src/sources/` | 找店的来源：高德、Google、编的样例 |
| `src/ai/` | 几种 AI 各怎么问，共用的提示和读回话 |
| `src/hours.ts`、`src/geo.ts`、`src/meal.ts` | 营业时间、坐标、是不是正餐 |
| `web/` | 网页（Vue 3，不打包） |

## 许可

[MIT](LICENSE)。`web/vendor/` 里的 Vue 是别人的，照它自己的许可（也是 MIT，许可文件在那个文件夹里）。

## 报问题

到 [GitHub 的问题页](https://github.com/Flora-Alex/random-restaurant-app/issues)，写上：跑的命令、屏幕上的原话、`node -v`、什么系统。

**不要贴钥匙、令牌、那条带 `#token=` 的网址；不想让人知道的坐标也别贴。**

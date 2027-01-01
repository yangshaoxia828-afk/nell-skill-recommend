# 中文来源实测记录

> 记录时间：2027-01-01　·　全部用用户本机 `curl` / `fetch` 实测，不是文档抄的。
> 结论：**中文需求的主路径是「GitHub 仓库搜索 + 中文命名仓库」，社区文章/视频只作线索。**

## 为什么不是「微信公众号」

公众号本身不是可安装的 skill 生态——中文 skill 绝大多数发布在 GitHub（仓库名/说明是中文）。
所以中文需求走的是：**中文关键词 → GitHub 仓库搜索 → 从仓库里的 SKILL.md 解析出真实 skill slug → 送五家审计 → 进 TOP10 排名**。
社区文章 / 视频（公众号文章、B站视频）作为**线索**列出：它们指向工具，但不一定指向可审计的 skill 仓库，所以不参与评分。

## 已接入（实测可用）

| 源 | 端点 | 实测结果 | 在管线里的位置 |
|---|---|---|---|
| GitHub 仓库搜索 | `https://api.github.com/search/repositories?q=<中文关键词>&sort=stars` | 200；「公众号 排版」命中 1133 个仓库、「小红书 笔记」命中 959 个 | **API 层**：命中的仓库再用 `git/trees` 解析 SKILL.md → slug → 进审计与排名 |
| CSDN 文章搜索 | `https://so.csdn.net/api/v3/search?q=<kw>&t=all` | 200；`result_vos` 30 条，字段 title/url/description/author/view_num | 中文社区线索 |
| B站视频搜索 | `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=<kw>` | **必须先带 buvid3 cookie**（先 GET `https://www.bilibili.com/` 取 cookie），否则 412；带 cookie 200 / 20 条 | 中文社区线索 |
| 少数派 RSS | `https://sspai.com/feed` | 200，10 条 | 中文社区线索（关键词过滤后常为空） |
| HelloGitHub RSS | `https://hellogithub.com/rss` | 200，40 条 | 同上 |
| 阮一峰周刊 Atom | `https://www.ruanyifeng.com/blog/atom.xml` | 200，3 条 | 同上 |

### 中文源只在含中文的关键词组启用

`hasCJK(组名或补充词)` 为真才跑 GitHub 仓库搜索与中文社区；**英文需求零额外请求、零额外 GitHub 配额**。

### GitHub 调用预算

GitHub 未认证只有 60 次/小时，口碑层还要用。所以中文增强每次运行有独立预算（`GH_CN_BUDGET = 20`）：
仓库搜索 1 次 + 每个仓库 1 次目录树解析；预算用完就在日志里如实写「本次 GitHub 调用预算用尽，中文仓库搜索跳过」，不静默失败。

### 中文源命中条目的口径

- **能解析出仓库的**（`repo` + `slug`）→ 和普通条目一样送五家审计 + 口碑 → **进 TOP10 排名**；
- **只有文章/视频的** → 进「中文社区线索」折叠块（标题 / 来源 / 作者 / 播放量 / 链接）→ **不参与评分**，页面上写明原因。

## 拿不到的（实测结论，如实记录）

| 源 | 端点 | 实测 | 原因 |
|---|---|---|---|
| 搜狗微信搜索 | `https://weixin.sogou.com/weixin?type=2&query=<kw>` | HTTP 200 但 **响应体 0 字节** | 反爬：返回空壳，需要验证码/cookie 才有内容 |
| 知乎搜索 | `https://www.zhihu.com/api/v4/search_v3?t=general&q=<kw>` | **403** `请求参数异常，请升级客户端后重试` | 需要登录态 / 客户端签名 |
| V2EX 热帖 | `https://www.v2ex.com/api/topics/hot.json` | **连接失败（http=000）** | 当前网络不可达；且该接口只有热帖列表，没有关键词搜索 |
| Gitee 搜索 | `https://gitee.com/api/v5/search/repositories?q=<kw>` | **403** | 需要鉴权 |
| 今日热榜 | `https://tophub.today/` | 200，1.2 MB HTML | 是各站**文章**热榜（含微信热榜），跟 skill 无关；页面结构要单独解析，价值低，未接入 |
| 掘金搜索 | `https://api.juejin.cn/search/query` | **404** | 路径不对，真实接口需要签名参数 |

> 公众号内容的正规入口（搜狗微信 / 微信指数 / 新榜）都要登录或付费，本流程不登录、不付费，所以**拿不到就是拿不到**，不绕路、不假装有。

## 网页搜索兜底（`--extra-candidates`）

上面这些源覆盖不到的长尾需求（某个具体中文工具、某个公众号提到的仓库），用网页搜索兜底：

```bash
node scripts/skill-scan.mjs --kw-file keywords.json --extra-candidates 网页搜索候选.json --audit ...
```

候选文件格式（JSON 数组或 `{candidates:[...]}`）：

```json
[
  { "name": "md2wechat", "repo": "geekjourneyx/md2wechat-skill", "desc": "Markdown 转微信公众号 HTML", "source": "网页搜索" },
  { "name": "某个只有链接的工具", "url": "https://example.com/tool", "desc": "只有链接、定位不到仓库" }
]
```

- 给到 `repo`（或能从 `url` 里解析出 GitHub 仓库）→ 解析真实 slug → **进审计与排名**，和普通条目一样；
- 定位不到仓库 → 只作线索列出，**不参与评分**。

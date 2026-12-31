# 数据源发现（独立步骤，一周一次，不是每次都跑）

> 日常检索只读**已登记的数据源清单**，不跑发现。
> 什么时候跑：距上次发现超过 7 天（`--sources-check` 会提示），或用户明确要求看看有没有新源。

## 流程

1. 读 `references/discovery-prompts.md`，按三类提示词调用 `web_search`；
2. 把找到的候选站**追加**进 `references/source-candidates.json`（累积清单，格式见 `references/discovery-prompts.md`；已有 19 个站，别重写整份，只追加新站）；
3. 登记 + 探活（脚本负责，不联网搜索）：

```bash
node scripts/skill-scan.mjs --sources references/source-candidates.json --sources-doc references/registry-snapshot.md
```

4. 看清单：哪些站可达、哪些只是「已发现未接」。**接一个新源要写适配器**（脚本里 `SOURCES` 的一个函数），不是配置能解决的；
5. 只看状态、不重跑：`node scripts/skill-scan.mjs --sources-check`；
6. 处理失效的源（清单不能只增不减）：`--sources-prune` 看建议（连续 2 轮失败标「疑似失效」、3 轮标「建议移除」、时好时坏标「不稳定」），`--sources-drop "<源名>"` 移除（同时删 registry 与候选清单，不会复活）。脚本只给建议，删除永远是显式动作。

## 三份配套文件的区别（别搞混）

| 文件 | 性质 | 谁维护 |
|---|---|---|
| `references/data-sources.md` | **站点全景**（还有哪些站、每一类干什么） | 手写整理 |
| `references/source-candidates.json` | **累积候选清单**（新站追加进去） | 手写追加，脚本逐个探活 |
| `references/registry-snapshot.md` | **当前登记快照** | 脚本每次 `--sources-doc` 重新生成 |

## 自动探测与自动判定

`--sources` 不只探活声明的端点，还会自动做两件事，结论因此不必手工维护：

1. **常见公开入口探测**：`/llms.txt`、`/openapi.json`、`/.well-known/api-catalog`、`/api/skills`、`/api/v1/skills`、`/api/search`、`/api`；
2. **顺着 llms.txt 挖接口**：读站点自己的结构说明，把里面提到的数据地址（`.json` / `.csv` / `/api/…` / `/data/…` 等）也抓一遍。

然后按实测结果派生「未接入原因 / 简单接入方案 / 难度」：

- 探到可用 JSON 数据集 → 难度「简单」，直接写适配器即可；
- 只探到页面/文档 → 难度「中等」，需要自己判断能不能解析；
- 完全不可达 → 难度「难」，先解决可达性。

每个未接源**为什么没接、怎么接**，写在脚本的 `UNCONNECTED_NOTES` 常量里，页面「为什么还没接」折叠块与 `references/unconnected-sources.md` 同源。

## 结果页上的位置

已接入的源（12 个）与已发现但还没写适配器的源，都列在结果页的「数据源清单」区块里；后者标「已发现未接」，并写明**未接入原因**与**简单接入方案**。

站点全景（还有哪些站、每一类干什么）在 `references/data-sources.md`；要手工审某一个 skill 时看 `references/security-audit.md`。

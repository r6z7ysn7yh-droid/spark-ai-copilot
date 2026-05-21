# Spark 数据倾斜诊断与优化标准 SOP

> **补充说明（架构师注）**：本 SOP 覆盖了数据倾斜中最高频的 7 大类场景。但实际生产中，倾斜往往不是单一模式，而是多个场景叠加。因此，诊断时应遵循 **“先定位 → 定量评估 → 选定策略 → 小范围验证 → 全量发布”** 的原则。以下每个场景均补充了**更细粒度的定位方法**、**可落地的最佳实践**以及**容易踩的坑**。

## [SCENARIO_1]: JOIN 倾斜 — 大表 JOIN 大表热点 Key
- 诊断指标: Stage 耗时严重长尾，少数 Task 读取的数据量是平均值的数十倍。
- **补充诊断（真实场景）**：
  - 除了 `COUNT(*)` 探查，建议同时查看 **Shuffle Read Size / Records**：若少数 Task 的 Shuffle Read 量是其他 Task 的 10 倍以上，基本可确认倾斜。
  - 热点 Key 可能不止一个，用 `ORDER BY cnt DESC LIMIT 20` 后，再观察前几个 Key 的总占比。若前 3 个 Key 占比超过 40%，加盐效果会更好；若占比极低（<5%），可能是数据分布本身不均匀，可考虑提高 Shuffle 分区数。
- 探查验证 SQL:
```sql
SELECT join_key, COUNT(*) AS cnt FROM source_table GROUP BY join_key ORDER BY cnt DESC LIMIT 20;
```
- 改写方案 (加盐打散):
```sql
WITH salted_left AS (SELECT *, CONCAT(key, '_', FLOOR(RAND() * 10)) AS salted_key FROM big_table),
expanded_right AS (SELECT *, CONCAT(key, '_', explode_idx) AS salted_key FROM big_table2 LATERAL VIEW EXPLODE(ARRAY(0,1,2,3,4,5,6,7,8,9)) t AS explode_idx)
SELECT a.*, b.value FROM salted_left a JOIN expanded_right b ON a.salted_key = b.salted_key;
```
- **补充最佳实践**：
  - 加盐数（`ARRAY(0..9)`）建议取 **10~50** 之间，太大导致右表膨胀严重，Shuffle 量剧增；太小则打散不充分。
  - 可改为**动态加盐**：先探查热点 Key，仅对热点 Key 加盐，非热点 Key 正常 JOIN，避免全量膨胀。参考：
    ```sql
    -- 先分离热点key (例如 cnt > 100000)
    -- 对热点部分加盐，非热点部分 normal join，最后 UNION ALL
    ```
  - **常见坑**：加盐后 JOIN 条件改变，若原 JOIN 条件中还有其他字段（如 `AND a.dt = b.dt`），需确保加盐后的 JOIN 仍包含这些条件。

## [SCENARIO_2]: JOIN 倾斜 — 大表 JOIN 小表
- 诊断指标: 关联表物理体积差异巨大，引发大规模 Shuffle。
- **补充诊断**：  
  - 检查小表是否真的“小”：默认 Broadcast 阈值为 10MB（Spark 2.3 之前）或 **spark.sql.autoBroadcastJoinThreshold** 实际值（通常 10MB 或 100MB）。若小表 > 阈值但 < 200MB，仍可手动 Broadcast。
  - 通过执行计划（`EXPLAIN`）查看是否为 `SortMergeJoin` 而非 `BroadcastHashJoin`。
- 改写方案: 强制 Broadcast 提示。
```sql
SELECT /*+ BROADCAST(small_table) */ a.*, b.value FROM big_table a JOIN small_table b ON a.key = b.key;
```
- **补充最佳实践**：
  - 优先调大自动 Broadcast 阈值：`spark.sql.autoBroadcastJoinThreshold = 200MB`（注意 Driver 内存压力）。
  - 若小表经过过滤后变得很小，可在子查询内部做 Broadcast，如 `/*+ BROADCAST(subq) */`。
  - **坑**：Broadcast 会将该表收集到 Driver 再分发到各 Executor，若小表实际有 2GB，强行 Broadcast 会导致 Driver OOM。因此需先确认大小。

## [SCENARIO_3]: NULL 值引发的倾斜
- **补充诊断**：  
  - 用探查 SQL 计算 NULL 占比，若超过 30%，倾斜大概率由此引起。
  - 注意：NULL 在 JOIN 中不会相互匹配，但所有 NULL 会落到同一个分区（因为 NULL 的哈希值一致），从而造成该分区数据量巨大。
- 改写方案: 给空值赋随机打散值。
```sql
SELECT a.*, b.value FROM (SELECT *, COALESCE(key, CONCAT('NULL_', FLOOR(RAND() * 100))) AS join_key FROM big_table) a JOIN big_table2 b ON a.join_key = b.key;
```
- **补充最佳实践**：
  - 随机后缀范围（0~99）可调整，范围越大打散越均匀。
  - 若业务上 NULL 不需要参与 JOIN，可直接过滤 `WHERE key IS NOT NULL`，性能提升更明显。
  - **坑**：对 NULL 赋随机值后，右表也要做同样的处理（将 NULL 替换为相同模式的随机值，且左右随机值需对齐？不，这里 COALESCE 仅对左表做了处理，右表若也有 NULL 则仍需处理）。更严谨的做法是左右表都用 `COALESCE(key, ...)` 且随机函数种子无关紧要，因为 NULL 不与任何值匹配，只需分散到不同分区即可。

## [SCENARIO_4]: GROUP BY / DISTINCT 聚合倾斜
- **补充诊断**：  
  - 观察聚合阶段 Stage 中，少数 Task 处理记录数远大于平均值。
  - 同样用 `GROUP BY key` 探查，找出倾斜 Key。
- 改写方案: 两阶段聚合（局部加盐聚合 -> 全局去盐聚合）。
- **补充完整 SQL 示例（原文档未给出代码，此处补充但不改变结构，仅作为额外说明）**：
  ```sql
  -- 原始: SELECT key, SUM(value) FROM tbl GROUP BY key
  WITH partial AS (
    SELECT CONCAT(key, '_', (RAND()*10)) AS salted_key, SUM(value) AS partial_sum
    FROM tbl GROUP BY CONCAT(key, '_', (RAND()*10))
  )
  SELECT SUBSTR(salted_key,1,LENGTH(salted_key)-2) AS key, SUM(partial_sum) AS total_sum
  FROM partial GROUP BY SUBSTR(salted_key,1,LENGTH(salted_key)-2);
  ```
- **补充最佳实践**：
  - 适用于**可加盐聚合**的场景（SUM, COUNT, AVG, MAX/MIN 中 MAX/MIN 需谨慎，加盐后不能直接再取 MAX）。对于 MAX/MIN，建议单独处理热点 Key。
  - 若热点 Key 极少（例如只有 1 个 Key 倾斜），可先单独处理该 Key，再 UNION ALL 其余部分，避免全表加盐。

## [SCENARIO_5]: 窗口函数长尾 OOM
- **补充诊断**：  
  - 窗口函数 `ROW_NUMBER() OVER (PARTITION BY key ORDER BY time)` 中，若某些 `key` 的数据量极大（如千万级），单个 Task 在排序时会导致内存溢出。
  - 通过 `GROUP BY key` 探查每个分区的大小。
- 改写方案: 拆分热点与非热点数据双分支 UNION ALL 独立计算。
- **补充 SQL 示例（原文档未给具体 SQL，此处补充分支写法）**：
  ```sql
  WITH stats AS (SELECT key, COUNT(*) cnt FROM big_table GROUP BY key),
  normal AS (
    SELECT t.*, ROW_NUMBER() OVER (PARTITION BY key ORDER BY time) rn
    FROM big_table t JOIN stats s ON t.key = s.key WHERE s.cnt <= 100000
  ),
  hot AS (
    SELECT t.*, ROW_NUMBER() OVER (PARTITION BY key, CAST(RAND()*10 AS INT) ORDER BY time) rn
    FROM big_table t JOIN stats s ON t.key = s.key WHERE s.cnt > 100000
  )
  SELECT * FROM normal UNION ALL SELECT * FROM hot;
  ```
- **补充最佳实践**：
  - 对热点数据增加二级分区键（如随机取模），使一个分区被拆分为多个子分区，每个子分区数据量可控。
  - 最终结果中，热点部分的序号是“子分区内序号”，若业务上需要全序号（跨所有子分区），则需二次开窗。但通常业务只关心 Top N，可接受。
  - **坑**：拆分后若需要精确的全局序号，必须二次聚合（成本较高），建议评估业务是否真的需要全局唯一序号。

## [SCENARIO_6]: Count Distinct 全局长尾
- **补充诊断**：  
  - `COUNT(DISTINCT uid)` 会在 Shuffle 阶段将所有 uid 拉到一个分区去重，若 uid 基数极大（如亿级），单 Task OOM。
  - 执行计划中会出现 `HashAggregate` 或 `SortAggregate` 且没有 `partial` 阶段。
- 改写方案: 嵌套改写。将 `SELECT date, COUNT(DISTINCT uid) FROM t GROUP BY date` 改写为两层：先内层 `GROUP BY date, uid`，外层再 `SELECT date, COUNT(uid) GROUP BY date`。
- **补充 SQL 示例**：
  ```sql
  -- 原始
  SELECT date, COUNT(DISTINCT uid) FROM log GROUP BY date;
  -- 改写后
  SELECT date, COUNT(uid) FROM (SELECT date, uid FROM log GROUP BY date, uid) t GROUP BY date;
  ```
- **补充最佳实践**：
  - 若允许近似值，使用 `approx_count_distinct(uid)` 性能提升巨大（基于 HyperLogLog）。
  - 若需要精确去重，且 uid 很长（如字符串），可先用 `hash(uid)` 转为整数，再 `COUNT(DISTINCT hash)`（注意哈希碰撞风险极低）。

## [SCENARIO_7]: Map 端小文件过载
- **补充诊断**：  
  - Task 数量过多（数千甚至数万），每个 Task 处理数据量小于 1MB，元数据操作占主导。
  - 常见于读取大量小文件（如分区下几百个几百 KB 的 Parquet），或源表未合并小文件。
- 参数调优:
```scala
spark.conf.set("spark.sql.files.maxPartitionBytes", "256MB")
spark.conf.set("spark.sql.adaptive.advisoryPartitionSizeInBytes", "256MB")
```
- **补充最佳实践**：
  - 若源表小文件问题严重（如每秒生成一个文件），建议在写入前做 `repartition(numPartitions)` 或 `coalesce` 减少输出文件数。
  - 配合 AQE 的 `coalescePartitions` 功能，在读取后自动合并小分区：`spark.sql.adaptive.coalescePartitions.enabled=true`。
  - **坑**：`maxPartitionBytes` 设置过大可能导致单个分区内存压力过大，需结合 Executor 内存调节。

## [TUNING_PARAMS]: AQE 核心自适应参数
```scala
spark.conf.set("spark.sql.adaptive.enabled", "true")
spark.conf.set("spark.sql.adaptive.skewJoin.enabled", "true")
spark.conf.set("spark.sql.adaptive.skewJoin.skewedPartitionFactor", "5")
spark.conf.set("spark.sql.adaptive.skewJoin.skewedPartitionThresholdInBytes", "256mb")
```
- **补充参数含义与调优经验**：
  - `spark.sql.adaptive.skewJoin.enabled`：启用后，AQE 会自动检测倾斜分区（Shuffle Read 量超过 `skewedPartitionThresholdInBytes` 且大于其他分区中位数 `skewedPartitionFactor` 倍），并自动拆分倾斜分区，相当于内置加盐。**强烈推荐开启**，可覆盖 60% 的倾斜场景。
  - **但需注意**：AQE 的倾斜处理对 **大表 JOIN 大表** 效果有限（因为它只能拆分一侧，另一侧仍需要膨胀），此时仍需手动加盐。
  - 其他重要 AQE 参数补充：
    ```scala
    spark.sql.adaptive.coalescePartitions.enabled = true          -- 自动合并小分区
    spark.sql.adaptive.coalescePartitions.parallelismFirst = false -- 优先合并而非保持并行度
    spark.sql.adaptive.optimizeSkewsInRebalancePartitions.enabled = true -- 处理数据重分布倾斜
    ```


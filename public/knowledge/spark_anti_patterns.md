# Spark 生产反模式清单

> 与 `spark_tuning_sop.md`、`spark_case_library.json` 配合使用。命中后诊断输出应明确拦截，并指向对应 SOP 场景。

## [ANTI_001] 核心宽表 SELECT * 全表扫描

- **场景**: OOM | JOIN_SKEW | SMALL_FILES
- **触发特征**: `SELECT *`；读取列数 > 30 且未业务必要；缺失 `WHERE dt=` 分区过滤
- **危害**: Shuffle 序列化体积暴涨，网络与 Spill 压力陡增，极易 OOM 或极端长尾
- **正确做法**: 显式列裁剪；强制分区谓词 `WHERE dt = 'yyyyMMdd'`；写入前评估列宽
- **关联 SOP**: SCENARIO_7

## [ANTI_002] 大表 CROSS JOIN 或隐式笛卡尔积

- **场景**: JOIN_SKEW | OOM
- **触发特征**: `CROSS JOIN`；多表 JOIN 缺失 `ON`；`WHERE` 仅 OR 条件导致谓词无法下推
- **危害**: 数据量指数膨胀，Task 与 Shuffle 失控，集群资源被单 Job 打满
- **正确做法**: 改写为等值 JOIN；过滤尽可能下推；`EXPLAIN COST` 检查 Join 类型
- **关联 SOP**: SCENARIO_1

## [ANTI_003] 不带分区扫描增量事实表

- **场景**: OOM | SMALL_FILES
- **触发特征**: 事实表 `dwd_*` / `ods_*` 查询无 `dt` / `hour` 分区条件
- **危害**: 全分区扫描触发数万 Task 与小文件读取，IO 与元数据开销不可控
- **正确做法**: 必须带分区键；跨天用 `dt IN (...)` 显式枚举，禁止 `dt > '20200101'` 大范围扫
- **关联 SOP**: SCENARIO_7

## [ANTI_004] 对大表强行 Broadcast

- **场景**: OOM
- **触发特征**: `/*+ BROADCAST(large_table) */`；被广播表 > 200MB 或统计信息严重低估
- **危害**: Driver 收集超大表导致 Driver OOM，Job 在 Exchange 阶段卡死
- **正确做法**: 先 `ANALYZE TABLE` 刷新统计；仅对 <200MB（可配置）表 Broadcast；否则 SortMergeJoin + 倾斜处理
- **关联 SOP**: SCENARIO_2

## [ANTI_005] 单层 COUNT(DISTINCT) 高基数去重

- **场景**: AGGREGATE_SKEW | OOM
- **触发特征**: `COUNT(DISTINCT uid)` 且 uid 基数亿级；计划中出现单分区 Exchange
- **危害**: 全局去重 Shuffle 集中到极少 Task，必 OOM 或极长尾
- **正确做法**: 两层 `GROUP BY date, uid` 再 `COUNT`；或 `approx_count_distinct`（业务允许）
- **关联 SOP**: SCENARIO_6

## [ANTI_006] JOIN 键大量 NULL 未处理

- **场景**: JOIN_SKEW
- **触发特征**: `LEFT JOIN` / `INNER JOIN` on 可空字段；探查 NULL 占比 > 20%
- **危害**: NULL 哈希到同一分区，形成超级热点 Task
- **正确做法**: 业务不需要则 `IS NOT NULL` 过滤；否则双表 `COALESCE(key, random_salt)` 打散
- **关联 SOP**: SCENARIO_3

## [ANTI_007] 仅调大 spark.executor.memory 不调 overhead

- **场景**: OOM
- **触发特征**: YARN 报 physical memory used 超限但 JVM heap OOM 不明显
- **危害**: 堆外 / Direct Memory / Netty 挤占 cgroup，容器被 YARN 直接杀掉
- **正确做法**: memory 与 memoryOverhead 联动调整，保证二者之和 < 容器上限
- **关联 SOP**: TUNING_PARAMS

## [ANTI_008] shuffle.partitions 盲目设为超大值

- **场景**: SMALL_FILES | JOIN_SKEW
- **触发特征**: `spark.sql.shuffle.partitions=10000` 且数据量 < 1TB
- **危害**: 大量空分区与小 Task，调度与 MapOutputTracker 开销压过计算
- **正确做法**: 结合数据量目标分区 128~512MB；开启 AQE 动态合并
- **关联 SOP**: SCENARIO_7

## [ANTI_009] 窗口函数对超高基数 key 直接 PARTITION BY

- **场景**: OOM
- **触发特征**: `ROW_NUMBER/RANK OVER (PARTITION BY high_cardinality_key)`；单 key 行数百万级+
- **危害**: 单 Task 排序缓冲溢出，Spill 无效后 OOM
- **正确做法**: 热点 key 拆分双分支 + 子分区键；或预聚合降维后再开窗
- **关联 SOP**: SCENARIO_5

## [ANTI_010] 写入 Job 不控制输出文件数

- **场景**: SMALL_FILES
- **触发特征**: `INSERT OVERWRITE` 后单分区目录文件数 > 1000；文件名 part-000xx 连续过万
- **危害**: 下游读 Job Task 爆炸， lineage 与元数据查询变慢
- **正确做法**: 写入前 `coalesce` / `repartition`；离线 compact 合并历史小文件
- **关联 SOP**: SCENARIO_7

## [ANTI_011] 依赖 RAND() 加盐但不固定种子导致结果漂移

- **场景**: JOIN_SKEW
- **触发特征**: `FLOOR(RAND() * N)` 用于加盐且下游要求确定性结果
- **危害**: 每次运行 JOIN 结果不一致，回归测试失败
- **正确做法**: 使用确定性 salt：`FLOOR(RAND(seed) * N)` 或 `pmod(hash(key), N)`；验收阶段锁定 seed
- **关联 SOP**: SCENARIO_1

## [ANTI_012] 关闭 AQE 后抱怨倾斜

- **场景**: JOIN_SKEW | AGGREGATE_SKEW
- **触发特征**: `spark.sql.adaptive.enabled=false` 且 Job 为 Spark 3.x
- **危害**: 丧失自动倾斜检测与 coalesce 能力，排障成本翻倍
- **正确做法**: 默认开启 AQE + skewJoin；特殊场景再逐项关闭并记录原因
- **关联 SOP**: TUNING_PARAMS

## [ANTI_013] 大表 JOIN 大表既不加盐也不开 skewJoin

- **场景**: JOIN_SKEW
- **触发特征**: 两表均 > 1TB；热点 key 已知；无 AQE 无手动 salt
- **危害**: 必现长尾，Fetch Failed 级联失败概率极高
- **正确做法**: 探查 Top Key → 热点/非热点双分支；AQE skewJoin 兜底
- **关联 SOP**: SCENARIO_1

## [ANTI_014] DISTINCT 后接 JOIN 放大倾斜

- **场景**: JOIN_SKEW
- **触发特征**: 子查询 `GROUP BY` + `COUNT(DISTINCT)` 输出作为 JOIN 驱动表
- **危害**: DISTINCT 阶段已倾斜，JOIN 阶段继承热点分布
- **正确做法**: 先修正 DISTINCT 写法（两层聚合），再评估 JOIN 加盐或 Broadcast
- **关联 SOP**: SCENARIO_6, SCENARIO_1

## [ANTI_015] 把 Spark 当批处理数据库反复全量重算

- **场景**: OOM | SMALL_FILES
- **触发特征**: 日增量表每日 `INSERT OVERWRITE` 全分区；无增量 MERGE
- **危害**: 资源浪费、小文件堆积、失败重跑成本极高
- **正确做法**: 增量 MERGE / 分区覆盖仅限当日；历史分区 compact 周期治理
- **关联 SOP**: SCENARIO_7

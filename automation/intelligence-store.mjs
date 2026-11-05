import { randomUUID, createHash } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dataDir } from "./config.mjs";
import {
  classifyLifecycle,
  detectOpportunityAlerts,
  isoDate,
  lifecycleLabels,
  mergeRankingProducts,
  replicationScore,
  scoreOpportunity,
  structureSignature,
} from "./intelligence-core.mjs";

const databaseFile = process.env.COMPETITOR_INTELLIGENCE_DB
  ? path.resolve(process.env.COMPETITOR_INTELLIGENCE_DB)
  : path.join(dataDir, "growth-intelligence.sqlite");

let database;

function db() {
  if (database) return database;
  database = new DatabaseSync(databaseFile);
  database.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  database.exec(`
    CREATE TABLE IF NOT EXISTS products (
      product_id TEXT PRIMARY KEY, title TEXT NOT NULL, market TEXT, product_url TEXT, image_url TEXT,
      category TEXT, shop TEXT, first_seen_date TEXT NOT NULL, last_seen_date TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS product_daily_snapshots (
      product_id TEXT NOT NULL, snapshot_date TEXT NOT NULL, price_usd REAL, sales REAL, total_sales REAL,
      gmv_usd REAL, best_rank INTEGER, related_videos REAL, related_creators REAL, video_views REAL,
      sources_json TEXT NOT NULL, raw_json TEXT NOT NULL, captured_at TEXT NOT NULL,
      PRIMARY KEY(product_id, snapshot_date), FOREIGN KEY(product_id) REFERENCES products(product_id)
    );
    CREATE TABLE IF NOT EXISTS ranking_snapshots (
      product_id TEXT NOT NULL, snapshot_date TEXT NOT NULL, ranking_source TEXT NOT NULL, rank INTEGER,
      price_usd REAL, sales REAL, total_sales REAL, gmv_usd REAL, related_videos REAL, related_creators REAL,
      video_views REAL, raw_json TEXT NOT NULL, captured_at TEXT NOT NULL,
      PRIMARY KEY(product_id, snapshot_date, ranking_source), FOREIGN KEY(product_id) REFERENCES products(product_id)
    );
    CREATE TABLE IF NOT EXISTS ranking_collection_batches (
      batch_id TEXT PRIMARY KEY, snapshot_date TEXT NOT NULL, captured_at TEXT NOT NULL,
      source_type TEXT NOT NULL, metadata_json TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS product_snapshot_observations (
      batch_id TEXT NOT NULL, product_id TEXT NOT NULL, snapshot_date TEXT NOT NULL,
      price_usd REAL, sales REAL, total_sales REAL, gmv_usd REAL, best_rank INTEGER,
      related_videos REAL, related_creators REAL, video_views REAL,
      sources_json TEXT NOT NULL, raw_json TEXT NOT NULL, captured_at TEXT NOT NULL,
      PRIMARY KEY(batch_id, product_id),
      FOREIGN KEY(batch_id) REFERENCES ranking_collection_batches(batch_id),
      FOREIGN KEY(product_id) REFERENCES products(product_id)
    );
    CREATE TABLE IF NOT EXISTS ranking_snapshot_observations (
      batch_id TEXT NOT NULL, product_id TEXT NOT NULL, snapshot_date TEXT NOT NULL,
      ranking_source TEXT NOT NULL, rank INTEGER, price_usd REAL, sales REAL, total_sales REAL,
      gmv_usd REAL, related_videos REAL, related_creators REAL, video_views REAL,
      raw_json TEXT NOT NULL, captured_at TEXT NOT NULL,
      PRIMARY KEY(batch_id, product_id, ranking_source),
      FOREIGN KEY(batch_id) REFERENCES ranking_collection_batches(batch_id),
      FOREIGN KEY(product_id) REFERENCES products(product_id)
    );
    CREATE INDEX IF NOT EXISTS idx_daily_date ON product_daily_snapshots(snapshot_date);
    CREATE INDEX IF NOT EXISTS idx_ranking_date_source ON ranking_snapshots(snapshot_date, ranking_source);
    CREATE INDEX IF NOT EXISTS idx_product_observation_date ON product_snapshot_observations(snapshot_date, captured_at);
    CREATE INDEX IF NOT EXISTS idx_ranking_observation_date ON ranking_snapshot_observations(snapshot_date, ranking_source, captured_at);
    CREATE TABLE IF NOT EXISTS product_detail_snapshots (
      product_id TEXT NOT NULL, snapshot_date TEXT NOT NULL, title TEXT NOT NULL, detail_url TEXT NOT NULL,
      ranking_memberships_json TEXT NOT NULL, detail_json TEXT NOT NULL, raw_text TEXT NOT NULL,
      image_url TEXT, status TEXT NOT NULL, error TEXT, captured_at TEXT NOT NULL,
      PRIMARY KEY(product_id,snapshot_date), FOREIGN KEY(product_id) REFERENCES products(product_id)
    );
    CREATE INDEX IF NOT EXISTS idx_detail_date ON product_detail_snapshots(snapshot_date);
    CREATE TABLE IF NOT EXISTS opportunity_scores (
      product_id TEXT NOT NULL, score_date TEXT NOT NULL, score INTEGER NOT NULL, lifecycle_stage TEXT NOT NULL,
      data_completeness REAL NOT NULL, reasons_json TEXT NOT NULL, components_json TEXT NOT NULL, metrics_json TEXT NOT NULL,
      created_at TEXT NOT NULL, PRIMARY KEY(product_id, score_date), FOREIGN KEY(product_id) REFERENCES products(product_id)
    );
    CREATE INDEX IF NOT EXISTS idx_opportunity_date_score ON opportunity_scores(score_date, score DESC);
    CREATE TABLE IF NOT EXISTS lifecycle_events (
      id TEXT PRIMARY KEY, product_id TEXT NOT NULL, event_date TEXT NOT NULL, from_stage TEXT, to_stage TEXT NOT NULL,
      evidence_json TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(product_id, event_date, to_stage),
      FOREIGN KEY(product_id) REFERENCES products(product_id)
    );
    CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY, product_id TEXT NOT NULL, alert_date TEXT NOT NULL, alert_type TEXT NOT NULL,
      severity TEXT NOT NULL, message TEXT NOT NULL, evidence_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL, UNIQUE(product_id, alert_date, alert_type), FOREIGN KEY(product_id) REFERENCES products(product_id)
    );
    CREATE TABLE IF NOT EXISTS test_tasks (
      id TEXT PRIMARY KEY, product_id TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, priority TEXT NOT NULL,
      target_market TEXT, reference_price REAL, reference_competitors_json TEXT NOT NULL,
      reference_videos_json TEXT NOT NULL, selling_points_json TEXT NOT NULL, material_directions_json TEXT NOT NULL,
      notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(product_id) REFERENCES products(product_id)
    );
    CREATE INDEX IF NOT EXISTS idx_test_tasks_status ON test_tasks(status, updated_at DESC);
    CREATE TABLE IF NOT EXISTS reports (
      report_date TEXT PRIMARY KEY, generator TEXT NOT NULL, headline TEXT NOT NULL, summary TEXT NOT NULL,
      content_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS product_ai_analyses (
      product_id TEXT PRIMARY KEY, generator TEXT NOT NULL, fact_hash TEXT NOT NULL,
      facts_json TEXT NOT NULL, analysis_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(product_id) REFERENCES products(product_id)
    );
    CREATE TABLE IF NOT EXISTS catalog_products (
      id TEXT PRIMARY KEY, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, category TEXT, market TEXT,
      image_url TEXT, product_url TEXT, facts_json TEXT NOT NULL, status TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS video_intelligence (
      video_id TEXT PRIMARY KEY, analysis_id TEXT, analyzed_at TEXT NOT NULL, replication_score INTEGER NOT NULL,
      dimensions_json TEXT NOT NULL, structure_signature TEXT NOT NULL, cluster_id TEXT NOT NULL,
      requirements_json TEXT NOT NULL, analysis_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS video_clusters (
      id TEXT PRIMARY KEY, signature TEXT NOT NULL UNIQUE, label TEXT NOT NULL, video_count INTEGER NOT NULL,
      first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, is_new INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS product_video_links (
      video_id TEXT NOT NULL, catalog_product_id TEXT NOT NULL, match_score INTEGER NOT NULL,
      reasons_json TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(video_id, catalog_product_id), FOREIGN KEY(video_id) REFERENCES video_intelligence(video_id),
      FOREIGN KEY(catalog_product_id) REFERENCES catalog_products(id)
    );
    CREATE TABLE IF NOT EXISTS collection_runs (
      id TEXT PRIMARY KEY, run_type TEXT NOT NULL, requested_dates_json TEXT NOT NULL, completed_dates_json TEXT NOT NULL,
      status TEXT NOT NULL, current_step TEXT, error TEXT, started_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);
  migrateLegacySnapshotObservations(database);
  return database;
}

export function migrateLegacySnapshotObservations(connection = db()) {
  const migrationKey = "legacySnapshotObservationsV2";
  if (connection.prepare("SELECT 1 FROM settings WHERE key=?").get(migrationKey)) return { migrated:false };
  connection.exec("BEGIN IMMEDIATE");
  try {
    // 旧版初始化会在每次重启时为新快照再复制一份 legacy observation。
    // 如果同一日期已有真实采集 batch，删除可证明为派生副本的 legacy batch；
    // 只有完全没有 batch 的旧日期才从每日当前值迁移一次。
    connection.exec(`
      DELETE FROM product_snapshot_observations WHERE batch_id IN (
        SELECT legacy.batch_id FROM ranking_collection_batches legacy
        WHERE legacy.source_type='legacy_daily_snapshot' AND EXISTS (
          SELECT 1 FROM ranking_collection_batches real
          WHERE real.snapshot_date=legacy.snapshot_date AND real.source_type<>'legacy_daily_snapshot'
        )
      );
      DELETE FROM ranking_snapshot_observations WHERE batch_id IN (
        SELECT legacy.batch_id FROM ranking_collection_batches legacy
        WHERE legacy.source_type='legacy_daily_snapshot' AND EXISTS (
          SELECT 1 FROM ranking_collection_batches real
          WHERE real.snapshot_date=legacy.snapshot_date AND real.source_type<>'legacy_daily_snapshot'
        )
      );
      DELETE FROM ranking_collection_batches
      WHERE source_type='legacy_daily_snapshot' AND EXISTS (
        SELECT 1 FROM ranking_collection_batches real
        WHERE real.snapshot_date=ranking_collection_batches.snapshot_date AND real.source_type<>'legacy_daily_snapshot'
      );

    INSERT OR IGNORE INTO ranking_collection_batches(batch_id,snapshot_date,captured_at,source_type,metadata_json,created_at)
      SELECT 'legacy-ranking-' || snapshot_date,snapshot_date,MAX(captured_at),'legacy_daily_snapshot','{"migration":"daily-current-value"}',MAX(captured_at)
      FROM product_daily_snapshots daily
      WHERE NOT EXISTS (SELECT 1 FROM ranking_collection_batches batch WHERE batch.snapshot_date=daily.snapshot_date)
      GROUP BY snapshot_date;
    INSERT OR IGNORE INTO product_snapshot_observations
      (batch_id,product_id,snapshot_date,price_usd,sales,total_sales,gmv_usd,best_rank,related_videos,related_creators,video_views,sources_json,raw_json,captured_at)
      SELECT 'legacy-ranking-' || snapshot_date,product_id,snapshot_date,price_usd,sales,total_sales,gmv_usd,best_rank,related_videos,related_creators,video_views,sources_json,raw_json,captured_at
      FROM product_daily_snapshots daily
      WHERE EXISTS (SELECT 1 FROM ranking_collection_batches batch WHERE batch.batch_id='legacy-ranking-' || daily.snapshot_date);
    INSERT OR IGNORE INTO ranking_snapshot_observations
      (batch_id,product_id,snapshot_date,ranking_source,rank,price_usd,sales,total_sales,gmv_usd,related_videos,related_creators,video_views,raw_json,captured_at)
      SELECT 'legacy-ranking-' || snapshot_date,product_id,snapshot_date,ranking_source,rank,price_usd,sales,total_sales,gmv_usd,related_videos,related_creators,video_views,raw_json,captured_at
      FROM ranking_snapshots ranking
      WHERE EXISTS (SELECT 1 FROM ranking_collection_batches batch WHERE batch.batch_id='legacy-ranking-' || ranking.snapshot_date);
    `);
    connection.prepare("INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,?)")
      .run(migrationKey, JSON.stringify({ completedAt:now() }), now());
    connection.exec("COMMIT");
    return { migrated:true };
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}

function json(value, fallback = null) {
  try { return JSON.parse(value); } catch { return fallback; }
}

function now() { return new Date().toISOString(); }

function writeTransaction(fn) {
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try { const value = fn(connection); connection.exec("COMMIT"); return value; }
  catch (error) { connection.exec("ROLLBACK"); throw error; }
}

function historyFor(connection, productId, throughDate = "9999-12-31") {
  return connection.prepare(`SELECT snapshot_date AS date, price_usd AS priceUsd, sales, total_sales AS totalSales,
    gmv_usd AS gmvUsd, best_rank AS bestRank, related_videos AS relatedVideos,
    related_creators AS relatedCreators, video_views AS videoViews, sources_json AS sourcesJson
    FROM product_daily_snapshots WHERE product_id=? AND snapshot_date<=? ORDER BY snapshot_date ASC`).all(productId, throughDate)
    .map(row => ({ ...row, sources: json(row.sourcesJson, []) }));
}

function insertAlert(connection, productId, date, alert) {
  connection.prepare(`INSERT OR IGNORE INTO alerts
    (id,product_id,alert_date,alert_type,severity,message,evidence_json,status,created_at)
    VALUES(?,?,?,?,?,?,?,'open',?)`).run(
      `alert_${randomUUID()}`, productId, date, alert.type, alert.severity || "medium", alert.message,
      JSON.stringify(alert.evidence || {}), now(),
    );
}

function rebuildProductIntelligence(connection, productId, fromDate) {
  connection.prepare("DELETE FROM opportunity_scores WHERE product_id=? AND score_date>=?").run(productId, fromDate);
  connection.prepare("DELETE FROM lifecycle_events WHERE product_id=? AND event_date>=?").run(productId, fromDate);
  connection.prepare(`DELETE FROM alerts WHERE product_id=? AND alert_date>=?
    AND alert_type IN ('three_day_decline','creator_crowding','price_drop')`).run(productId, fromDate);
  const dates = connection.prepare("SELECT snapshot_date FROM product_daily_snapshots WHERE product_id=? AND snapshot_date>=? ORDER BY snapshot_date")
    .all(productId, fromDate).map(row => row.snapshot_date);
  for (const date of dates) {
    const history = historyFor(connection, productId, date);
    const current = history.at(-1) || { date };
    const lifecycle = classifyLifecycle(history);
    const scored = scoreOpportunity(history, current);
    connection.prepare(`INSERT INTO opportunity_scores
      (product_id,score_date,score,lifecycle_stage,data_completeness,reasons_json,components_json,metrics_json,created_at)
      VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(productId, date, scored.score, lifecycle, scored.dataCompleteness,
        JSON.stringify(scored.reasons), JSON.stringify(scored.components), JSON.stringify(scored.metrics), now());
    const previousStage = connection.prepare(`SELECT lifecycle_stage FROM opportunity_scores
      WHERE product_id=? AND score_date<? ORDER BY score_date DESC LIMIT 1`).get(productId, date)?.lifecycle_stage || null;
    if (previousStage !== lifecycle) {
      connection.prepare(`INSERT OR IGNORE INTO lifecycle_events
        (id,product_id,event_date,from_stage,to_stage,evidence_json,created_at) VALUES(?,?,?,?,?,?,?)`)
        .run(`life_${randomUUID()}`, productId, date, previousStage, lifecycle,
          JSON.stringify({ score: scored.score, reasons: scored.reasons, metrics: scored.metrics }), now());
    }
    for (const alert of detectOpportunityAlerts(history)) insertAlert(connection, productId, date, alert);
  }
}

export function initializeIntelligenceStore() {
  db();
  return { databaseFile };
}

export function ingestRankingSnapshot(payload = {}, options = {}) {
  const snapshotDate = String(options.snapshotDate || payload.dataDate || isoDate());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(snapshotDate)) throw new Error("快照日期必须为 YYYY-MM-DD");
  const capturedAt = String(options.capturedAt || payload.updatedAt || now());
  const batchId = String(options.batchId || payload.batchId || `ranking_${snapshotDate}_${capturedAt.replace(/\D/g, "").slice(0, 17)}_${randomUUID().slice(0, 8)}`);
  const sourceType = String(options.sourceType || payload.sourceType || "zhenghe_ranking_workbook");
  const merged = mergeRankingProducts(payload);
  if (!merged.length) throw new Error("四个郑和榜单中没有可入库商品");
  const imported = writeTransaction(connection => {
    const upsertProduct = connection.prepare(`INSERT INTO products
      (product_id,title,market,product_url,image_url,category,shop,first_seen_date,last_seen_date,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(product_id) DO UPDATE SET
      title=excluded.title,market=excluded.market,product_url=excluded.product_url,image_url=excluded.image_url,
      category=excluded.category,shop=excluded.shop,first_seen_date=MIN(products.first_seen_date,excluded.first_seen_date),
      last_seen_date=MAX(products.last_seen_date,excluded.last_seen_date),updated_at=excluded.updated_at`);
    const upsertDaily = connection.prepare(`INSERT INTO product_daily_snapshots
      (product_id,snapshot_date,price_usd,sales,total_sales,gmv_usd,best_rank,related_videos,related_creators,video_views,sources_json,raw_json,captured_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(product_id,snapshot_date) DO UPDATE SET
      price_usd=excluded.price_usd,sales=excluded.sales,total_sales=excluded.total_sales,gmv_usd=excluded.gmv_usd,
      best_rank=excluded.best_rank,related_videos=excluded.related_videos,related_creators=excluded.related_creators,
      video_views=excluded.video_views,sources_json=excluded.sources_json,raw_json=excluded.raw_json,captured_at=excluded.captured_at`);
    const upsertRanking = connection.prepare(`INSERT INTO ranking_snapshots
      (product_id,snapshot_date,ranking_source,rank,price_usd,sales,total_sales,gmv_usd,related_videos,related_creators,video_views,raw_json,captured_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(product_id,snapshot_date,ranking_source) DO UPDATE SET
      rank=excluded.rank,price_usd=excluded.price_usd,sales=excluded.sales,total_sales=excluded.total_sales,gmv_usd=excluded.gmv_usd,
      related_videos=excluded.related_videos,related_creators=excluded.related_creators,video_views=excluded.video_views,
      raw_json=excluded.raw_json,captured_at=excluded.captured_at`);
    const insertBatch = connection.prepare(`INSERT OR IGNORE INTO ranking_collection_batches
      (batch_id,snapshot_date,captured_at,source_type,metadata_json,created_at) VALUES(?,?,?,?,?,?)`);
    const insertDailyObservation = connection.prepare(`INSERT OR IGNORE INTO product_snapshot_observations
      (batch_id,product_id,snapshot_date,price_usd,sales,total_sales,gmv_usd,best_rank,related_videos,related_creators,video_views,sources_json,raw_json,captured_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const insertRankingObservation = connection.prepare(`INSERT OR IGNORE INTO ranking_snapshot_observations
      (batch_id,product_id,snapshot_date,ranking_source,rank,price_usd,sales,total_sales,gmv_usd,related_videos,related_creators,video_views,raw_json,captured_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

    insertBatch.run(batchId,snapshotDate,capturedAt,sourceType,JSON.stringify({
      source:payload.source || "郑和数据企业版pro",
      market:payload.rankingsMarket || payload.market || "全球",
      exportFiles:payload.exportFiles || {},
      taskId:payload.taskId || options.taskId || "",
    }),capturedAt);

    for (const product of merged) {
      upsertProduct.run(product.productId, product.title, product.market, product.productUrl, product.imageUrl,
        product.category, product.shop, snapshotDate, snapshotDate, capturedAt, capturedAt);
      upsertDaily.run(product.productId, snapshotDate, product.priceUsd, product.sales, product.totalSales, product.gmvUsd,
        product.bestRank, product.relatedVideos, product.relatedCreators, product.videoViews,
        JSON.stringify(product.sources), JSON.stringify(product), capturedAt);
      insertDailyObservation.run(batchId,product.productId,snapshotDate,product.priceUsd,product.sales,product.totalSales,product.gmvUsd,
        product.bestRank,product.relatedVideos,product.relatedCreators,product.videoViews,
        JSON.stringify(product.sources),JSON.stringify(product),capturedAt);
      for (const row of product.sourceRows) {
        upsertRanking.run(product.productId, snapshotDate, row.source, row.rank, row.priceUsd ?? null, row.sales ?? null,
          row.totalSales ?? null, row.gmvUsd ?? null, row.relatedVideos ?? null, row.relatedCreators ?? null,
          row.relatedVideoViews ?? null, JSON.stringify(row), capturedAt);
        insertRankingObservation.run(batchId,product.productId,snapshotDate,row.source,row.rank,row.priceUsd??null,row.sales??null,
          row.totalSales??null,row.gmvUsd??null,row.relatedVideos??null,row.relatedCreators??null,row.relatedVideoViews??null,
          JSON.stringify(row),capturedAt);
      }
    }

    const seen = new Set(merged.map(product => product.productId));
    const previousDate = connection.prepare("SELECT MAX(snapshot_date) AS date FROM product_daily_snapshots WHERE snapshot_date<?").get(snapshotDate)?.date;
    if (previousDate) {
      for (const row of connection.prepare("SELECT product_id FROM product_daily_snapshots WHERE snapshot_date=?").all(previousDate)) {
        if (!seen.has(row.product_id)) insertAlert(connection, row.product_id, snapshotDate, {
          type: "ranking_disappeared", severity: "medium", message: "商品从最新四榜快照中消失，请复核是否掉榜或筛选口径变化。",
          evidence: { previousDate, snapshotDate },
        });
      }
    }

    for (const product of merged) rebuildProductIntelligence(connection, product.productId, snapshotDate);
    const latestDate = connection.prepare("SELECT MAX(snapshot_date) AS date FROM product_daily_snapshots").get()?.date;
    if (latestDate) connection.prepare("UPDATE alerts SET status='historical' WHERE alert_date<? AND status='open'").run(latestDate);
    return merged.length;
  });
  return { batchId, snapshotDate, productCount: imported, rankingRowCount: merged.reduce((sum, item) => sum + item.sourceRows.length, 0), capturedAt };
}

function opportunityRow(row) {
  return {
    productId: row.product_id, title: row.title, market: row.market, productUrl: row.product_url,
    imageUrl: row.image_url, category: row.category, shop: row.shop, firstSeenDate: row.first_seen_date,
    lastSeenDate: row.last_seen_date, date: row.score_date, score: row.score,
    lifecycleStage: row.lifecycle_stage, lifecycleLabel: lifecycleLabels[row.lifecycle_stage] || row.lifecycle_stage,
    dataCompleteness: row.data_completeness, reasons: json(row.reasons_json, []), components: json(row.components_json, {}),
    metrics: json(row.metrics_json, {}), priceUsd: row.price_usd, sales: row.sales, totalSales: row.total_sales,
    gmvUsd: row.gmv_usd, bestRank: row.best_rank, relatedVideos: row.related_videos,
    relatedCreators: row.related_creators, videoViews: row.video_views, sources: json(row.sources_json, []),
  };
}

export function listOpportunities({ date, limit = 100, stage = "" } = {}) {
  const connection = db();
  const scoreDate = date || connection.prepare("SELECT MAX(score_date) AS date FROM opportunity_scores").get()?.date || null;
  if (!scoreDate) return { date: null, opportunities: [] };
  const params = [scoreDate];
  let stageWhere = "";
  if (stage) { stageWhere = " AND o.lifecycle_stage=?"; params.push(stage); }
  params.push(Math.max(1, Math.min(2000, Number(limit) || 100)));
  const rows = connection.prepare(`SELECT p.*,o.*,s.price_usd,s.sales,s.total_sales,s.gmv_usd,s.best_rank,
    s.related_videos,s.related_creators,s.video_views,s.sources_json FROM opportunity_scores o
    JOIN products p ON p.product_id=o.product_id JOIN product_daily_snapshots s
      ON s.product_id=o.product_id AND s.snapshot_date=o.score_date
    WHERE o.score_date=?${stageWhere} ORDER BY o.score DESC,s.sales DESC LIMIT ?`).all(...params);
  return { date: scoreDate, opportunities: rows.map(opportunityRow) };
}

export function productTimeline(productId) {
  const connection = db();
  const product = connection.prepare("SELECT * FROM products WHERE product_id=?").get(String(productId));
  if (!product) return null;
  const history = historyFor(connection, String(productId));
  const scores = connection.prepare("SELECT * FROM opportunity_scores WHERE product_id=? ORDER BY score_date").all(String(productId))
    .map(row => ({ date: row.score_date, score: row.score, lifecycleStage: row.lifecycle_stage, lifecycleLabel: lifecycleLabels[row.lifecycle_stage], reasons: json(row.reasons_json, []), metrics: json(row.metrics_json, {}) }));
  const events = connection.prepare("SELECT * FROM lifecycle_events WHERE product_id=? ORDER BY event_date").all(String(productId))
    .map(row => ({ ...row, evidence: json(row.evidence_json, {}) }));
  return { product, history, scores, events };
}

function sourceNumber(value) {
  const text = String(value || "").replaceAll(",", "");
  const matched=text.match(/-?[\d.]+/)?.[0];
  if(!matched)return null;
  const numeric = Number(matched);
  if (!Number.isFinite(numeric)) return null;
  if (text.includes("亿")) return numeric * 100_000_000;
  if (text.includes("万")) return numeric * 10_000;
  return numeric;
}

function sourceMoneyUsd(value) {
  const text = String(value || "");
  const yuan = text.match(/¥\s*([\d,.]+\s*[万亿]?)/)?.[1];
  const numeric=yuan?sourceNumber(yuan):null;
  return numeric==null?null:numeric/7.2;
}

function sourceRatio(value){const numeric=sourceNumber(value);return numeric==null?null:numeric/100;}

export function listRankingDetails({ date = "" } = {}) {
  const connection = db();
  const snapshotDate = date || connection.prepare("SELECT MAX(snapshot_date) date FROM product_detail_snapshots WHERE status='completed'").get()?.date || null;
  if (!snapshotDate) return { date: null, count: 0, details: {} };
  const rows = connection.prepare("SELECT * FROM product_detail_snapshots WHERE snapshot_date=? ORDER BY title").all(snapshotDate);
  const details = Object.fromEntries(rows.map(row => {
    const item = json(row.detail_json, {}); const memberships = json(row.ranking_memberships_json, []);
    const creatorSummary = item.creatorSummary ? {
      count: sourceNumber(item.creatorSummary.count), sales: sourceNumber(item.creatorSummary.sales),
      gmvUsd: sourceMoneyUsd(item.creatorSummary.revenue), averageVideos: sourceNumber(item.creatorSummary.averageVideos),
      averageLives: sourceNumber(item.creatorSummary.averageLives), gmvLabel: item.creatorSummary.revenue,
    } : null;
    const videoSummary = item.videoSummary ? {
      count: sourceNumber(item.videoSummary.count), sales: sourceNumber(item.videoSummary.sales),
      gmvUsd: sourceMoneyUsd(item.videoSummary.revenue), averageLikes: sourceNumber(item.videoSummary.averageLikes), gmvLabel: item.videoSummary.revenue,
    } : null;
    const topCreators = (item.topCreators || []).map(value => ({
      nickname: value.nickname, creatorId: String(value.creatorId || "").replace(/简介[:：]?$/, ""), profileUrl: value.profileUrl, imageUrl: value.imageUrl,
      sales: sourceNumber(value.sales), gmvUsd: sourceMoneyUsd(value.revenue), followers: sourceNumber(value.followers),
      videos: sourceNumber(value.videos), lives: sourceNumber(value.lives),
    }));
    const topVideos = (item.topVideos || []).map(value => ({
      videoId: value.videoId, videoUrl: value.videoUrl, analysisUrl: value.analysisUrl, title: value.title,
      creator: value.creator, imageUrl: value.imageUrl, duration: sourceNumber(value.duration), sales: sourceNumber(value.sales),
      gmvUsd: sourceMoneyUsd(value.revenue), publishedAt: value.publishedAt, views: sourceNumber(value.views),
      engagementRate: sourceRatio(value.engagementRate), likes: sourceNumber(value.likes),
      comments: sourceNumber(value.comments), shares: sourceNumber(value.shares),
    }));
    return [row.product_id, {
      productId: row.product_id, sourceUrl: row.detail_url, capturedAt: row.captured_at, dataUpdatedAt: item.sourceUpdatedAt,
      category: item.category, stock: sourceNumber(item.stockSku), commission: item.commission,
      totalSales: sourceNumber(item.totalSales), totalGmvUsd: sourceMoneyUsd(item.totalRevenue), listedAt: item.listedAt,
      reviewCount: sourceNumber(item.reviewCount), rating: sourceNumber(item.rating), priceRange: item.price,
      rankingMemberships: memberships, status: row.status, error: row.error,
      creatorSummary, videoSummary, topCreators, topVideos,
      overview30d: {
        dateRange: item.dateRange || item.period || "近30天", sales: sourceNumber(item.periodSales), gmvUsd: sourceMoneyUsd(item.periodRevenue),
        exposure: sourceNumber(item.exposure), conversionRate: sourceRatio(item.conversionRate),
        newCreators: sourceNumber(item.creatorsNew), totalCreators: sourceNumber(item.creatorsTotal),
        newVideos: sourceNumber(item.videosNew), totalVideos: sourceNumber(item.videosTotal),
        newLives: sourceNumber(item.livesNew), totalLives: sourceNumber(item.livesTotal), minPrice: item.minPrice,
        minPriceUsd: sourceMoneyUsd(String(row.raw_text || "").match(/最低售价\s*\n[^\n]+(?:\n(\([^)]+\)))?/)?.[0] || ""),
      },
    }];
  }));
  return { date: snapshotDate, count: rows.length, details };
}

export function addTestTask(input = {}) {
  const connection = db();
  const productId = String(input.productId || "");
  const product = connection.prepare("SELECT * FROM products WHERE product_id=?").get(productId);
  if (!product) throw new Error("商品不存在，无法加入测品池");
  const existing = connection.prepare("SELECT * FROM test_tasks WHERE product_id=? AND status NOT IN ('passed','rejected') ORDER BY updated_at DESC LIMIT 1").get(productId);
  if (existing) return { task: mapTask(existing), reused: true };
  const snapshot = connection.prepare("SELECT * FROM product_daily_snapshots WHERE product_id=? ORDER BY snapshot_date DESC LIMIT 1").get(productId) || {};
  const opportunity = connection.prepare("SELECT * FROM opportunity_scores WHERE product_id=? ORDER BY score_date DESC LIMIT 1").get(productId) || {};
  const id = `test_${Date.now()}_${randomUUID().slice(0, 6)}`;
  const createdAt = now();
  connection.prepare(`INSERT INTO test_tasks
    (id,product_id,status,owner,priority,target_market,reference_price,reference_competitors_json,reference_videos_json,
    selling_points_json,material_directions_json,notes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, productId, "pending_review", String(input.owner || ""), opportunity.score >= 75 ? "high" : "normal",
      product.market, snapshot.price_usd ?? null, JSON.stringify(input.referenceCompetitors || []),
      JSON.stringify(input.referenceVideos || []), JSON.stringify(input.sellingPoints || []),
      JSON.stringify(input.materialDirections || ["优先复盘高复刻价值视频", "验证主卖点与价格带", "准备首批 3 个素材方向"]),
      String(input.notes || ""), createdAt, createdAt);
  return { task: mapTask(connection.prepare("SELECT t.*,p.title,p.image_url,p.category FROM test_tasks t JOIN products p ON p.product_id=t.product_id WHERE t.id=?").get(id)), reused: false };
}

function mapTask(row) {
  if (!row) return null;
  return { id: row.id, productId: row.product_id, title: row.title, imageUrl: row.image_url, category: row.category,
    status: row.status, owner: row.owner, priority: row.priority, targetMarket: row.target_market,
    referencePrice: row.reference_price, referenceCompetitors: json(row.reference_competitors_json, []),
    referenceVideos: json(row.reference_videos_json, []), sellingPoints: json(row.selling_points_json, []),
    materialDirections: json(row.material_directions_json, []), notes: row.notes, createdAt: row.created_at, updatedAt: row.updated_at };
}

export function listTestTasks() {
  return db().prepare("SELECT t.*,p.title,p.image_url,p.category FROM test_tasks t JOIN products p ON p.product_id=t.product_id ORDER BY t.updated_at DESC").all().map(mapTask);
}

export function updateTestTask(id, patch = {}) {
  const allowed = new Set(["pending_review", "sourcing", "listing", "materials", "testing", "passed", "rejected"]);
  const current = db().prepare("SELECT * FROM test_tasks WHERE id=?").get(String(id));
  if (!current) throw new Error("测品任务不存在");
  const status = patch.status && allowed.has(patch.status) ? patch.status : current.status;
  db().prepare("UPDATE test_tasks SET status=?,owner=?,notes=?,updated_at=? WHERE id=?")
    .run(status, patch.owner == null ? current.owner : String(patch.owner), patch.notes == null ? current.notes : String(patch.notes), now(), String(id));
  return mapTask(db().prepare("SELECT t.*,p.title,p.image_url,p.category FROM test_tasks t JOIN products p ON p.product_id=t.product_id WHERE t.id=?").get(String(id)));
}

export function listAlerts({ status = "open", limit = 100 } = {}) {
  return db().prepare(`SELECT a.*,p.title,p.image_url FROM alerts a JOIN products p ON p.product_id=a.product_id
    WHERE (?='' OR a.status=?) ORDER BY a.alert_date DESC,CASE a.severity WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END LIMIT ?`)
    .all(status, status, Math.max(1, Math.min(1000, Number(limit) || 100)))
    .map(row => ({ id: row.id, productId: row.product_id, title: row.title, imageUrl: row.image_url,
      date: row.alert_date, type: row.alert_type, severity: row.severity, message: row.message,
      evidence: json(row.evidence_json, {}), status: row.status }));
}

export function saveReport(report = {}) {
  const date = String(report.date || isoDate());
  const updatedAt = now();
  db().prepare(`INSERT INTO reports(report_date,generator,headline,summary,content_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(report_date) DO UPDATE SET generator=excluded.generator,headline=excluded.headline,
    summary=excluded.summary,content_json=excluded.content_json,updated_at=excluded.updated_at`)
    .run(date, report.generator || "rules", report.headline || `${date} TikTok Shop AI 情报日报`, report.summary || "",
      JSON.stringify(report.content || {}), updatedAt, updatedAt);
  return readReport(date);
}

export function readReport(date = "") {
  const row = date ? db().prepare("SELECT * FROM reports WHERE report_date=?").get(date)
    : db().prepare("SELECT * FROM reports ORDER BY report_date DESC LIMIT 1").get();
  return row ? { date: row.report_date, generator: row.generator, headline: row.headline, summary: row.summary,
    content: json(row.content_json, {}), createdAt: row.created_at, updatedAt: row.updated_at } : null;
}

export function buildProductAnalysisFacts(productId, marketContext = {}) {
  const id = String(productId || ""); const timeline = productTimeline(id);
  if (!timeline) throw new Error("商品不存在，无法生成 Gemini 情报分析");
  const detail = listRankingDetails({}).details[id] || null;
  const latestScore = timeline.scores.at(-1) || null; const history = timeline.history.slice(-30);
  const creatorSales = Number(detail?.creatorSummary?.sales || 0); const videoSales = Number(detail?.videoSummary?.sales || 0);
  const topCreators = (detail?.topCreators || []).slice(0, 10); const topVideos = (detail?.topVideos || []).slice(0, 10);
  const creatorTop3Sales = topCreators.slice(0, 3).reduce((sum, item) => sum + Number(item.sales || 0), 0);
  const videoTop3Sales = topVideos.slice(0, 3).reduce((sum, item) => sum + Number(item.sales || 0), 0);
  const connection = db();
  const videoAnalyses = topVideos.map(video => {
    const row = connection.prepare("SELECT analysis_json FROM video_intelligence WHERE video_id=?").get(String(video.videoId));
    const analysis = row ? json(row.analysis_json, {}) : null;
    return analysis ? { videoId: video.videoId, title: video.title, replicationScore: replicationScore(analysis).score,
      structure: analysis.structurePattern || analysis.reusableStructure || null,
      summary: analysis.executiveSummary || analysis.summary || null,
      linkage: analysis.productVideoLinkage || null } : null;
  }).filter(Boolean);
  const facts = {
    generatedAt: now(), product: timeline.product, detail: detail ? {
      capturedAt: detail.capturedAt, listedAt: detail.listedAt, stock: detail.stock, rating: detail.rating,
      reviewCount: detail.reviewCount, totalSales: detail.totalSales, totalGmvUsd: detail.totalGmvUsd,
      overview30d: detail.overview30d, creatorSummary: detail.creatorSummary, videoSummary: detail.videoSummary,
    } : null,
    history, lifecycleEvents: timeline.events.slice(-20), latestOpportunity: latestScore,
    topCreators, topVideos, videoAnalyses,
    derived: {
      creatorTop3Share: creatorSales ? creatorTop3Sales / creatorSales : null,
      videoTop3Share: videoSales ? videoTop3Sales / videoSales : null,
      historyDays: history.length, hasSalesChannels: false, hasEventCalendar: false,
      canForecast: history.length >= 30 && Boolean(marketContext.eventCalendarReady),
    },
    marketContext: {
      peers: Array.isArray(marketContext.peers) ? marketContext.peers.slice(0, 10) : [],
      category: marketContext.category || null, shop: marketContext.shop || null,
      sourceNote: "来自增长工作台已导入的郑和市场分布、畅销商品榜和店铺榜",
    },
  };
  return facts;
}

export function saveProductAiAnalysis(productId, payload = {}) {
  const id = String(productId || ""); const timestamp = now();
  db().prepare(`INSERT INTO product_ai_analyses(product_id,generator,fact_hash,facts_json,analysis_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(product_id) DO UPDATE SET generator=excluded.generator,fact_hash=excluded.fact_hash,
    facts_json=excluded.facts_json,analysis_json=excluded.analysis_json,updated_at=excluded.updated_at`)
    .run(id, String(payload.generator || "rules"), String(payload.factHash || ""), JSON.stringify(payload.facts || {}),
      JSON.stringify(payload.analysis || {}), timestamp, timestamp);
  return readProductAiAnalysis(id);
}

export function readProductAiAnalysis(productId) {
  const row = db().prepare("SELECT * FROM product_ai_analyses WHERE product_id=?").get(String(productId || ""));
  return row ? { productId: row.product_id, generator: row.generator, factHash: row.fact_hash,
    facts: json(row.facts_json, {}), analysis: json(row.analysis_json, {}), createdAt: row.created_at, updatedAt: row.updated_at } : null;
}

export function listProductAiAnalyses() {
  return Object.fromEntries(db().prepare("SELECT product_id FROM product_ai_analyses ORDER BY updated_at DESC").all()
    .map(row => [row.product_id, readProductAiAnalysis(row.product_id)]));
}

export function productAnalysisFactHash(facts) {
  return createHash("sha256").update(JSON.stringify(facts)).digest("hex");
}

export function buildReportFacts(date = "") {
  const { date: reportDate, opportunities } = listOpportunities({ date, limit: 100 });
  const alerts = listAlerts({ status: "open", limit: 30 });
  const top = opportunities.slice(0, 10);
  const newItems = opportunities.filter(item => ["first_seen", "rising"].includes(item.lifecycleStage)).slice(0, 10);
  const revivals = opportunities.filter(item => item.lifecycleStage === "revival").slice(0, 5);
  const declining = opportunities.filter(item => item.lifecycleStage === "decline").slice(0, 10);
  const tasks = listTestTasks().filter(task => !["passed", "rejected"].includes(task.status));
  const topReplicationVideos = listVideoIntelligence(100).sort((left, right) => right.replicationScore - left.replicationScore).slice(0, 10);
  const newStructures = listVideoClusters().filter(cluster => cluster.isNew).slice(0, 10);
  const diffusionSignals = listDiffusionSignals({ date: reportDate, limit: 10 });
  return { date: reportDate, top, newItems, revivals, declining, alerts, tasks,
    topReplicationVideos, newStructures, diffusionSignals,
    counts: { opportunities: opportunities.length, alerts: alerts.length, activeTasks: tasks.length,
      analyzedVideos: topReplicationVideos.length, newStructures: newStructures.length } };
}

export function upsertCatalogProduct(input = {}) {
  const sku = String(input.sku || "").trim();
  const name = String(input.name || "").trim();
  if (!sku || !name) throw new Error("商品库 SKU 和商品名称不能为空");
  const existing = db().prepare("SELECT id,created_at FROM catalog_products WHERE sku=?").get(sku);
  const id = existing?.id || `catalog_${randomUUID()}`;
  const timestamp = now();
  const connection = db();
  connection.prepare(`INSERT INTO catalog_products(id,sku,name,category,market,image_url,product_url,facts_json,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(sku) DO UPDATE SET name=excluded.name,category=excluded.category,market=excluded.market,
    image_url=excluded.image_url,product_url=excluded.product_url,facts_json=excluded.facts_json,status=excluded.status,updated_at=excluded.updated_at`)
    .run(id, sku, name, String(input.category || ""), String(input.market || ""), String(input.imageUrl || ""),
      String(input.productUrl || ""), JSON.stringify(input.facts || {}), String(input.status || "active"), existing?.created_at || timestamp, timestamp);
  rematchCatalogProduct(connection, id);
  return listCatalogProducts().find(item => item.id === id);
}

export function listCatalogProducts() {
  return db().prepare("SELECT * FROM catalog_products ORDER BY updated_at DESC").all().map(row => ({
    id: row.id, sku: row.sku, name: row.name, category: row.category, market: row.market,
    imageUrl: row.image_url, productUrl: row.product_url, facts: json(row.facts_json, {}), status: row.status,
    createdAt: row.created_at, updatedAt: row.updated_at,
  }));
}

function tokens(value) {
  return new Set(String(value || "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(token => token.length >= 2));
}

function lexicalMatch(left, right) {
  const a = tokens(left); const b = tokens(right);
  if (!a.size || !b.size) return 0;
  const common = [...a].filter(token => b.has(token)).length;
  return common / Math.max(1, Math.min(a.size, b.size));
}

function matchVideoToProduct(analysis, product) {
  const requirements = analysis.transferableProductRequirements || analysis.replicability?.productRequirements || [];
  const sourceText = [
    analysis.sourceVideo?.product,
    analysis.executiveSummary,
    analysis.productVideoLinkage?.explanation,
    ...(Array.isArray(requirements) ? requirements : Object.values(requirements || {})),
  ].join(" ");
  const productText = [product.name, product.category, product.facts_json].join(" ");
  let score = Math.round(lexicalMatch(sourceText, productText) * 70);
  if (analysis.sourceVideo?.market && product.market && analysis.sourceVideo.market === product.market) score += 10;
  return Math.min(100, score);
}

function upsertProductVideoLink(connection, videoId, product, analysis) {
  const matchScore = matchVideoToProduct(analysis, product);
  if (matchScore < 20) {
    connection.prepare("DELETE FROM product_video_links WHERE video_id=? AND catalog_product_id=?").run(videoId, product.id);
    return;
  }
  connection.prepare(`INSERT INTO product_video_links(video_id,catalog_product_id,match_score,reasons_json,created_at)
    VALUES(?,?,?,?,?) ON CONFLICT(video_id,catalog_product_id) DO UPDATE SET match_score=excluded.match_score,reasons_json=excluded.reasons_json,created_at=excluded.created_at`)
    .run(videoId, product.id, matchScore, JSON.stringify(["商品名称、类目、卖点与视频可迁移要求匹配"]), now());
}

function rematchCatalogProduct(connection, catalogProductId) {
  const product = connection.prepare("SELECT * FROM catalog_products WHERE id=? AND status='active'").get(catalogProductId);
  if (!product) return;
  for (const row of connection.prepare("SELECT video_id,analysis_json FROM video_intelligence").all()) {
    upsertProductVideoLink(connection, row.video_id, product, json(row.analysis_json, {}));
  }
}

export function ingestVideoIntelligence(analysis = {}) {
  const videoId = String(analysis.sourceVideo?.videoId || analysis.videoId || "").trim();
  if (!videoId) throw new Error("视频智能结果缺少 videoId");
  const replication = replicationScore(analysis);
  const signature = structureSignature(analysis);
  const clusterId = `cluster_${createHash("sha1").update(signature).digest("hex").slice(0, 12)}`;
  const analyzedAt = String(analysis.analyzedAt || now());
  const requirements = analysis.transferableProductRequirements || analysis.replicability?.productRequirements || [];
  writeTransaction(connection => {
    const previousClusterId = connection.prepare("SELECT cluster_id FROM video_intelligence WHERE video_id=?").get(videoId)?.cluster_id || null;
    connection.prepare(`INSERT INTO video_clusters(id,signature,label,video_count,first_seen_at,last_seen_at,is_new)
      VALUES(?,?,?,1,?,?,1) ON CONFLICT(signature) DO UPDATE SET
      last_seen_at=excluded.last_seen_at`)
      .run(clusterId, signature, String(analysis.structurePattern?.label || analysis.reusableStructure?.name || signature.split(" | ")[0]), analyzedAt, analyzedAt);
    connection.prepare(`INSERT INTO video_intelligence(video_id,analysis_id,analyzed_at,replication_score,dimensions_json,structure_signature,cluster_id,requirements_json,analysis_json)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(video_id) DO UPDATE SET analysis_id=excluded.analysis_id,analyzed_at=excluded.analyzed_at,
      replication_score=excluded.replication_score,dimensions_json=excluded.dimensions_json,structure_signature=excluded.structure_signature,
      cluster_id=excluded.cluster_id,requirements_json=excluded.requirements_json,analysis_json=excluded.analysis_json`)
      .run(videoId, String(analysis.analysisId || ""), analyzedAt, replication.score, JSON.stringify(replication.dimensions), signature,
        clusterId, JSON.stringify(requirements), JSON.stringify(analysis));
    for (const product of connection.prepare("SELECT * FROM catalog_products WHERE status='active'").all()) {
      upsertProductVideoLink(connection, videoId, product, analysis);
    }
    connection.prepare(`UPDATE video_clusters SET video_count=(SELECT COUNT(*) FROM video_intelligence WHERE cluster_id=video_clusters.id)
      WHERE id=? OR id=?`).run(clusterId, previousClusterId || clusterId);
    connection.prepare("DELETE FROM video_clusters WHERE video_count=0").run();
  });
  return getVideoIntelligence(videoId);
}

export function getVideoIntelligence(videoId) {
  const row = db().prepare("SELECT * FROM video_intelligence WHERE video_id=?").get(String(videoId));
  if (!row) return null;
  const matches = db().prepare(`SELECT l.match_score,l.reasons_json,p.* FROM product_video_links l
    JOIN catalog_products p ON p.id=l.catalog_product_id WHERE l.video_id=? ORDER BY l.match_score DESC`).all(String(videoId))
    .map(item => ({ product: { id: item.id, sku: item.sku, name: item.name, category: item.category, market: item.market,
      imageUrl: item.image_url, productUrl: item.product_url, facts: json(item.facts_json, {}) }, score: item.match_score, reasons: json(item.reasons_json, []) }));
  return { videoId: row.video_id, analysisId: row.analysis_id, analyzedAt: row.analyzed_at,
    replicationScore: row.replication_score, dimensions: json(row.dimensions_json, {}), structureSignature: row.structure_signature,
    clusterId: row.cluster_id, requirements: json(row.requirements_json, []), matches };
}

export function listVideoClusters() {
  const sevenDaysAgo = Date.now() - 7 * 86_400_000;
  return db().prepare("SELECT * FROM video_clusters ORDER BY last_seen_at DESC,video_count DESC").all().map(row => ({
    id: row.id, signature: row.signature, label: row.label, videoCount: row.video_count,
    firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at,
    isNew: Boolean(row.is_new) && new Date(row.first_seen_at).getTime() >= sevenDaysAgo,
  }));
}

export function listVideoIntelligence(limit = 100) {
  const rows = db().prepare("SELECT video_id FROM video_intelligence ORDER BY analyzed_at DESC LIMIT ?")
    .all(Math.max(1, Math.min(1000, Number(limit) || 100)));
  return rows.map(row => getVideoIntelligence(row.video_id));
}

export function listDiffusionSignals({ date = "", limit = 20 } = {}) {
  const connection = db();
  const scoreDate = date || connection.prepare("SELECT MAX(score_date) AS date FROM opportunity_scores").get()?.date;
  if (!scoreDate) return [];
  return connection.prepare(`SELECT COALESCE(NULLIF(TRIM(p.category),''),'未分类') AS category,
      COUNT(*) AS product_count,
      SUM(CASE WHEN o.lifecycle_stage IN ('rising','rapid_growth','exploding','revival') THEN 1 ELSE 0 END) AS rising_count,
      ROUND(AVG(o.score),1) AS average_score,
      SUM(COALESCE(s.related_videos,0)) AS related_videos,
      SUM(COALESCE(s.related_creators,0)) AS related_creators,
      SUM(COALESCE(s.sales,0)) AS sales
    FROM opportunity_scores o JOIN products p ON p.product_id=o.product_id
    JOIN product_daily_snapshots s ON s.product_id=o.product_id AND s.snapshot_date=o.score_date
    WHERE o.score_date=? GROUP BY COALESCE(NULLIF(TRIM(p.category),''),'未分类')
    HAVING rising_count>=2 ORDER BY rising_count DESC,average_score DESC LIMIT ?`)
    .all(scoreDate, Math.max(1, Math.min(200, Number(limit) || 20)))
    .map(row => ({ category: row.category, productCount: row.product_count, risingCount: row.rising_count,
      averageScore: row.average_score, relatedVideos: row.related_videos, relatedCreators: row.related_creators,
      sales: row.sales, signal: row.rising_count >= 6 ? "品类扩散" : "类似款同步起量" }));
}

export function createCollectionRun(input = {}) {
  const id = `rank_${Date.now()}_${randomUUID().slice(0, 6)}`;
  const timestamp = now();
  db().prepare(`INSERT INTO collection_runs(id,run_type,requested_dates_json,completed_dates_json,status,current_step,error,started_at,updated_at)
    VALUES(?,?,?,'[]','queued','等待启动','',?,?)`).run(id, input.runType || "daily", JSON.stringify(input.dates || []), timestamp, timestamp);
  return readCollectionRun(id);
}

export function updateCollectionRun(id, patch = {}) {
  const current = db().prepare("SELECT * FROM collection_runs WHERE id=?").get(String(id));
  if (!current) throw new Error("四榜采集批次不存在");
  db().prepare(`UPDATE collection_runs SET completed_dates_json=?,status=?,current_step=?,error=?,updated_at=?,completed_at=? WHERE id=?`)
    .run(JSON.stringify(patch.completedDates ?? json(current.completed_dates_json, [])), patch.status || current.status,
      patch.currentStep ?? current.current_step, patch.error ?? current.error, now(),
      patch.completedAt === undefined ? current.completed_at : patch.completedAt, String(id));
  return readCollectionRun(id);
}

export function readCollectionRun(id) {
  const row = db().prepare("SELECT * FROM collection_runs WHERE id=?").get(String(id));
  return row ? { id: row.id, runType: row.run_type, requestedDates: json(row.requested_dates_json, []),
    completedDates: json(row.completed_dates_json, []), status: row.status, currentStep: row.current_step,
    error: row.error, startedAt: row.started_at, updatedAt: row.updated_at, completedAt: row.completed_at } : null;
}

export function listCollectionRuns(limit = 20) {
  return db().prepare("SELECT id FROM collection_runs ORDER BY started_at DESC LIMIT ?").all(Math.max(1, Math.min(200, Number(limit) || 20))).map(row => readCollectionRun(row.id));
}

export function getSetting(key, fallback = null) {
  const row = db().prepare("SELECT value_json FROM settings WHERE key=?").get(String(key));
  return row ? json(row.value_json, fallback) : fallback;
}

export function setSetting(key, value) {
  db().prepare(`INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,?)
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`)
    .run(String(key), JSON.stringify(value), now());
  return value;
}

export function intelligenceStatus() {
  const connection = db();
  const snapshot = connection.prepare("SELECT MAX(snapshot_date) AS date,COUNT(*) AS rows,COUNT(DISTINCT product_id) AS products FROM product_daily_snapshots").get();
  const history = connection.prepare("SELECT MIN(snapshot_date) AS firstDate,MAX(snapshot_date) AS lastDate,COUNT(DISTINCT snapshot_date) AS days FROM product_daily_snapshots").get();
  return {
    databaseFile, latestSnapshotDate: snapshot.date || null, snapshotRows: snapshot.rows || 0,
    collectionBatchCount:connection.prepare("SELECT COUNT(*) AS count FROM ranking_collection_batches").get().count,
    observationRows:connection.prepare("SELECT COUNT(*) AS count FROM product_snapshot_observations").get().count,
    productCount: connection.prepare("SELECT COUNT(*) AS count FROM products").get().count,
    historyDays: history.days || 0, firstSnapshotDate: history.firstDate || null, lastSnapshotDate: history.lastDate || null,
    testTaskCount: connection.prepare("SELECT COUNT(*) AS count FROM test_tasks").get().count,
    openAlertCount: connection.prepare("SELECT COUNT(*) AS count FROM alerts WHERE status='open'").get().count,
    catalogProductCount: connection.prepare("SELECT COUNT(*) AS count FROM catalog_products").get().count,
    analyzedVideoCount: connection.prepare("SELECT COUNT(*) AS count FROM video_intelligence").get().count,
  };
}

export const intelligenceDatabaseFile = databaseFile;

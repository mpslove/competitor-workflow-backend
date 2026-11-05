import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateLegacySnapshotObservations } from "../automation/intelligence-store.mjs";

test("旧快照只迁移一次，并删除已有真实批次日期的 legacy 副本", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE settings(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE ranking_collection_batches(batch_id TEXT PRIMARY KEY,snapshot_date TEXT,captured_at TEXT,source_type TEXT,metadata_json TEXT,created_at TEXT);
    CREATE TABLE product_daily_snapshots(product_id TEXT,snapshot_date TEXT,price_usd REAL,sales REAL,total_sales REAL,gmv_usd REAL,best_rank INTEGER,related_videos REAL,related_creators REAL,video_views REAL,sources_json TEXT,raw_json TEXT,captured_at TEXT,PRIMARY KEY(product_id,snapshot_date));
    CREATE TABLE ranking_snapshots(product_id TEXT,snapshot_date TEXT,ranking_source TEXT,rank INTEGER,price_usd REAL,sales REAL,total_sales REAL,gmv_usd REAL,related_videos REAL,related_creators REAL,video_views REAL,raw_json TEXT,captured_at TEXT,PRIMARY KEY(product_id,snapshot_date,ranking_source));
    CREATE TABLE product_snapshot_observations(batch_id TEXT,product_id TEXT,snapshot_date TEXT,price_usd REAL,sales REAL,total_sales REAL,gmv_usd REAL,best_rank INTEGER,related_videos REAL,related_creators REAL,video_views REAL,sources_json TEXT,raw_json TEXT,captured_at TEXT,PRIMARY KEY(batch_id,product_id));
    CREATE TABLE ranking_snapshot_observations(batch_id TEXT,product_id TEXT,snapshot_date TEXT,ranking_source TEXT,rank INTEGER,price_usd REAL,sales REAL,total_sales REAL,gmv_usd REAL,related_videos REAL,related_creators REAL,video_views REAL,raw_json TEXT,captured_at TEXT,PRIMARY KEY(batch_id,product_id,ranking_source));
    INSERT INTO product_daily_snapshots VALUES('p-old','2026-08-09',1,2,3,4,5,6,7,8,'[]','{}','2026-08-09T00:00:00Z');
    INSERT INTO product_daily_snapshots VALUES('p-real','2026-08-10',1,2,3,4,5,6,7,8,'[]','{}','2026-08-10T00:00:00Z');
    INSERT INTO ranking_collection_batches VALUES('real-10','2026-08-10','2026-08-10T00:00:00Z','zhenghe_ranking_workbook','{}','2026-08-10T00:00:00Z');
    INSERT INTO ranking_collection_batches VALUES('legacy-ranking-2026-08-10','2026-08-10','2026-08-10T00:00:00Z','legacy_daily_snapshot','{}','2026-08-10T00:00:00Z');
    INSERT INTO product_snapshot_observations SELECT 'real-10',product_id,snapshot_date,price_usd,sales,total_sales,gmv_usd,best_rank,related_videos,related_creators,video_views,sources_json,raw_json,captured_at FROM product_daily_snapshots WHERE product_id='p-real';
    INSERT INTO product_snapshot_observations SELECT 'legacy-ranking-2026-08-10',product_id,snapshot_date,price_usd,sales,total_sales,gmv_usd,best_rank,related_videos,related_creators,video_views,sources_json,raw_json,captured_at FROM product_daily_snapshots WHERE product_id='p-real';
  `);

  assert.equal(migrateLegacySnapshotObservations(db).migrated, true);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM product_snapshot_observations WHERE snapshot_date='2026-08-10'").get().count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM product_snapshot_observations WHERE snapshot_date='2026-08-09'").get().count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM ranking_collection_batches").get().count, 2);
  assert.equal(migrateLegacySnapshotObservations(db).migrated, false);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM product_snapshot_observations").get().count, 2);
});

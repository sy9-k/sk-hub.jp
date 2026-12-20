// POST /v1/artichoke/migrate（任意エンドポイント）
// SK には旧 0F8 暗号化データが無いので、これは何もしない no-op。
// Firestore への読み書きも、旧データを空化する処理も一切入れない（PLAN.md §7②）。
// 中央の migrationMetaFromSeries には empty:true として伝わる（migrated:true とは言わない）。
import { json, normalizeId } from "../http.js";

export async function handleMigrate(_env, body) {
  normalizeId(body?.id); // 形式の確認だけ。アカウントやデータは読まない・書かない
  return json({
    ok: true,
    migrated: false,
    empty: true,
    noop: true,
    domains_count: 0,
    items_count: 0,
    skipped_legacy_keys: [],
    failed_keys: [],
    new_storage: { copied_paths: [] },
  });
}

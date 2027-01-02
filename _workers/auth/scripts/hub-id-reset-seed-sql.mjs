#!/usr/bin/env node
// SK Hub Auth — 移行前 SK Hub ID（sk-hub-data.hub_identities の kind=hub_id）に「仮 credential」を置く SQL を作る（読み取り専用）
//
// 何をするか（設計・手順は _workers/auth/HUB-ID-RESET-MIGRATION.md）:
//   1. sk-hub-data.hub_identities（kind = hub_id・status = active・email あり）を読む（SELECT のみ）
//   2. sk-hub-auth.auth_credentials の既存の行を読む（SELECT のみ。すでに credential がある人は飛ばす）
//   3. まだ credential が無い人ごとに、どのパスワードとも一致しないランダムな salt（16 バイト）と password_hash（32 バイト）で
//      auth_credentials に 1 行足す INSERT OR IGNORE 文（source = firebase_lazy）を標準出力に出す
//   ・D1 への書き込みは一切しない（出した SQL を実行するのは SK の承認後の手順）
//   ・再設定メール（POST /auth/password/reset/request）は auth_credentials に行がある人にだけ届く。
//     この仮 credential があると reset/request → reset/confirm が動き、confirm が本物の PBKDF2 ハッシュに差し替える
//   ・出力した SQL には uid・メールアドレスが入る（個人情報）。画面・ログ・リポジトリ・チャットに出さない。使い終わったら消す
//
// 使い方（PATH="/workspace/.local/node/bin:$PATH"）:
//   node _workers/auth/scripts/hub-id-reset-seed-sql.mjs > /tmp/hub-id-reset-seed.sql
//   cd _workers/auth && npx wrangler d1 execute sk-hub-auth --remote --file=/tmp/hub-id-reset-seed.sql
//   rm -f /tmp/hub-id-reset-seed.sql

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const AUTH_DIR = resolve(HERE, "..");
const DATA_DIR = resolve(HERE, "../../hub-data");

export const SEED_SOURCE = "firebase_lazy";
const ITERATIONS = 100000;

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");

// 純粋な関数: hub_identities と既存の auth_credentials から、仮 credential の INSERT 文を作る（テスト用に分離）
//   identities … { identity_uid, account_uid, kind, email, email_verified, status } の配列
//   credentials … { uid, email } の配列（すでに auth_credentials にある行）
//   opts.now … 秒。opts.salt() / opts.hash() … 16 バイト / 32 バイトの Uint8Array を返す関数（省略時は crypto.randomBytes）
//   戻り値: { statements: [{ uid, email, sql }], skipped: [{ reason }] }
export function buildSeedStatements({ identities, credentials, now, salt = () => randomBytes(16), hash = () => randomBytes(32) }) {
  const nowSec = Math.floor(Number.isFinite(now) ? now : Date.now() / 1000);
  const credUids = new Set((credentials || []).map((c) => String(c.uid || "")));
  const credEmails = new Set((credentials || []).map((c) => String(c.email || "").trim().toLowerCase()));
  const statements = [];
  const skipped = [];
  for (const row of identities || []) {
    const uid = String(row.identity_uid || "");
    const email = String(row.email || "").trim().toLowerCase();
    if (row.kind !== "hub_id") { skipped.push({ reason: "not-hub-id" }); continue; }
    if (row.status !== "active") { skipped.push({ reason: "disabled" }); continue; }
    if (!uid || !email) { skipped.push({ reason: "no-email" }); continue; }
    if (credUids.has(uid)) { skipped.push({ reason: "credential-exists" }); continue; }
    if (credEmails.has(email)) { skipped.push({ reason: "email-credential-exists" }); continue; }
    const s = b64url(salt());
    const h = b64url(hash());
    if (!/^[A-Za-z0-9_-]{22}$/.test(s) || !/^[A-Za-z0-9_-]{43}$/.test(h)) throw new Error("invalid random value length");
    const q = (v) => "'" + String(v).replace(/'/g, "''") + "'";
    const sql = "INSERT OR IGNORE INTO auth_credentials (uid, email, scheme, iterations, salt, password_hash, source, created_at, updated_at) "
      + `VALUES (${q(uid)}, ${q(email)}, 'pbkdf2-sha256', ${ITERATIONS}, ${q(s)}, ${q(h)}, ${q(SEED_SOURCE)}, ${nowSec}, ${nowSec});`;
    statements.push({ uid, email, sql });
  }
  return { statements, skipped };
}

function d1Query(dir, db, sql) {
  const out = execFileSync("wrangler", ["d1", "execute", db, "--remote", "--json", "--command", sql], {
    cwd: dir, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 120000
  });
  const start = out.indexOf("[");
  if (start < 0) throw new Error("unexpected wrangler output");
  const parsed = JSON.parse(out.slice(start));
  return (parsed[0] && parsed[0].results) || [];
}

function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.error("usage: node _workers/auth/scripts/hub-id-reset-seed-sql.mjs > /tmp/hub-id-reset-seed.sql");
    console.error("  reads sk-hub-data.hub_identities and sk-hub-auth.auth_credentials (SELECT only) and prints INSERT OR IGNORE statements.");
    process.exit(0);
  }
  const identities = d1Query(DATA_DIR, "sk-hub-data",
    "SELECT identity_uid, account_uid, kind, email, email_verified, status FROM hub_identities ORDER BY created_at ASC");
  const credentials = d1Query(AUTH_DIR, "sk-hub-auth", "SELECT uid, email FROM auth_credentials");
  const { statements, skipped } = buildSeedStatements({ identities, credentials });
  for (const s of statements) process.stdout.write(s.sql + "\n");
  // 集計だけを標準エラーへ（uid・メールは出さない）
  const counts = skipped.reduce((m, x) => ((m[x.reason] = (m[x.reason] || 0) + 1), m), {});
  console.error(`seed statements: ${statements.length} / identities: ${identities.length} / existing credentials: ${credentials.length} / skipped: ${JSON.stringify(counts)}`);
  if (statements.length) console.error("NOTE: stdout には uid・メールアドレスが入ります。ファイルに保存したら、実行後に必ず消してください。");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();

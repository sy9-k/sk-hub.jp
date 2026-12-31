// Timetable（時間割の配信）— 管理者が「参加している人」から 1 人を外すときの joins の対象（純粋な関数。Firebase・DOM なし）
//   Phase 5-D-2（PR #273 確認点 #3）:
//   メールの配信先を外しても、その人の joins（時間割を開いて名前・アイコンを書いた記録）が残っていると
//   GET /me/timetables（メール宛 ∪ joins）は届け続ける。画面の文言「この人の画面から配信した時間割と連絡が消えます」と
//   一致させるため、メールが一致する joins も一緒に外す（uid の一致も含む）。
//   person … 一覧の行 { uid?, email, ... }／joins … listJoins・adminCache.joins の配列（{ uid, email, ... }）
//   戻り値 … removeJoin を呼ぶ相手の配列（{ uid?, email }）
export function joinTargetsForRemoval(person, joins) {
  const targets = [];
  if (person && person.uid) targets.push(person);
  const email = String((person && person.email) || "").toLowerCase();
  if (email) {
    for (const j of joins || []) {
      if (!j || !j.uid) continue;
      if (person && j.uid === person.uid) continue;
      if (String(j.email || "").toLowerCase() === email) targets.push({ uid: j.uid, email: j.email || "" });
    }
  }
  // uid も一致する joins も無い（配信先のメールだけの行）… 従来どおり removeJoin を 1 回呼ぶ
  //   （Firestore は受け取り箱の tids を外す・API は uid が無いので何もしない＝publish の emails 更新で外れている）
  if (!targets.length && person) targets.push(person);
  return targets;
}

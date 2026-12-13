import Foundation
import FirebaseFirestore

/// 課題をつくるときの入力
struct AssignmentDraft {
    var kind: AssignmentKind = .wordtest
    var title = ""
    var set: WordSet
    var count = 10
    var format: QuizFormat = .auto
    var due: Date?
    var published = true
    var noCopy = false
}

/// 先生が見る、1 人分の提出
struct TeachSubmission: Identifiable, Equatable {
    let id: String              // 提出・採点の ID
    var name: String
    var score: SubmissionScore
    var dataJSON: String
    var submittedAt: Date?
    var updatedAt: Date?
    var grade: TeacherGrade?

    var asSubmission: Submission { Submission(score: score, dataJSON: dataJSON, submittedAt: submittedAt) }

    /// 単語帳の課題で、生徒が送ってきた進み具合
    var progress: [String: Int] {
        guard let raw = dataJSON.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
              let p = obj["progress"] as? [String: Any] else { return [:] }
        return p.compactMapValues { ($0 as? NSNumber)?.intValue }
    }
}

extension TeacherService {
    // MARK: 課題をつくる

    /// 単語帳・小テストを配る。書きこみの形は Web 版 `cloud.saveAssignment` と同じ
    func createAssignment(_ cid: String, _ draft: AssignmentDraft) async throws {
        let words: [[String: Any]] = draft.set.words.map { w in
            var d: [String: Any] = ["w": w.w, "m": w.m]
            if let r = w.r, !r.isEmpty { d["r"] = r }
            if let ex = w.ex, !ex.isEmpty { d["ex"] = ex }
            if let exm = w.exm, !exm.isEmpty { d["exm"] = exm }
            if let c = w.c, !c.isEmpty { d["c"] = c }
            if let one = w.one { d["one"] = one }
            return d
        }
        guard !words.isEmpty else { throw ClassService.ServiceError.message("単語が入っていない単語帳です。") }
        guard words.count <= 1000 else { throw ClassService.ServiceError.message("単語が多すぎます（1000 語まで）。") }

        var set: [String: Any] = ["title": String(draft.set.title.prefix(60)), "lang": draft.set.lang, "description": draft.set.description ?? "", "words": words]
        if draft.set.lang == "custom" {
            set["langName"] = draft.set.langName ?? ""
            set["speech"] = draft.set.speech ?? ""
        }
        let typed = draft.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let title = String((typed.isEmpty ? draft.set.title : typed).prefix(80))
        guard !title.isEmpty else { throw ClassService.ServiceError.message("課題の名前を入れてください。") }

        let ts = FieldValue.serverTimestamp()
        var body: [String: Any] = [
            "kind": draft.kind.rawValue, "title": title,
            "due": draft.due.map { Timestamp(date: $0) } ?? NSNull(),
            "published": draft.published, "resultsOpen": false, "noCopy": draft.noCopy,
            "set": set, "createdAt": ts, "updatedAt": ts
        ]
        if draft.kind == .wordtest {
            body["test"] = ["count": max(1, min(draft.count, words.count, 100)), "format": draft.format.rawValue]
        }
        try await db.collection("studyClasses").document(cid).collection("assignments").document(Self.newID()).setData(body)
    }

    // MARK: 提出と採点

    func submissions(_ cid: String, _ aid: String) async throws -> [TeachSubmission] {
        let base = db.collection("studyClasses").document(cid).collection("assignments").document(aid)
        let subs = try await base.collection("submissions").getDocuments()
        let grades = try await base.collection("grades").getDocuments()
        var g: [String: TeacherGrade] = [:]
        for d in grades.documents {
            let x = d.data()
            g[d.documentID] = TeacherGrade(ok: (x["ok"] as? NSNumber)?.intValue ?? 0, total: (x["total"] as? NSNumber)?.intValue ?? 0,
                                           pct: (x["pct"] as? NSNumber)?.intValue ?? 0, note: x["note"] as? String ?? "")
        }
        return subs.documents.map { doc in
            let d = doc.data()
            let s = d["score"] as? [String: Any] ?? [:]
            return TeachSubmission(
                id: doc.documentID, name: d["name"] as? String ?? "",
                score: SubmissionScore(ok: (s["ok"] as? NSNumber)?.intValue ?? 0, total: (s["total"] as? NSNumber)?.intValue ?? 0, pct: (s["pct"] as? NSNumber)?.intValue ?? 0),
                dataJSON: d["data"] as? String ?? "{}",
                submittedAt: (d["submittedAt"] as? Timestamp)?.dateValue(), updatedAt: (d["updatedAt"] as? Timestamp)?.dateValue(),
                grade: g[doc.documentID]
            )
        }
    }

    /// 採点を保存する。小テストは生徒の端末で採点ずみなので、その点数にひとことを添える
    func saveGrade(_ cid: String, _ aid: String, slot: String, ok: Int, total: Int, note: String) async throws {
        let pct = total > 0 ? Int((Double(ok) / Double(total) * 100).rounded()) : 0
        let body: [String: Any] = [
            "ok": ok, "total": total, "pct": pct, "marks": "{}",
            "note": String(note.trimmingCharacters(in: .whitespacesAndNewlines).prefix(1000)),
            "gradedAt": FieldValue.serverTimestamp()
        ]
        try await db.collection("studyClasses").document(cid).collection("assignments").document(aid).collection("grades").document(slot).setData(body)
    }

    /// 提出をやり直せるようにする（提出と採点を消す）
    func resetSubmission(_ cid: String, _ aid: String, slot: String) async throws {
        let base = db.collection("studyClasses").document(cid).collection("assignments").document(aid)
        let b = db.batch()
        b.deleteDocument(base.collection("submissions").document(slot))
        b.deleteDocument(base.collection("grades").document(slot))
        try await b.commit()
    }
}

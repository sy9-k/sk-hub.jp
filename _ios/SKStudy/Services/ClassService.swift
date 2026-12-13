import Foundation
import FirebaseAuth
import FirebaseFirestore

/// クラス・課題・提出・採点（生徒の側）。Web 版 `study/cloud.js` と `study/org.js` の生徒の部分と同じ読み書き。
///   権限は y-filter の `systems/firestore.rules`（SK Study）。書きこみの形はルールで細かく決まっているので、項目を足さないこと。
@MainActor
final class ClassService: ObservableObject {
    enum ServiceError: LocalizedError {
        case notSignedIn
        case badCode
        case teacherCode
        case closed
        case notFound
        case tooLarge
        case message(String)

        var errorDescription: String? {
            switch self {
            case .notSignedIn: return "ログインしていません。"
            case .badCode: return "コードが見つかりません。"
            case .teacherCode: return "先生用のコードは、まだアプリでは使えません。Web 版（sk-hub.jp/study）で入ってください。"
            case .closed: return "入れませんでした（このコードはもう使われているか、停止されているか、参加の受け付けが終わっているかもしれません）。"
            case .notFound: return "見つかりませんでした。"
            case .tooLarge: return "提出する内容が大きすぎます。"
            case .message(let s): return s
            }
        }
    }

    private var db: Firestore { Firestore.firestore() }
    private var uid: String? { Auth.auth().currentUser?.uid }
    /// 提出・採点の ID（クラスごと）
    private var slots: [String: String] = [:]

    static func normalize(_ raw: String) -> String {
        String(raw.precomposedStringWithCompatibilityMapping.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) })
    }

    /// 失敗の理由を、人に読める文にする
    static func explain(_ error: Error) -> String {
        if let e = error as? ServiceError { return e.errorDescription ?? "失敗しました。" }
        let ns = error as NSError
        if ns.domain == FirestoreErrorDomain {
            switch ns.code {
            case FirestoreErrorCode.permissionDenied.rawValue: return "権限がありません（クラスから外されたか、招待・接続が切れているかもしれません）。"
            case FirestoreErrorCode.unavailable.rawValue, FirestoreErrorCode.deadlineExceeded.rawValue: return "ネットワークにつながっていません。"
            default: break
            }
        }
        return error.localizedDescription
    }

    // MARK: 参加

    /// 専用コードを調べる
    func lookup(_ raw: String) async throws -> JoinInfo {
        let code = Self.normalize(raw)
        guard code.count == 6 else { throw ServiceError.badCode }
        let snap: DocumentSnapshot
        do {
            snap = try await db.collection("studyJoinCodes").document(code).getDocument()
        } catch {
            throw error
        }
        guard snap.exists, let d = snap.data() else { throw ServiceError.badCode }
        if let sid = d["schoolId"] as? String, let pid = d["personId"] as? String {
            let role = d["role"] as? String ?? "student"
            if role == "teacher" { throw ServiceError.teacherCode }
            return .org(code: code, schoolId: sid, personId: pid, role: role,
                        personName: d["personName"] as? String ?? "", schoolName: d["schoolName"] as? String ?? "")
        }
        if let cid = d["classId"] as? String, let pid = d["profileId"] as? String {
            return .profile(code: code, classId: cid, profileId: pid, profileName: d["profileName"] as? String ?? "",
                            className: d["className"] as? String ?? "", teacherName: d["teacherName"] as? String ?? "")
        }
        throw ServiceError.badCode
    }

    /// コードで参加する（書きこみは、ルールの決まりどおり 1 回のバッチで）
    func join(_ info: JoinInfo) async throws {
        guard let uid else { throw ServiceError.notSignedIn }
        let ts = FieldValue.serverTimestamp()
        let b = db.batch()
        switch info {
        case .org(let code, let sid, let pid, let role, _, let schoolName):
            b.updateData(["claimedBy": uid, "claimedAt": ts, "updatedAt": ts],
                         forDocument: db.collection("studySchools").document(sid).collection("people").document(pid))
            let linkRef = db.collection("accounts").document(uid).collection("studyOrgs").document(sid)
            // 同じ学校の別の役割（先生など）の目印があれば残す
            let old = (try? await linkRef.getDocument())?.data()
            let other = role == "teacher" ? "student" : "teacher"
            var link: [String: Any] = ["schoolName": schoolName, "personId": pid, "role": role, "\(role)Pid": pid, "code": code, "joinedAt": ts]
            if let keep = Self.linkPid(old, other), !keep.isEmpty { link["\(other)Pid"] = keep }
            b.setData(link, forDocument: linkRef)
        case .profile(let code, let cid, let pid, let profileName, let className, let teacherName):
            b.setData(["name": profileName, "code": code, "profileId": pid, "joinedAt": ts],
                      forDocument: db.collection("studyClasses").document(cid).collection("members").document(uid))
            b.updateData(["claimedBy": uid, "claimedAt": ts, "updatedAt": ts],
                         forDocument: db.collection("studyClasses").document(cid).collection("profiles").document(pid))
            b.setData(["name": className, "teacherName": teacherName, "joinedAt": ts, "profileId": pid, "profileName": profileName],
                      forDocument: db.collection("accounts").document(uid).collection("studyClasses").document(cid))
        }
        do {
            try await b.commit()
        } catch {
            let ns = error as NSError
            if ns.domain == FirestoreErrorDomain, ns.code == FirestoreErrorCode.permissionDenied.rawValue { throw ServiceError.closed }
            throw error
        }
        slots.removeAll()
    }

    /// 目印（accounts/{uid}/studyOrgs/{sid}）の、role のユーザーの ID
    static func linkPid(_ link: [String: Any]?, _ role: String) -> String? {
        guard let link else { return nil }
        if let p = link["\(role)Pid"] as? String, !p.isEmpty { return p }
        if (link["role"] as? String) == role, let p = link["personId"] as? String, !p.isEmpty { return p }
        return nil
    }

    // MARK: クラス

    /// 自分が入っているクラス（学校の名簿の生徒として + 従来の参加）
    func myClasses() async throws -> [ClassRef] {
        guard let uid else { throw ServiceError.notSignedIn }
        var out: [ClassRef] = []
        var seen = Set<String>()

        let orgs = try await db.collection("accounts").document(uid).collection("studyOrgs").getDocuments()
        for org in orgs.documents {
            guard let pid = Self.linkPid(org.data(), "student") else { continue }
            let list = try? await db.collection("studySchools").document(org.documentID)
                .collection("people").document(pid).collection("classes").getDocuments()
            for c in list?.documents ?? [] {
                let d = c.data()
                guard (d["role"] as? String) == "student", seen.insert(c.documentID).inserted else { continue }
                out.append(ClassRef(id: c.documentID, name: d["className"] as? String ?? "", viaOrg: true))
            }
        }

        let legacy = try await db.collection("accounts").document(uid).collection("studyClasses").getDocuments()
        for c in legacy.documents {
            guard seen.insert(c.documentID).inserted else { continue }
            let d = c.data()
            out.append(ClassRef(id: c.documentID, name: d["name"] as? String ?? "", teacherName: d["teacherName"] as? String ?? "", viaOrg: false))
        }
        return out.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// クラスの名前・担任の名前
    func classInfo(_ cid: String) async throws -> (name: String, teacherName: String) {
        let snap = try await db.collection("studyClasses").document(cid).getDocument()
        guard let d = snap.data() else { throw ServiceError.notFound }
        return (d["name"] as? String ?? "", d["teacherName"] as? String ?? "")
    }

    func announcements(_ cid: String) async throws -> [ClassNotice] {
        let snap = try await db.collection("studyClasses").document(cid).collection("announcements").getDocuments()
        let list = snap.documents.map { doc -> ClassNotice in
            let d = doc.data()
            return ClassNotice(id: doc.documentID, title: d["title"] as? String ?? "", body: d["body"] as? String ?? "",
                               pinned: d["pinned"] as? Bool ?? false, createdAt: (d["createdAt"] as? Timestamp)?.dateValue())
        }
        return list.sorted {
            if $0.pinned != $1.pinned { return $0.pinned }
            return ($0.createdAt ?? .distantPast) > ($1.createdAt ?? .distantPast)
        }
    }

    // MARK: 課題

    func publishedAssignments(_ cid: String) async throws -> [Assignment] {
        let snap = try await db.collection("studyClasses").document(cid).collection("assignments")
            .whereField("published", isEqualTo: true).getDocuments()
        return snap.documents.compactMap { Self.assignment(cid: cid, id: $0.documentID, data: $0.data()) }
            .sorted { ($0.createdAt ?? .distantPast) > ($1.createdAt ?? .distantPast) }
    }

    private static func assignment(cid: String, id: String, data d: [String: Any]) -> Assignment? {
        guard let kind = AssignmentKind(rawValue: d["kind"] as? String ?? "") else { return nil }
        var set: WordSet?
        if let s = d["set"] as? [String: Any] {
            let words = (s["words"] as? [[String: Any]] ?? []).compactMap(word)
            set = WordSet(
                id: "cls-\(cid)-\(id)",
                title: s["title"] as? String ?? (d["title"] as? String ?? ""),
                lang: s["lang"] as? String ?? "custom",
                langName: s["langName"] as? String,
                speech: s["speech"] as? String,
                description: s["description"] as? String,
                words: words,
                source: "class"
            )
        }
        let test = d["test"] as? [String: Any]
        let print = d["print"] as? [String: Any]
        return Assignment(
            id: id,
            kind: kind,
            title: d["title"] as? String ?? "",
            due: (d["due"] as? Timestamp)?.dateValue(),
            published: d["published"] as? Bool ?? false,
            resultsOpen: d["resultsOpen"] as? Bool ?? false,
            set: set,
            testCount: (test?["count"] as? NSNumber)?.intValue ?? 10,
            testFormat: QuizFormat(rawValue: test?["format"] as? String ?? "auto") ?? .auto,
            isExam: print?["exam"] as? Bool ?? false,
            createdAt: (d["createdAt"] as? Timestamp)?.dateValue()
        )
    }

    private static func word(_ d: [String: Any]) -> Word? {
        guard let w = d["w"] as? String, let m = d["m"] as? String else { return nil }
        var one: Bool?
        if let b = d["one"] as? Bool { one = b } else if let n = d["one"] as? NSNumber { one = n.intValue != 0 }
        return Word(w: w, m: m, r: d["r"] as? String, ex: d["ex"] as? String, exm: d["exm"] as? String, c: d["c"] as? [String], one: one)
    }

    // MARK: 提出・採点

    /// 提出・採点の ID。生徒プロファイルがあればその ID、学校の名簿ならユーザーの ID（在籍に slotId があればそれ）、なければ UID
    private func slot(_ cid: String) async -> String? {
        guard let uid else { return nil }
        if let s = slots[cid] { return s }
        var id = uid
        if let snap = try? await db.collection("accounts").document(uid).collection("studyClasses").document(cid).getDocument(),
           let pid = snap.data()?["profileId"] as? String, !pid.isEmpty {
            id = pid
        }
        if id == uid,
           let cls = (try? await db.collection("studyClasses").document(cid).getDocument())?.data(),
           (cls["orgModel"] as? Bool) == true, let sid = cls["schoolId"] as? String,
           let link = (try? await db.collection("accounts").document(uid).collection("studyOrgs").document(sid).getDocument())?.data(),
           let pid = Self.linkPid(link, "student") {
            id = pid
            if let en = (try? await db.collection("studyClasses").document(cid).collection("enrollments").document(pid).getDocument())?.data(),
               let s = en["slotId"] as? String, !s.isEmpty {
                id = s
            }
        }
        slots[cid] = id
        return id
    }

    /// クラスの中での、自分の名前
    private func myName(_ cid: String) async -> String {
        guard let uid else { return "生徒" }
        if let d = (try? await db.collection("accounts").document(uid).collection("studyClasses").document(cid).getDocument())?.data(),
           let n = (d["profileName"] as? String) ?? (d["name"] as? String), !n.isEmpty {
            return n
        }
        if let cls = (try? await db.collection("studyClasses").document(cid).getDocument())?.data(),
           (cls["orgModel"] as? Bool) == true, let sid = cls["schoolId"] as? String,
           let link = (try? await db.collection("accounts").document(uid).collection("studyOrgs").document(sid).getDocument())?.data(),
           let pid = Self.linkPid(link, "student"),
           let p = (try? await db.collection("studySchools").document(sid).collection("people").document(pid).getDocument())?.data(),
           let n = p["name"] as? String, !n.isEmpty {
            return n
        }
        return Auth.auth().currentUser?.displayName ?? "生徒"
    }

    func mySubmission(_ cid: String, _ aid: String) async throws -> Submission? {
        guard let slot = await slot(cid) else { throw ServiceError.notSignedIn }
        let snap = try await db.collection("studyClasses").document(cid).collection("assignments").document(aid)
            .collection("submissions").document(slot).getDocument()
        guard let d = snap.data() else { return nil }
        let s = d["score"] as? [String: Any] ?? [:]
        return Submission(
            score: SubmissionScore(ok: (s["ok"] as? NSNumber)?.intValue ?? 0, total: (s["total"] as? NSNumber)?.intValue ?? 0, pct: (s["pct"] as? NSNumber)?.intValue ?? 0),
            dataJSON: d["data"] as? String ?? "{}",
            submittedAt: (d["submittedAt"] as? Timestamp)?.dateValue()
        )
    }

    /// 結果が公開されていなければ nil
    func myGrade(_ cid: String, _ aid: String) async -> TeacherGrade? {
        guard let slot = await slot(cid) else { return nil }
        guard let snap = try? await db.collection("studyClasses").document(cid).collection("assignments").document(aid)
            .collection("grades").document(slot).getDocument(), let d = snap.data() else { return nil }
        return TeacherGrade(ok: (d["ok"] as? NSNumber)?.intValue ?? 0, total: (d["total"] as? NSNumber)?.intValue ?? 0,
                            pct: (d["pct"] as? NSNumber)?.intValue ?? 0, note: d["note"] as? String ?? "")
    }

    /// 提出する。小テストは 1 回だけ。単語帳は update: true で進み具合を送り直せる
    func submit(_ cid: String, _ aid: String, ok: Int, total: Int, data: [String: Any], update: Bool) async throws {
        guard let slot = await slot(cid) else { throw ServiceError.notSignedIn }
        guard let raw = try? JSONSerialization.data(withJSONObject: data), let json = String(data: raw, encoding: .utf8) else {
            throw ServiceError.message("提出する内容を作れませんでした。")
        }
        guard json.count <= 200_000 else { throw ServiceError.tooLarge }
        let name = String((await myName(cid)).prefix(40))
        let pct = total > 0 ? Int((Double(ok) / Double(total) * 100).rounded()) : 0
        let ts = FieldValue.serverTimestamp()
        var body: [String: Any] = ["name": name.isEmpty ? "生徒" : name, "score": ["ok": ok, "total": total, "pct": pct], "data": json, "updatedAt": ts]
        let ref = db.collection("studyClasses").document(cid).collection("assignments").document(aid).collection("submissions").document(slot)
        if update {
            try await ref.updateData(body)
        } else {
            body["submittedAt"] = ts
            try await ref.setData(body)
        }
    }
}

import Foundation
import FirebaseAuth
import FirebaseFirestore

/// 先生として入っている学校（accounts/{uid}/studyOrgs/{sid} の teacherPid）
struct TeacherOrg: Identifiable, Hashable {
    let id: String              // 学校の ID
    var schoolName: String
    var personId: String        // 学校の名簿での、自分のユーザーの ID
}

/// 先生が見るクラス
struct TeachClass: Identifiable, Hashable {
    let id: String
    var name: String
    var teacherName: String
    var schoolId: String
    var schoolName: String
    var orgModel: Bool
    /// 従来のクラスの参加コード（組織モデルのクラスは持たない）
    var joinCode: String
    var canEdit: Bool
}

/// 生徒の名簿の 1 件
struct RosterEntry: Identifiable, Hashable {
    let id: String              // 組織モデル: ユーザーの ID / 従来: プロファイルの ID
    var name: String
    var claimed: Bool
    /// 従来のクラスで、まだ使われていない専用コード
    var code: String
    /// 提出・採点の ID（組織モデルでふつうはユーザーの ID。従来はプロファイルの ID）
    var slotId: String
}

/// 学校の名簿の 1 件（クラスに入れる候補）
struct SchoolPerson: Identifiable, Hashable {
    let id: String
    var name: String
    var role: String
    var claimed: Bool
    var active: Bool
}

/// 先生が見る課題（提出の数つき）
struct TeachAssignment: Identifiable, Equatable {
    var assignment: Assignment
    var submissionCount: Int?
    var id: String { assignment.id }
}

/// 先生の機能（クラスの作成・お知らせ・課題の公開・名簿）。Web 版 `study/org.js`・`study/cloud.js`・`study/teach.js` の先生の部分と同じ読み書き。
///   書きこみの形は y-filter の `systems/firestore.rules`（SK Study）で細かく決まっているので、項目を足さないこと。
@MainActor
final class TeacherService: ObservableObject {
    @Published private(set) var orgs: [TeacherOrg] = []
    @Published private(set) var isLegacyTeacher = false
    @Published private(set) var checked = false
    /// 先生のプロファイルで選んでいる学校（nil なら、すべて）
    @Published var activeSchool: String?
    var scopedOrgs: [TeacherOrg] { activeSchool == nil ? orgs : orgs.filter { $0.id == activeSchool } }

    var isTeacher: Bool { !orgs.isEmpty || isLegacyTeacher }

    var db: Firestore { Firestore.firestore() }
    var uid: String? { Auth.auth().currentUser?.uid }
    /// 1 回の書きこみで確かめに使えるアクセスの上限があるので、まとめて書くときは何人かずつに分ける（Web 版 org.js の BATCH）
    private static let batchSize = 6

    private static let hex = Array("0123456789abcdef")
    static func newID() -> String { String((0..<20).map { _ in hex.randomElement()! }) }

    /// 先生かどうかを確かめる
    func refresh() async {
        guard let uid else { orgs = []; isLegacyTeacher = false; checked = true; return }
        var found: [TeacherOrg] = []
        if let snap = try? await db.collection("accounts").document(uid).collection("studyOrgs").getDocuments() {
            for doc in snap.documents {
                let d = doc.data()
                guard let pid = ClassService.linkPid(d, "teacher") else { continue }
                found.append(TeacherOrg(id: doc.documentID, schoolName: d["schoolName"] as? String ?? "", personId: pid))
            }
        }
        orgs = found.sorted { $0.schoolName.localizedStandardCompare($1.schoolName) == .orderedAscending }
        let legacy = try? await db.collection("studyTeachers").document(uid).getDocument()
        isLegacyTeacher = legacy?.exists ?? false
        checked = true
    }

    func clear() { orgs = []; isLegacyTeacher = false; checked = false }

    // MARK: クラス

    private static func teachClass(_ id: String, _ d: [String: Any], canEdit: Bool) -> TeachClass {
        TeachClass(id: id, name: d["name"] as? String ?? "", teacherName: d["teacherName"] as? String ?? "",
                   schoolId: d["schoolId"] as? String ?? "", schoolName: d["schoolName"] as? String ?? "",
                   orgModel: d["orgModel"] as? Bool ?? false, joinCode: d["joinCode"] as? String ?? "", canEdit: canEdit)
    }

    /// 自分が担任のクラス（組織モデル）と、自分が作った従来のクラス
    func classes() async throws -> [TeachClass] {
        guard let uid else { throw ClassService.ServiceError.notSignedIn }
        var out: [TeachClass] = []
        var seen = Set<String>()
        for org in scopedOrgs {
            let list = try? await db.collection("studySchools").document(org.id).collection("people").document(org.personId)
                .collection("classes").getDocuments()
            for c in list?.documents ?? [] {
                guard (c.data()["role"] as? String) == "teacher", seen.insert(c.documentID).inserted else { continue }
                // 消されたクラスなどは飛ばす
                guard let snap = try? await db.collection("studyClasses").document(c.documentID).getDocument(), let d = snap.data() else { continue }
                out.append(Self.teachClass(c.documentID, d, canEdit: true))
            }
        }
        if isLegacyTeacher && activeSchool == nil {
            let snap = try await db.collection("studyClasses").whereField("ownerUid", isEqualTo: uid).getDocuments()
            for doc in snap.documents where seen.insert(doc.documentID).inserted {
                out.append(Self.teachClass(doc.documentID, doc.data(), canEdit: true))
            }
        }
        return out.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    func getClass(_ cid: String) async throws -> TeachClass {
        let snap = try await db.collection("studyClasses").document(cid).getDocument()
        guard let d = snap.data() else { throw ClassService.ServiceError.notFound }
        return Self.teachClass(cid, d, canEdit: true)
    }

    private func teacherName(in org: TeacherOrg) async -> String {
        let snap = try? await db.collection("studySchools").document(org.id).collection("people").document(org.personId).getDocument()
        let n = (snap?.data()?["name"] as? String) ?? ""
        return n.isEmpty ? (Auth.auth().currentUser?.displayName ?? "先生") : n
    }

    /// 学校の中に、クラスを作る（自分が担任になる）。Web 版 org.createOrgClass と同じ書きこみ
    func createClass(name: String, in org: TeacherOrg) async throws -> String {
        guard let uid else { throw ClassService.ServiceError.notSignedIn }
        let n = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
        guard !n.isEmpty else { throw ClassService.ServiceError.message("クラスの名前を入れてください。") }
        let me = String((await teacherName(in: org)).prefix(40))
        let cid = Self.newID()
        let ts = FieldValue.serverTimestamp()
        let b = db.batch()
        b.setData([
            "ownerUid": uid, "name": n, "teacherName": me, "schoolId": org.id, "schoolName": String(org.schoolName.prefix(60)),
            "orgModel": true, "createdAt": ts, "updatedAt": ts
        ], forDocument: db.collection("studyClasses").document(cid))
        b.setData(["personId": org.personId, "name": me, "addedBy": uid, "addedAt": ts],
                  forDocument: db.collection("studyClasses").document(cid).collection("teachers").document(org.personId))
        b.setData(["className": n, "role": "teacher", "addedAt": ts],
                  forDocument: db.collection("studySchools").document(org.id).collection("people").document(org.personId).collection("classes").document(cid))
        try await b.commit()
        return cid
    }

    func renameClass(_ cid: String, to name: String) async throws {
        let n = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
        guard !n.isEmpty else { throw ClassService.ServiceError.message("クラスの名前を入れてください。") }
        try await db.collection("studyClasses").document(cid).updateData(["name": n, "updatedAt": FieldValue.serverTimestamp()])
    }

    // MARK: お知らせ

    func announcements(_ cid: String) async throws -> [ClassNotice] {
        let snap = try await db.collection("studyClasses").document(cid).collection("announcements").getDocuments()
        return snap.documents.map { doc in
            let d = doc.data()
            return ClassNotice(id: doc.documentID, title: d["title"] as? String ?? "", body: d["body"] as? String ?? "",
                               pinned: d["pinned"] as? Bool ?? false, createdAt: (d["createdAt"] as? Timestamp)?.dateValue())
        }.sorted {
            if $0.pinned != $1.pinned { return $0.pinned }
            return ($0.createdAt ?? .distantPast) > ($1.createdAt ?? .distantPast)
        }
    }

    /// 新しいお知らせを作る（existing が nil）、または直す
    func saveNotice(_ cid: String, existing: ClassNotice?, title: String, body: String, pinned: Bool) async throws {
        let t = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        guard !t.isEmpty else { throw ClassService.ServiceError.message("題名を入れてください。") }
        let b = String(body.trimmingCharacters(in: .whitespacesAndNewlines).prefix(2000))
        let ts = FieldValue.serverTimestamp()
        let col = db.collection("studyClasses").document(cid).collection("announcements")
        if let existing {
            // 作った日は変えない（ルールが、変わっていないことを確かめる）
            try await col.document(existing.id).updateData(["title": t, "body": b, "pinned": pinned, "updatedAt": ts])
        } else {
            try await col.document(Self.newID()).setData(["title": t, "body": b, "pinned": pinned, "createdAt": ts, "updatedAt": ts])
        }
    }

    func deleteNotice(_ cid: String, _ nid: String) async throws {
        try await db.collection("studyClasses").document(cid).collection("announcements").document(nid).delete()
    }

    // MARK: 課題

    /// 配った課題すべて（公開していないものも）と、提出の数
    func assignments(_ cid: String) async throws -> [TeachAssignment] {
        let snap = try await db.collection("studyClasses").document(cid).collection("assignments").getDocuments()
        let list = snap.documents.compactMap { ClassService.assignment(cid: cid, id: $0.documentID, data: $0.data()) }
            .sorted { ($0.createdAt ?? .distantPast) > ($1.createdAt ?? .distantPast) }
        var out: [TeachAssignment] = []
        for a in list {
            let subs = try? await db.collection("studyClasses").document(cid).collection("assignments").document(a.id).collection("submissions").getDocuments()
            out.append(TeachAssignment(assignment: a, submissionCount: subs?.documents.count))
        }
        return out
    }

    /// 公開する・やめる / 結果を公開（返却）する・やめる
    func setFlag(_ cid: String, _ aid: String, published: Bool? = nil, resultsOpen: Bool? = nil) async throws {
        var patch: [String: Any] = ["updatedAt": FieldValue.serverTimestamp()]
        if let published { patch["published"] = published }
        if let resultsOpen { patch["resultsOpen"] = resultsOpen }
        try await db.collection("studyClasses").document(cid).collection("assignments").document(aid).updateData(patch)
    }

    /// 課題を、提出・採点ごと削除する
    func deleteAssignment(_ cid: String, _ aid: String) async throws {
        let ref = db.collection("studyClasses").document(cid).collection("assignments").document(aid)
        let subs = try await ref.collection("submissions").getDocuments()
        let grades = try await ref.collection("grades").getDocuments()
        let refs = subs.documents.map(\.reference) + grades.documents.map(\.reference) + [ref]
        var i = 0
        while i < refs.count {
            let b = db.batch()
            for r in refs[i..<min(i + 400, refs.count)] { b.deleteDocument(r) }
            try await b.commit()
            i += 400
        }
    }

    // MARK: 生徒の名簿

    /// クラスの生徒。組織モデルは在籍（名簿からの）、従来は生徒プロファイル
    func roster(_ cls: TeachClass) async throws -> [RosterEntry] {
        let col = db.collection("studyClasses").document(cls.id)
        if cls.orgModel {
            let en = try await col.collection("enrollments").getDocuments()
            let people = try? await db.collection("studySchools").document(cls.schoolId).collection("people").getDocuments()
            var claimed: [String: Bool] = [:]
            for p in people?.documents ?? [] { claimed[p.documentID] = (p.data()["claimedBy"] as? String) != nil }
            return en.documents.map {
                let d = $0.data()
                let slot = (d["slotId"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? $0.documentID
                return RosterEntry(id: $0.documentID, name: d["name"] as? String ?? "", claimed: claimed[$0.documentID] ?? false, code: "", slotId: slot)
            }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        }
        let snap = try await col.collection("profiles").getDocuments()
        return snap.documents.map {
            let d = $0.data()
            let by = d["claimedBy"] as? String
            return RosterEntry(id: $0.documentID, name: d["name"] as? String ?? "", claimed: by != nil, code: by == nil ? (d["code"] as? String ?? "") : "", slotId: $0.documentID)
        }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// 学校の名簿の生徒（クラスに入れる候補）
    func schoolStudents(_ schoolId: String) async throws -> [SchoolPerson] {
        let snap = try await db.collection("studySchools").document(schoolId).collection("people").getDocuments()
        return snap.documents.compactMap { doc -> SchoolPerson? in
            let d = doc.data()
            guard (d["role"] as? String) == "student" else { return nil }
            return SchoolPerson(id: doc.documentID, name: d["name"] as? String ?? "", role: "student",
                                claimed: (d["claimedBy"] as? String) != nil, active: (d["status"] as? String ?? "active") == "active")
        }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// 名簿から、生徒をクラスに入れる（在籍と、本人の classes を同じ書きこみで）。入れた人数を返す
    func enroll(_ cls: TeachClass, people: [SchoolPerson]) async throws -> Int {
        guard let uid else { throw ClassService.ServiceError.notSignedIn }
        let have = (try? await db.collection("studyClasses").document(cls.id).collection("enrollments").getDocuments())?.documents.map(\.documentID) ?? []
        let already = Set(have)
        let todo = people.filter { $0.role == "student" && $0.active && !already.contains($0.id) }
        var i = 0
        while i < todo.count {
            let b = db.batch()
            for p in todo[i..<min(i + Self.batchSize, todo.count)] {
                let ts = FieldValue.serverTimestamp()
                b.setData(["personId": p.id, "name": String(p.name.prefix(40)), "addedBy": uid, "addedAt": ts],
                          forDocument: db.collection("studyClasses").document(cls.id).collection("enrollments").document(p.id))
                b.setData(["className": cls.name, "role": "student", "addedAt": ts],
                          forDocument: db.collection("studySchools").document(cls.schoolId).collection("people").document(p.id).collection("classes").document(cls.id))
            }
            try await b.commit()
            i += Self.batchSize
        }
        return todo.count
    }

    /// クラスから外す（提出した答えは残る）
    func unenroll(_ cls: TeachClass, personId: String) async throws {
        let b = db.batch()
        b.deleteDocument(db.collection("studyClasses").document(cls.id).collection("enrollments").document(personId))
        b.deleteDocument(db.collection("studySchools").document(cls.schoolId).collection("people").document(personId).collection("classes").document(cls.id))
        try await b.commit()
    }
}

import Foundation
import FirebaseAuth
import FirebaseFirestore

/// 総合管理者が持つ学校
struct AdminSchool: Identifiable, Hashable {
    let id: String
    var name: String
}

/// 名簿の 1 人（総合管理者が見る）
struct AdminPerson: Identifiable, Hashable {
    let id: String
    var name: String
    var role: String            // student / teacher
    var claimed: Bool
    var suspended: Bool
}

/// 作ったばかりのユーザーと専用コード
struct IssuedCode: Identifiable, Hashable {
    let id: String              // ユーザーの ID
    var name: String
    var code: String
}

/// 学校のクラス（総合管理者が見る）
struct AdminClass: Identifiable, Hashable {
    let id: String
    var name: String
    var teacherName: String
}

/// 学校の総合管理者の機能。Web 版 `study/org.js`（名簿・専用コード）と `study/cloud.js`（学校）と同じ読み書き。
///   書きこみの形は y-filter の `systems/firestore.rules`（SK Study）で細かく決まっているので、項目を足さないこと。
@MainActor
final class AdminService: ObservableObject {
    @Published private(set) var isAdmin = false
    @Published private(set) var checked = false

    private var db: Firestore { Firestore.firestore() }
    private var uid: String? { Auth.auth().currentUser?.uid }
    private static let batchSize = 6
    private static let codeChars = Array("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")

    static func newCode() -> String { String((0..<6).map { _ in codeChars.randomElement()! }) }

    func refresh() async {
        guard let uid else { isAdmin = false; checked = true; return }
        let snap = try? await db.collection("studyAdmins").document(uid).getDocument()
        isAdmin = snap?.exists ?? false
        checked = true
    }

    func clear() { isAdmin = false; checked = false }

    private func trim(_ s: String, _ n: Int) -> String {
        String(s.trimmingCharacters(in: .whitespacesAndNewlines).prefix(n))
    }

    // MARK: 学校

    func schools() async throws -> [AdminSchool] {
        guard let uid else { throw ClassService.ServiceError.notSignedIn }
        let snap = try await db.collection("studySchools").whereField("ownerUid", isEqualTo: uid).getDocuments()
        return snap.documents.map { AdminSchool(id: $0.documentID, name: $0.data()["name"] as? String ?? "") }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    func createSchool(name: String) async throws {
        guard let uid else { throw ClassService.ServiceError.notSignedIn }
        let n = trim(name, 60)
        guard !n.isEmpty else { throw ClassService.ServiceError.message("学校の名前を入れてください。") }
        let ts = FieldValue.serverTimestamp()
        try await db.collection("studySchools").document(TeacherService.newID())
            .setData(["ownerUid": uid, "name": n, "createdAt": ts, "updatedAt": ts])
    }

    func renameSchool(_ school: AdminSchool, to name: String) async throws {
        let n = trim(name, 60)
        guard !n.isEmpty else { throw ClassService.ServiceError.message("学校の名前を入れてください。") }
        try await db.collection("studySchools").document(school.id).updateData(["name": n, "updatedAt": FieldValue.serverTimestamp()])
    }

    // MARK: 名簿

    func people(_ school: AdminSchool) async throws -> [AdminPerson] {
        let snap = try await db.collection("studySchools").document(school.id).collection("people").getDocuments()
        return snap.documents.map { doc in
            let d = doc.data()
            return AdminPerson(id: doc.documentID, name: d["name"] as? String ?? "", role: d["role"] as? String ?? "student",
                               claimed: (d["claimedBy"] as? String) != nil, suspended: (d["status"] as? String ?? "active") != "active")
        }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// まだ使われていない人の専用コード（人の ID → コード）
    func codes(_ school: AdminSchool, for people: [AdminPerson]) async -> [String: String] {
        var out: [String: String] = [:]
        for p in people where !p.claimed {
            let snap = try? await db.collection("studySchools").document(school.id).collection("people").document(p.id)
                .collection("secret").document("code").getDocument()
            if let c = snap?.data()?["code"] as? String { out[p.id] = c }
        }
        return out
    }

    private func setCode(_ b: WriteBatch, _ school: AdminSchool, pid: String, role: String, name: String, code: String) {
        guard let uid else { return }
        let ts = FieldValue.serverTimestamp()
        b.setData(["code": code, "updatedAt": ts],
                  forDocument: db.collection("studySchools").document(school.id).collection("people").document(pid).collection("secret").document("code"))
        b.setData(["schoolId": school.id, "personId": pid, "role": role, "personName": name, "schoolName": school.name,
                   "ownerUid": uid, "createdAt": ts],
                  forDocument: db.collection("studyJoinCodes").document(code))
    }

    /// 名前（複数）から、ユーザーと専用コードを作る。コードが重なったら作り直す
    func createPeople(_ school: AdminSchool, role: String, names: [String]) async throws -> [IssuedCode] {
        var seen = Set<String>()
        let list = names.map { trim($0, 40) }.filter { !$0.isEmpty && seen.insert($0).inserted }
        var made: [IssuedCode] = []
        var i = 0
        while i < list.count {
            let group = Array(list[i..<min(i + Self.batchSize, list.count)])
            var done = false
            for attempt in 0..<5 where !done {
                let items = group.map { IssuedCode(id: TeacherService.newID(), name: $0, code: Self.newCode()) }
                if Set(items.map(\.code)).count != items.count { continue }
                let b = db.batch()
                for it in items {
                    let ts = FieldValue.serverTimestamp()
                    b.setData(["name": it.name, "role": role, "claimedBy": NSNull(), "status": "active", "createdAt": ts, "updatedAt": ts],
                              forDocument: db.collection("studySchools").document(school.id).collection("people").document(it.id))
                    setCode(b, school, pid: it.id, role: role, name: it.name, code: it.code)
                }
                do { try await b.commit(); made += items; done = true } catch {
                    // コードが重なったときも拒まれる。作り直す
                    if attempt == 4 { throw error }
                }
            }
            i += Self.batchSize
        }
        return made
    }

    /// 名前を変える。まだ使われていない人は、専用コードも新しくなる（コードに名前が入っているため）。新しいコードを返す
    func rename(_ school: AdminSchool, person: AdminPerson, to name: String) async throws -> String? {
        let n = trim(name, 40)
        guard !n.isEmpty else { throw ClassService.ServiceError.message("名前を入れてください。") }
        if person.claimed {
            try await db.collection("studySchools").document(school.id).collection("people").document(person.id)
                .updateData(["name": n, "updatedAt": FieldValue.serverTimestamp()])
            return nil
        }
        return try await reissue(school, person: person, name: n)
    }

    /// 専用コードを作り直す（前のコードは使えなくなる。まだ使われていない人だけ）
    func reissue(_ school: AdminSchool, person: AdminPerson, name: String? = nil) async throws -> String {
        if person.claimed { throw ClassService.ServiceError.message("もう使われているユーザーのコードは作り直せません。先に結びつけを外してください。") }
        let n = name ?? person.name
        let personRef = db.collection("studySchools").document(school.id).collection("people").document(person.id)
        let old = try? await personRef.collection("secret").document("code").getDocument()
        let oldCode = old?.data()?["code"] as? String
        for attempt in 0..<5 {
            let code = Self.newCode()
            let b = db.batch()
            b.updateData(["name": n, "updatedAt": FieldValue.serverTimestamp()], forDocument: personRef)
            setCode(b, school, pid: person.id, role: person.role, name: n, code: code)
            if let oldCode { b.deleteDocument(db.collection("studyJoinCodes").document(oldCode)) }
            do { try await b.commit(); return code } catch { if attempt == 4 { throw error } }
        }
        throw ClassService.ServiceError.message("コードを作れませんでした。もう一度お試しください。")
    }

    /// 停止する・戻す（停止すると、その人は使えなくなる。提出は残る）
    func setSuspended(_ school: AdminSchool, person: AdminPerson, _ suspended: Bool) async throws {
        try await db.collection("studySchools").document(school.id).collection("people").document(person.id)
            .updateData(["status": suspended ? "suspended" : "active", "updatedAt": FieldValue.serverTimestamp()])
    }

    /// 結びつけを外す（名簿・クラスの在籍・提出は残る）。新しいコードを返す
    func release(_ school: AdminSchool, person: AdminPerson) async throws -> String {
        let code = Self.newCode()
        let b = db.batch()
        b.updateData(["claimedBy": NSNull(), "claimedAt": NSNull(), "updatedAt": FieldValue.serverTimestamp()],
                     forDocument: db.collection("studySchools").document(school.id).collection("people").document(person.id))
        setCode(b, school, pid: person.id, role: person.role, name: person.name, code: code)
        try await b.commit()
        return code
    }

    /// 名簿から消す（入っているクラスの在籍・担任も外れる。提出は残る）
    func delete(_ school: AdminSchool, person: AdminPerson) async throws {
        let personRef = db.collection("studySchools").document(school.id).collection("people").document(person.id)
        let classes = try await personRef.collection("classes").getDocuments()
        for c in classes.documents {
            let role = c.data()["role"] as? String ?? "student"
            let b = db.batch()
            b.deleteDocument(db.collection("studyClasses").document(c.documentID).collection(role == "teacher" ? "teachers" : "enrollments").document(person.id))
            b.deleteDocument(c.reference)
            try await b.commit()
        }
        let old = try? await personRef.collection("secret").document("code").getDocument()
        let b = db.batch()
        if let oldCode = old?.data()?["code"] as? String { b.deleteDocument(db.collection("studyJoinCodes").document(oldCode)) }
        b.deleteDocument(personRef.collection("secret").document("code"))
        b.deleteDocument(personRef)
        try await b.commit()
    }

    // MARK: クラス

    func classes(_ school: AdminSchool) async throws -> [AdminClass] {
        let snap = try await db.collection("studyClasses").whereField("schoolId", isEqualTo: school.id).getDocuments()
        return snap.documents.map { AdminClass(id: $0.documentID, name: $0.data()["name"] as? String ?? "", teacherName: $0.data()["teacherName"] as? String ?? "") }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// クラスの担任の人の ID
    func teacherIDs(_ cls: AdminClass) async throws -> Set<String> {
        let snap = try await db.collection("studyClasses").document(cls.id).collection("teachers").getDocuments()
        return Set(snap.documents.map(\.documentID))
    }

    func addTeacher(_ school: AdminSchool, cls: AdminClass, person: AdminPerson) async throws {
        guard let uid else { throw ClassService.ServiceError.notSignedIn }
        let ts = FieldValue.serverTimestamp()
        let b = db.batch()
        b.setData(["personId": person.id, "name": String(person.name.prefix(40)), "addedBy": uid, "addedAt": ts],
                  forDocument: db.collection("studyClasses").document(cls.id).collection("teachers").document(person.id))
        b.setData(["className": cls.name, "role": "teacher", "addedAt": ts],
                  forDocument: db.collection("studySchools").document(school.id).collection("people").document(person.id).collection("classes").document(cls.id))
        try await b.commit()
    }

    func removeTeacher(_ school: AdminSchool, cls: AdminClass, personId: String) async throws {
        let b = db.batch()
        b.deleteDocument(db.collection("studyClasses").document(cls.id).collection("teachers").document(personId))
        b.deleteDocument(db.collection("studySchools").document(school.id).collection("people").document(personId).collection("classes").document(cls.id))
        try await b.commit()
    }
}

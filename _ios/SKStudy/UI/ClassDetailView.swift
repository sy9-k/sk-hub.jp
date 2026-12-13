import SwiftUI

private struct AssignmentRow: Identifiable {
    let assignment: Assignment
    var submission: Submission?
    var id: String { assignment.id }
}

/// 1 つのクラス: お知らせと、配られた課題
struct ClassDetailView: View {
    @EnvironmentObject var classes: ClassService
    let ref: ClassRef

    @State private var teacherName = ""
    @State private var notices: [ClassNotice] = []
    @State private var rows: [AssignmentRow] = []
    @State private var loading = true
    @State private var errorText: String?

    var body: some View {
        List {
            if let errorText {
                Section { Text(errorText).font(.footnote).foregroundStyle(.red) }
            }

            if !notices.isEmpty {
                Section("お知らせ") {
                    ForEach(notices) { n in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                if n.pinned { Image(systemName: "pin.fill").font(.caption).foregroundStyle(.orange) }
                                Text(n.title).font(.headline)
                            }
                            if !n.body.isEmpty { Text(n.body).font(.subheadline).foregroundStyle(.secondary) }
                        }
                        .padding(.vertical, 2)
                    }
                }
            }

            Section("課題") {
                if loading && rows.isEmpty {
                    HStack(spacing: 12) { ProgressView(); Text("読み込み中…") }
                } else if rows.isEmpty {
                    Text("配られた課題はありません。").foregroundStyle(.secondary)
                }
                ForEach(rows) { row in
                    NavigationLink {
                        AssignmentView(cid: ref.id, assignment: row.assignment) { Task { await load() } }
                    } label: {
                        AssignmentRowView(assignment: row.assignment, submission: row.submission)
                    }
                }
            }
        }
        .navigationTitle(ref.name.isEmpty ? "クラス" : ref.name)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        if let info = try? await classes.classInfo(ref.id) { teacherName = info.teacherName }
        notices = (try? await classes.announcements(ref.id)) ?? []
        do {
            let list = try await classes.publishedAssignments(ref.id)
            var out: [AssignmentRow] = []
            for a in list {
                let sub = try? await classes.mySubmission(ref.id, a.id)
                out.append(AssignmentRow(assignment: a, submission: sub))
            }
            rows = out
            errorText = nil
        } catch {
            errorText = ClassService.explain(error)
        }
    }
}

private struct AssignmentRowView: View {
    let assignment: Assignment
    let submission: Submission?

    private var late: Bool {
        guard let due = assignment.due else { return false }
        return due < Date() && submission == nil
    }

    private var status: String {
        if assignment.kind == .words {
            if let s = submission { return "覚えた \(s.score.ok) / \(s.score.total) 語" }
            return "まだ学習していません"
        }
        return submission == nil ? "未提出" : "提出ずみ"
    }

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: assignment.kindIcon)
                .foregroundStyle(Color.skBlue)
                .frame(width: 32)
            VStack(alignment: .leading, spacing: 3) {
                Text(assignment.title)
                HStack(spacing: 8) {
                    Text(assignment.kindName)
                        .font(.caption2.bold())
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Color.skBlue.opacity(0.12), in: Capsule())
                    if let due = assignment.due {
                        Text("締め切り \(due.formatted(.dateTime.month().day().hour().minute()))")
                            .font(.caption).foregroundStyle(late ? Color.red : Color.secondary)
                    }
                }
                Label(status, systemImage: submission == nil ? "circle.dashed" : "checkmark.circle.fill")
                    .font(.caption)
                    .foregroundStyle(submission == nil ? (late ? Color.red : Color.secondary) : Color.green)
            }
        }
    }
}

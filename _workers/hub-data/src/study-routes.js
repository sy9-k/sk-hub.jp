// SK Hub Data（data.sk-hub.jp）— Phase 4-C: SK Study API のルート表
//
// worker.js の matchAuthRoute() から呼ばれる。パス → { methods, handle } を返す（該当なしは null）。
// 認証（dual verify の Bearer）は worker.js が経路が当たってから 1 回だけ行い、ここには principal が渡ってくる。
// パラメータは decodeURIComponent し、失敗したら ""（各ハンドラの検証で 400 invalid-* になる）。
// ルートの順番は、固定のパス（join-code・reset・submissions・grades など）を先、[^/]+ を後ろにする。

import {
  handleListMyClasses, handleGetMyClass, handlePutMyClass, handleDeleteMyClass,
  handleListMyStaff, handleGetMyStaff, handlePutMyStaff, handleDeleteMyStaff,
  handleListMyOrgs, handleGetMyOrg, handlePutMyOrg, handleDeleteMyOrg,
  handleGetMyRecord, handlePutMyRecord, handleDeleteMyRecord,
  handleJoinStudy, handleRedeemStaffCode
} from "./study-self.js";
import {
  handleListTeacherApps, handleGetTeacherApp, handlePutTeacherApp, handlePatchTeacherApp, handleDeleteTeacherApp,
  handleListTeachers, handleGetTeacher, handlePutTeacher, handleDeleteTeacher,
  handleListContentEditors, handleGetContentEditor, handlePutContentEditor, handleDeleteContentEditor,
  handleListAdmins, handleGetAdmin, handlePutAdmin, handleDeleteAdmin,
  handleListStaffCodes, handleGetStaffCode, handleCreateStaffCode, handleDeleteStaffCode,
  handleGetJoinCode, handleDeleteJoinCode,
  handleListSkContent, handleGetSkContent, handlePutSkContent, handleDeleteSkContent,
  handleListSkDrafts, handleGetSkDraft, handlePutSkDraft, handleDeleteSkDraft,
  handleListSchools, handleCreateSchool, handleGetSchool, handlePatchSchool, handleDeleteSchool,
  handleListPeople, handleGetPerson, handleCreatePeople, handlePatchPerson, handleDeletePerson,
  handleGetPersonCode, handleReissuePersonCode, handleListPersonClasses,
  handleListSchoolStaff, handleGetSchoolStaff, handlePatchSchoolStaff, handleDeleteSchoolStaff
} from "./study-org.js";
import {
  handleListClasses, handleCreateClass, handleGetClass, handlePatchClass, handleDeleteClass, handleRenewClassCode,
  handleListClassMembers, handleGetClassMember, handleDeleteClassMember,
  handleListClassProfiles, handleGetClassProfile, handleCreateClassProfiles, handlePatchClassProfile,
  handleResetClassProfile, handleDeleteClassProfile,
  handleListClassTeachers, handleAddClassTeachers, handleDeleteClassTeacher,
  handleListClassEnrollments, handleAddClassEnrollments, handleDeleteClassEnrollment,
  handleListAnnouncements, handleGetAnnouncement, handleCreateAnnouncement, handlePatchAnnouncement, handleDeleteAnnouncement,
  handleListAssignments, handleGetAssignment, handleCreateAssignment, handlePatchAssignment, handleDeleteAssignment,
  handleListSubmissions, handleGetSubmission, handleCreateSubmission, handlePatchSubmission, handleDeleteSubmission,
  handleListGrades, handleGetGrade, handlePutGrade, handleDeleteGrade
} from "./study-class.js";

function dec(s) {
  try { return decodeURIComponent(s); } catch { return ""; }
}

// [パターン, パラメータ名の配列, { メソッド: ハンドラ }]
const ROUTES = [
  // ---------- 本人のデータ（/me/study/*） ----------
  [/^\/me\/study\/classes$/, [], { GET: handleListMyClasses }],
  [/^\/me\/study\/classes\/([^/]+)$/, ["cid"], { GET: handleGetMyClass, PUT: handlePutMyClass, DELETE: handleDeleteMyClass }],
  [/^\/me\/study\/staff$/, [], { GET: handleListMyStaff }],
  [/^\/me\/study\/staff\/([^/]+)$/, ["sid"], { GET: handleGetMyStaff, PUT: handlePutMyStaff, DELETE: handleDeleteMyStaff }],
  [/^\/me\/study\/orgs$/, [], { GET: handleListMyOrgs }],
  [/^\/me\/study\/orgs\/([^/]+)$/, ["sid"], { GET: handleGetMyOrg, PUT: handlePutMyOrg, DELETE: handleDeleteMyOrg }],
  [/^\/me\/study\/records\/([^/]+)$/, ["ctxName"], { GET: handleGetMyRecord, PUT: handlePutMyRecord, DELETE: handleDeleteMyRecord }],

  // ---------- 参加・コード ----------
  [/^\/study\/join$/, [], { POST: handleJoinStudy }],
  [/^\/study\/staff-codes$/, [], { GET: handleListStaffCodes, POST: handleCreateStaffCode }],
  [/^\/study\/staff-codes\/([^/]+)\/redeem$/, ["code"], { POST: handleRedeemStaffCode }],
  [/^\/study\/staff-codes\/([^/]+)$/, ["code"], { GET: handleGetStaffCode, DELETE: handleDeleteStaffCode }],
  [/^\/study\/join-codes\/([^/]+)$/, ["code"], { GET: handleGetJoinCode, DELETE: handleDeleteJoinCode }],

  // ---------- 指導者・編集者・総合管理者 ----------
  [/^\/study\/teacher-apps$/, [], { GET: handleListTeacherApps }],
  [/^\/study\/teacher-apps\/([^/]+)$/, ["uid"], { GET: handleGetTeacherApp, PUT: handlePutTeacherApp, PATCH: handlePatchTeacherApp, DELETE: handleDeleteTeacherApp }],
  [/^\/study\/teachers$/, [], { GET: handleListTeachers }],
  [/^\/study\/teachers\/([^/]+)$/, ["uid"], { GET: handleGetTeacher, PUT: handlePutTeacher, DELETE: handleDeleteTeacher }],
  [/^\/study\/content-editors$/, [], { GET: handleListContentEditors }],
  [/^\/study\/content-editors\/([^/]+)$/, ["uid"], { GET: handleGetContentEditor, PUT: handlePutContentEditor, DELETE: handleDeleteContentEditor }],
  [/^\/study\/admins$/, [], { GET: handleListAdmins }],
  [/^\/study\/admins\/([^/]+)$/, ["uid"], { GET: handleGetAdmin, PUT: handlePutAdmin, DELETE: handleDeleteAdmin }],

  // ---------- SK認定コンテンツ ----------
  [/^\/study\/sk-content$/, [], { GET: handleListSkContent }],
  [/^\/study\/sk-content\/([^/]+)$/, ["docId"], { GET: handleGetSkContent, PUT: handlePutSkContent, DELETE: handleDeleteSkContent }],
  [/^\/study\/sk-drafts$/, [], { GET: handleListSkDrafts }],
  [/^\/study\/sk-drafts\/([^/]+)$/, ["docId"], { GET: handleGetSkDraft, PUT: handlePutSkDraft, DELETE: handleDeleteSkDraft }],

  // ---------- 学校（組織モデル） ----------
  [/^\/study\/schools$/, [], { GET: handleListSchools, POST: handleCreateSchool }],
  [/^\/study\/schools\/([^/]+)$/, ["sid"], { GET: handleGetSchool, PATCH: handlePatchSchool, DELETE: handleDeleteSchool }],
  [/^\/study\/schools\/([^/]+)\/people$/, ["sid"], { GET: handleListPeople, POST: handleCreatePeople }],
  [/^\/study\/schools\/([^/]+)\/people\/([^/]+)\/code$/, ["sid", "pid"], { GET: handleGetPersonCode, POST: handleReissuePersonCode }],
  [/^\/study\/schools\/([^/]+)\/people\/([^/]+)\/classes$/, ["sid", "pid"], { GET: handleListPersonClasses }],
  [/^\/study\/schools\/([^/]+)\/people\/([^/]+)$/, ["sid", "pid"], { GET: handleGetPerson, PATCH: handlePatchPerson, DELETE: handleDeletePerson }],
  [/^\/study\/schools\/([^/]+)\/staff$/, ["sid"], { GET: handleListSchoolStaff }],
  [/^\/study\/schools\/([^/]+)\/staff\/([^/]+)$/, ["sid", "uid"], { GET: handleGetSchoolStaff, PATCH: handlePatchSchoolStaff, DELETE: handleDeleteSchoolStaff }],

  // ---------- クラス ----------
  [/^\/study\/classes$/, [], { GET: handleListClasses, POST: handleCreateClass }],
  [/^\/study\/classes\/([^/]+)\/join-code$/, ["cid"], { POST: handleRenewClassCode }],
  [/^\/study\/classes\/([^/]+)\/members$/, ["cid"], { GET: handleListClassMembers }],
  [/^\/study\/classes\/([^/]+)\/members\/([^/]+)$/, ["cid", "uid"], { GET: handleGetClassMember, DELETE: handleDeleteClassMember }],
  [/^\/study\/classes\/([^/]+)\/profiles$/, ["cid"], { GET: handleListClassProfiles, POST: handleCreateClassProfiles }],
  [/^\/study\/classes\/([^/]+)\/profiles\/([^/]+)\/reset$/, ["cid", "pid"], { POST: handleResetClassProfile }],
  [/^\/study\/classes\/([^/]+)\/profiles\/([^/]+)$/, ["cid", "pid"], { GET: handleGetClassProfile, PATCH: handlePatchClassProfile, DELETE: handleDeleteClassProfile }],
  [/^\/study\/classes\/([^/]+)\/teachers$/, ["cid"], { GET: handleListClassTeachers, POST: handleAddClassTeachers }],
  [/^\/study\/classes\/([^/]+)\/teachers\/([^/]+)$/, ["cid", "pid"], { DELETE: handleDeleteClassTeacher }],
  [/^\/study\/classes\/([^/]+)\/enrollments$/, ["cid"], { GET: handleListClassEnrollments, POST: handleAddClassEnrollments }],
  [/^\/study\/classes\/([^/]+)\/enrollments\/([^/]+)$/, ["cid", "pid"], { DELETE: handleDeleteClassEnrollment }],
  [/^\/study\/classes\/([^/]+)\/announcements$/, ["cid"], { GET: handleListAnnouncements, POST: handleCreateAnnouncement }],
  [/^\/study\/classes\/([^/]+)\/announcements\/([^/]+)$/, ["cid", "nid"], { GET: handleGetAnnouncement, PATCH: handlePatchAnnouncement, DELETE: handleDeleteAnnouncement }],
  [/^\/study\/classes\/([^/]+)\/assignments$/, ["cid"], { GET: handleListAssignments, POST: handleCreateAssignment }],
  [/^\/study\/classes\/([^/]+)\/assignments\/([^/]+)\/submissions$/, ["cid", "aid"], { GET: handleListSubmissions }],
  [/^\/study\/classes\/([^/]+)\/assignments\/([^/]+)\/submissions\/([^/]+)$/, ["cid", "aid", "sid"], { GET: handleGetSubmission, POST: handleCreateSubmission, PATCH: handlePatchSubmission, DELETE: handleDeleteSubmission }],
  [/^\/study\/classes\/([^/]+)\/assignments\/([^/]+)\/grades$/, ["cid", "aid"], { GET: handleListGrades }],
  [/^\/study\/classes\/([^/]+)\/assignments\/([^/]+)\/grades\/([^/]+)$/, ["cid", "aid", "sid"], { GET: handleGetGrade, PUT: handlePutGrade, DELETE: handleDeleteGrade }],
  [/^\/study\/classes\/([^/]+)\/assignments\/([^/]+)$/, ["cid", "aid"], { GET: handleGetAssignment, PATCH: handlePatchAssignment, DELETE: handleDeleteAssignment }],
  [/^\/study\/classes\/([^/]+)$/, ["cid"], { GET: handleGetClass, PATCH: handlePatchClass, DELETE: handleDeleteClass }]
];

// パスに一致する Study の経路を返す: { methods: ["GET", ...], handle: (c) => Promise<Response> }
export function matchStudyRoute(path) {
  if (!path.startsWith("/study/") && path !== "/study" && !path.startsWith("/me/study/")) return null;
  for (const [re, names, methods] of ROUTES) {
    const m = re.exec(path);
    if (!m) continue;
    const params = {};
    for (let i = 0; i < names.length; i++) params[names[i]] = dec(m[i + 1]);
    const allowed = Object.keys(methods);
    return {
      methods: allowed,
      handle: (c) => methods[c.method]({ ...c, ...params })
    };
  }
  return null;
}

export const STUDY_ROUTE_COUNT = ROUTES.length;

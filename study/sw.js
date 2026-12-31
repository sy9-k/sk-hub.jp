// SK Study のサービスワーカー（ホーム画面に追加したとき・オフラインでも開けるように）
// 試作のあいだは変更が多いので、/study/ の中は通信優先（オフラインのときだけキャッシュ）。直してもすぐ届く
// アイコンの書体（Google Fonts）はキャッシュ優先（オフラインでもアイコンが消えないように）
// アクセスチェック（/frameworks/）・アカウント（/assets/hub/）・Firestore などほかのサイトはキャッシュしない
const CACHE_NAME = 'study-v65';
const urlsToCache = [
  '/study/',
  '/study/index.html',
  '/study/study.css',
  '/study/app.js',
  '/study/store.js',
  '/study/i18n.js',
  '/study/grade.js',
  '/study/share.js',
  '/study/speech.js',
  '/study/print.js',
  '/study/printfmt.js',
  '/study/maker.js',
  '/study/classroom.js',
  '/study/keyboard.js',
  '/study/records.js',
  '/study/invite-pdf.js',
  '/study/cloud.js',
  '/study/api.js',
  '/study/org.js',
  '/study/org-migrate.js',
  '/study/gemini.js',
  '/study/judge.js',
  '/study/teach.js',
  '/study/select.js',
  '/study/teach-dash.js',
  '/study/teach-school.js',
  '/study/sets.json',
  '/study/courses.json',
  '/study/courses/ko-1.json',
  '/study/courses/ko-2.json',
  '/study/courses/ko-3.json',
  '/study/courses/ko-4.json',
  '/study/courses/ko-5.json',
  '/study/courses/ja-1.json',
  '/study/courses/ja-2.json',
  '/study/courses/ja-3.json',
  '/study/courses/ja-4.json',
  '/study/courses/ja-5.json',
  '/study/course.js',
  '/study/content-edit.js',
  '/study/icon.svg',
  '/study/manifest.json',
  '/study/ico/icon-192.png',
  '/study/guide/login.jpg',
  '/study/guide/menu.jpg',
  '/study/guide/acct-code.jpg',
  '/study/guide/dlg-class.jpg',
  '/study/guide/dlg-school.jpg',
  '/study/guide/dlg-staff.jpg',
  '/study/guide/profiles.jpg',
  '/study/ico/icon-512.png',
  '/study/ico/icon-192-maskable.png',
  '/study/ico/icon-512-maskable.png',
  '/study/ico/apple-touch-icon.png',
  '/assets/fonts.js'
];
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(urlsToCache.map((url) => new Request(url, { cache: 'reload' }))))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) => Promise.all(names.map((name) => (name.startsWith('study-') && name !== CACHE_NAME ? caches.delete(name) : null))))
  );
  self.clients.claim();
});

function put(request, response) {
  if (response && (response.status === 200 || response.type === 'opaque')) {
    const copy = response.clone();
    caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // 書体: キャッシュ優先
  if (FONT_HOSTS.includes(url.hostname)) {
    event.respondWith(caches.match(event.request).then((hit) => hit || fetch(event.request).then((res) => put(event.request, res))));
    return;
  }
  if (url.origin !== self.location.origin || url.pathname.startsWith('/frameworks/') || url.pathname.startsWith('/assets/hub/')) return;

  // /study/ の中と、ページ本体: 通信優先。オフラインのときだけキャッシュ（ページはホームにもどす）
  if (event.request.mode === 'navigate' || url.pathname.startsWith('/study/')) {
    // 通信優先。ただし 4 秒たっても返事がなく、キャッシュがあるときはキャッシュを出す（電波が弱いときに白い画面で固まらないように）
    const lookup = () => caches.match(event.request, { ignoreSearch: true }).then((hit) => hit || (event.request.mode === 'navigate' ? caches.match('/study/') : undefined));
    const net = fetch(event.request).then((res) => put(event.request, res)).catch(() => lookup().then((hit) => hit || Response.error()));
    const slow = new Promise((resolve) => setTimeout(resolve, 4000)).then(lookup).then((hit) => hit || new Promise(() => {}));
    event.respondWith(Promise.race([net, slow]));
    return;
  }

  // それ以外（サイト共通の小さな部品）: キャッシュ優先。なければ取りに行ってキャッシュする
  event.respondWith(caches.match(event.request).then((hit) => hit || fetch(event.request).then((res) => put(event.request, res))));
});

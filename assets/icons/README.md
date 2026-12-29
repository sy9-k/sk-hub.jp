# アイコンのフォント（Material Symbols Rounded のサブセット）

- `material-symbols-rounded.woff2` … Google の **Material Symbols Rounded**（Apache License 2.0）から、
  このサイトで使うアイコンだけを抜き出したもの（約 8 KB）。外部のフォント配信（Google Fonts）は読み込まない。
- 読み込みと見た目は `assets/icons.css`。マークアップは `<span class="msr" aria-hidden="true">search</span>`
  （塗りは `msr msr--fill`）。大きさは使う場所の CSS で `font-size`、色は `currentColor`。
- アイコンを足すときは、下の名前の一覧に足して、Google Fonts の CSS2 API の `icon_names=` で
  サブセットを作り直し、woff2 を置き換える:

```python
# Python 3（標準ライブラリのみ）
import re, urllib.request, pathlib
names = sorted("""account_circle add apps arrow_back ...""".split())  # ← 使う名前（英字の昇順）
url = ("https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@24,400,0..1,0"
       "&icon_names=" + ",".join(names) + "&display=block")
req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 Chrome/120"})
css = urllib.request.urlopen(req, timeout=30).read().decode()
woff2 = urllib.request.urlopen(re.search(r"url\((https[^)]+)\)", css).group(1), timeout=60).read()
pathlib.Path("assets/icons/material-symbols-rounded.woff2").write_bytes(woff2)
```

名前の一覧（2026-12-29 時点。サポートチャットの案A v2 で add_comment / arrow_upward / bookmark / content_copy / menu / mic / refresh / stop / thumb_down / thumb_up を追加）:

account_circle, account_circle_filled, add, add_comment, apps, arrow_back, arrow_downward, arrow_forward, arrow_outward, arrow_upward,
auto_awesome, bookmark, bookmark_border, build, chat_bubble, chat_bubble_outline, check, check_circle, check_circle_filled, check_circle_outline,
chevron_right, clear, close, code, computer, content_copy, contrast, database, delete, delete_outline,
description, download, email, expand_more, extension, file_download, get_app, gpp_good, grade, group,
help, help_outline, home, home_filled, https, info, insert_link, keyboard_voice, language, laptop,
launch, link, lock, lock_outline, logout, mail, mail_outline, markunread, menu, menu_book,
mic, mic_none, monitoring, navigate_next, notifications, notifications_none, open_in_new, passkey, people, people_alt,
people_outline, perm_identity, person, person_filled, person_outline, refresh, report_problem, save_alt, science, search,
shield, star, star_border, star_outline, stop, thumb_down, thumb_down_alt, thumb_down_filled, thumb_down_off, thumb_down_off_alt,
thumb_up, thumb_up_alt, thumb_up_filled, thumb_up_off, thumb_up_off_alt, tools_wrench, tune, turned_in, turned_in_not, update,
verified_user, warning, warning_amber, workspace_premium

※ 既存のアプリ（SK's Toolbox・Nagi・SK Study・SK Share・SK's Lab・管理画面）は、これまでどおり
`assets/fonts.js` の `data-icons` で Google Fonts の Material Symbols Rounded を読み込む（変更なし）。

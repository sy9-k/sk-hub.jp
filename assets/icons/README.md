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

名前の一覧（2026-12-19 時点）:

account_circle, add, apps, arrow_back, arrow_downward, arrow_forward, arrow_outward, auto_awesome, build,
chat_bubble, check, check_circle, chevron_right, close, code, computer, contrast, database, delete,
description, download, expand_more, extension, group, help, home, info, language, link, lock, logout, mail,
menu_book, monitoring, notifications, open_in_new, passkey, person, science, search, shield, star, tune,
update, verified_user, warning, workspace_premium

※ 既存のアプリ（SK's Toolbox・Nagi・SK Study・SK Share・SK's Lab・管理画面）は、これまでどおり
`assets/fonts.js` の `data-icons` で Google Fonts の Material Symbols Rounded を読み込む（変更なし）。

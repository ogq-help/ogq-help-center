#!/usr/bin/env python3
"""승인된 도움말 문서 초안을 kb.json에 넣는다.

운영자 화면 > 도움말 구멍 > '승인본 내려받기'로 받은 JSON 파일을 읽어
help_center/assets/kb.json의 articles 목록에 더한다.

    python3 tools/kb_apply.py ~/Downloads/kb_new_20261208_1530.json

- 넣기 전에 kb.json을 kb.json.bak으로 백업한다.
- 같은 제목의 문서가 이미 있으면 건너뛴다(두 번 눌러도 겹치지 않게).
- 새 문서 id는 기존 id 중 가장 큰 값 + 1부터 매긴다.
- 섹션(section_id)은 --section 으로 정하거나, 안 주면 목록에서 고르게 한다.

넣은 뒤에는 사람이 확인하고 올린다:
    git -C help_center add assets/kb.json && git -C help_center commit -m "도움말 문서 추가" && git -C help_center push
"""

import argparse
import json
import os
import shutil
import sys
from datetime import datetime, timezone


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def iso_now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def section_label(kb, s):
    """섹션 이름만으로는 어느 서비스 것인지 알 수 없어 카테고리 이름을 함께 보여 준다."""
    cats = {c.get("id"): c.get("name", "") for c in kb.get("categories", [])}
    return "%s › %s" % (cats.get(s.get("category_id"), "?"), s.get("name", ""))


def list_sections(kb):
    for s in kb.get("sections", []):
        print("  %-18s %s" % (s.get("id"), section_label(kb, s)))


def pick_section(kb, want):
    """섹션 고르기 — id가 가장 확실하다. 이름은 같은 것이 여러 개라 걸러 준다."""
    sections = kb.get("sections", [])
    if want:
        for s in sections:
            if str(s.get("id")) == str(want):
                return s
        hits = [s for s in sections if want == s.get("name") or want in section_label(kb, s)]
        if len(hits) == 1:
            return hits[0]
        if len(hits) > 1:
            print("'%s' 와 맞는 섹션이 여러 개입니다. --section 에 id를 넣어 주세요:" % want)
            for s in hits:
                print("  %-18s %s" % (s.get("id"), section_label(kb, s)))
            sys.exit(1)
        print("'%s' 와 맞는 섹션을 찾지 못했습니다." % want)
        if not sys.stdin.isatty():
            print("--section 에 아래 id 중 하나를 넣어 주세요:")
            list_sections(kb)
            sys.exit(1)

    if not sys.stdin.isatty():
        print("섹션을 정해야 합니다. --section 에 아래 id 중 하나를 넣어 주세요:")
        list_sections(kb)
        sys.exit(1)

    print("\n어느 섹션에 넣을까요?")
    for i, s in enumerate(sections, 1):
        print("  %2d) %s (id=%s)" % (i, section_label(kb, s), s.get("id")))
    while True:
        a = input("번호: ").strip()
        if a.isdigit() and 1 <= int(a) <= len(sections):
            return sections[int(a) - 1]
        print("번호를 다시 입력해 주세요.")


def main():
    ap = argparse.ArgumentParser(description="승인된 도움말 초안을 kb.json에 넣습니다.")
    ap.add_argument("input", nargs="?", help="운영자 화면에서 내려받은 JSON 파일")
    ap.add_argument("--kb", default=None, help="kb.json 경로 (기본: 이 스크립트 옆의 ../assets/kb.json)")
    ap.add_argument("--section", default=None, help="넣을 섹션 id (또는 겹치지 않는 이름). 안 주면 목록에서 고릅니다")
    ap.add_argument("--list-sections", action="store_true", help="넣을 수 있는 섹션 id를 보여 주고 끝냅니다")
    ap.add_argument("--dry-run", action="store_true", help="무엇이 들어갈지 보기만 하고 파일은 건드리지 않습니다")
    args = ap.parse_args()

    here = os.path.dirname(os.path.abspath(__file__))
    kb_path = args.kb or os.path.join(here, "..", "assets", "kb.json")
    kb_path = os.path.abspath(kb_path)

    if not os.path.exists(kb_path):
        sys.exit("kb.json을 찾지 못했습니다: %s" % kb_path)
    if not args.list_sections and not os.path.exists(args.input):
        sys.exit("내려받은 파일을 찾지 못했습니다: %s" % args.input)

    kb = load(kb_path)
    if args.list_sections:
        list_sections(kb)
        return

    payload = load(args.input)
    arts = payload.get("articles") or []
    if not arts:
        sys.exit("넣을 문서가 없습니다.")

    existing_titles = {str(a.get("title", "")).strip() for a in kb.get("articles", [])}
    next_id = max([int(a.get("id", 0)) for a in kb.get("articles", []) if str(a.get("id", "")).isdigit()] or [1000]) + 1

    section = pick_section(kb, args.section)
    sec_id = section.get("id")
    pos = max([int(a.get("position", 0) or 0) for a in kb.get("articles", []) if a.get("section_id") == sec_id] or [0])

    added, skipped = [], []
    for a in arts:
        title = str(a.get("title", "")).strip()
        if not title or not str(a.get("body", "")).strip():
            skipped.append((title or "(제목 없음)", "제목이나 본문이 비었습니다"))
            continue
        if title in existing_titles:
            skipped.append((title, "같은 제목의 문서가 이미 있습니다"))
            continue
        pos += 1
        now = iso_now()
        kb.setdefault("articles", []).append({
            "id": next_id,
            "section_id": sec_id,
            "title": title,
            "body": a.get("body", ""),
            "position": pos,
            "promoted": False,
            "created_at": now,
            "updated_at": now,
            "edited_at": now,
            "label_names": [],
        })
        existing_titles.add(title)
        added.append((next_id, title))
        next_id += 1

    print("\n넣을 섹션: %s (id=%s)" % (section.get("name"), sec_id))
    for i, t in added:
        print("  + [%s] %s" % (i, t))
    for t, why in skipped:
        print("  - %s — %s" % (t, why))

    if not added:
        print("\n새로 넣은 문서가 없습니다.")
        return
    if args.dry_run:
        print("\n(--dry-run이라 파일은 그대로 두었습니다)")
        return

    shutil.copyfile(kb_path, kb_path + ".bak")
    with open(kb_path, "w", encoding="utf-8") as f:
        json.dump(kb, f, ensure_ascii=False, indent=1)

    print("\nkb.json에 %d개를 넣었습니다. (백업: %s.bak)" % (len(added), os.path.basename(kb_path)))
    print("확인한 뒤 올리세요:")
    print("  git add assets/kb.json && git commit -m '도움말 문서 추가' && git push")
    print("올린 뒤 운영자 화면 '도움말 구멍'에서 '반영 완료로 표시'를 눌러 주세요.")


if __name__ == "__main__":
    main()

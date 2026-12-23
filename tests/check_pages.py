"""Static checks for the Russian and English pages (stdlib only, no network).

Every #anchor and local file must exist, ids must be unique, and both pages must have
the same sections and links, so that they keep saying the same things.

Run: python tests/check_pages.py
"""
import sys
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# Links that are meant to differ: the language switch and the resume in the page's own language.
OWN_LANGUAGE = {"en/", "../", "Karabek_Damir_Resume_RU.pdf", "Karabek_Damir_Resume_EN.pdf"}
INLINE = {"b", "br", "code", "em"}  # word order differs between the languages


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.path, self.ids, self.links, self.files, self.tags = path, [], [], [], []
        self.feed(path.read_text(encoding="utf-8"))

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag not in INLINE:
            self.tags.append((tag, a.get("class")))
        if "id" in a:
            self.ids.append(a["id"])
        if tag == "a":
            self.links.append(a.get("href") or "")
        self.files += [a["src"]] if a.get("src") else []
        self.files += [part.split()[0] for part in a.get("srcset", "").split(",") if part.strip()]

    def problems(self):
        yield from (f"duplicate id {i}" for i, n in Counter(self.ids).items() if n > 1)
        for link in self.links + self.files:
            if link.startswith("#"):
                if link[1:] not in self.ids:
                    yield f"broken anchor {link}"
            elif not link.startswith(("https://", "mailto:")):
                target = self.path.parent / link
                if not (target / "index.html" if target.is_dir() else target).is_file():
                    yield f"missing file {link!r}"

    def shared_links(self):
        links = (link.split("?")[0].removeprefix("../") if link != "../" else link for link in self.links)
        return Counter(link for link in links if link not in OWN_LANGUAGE)


def main():
    ru, en = Page(ROOT / "index.html"), Page(ROOT / "en" / "index.html")
    errors = [f"{p.path.relative_to(ROOT)}: {e}" for p in (ru, en) for e in p.problems()]
    if ru.ids != en.ids:
        errors.append(f"ids differ: {sorted(set(ru.ids) ^ set(en.ids)) or 'order'}")
    if ru.tags != en.tags:
        errors.append("the pages do not have the same elements in the same order")
    if ru.shared_links() != en.shared_links():
        errors.append(f"links differ: {(ru.shared_links() - en.shared_links()) + (en.shared_links() - ru.shared_links())}")
    print("\n".join(f"FAIL {e}" for e in errors) or f"OK: {len(ru.ids)} ids and {len(ru.links)} links on each page")
    return bool(errors)


if __name__ == "__main__":
    sys.exit(main())

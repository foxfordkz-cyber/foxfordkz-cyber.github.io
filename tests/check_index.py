"""Static sanity checks for index.html (stdlib only, no network).

Run: python3 tests/check_index.py
"""
from html.parser import HTMLParser
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
PROOF_LINKS = [
    "https://github.com/foxfordkz-cyber/stripe-wallet-service/blob/main/tests/test_orders_race.py",
    "https://github.com/foxfordkz-cyber/teamtrustgate/blob/main/deduplicator.py",
    "https://github.com/foxfordkz-cyber/agent-diff-guard/tree/main/evals/real",
]
REQUIRED_IDS = ["top", "story", "proof", "lab", "cases", "qadam", "saqbol", "rag", "ttg", "about", "contact", "rec"]


class Scan(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids, self.links, self.rec, self.proof_go = [], [], [], []
        self.skip_links = []
        self.depth_proof = None
        self.depth = 0
        self.in_skip = False

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        void = tag in {"img", "meta", "link", "input", "br", "source"}
        if not void:
            self.depth += 1
        if tag == "p" and "nojs-skip" in a.get("class", "").split():
            self.in_skip = True
        if "id" in a:
            self.ids.append(a["id"])
            if a["id"] == "proof":
                self.depth_proof = self.depth
        if tag == "a" and "href" in a:
            self.links.append(a["href"])
            if self.in_skip:
                self.skip_links.append(a["href"])
            if self.depth_proof is not None and "go" in a.get("class", "").split():
                self.proof_go.append(a["href"])
        if "data-rec" in a:
            self.rec.append((tag, a.get("href")))

    def handle_endtag(self, tag):
        if tag == "p":
            self.in_skip = False
        if self.depth_proof is not None and self.depth == self.depth_proof:
            self.depth_proof = None
        self.depth -= 1


def main():
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    s = Scan()
    s.feed(html)
    errors = []
    # no-JS / failed-init fallback link to #proof: hidden only after a successful init
    if s.skip_links != ["#proof"]:
        errors.append(f"fallback .nojs-skip link to #proof missing: {s.skip_links}")
    head = html.split("</head>", 1)[0]
    for needle in ("classList.add('js')", "js-fail", ".nojs-skip{display:none",
                   "html:not(.js) .nojs-skip, html.js-fail .nojs-skip{display:block}"):
        if needle not in head:
            errors.append(f"fallback wiring missing in <head>: {needle}")
    if "classList.add('js-ok');\n})();\n</script>\n</body>" not in html:
        errors.append("js-ok must be set at the very end of the main script")
    dupes = sorted({i for i in s.ids if s.ids.count(i) > 1})
    if dupes:
        errors.append(f"duplicate ids: {dupes}")
    ids = set(s.ids)
    errors += [f"missing #{i}" for i in REQUIRED_IDS if i not in ids]
    errors += [f"broken anchor {h}" for h in s.links if h.startswith("#") and len(h) > 1 and h[1:] not in ids]
    errors += [f"missing file {h}" for h in s.links if h.endswith(".pdf") and not (ROOT / h).is_file()]
    if s.proof_go != PROOF_LINKS:
        errors.append(f"#proof links differ: {s.proof_go}")
    for tag, href in s.rec:
        if tag != "a" or not (href or "").startswith("#") or href[1:] not in ids:
            errors.append(f"data-rec trigger without no-JS fallback: <{tag} href={href}>")
    if not s.rec:
        errors.append("no data-rec triggers found")
    for e in errors:
        print("FAIL:", e)
    if errors:
        return 1
    print(f"OK: {len(ids)} ids, {len(s.links)} links, {len(s.rec)} 30-second triggers, 3 proof links")
    return 0


if __name__ == "__main__":
    sys.exit(main())

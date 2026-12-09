import json
import sys

from pypdf import PdfReader


def main() -> int:
    if len(sys.argv) != 2:
        raise SystemExit("usage: office-pdf-inspect.py <pdf>")

    reader = PdfReader(sys.argv[1])
    text_pages = []
    for page in reader.pages:
        text_pages.append(page.extract_text() or "")
    text = "\n".join(text_pages)
    print(json.dumps({
        "pages": len(reader.pages),
        "textChars": len(text),
        "extractable": bool(text.strip()),
        "text": text,
        "encrypted": reader.is_encrypted,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

# TCM-Ancient-Books 针灸典籍入库（T1 层，单源文本）
# 格式：<篇名>章名 + 属性：正文；gb18030 编码；图片占位符剔除。
# 用法：python scripts/build_acu_canon.py
# 数据源请自行到 GitHub xiaopangxia/TCM-Ancient-Books 下载并遵守其使用约定（仓库未见明确 LICENSE，仅本地研究，不再分发）。
# 路径：默认取 data/raw/TCM-Ancient-Books-master，可用环境变量 TCM_BOOKS_DIR 覆盖。
import os
import re
import sqlite3

BASE = os.environ.get("TCM_BOOKS_DIR", os.path.join(os.path.dirname(__file__), "..", "data", "raw", "TCM-Ancient-Books-master"))
DB = os.path.join(os.path.dirname(__file__), "..", "data", "index.db")

FILES = [
    "301-针灸甲乙经.txt", "299-针灸大成.txt", "327-神应经.txt",
    "333-针灸资生经.txt", "296-扁鹊神应针灸玉龙经.txt", "298-针灸聚英.txt",
    "329-针灸神书.txt", "330-针灸素难要旨.txt", "331-针灸问对.txt",
    "332-针灸集成.txt", "297-针灸易学.txt", "300-针灸逢源.txt",
    "304-杨敬斋针灸全书.txt", "316-普济方·针灸.txt", "320-金针秘传.txt",
    "353-凌门传授铜人指穴.txt", "346-黄帝明堂灸经.txt", "358-西方子明堂灸经.txt",
    "295-针灸大全.txt", "689-百家针灸歌赋.txt",
]

conn = sqlite3.connect(DB)
cur = conn.cursor()

for fname in FILES:
    path = os.path.join(BASE, fname)
    if not os.path.exists(path):
        print(f"❌ 缺文件 {fname}")
        continue
    book = fname.split("-", 1)[1].replace(".txt", "")
    raw = open(path, "rb").read()
    text = raw.decode("gb18030", errors="replace")

    chapter = ""
    buf = []
    passages = []

    def flush():
        global buf
        content = "".join(buf).strip()
        buf = []
        if not content:
            return
        while len(content) > 900:
            cut = content.rfind("。", 0, 900)
            cut = 900 if cut < 100 else cut + 1
            passages.append((chapter or "未分篇", content[:cut]))
            content = content[cut:]
        if content:
            passages.append((chapter or "未分篇", content))

    for rawline in text.split("\n"):
        line = rawline.strip().replace("\r", "")
        if not line:
            continue
        # 图片占位与书头元信息剔除
        if ".bmp" in line or ".jpg" in line or ".png" in line:
            continue
        if re.match(r"^(书名|作者|朝代|年份)[:：]", line):
            continue
        m = re.match(r"^<篇名>\s*(.+)$", line)
        if m:
            flush()
            chapter = m.group(1).strip()
            # 首个篇名=书名本身，跳过不另立章
            if chapter == book:
                chapter = ""
            continue
        if line.startswith("<目录>"):
            flush()
            chapter = line.replace("<目录>", "").strip() or chapter
            continue
        line = line.replace("属性：", "").strip()
        if not line:
            continue
        buf.append(line)
    flush()

    passages = [(c, p) for c, p in passages if len(p) >= 15]
    # 同书 T1 重跑幂等（甲乙经/大成已有 T2 语料，不动）
    cur.execute("DELETE FROM passages WHERE book=? AND tier='T1'", (book,))
    for c, p in passages:
        cur.execute(
            "INSERT INTO passages (book, chapter, text, chars, tier, edition, license) VALUES (?,?,?,?,?,?,?)",
            (book, c, p, len(p), "T1",
             "TCM-Ancient-Books 单源文本（未多源校勘）", "public_domain"))
    print(f"✅ {book}: {len(passages)} 条")

conn.commit()
total = cur.execute("SELECT COUNT(*) FROM passages WHERE tier='T1'").fetchone()
print("\nT1 总条数:", total[0])
conn.close()

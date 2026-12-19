# classical-tcm-canon 核心典籍入库（T1 校勘层）
# 每书按篇章结构切分：chapter=篇名，长段按句号再切。
# 伤寒论已入库（398 条），本脚本跳过。
# 数据源 wangekxy/classical-tcm-canon（HuggingFace 页面标注 proprietary-commercial）：仅本地研究使用，不得再分发；请自行到原平台获取并遵守其协议。
import pyarrow.parquet as pq
import re
import sqlite3
import json
import os

PARQUET = os.environ.get("TCM_CANON_PARQUET", os.path.join(os.path.dirname(__file__), "..", "data", "raw", "classical-tcm-canon.parquet"))
DB = os.path.join(os.path.dirname(__file__), "..", "data", "index.db")

# 章名识别：整行去掉空白后匹配
BOOKS = [
    {"title": "黄帝内经素问", "chapter_re": r"^[一-鿿]{2,20}篇第[一二三四五六七八九十百零]+$",
     "vol_re": r"^卷第[一二三四五六七八九十百零]+$"},
    {"title": "灵枢经", "chapter_re": r"^[一-鿿　]{2,20}第[一二三四五六七八九十百零]+$",
     "vol_re": r"^卷[一二三四五六七八九十百零]+$"},
    {"title": "八十一难经", "chapter_re": r"^[一二三四五六七八九十百]+难$",
     "vol_re": r"^$"},
    {"title": "金匮要略方论", "chapter_re": r"^[一-鿿]{2,25}第[一二三四五六七八九十百零]+$",
     "vol_re": r"^$"},
    {"title": "温病条辨", "chapter_re": r"^[一-鿿]{2,4}篇(～.*)?$",
     "vol_re": r"^$"},
    {"title": "温热经纬", "chapter_re": r"^[一-鿿]{2,30}$",
     "vol_re": r"^卷[一二三四五六七八九十百零]+$"},
    {"title": "温热逢源", "chapter_re": r"^$", "vol_re": r"^卷[一二三四五六七八九十百零]+$"},
    {"title": "湿热病篇", "chapter_re": r"^$", "vol_re": r"^$"},
    {"title": "明堂灸經醫家類", "chapter_re": r"^[正侧伏]人.{2,20}穴$",
     "vol_re": r"^明堂灸經卷[一二三四五六七八九十百零]+$"},
]

t = pq.read_table(PARQUET)
texts = {}
validations = {}
for i in range(t.num_rows):
    title = t["title"][i].as_py()
    if any(b["title"] == title for b in BOOKS):
        texts[title] = t["text"][i].as_py()
        validations[title] = t["validation_status"][i].as_py()

conn = sqlite3.connect(DB)
cur = conn.cursor()
report = []

for book in BOOKS:
    title = book["title"]
    if title not in texts:
        report.append(f"❌ {title} 未找到")
        continue
    text = texts[title]
    chap_re = re.compile(book["chapter_re"]) if book["chapter_re"] else None
    vol_re = re.compile(book["vol_re"]) if book["vol_re"] else None

    chapter = ""
    volume = ""
    buf = []
    passages = []

    def flush():
        global buf
        content = "".join(buf).strip()
        buf = []
        if not content:
            return
        # 超长按句号切，每段 ≤900 字
        while len(content) > 900:
            cut = content.rfind("。", 0, 900)
            if cut < 100:
                cut = 900
            else:
                cut += 1
            passages.append((chapter or volume or "未分篇", content[:cut]))
            content = content[cut:]
        if content:
            passages.append((chapter or volume or "未分篇", content))

    for raw in text.split("\n"):
        line = raw.replace("属性：", "").replace("　", "").strip()
        if not line:
            continue
        if chap_re and chap_re.match(line) and len(line) <= 30:
            flush()
            chapter = line
            continue
        if vol_re and vol_re.match(line) and len(line) <= 15:
            flush()
            volume = line
            chapter = ""
            continue
        buf.append(line)
    flush()

    # 过滤太短的噪声条（<15 字且非章名的零碎行）
    passages = [(c, p) for c, p in passages if len(p) >= 15]

    cur.execute("DELETE FROM passages WHERE book=? AND tier='T1'", (title,))
    for c, p in passages:
        cur.execute(
            "INSERT INTO passages (book, chapter, text, chars, tier, edition, license) VALUES (?,?,?,?,?,?,?)",
            (title, c, p, len(p), "T1",
             f"classical-tcm-canon/{validations[title]}", "public_domain"))
    report.append(f"✅ {title}: {len(passages)} 条（{validations[title]}）")

conn.commit()
# 汇总
for row in cur.execute("SELECT book, COUNT(*) FROM passages WHERE tier='T1' GROUP BY book"):
    print(row)
print()
for r in report:
    print(r)
conn.close()

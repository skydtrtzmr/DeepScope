from contextlib import closing
import os
import sqlite3

from knowledge import builder


def contents(path):
    with closing(sqlite3.connect(path)) as db:
        return {table: sorted(db.execute(f"SELECT * FROM {table}"))
                for table in ("folders", "nodes", "edges", "link_refs", "search_fts")}


def test_incremental_graph_matches_fresh_build(tmp_path):
    src = tmp_path / "docs"
    src.mkdir()
    out = tmp_path / "incremental"
    dbfile = out / "docs.sqlite"
    a, b, c = (src / f"{name}.md" for name in "ABC")
    a.write_text("---\ntags: [shared, old]\n---\n[[b]] [[Missing]] [[D.x]]")
    c.write_text("---\ntags: [shared]\n---\n[[Missing]]")
    builder.build_snapshot(src, out)
    with closing(sqlite3.connect(dbfile)) as db:
        db.execute("""CREATE TRIGGER protect_c BEFORE DELETE ON edges WHEN old.source='C'
                      BEGIN SELECT raise(ABORT,'unrelated edge deleted'); END""")
    b.write_text("[[C]]")
    result = builder.build_snapshot(src, out)
    assert result["graph_pages"] == 2 and result["skipped"] == 2
    assert ("A", "B", "link") in contents(dbfile)["edges"]
    assert contents(dbfile) == contents_after_build(src, tmp_path / "fresh1")
    a.write_text("[[D.x]] [[Z]]")
    assert builder.build_snapshot(src, out)["graph_pages"] == 1
    (src / "D.x.md").write_text("test")
    (src / "Z").mkdir()
    (src / "Z" / "index.md").write_text("folder")
    b.rename(src / "Z" / "B.md")
    builder.build_snapshot(src, out)
    assert contents(dbfile) == contents_after_build(src, tmp_path / "fresh2")
    for path in (src / "Z").iterdir():
        path.unlink()
    (src / "Z").rmdir()
    (src / "D.x.md").unlink()
    events = []
    builder.build_snapshot(src, out, progress=lambda *args, **kwargs: events.append(args))
    assert ("cleanup_files", 3, 3) in events and ("cleanup_dirs", 1, 1) in events
    assert contents(dbfile) == contents_after_build(src, tmp_path / "fresh3")
    with closing(sqlite3.connect(dbfile)) as db:
        db.execute("DROP TABLE link_refs")
    assert builder.build_snapshot(src, out)["graph_pages"] == 2
    assert builder.build_snapshot(src, out)["graph_pages"] == 0


def contents_after_build(src, out):
    builder.build_snapshot(src, out)
    return contents(out / "docs.sqlite")


def test_single_scan_and_deferred_writes(tmp_path):
    src = tmp_path / "docs"
    src.mkdir()
    out = tmp_path / "out"
    note = src / "A.md"
    note.write_text("original")
    gone = src / "B.md"
    gone.write_text("temporary")
    stages = []

    def mutate(stage, processed=None, total=None, **kwargs):
        stages.append(stage)
        if stage == "files" and processed == 1:
            note.write_text("updated later")
            gone.unlink()
            (src / "C.md").write_text("new")

    result = builder.build_snapshot(src, out, progress=mutate)
    assert result["vanished"] == 1 and stages.count("scan") == 1
    assert contents(out / "docs.sqlite")["nodes"][0][8] == "original"
    result = builder.build_snapshot(src, out)
    assert result["added"] == result["changed"] == 1
    assert contents(out / "docs.sqlite") == contents_after_build(src, tmp_path / "fresh")
    st = note.stat()
    os.utime(note, ns=(st.st_atime_ns, st.st_mtime_ns + 2000000000))
    result = builder.build_snapshot(src, out)
    assert result["metadata_only"] == 1 and result["parsed"] == result["graph_pages"] == 0
    assert builder.build_snapshot(src, out)["skipped"] == 2
    st = note.stat()
    note.write_text("updated again")
    os.utime(note, ns=(st.st_atime_ns, st.st_mtime_ns))
    assert not builder.build_snapshot(src, out)["published"]
    assert builder.build_snapshot(src, out, verify_content=True)["changed"] == 1

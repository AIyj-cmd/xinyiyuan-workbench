"""Mirror approved official GEO learning materials without installing downloaded code."""
import argparse
import collections
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import tempfile


REPOSITORY = "https://github.com/yaojingang/yao-geo-skills"
LIBRARY = Path(__file__).resolve().parents[1] / ".data/geo-learning/official"
CATEGORIES = {
    "geo-strategy": "战略诊断",
    "geo-content-production": "内容生产",
    "geo-knowledge-assets": "知识资产",
    "geo-research": "研究拓词",
    "geo-measurement": "监测归因",
    "geo-page-technical": "页面技术",
    "geo-operations": "GEOFlow 运营",
}
OMIT_FAMILIES = {"geo-measurement", "geo-page-technical", "geo-operations"}
OMIT_RESEARCH = {"yao-geo-baidu-keywords", "yao-geo-douyin", "yao-geo-xiaohongshu"}


def git(*args, repo=None, timeout=60):
    location = ["-C", str(repo)] if repo else []
    return subprocess.check_output(["git", *location, *args], timeout=timeout,
                                   env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})


def split_registry(registry):
    included, excluded = {}, []
    seen = set()
    for item in registry["skills"]:
        slug, family = item["id"], item["family"]
        if not re.fullmatch(r"[a-z0-9-]+", slug) or slug in seen:
            raise ValueError(f"Invalid or duplicated skill ID: {slug}")
        seen.add(slug)
        if item["path"] != f"skills/{slug}":
            raise ValueError(f"Unexpected directory for {slug}")
        row = {"id": slug, "category": CATEGORIES[family]}
        if family in OMIT_FAMILIES or (family == "geo-research" and slug in OMIT_RESEARCH):
            excluded.append(row)
        else:
            included[slug] = row
    return included, excluded


def owner_of(path, included):
    parts = path.parts
    if len(parts) >= 3 and parts[0] == "skills" and parts[1] in included:
        return parts[1]
    if len(parts) == 3 and parts[:2] == ("docs", "skills") and path.suffix == ".md":
        slug = path.name.split(".")[0]
        return slug if slug in included else None
    if len(parts) >= 3 and parts[0] == "shared":
        if parts[1] in ("rubrics", "schemas", "templates"):
            return "*"
        return parts[1] if parts[1] in included else None
    return "*" if path.as_posix() == "LICENSE" else None


def bundle_digest(files):
    return hashlib.sha256(json.dumps(sorted(files), ensure_ascii=False).encode()).hexdigest()


def study_digest(slug, files):
    base = f"skills/{slug}/"
    rows = []
    for path, content_hash in files:
        if not path.startswith(base):
            continue
        relative = path[len(base):]
        if relative == "SKILL.md" or (relative.startswith("references/") and relative.endswith(".md")):
            rows.append((relative.encode("utf-8"), content_hash.encode("ascii")))
    digest = hashlib.sha256()
    for name, checksum in sorted(rows):
        digest.update(name + b"\x00" + checksum + b"\n")
    return digest.hexdigest()


def backfill_study_digests(library, manifest):
    items = {item["id"]: item for item in manifest["skills"]}
    if all(item.get("studyDigest") for item in items.values()):
        return False
    version = library / manifest["commit"]
    if version.is_symlink():
        raise ValueError(f"Unexpected link at {version}")
    inventory = collections.defaultdict(list)
    for path in version.rglob("*"):
        if path.is_symlink():
            raise ValueError(f"Unexpected link at {path}")
        if path.is_file():
            relative = path.relative_to(version)
            owner = owner_of(relative, items)
            if owner:
                inventory[owner].append((relative.as_posix(), hashlib.sha256(path.read_bytes()).hexdigest()))
    for slug, item in items.items():
        if bundle_digest(inventory[slug] + inventory["*"]) != item["digest"]:
            raise ValueError(f"Cannot migrate a changed learning source: {slug}")
        item["studyDigest"] = study_digest(slug, inventory[slug])
    return True


def publish_manifest(library, manifest):
    with tempfile.TemporaryDirectory(dir=library) as stage:
        pending = Path(stage) / "manifest.json"
        pending.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(pending, library / "manifest.json")


def snapshot(repo, commit, target):
    registry = json.loads(git("show", f"{commit}:registry/skills.json", repo=repo))
    included, excluded = split_registry(registry)
    inventory = collections.defaultdict(list)
    listing = git("ls-tree", "-zr", commit, repo=repo)
    for record in listing.rstrip(b"\0").split(b"\0"):
        header, raw_name = record.split(b"\t", 1)
        path = PurePosixPath(raw_name.decode())
        owner = owner_of(path, included)
        if owner is None:
            continue
        mode, kind, blob = header.split()
        if path.is_absolute() or ".." in path.parts or kind != b"blob" or mode not in (b"100644", b"100755"):
            raise ValueError(f"Unexpected archive entry {path}")
        dest = target / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        content = git("cat-file", "blob", blob.decode(), repo=repo)
        dest.write_bytes(content)
        inventory[owner].append((str(path), hashlib.sha256(content).hexdigest()))
    for slug, item in included.items():
        root = f"skills/{slug}"
        if not (target / root / "SKILL.md").is_file():
            raise ValueError(f"{slug} is missing SKILL.md")
        item.update(
            path=f"{commit}/{root}", entry=f"{commit}/{root}/SKILL.md",
            documentation=f"{commit}/docs/skills/{slug}.md",
            digest=bundle_digest(inventory[slug] + inventory["*"]),
            studyDigest=study_digest(slug, inventory[slug]),
            fileCount=sum(1 for name, _ in inventory[slug] if name.startswith(root + "/")),
        )
    return {
        "schemaVersion": 1, "repository": REPOSITORY, "commit": commit,
        "catalogCount": len(included) + len(excluded),
        "fileCount": sum(len(files) for files in inventory.values()),
        "skills": list(included.values()), "excluded": excluded,
    }


def synchronize(library, commit):
    library.mkdir(parents=True, exist_ok=True)
    with (library / ".sync.lock").open("a") as lock, tempfile.TemporaryDirectory() as repo:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not commit:
            head = git("ls-remote", "--exit-code", REPOSITORY + ".git", "refs/heads/main", timeout=12)
            commit = head.decode().split()[0]
        if not re.fullmatch(r"[0-9a-f]{40}", commit):
            raise ValueError("Expected a full Git commit hash")
        current = library / "manifest.json"
        if current.is_file():
            previous = json.loads(current.read_text(encoding="utf-8"))
            if (previous.get("commit") == commit and previous.get("schemaVersion") == 1
                    and previous.get("repository") == REPOSITORY and previous.get("skills")
                    and all((library / entry["entry"]).is_file() for entry in previous["skills"])):
                if backfill_study_digests(library, previous):
                    publish_manifest(library, previous)
                print(f"{commit}: already current")
                return
        git("init", "--bare", "-q", repo)
        git("fetch", "--quiet", "--depth=1", "--no-tags", REPOSITORY + ".git", commit, repo=repo)
        if git("rev-parse", "FETCH_HEAD", repo=repo).decode().strip() != commit:
            raise ValueError("Git returned a different revision")
        with tempfile.TemporaryDirectory(dir=library) as stage:
            target = Path(stage) / commit
            target.mkdir()
            manifest = snapshot(repo, commit, target)
            version = library / commit
            if version.exists():
                # Preserve immutable revisions and any local edits when the command is repeated.
                existing = {p.relative_to(version) for p in version.rglob("*") if p.is_file()}
                staged = {p.relative_to(target) for p in target.rglob("*") if p.is_file()}
                if existing != staged or any((version/p).read_bytes() != (target/p).read_bytes() for p in staged):
                    raise ValueError(f"Local revision differs from the source: {version}")
            else:
                target.rename(version)
            publish_manifest(library, manifest)
    print(f"{commit}: {len(manifest['skills'])} skills, {manifest['fileCount']} files")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dest", type=Path, default=LIBRARY, help="Official learning library directory")
    parser.add_argument("--commit", help="Pin this run to a full upstream Git revision (default: main)")
    args = parser.parse_args()
    if args.commit and not re.fullmatch(r"[0-9a-f]{40}", args.commit):
        parser.error("a full lowercase Git commit hash is required")
    synchronize(args.dest, args.commit)

#!/usr/bin/env python3
"""
project_deploy_template.py

Copy this file into your project as `deploy.py` (or deploy_contabo.py).
Customize the constants at the top for your project.

Usage:
  1. Build your project:  npm run build   (or python build, etc.)
  2. python deploy.py [--prefix <sub/folder>] [--dry-run] [--no-size-skip]

  --dry-run  Build the zip in memory exactly as a real deploy does, print the
             file count, compressed size and target folder, then exit 0 with no
             network call (no health check, no remote-size diff, no upload).
             Because the remote-size diff is skipped, the archive holds every
             file, i.e. an upper bound on what a real deploy would send.
  --no-size-skip  Send every file even when the remote copy has the same size.
             Use it whenever a different build goes over an existing folder
             (stable/, a rollback): index.html keeps its size when only chunk
             hashes change, so the size diff would leave the old one live.

This script contacts https://storage.noahcohn.com (your Contabo storage manager)
to upload your entire build as a single zip archive.  The server extracts it and
pushes all files over one persistent SFTP connection — much faster than uploading
files individually.

Actual FTP/SFTP credentials never leave the VPS.

Requirements:
  pip install requests
"""

import io
import os
import sys
import zipfile
from pathlib import Path
from typing import Optional

import requests

# ============================================================
# PER-PROJECT CONFIGURATION - EDIT THESE
# ============================================================
PROJECT_NAME: str = 'candy-world'
BUILD_DIR: str = 'dist'
CONTABO_BASE_URL: str = "https://storage.noahcohn.com"
DEPLOY_FOLDER: str = ""  # override remote target folder; empty = use PROJECT_NAME

# Optional deploy token (recommended for security).
# Set via environment: export DEPLOY_TOKEN="your_long_token_from_vps_env"
DEPLOY_TOKEN: Optional[str] = os.environ.get("DEPLOY_TOKEN") or None
# ============================================================



def fetch_remote_sizes(target_folder, target_site="test"):
    """Ask the VPS for {rel_path: bytes} already on the deploy target."""
    base = CONTABO_BASE_URL.rstrip("/")
    url = f"{base}/api/deploy/{PROJECT_NAME}/sizes"
    headers = {}
    token = globals().get("DEPLOY_TOKEN")
    if token:
        headers["X-Deploy-Token"] = token
    params = {"target_site": target_site or "test"}
    if target_folder:
        params["target_folder"] = target_folder
    try:
        response = requests.get(url, params=params, headers=headers, timeout=60)
        if response.status_code == 200:
            files = response.json().get("files") or {}
            print(f"Remote size map: {len(files)} file(s)")
            return {str(k).replace("\\", "/"): int(v) for k, v in files.items()}
        print(f"  ! sizes HTTP {response.status_code}; uploading all files")
    except Exception as exc:
        print(f"  ! Could not fetch remote sizes ({exc}); uploading all files")
    return {}


def build_zip(build_path: Path, skip_sizes=None) -> bytes:
    """Zip the contents of build_path into an in-memory archive."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file in sorted(build_path.rglob("*")):
            if file.is_dir():
                continue
            rel = file.relative_to(build_path)
            # Skip common junk
            parts = rel.parts
            if any(p in (".git", "node_modules", "__pycache__") for p in parts):
                continue
            # Source maps are emitted 'hidden' (no sourceMappingURL) for local
            # symbolication only; don't ship them.
            if file.suffix == ".map":
                continue
            rel_s = str(rel).replace("\\", "/")
            local_size = file.stat().st_size
            if (skip_sizes or {}).get(rel_s) == local_size:
                print(f"  = {rel} ({local_size} bytes, unchanged)")
                continue
            zf.write(file, rel_s)
            print(f"  + {rel}")
    return buf.getvalue()


def deploy_bundle(build_path: Path, subfolder: str = "", dry_run: bool = False,
                  size_skip: bool = True) -> bool:
    """Zip the build and upload it as a single bundle."""
    target_folder = DEPLOY_FOLDER or PROJECT_NAME
    if subfolder:
        # e.g. candy-world/releases/stable-2026-10-07 or candy-world/stable
        target_folder = f"{target_folder}/{subfolder.strip('/')}"

    if dry_run:
        print("DRY RUN: building zip archive (no network calls)...")
        zip_bytes = build_zip(build_path)
        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
            file_count = len(zf.namelist())
        print(f"\nDry run: {file_count} file(s), {len(zip_bytes) / 1024:.1f} KB compressed "
              f"({len(zip_bytes)} bytes)")
        print(f"Dry run: target folder '{target_folder}' on {CONTABO_BASE_URL}")
        print("Dry run: nothing uploaded.")
        return True
    url = f"{CONTABO_BASE_URL}/api/deploy/{PROJECT_NAME}/bundle"
    headers = {}
    if DEPLOY_TOKEN:
        headers["X-Deploy-Token"] = DEPLOY_TOKEN

    print("Building zip archive...")
    target_folder_for_sizes = globals().get("DEPLOY_FOLDER") or globals().get("TARGET_FOLDER") or PROJECT_NAME
    if "target_folder" in locals() and target_folder:
        target_folder_for_sizes = target_folder
    target_site_for_sizes = globals().get("DEPLOY_TARGET", "test")
    if size_skip:
        print("Checking remote file sizes...")
        skip_sizes = fetch_remote_sizes(target_folder_for_sizes, target_site_for_sizes)
    else:
        print("--no-size-skip: sending every file")
        skip_sizes = None
    zip_bytes = build_zip(build_path, skip_sizes)
    print(f"Archive size: {len(zip_bytes) / 1024:.1f} KB\n")

    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as _zf:
        if not _zf.namelist():
            print("All files identical in size on the target; nothing to upload.")
            return True

    print("Uploading bundle...")
    try:
        response = requests.post(
            url,
            files={"bundle": ("build.zip", zip_bytes, "application/zip")},
            data={"target_folder": target_folder},
            headers=headers,
            timeout=300,
        )
    except Exception as exc:
        print(f"  \u2717 Upload exception: {exc}")
        return False

    if response.status_code == 200:
        data = response.json()
        print(f"  \u2713 {data.get('uploaded', 0)} files uploaded")
        if data.get("failed"):
            print("  Failures:")
            for f in data["failed"]:
                print(f"    \u2717 {f['path']}: {f['error']}")
        return not data.get("failed")
    else:
        print(f"  \u2717 {response.status_code}: {response.text[:400]}")
        return False


def main():
    print(f"\n=== Deploying '{PROJECT_NAME}' via Contabo -> storage.1ink.us ===\n")

    dry_run = "--dry-run" in sys.argv

    build_path = Path(BUILD_DIR)
    if not build_path.exists() or not build_path.is_dir():
        print(f"ERROR: Build directory '{BUILD_DIR}/' does not exist.")
        print("Please run your build command first (e.g. `npm run build`).")
        sys.exit(1)

    if not dry_run:
        try:
            health = requests.get(f"{CONTABO_BASE_URL}/api/deploy/health", timeout=10)
            if health.status_code == 200:
                print(f"Contabo deploy service: {health.json().get('status', 'unknown')}")
        except Exception:
            print("Warning: Could not contact storage.noahcohn.com (continuing anyway).")

    # --prefix <sub/folder> deploys under the project folder instead of over it
    # (used by scripts/promote-stable.mjs for releases/<tag>/ and stable/).
    subfolder = ""
    if "--prefix" in sys.argv:
        i = sys.argv.index("--prefix")
        if i + 1 >= len(sys.argv):
            print("ERROR: --prefix needs a value")
            sys.exit(2)
        subfolder = sys.argv[i + 1]

    print()
    success = deploy_bundle(build_path, subfolder, dry_run,
                            size_skip="--no-size-skip" not in sys.argv)

    if dry_run:
        print("\n=== Dry run complete ===")
        sys.exit(0 if success else 1)
    print(f"\n=== {'Deployment complete' if success else 'Deployment finished with errors'} ===")
    sys.exit(0 if success else 1)


if __name__ == "__main__":
    main()

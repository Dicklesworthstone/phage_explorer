#!/usr/bin/env bash
#
# Phage Explorer Installer
#
# One-liner installation:
#   curl -fsSL https://raw.githubusercontent.com/Dicklesworthstone/phage_explorer/main/install.sh | bash
#
# Environment variables:
#   VERSION     - Pin to specific release (e.g., v1.0.0)
#   DEST        - Install directory (default: ~/.local/bin)
#   OWNER       - GitHub owner (default: Dicklesworthstone)
#   REPO        - GitHub repo (default: phage_explorer)
#   BINARY      - Installed binary name (default: phage-explorer)
#
# Flags:
#   --version vX.Y.Z  Pin specific version
#   --release-dir DIR Install verified local release assets offline
#   --revision SHA    Build an exact Git commit from source
#   --dest DIR        Install directory
#   --system          Install to /usr/local/bin
#   --from-source     Skip binary download, build from source
#   --with-database   Replace the installed catalog with the release database
#   --without-database Install the binary only
#   --easy-mode       Auto-update PATH in shell rc files
#   --verify          Accepted for compatibility; checksums are always verified
#   --insecure-skip-checksums
#                     Install WITHOUT SHA-256 verification (not recommended)
#   --quiet / -q      Suppress output
#   --help / -h       Show usage
#

set -euo pipefail

# ─────────────────────────────────────────────────────────────────────────────
# Defaults
# ─────────────────────────────────────────────────────────────────────────────

OWNER="${OWNER:-Dicklesworthstone}"
REPO="${REPO:-phage_explorer}"
BINARY="${BINARY:-phage-explorer}"
DEST="${DEST:-$HOME/.local/bin}"
VERSION="${VERSION:-}"
SOURCE_REVISION=""
RELEASE_DIR=""
FROM_SOURCE=0
DATABASE_MODE=missing
EASY_MODE=0
SKIP_CHECKSUMS=0
QUIET=0

# ─────────────────────────────────────────────────────────────────────────────
# Colors
# ─────────────────────────────────────────────────────────────────────────────

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m' # No Color

# ─────────────────────────────────────────────────────────────────────────────
# Helpers
# ─────────────────────────────────────────────────────────────────────────────

log() {
  [[ $QUIET -eq 1 ]] && return
  echo -e "${CYAN}[phage-explorer]${NC} $1"
}

log_step() {
  [[ $QUIET -eq 1 ]] && return
  echo -e "\n${BOLD}${BLUE}[$1/6]${NC} ${BOLD}$2${NC}"
}

log_success() {
  [[ $QUIET -eq 1 ]] && return
  echo -e "${GREEN}✓${NC} $1"
}

log_warn() {
  echo -e "${YELLOW}⚠${NC} $1" >&2
}

log_error() {
  echo -e "${RED}✗${NC} $1" >&2
}

die() {
  log_error "$1"
  exit 1
}

usage() {
  cat <<EOF
${BOLD}Phage Explorer Installer${NC}

${BOLD}Usage:${NC}
  curl -fsSL https://raw.githubusercontent.com/$OWNER/$REPO/main/install.sh | bash
  ./install.sh [OPTIONS]

${BOLD}Options:${NC}
  --version vX.Y.Z   Pin specific version (default: latest release)
  --release-dir DIR  Install offline from a directory of release assets and checksums
  --revision SHA     Build a specific 40-character Git commit with its locked dependencies
  --dest DIR         Install directory (default: ~/.local/bin)
  --system           Install to /usr/local/bin (may require sudo)
  --from-source      Skip binary download, build from source
  --with-database    Replace the catalog, including a locally modified one
  --without-database Install the binary only, leaving the catalog alone
                     By default, install a missing catalog or update a known older release.
  --easy-mode        Auto-update PATH in shell rc files
  --verify           Accepted for compatibility: the binary and the database
                     are always verified against the release's SHA-256 sums
  --insecure-skip-checksums
                     Install WITHOUT checksum verification (prints a warning;
                     only for releases that publish no checksums)
  --quiet, -q        Suppress output
  --help, -h         Show this help

${BOLD}Environment Variables:${NC}
  VERSION            Pin to specific release tag
  DEST               Install directory
  OWNER              GitHub owner (default: Dicklesworthstone)
  REPO               GitHub repo (default: phage_explorer)
  BINARY             Installed binary name (default: phage-explorer)

${BOLD}Examples:${NC}
  # Install latest release
  curl -fsSL https://raw.githubusercontent.com/$OWNER/$REPO/main/install.sh | bash

  # Install specific version
  VERSION=v1.0.0 curl -fsSL ... | bash

  # Replace the local catalog with the release database
  curl -fsSL ... | bash -s -- --with-database

  # Build from source
  curl -fsSL ... | bash -s -- --from-source

EOF
  exit 0
}

# ─────────────────────────────────────────────────────────────────────────────
# Parse arguments
# ─────────────────────────────────────────────────────────────────────────────

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version)
      VERSION="$2"
      shift 2
      ;;
    --release-dir)
      [[ -n "${2:-}" && -d "$2" ]] || die "--release-dir requires an existing release directory"
      RELEASE_DIR="$(CDPATH= cd -- "$2" && pwd -P)" || die "Cannot access release directory: $2"
      shift 2
      ;;
    --revision)
      [[ ${2:-} =~ ^[0-9a-fA-F]{40}$ ]] || die "--revision requires a full 40-character Git commit SHA"
      SOURCE_REVISION="$(printf '%s' "$2" | tr 'A-F' 'a-f')"
      FROM_SOURCE=1
      shift 2
      ;;
    --dest)
      DEST="$2"
      shift 2
      ;;
    --system)
      DEST="/usr/local/bin"
      shift
      ;;
    --from-source)
      FROM_SOURCE=1
      shift
      ;;
    --with-database)
      DATABASE_MODE=replace
      shift
      ;;
    --without-database)
      DATABASE_MODE=skip
      shift
      ;;
    --easy-mode)
      EASY_MODE=1
      shift
      ;;
    --verify)
      # Verification is unconditional now; the flag stays accepted.
      shift
      ;;
    --insecure-skip-checksums)
      SKIP_CHECKSUMS=1
      shift
      ;;
    --quiet | -q)
      QUIET=1
      shift
      ;;
    --help | -h)
      usage
      ;;
    *)
      die "Unknown option: $1"
      ;;
  esac
done

if [[ -n "$RELEASE_DIR" ]]; then
  [[ "$FROM_SOURCE" == 0 && -z "$VERSION" ]] || die "--release-dir selects local assets and cannot be combined with --from-source, --revision or a release version"
  [[ "$SKIP_CHECKSUMS" == 0 ]] || die "--release-dir requires verified assets"
fi

if [[ -n "$SOURCE_REVISION" && -n "$VERSION" ]]; then
  die "Choose one install target: --revision or a release version (--version or VERSION)"
fi

# Every temporary path (lock, sha256.txt, source checkout) lives under TMPDIR;
# an unset or unusable TMPDIR means /tmp.
if [[ -z "${TMPDIR:-}" || ! -d "$TMPDIR" || ! -w "$TMPDIR" ]]; then
  export TMPDIR=/tmp
fi

if [[ $SKIP_CHECKSUMS -eq 1 ]]; then
  echo -e "${RED}${BOLD}WARNING: --insecure-skip-checksums: the binary and database will be installed WITHOUT SHA-256 verification.${NC}" >&2
fi

# ─────────────────────────────────────────────────────────────────────────────
# Cleanup: one EXIT trap owns every temporary path and the install lock
# ─────────────────────────────────────────────────────────────────────────────

TMP_DIR=""          # source checkout (source builds only)
CHECKSUMS_FILE=""   # downloaded sha256.txt
STAGED_BIN=""       # verified binary, renamed into place only at commit
STAGED_DB=""        # verified database, published only at commit
DB_STAGE_DIR=""     # fresh catalogs need their final basename for no-clobber linking
DB_BACKUP=""        # original database during the two-file commit
COMMITTING_PAIR=0
DB_DOWNLOAD=""      # compressed database download
LOCK_KIND=""
LOCK_DIR=""

# Every step is non-fatal: under `set -e` a failing command here would replace
# the installer's own exit status.
cleanup() {
  local path
  trap '' HUP INT TERM
  # A signal can arrive after either publication and before a shell assignment.
  if [[ $COMMITTING_PAIR -eq 1 && -e "$STAGED_BIN" ]]; then
    if [[ -n "$DB_STAGE_DIR" ]]; then
      # The staging hard link identifies a fresh catalog that this run published.
      if [[ ! -L "$DB_PATH" && "$STAGED_DB" -ef "$DB_PATH" ]]; then
        rm -f "$DB_PATH" || log_error "Cannot roll back the new database at $DB_PATH"
      fi
    elif [[ ! -e "$STAGED_DB" ]]; then
      if [[ -n "$DB_BACKUP" ]]; then
        if ! mv -f "$DB_BACKUP" "$DB_PATH"; then
          log_error "Cannot restore the previous database. Its backup is at $DB_BACKUP"
          DB_BACKUP=""  # retain it for recovery
        fi
      else
        rm -f "$DB_PATH" || log_error "Cannot roll back the new database at $DB_PATH"
      fi
    fi
  fi
  for path in "$CHECKSUMS_FILE" "$STAGED_BIN" "$STAGED_DB" "$DB_DOWNLOAD" "$DB_BACKUP"; do
    if [[ -n "$path" && ( -f "$path" || -L "$path" ) ]]; then rm -f "$path" || true; fi
  done
  if [[ -n "$DB_STAGE_DIR" ]]; then rmdir "$DB_STAGE_DIR" 2>/dev/null || true; fi
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then rm -rf "$TMP_DIR" || true; fi
  if [[ "$LOCK_KIND" == "mkdir" && -n "$LOCK_DIR" ]]; then
    rm -f "$LOCK_DIR/pid" || true
    rmdir "$LOCK_DIR" 2>/dev/null || true
  fi
  return 0
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

# ─────────────────────────────────────────────────────────────────────────────
# Lock: one installer per user at a time
# ─────────────────────────────────────────────────────────────────────────────
#
# flock(1) is util-linux; stock macOS does not ship it. Where it is missing, an
# atomic mkdir lock gives the same mutual exclusion. Its owner's pid is
# recorded so a lock left behind by a killed installer can be retired, under a
# second mkdir mutex so that two installers never retire the same lock or a
# fresh one.

acquire_install_lock() {
  local base="$TMPDIR"
  local lock_path
  lock_path="${base%/}/phage-explorer-install-$(id -u).lock"

  if command -v flock &>/dev/null; then
    # Never follow a planted symlink: opening it would create or lock a file
    # elsewhere. Append mode: opening the lock must never truncate whatever is there.
    [[ ! -L "$lock_path" ]] || die "Install lock path is a symlink: $lock_path"
    exec 200>>"$lock_path" || die "Cannot open the install lock: $lock_path"
    flock -n 200 || die "Another installation is in progress (lock: $lock_path)"
    LOCK_KIND="flock"
    return 0
  fi

  local dir="$lock_path.d"
  local owner attempt
  for attempt in 1 2; do
    if mkdir "$dir" 2>/dev/null; then
      LOCK_KIND="mkdir"
      LOCK_DIR="$dir"
      printf '%s\n' "$$" >"$dir/pid" || die "Cannot record the install lock owner: $dir/pid"
      return 0
    fi
    if [[ ! -e "$dir" && ! -L "$dir" ]]; then
      # Released between our mkdir and this check: try once more; otherwise
      # the directory really cannot be created.
      [[ $attempt -eq 1 ]] && continue
      die "Cannot create the install lock directory: $dir"
    fi
    [[ -d "$dir" && ! -L "$dir" ]] || die "Install lock path exists but is not a directory: $dir"
    owner="$(cat "$dir/pid" 2>/dev/null || true)"
    if [[ $attempt -eq 1 && "$owner" =~ ^[0-9]+$ ]] && ! kill -0 "$owner" 2>/dev/null; then
      if mkdir "$dir.retire" 2>/dev/null; then
        # Re-read under the retire mutex: only the same dead owner is retired.
        if [[ "$(cat "$dir/pid" 2>/dev/null || true)" == "$owner" ]] && ! kill -0 "$owner" 2>/dev/null; then
          rm -f "$dir/pid"
          rmdir "$dir" 2>/dev/null || true
        fi
        rmdir "$dir.retire" 2>/dev/null || true
        continue
      fi
    fi
    die "Another installation is in progress (lock: $dir${owner:+, pid $owner}). If no installer is running, remove $dir (and $dir.retire if present)."
  done
  die "Another installation is in progress (lock: $dir)"
}

acquire_install_lock

# ─────────────────────────────────────────────────────────────────────────────
# Checksums
# ─────────────────────────────────────────────────────────────────────────────

# Hash from stdin: with a file argument, sha256sum and shasum prefix the sum
# with a backslash when the path contains one (Git Bash paths). Each tool is
# tried in turn until one prints a well-formed digest.
sha256_of() {
  local sum=""
  [[ -f "$1" && -r "$1" ]] || return 1
  if command -v sha256sum &>/dev/null; then
    sum="$(sha256sum <"$1" 2>/dev/null | awk '{print tolower($1)}')" || sum=""
  fi
  if [[ ! "$sum" =~ ^[0-9a-f]{64}$ ]] && command -v shasum &>/dev/null; then
    sum="$(shasum -a 256 <"$1" 2>/dev/null | awk '{print tolower($1)}')" || sum=""
  fi
  if [[ ! "$sum" =~ ^[0-9a-f]{64}$ ]] && command -v openssl &>/dev/null; then
    sum="$(openssl dgst -sha256 <"$1" 2>/dev/null | awk '{print tolower($NF)}')" || sum=""
  fi
  [[ "$sum" =~ ^[0-9a-f]{64}$ ]] || return 1
  printf '%s\n' "$sum"
}

# Read a named release asset into a staging file, or to stdout for a sidecar.
# Every caller supplies a fixed asset name derived from the supported platforms.
read_release_asset() {
  local name="$1" output="${2:-}"
  if [[ -n "$RELEASE_DIR" ]]; then
    [[ -f "$RELEASE_DIR/$name" ]] || return 1
    if [[ -n "$output" ]]; then cat "$RELEASE_DIR/$name" >"$output"; else cat "$RELEASE_DIR/$name"; fi
  elif [[ -n "$output" ]]; then
    curl -fsSL "$RELEASE_URL/$name" -o "$output"
  else
    curl -fsSL "$RELEASE_URL/$name"
  fi
}

# Print the one SHA-256 that sha256.txt (or the asset's own .sha256 sidecar)
# publishes for an exact asset name. Fails when there is none, or more than one.
expected_sha256() {
  local name="$1" sums sidecar
  if [[ -n "$CHECKSUMS_FILE" && -s "$CHECKSUMS_FILE" ]]; then
    sums="$(awk -v n="$name" 'length($1) == 64 && $1 ~ /^[0-9a-fA-F]+$/ && ($2 == n || $2 == "*" n) {print tolower($1)}' "$CHECKSUMS_FILE" | sort -u)"
    if [[ -n "$sums" ]]; then
      [[ "$(printf '%s\n' "$sums" | wc -l | tr -d ' ')" == "1" ]] || return 1
      printf '%s\n' "$sums"
      return 0
    fi
  fi
  sidecar="$(read_release_asset "$name.sha256" 2>/dev/null)" || return 1
  sums="$(printf '%s\n' "$sidecar" | awk -v n="$name" 'length($1) == 64 && $1 ~ /^[0-9a-fA-F]+$/ && ($2 == n || $2 == "*" n || $2 == "") {print tolower($1)}' | sort -u)"
  [[ -n "$sums" && "$(printf '%s\n' "$sums" | wc -l | tr -d ' ')" == "1" ]] || return 1
  printf '%s\n' "$sums"
}

# verify_sha256 FILE EXPECTED LABEL: fail unless FILE hashes to EXPECTED.
verify_sha256() {
  local file="$1" expected="$2" label="$3" actual
  if [[ $SKIP_CHECKSUMS -eq 1 ]]; then
    log_warn "NOT VERIFIED (--insecure-skip-checksums): $label"
    return 0
  fi
  [[ -n "$expected" ]] || {
    log_error "No published SHA-256 for $label (only for a release that publishes no checksums: --insecure-skip-checksums)"
    return 1
  }
  actual="$(sha256_of "$file")" && [[ -n "$actual" ]] || {
    log_error "Cannot compute the SHA-256 of $label (needs sha256sum, shasum or openssl)"
    return 1
  }
  if [[ "$actual" != "$expected" ]]; then
    log_error "Checksum mismatch for $label: expected $expected, got $actual"
    return 1
  fi
  log_success "Checksum verified: $label ($expected)"
}

# ─────────────────────────────────────────────────────────────────────────────
# Step 1: Detect platform
# ─────────────────────────────────────────────────────────────────────────────

log_step 1 "Detecting platform..."

OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH="$(uname -m)"

case "$OS" in
  linux)
    OS="linux"
    ;;
  darwin)
    OS="macos"
    ;;
  msys* | mingw* | cygwin*)
    OS="windows"
    ;;
  *)
    die "Unsupported OS: $OS"
    ;;
esac

case "$ARCH" in
  x86_64 | amd64)
    ARCH="x64"
    ;;
  aarch64 | arm64)
    ARCH="arm64"
    ;;
  *)
    die "Unsupported architecture: $ARCH"
    ;;
esac

# Windows only supports x64 currently
if [[ "$OS" == "windows" && "$ARCH" != "x64" ]]; then
  die "Windows builds only available for x64 architecture"
fi

# Construct asset name
if [[ "$OS" == "windows" ]]; then
  ASSET_NAME="phage-explorer-${OS}-${ARCH}.exe"
else
  ASSET_NAME="phage-explorer-${OS}-${ARCH}"
fi

log_success "Platform: $OS-$ARCH"
log "Asset: $ASSET_NAME"

# ─────────────────────────────────────────────────────────────────────────────
# Step 2: Resolve version
# ─────────────────────────────────────────────────────────────────────────────

log_step 2 "Resolving version..."

if [[ -n "$RELEASE_DIR" ]]; then
  log "Using release assets from $RELEASE_DIR"
elif [[ -z "$VERSION" && -z "$SOURCE_REVISION" ]]; then
  log "Fetching latest release tag..."
  VERSION=$(curl -fsSL "https://api.github.com/repos/$OWNER/$REPO/releases/latest" \
    | grep -o '"tag_name": *"[^"]*"' \
    | head -n 1 \
    | sed -E 's/.*"([^"]*)"$/\1/' \
    || echo "")
  case "$VERSION" in v[0-9]*|[0-9]*) ;; *) VERSION="" ;; esac

  if [[ -z "$VERSION" ]]; then
    log_warn "Could not fetch latest release, falling back to source build"
    FROM_SOURCE=1
  fi
fi

if [[ -n "$VERSION" ]]; then
  log_success "Version: $VERSION"
elif [[ -n "$SOURCE_REVISION" ]]; then
  log_success "Source commit: $SOURCE_REVISION"
fi

# ─────────────────────────────────────────────────────────────────────────────
# Step 3: Create destination directory
# ─────────────────────────────────────────────────────────────────────────────

log_step 3 "Preparing install directory..."

mkdir -p "$DEST" || die "Failed to create directory: $DEST"
log_success "Install directory: $DEST"

# ─────────────────────────────────────────────────────────────────────────────
# Step 4: Download or build binary
# ─────────────────────────────────────────────────────────────────────────────
#
# Nothing in DEST or DATA_DIR changes until every requested artifact is
# verified: each one is staged in a private file beside its destination, and
# only the commit step below renames them into place. A failed download,
# missing checksum, missing hash tool or mismatch leaves an existing install
# exactly as it was.

log_step 4 "Preparing binary..."

INSTALL_PATH="$DEST/$BINARY"
if [[ "$OS" == "windows" ]]; then
  INSTALL_PATH="$DEST/$BINARY.exe"
fi

DATA_DIR="$HOME/.phage-explorer"
DB_PATH="$DATA_DIR/phage.db"
RELEASE_URL=""
if [[ -n "$VERSION" ]]; then
  RELEASE_URL="https://github.com/$OWNER/$REPO/releases/download/$VERSION"
fi

NOT_CHANGED="nothing was installed or changed"

new_staging_file() {
  mktemp "$1/.$2.download.XXXXXX" || die "Cannot create a staging file in $1; $NOT_CHANGED"
}

fetch_release_checksums() {
  [[ $SKIP_CHECKSUMS -eq 1 || -n "$CHECKSUMS_FILE" ]] && return 0
  CHECKSUMS_FILE="$(mktemp "${TMPDIR:-/tmp}/phage-explorer-sha256.XXXXXX")" \
    || die "Cannot create a temporary file for sha256.txt; $NOT_CHANGED"
  # A missing sha256.txt is not fatal by itself: expected_sha256 then tries
  # the asset's .sha256 sidecar, and fails if that is missing too.
  read_release_asset sha256.txt "$CHECKSUMS_FILE" 2>/dev/null || : >"$CHECKSUMS_FILE"
}

# Read-only lookup, safe inside $(...); fetch_release_checksums must already
# have run in the main shell so the trap knows the temporary file.
release_sha256() {
  [[ $SKIP_CHECKSUMS -eq 1 ]] && return 0
  expected_sha256 "$1" || true
}

# Last stable release to ship each distinct phage.db (GitHub release asset SHA-256).
catalog_last_release() {
  local last
  case "$1" in
    7c1ca2c973c2ad2ce704dfcb209aa9f31de64c603ea43168d64d284384e9977d) last=1.1.0 ;;
    fbcf23cb2cddb01ac6524d521064eecab30b98755710d3de2a9700d81008fbd5) last=1.2.0 ;;
    0fecd0ad60df3570039d3a0696854704551e168eeb86d05a225b1d8cc3c204b1) last=1.3.0 ;;
    1eac7c6fb8d578ae5ea0077e5281e068ada6957e3ff0c323c26fd138f2814a91) last=1.3.1 ;;
    2023229a666bb626cda85e32045e10fc157937686ea2137395994d43f8168235) last=1.4.0 ;;
    245d0b5115a28d780637816f1b9524b253620d11363a1ab4fcd9749043694b99) last=1.4.1 ;;
    c07f30d2019fea6ca5d9b5d244a5f9aea84d01e2997580a49bfa9dcb4783e9b9) last=1.9.0 ;;
    *) return 1 ;;
  esac
  printf '%s\n' "$last"
}

# Offline directories have no trusted tag. Only compare known catalog identities,
# never infer a version from a directory name or run a staged executable.
catalog_predates_release() {
  local last target="$VERSION"
  last="$(catalog_last_release "$1")" || return 1
  if [[ -n "$RELEASE_DIR" ]]; then
    target="$(catalog_last_release "$2")" || return 1
  fi
  [[ "$target" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
  awk -v target="${target#v}" -v previous="$last" 'BEGIN {
    split(target, t, /[.]/)
    split(previous, p, /[.]/)
    for (i = 1; i <= 3; i++) {
      if (t[i]+0 != p[i]+0) exit !(t[i]+0 > p[i]+0)
    }
    exit 1
  }'
}

# SQLite can keep committed data or rollback state outside the main file.
catalog_has_sidecars() {
  local suffix
  for suffix in -wal -shm -journal; do
    if [[ -e "$DB_PATH$suffix" || -L "$DB_PATH$suffix" ]]; then return 0; fi
  done
  return 1
}

standalone_catalog() {
  [[ -f "$DB_PATH" && ! -L "$DB_PATH" ]] && ! catalog_has_sidecars
}

AUTO_PREVIOUS_SHA=""
EXPECTED_DB=""
source_catalog_sha256() {
  # Source builds already require Bun. Read the top-level raw database checksum,
  # even when the descriptor also contains checksums for compressed artifacts.
  bun -e '
    const manifest = await Bun.file(process.argv[1]).json();
    if (typeof manifest.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(manifest.sha256)) process.exit(1);
    console.log(manifest.sha256.toLowerCase());
  ' "$TMP_DIR/packages/web/public/phage.db.manifest.json" 2>/dev/null
}

select_existing_catalog() {
  local actual
  DATABASE_MODE=keep
  [[ $SKIP_CHECKSUMS -eq 0 && ( -n "$VERSION" || -n "$SOURCE_REVISION" || -n "$RELEASE_DIR" ) ]] || return 0
  if [[ $FROM_SOURCE -eq 0 ]]; then EXPECTED_DB="$(release_sha256 phage.db)"; fi
  [[ -n "$EXPECTED_DB" ]] || return 0
  actual="$(sha256_of "$DB_PATH")" || return 0
  [[ "$actual" != "$EXPECTED_DB" ]] || return 0
  if [[ "$OWNER/$REPO" == Dicklesworthstone/phage_explorer ]] && standalone_catalog && catalog_predates_release "$actual" "$EXPECTED_DB"; then
    DATABASE_MODE=replace
    AUTO_PREVIOUS_SHA="$actual"
    log "Updating the unmodified release catalog at $DB_PATH to the catalog shipped with ${VERSION:-$RELEASE_DIR}."
    return 0
  fi
  if [[ -n "$RELEASE_DIR" ]]; then
    log_warn "The kept catalog at $DB_PATH differs from the catalog in $RELEASE_DIR. To replace it, re-run with the same --release-dir and --with-database."
    return 0
  fi
  if [[ -n "$SOURCE_REVISION" ]]; then
    log_warn "The kept catalog at $DB_PATH differs from commit $SOURCE_REVISION. To replace it, re-run with --revision $SOURCE_REVISION --with-database."
    return 0
  fi
  log_warn "The kept catalog at $DB_PATH differs from the catalog shipped with $VERSION."
  log_warn "To replace it with the $VERSION catalog, re-run the installer with the same options plus --with-database, e.g.:"
  log_warn "  curl -fsSL https://raw.githubusercontent.com/$OWNER/$REPO/main/install.sh | bash -s -- --with-database"
}

if [[ $FROM_SOURCE -eq 0 && ( -n "$VERSION" || -n "$RELEASE_DIR" ) ]]; then
  STAGED_BIN="$(new_staging_file "$DEST" "$BINARY")"
  log "Staging $ASSET_NAME..."
  if read_release_asset "$ASSET_NAME" "$STAGED_BIN" 2>/dev/null; then
    fetch_release_checksums
    verify_sha256 "$STAGED_BIN" "$(release_sha256 "$ASSET_NAME")" "$ASSET_NAME" \
      || die "Refusing to install $ASSET_NAME; $NOT_CHANGED"
    chmod 755 "$STAGED_BIN"
  elif [[ -n "$RELEASE_DIR" ]]; then
    die "Cannot read $ASSET_NAME from $RELEASE_DIR; $NOT_CHANGED"
  else
    rm -f "$STAGED_BIN"
    STAGED_BIN=""
    log_warn "Binary download failed, falling back to source build"
    FROM_SOURCE=1
  fi
fi

if [[ $FROM_SOURCE -eq 1 ]]; then
  log "Building from source..."

  # Check for git and bun
  command -v git &>/dev/null || die "git is required for source builds"
  command -v bun &>/dev/null || die "bun is required for source builds (https://bun.sh)"

  TMP_DIR="$(mktemp -d)" || die "Cannot create a temporary directory; $NOT_CHANGED"

  log "Cloning repository..."
  # Fetch a commit by object ID. Named releases use their tag, and only an
  # unresolved latest release uses the default branch.
  if [[ -n "$SOURCE_REVISION" ]]; then
    git -C "$TMP_DIR" init -q \
      && git -C "$TMP_DIR" fetch --depth 1 --no-tags "https://github.com/$OWNER/$REPO.git" "$SOURCE_REVISION" \
      && git -C "$TMP_DIR" checkout -q --detach FETCH_HEAD \
      && [[ "$(git -C "$TMP_DIR" rev-parse HEAD)" == "$SOURCE_REVISION" ]] \
      || die "Cannot check out requested commit $SOURCE_REVISION of $OWNER/$REPO; $NOT_CHANGED"
  elif [[ -n "$VERSION" ]]; then
    git clone --depth 1 --branch "$VERSION" "https://github.com/$OWNER/$REPO.git" "$TMP_DIR" \
      || die "Cannot clone tag $VERSION of $OWNER/$REPO; $NOT_CHANGED"
  else
    git clone --depth 1 "https://github.com/$OWNER/$REPO.git" "$TMP_DIR" \
      || die "Cannot clone $OWNER/$REPO; $NOT_CHANGED"
  fi

  log "Installing dependencies and building..."
  # Chained explicitly: `set -e` does not apply inside `( ... ) || die`.
  (
    cd "$TMP_DIR" || exit 1
    if [[ -n "$SOURCE_REVISION" ]]; then
      [[ -f bun.lock || -f bun.lockb ]] || die "The requested commit has no Bun lockfile; $NOT_CHANGED"
      bun install --frozen-lockfile || exit 1
    else
      bun install --frozen-lockfile 2>/dev/null || bun install || exit 1
    fi
    bun run build
  ) || die "Build failed; $NOT_CHANGED"

  built_binary="$TMP_DIR/dist/phage-explorer"
  if [[ "$OS" == windows && -f "$built_binary.exe" ]]; then
    built_binary="$built_binary.exe"
  fi
  [[ -f "$built_binary" ]] || die "Build failed: binary not found; $NOT_CHANGED"
  STAGED_BIN="$(new_staging_file "$DEST" "$BINARY")"
  if ! { cp "$built_binary" "$STAGED_BIN" && chmod 755 "$STAGED_BIN"; }; then
    die "Cannot stage the built binary; $NOT_CHANGED"
  fi
  log_success "Binary built from source"
  if [[ "$DATABASE_MODE" != skip && $SKIP_CHECKSUMS -eq 0 ]]; then
    EXPECTED_DB="$(source_catalog_sha256)" || EXPECTED_DB=""
  fi
fi

# ─────────────────────────────────────────────────────────────────────────────
# Step 5: Install database (optional)
# ─────────────────────────────────────────────────────────────────────────────

log_step 5 "Database setup..."

# A fresh one-line install must support a plain `phage-explorer` launch.
# Existing catalogs may contain local preferences or user-managed data.
if [[ "$DATABASE_MODE" == missing && ( -e "$DB_PATH" || -L "$DB_PATH" ) ]]; then
  [[ -f "$DB_PATH" ]] || die "Expected an existing catalog file at $DB_PATH; $NOT_CHANGED"
  select_existing_catalog
fi
if [[ "$DATABASE_MODE" == keep ]]; then
  log "Keeping the existing catalog at $DB_PATH (use --with-database to replace it)."
elif [[ "$DATABASE_MODE" != skip ]]; then
  mkdir -p "$DATA_DIR" || die "Failed to create directory: $DATA_DIR; $NOT_CHANGED"
  if [[ "$DATABASE_MODE" == missing ]]; then
    DB_STAGE_DIR="$(mktemp -d "$DATA_DIR/.phage.db.download.XXXXXX")" || die "Cannot stage a new catalog; $NOT_CHANGED"
    STAGED_DB="$DB_STAGE_DIR/phage.db"
  else
    STAGED_DB="$(new_staging_file "$DATA_DIR" "phage.db")"
  fi

  if [[ $FROM_SOURCE -eq 1 ]]; then
    # The repository ships the release database together with its manifest.
    SRC_DB="$TMP_DIR/packages/web/public/phage.db"
    [[ -f "$SRC_DB" ]] || die "The source tree has no packages/web/public/phage.db; $NOT_CHANGED"
    cp "$SRC_DB" "$STAGED_DB" || die "Cannot stage the database; $NOT_CHANGED"
    verify_sha256 "$STAGED_DB" "$EXPECTED_DB" "phage.db (source tree, per phage.db.manifest.json)" \
      || die "Refusing to install the database; $NOT_CHANGED"
  elif [[ -n "$VERSION" || -n "$RELEASE_DIR" ]]; then
    # Whatever the transport, the installed bytes must be the phage.db the
    # release publishes a checksum for.
    fetch_release_checksums
    if [[ -z "$EXPECTED_DB" ]]; then EXPECTED_DB="$(release_sha256 phage.db)"; fi
    [[ $SKIP_CHECKSUMS -eq 1 || -n "$EXPECTED_DB" ]] \
      || die "Release ${VERSION:-directory} publishes no SHA-256 for phage.db; refusing to install an unverified database; $NOT_CHANGED"

    DB_STAGED_OK=0
    if command -v gunzip &>/dev/null; then
      DB_DOWNLOAD="$(new_staging_file "$DATA_DIR" "phage.db.gz")"
      if read_release_asset phage.db.gz "$DB_DOWNLOAD" 2>/dev/null; then
        if gunzip -c "$DB_DOWNLOAD" >"$STAGED_DB" \
          && verify_sha256 "$STAGED_DB" "$EXPECTED_DB" "phage.db (from phage.db.gz)"; then
          DB_STAGED_OK=1
        else
          log_warn "The compressed database did not verify; trying the uncompressed asset"
        fi
      else
        log "Compressed database not available, trying uncompressed..."
      fi
    fi
    if [[ $DB_STAGED_OK -eq 0 ]]; then
      if ! read_release_asset phage.db "$STAGED_DB" 2>/dev/null; then
        [[ -z "$RELEASE_DIR" ]] || die "Cannot read phage.db from $RELEASE_DIR; $NOT_CHANGED"
        die "Could not download the database from release $VERSION; $NOT_CHANGED"
      fi
      verify_sha256 "$STAGED_DB" "$EXPECTED_DB" "phage.db" \
        || die "Refusing to install the database; $NOT_CHANGED"
    fi
  else
    die "No release version was resolved, so no verified database can be installed; $NOT_CHANGED"
  fi
  chmod 644 "$STAGED_DB"
else
  log "Skipping the catalog (--without-database). Use --with-database to install it later."
fi

# Reject directories (including symlinks to directories): portable mv would
# otherwise move the staged file *inside* the destination and report success.
check_install_target() {
  if [[ -d "$1" || ( -e "$1" && ! -f "$1" ) ]]; then
    die "Expected a file destination at $1; $NOT_CHANGED"
  fi
}
check_install_target "$INSTALL_PATH"
if [[ "${INSTALL_PATH##*/}" == phage.db && "$DEST" -ef "$DATA_DIR" ]]; then
  die "The binary and database share a destination at $DB_PATH; $NOT_CHANGED"
fi
if [[ -n "$STAGED_DB" ]]; then
  check_install_target "$DB_PATH"
  if [[ "$DATABASE_MODE" == replace && ( -e "$DB_PATH" || -L "$DB_PATH" ) ]]; then
    DB_BACKUP="$(mktemp "$DATA_DIR/.phage.db.rollback.XXXXXX")" || die "Cannot stage a database backup; $NOT_CHANGED"
    cp -a "$DB_PATH" "$DB_BACKUP" || die "Cannot back up $DB_PATH; $NOT_CHANGED"
  fi
  if [[ -n "$AUTO_PREVIOUS_SHA" ]]; then
    # Downloading the target can take time. Check both the rollback copy and
    # the live file before replacing a catalog the user did not explicitly select.
    if ! standalone_catalog || [[ -z "$DB_BACKUP" || -L "$DB_BACKUP" ]] \
      || [[ "$(sha256_of "$DB_BACKUP")" != "$AUTO_PREVIOUS_SHA" || "$(sha256_of "$DB_PATH")" != "$AUTO_PREVIOUS_SHA" ]]; then
      die "The existing catalog changed during the upgrade; $NOT_CHANGED"
    fi
  fi
  # An explicit replacement authorizes replacing the catalog, but a backup of
  # its main file cannot restore live SQLite state. Orphaned journals also make
  # it unsafe to install new database pages at a previously empty path.
  if catalog_has_sidecars; then
    die "SQLite journal files exist beside $DB_PATH. Close applications using the catalog and let SQLite finish recovery before retrying, or use --without-database for a binary-only upgrade; $NOT_CHANGED"
  fi
  COMMITTING_PAIR=1
  if [[ "$DATABASE_MODE" == missing ]]; then
    # link(2) publishes complete verified bytes only if phage.db is absent.
    # Pass the parent directory so a competing directory or symlink cannot be
    # interpreted as the directory into which ln should put the staged file.
    if ! ln "$STAGED_DB" "$DATA_DIR/"; then
      if [[ -e "$DB_PATH" || -L "$DB_PATH" ]]; then
        die "A catalog destination appeared at $DB_PATH; $NOT_CHANGED"
      fi
      die "Cannot create a hard link in $DATA_DIR for a new catalog. Use --with-database to allow replacement; $NOT_CHANGED"
    fi
  else
    mv -f "$STAGED_DB" "$DB_PATH" || die "Could not install $DB_PATH"
  fi
fi
mv -f "$STAGED_BIN" "$INSTALL_PATH" || die "Could not install $INSTALL_PATH"
COMMITTING_PAIR=0
log_success "Binary installed: $INSTALL_PATH"
if [[ -n "$STAGED_DB" ]]; then log_success "Database installed: $DB_PATH"; fi

# ─────────────────────────────────────────────────────────────────────────────
# Step 6: Update PATH (optional)
# ─────────────────────────────────────────────────────────────────────────────

log_step 6 "Finalizing installation..."

# Check if DEST is in PATH
if [[ ":$PATH:" != *":$DEST:"* ]]; then
  log_warn "$DEST is not in your PATH"

  if [[ $EASY_MODE -eq 1 ]]; then
    SHELL_RC=""
    if [[ -f "$HOME/.zshrc" ]]; then
      SHELL_RC="$HOME/.zshrc"
    elif [[ -f "$HOME/.bashrc" ]]; then
      SHELL_RC="$HOME/.bashrc"
    elif [[ -f "$HOME/.bash_profile" ]]; then
      SHELL_RC="$HOME/.bash_profile"
    fi

    if [[ -n "$SHELL_RC" ]]; then
      EXPORT_LINE="export PATH=\"\$PATH:$DEST\""
      if ! grep -q "$DEST" "$SHELL_RC" 2>/dev/null; then
        echo "" >> "$SHELL_RC"
        echo "# Added by phage-explorer installer" >> "$SHELL_RC"
        echo "$EXPORT_LINE" >> "$SHELL_RC"
        log_success "Added $DEST to PATH in $SHELL_RC"
        log "Run: source $SHELL_RC"
      fi
    fi
  else
    log "Add to your shell profile:"
    echo -e "  ${BOLD}export PATH=\"\$PATH:$DEST\"${NC}"
  fi
fi

# ─────────────────────────────────────────────────────────────────────────────
# Done!
# ─────────────────────────────────────────────────────────────────────────────

echo ""
echo -e "${GREEN}${BOLD}Installation complete!${NC}"
echo ""
echo -e "  Binary: ${CYAN}$INSTALL_PATH${NC}"
[[ -f "$DB_PATH" ]] && echo -e "  Database: ${CYAN}$DB_PATH${NC}"
echo ""
echo -e "  Run: ${BOLD}$BINARY${NC}"
echo ""

# Verify installation
if [[ -x "$INSTALL_PATH" ]]; then
  log_success "Binary is executable"
else
  die "Binary is not executable: $INSTALL_PATH"
fi

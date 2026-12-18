#!/bin/sh
set -eu

# Save the installer for updates even when run from a pipe.
install() {
    lib=${HOME:?}/.local/lib/sprocket
    mkdir -p "$lib" "$HOME/.local/bin"
    helper=$(mktemp "$lib/.setup.XXXXXXXX")
    trap 'rm -f "$helper"' EXIT
    cat > "$helper" <<'UPDATE'
#!/bin/sh
set -eu
bin=${HOME:?}/.local/bin
lib=$HOME/.local/lib/sprocket
registry=https://registry.npmjs.org

# The public symlink launches the app. The host runs the versioned file directly
# with "check" or "install", even after a newer release replaces the symlink.
if [ "${0##*/}" = sprocket ]; then
    launcher=$(readlink "$bin/sprocket")
    release=${launcher%/*}
    export SPROCKET_UPDATE_NODE=/bin/sh SPROCKET_UPDATE_SCRIPT="$launcher"
    unset SPROCKET_UPDATE_MANAGED
    case ${1:-} in
        update|upgrade)
            case "$#:${2:-}" in
                1:) exec /bin/sh "$launcher" install ;;
                2:--check) exec /bin/sh "$launcher" check ;;
            esac ;;
    esac

    restart=$(mktemp -d "$release/.restart.XXXXXXXX")
    trap 'rm -rf "$restart"' EXIT
    export SPROCKET_RESTART_FILE=$restart/request
    code=0
    "$release/bin/sprocket" "$@" || code=$?
    if [ -s "$SPROCKET_RESTART_FILE" ]; then
        rm -rf "$restart"
        export SPROCKET_RESTARTED=1
        exec "$bin/sprocket" "$@"
    fi
    exit "$code"
fi

fail() {
    printf 'Sprocket: %s\n' "$1" >&2
    exit 1
}

download() {
    curl -qfsS --retry 2 --connect-timeout 15 -o "$2" "$1"
}

field() {
    if [ "$os" = Darwin ]; then
        plutil -extract "$1" raw -o - "$2"
    else
        python3 -I -c 'import json, sys
value = json.load(sys.stdin)
for key in sys.argv[1].split("."): value = value[key]
print(value)' "$1" < "$2"
    fi
}

fetch_package() {
    url=$(field dist.tarball "$1")
    [ "$url" = "$registry/$2/-/${2##*/}-$version.tgz" ] || fail "Unexpected tarball URL for $2."
    integrity=$(field dist.integrity "$1")
    download "$url" "$3"
    if [ "$os" = Darwin ]; then
        openssl dgst -sha512 -binary "$3" > "$tmp/digest"
        digest=$(openssl base64 -A -in "$tmp/digest")
    else
        digest=$(python3 -I -c 'import base64, hashlib, sys
h = hashlib.sha512()
for chunk in iter(lambda: sys.stdin.buffer.read(1048576), b""): h.update(chunk)
print(base64.b64encode(h.digest()).decode())' < "$3")
    fi
    [ "$integrity" = "sha512-$digest" ] || fail "SHA-512 verification failed for $2."
}

target() {
    case $(uname -m) in
        arm64|aarch64) arch=arm64 ;;
        x86_64) arch=x64 ;;
        *) fail 'Sprocket requires an x64 or ARM64 processor.' ;;
    esac
    case $os in
        Darwin)
            # A terminal running under Rosetta reports x86_64.
            if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
                arch=arm64
            fi
            echo "darwin-$arch" ;;
        Linux)
            getconf GNU_LIBC_VERSION >/dev/null 2>&1 || fail 'Sprocket requires glibc on Linux.'
            command -v python3 >/dev/null || fail 'Install python3 and rerun this command.'
            echo "linux-$arch-gnu" ;;
        *) fail 'Use this installer on macOS or Linux. On Windows, use install.ps1.' ;;
    esac
}

activate() {
    if [ -e "$bin/sprocket" ] || [ -L "$bin/sprocket" ]; then
        case $(readlink "$bin/sprocket" || true) in
            "$lib"/*/launch) ;;
            *) fail "Move the existing $bin/sprocket before installing." ;;
        esac
    fi
    package=@spikonado/sprocket-$platform
    release=$lib/$version-$platform
    if [ ! -d "$release" ]; then
        printf 'Installing Sprocket %s (%s)...\n' "$version" "$platform" >&2
        download "$registry/@spikonado%2f${package##*/}/$version" "$tmp/native.json"
        fetch_package "$tmp/native.json" "$package" "$tmp/native.tgz"
        fetch_package "$tmp/app.json" usesprocket "$tmp/app.tgz"

        # The native server looks for the matching web app relative to its executable.
        prefix=$tmp/release
        mkdir -p "$prefix/bin" "$prefix/share/sprocket"
        tar -xOzf "$tmp/native.tgz" package/bin/sprocket > "$prefix/bin/sprocket"
        [ -s "$prefix/bin/sprocket" ] || fail 'Missing native CLI.'
        chmod 755 "$prefix/bin/sprocket"
        tar -xzf "$tmp/app.tgz" -C "$prefix/share/sprocket" --strip-components 1 package/web
        [ -s "$prefix/share/sprocket/web/index.html" ] || fail 'Missing web app.'
        mv "$prefix" "$release"
    fi
    [ -x "$release/bin/sprocket" ] && [ -s "$release/share/sprocket/web/index.html" ] ||
        fail "Incomplete installation. Remove $release and retry."
    cp "$0" "$tmp/launch"
    chmod 755 "$tmp/launch"
    mv -f "$tmp/launch" "$release/launch"
    ln -s "$release/launch" "$tmp/sprocket"
    mv -f "$tmp/sprocket" "$bin/sprocket"
}

os=$(uname -s)
platform=$(target)
tmp=$(mktemp -d "$lib/.install.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
download "$registry/usesprocket/latest" "$tmp/app.json"
version=$(field version "$tmp/app.json")
case $version in *[!0-9.]*) fail 'Invalid stable version.' ;; esac
printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || fail 'Invalid stable version.'

if [ "$1" = setup ]; then
    activate
    exit 0
fi
current=${0%/*}
current=${current##*/}
current=${current%%-*}
status=idle
if awk -v a="$version" -v b="$current" 'BEGIN {
    split(a,x,"[.]"); split(b,y,"[.]")
    for(i=1;i<=3;i++) if(x[i]+0 != y[i]+0) exit !(x[i]+0 > y[i]+0)
    exit 1
}'; then
    status=available
    if [ "$1" = install ]; then
        activate
        status=installed
    fi
fi
if [ "${SPROCKET_UPDATE_MANAGED:-}" = 1 ]; then
    printf '{"status":"%s","currentVersion":"%s","version":"%s","restartLauncher":"sprocket"}\n' "$status" "$current" "$version"
else
    case $status in
        idle) printf 'Sprocket %s is up to date.\n' "$current" ;;
        available) printf 'Sprocket %s is available. Run sprocket update to install it.\n' "$version" ;;
        installed) printf 'Updated Sprocket to %s.\n' "$version" ;;
    esac
fi
UPDATE
    /bin/sh "$helper" setup

    bin=$HOME/.local/bin
    if [ "$(command -v sprocket || true)" != "$bin/sprocket" ]; then
        case ${SHELL:-} in
            */fish) printf 'Run this first:\n  fish_add_path --prepend --move "$HOME/.local/bin"\n' ;;
            *)
                case ${SHELL:-} in
                    */zsh) profile='~/.zshrc' ;;
                    */bash) profile='~/.bashrc' ;;
                    *) profile='your shell startup file' ;;
                esac
                printf 'Run this first and add it to %s for future terminals:\n  export PATH="$HOME/.local/bin:$PATH"\n' "$profile" ;;
        esac
    fi
    printf 'Launch Sprocket:\n  sprocket\n'
}

install

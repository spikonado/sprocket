#!/bin/sh
set -eu

fail() {
    printf 'Sprocket: %s\n' "$1" >&2
    exit 1
}

download() {
    curl -qfsS --retry 2 --connect-timeout 15 -o "$2" "$1"
}

fetch_package() {
    url=$(plutil -extract dist.tarball raw -o - "$1")
    [ "$url" = "$registry/$2/-/${2##*/}-$version.tgz" ] || fail "Unexpected tarball URL for $2."
    integrity=$(plutil -extract dist.integrity raw -o - "$1")
    download "$url" "$3"
    openssl dgst -sha512 -binary "$3" > "$tmp/digest"
    digest=$(openssl base64 -A -in "$tmp/digest")
    [ "$integrity" = "sha512-$digest" ] || fail "SHA-512 verification failed for $2."
}

main() {
    [ "$(uname -s)" = Darwin ] || fail 'This installer requires macOS.'
    case $(uname -m) in
        arm64) arch=arm64 ;;
        x86_64)
            arch=x64
            # A terminal running under Rosetta reports x86_64.
            if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
                arch=arm64
            fi
            ;;
        *) fail 'Expected an Apple silicon or Intel Mac.' ;;
    esac

    bin=${HOME:?}/.local/bin
    lib=$HOME/.local/lib/sprocket
    mkdir -p "$bin" "$lib"
    if [ -e "$bin/sprocket" ] || [ -L "$bin/sprocket" ]; then
        case $(readlink "$bin/sprocket" || true) in
            "$lib"/*/bin/sprocket) ;;
            *) fail "Move the existing $bin/sprocket before installing." ;;
        esac
    fi
    tmp=$(mktemp -d "$lib/.install.XXXXXXXX")
    trap 'rm -rf "$tmp"' EXIT
    trap 'exit 1' HUP INT TERM

    registry=https://registry.npmjs.org
    download "$registry/usesprocket/latest" "$tmp/app.json"
    version=$(plutil -extract version raw -o - "$tmp/app.json")
    case $version in ''|*[!0-9A-Za-z.+-]*) fail 'Invalid npm version.' ;; esac
    package=@spikonado/sprocket-darwin-$arch
    release=$lib/$version-$arch
    printf 'Installing Sprocket %s for macOS (%s)...\n' "$version" "$arch"

    if [ ! -d "$release" ]; then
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
    ln -s "$release/bin/sprocket" "$tmp/sprocket"
    mv -f "$tmp/sprocket" "$bin/sprocket"
    printf 'Installed %s/sprocket\n' "$bin"

    printf 'Launch Sprocket in your browser with:\n  ~/.local/bin/sprocket --web\n'
    if [ "$(command -v sprocket || true)" != "$bin/sprocket" ]; then
        printf 'To use the shorter sprocket command, add this to your shell startup file:\n'
        case ${SHELL:-} in
            */fish) printf '  fish_add_path "$HOME/.local/bin"\n' ;;
            *) printf '  export PATH="$HOME/.local/bin:$PATH"\n' ;;
        esac
    fi
}

main

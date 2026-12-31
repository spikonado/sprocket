use super::*;

#[test]
fn fontconfig_keeps_the_hosts_font_dirs_and_rules_it_can_read() {
    let host = tempfile::tempdir().unwrap();
    let conf_d = host.path().join("conf.d");
    fs::create_dir(&conf_d).unwrap();
    let fonts_conf = |includes: &str| {
        format!(
            "<fontconfig>\n\t<dir>/usr/share/fonts</dir>\n\t{includes}\n\t<include ignore_missing=\"yes\">local.conf</include>\n</fontconfig>\n"
        )
    };
    fs::write(
        host.path().join("fonts.conf"),
        fonts_conf("<include ignore_missing=\"yes\">conf.d</include>"),
    )
    .unwrap();
    for (name, contents) in [
        ("00-cache.conf", "<dir>/nix/store/fonts</dir>"),
        ("48-guessfamily.conf", "<edit name=\"genericfamily\"/>"),
        ("60-latin.conf", "<alias/>"),
        ("README", "<dir>/ignored</dir>"),
    ] {
        fs::write(conf_d.join(name), contents).unwrap();
    }

    assert_eq!(
        host_fontconfig(host.path()),
        fonts_conf(&format!(
            "<include ignore_missing=\"yes\">{}</include>\n<include ignore_missing=\"yes\">{}</include>",
            conf_d.join("00-cache.conf").display(),
            conf_d.join("60-latin.conf").display()
        ))
    );
}

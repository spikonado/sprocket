use super::*;

fn connector(data_dir: &Path) -> KiCadConnector {
    KiCadConnector::new(data_dir, Arc::new(PythonTools::new(data_dir).unwrap())).unwrap()
}

fn ready_install(connector: &KiCadConnector, version: &str) -> PathBuf {
    let dir = connector.root.join(version);
    fs::create_dir_all(dir.join(LAUNCHER_DIR)).unwrap();
    fs::write(dir.join(LAUNCHER_DIR).join("kicad-cli"), "old launcher").unwrap();
    fs::write(dir.join(KICAD_VERSION_FILE), "11.0.1\n").unwrap();
    dir
}

fn fail_downloads(connector: &mut KiCadConnector) {
    connector.client = reqwest::Client::builder()
        .proxy(reqwest::Proxy::all("http://127.0.0.1:0").unwrap())
        .build()
        .unwrap();
}

async fn check_finds(connector: &KiCadConnector, version: &str) {
    *connector.check.lock().await = Some(Check {
        at: Instant::now(),
        latest: Ok(Arc::new(Latest {
            version: version.to_owned(),
            commit: String::new(),
            release: serde_json::from_str(include_str!("../../../tools/kicad/releases.json"))
                .unwrap(),
        })),
    });
}

#[tokio::test]
async fn keeps_an_older_install_usable_and_updatable_until_uninstalled() {
    let data_dir = tempfile::tempdir().unwrap();
    let connector = connector(data_dir.path());
    check_finds(&connector, "v0.2.0").await;
    let old = ready_install(&connector, "v0.0.1");
    fs::write(old.join(LIBRARIES_FILE), "/kicad/share\n").unwrap();
    fs::create_dir_all(old.join(ROUTING_TOOLS_DIR)).unwrap();
    fs::create_dir_all(connector.root.join(".staging-interrupted")).unwrap();

    let status = connector.status().await;
    assert_eq!(status.state, ConnectorState::Installed);
    assert!(status.update_available);
    assert_eq!(status.kicad_version.as_deref(), Some("11.0.1"));
    assert!(matches!(
        connector.software_state().await,
        SoftwareState::UpdateAvailable
    ));
    assert_eq!(connector.installed_version().as_deref(), Some("v0.0.1"));
    assert_eq!(
        connector.installed().unwrap(),
        "KiCad connector v0.0.1 (KiCad 11.0.1)"
    );
    assert_eq!(
        connector.environment(),
        vec![
            (
                OsString::from(LIBRARIES_VARIABLE),
                OsString::from("/kicad/share")
            ),
            (
                OsString::from(ROUTING_TOOLS_VARIABLE),
                old.join(ROUTING_TOOLS_DIR).into_os_string()
            ),
        ]
    );

    repair_unless_installing(&connector.root).unwrap();
    assert!(!connector.root.join(".staging-interrupted").exists());
    assert_eq!(
        fs::read_to_string(connector.bin_dir().join("kicad-cli")).unwrap(),
        "old launcher"
    );

    *connector.check.lock().await = Some(Check {
        at: Instant::now(),
        latest: Err("Offline".into()),
    });
    let status = connector.status().await;
    assert_eq!(status.state, ConnectorState::Installed);
    assert!(status.error.is_none());
    assert!(matches!(
        connector.software_state().await,
        SoftwareState::Installed
    ));
    assert_eq!(connector.installed_version().as_deref(), Some("v0.0.1"));

    let current = ready_install(&connector, "v0.10.0");
    fs::create_dir_all(current.join(CONFIG_DIR)).unwrap();
    check_finds(&connector, "v0.10.0").await;
    assert!(!connector.status().await.update_available);
    assert_eq!(connector.installed_version().as_deref(), Some("v0.10.0"));
    assert!(connector.environment().contains(&(
        CONFIG_VARIABLE.into(),
        current.join(CONFIG_DIR).into_os_string()
    )));

    connector.uninstall().await.unwrap();
    assert_eq!(connector.status().await.state, ConnectorState::NotInstalled);
    assert!(!connector.bin_dir().exists());
}

#[tokio::test]
async fn uninstall_blocks_background_install_while_waiting_for_the_machine_lock() {
    let data_dir = tempfile::tempdir().unwrap();
    let connector = Arc::new(connector(data_dir.path()));
    ready_install(&connector, "v0.0.1");
    let held = acquire_lock(connector.root.join(INSTALL_LOCK))
        .await
        .unwrap();
    let uninstall = connector.uninstall();
    tokio::pin!(uninstall);
    assert!(uninstall.as_mut().now_or_never().is_none());
    assert!(matches!(
        connector.software_state().await,
        SoftwareState::Installing
    ));
    assert!(connector.installed_version().is_none());
    assert!(connector.environment().is_empty());
    connector.start_install_or_update();
    drop(held);
    uninstall.await.unwrap();
    assert!(matches!(
        connector.software_state().await,
        SoftwareState::NotInstalled
    ));
    assert!(connector.installed_version().is_none());
}

#[tokio::test]
async fn failed_update_removes_all_owned_files_without_removing_shared_or_user_software() {
    let data_dir = tempfile::tempdir().unwrap();
    let mut connector = connector(data_dir.path());
    fail_downloads(&mut connector);
    let old = ready_install(&connector, "v0.0.1");
    for path in [
        old.join("kicad/bin/kicad-cli"),
        old.join("venv/bin/python"),
        old.join(KIPY_API_FILE),
        old.join(CONFIG_DIR).join("11.0/sym-lib-table"),
        connector.root.join("v0.2.0/venv/bin/python"),
        connector.root.join(".staging-interrupted/helper.py"),
        connector.root.join(".v0.0.2.123.removing/kicad-cli"),
        connector.root.join(CONFIG_DIR).join("sym-lib-table"),
        connector.bin_dir().join("kicad-cli"),
    ] {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "owned").unwrap();
    }
    let preserved = [
        connector.python.uv(),
        connector.python.python(),
        data_dir.path().join("user-kicad/bin/kicad-cli"),
        data_dir
            .path()
            .join("native-config/kicad/11.0/sym-lib-table"),
    ];
    for path in &preserved {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "user or shared").unwrap();
    }

    assert!(connector.install_or_update().await.is_err());
    let SoftwareState::Retry { error } = connector.software_state().await else {
        panic!("a failed update must offer a retry");
    };
    assert!(!error.is_empty());
    assert!(connector.installed_version().is_none());
    assert!(connector.environment().is_empty());
    assert_eq!(
        fs::read_dir(&connector.root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect::<Vec<_>>(),
        vec![OsString::from(INSTALL_LOCK)]
    );
    for path in preserved {
        assert_eq!(fs::read_to_string(path).unwrap(), "user or shared");
    }

    connector.uninstall().await.unwrap();
    assert!(matches!(
        connector.software_state().await,
        SoftwareState::NotInstalled
    ));
}

#[tokio::test]
async fn locked_versions_report_cleanup_failure_and_do_not_prevent_other_cleanup() {
    let data_dir = tempfile::tempdir().unwrap();
    let mut connector = connector(data_dir.path());
    fail_downloads(&mut connector);
    let locked = ready_install(&connector, "v0.0.1");
    let held = open_lock_file(&locked.join(INSTALL_LOCK)).unwrap();
    held.lock().unwrap();
    ready_install(&connector, "v0.0.2");
    fs::create_dir_all(connector.bin_dir()).unwrap();
    fs::create_dir_all(connector.root.join(".staging-interrupted")).unwrap();

    let error = connector.install_or_update().await.unwrap_err();
    assert!(format!("{error:#}").contains("Close KiCad and retry"));
    assert!(locked.exists());
    assert!(!connector.root.join("v0.0.2").exists());
    assert!(!connector.bin_dir().exists());
    assert!(!connector.root.join(".staging-interrupted").exists());
    assert!(matches!(
        connector.software_state().await,
        SoftwareState::Retry { .. }
    ));
    assert!(connector.installed_version().is_none());
    assert!(connector.environment().is_empty());
    assert!(connector.uninstall().await.is_err());

    held.unlock().unwrap();
    drop(held);
    connector.uninstall().await.unwrap();
    assert!(connector.installed_version().is_none());
    assert!(matches!(
        connector.software_state().await,
        SoftwareState::NotInstalled
    ));
}

#[tokio::test]
async fn a_new_machine_and_an_incomplete_install_do_not_report_installed_software() {
    let data_dir = tempfile::tempdir().unwrap();
    let connector = connector(data_dir.path());
    repair_unless_installing(&connector.root).unwrap();
    assert!(matches!(
        connector.software_state().await,
        SoftwareState::NotInstalled
    ));
    assert!(!connector.root.exists());
    assert!(connector.check.lock().await.is_none());
    connector.uninstall().await.unwrap();
    assert!(!connector.root.exists());

    fs::create_dir_all(connector.root.join("v0.1.0/venv")).unwrap();
    assert!(connector.installed_version().is_none());
    assert!(matches!(
        connector.software_state().await,
        SoftwareState::NotInstalled
    ));
}

#[test]
fn reads_kicad_versions() {
    assert_eq!(major_minor("10.99.0-6189-g113c71d59d"), Some((10, 99)));
    assert_eq!(major_minor("(9.0.2)"), Some((9, 0)));
}

#[test]
fn copies_lib_tables_into_fresh_connector_config() {
    let directory = tempfile::tempdir().unwrap();
    let (template, config) = (
        directory.path().join("template"),
        directory.path().join("connector/config/11.0"),
    );
    fs::create_dir_all(&template).unwrap();
    fs::write(template.join("fp-lib-table"), "template fp").unwrap();
    fs::write(template.join("sym-lib-table"), "template sym").unwrap();
    copy_lib_tables(&template, &config).unwrap();

    assert_eq!(
        fs::read_to_string(config.join("fp-lib-table")).unwrap(),
        "template fp"
    );
    assert_eq!(
        fs::read_to_string(config.join("sym-lib-table")).unwrap(),
        "template sym"
    );
}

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

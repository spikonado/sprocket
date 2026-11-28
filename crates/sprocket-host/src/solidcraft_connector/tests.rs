use super::*;

fn seed_install(connector: &SolidCraftConnector, version: &str) {
    let cli = executable(&connector.root.join(version));
    fs::create_dir_all(cli.parent().unwrap()).unwrap();
    fs::write(cli, b"installed CLI").unwrap();
    fs::write(connector.root.join(CURRENT_FILE), version).unwrap();
}

#[tokio::test]
async fn failed_update_keeps_previous_install_usable_and_uninstall_removes_it() {
    let temp = tempfile::tempdir().unwrap();
    let connector = Arc::new(SolidCraftConnector::new(temp.path()).unwrap());
    seed_install(&connector, "0.1.0");
    connector.finish(Err(anyhow::anyhow!("download failed")));

    let status = connector.status().await;
    assert_eq!(status.state, ConnectorState::Installed);
    assert!(status.update_available);
    assert_eq!(status.error.as_deref(), Some("download failed"));
    assert!(connector.executable().unwrap().is_absolute());
    assert!(connector.installed().unwrap().contains("0.1.0"));

    connector.uninstall().await.unwrap();
    assert_eq!(connector.status().await.state, ConnectorState::NotInstalled);
    assert!(!connector.root.join("0.1.0").exists());
    assert!(connector.executable().is_none());
}

#[tokio::test]
async fn incomplete_install_is_not_exposed_and_setup_operations_do_not_overlap() {
    let temp = tempfile::tempdir().unwrap();
    let connector = Arc::new(SolidCraftConnector::new(temp.path()).unwrap());
    seed_install(&connector, "0.1.0");
    fs::remove_file(connector.executable().unwrap()).unwrap();
    assert_eq!(connector.status().await.state, ConnectorState::NotInstalled);
    *connector.activity() = Activity::Installing;
    connector.start_install_or_update();
    assert!(connector.uninstall().await.is_err());
    assert_eq!(connector.status().await.state, ConnectorState::Installing);
}

#[tokio::test]
async fn removal_finishes_when_the_request_disconnects() {
    let temp = tempfile::tempdir().unwrap();
    let connector = Arc::new(SolidCraftConnector::new(temp.path()).unwrap());
    seed_install(&connector, "0.1.0");
    let lock = acquire_lock(connector.root.join(INSTALL_LOCK))
        .await
        .unwrap();
    {
        let mut request = Box::pin(connector.uninstall());
        assert!(futures::poll!(&mut request).is_pending());
    }
    connector.start_install_or_update();
    assert!(matches!(*connector.activity(), Activity::Uninstalling));
    assert!(connector.uninstall().await.is_err());
    drop(lock);
    tokio::time::timeout(Duration::from_secs(5), async {
        while matches!(*connector.activity(), Activity::Uninstalling) {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(connector.status().await.state, ConnectorState::NotInstalled);
    assert!(!connector.root.join("0.1.0").exists());
    connector.uninstall().await.unwrap();
}

#[test]
fn extracts_cli_and_notices_from_tar_and_zip() {
    let temp = tempfile::tempdir().unwrap();
    let cli_name = format!("solidcraft-cli{}", std::env::consts::EXE_SUFFIX);
    let contents = b"CLI contents";
    let files = [
        (format!("release/{cli_name}"), contents.as_slice()),
        ("release/NOTICE".to_owned(), b"notice".as_slice()),
        ("release/ignored.txt".to_owned(), b"ignored".as_slice()),
    ];
    let tar_path = temp.path().join("cli.tar.gz");
    let gzip = flate2::write::GzEncoder::new(
        File::create(&tar_path).unwrap(),
        flate2::Compression::fast(),
    );
    let mut tar = tar::Builder::new(gzip);
    for (name, data) in &files {
        let mut header = tar::Header::new_gnu();
        header.set_size(data.len() as u64);
        header.set_mode(0o755);
        header.set_cksum();
        tar.append_data(&mut header, name, *data).unwrap();
    }
    tar.into_inner().unwrap().finish().unwrap();
    let tar_dir = temp.path().join("tar");
    unpack(&tar_path, &executable(&tar_dir), false).unwrap();
    assert_eq!(fs::read(executable(&tar_dir)).unwrap(), contents);
    assert_eq!(fs::read(tar_dir.join("bin/NOTICE")).unwrap(), b"notice");
    assert_eq!(fs::read_dir(tar_dir.join("bin")).unwrap().count(), 2);

    let zip_path = temp.path().join("cli.zip");
    let mut zip = zip::ZipWriter::new(File::create(&zip_path).unwrap());
    for (name, data) in &files {
        zip.start_file(name.as_str(), zip::write::SimpleFileOptions::default())
            .unwrap();
        std::io::Write::write_all(&mut zip, data).unwrap();
    }
    zip.finish().unwrap();
    let zip_dir = temp.path().join("zip");
    unpack(&zip_path, &executable(&zip_dir), true).unwrap();
    assert_eq!(fs::read(executable(&zip_dir)).unwrap(), contents);
    assert_eq!(fs::read(zip_dir.join("bin/NOTICE")).unwrap(), b"notice");
    assert_eq!(fs::read_dir(zip_dir.join("bin")).unwrap().count(), 2);
}

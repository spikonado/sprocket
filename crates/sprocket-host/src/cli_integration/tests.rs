use std::io::Write;

use super::*;

#[test]
fn unpacks_tar_gz_binary_and_creates_aliases() {
    let dir = tempfile::tempdir().unwrap();
    let archive_path = dir.path().join("flyctl.tar.gz");
    {
        let file = File::create(&archive_path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut builder = tar::Builder::new(encoder);
        let payload = b"#!/bin/sh\necho flyctl\n";
        let mut header = tar::Header::new_gnu();
        header.set_size(payload.len() as u64);
        header.set_mode(0o755);
        header.set_cksum();
        builder
            .append_data(&mut header, "flyctl", &payload[..])
            .unwrap();
        builder.into_inner().unwrap().finish().unwrap();
    }
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();

    unpack_tar_gz_binary(&archive_path, &bin, "flyctl").unwrap();
    assert!(bin.join("flyctl").is_file());

    #[cfg(not(windows))]
    {
        let bin2 = dir.path().join("bin2");
        std::fs::create_dir(&bin2).unwrap();
        unpack_flyctl(&archive_path, &bin2).unwrap();
        assert!(bin2.join("flyctl").is_file());
        assert!(bin2.join("fly").is_file());
    }
}

#[test]
fn unpacks_zip_binary_from_nested_path() {
    let dir = tempfile::tempdir().unwrap();
    let archive_path = dir.path().join("supabase.zip");
    {
        let file = File::create(&archive_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        writer
            .start_file(
                "nested/supabase.exe",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
        writer.write_all(b"MZ-fake-binary").unwrap();
        writer.finish().unwrap();
    }
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();

    unpack_zip_binary(&archive_path, &bin, "supabase.exe").unwrap();
    assert_eq!(
        std::fs::read(bin.join("supabase.exe")).unwrap(),
        b"MZ-fake-binary"
    );
}

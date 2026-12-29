#[cfg(unix)]
#[test]
fn launcher_runs_sprocket_with_the_published_engines() {
    use std::fs::{self, File};
    use std::process::Command;

    let data = tempfile::tempdir().unwrap();
    let archive = data.path().join("download");
    let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
        File::create(&archive).unwrap(),
        flate2::Compression::fast(),
    ));
    for engine in ["ngspice/bin/ngspice", "gmsh/bin/gmsh"] {
        let mut header = tar::Header::new_gnu();
        header.set_size(0);
        header.set_mode(0o755);
        tar.append_data(&mut header, engine, &[][..]).unwrap();
    }
    tar.into_inner().unwrap().finish().unwrap();

    let staging = data.path().join("staging");
    fs::create_dir(&staging).unwrap();
    super::unpack(&archive, &staging).unwrap();
    let published = data.path().join("user's private install");
    fs::rename(staging, &published).unwrap();

    let sprocket = data.path().join("sprocket");
    fs::write(
        &sprocket,
        "#!/bin/sh\nprintf '%s\\n' \"$SPROCKET_PCB_SIM_ENGINES\" \"$@\"\n",
    )
    .unwrap();
    crate::tool_install::set_executable(&sprocket).unwrap();

    let result = Command::new(published.join(super::LAUNCHER))
        .args(["circuit", "a path with spaces"])
        .env("SPROCKET_EXECUTABLE", &sprocket)
        .output()
        .unwrap();
    assert!(result.status.success());
    assert_eq!(
        String::from_utf8(result.stdout).unwrap(),
        format!(
            "{}\npcb-sim\ncircuit\na path with spaces\n",
            published.join("engines").display()
        )
    );
}

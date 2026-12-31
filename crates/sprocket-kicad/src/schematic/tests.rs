use std::collections::HashMap;

use anyhow::anyhow;
use serde_json::Value;

const FONT: &str = "(effects (font (size 1.27 1.27)))";

/// A library symbol with a 2×2 mm body and one pin whose tip sits 3.81 mm right of the origin.
fn lib_symbols() -> String {
    format!(
        r#"(lib_symbols
            (symbol "Device:P" (pin_numbers (hide yes)) (pin_names (offset 0) (hide yes))
              (symbol "P_0_1" (rectangle (start -1 -1) (end 1 1) (stroke (width 0) (type default)) (fill (type none))))
              (symbol "P_1_1" (pin passive line (at 3.81 0 180) (length 2.81) (name "~" {FONT}) (number "1" {FONT}))))
            (symbol "Device:G"
              (symbol "G_1_1" (rectangle (start -1 -1) (end 1 1) (stroke (width 0) (type default)) (fill (type none))))
              (symbol "G_1_2" (rectangle (start -5 -1) (end 5 1) (stroke (width 0) (type default)) (fill (type none)))))
            (symbol "Device:H"
              (symbol "H_1_1"
                (pin power_in line (at 3.81 0 180) (length 2.81) (hide yes) (name "A" {FONT}) (number "1" {FONT}))
                (pin power_in line (at -3.81 0 0) (length 2.81) (hide yes) (name "B" {FONT}) (number "2" {FONT}))))
            (symbol "power:F" (power)
              (symbol "F_1_1" (pin power_out line (at 0 0 90) (length 0) (name "~" {FONT}) (number "1" {FONT}))))
            (symbol "Device:U"
              (symbol "U_1_1" (rectangle (start -1 -1) (end 1 1) (stroke (width 0) (type default)) (fill (type none))))
              (symbol "U_2_1" (rectangle (start -1 -1) (end 1 1) (stroke (width 0) (type default)) (fill (type none))))))"#
    )
}

fn placed(lib_id: &str, at: &str, extra: &str, reference: &str, instances: &str) -> String {
    format!(
        r#"(symbol (lib_id "{lib_id}") (at {at}) {extra} (uuid "sym-{reference}")
            (property "Reference" "{reference}" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
            (property "Value" "V" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
            {instances})"#
    )
}

fn sheet(uuid: &str, name: &str, file: &str, page: &str) -> String {
    format!(
        r#"(sheet (at 20 20) (size 30 20) (uuid "{uuid}")
            (property "Sheetname" "{name}" (at 20 19 0) {FONT})
            (property "Sheetfile" "{file}" (at 20 41 0) {FONT})
            (instances (project "p" (path "/root" (page "{page}")))))"#
    )
}

fn draw(files: &[(&str, String)]) -> Value {
    drawing(files).0
}

fn drawing(files: &[(&str, String)]) -> (Value, super::Connectivity) {
    let files: HashMap<&str, &String> = files.iter().map(|(path, text)| (*path, text)).collect();
    let (bytes, connectivity) = super::scene("dir/root.kicad_sch", &mut |path| {
        let name = path.strip_prefix("dir/").unwrap_or(path);
        files
            .get(name)
            .map(|text| text.as_bytes().to_vec())
            .ok_or_else(|| anyhow!("{path} not found"))
    })
    .unwrap();
    let len = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    (
        serde_json::from_slice(&bytes[12..12 + len]).unwrap(),
        connectivity,
    )
}

fn symbols(meta: &Value, page: u64) -> Vec<&Value> {
    meta["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["kind"] == "symbol" && item["page"] == page)
        .collect()
}

#[test]
fn draws_each_sheet_instance_as_a_page_with_its_own_references() {
    let child = format!(
        r#"(kicad_sch (version 20231120) (uuid "child") (paper "A3") {}
            {} {})"#,
        lib_symbols(),
        placed(
            "Device:P",
            "50 50 0",
            "",
            "R?",
            r#"(instances (project "p" (path "/root/a" (reference "R10")) (path "/root/b" (reference "R20"))))"#,
        ),
        sheet("g", "Leaf", "leaf.kicad_sch", ""),
    );
    let leaf = r#"(kicad_sch (version 20231120) (uuid "leaf"))"#.to_owned();
    let root = format!(
        r#"(kicad_sch (version 20231120) (uuid "root") (paper "A4") {} {} {} {} {} {})"#,
        lib_symbols(),
        placed(
            "Device:P",
            "100 50 0",
            "",
            "R?",
            r#"(instances (project "p" (path "/root" (reference "R1"))))"#,
        ),
        sheet("a", "First", "sub/child.kicad_sch", "2"),
        sheet("b", "Second", "sub\\\\child.kicad_sch", "3"),
        sheet("c", "Gone", "../../sub/leaf.kicad_sch", "4"),
        sheet("d", "Absolute", "/sub/leaf.kicad_sch", "5"),
    );
    let meta = draw(&[
        ("root.kicad_sch", root),
        ("sub/child.kicad_sch", child),
        ("sub/leaf.kicad_sch", leaf),
    ]);

    let pages = meta["pages"].as_array().unwrap();
    let summary: Vec<(&str, &str, &str, &Value)> = pages
        .iter()
        .map(|page| {
            (
                page["name"].as_str().unwrap(),
                page["path"].as_str().unwrap(),
                page["number"].as_str().unwrap(),
                &page["parent"],
            )
        })
        .collect();
    assert_eq!(
        summary,
        [
            ("Root", "/", "1", &Value::Null),
            ("First", "/a", "2", &Value::from(0)),
            ("Leaf", "/a/g", "", &Value::from(1)),
            ("Second", "/b", "3", &Value::from(0)),
            ("Leaf", "/b/g", "", &Value::from(3)),
            ("Gone", "/c", "4", &Value::from(0)),
            ("Absolute", "/d", "5", &Value::from(0)),
        ]
    );
    assert_eq!(pages[6]["file"], "/sub/leaf.kicad_sch");
    assert_eq!(pages[1]["paper"], serde_json::json!([420.0, 297.0]));
    assert_eq!(pages[2]["file"], "dir/sub/leaf.kicad_sch");
    assert_eq!(pages[2]["error"], Value::Null);
    assert!(
        pages[5]["error"]
            .as_str()
            .unwrap()
            .contains("../sub/leaf.kicad_sch")
    );
    assert_eq!(symbols(&meta, 0)[0]["reference"], "R1");
    assert_eq!(symbols(&meta, 1)[0]["reference"], "R10");
    assert_eq!(symbols(&meta, 3)[0]["reference"], "R20");
    // The paths a footprint's `path` holds for each instance.
    assert_eq!(symbols(&meta, 0)[0]["path"], "/sym-R?");
    assert_eq!(symbols(&meta, 1)[0]["path"], "/a/sym-R?");
    assert_eq!(symbols(&meta, 3)[0]["path"], "/b/sym-R?");
    let targets: Vec<&Value> = meta["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["kind"] == "sheet")
        .map(|item| &item["target"])
        .collect();
    assert_eq!(
        targets,
        [1, 3, 5, 6, 2, 4]
            .map(Value::from)
            .iter()
            .collect::<Vec<_>>()
    );
}

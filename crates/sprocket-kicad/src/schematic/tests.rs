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

fn pin_tip_box(meta: &Value) -> Vec<f64> {
    let pin = meta["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["kind"] == "pin")
        .unwrap();
    pin["bbox"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_f64().unwrap())
        .collect()
}

fn assert_near(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-3, "{actual} != {expected}");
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

#[test]
fn refuses_hierarchies_that_reuse_sheets_into_too_many_pages() {
    let level = |n: usize| {
        let next = format!("l{}.kicad_sch", n + 1);
        format!(
            r#"(kicad_sch (version 20231120) (uuid "u{n}") {} {})"#,
            sheet("a", "A", &next, ""),
            sheet("b", "B", &next, "")
        )
    };
    let Err(error) = super::scene("l0.kicad_sch", &mut |path| {
        let n: usize = path
            .trim_start_matches('l')
            .trim_end_matches(".kicad_sch")
            .parse()?;
        Ok(level(n).into_bytes())
    }) else {
        panic!("drew a hierarchy with too many pages");
    };
    assert!(error.to_string().contains("pages"), "{error}");
}

#[test]
fn reads_kicad_6_page_numbers_and_references_from_the_root() {
    let child = format!(
        r#"(kicad_sch (version 20211123) (uuid "child") {} {})"#,
        lib_symbols(),
        placed("Device:P", "50 50 0", "", "R?", ""),
    );
    let root = format!(
        r#"(kicad_sch (version 20211123) (uuid "root") {}
            (sheet (at 20 20) (size 30 20) (uuid "a")
              (property "Sheet name" "Child" (id 0) (at 20 19 0) {FONT})
              (property "Sheet file" "child.kicad_sch" (id 1) (at 20 41 0) {FONT}))
            (sheet_instances (path "/" (page "1")) (path "/a/" (page "5")))
            (symbol_instances (path "/a/sym-R?" (reference "R7") (unit 1))))"#,
        lib_symbols(),
    );
    let meta = draw(&[("root.kicad_sch", root), ("child.kicad_sch", child)]);
    assert_eq!(meta["pages"][1]["number"], "5");
    assert_eq!(meta["pages"][1]["file"], "dir/child.kicad_sch");
    assert_eq!(symbols(&meta, 1)[0]["reference"], "R7");
}

fn single(symbol: String) -> Value {
    let root = format!(
        r#"(kicad_sch (version 20231120) (uuid "root") {} {symbol})"#,
        lib_symbols()
    );
    draw(&[("root.kicad_sch", root)])
}

#[test]
fn turns_and_mirrors_symbols_with_library_y_up() {
    const HALF_LINE: f64 = 6.0 * 0.0254 / 2.0;
    let turned = pin_tip_box(&single(placed("Device:P", "100 50 90", "", "P1", "")));
    assert_near(turned[1], 50.0 - 3.81 - HALF_LINE);
    assert_near(turned[0], 100.0 - HALF_LINE);

    let mirrored = pin_tip_box(&single(placed(
        "Device:P",
        "100 50 0",
        "(mirror y)",
        "P1",
        "",
    )));
    assert_near(mirrored[0], 100.0 - 3.81 - HALF_LINE);
    assert_near(mirrored[2], 100.0 - 1.0 + HALF_LINE);
}

#[test]
fn draws_only_the_placed_body_style_and_unit() {
    let meta = single(placed("Device:G", "100 50 0", "(body_style 2)", "G1", ""));
    let bbox = &symbols(&meta, 0)[0]["bbox"];
    assert_near(
        bbox[2].as_f64().unwrap() - bbox[0].as_f64().unwrap(),
        10.0 + 6.0 * 0.0254,
    );

    let meta = single(placed("Device:U", "100 50 0", "(unit 2)", "U1", ""));
    let symbol = symbols(&meta, 0)[0];
    assert_eq!(
        (&symbol["reference"], &symbol["unit"]),
        (&Value::from("U1"), &Value::from("B"))
    );
    let layers = meta["layers"].as_array().unwrap();
    let body = layers.iter().find(|layer| layer["kind"] == "body").unwrap();
    assert_eq!(body["segments"], 4);
}

fn wire(from: (f64, f64), to: (f64, f64)) -> String {
    format!(
        "(wire (pts (xy {} {}) (xy {} {})) (stroke (width 0) (type default)) (uuid \"w\"))",
        from.0, from.1, to.0, to.1
    )
}

fn label(kind: &str, text: &str, at: (f64, f64)) -> String {
    format!(
        r#"({kind} "{text}" (shape input) (at {} {} 0) {FONT} (uuid "l"))"#,
        at.0, at.1
    )
}

fn netlist(nets: &[(&str, &str)]) -> String {
    let nets: String = nets
        .iter()
        .enumerate()
        .map(|(code, (name, reference))| {
            format!(
                r#"(net (code "{code}") (name "{name}") (class "Default")
                    (node (ref "{reference}") (pin "1") (pintype "passive")))"#
            )
        })
        .collect();
    format!(r#"(export (version "E") (design (source "root.kicad_sch")) (nets {nets}))"#)
}

/// The net name of each item of `kind` on `page`, in file order.
fn nets_of(meta: &Value, nets: &super::SchematicNets, kind: &str, page: u64) -> Vec<String> {
    meta["items"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .filter(|(_, item)| item["kind"] == kind && item["page"] == page)
        .map(|(index, _)| nets.nets[nets.items[index] as usize].clone())
        .collect()
}

#[test]
fn joins_wires_at_pins_junctions_and_shared_label_names() {
    let root = format!(
        r#"(kicad_sch (version 20231120) (uuid "root") {} {} {} {})"#,
        lib_symbols(),
        placed("Device:P", "100 50 0", "", "R1", ""),
        placed("Device:P", "100 100 0", "", "R2", ""),
        [
            wire((103.81, 50.0), (120.0, 50.0)),
            // Crosses the first wire without a junction.
            wire((110.0, 40.0), (110.0, 60.0)),
            wire((115.0, 40.0), (115.0, 60.0)),
            r#"(junction (at 115 50) (diameter 0) (color 0 0 0 0) (uuid "j"))"#.to_owned(),
            wire((103.81, 100.0), (120.0, 100.0)),
            label("global_label", "VBUS", (120.0, 100.0)),
            wire((130.0, 100.0), (140.0, 100.0)),
            label("global_label", "VBUS", (140.0, 100.0)),
            wire((130.0, 80.0), (140.0, 80.0)),
            label("label", "LONE", (135.0, 80.0)),
            wire((150.0, 80.0), (160.0, 80.0)),
            label("label", "LONE", (160.0, 80.0)),
        ]
        .concat(),
    );
    let (meta, connectivity) = drawing(&[("root.kicad_sch", root)]);
    let nets = connectivity
        .nets(&netlist(&[("/SIG{slash}A", "R1"), ("VBUS", "R2")]))
        .unwrap();

    assert_eq!(
        nets_of(&meta, &nets, "wire", 0),
        ["/SIG/A", "", "/SIG/A", "VBUS", "VBUS", "/LONE", "/LONE"]
    );
    assert_eq!(nets_of(&meta, &nets, "junction", 0), ["/SIG/A"]);
    assert_eq!(nets_of(&meta, &nets, "pin", 0), ["/SIG/A", "VBUS"]);
}

/// Each case matches the netlist `kicad-cli` exports for the same connections.
#[test]
fn names_nets_as_kicad_does_for_mixed_labels_bus_entries_markup_and_hidden_pins() {
    let root = format!(
        r#"(kicad_sch (version 20231120) (uuid "root") {} {} {})"#,
        lib_symbols(),
        [
            placed("Device:P", "100 20 0", "", "R1", ""),
            placed("Device:P", "100 47.46 0", "", "R2", ""),
            placed("Device:P", "100 52.54 0", "", "R3", ""),
            placed("Device:H", "100 120 0", "", "U1", ""),
            placed("power:F", "120 120 0", "", "#FLG1", ""),
        ]
        .concat(),
        [
            wire((103.81, 20.0), (120.0, 20.0)),
            label("global_label", "GND", (120.0, 20.0)),
            wire((130.0, 20.0), (140.0, 20.0)),
            label("label", "GND", (140.0, 20.0)),
            // Two entries, one reversed, meet at one point of a bus drawn after them.
            wire((103.81, 47.46), (197.46, 47.46)),
            r#"(bus_entry (at 197.46 47.46) (size 2.54 2.54) (uuid "e1"))"#.to_owned(),
            wire((103.81, 52.54), (197.46, 52.54)),
            r#"(bus_entry (at 200 50) (size -2.54 2.54) (uuid "e2"))"#.to_owned(),
            r#"(bus (pts (xy 200 10) (xy 200 90)) (uuid "b"))"#.to_owned(),
            wire((130.0, 80.0), (140.0, 80.0)),
            label("label", "~{RESET}", (140.0, 80.0)),
            wire((103.81, 120.0), (120.0, 120.0)),
            wire((96.19, 120.0), (80.0, 120.0)),
            // The flag's value is also this label's name, which doesn't join them.
            wire((130.0, 140.0), (140.0, 140.0)),
            label("label", "V", (140.0, 140.0)),
            wire((130.0, 160.0), (140.0, 160.0)),
            label("label", "A", (140.0, 160.0)),
        ]
        .concat(),
    );
    let (meta, connectivity) = drawing(&[("root.kicad_sch", root)]);
    let nets = connectivity
        .nets(&netlist(&[
            ("GND", "R1"),
            ("/D0", "R2"),
            ("/D1", "R3"),
            ("A", "U1"),
        ]))
        .unwrap();

    assert_eq!(
        nets_of(&meta, &nets, "wire", 0),
        ["GND", "GND", "/D0", "/D1", "/~{RESET}", "A", "B", "/V", "A"]
    );
    assert_eq!(nets_of(&meta, &nets, "busEntry", 0), ["/D0", "/D1"]);
}

#[test]
fn gives_each_sheet_instance_its_own_nets_through_sheet_pins() {
    let child = format!(
        r#"(kicad_sch (version 20231120) (uuid "child") {} {} {} {})"#,
        lib_symbols(),
        placed(
            "Device:P",
            "50 50 0",
            "",
            "R?",
            r#"(instances (project "p" (path "/root/a" (reference "R10")) (path "/root/b" (reference "R20"))))"#,
        ),
        wire((53.81, 50.0), (60.0, 50.0)),
        label("hierarchical_label", "OUT", (60.0, 50.0)),
    );
    let sheet = |uuid: &str, name: &str, y: f64| {
        format!(
            r#"(sheet (at 20 {y}) (size 30 20) (uuid "{uuid}")
                (property "Sheetname" "{name}" (at 20 {y} 0) {FONT})
                (property "Sheetfile" "child.kicad_sch" (at 20 {y} 0) {FONT})
                (pin "OUT" output (at 50 {pin} 0) {FONT} (uuid "p{uuid}")))"#,
            pin = y + 10.0
        )
    };
    let root = format!(
        r#"(kicad_sch (version 20231120) (uuid "root") {} {} {} {})"#,
        sheet("a", "First", 20.0),
        sheet("b", "Second", 60.0),
        wire((50.0, 30.0), (70.0, 30.0)),
        wire((50.0, 70.0), (70.0, 70.0)),
    );
    let (meta, connectivity) = drawing(&[("root.kicad_sch", root), ("child.kicad_sch", child)]);
    let nets = connectivity
        .nets(&netlist(&[("/First/OUT", "R10"), ("/Second/OUT", "R20")]))
        .unwrap();

    assert_eq!(nets_of(&meta, &nets, "wire", 1), ["/First/OUT"]);
    assert_eq!(nets_of(&meta, &nets, "wire", 2), ["/Second/OUT"]);
    assert_eq!(
        nets_of(&meta, &nets, "wire", 0),
        ["/First/OUT", "/Second/OUT"]
    );
}

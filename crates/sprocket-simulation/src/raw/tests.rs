use super::read;

fn plot(name: &str, flags: &str, variables: &[(&str, &str)], values: &[f64]) -> Vec<u8> {
    let width = if flags == "complex" { 2 } else { 1 };
    let mut bytes = format!(
        "Title: test\nDate: today\nPlotname: {name}\nFlags: {flags}\nNo. Variables: {}\nNo. Points: {}\nVariables:\n",
        variables.len(),
        values.len() / variables.len() / width,
    );
    for (index, (vector, kind)) in variables.iter().enumerate() {
        bytes.push_str(&format!("\t{index}\t{vector}\t{kind}\n"));
    }
    bytes.push_str("Binary:\n");
    let mut bytes = bytes.into_bytes();
    for value in values {
        bytes.extend(value.to_le_bytes());
    }
    bytes
}

#[test]
fn reads_every_analysis_in_a_raw_file() {
    let mut bytes = plot(
        "Transient Analysis",
        "real",
        &[("time", "time"), ("v(out)", "voltage")],
        &[0.0, 0.0, 1e-3, 0.632],
    );
    bytes.extend(plot(
        "AC Analysis",
        "complex",
        &[("frequency", "frequency"), ("v(out)", "voltage")],
        &[10.0, 0.0, 0.1, 0.0],
    ));

    let plots = read(&bytes).unwrap();

    assert_eq!(plots.len(), 2);
    assert_eq!(plots[0].name, "Transient Analysis");
    assert_eq!(plots[0].points, 2);
    assert_eq!(plots[0].real(0), [0.0, 1e-3]);
    assert_eq!(plots[0].real(1), [0.0, 0.632]);
    assert!(plots[1].is_complex());
    assert_eq!(plots[1].real(0), [10.0]);
    assert!((plots[1].real(1)[0] + 20.0).abs() < 1e-9);
}

#[test]
fn rejects_truncated_data() {
    let mut bytes = plot("Op", "real", &[("v(out)", "voltage")], &[1.0, 2.0]);
    bytes.truncate(bytes.len() - 4);

    assert!(read(&bytes).is_err());
}

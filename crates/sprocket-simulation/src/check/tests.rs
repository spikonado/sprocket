use super::{Check, spice_number};

#[test]
fn reads_spice_numbers_with_suffixes_and_units() {
    for (text, value) in [
        ("3.3", 3.3),
        ("-1.5e-3", -1.5e-3),
        ("10k", 10e3),
        ("4.7Meg", 4.7e6),
        ("100nF", 100e-9),
        ("2.2uH", 2.2e-6),
        ("5mV", 5e-3),
        ("2mil", 50.8e-6),
        ("1e3Hz", 1e3),
    ] {
        let parsed = spice_number(text).unwrap();
        assert!((parsed - value).abs() <= value.abs() * 1e-12, "{text}");
    }
    assert_eq!(spice_number("V"), None);
}

#[test]
fn checks_compare_measurements_with_limits() {
    let below: Check = "Vmax<3.4".parse().unwrap();
    assert_eq!(below.measurement, "vmax");
    assert!(below.passes(3.3));
    assert!(!below.passes(3.4));

    let at_least: Check = "trise >= 1u".parse().unwrap();
    assert!(at_least.passes(1e-6));
    assert!(!at_least.passes(0.9e-6));

    assert!("vmax=3".parse::<Check>().is_err());
    assert!("<3".parse::<Check>().is_err());
}

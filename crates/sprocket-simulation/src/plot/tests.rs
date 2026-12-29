use super::si;

#[test]
fn si_labels_use_prefixes_and_three_significant_digits() {
    for (value, text) in [
        (0.0, "0"),
        (4700.0, "4.7k"),
        (1.5e-3, "1.5m"),
        (-2.5e-7, "-250n"),
        (3.3, "3.3"),
        (123456.0, "123k"),
        (1e-6, "1u"),
    ] {
        assert_eq!(si(value), text);
    }
}

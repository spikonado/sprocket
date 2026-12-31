use super::*;

#[test]
fn wrapping_uses_font_advances_and_keeps_markup_and_long_words_intact() {
    let style = style(HAlign::Left);
    let width = text_width("one two", &style) + style.pen_width + 0.001;
    assert_eq!(wrap_text("one two three", width, &style), "one two\nthree");
    assert_eq!(wrap_text("one\n\nthree\n", width, &style), "one\n\nthree\n");
    assert_eq!(wrap_text("one\n\n", width, &style), "one\n\n");
    assert_eq!(wrap_text("overlong", 0.1, &style), "overlong");
    assert_eq!(words("a~{b c} d^{e f} g"), ["a~{b c} ", "d^{e f} ", "g"]);
    assert_eq!(
        wrap_text("~{one two} three", 0.1, &style),
        "~{one two}\nthree"
    );
}

fn style(h_align: HAlign) -> TextStyle {
    TextStyle {
        size: point(1.0, 1.0),
        pen_width: 0.1,
        degrees: 0.0,
        mirrored: false,
        italic: false,
        h_align,
        v_align: VAlign::Center,
        line_spacing: 1.0,
    }
}

use std::sync::Arc;

use rig::completion::Message;
use rig::message::{DocumentSourceKind, Image, UserContent};

use super::{OMITTED_IMAGE, capped_history};

fn image_message() -> Message {
    Message::User {
        content: vec![UserContent::Image(Image {
            data: DocumentSourceKind::base64("aW1n"),
            ..Default::default()
        })],
    }
}

fn image_count(messages: &[Message]) -> usize {
    messages
        .iter()
        .map(|message| message.images().count())
        .sum()
}

#[test]
fn omits_oldest_images_in_stable_steps_under_the_limit() {
    let history: Vec<Arc<Message>> = (0..70).map(|_| Arc::new(image_message())).collect();
    let prompt = image_message();

    assert!(capped_history(&history[..49], &prompt, 50).is_none());

    let capped = capped_history(&history[..60], &prompt, 50).expect("over the limit");
    assert_eq!(image_count(&capped), 35);
    assert_eq!(capped[0], Message::user(OMITTED_IMAGE));
    assert_eq!(capped[24], Message::user(OMITTED_IMAGE));
    assert_eq!(capped[25], image_message());

    let later = capped_history(&history, &prompt, 50).expect("over the limit");
    assert_eq!(image_count(&later), 45);
    assert_eq!(later[..26], capped[..26]);
}

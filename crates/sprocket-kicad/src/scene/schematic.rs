//! The schematic side of a scene: one page per sheet instance, layers per page, kind and
//! custom color, and embedded PNG images after the geometry.

use serde::{Serialize, Serializer};

use super::{Counts, Item, Kind, Scene, serialize_bounds};
use crate::geometry::Bounds;

/// The drawing order of schematic layers, bottom to top.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SchematicLayer {
    Worksheet,
    SheetFill,
    BodyFill,
    NoteFill,
    Image,
    Note,
    Sheet,
    Body,
    Pin,
    PinName,
    PinNumber,
    Wire,
    Bus,
    Junction,
    NoConnect,
    Label,
    GlobalLabel,
    HierLabel,
    Directive,
    SheetPin,
    SheetName,
    SheetFile,
    Reference,
    Value,
    Field,
    Dnp,
}

/// `[r, g, b, a]` as KiCad files write them: 0–255 channels and alpha scaled to 0–255.
pub type Rgba = [u8; 4];

/// A sheet instance drawn as one page.
#[derive(Serialize)]
pub struct Page {
    pub name: String,
    pub path: String,
    pub file: String,
    pub number: String,
    pub parent: Option<u32>,
    pub paper: [f64; 2],
    pub error: Option<String>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LabelKind {
    Local,
    Global,
    Hierarchical,
    Directive,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Symbol {
    pub reference: String,
    pub value: String,
    pub footprint: String,
    pub lib_id: String,
    pub unit: Option<String>,
    pub uuid: String,
    pub dnp: bool,
    pub fields: Vec<(String, String)>,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SchematicItem {
    Symbol(Symbol),
    Pin {
        number: String,
        name: String,
        electrical: String,
    },
    Label {
        text: String,
        label_kind: LabelKind,
    },
    Sheet {
        name: String,
        file: String,
        target: Option<u32>,
    },
    SheetPin {
        text: String,
    },
    Wire,
    Bus,
    BusEntry,
    Junction,
    NoConnect,
    Text {
        text: String,
    },
    Shape,
    Image,
    Table {
        text: String,
    },
}

#[derive(Serialize)]
pub struct PageItem {
    page: u32,
    parent: Option<u32>,
    #[serde(flatten)]
    item: SchematicItem,
}

/// A PNG drawn into `bounds` on its page.
pub struct Image {
    pub page: u32,
    pub item: u32,
    pub bounds: Bounds,
    pub png: Vec<u8>,
}

#[derive(Default)]
pub struct Schematic {
    pub pages: Vec<Page>,
    pub images: Vec<Image>,
}

impl Kind for Schematic {
    type Layer = (u32, SchematicLayer, Option<Rgba>);
    type Item = PageItem;
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Meta<'a> {
    kind: &'static str,
    pages: &'a [Page],
    layers: &'a [LayerMeta],
    items: &'a [Item<PageItem>],
    images: Vec<ImageMeta>,
}

#[derive(Serialize)]
struct LayerMeta {
    page: u32,
    kind: SchematicLayer,
    #[serde(serialize_with = "serialize_color")]
    color: Option<Rgba>,
    #[serde(flatten)]
    counts: Counts,
}

#[derive(Serialize)]
struct ImageMeta {
    page: u32,
    item: u32,
    #[serde(rename = "bbox", serialize_with = "serialize_bounds")]
    bounds: Bounds,
    offset: usize,
    length: usize,
}

fn serialize_color<S: Serializer>(color: &Option<Rgba>, serializer: S) -> Result<S::Ok, S::Error> {
    color
        .map(|[r, g, b, a]| {
            let alpha = (f64::from(a) / 255.0 * 1000.0).round() / 1000.0;
            (r, g, b, alpha)
        })
        .serialize(serializer)
}

impl Scene<Schematic> {
    pub fn add_page(&mut self, page: Page) -> u32 {
        self.kind.pages.push(page);
        self.kind.pages.len() as u32 - 1
    }

    pub fn page_layer(&mut self, page: u32, kind: SchematicLayer, color: Option<Rgba>) -> usize {
        self.layer_for((page, kind, color))
    }

    pub fn add(&mut self, page: u32, parent: Option<u32>, item: SchematicItem) -> u32 {
        self.push_item(PageItem { page, parent, item })
    }

    /// Layers go out sorted by page and then drawing order, so the viewer draws them as listed.
    pub fn encode(mut self) -> Vec<u8> {
        self.sort_layers_by(|key| (key.0, key.1));
        let layers: Vec<LayerMeta> = self
            .drawn()
            .map(|(&(page, kind, color), counts)| LayerMeta {
                page,
                kind,
                color,
                counts,
            })
            .collect();
        let geometry = self.geometry_len();
        // Image offsets count from the start of the buffer, past the meta that lists them, so
        // the meta is rewritten until its length settles and then padded to it.
        let mut meta_len: usize = 0;
        let meta = loop {
            let mut offset = 12 + meta_len.next_multiple_of(4) + geometry;
            let images = self
                .kind
                .images
                .iter()
                .map(|image| {
                    let meta = ImageMeta {
                        page: image.page,
                        item: image.item,
                        bounds: image.bounds,
                        offset,
                        length: image.png.len(),
                    };
                    offset += image.png.len().next_multiple_of(4);
                    meta
                })
                .collect();
            let mut meta = serde_json::to_vec(&Meta {
                kind: "schematic",
                pages: &self.kind.pages,
                layers: &layers,
                items: &self.items,
                images,
            })
            .expect("scene meta serializes");
            if meta.len() <= meta_len {
                meta.resize(meta_len, b' ');
                break meta;
            }
            meta_len = meta.len();
        };
        let blobs: Vec<&[u8]> = self
            .kind
            .images
            .iter()
            .map(|image| &image.png[..])
            .collect();
        self.write(&meta, &blobs)
    }
}

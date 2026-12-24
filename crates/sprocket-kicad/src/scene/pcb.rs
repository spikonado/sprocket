//! The board side of a scene: copper and technical layers split into parts, nets, and the
//! physical board the 3D view extrudes.

use std::collections::HashMap;

use serde::Serialize;

use super::{
    CIRCLE_BYTES, Counts, Kind, SEGMENT_BYTES, Scene, VERTEX_BYTES, record_float, record_point,
    serialize_bounds,
};
use crate::board::Colors;
use crate::geometry::Bounds;
use crate::outline::Outline;

pub const HOLES_LAYER: &str = "Holes";
const EDGE_LAYER: &str = "Edge.Cuts";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ItemKind {
    Footprint,
    Pad,
    Track,
    Arc,
    Via,
    Zone,
    Text,
    Shape,
    Dimension,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemInfo {
    pub parent: Option<u32>,
    pub layer: Option<String>,
    pub net: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footprint: Option<String>,
    /// A footprint's symbol: sheet UUIDs from the root schematic, then the symbol's UUID.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<[f64; 3]>,
}

#[derive(Serialize)]
pub struct BoardItem {
    kind: ItemKind,
    #[serde(flatten)]
    info: ItemInfo,
}

/// The separately drawn parts of a board layer, each with its own buffers.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Part {
    #[default]
    Main,
    Zones,
    /// Pad numbers and net names, readable from the layer's side.
    Labels,
    Npth,
    PadWalls,
    PadHoles,
    ViaWalls,
    ViaHoles,
}

#[derive(Default)]
pub struct Pcb {
    pending_ids: HashMap<String, usize>,
    user_names: HashMap<String, String>,
    nets: Vec<String>,
    net_ids: HashMap<String, u32>,
    board: Option<BoardMeta>,
    models: Option<String>,
}

impl Kind for Pcb {
    type Layer = (String, Part);
    type Item = BoardItem;

    /// Labels can overhang their pad, whose box stays that of its copper.
    fn grows_item(layer: &(String, Part)) -> bool {
        layer.1 != Part::Labels
    }
}

/// The physical board for the 3D view. z runs from 0 to `body` through the board body; F.Cu
/// spans `body..body + copper[0]` and B.Cu `-copper[1]..0`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardMeta {
    pub outlines: Vec<Outline>,
    pub body: f64,
    pub copper: [f64; 2],
    pub colors: Colors,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Meta<'a> {
    kind: &'static str,
    #[serde(serialize_with = "serialize_bounds")]
    bounds: Bounds,
    layers: Vec<LayerMeta<'a>>,
    items: &'a [super::Item<BoardItem>],
    nets: &'a [String],
    board: Option<&'a BoardMeta>,
    /// The component models key, or `None` when no footprint has a model.
    models: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LayerMeta<'a> {
    name: &'a str,
    user_name: Option<&'a str>,
    kind: LayerKind,
    side: Option<Side>,
    part: Part,
    #[serde(flatten)]
    counts: Counts,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum LayerKind {
    Copper,
    Silk,
    Mask,
    Paste,
    Fab,
    Courtyard,
    Edge,
    Adhesive,
    User,
    Holes,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum Side {
    Front,
    Back,
    Inner,
}

impl Scene<Pcb> {
    pub fn new() -> Scene<Pcb> {
        let mut scene = Scene::default();
        scene.net("");
        scene
    }

    pub fn layer(&mut self, name: &str, part: Part) -> usize {
        self.layer_for((name.to_owned(), part))
    }

    pub fn add_item(&mut self, kind: ItemKind, info: ItemInfo) -> u32 {
        self.push_item(BoardItem { kind, info })
    }

    /// A layer that holds conditionally flashed copper until `flash` keeps or drops it.
    pub fn pending_layer(&mut self, name: &str) -> usize {
        if let Some(&id) = self.kind.pending_ids.get(name) {
            return id;
        }
        let id = self.layers.len();
        self.layers
            .push(super::Layer::new((name.to_owned(), Part::Main)));
        self.kind.pending_ids.insert(name.to_owned(), id);
        id
    }

    /// Moves the pending primitives that `keep(item, layer)` accepts into their layer's main
    /// part and drops the rest.
    pub fn flash(&mut self, keep: impl Fn(u32, &str) -> bool) {
        let item = |bytes: &[u8], offset: usize| {
            u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
        };
        let mut pending: Vec<usize> = self.kind.pending_ids.drain().map(|(_, id)| id).collect();
        pending.sort_unstable();
        for id in pending {
            let key = self.layers[id].key.clone();
            let pending = std::mem::replace(&mut self.layers[id], super::Layer::new(key));
            let name = &pending.key.0;
            let target = self.layer(name, Part::Main);
            let layer = &mut self.layers[target];
            let kept = |record: &&[u8], offset| keep(item(record, offset), name);
            for record in pending
                .segments
                .chunks(SEGMENT_BYTES)
                .filter(|r| kept(r, 20))
            {
                let half = record_float(record, 4) / 2.0;
                layer.bounds.include(record_point(record, 0), half);
                layer.bounds.include(record_point(record, 2), half);
                layer.segments.extend_from_slice(record);
            }
            for record in pending.circles.chunks(CIRCLE_BYTES).filter(|r| kept(r, 16)) {
                let reach = record_float(record, 2) + record_float(record, 3) / 2.0;
                layer.bounds.include(record_point(record, 0), reach);
                layer.circles.extend_from_slice(record);
            }
            for triangle in pending
                .triangles
                .chunks(3 * VERTEX_BYTES)
                .filter(|r| kept(r, 8))
            {
                for vertex in triangle.chunks(VERTEX_BYTES) {
                    layer.bounds.include(record_point(vertex, 0), 0.0);
                }
                layer.triangles.extend_from_slice(triangle);
            }
        }
    }

    pub fn set_user_name(&mut self, layer: &str, user_name: &str) {
        if layer != user_name {
            self.kind
                .user_names
                .insert(layer.to_owned(), user_name.to_owned());
        }
    }

    pub fn net(&mut self, name: &str) -> u32 {
        if let Some(&id) = self.kind.net_ids.get(name) {
            return id;
        }
        let id = self.kind.nets.len() as u32;
        self.kind.nets.push(name.to_owned());
        self.kind.net_ids.insert(name.to_owned(), id);
        id
    }

    pub fn net_name(&self, net: u32) -> &str {
        &self.kind.nets[net as usize]
    }

    /// The board edges' box, or the box of everything drawn when there are none.
    pub fn view_bounds(&self) -> Bounds {
        let edges = self
            .layer_ids
            .get(&(EDGE_LAYER.to_owned(), Part::Main))
            .map(|&id| self.layers[id].bounds)
            .filter(|bounds| !bounds.is_empty());
        edges.unwrap_or_else(|| {
            let mut all = Bounds::EMPTY;
            for layer in &self.layers {
                all.merge(&layer.bounds);
            }
            all
        })
    }

    pub fn is_edge(&self, layer: usize) -> bool {
        let (name, part) = &self.layers[layer].key;
        name == EDGE_LAYER && *part == Part::Main
    }

    pub fn set_board(&mut self, board: BoardMeta, models: Option<String>) {
        self.kind.board = Some(board);
        self.kind.models = models;
    }

    pub fn encode(self) -> Vec<u8> {
        let layers = self
            .drawn()
            .map(|((name, part), counts)| {
                let (kind, side) = classify(name);
                LayerMeta {
                    name,
                    user_name: self.kind.user_names.get(name).map(String::as_str),
                    kind,
                    side,
                    part: *part,
                    counts,
                }
            })
            .collect();
        let meta = serde_json::to_vec(&Meta {
            kind: "pcb",
            bounds: self.view_bounds(),
            layers,
            items: &self.items,
            nets: &self.kind.nets,
            board: self.kind.board.as_ref(),
            models: self.kind.models.as_deref(),
        })
        .expect("scene meta serializes");
        self.write(&meta, &[])
    }
}

fn classify(name: &str) -> (LayerKind, Option<Side>) {
    if name == HOLES_LAYER {
        return (LayerKind::Holes, None);
    }
    if name == EDGE_LAYER {
        return (LayerKind::Edge, None);
    }
    let Some((prefix, suffix)) = name.split_once('.') else {
        return (LayerKind::User, None);
    };
    let side = match prefix {
        "F" => Side::Front,
        "B" => Side::Back,
        _ if suffix == "Cu" && prefix.starts_with("In") => Side::Inner,
        _ => return (LayerKind::User, None),
    };
    let kind = match suffix {
        "Cu" => LayerKind::Copper,
        "SilkS" => LayerKind::Silk,
        "Mask" => LayerKind::Mask,
        "Paste" => LayerKind::Paste,
        "Fab" => LayerKind::Fab,
        "CrtYd" => LayerKind::Courtyard,
        "Adhes" => LayerKind::Adhesive,
        _ => return (LayerKind::User, None),
    };
    (kind, Some(side))
}

pub fn inner_copper_number(name: &str) -> Option<u32> {
    name.strip_prefix("In")?.strip_suffix(".Cu")?.parse().ok()
}

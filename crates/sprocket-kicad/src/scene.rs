//! The `SPKS` container both viewers read: a JSON meta, then each drawn layer's segment,
//! circle and triangle records, then any trailing blobs such as schematic images.

use std::collections::HashMap;
use std::hash::Hash;

use earcut::Earcut;
use serde::{Serialize, Serializer};

use crate::geometry::{Bounds, Point, clip_ring, point};

mod pcb;
mod polygon;
mod schematic;

pub use pcb::{BoardMeta, HOLES_LAYER, ItemInfo, ItemKind, Part, Pcb, inner_copper_number};
pub use schematic::{
    Image, LabelKind, Page, Rgba, Schematic, SchematicItem, SchematicLayer, Symbol,
};

const MAGIC: &[u8; 4] = b"SPKS";
const FORMAT_VERSION: u32 = 3;
const SEGMENT_BYTES: usize = 24;
const CIRCLE_BYTES: usize = 20;
const VERTEX_BYTES: usize = 12;

/// What a scene holds beyond its geometry: how layers are keyed, what items say about
/// themselves, and any state its meta needs.
pub trait Kind: Default {
    type Layer: Clone + Eq + Hash;
    type Item: Serialize;

    /// Whether primitives on `layer` grow their item's box.
    fn grows_item(_layer: &Self::Layer) -> bool {
        true
    }
}

#[derive(Serialize)]
pub struct Item<I> {
    #[serde(flatten)]
    pub info: I,
    #[serde(rename = "bbox", serialize_with = "serialize_bounds")]
    pub bounds: Bounds,
}

/// Where primitives go: the item they belong to and the layer they draw on.
#[derive(Clone, Copy, Debug)]
pub struct Pen {
    pub item: u32,
    pub layer: usize,
}

struct Layer<L> {
    key: L,
    segments: Vec<u8>,
    circles: Vec<u8>,
    triangles: Vec<u8>,
    bounds: Bounds,
}

impl<L> Layer<L> {
    fn new(key: L) -> Layer<L> {
        Layer {
            key,
            segments: Vec::new(),
            circles: Vec::new(),
            triangles: Vec::new(),
            bounds: Bounds::EMPTY,
        }
    }

    fn is_empty(&self) -> bool {
        self.segments.is_empty() && self.circles.is_empty() && self.triangles.is_empty()
    }

    fn byte_len(&self) -> usize {
        self.segments.len() + self.circles.len() + self.triangles.len()
    }
}

/// Record counts of one drawn layer, as its meta lists them.
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub segments: usize,
    pub circles: usize,
    pub triangle_vertices: usize,
}

pub struct Scene<K: Kind> {
    layers: Vec<Layer<K::Layer>>,
    layer_ids: HashMap<K::Layer, usize>,
    items: Vec<Item<K::Item>>,
    earcut: Earcut<f64>,
    flat: Vec<[f64; 2]>,
    hole_starts: Vec<u32>,
    indices: Vec<u32>,
    pub kind: K,
}

impl<K: Kind> Default for Scene<K> {
    fn default() -> Self {
        Scene {
            layers: Vec::new(),
            layer_ids: HashMap::new(),
            items: Vec::new(),
            earcut: Earcut::new(),
            flat: Vec::new(),
            hole_starts: Vec::new(),
            indices: Vec::new(),
            kind: K::default(),
        }
    }
}

fn record_float(record: &[u8], field: usize) -> f64 {
    f64::from(f32::from_le_bytes(
        record[field * 4..field * 4 + 4].try_into().unwrap(),
    ))
}

fn record_point(record: &[u8], field: usize) -> Point {
    point(record_float(record, field), record_float(record, field + 1))
}

impl<K: Kind> Scene<K> {
    pub fn layer_for(&mut self, key: K::Layer) -> usize {
        if let Some(&id) = self.layer_ids.get(&key) {
            return id;
        }
        let id = self.layers.len();
        self.layers.push(Layer::new(key.clone()));
        self.layer_ids.insert(key, id);
        id
    }

    pub fn push_item(&mut self, info: K::Item) -> u32 {
        let id = self.items.len() as u32;
        self.items.push(Item {
            info,
            bounds: Bounds::EMPTY,
        });
        id
    }

    /// Grows an item's box without drawing, for items such as unfilled zones.
    pub fn include(&mut self, item: u32, p: Point) {
        self.items[item as usize].bounds.include(p, 0.0);
    }

    /// Adds a child's box to its parent's, as pads do for their footprint.
    pub fn merge_bounds(&mut self, parent: u32, child: u32) {
        let child = self.items[child as usize].bounds;
        self.items[parent as usize].bounds.merge(&child);
    }

    pub fn bounds(&self, item: u32) -> Bounds {
        self.items[item as usize].bounds
    }

    pub fn item_count(&self) -> usize {
        self.items.len()
    }

    fn touch(&mut self, pen: Pen, p: Point, margin: f64) {
        let layer = &mut self.layers[pen.layer];
        layer.bounds.include(p, margin);
        if K::grows_item(&layer.key) {
            self.items[pen.item as usize].bounds.include(p, margin);
        }
    }

    pub fn segment(&mut self, pen: Pen, a: Point, b: Point, width: f64) {
        if width.is_nan() || width <= 0.0 {
            return;
        }
        self.touch(pen, a, width / 2.0);
        self.touch(pen, b, width / 2.0);
        let out = &mut self.layers[pen.layer].segments;
        for value in [a.x, a.y, b.x, b.y, width] {
            out.extend_from_slice(&(value as f32).to_le_bytes());
        }
        out.extend_from_slice(&pen.item.to_le_bytes());
    }

    /// A filled disc when `stroke` is 0, otherwise a ring centered on `radius`.
    pub fn circle(&mut self, pen: Pen, center: Point, radius: f64, stroke: f64) {
        if radius.is_nan() || radius <= 0.0 {
            return;
        }
        self.touch(pen, center, radius + stroke / 2.0);
        let out = &mut self.layers[pen.layer].circles;
        for value in [center.x, center.y, radius, stroke] {
            out.extend_from_slice(&(value as f32).to_le_bytes());
        }
        out.extend_from_slice(&pen.item.to_le_bytes());
    }

    pub fn polyline(&mut self, pen: Pen, points: &[Point], width: f64, closed: bool) {
        if let [dot] = points {
            self.segment(pen, *dot, *dot, width);
        }
        for pair in points.windows(2) {
            self.segment(pen, pair[0], pair[1], width);
        }
        if closed && points.len() > 2 {
            self.segment(pen, points[points.len() - 1], points[0], width);
        }
    }

    /// Triangulates a filled polygon with optional holes.
    pub fn polygon(&mut self, pen: Pen, outline: &[Point], holes: &[Vec<Point>]) {
        if outline.len() < 3 {
            return;
        }
        for &p in outline {
            self.touch(pen, p, 0.0);
        }
        if holes.is_empty() {
            self.split_polygon(pen, outline, 0);
        } else {
            self.triangulate(pen, outline, holes);
        }
    }

    /// Earcut slows down sharply on zone fills with 100k+ vertices, so large rings are cut
    /// in half at the median vertex until each piece is small. Clipping a ring against a
    /// half-plane keeps one ring, joining its separate parts along the cut line.
    fn split_polygon(&mut self, pen: Pen, ring: &[Point], depth: u32) {
        const MAX_PIECE_VERTICES: usize = 1024;
        if ring.len() <= MAX_PIECE_VERTICES || depth >= 24 {
            self.triangulate(pen, ring, &[]);
            return;
        }
        let mut bounds = Bounds::EMPTY;
        for &p in ring {
            bounds.include(p, 0.0);
        }
        let vertical = bounds.max.x - bounds.min.x >= bounds.max.y - bounds.min.y;
        let coordinate = |p: &Point| if vertical { p.x } else { p.y };
        let mut values: Vec<f64> = ring.iter().map(coordinate).collect();
        let middle = values.len() / 2;
        let cut = *values.select_nth_unstable_by(middle, f64::total_cmp).1;
        for keep_below in [true, false] {
            let piece = clip_ring(ring, vertical, cut, keep_below);
            if piece.len() >= ring.len() {
                self.triangulate(pen, &piece, &[]);
            } else if piece.len() >= 3 {
                self.split_polygon(pen, &piece, depth + 1);
            }
        }
    }

    fn triangulate(&mut self, pen: Pen, outline: &[Point], holes: &[Vec<Point>]) {
        self.flat.clear();
        self.hole_starts.clear();
        self.flat.extend(outline.iter().map(|p| [p.x, p.y]));
        for hole in holes.iter().filter(|hole| hole.len() >= 3) {
            self.hole_starts.push(self.flat.len() as u32);
            self.flat.extend(hole.iter().map(|p| [p.x, p.y]));
        }
        self.earcut
            .earcut_slice(&self.flat, &self.hole_starts, &mut self.indices);
        let layer = &mut self.layers[pen.layer];
        for &index in &self.indices {
            let [x, y] = self.flat[index as usize];
            layer.triangles.extend_from_slice(&(x as f32).to_le_bytes());
            layer.triangles.extend_from_slice(&(y as f32).to_le_bytes());
            layer.triangles.extend_from_slice(&pen.item.to_le_bytes());
        }
    }

    /// The layers with primitives, in creation order, with their record counts.
    fn drawn(&self) -> impl Iterator<Item = (&K::Layer, Counts)> {
        self.layers
            .iter()
            .filter(|layer| !layer.is_empty())
            .map(|layer| {
                let counts = Counts {
                    segments: layer.segments.len() / SEGMENT_BYTES,
                    circles: layer.circles.len() / CIRCLE_BYTES,
                    triangle_vertices: layer.triangles.len() / VERTEX_BYTES,
                };
                (&layer.key, counts)
            })
    }

    fn geometry_len(&self) -> usize {
        self.layers.iter().map(Layer::byte_len).sum()
    }

    /// Reorders layers for encoding, keeping creation order among equal keys.
    fn sort_layers_by<O: Ord>(&mut self, order: impl Fn(&K::Layer) -> O) {
        self.layers.sort_by_key(|layer| order(&layer.key));
        self.layer_ids.clear();
    }

    /// Writes the header, `meta`, the drawn layers' records and then each blob, every part
    /// starting 4-byte aligned.
    fn write(&self, meta: &[u8], blobs: &[&[u8]]) -> Vec<u8> {
        let blob_len: usize = blobs
            .iter()
            .map(|blob| blob.len().next_multiple_of(4))
            .sum();
        let mut out = Vec::with_capacity(
            12 + meta.len().next_multiple_of(4) + self.geometry_len() + blob_len,
        );
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(&FORMAT_VERSION.to_le_bytes());
        out.extend_from_slice(&(meta.len() as u32).to_le_bytes());
        out.extend_from_slice(meta);
        out.resize(out.len().next_multiple_of(4), 0);
        for layer in self.layers.iter().filter(|layer| !layer.is_empty()) {
            out.extend_from_slice(&layer.segments);
            out.extend_from_slice(&layer.circles);
            out.extend_from_slice(&layer.triangles);
        }
        for blob in blobs {
            out.extend_from_slice(blob);
            out.resize(out.len().next_multiple_of(4), 0);
        }
        out
    }
}

/// Writes `[minX, minY, maxX, maxY]` rounded to 0.1 µm, or zeros when empty.
fn serialize_bounds<S: Serializer>(bounds: &Bounds, serializer: S) -> Result<S::Ok, S::Error> {
    let corners = if bounds.is_empty() {
        [0.0; 4]
    } else {
        [bounds.min.x, bounds.min.y, bounds.max.x, bounds.max.y]
            .map(|value| (value * 1e4).round() / 1e4)
    };
    corners.serialize(serializer)
}

#[cfg(test)]
mod tests;

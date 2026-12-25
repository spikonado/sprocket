//! Which drawn items share a net. Wires, pins, labels and junctions that touch on a page form
//! a group, and each group takes its net from KiCad's netlist through its pins. Groups without
//! netlisted pins follow their labels to groups that have them, or else take a label's name.

use std::collections::HashMap;

use anyhow::Result;
use serde::Serialize;

use crate::geometry::Point;
use crate::read::unescape;
use crate::sexpr::for_each_item;

/// Files write schematic coordinates in mm to 4 decimals, so points within this match.
const SAME_POINT: f64 = 5e-5;

/// Where a label's name connects.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Scope {
    Global,
    /// Labels, hierarchical labels and local power symbols on one sheet instance, and the
    /// sheet pins that open it.
    Page(u32),
}

#[derive(Debug)]
struct Node {
    page: u32,
    /// `None` for a hidden pin, which connects without being drawn.
    item: Option<u32>,
    at: Point,
    pin: Option<(String, String)>,
    name: Option<(Scope, String)>,
}

struct Wire {
    page: u32,
    item: u32,
    a: Point,
    b: Point,
}

/// The connection points of a drawn schematic, kept to name its nets once KiCad's netlist is
/// ready.
#[derive(Default)]
pub struct Connectivity {
    items: usize,
    wires: Vec<Wire>,
    buses: Vec<Wire>,
    bus_entries: Vec<Wire>,
    nodes: Vec<Node>,
    /// KiCad's sheet path of each page, such as `/` or `/CH1/`, which prefixes local net names.
    sheet_paths: Vec<String>,
}

/// Each item's index into `nets`, where 0 is the empty name for items on no net.
#[derive(Debug, Serialize)]
pub struct SchematicNets {
    pub nets: Vec<String>,
    pub items: Vec<u32>,
}

impl Connectivity {
    pub(super) fn new(sheet_paths: Vec<String>) -> Connectivity {
        Connectivity {
            sheet_paths,
            ..Connectivity::default()
        }
    }

    /// Call once everything is drawn. A bus entry connects only at its wire end, and its bus
    /// can be drawn after it.
    pub(super) fn finish(&mut self, items: usize) {
        self.items = items;
        for entry in std::mem::take(&mut self.bus_entries) {
            for end in [entry.a, entry.b] {
                let on_bus = self
                    .buses
                    .iter()
                    .any(|bus| bus.page == entry.page && on_segment(end, bus.a, bus.b));
                if !on_bus {
                    self.node(entry.page, Some(entry.item), end, None, None);
                }
            }
        }
    }

    pub(super) fn wire(&mut self, page: u32, item: u32, points: &[Point]) {
        self.wires.extend(segments(page, item, points));
    }

    pub(super) fn bus(&mut self, page: u32, item: u32, points: &[Point]) {
        self.buses.extend(segments(page, item, points));
    }

    pub(super) fn bus_entry(&mut self, page: u32, item: u32, ends: [Point; 2]) {
        let [a, b] = ends;
        self.bus_entries.push(Wire { page, item, a, b });
    }

    /// A point where `item` connects, such as a pin tip, a label's anchor or a junction, with
    /// the `(reference, number)` of a pin and the name of a label.
    pub(super) fn node(
        &mut self,
        page: u32,
        item: Option<u32>,
        at: Point,
        pin: Option<(&str, &str)>,
        name: Option<(Scope, &str)>,
    ) {
        self.nodes.push(Node {
            page,
            item,
            at,
            pin: pin.map(|(reference, number)| (reference.to_owned(), number.to_owned())),
            name: name.map(|(scope, name)| (scope, name.to_owned())),
        });
    }

    /// Names every connected item's net from a `kicadsexpr` netlist.
    pub fn nets(&self, netlist: &str) -> Result<SchematicNets> {
        let pins = netlist_pins(netlist)?;
        let wires = self.wires.len();
        let mut groups = UnionFind::new(wires + self.nodes.len());
        self.join_touching(&mut groups);

        // Groups across pages that share a label name, for groups without netlisted pins.
        let mut named = groups.clone();
        let mut first_named: HashMap<(Scope, &str), usize> = HashMap::new();
        for (index, node) in self.nodes.iter().enumerate() {
            let Some((scope, name)) = &node.name else {
                continue;
            };
            // KiCad also joins a global name to the same local name on its own sheet.
            let own_page = (*scope == Scope::Global).then_some(Scope::Page(node.page));
            for scope in [scope.clone()].into_iter().chain(own_page) {
                let first = *first_named.entry((scope, name)).or_insert(wires + index);
                named.union(first, wires + index);
            }
        }

        let mut net_ids: HashMap<String, u32> = HashMap::new();
        let mut nets = vec![String::new()];
        let mut intern = |name: &str| -> u32 {
            *net_ids.entry(name.to_owned()).or_insert_with(|| {
                nets.push(name.to_owned());
                nets.len() as u32 - 1
            })
        };

        let mut group_net: HashMap<usize, u32> = HashMap::new();
        let mut component_net: HashMap<usize, u32> = HashMap::new();
        for (index, node) in self.nodes.iter().enumerate() {
            let Some(net) = node.pin.as_ref().and_then(|pin| pins.get(pin)) else {
                continue;
            };
            let net = intern(net);
            group_net.entry(groups.find(wires + index)).or_insert(net);
            component_net
                .entry(named.find(wires + index))
                .or_insert(net);
        }
        // Unnamed groups fall back to a label's name, global ones first. Bus labels name buses,
        // which aren't nets.
        let mut fallback: HashMap<usize, (bool, String)> = HashMap::new();
        for (index, node) in self.nodes.iter().enumerate() {
            let Some((scope, name)) = &node.name else {
                continue;
            };
            if is_bus(name) {
                continue;
            }
            let candidate = match scope {
                Scope::Global => (true, name.clone()),
                Scope::Page(page) => {
                    let prefix = self
                        .sheet_paths
                        .get(*page as usize)
                        .map_or("/", String::as_str);
                    (false, format!("{prefix}{name}"))
                }
            };
            let entry = fallback.entry(named.find(wires + index));
            entry
                .and_modify(|current| {
                    if candidate.0 && !current.0 {
                        *current = candidate.clone();
                    }
                })
                .or_insert(candidate);
        }

        let mut items = vec![0; self.items];
        let mut assign = |element: usize, item: u32| {
            let root = groups.find(element);
            let component = named.find(element);
            let net = group_net
                .get(&root)
                .or_else(|| component_net.get(&component))
                .copied()
                .or_else(|| fallback.get(&component).map(|(_, name)| intern(name)));
            if let (Some(net), Some(slot)) = (net, items.get_mut(item as usize)) {
                *slot = net;
            }
        };
        for (index, wire) in self.wires.iter().enumerate() {
            assign(index, wire.item);
        }
        for (index, node) in self.nodes.iter().enumerate() {
            if let Some(item) = node.item {
                assign(wires + index, item);
            }
        }
        Ok(SchematicNets { nets, items })
    }

    /// Joins elements of one item, elements that share a point, and points that lie on a wire.
    fn join_touching(&self, groups: &mut UnionFind) {
        let wires = self.wires.len();
        let mut by_item: HashMap<u32, usize> = HashMap::new();
        let mut by_point: HashMap<(u32, i64, i64), usize> = HashMap::new();
        let mut points: Vec<(u32, Point, usize)> = Vec::new();
        for (index, wire) in self.wires.iter().enumerate() {
            points.push((wire.page, wire.a, index));
            points.push((wire.page, wire.b, index));
        }
        for (index, node) in self.nodes.iter().enumerate() {
            points.push((node.page, node.at, wires + index));
        }
        let items = self
            .wires
            .iter()
            .map(|wire| Some(wire.item))
            .chain(self.nodes.iter().map(|node| node.item));
        for (element, item) in items.enumerate() {
            let Some(item) = item else {
                continue;
            };
            let first = *by_item.entry(item).or_insert(element);
            groups.union(first, element);
        }
        for &(page, at, element) in &points {
            let key = (page, quantize(at.x), quantize(at.y));
            let first = *by_point.entry(key).or_insert(element);
            groups.union(first, element);
        }
        // Searching a wire's shorter side leaves only its own row or column for most wires.
        let is_wide = |wire: &Wire| (wire.a.x - wire.b.x).abs() > (wire.a.y - wire.b.y).abs();
        let axes: [(bool, fn(Point) -> f64); 2] = [(false, |p| p.x), (true, |p| p.y)];
        for (wide, along) in axes {
            points.sort_by(|a, b| a.0.cmp(&b.0).then(along(a.1).total_cmp(&along(b.1))));
            for (index, wire) in self.wires.iter().enumerate() {
                if is_wide(wire) != wide {
                    continue;
                }
                let (a, b) = (along(wire.a), along(wire.b));
                let low = a.min(b) - SAME_POINT;
                let high = a.max(b) + SAME_POINT;
                let first =
                    points.partition_point(|(page, at, _)| (*page, along(*at)) < (wire.page, low));
                for &(_, at, element) in points[first..]
                    .iter()
                    .take_while(|(page, at, _)| *page == wire.page && along(*at) <= high)
                {
                    if on_segment(at, wire.a, wire.b) {
                        groups.union(index, element);
                    }
                }
            }
        }
    }
}

fn segments(page: u32, item: u32, points: &[Point]) -> impl Iterator<Item = Wire> {
    points.windows(2).map(move |pair| Wire {
        page,
        item,
        a: pair[0],
        b: pair[1],
    })
}

fn quantize(value: f64) -> i64 {
    (value / SAME_POINT).round() as i64
}

/// A bus vector such as `D[0..7]` or a bus group such as `USB{DP DM}`, but not text markup
/// such as `~{RESET}` or `V_{REF}`.
fn is_bus(name: &str) -> bool {
    let group = name
        .match_indices('{')
        .any(|(at, _)| !name[..at].ends_with(['~', '_', '^']));
    group || (name.contains('[') && name.contains(".."))
}

fn on_segment(p: Point, a: Point, b: Point) -> bool {
    let ab = b - a;
    let ap = p - a;
    let length = ab.length();
    if length < SAME_POINT {
        return ap.length() < SAME_POINT;
    }
    let across = (ab.x * ap.y - ab.y * ap.x) / length;
    let along = (ab.x * ap.x + ab.y * ap.y) / length;
    across.abs() < SAME_POINT && along > -SAME_POINT && along < length + SAME_POINT
}

/// The net of every `(reference, pin)` node in a `kicadsexpr` netlist.
fn netlist_pins(netlist: &str) -> Result<HashMap<(String, String), String>> {
    let mut pins = HashMap::new();
    for_each_item(netlist, "export", |item| {
        if item.head() != Some("nets") {
            return Ok(());
        }
        for net in item.children_named("net") {
            let name = unescape(&net.value("name").unwrap_or_default());
            for node in net.children_named("node") {
                if let (Some(reference), Some(pin)) = (node.value("ref"), node.value("pin")) {
                    pins.insert((reference.into_owned(), pin.into_owned()), name.clone());
                }
            }
        }
        Ok(())
    })?;
    Ok(pins)
}

#[derive(Clone)]
struct UnionFind(Vec<usize>);

impl UnionFind {
    fn new(len: usize) -> UnionFind {
        UnionFind((0..len).collect())
    }

    fn find(&mut self, mut element: usize) -> usize {
        while self.0[element] != element {
            self.0[element] = self.0[self.0[element]];
            element = self.0[element];
        }
        element
    }

    fn union(&mut self, a: usize, b: usize) {
        let (a, b) = (self.find(a), self.find(b));
        if a != b {
            self.0[a.max(b)] = a.min(b);
        }
    }
}
